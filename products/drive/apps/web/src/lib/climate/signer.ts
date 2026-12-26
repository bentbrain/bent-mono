import { createHash, randomBytes, sign } from "node:crypto";

import { Data, Effect } from "effect";
import { z } from "zod";

import { readBodyText } from "../request-body";

import type { ClimateSigner } from "./settings";
import type { KeyObject } from "node:crypto";

export const climateActionSchema = z.enum([
  "set_cabin_temperature",
  "turn_on_pet_mode",
]);

export type ClimateAction = z.infer<typeof climateActionSchema>;

export const climateStateSchema = z.enum([
  "checking",
  "pending",
  "approved",
  "sending",
  "succeeded",
  "rejected",
  "unknown",
  "expired",
  "denied",
]);

export type ClimateState = z.infer<typeof climateStateSchema>;

// Names come from the owner's signer settings and the app's registration.
const nameSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u);

const climateRequestSchema = z.object({
  reference: z.string().regex(/^[\w-]{16,64}$/),
  action: climateActionSchema,
  temperatureTenthsC: z.number().int().optional(),
  vehicle: nameSchema,
  app: nameSchema,
  state: climateStateSchema,
  reason: z.string().optional(),
  createdAt: z.coerce.date(),
  expiresAt: z.coerce.date(),
  approvalUrl: z.url().optional(),
  clearUrl: z.url().optional(),
});

export type ClimateRequest = z.infer<typeof climateRequestSchema>;

const eligibilitySchema = z.object({
  permitted: z.boolean(),
  hasPasskey: z.boolean(),
  commandsOn: z.boolean(),
});

/** The codes that the signer answers Drive with. Other text is not kept. */
export const signerCodeSchema = z.enum([
  "commands_off",
  "invalid_command",
  "invalid_request",
  "invalid_signature",
  "limit_reached",
  "not_found",
  "not_permitted",
  "request_changed",
  "request_open",
  "result_unknown",
  "tesla_token_too_old",
  "unavailable",
]);

const errorSchema = z.object({ error: signerCodeSchema });

/** `code` is the signer's fixed code, or `no_answer`. */
class ClimateSignerError extends Data.TaggedError("ClimateSignerError")<{
  code: string;
  message: string;
}> {}

const maxAnswerBytes = 262_144;

interface SignedMessage {
  method: string;
  path: string;
  body: string;
  time: string;
  id: string;
  origin: string;
}

/** The signer checks this signature with Drive's public key. */
export function signMessage(message: SignedMessage, key: KeyObject): string {
  const text = [
    "bent-drive-signer-v1",
    message.method,
    message.path,
    createHash("sha256").update(message.body).digest("hex"),
    message.time,
    message.id,
    message.origin,
  ].join("\n");
  return sign(null, Buffer.from(text), key).toString("base64url");
}

const callSigner = <A>(
  signer: ClimateSigner,
  path: string,
  input: Record<string, unknown>,
  schema: z.ZodType<A>,
  timeoutMs: number,
) =>
  Effect.gen(function* () {
    // A parser's message can quote the answer, so only the kind is kept.
    const noAnswer = (cause: unknown) =>
      new ClimateSignerError({
        code: "no_answer",
        message: `The signer gave no usable answer (${cause instanceof Error ? cause.name : "unexpected form"}).`,
      });
    const { status, answer } = yield* Effect.tryPromise({
      try: async () => {
        const body = JSON.stringify(input);
        const time = Math.floor(Date.now() / 1_000).toString();
        const id = randomBytes(24).toString("base64url");
        const response = await fetch(`${signer.origin}${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "drive-signer-time": time,
            "drive-signer-id": id,
            "drive-signer-signature": signMessage(
              { method: "POST", path, body, time, id, origin: signer.origin },
              signer.signingKey,
            ),
          },
          body,
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
        const text = await readBodyText(response, maxAnswerBytes);
        const parsed: unknown = JSON.parse(text);
        return { status: response.status, answer: parsed };
      },
      catch: noAnswer,
    });
    if (status !== 200) {
      const refusal = errorSchema.safeParse(answer);
      return yield* Effect.fail(
        new ClimateSignerError({
          code: refusal.success ? refusal.data.error : "no_answer",
          message: `The signer answered with HTTP ${status}.`,
        }),
      );
    }
    const parsed = schema.safeParse(answer);
    return parsed.success ? parsed.data : yield* Effect.fail(noAnswer(null));
  }).pipe(
    Effect.annotateSpans({ "climate.signer.path": path }),
    Effect.withSpan("climate.signer.call"),
  );

function isSupportedChange({
  action,
  temperatureTenthsC: tenths,
}: z.infer<typeof climateRequestSchema>): boolean {
  return action === "turn_on_pet_mode"
    ? tenths === undefined
    : tenths !== undefined &&
        tenths >= 150 &&
        tenths <= 280 &&
        tenths % 5 === 0;
}

// Links in an answer must lead to the signer's own pages, and a request that
// waits for approval must have one.
const requestFrom = (signer: ClimateSigner) =>
  climateRequestSchema.refine(isSupportedChange).refine(
    ({ reference, state, approvalUrl, clearUrl }) =>
      (state !== "pending" || approvalUrl !== undefined) &&
      [
        [approvalUrl, "approve"],
        [clearUrl, "clear"],
      ].every(
        ([link, page]) =>
          link === undefined ||
          link === `${signer.origin}/${page}/${reference}`,
      ),
  );

interface ClimateRequester {
  userId: string;
  connectionId: string;
  clientId: string;
  grantId: string;
}

interface NewClimateRequest extends ClimateRequester {
  clientName: string;
  grantToken: string;
  requestId: string;
  vin: string;
  action: ClimateAction;
  temperatureTenthsC?: number;
  teslaToken: string;
  teslaTokenExpiresAt: number;
}

// An answer about any other request must not be reported as this one's.
const requestMatching = (
  signer: ClimateSigner,
  matches: (request: ClimateRequest) => boolean,
) => z.object({ request: requestFrom(signer).refine(matches) });

/** Asks the signer to offer a change for approval. It sends nothing itself. */
export const createClimateRequest = (
  signer: ClimateSigner,
  input: NewClimateRequest,
) =>
  callSigner(
    signer,
    "/v1/requests",
    { ...input },
    requestMatching(
      signer,
      ({ action, temperatureTenthsC }) =>
        action === input.action &&
        temperatureTenthsC === input.temperatureTenthsC,
    ),
    15_000,
  ).pipe(Effect.map(({ request }) => request));

export const getClimateRequest = (
  signer: ClimateSigner,
  input: ClimateRequester & { reference: string },
) =>
  callSigner(
    signer,
    "/v1/requests/status",
    { ...input },
    requestMatching(signer, ({ reference }) => reference === input.reference),
    8_000,
  ).pipe(Effect.map(({ request }) => request));

/** A member's newest requests from every app. */
export const listClimateRequests = (signer: ClimateSigner, userId: string) =>
  callSigner(
    signer,
    "/v1/history",
    { userId },
    z.object({ requests: z.array(requestFrom(signer)) }),
    8_000,
  ).pipe(Effect.map(({ requests }) => requests));

export const getClimateEligibility = (signer: ClimateSigner, userId: string) =>
  callSigner(signer, "/v1/eligibility", { userId }, eligibilitySchema, 5_000);
