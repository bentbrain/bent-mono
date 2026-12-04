import {
  appContractHeader,
  fitnessScopes,
  PhotoUpload,
  requestContract,
} from "@bent/fitness-contracts";
import type { ApiErrorCode } from "@bent/fitness-contracts";
import {
  mutationSchema,
  recordBodyLimit,
} from "@bent/fitness-contracts/domain";
import { IllustrationReport } from "@bent/fitness-contracts/reports";
import { z } from "zod";
import { hasPendingDeletion } from "./account-deletion";
import { eligibleEmail, verifyBearer } from "./auth";
import { readBodyUpTo } from "./body";
import { accountAccessMessage, deviceClientIds } from "./config";
import {
  ContractUnavailable,
  ReaderOutdated,
  leastAppContract,
  minimumAppContract,
} from "./contract";
import { appOutdatedMessage } from "./contract-errors";
import { exportResponse } from "./export";
import {
  ReportRuleError,
  saveIllustrationReport,
} from "./illustration-reports";
import {
  PhotoRuleError,
  photoList,
  photoRemove,
  photoResponse,
  photoSave,
} from "./photo-store";
import { PhotosUnavailable } from "./photo-objects";
import { StoreRuleError, loadServed, saveRecord } from "./store";

/**
 * The bent Fitness iPhone app's API under `/api/app`. Each request carries
 * an OAuth access token that Clerk issued to one of the app's OAuth
 * applications (`FITNESS_DEVICE_CLIENT_IDS`) for the MCP endpoint. Reads
 * need `fitness:read`. Saving a record needs both scopes, since its reply
 * can carry the current record. Photo changes and illustration reports need
 * `fitness:write`. API
 * keys, device keys, other OAuth clients and browser sessions are refused.
 */
type Need = "read" | "write";
const noStore = { "Cache-Control": "no-store" };
/**
 * Body limits. A record change carries the whole record, and valid settings
 * can run to several megabytes, so record changes may use the 4.5 MB a
 * Vercel function accepts. Photos are at most 2 MB before base64.
 */
const limits = {
  record: recordBodyLimit,
  photo: 3 * 1024 * 1024,
  report: 8 * 1024,
};
/** The time authentication may take in all, Clerk lookups included. */
const timing = { authMs: 10_000 };
const defaultTiming = { ...timing };
/** Sets the authentication deadline, or restores the default, for tests. */
export function setAppTimingForTests(changes: Partial<typeof timing> = {}) {
  Object.assign(timing, defaultTiming, changes);
}
class AuthTimeout extends Error {}
/** Waits for `call` until `deadline` on the monotonic clock. */
function until<T>(call: () => Promise<T>, deadline: number): Promise<T> {
  const ms = deadline - performance.now();
  if (ms <= 0) return Promise.reject(new AuthTimeout());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AuthTimeout()), ms);
  });
  return Promise.race([call(), timeout]).finally(() => clearTimeout(timer));
}

function json(value: unknown, status = 200, headers: HeadersInit = {}) {
  return Response.json(value, { status, headers: { ...noStore, ...headers } });
}
function failure(error: string, code: ApiErrorCode, status: number) {
  const headers: HeadersInit =
    status === 401
      ? { "WWW-Authenticate": `Bearer error="invalid_token"` }
      : status === 403 && code === "insufficient_scope"
        ? {
            "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${fitnessScopes.read} ${fitnessScopes.write}"`,
          }
        : {};
  return json({ error, code }, status, headers);
}
const unavailable = () =>
  failure(
    "Account services are unavailable. Try again shortly.",
    "auth_unavailable",
    503,
  );

/**
 * Older builds would fail to read newer records, or save settings without
 * fields they don't know. Builds that predate a code read an unknown one as
 * a failed reply, so this refusal carries only the message they show.
 */
const outdated = () =>
  json(
    {
      error: appOutdatedMessage,
    },
    426,
  );

/**
 * The owner of the request's app token and the records contract the
 * build declares, or the reply that refuses it. Record loads and saves check
 * the contract again in their own transaction.
 */
async function authenticateApp(
  request: Request,
  needs: Need[],
): Promise<
  | { ok: true; owner: string; reader: number }
  | { ok: false; response: Response }
> {
  const refuse = (response: Response) => ({ ok: false as const, response });
  const reader = requestContract(request.headers.get(appContractHeader));
  // Builds older than any minimum this deployment serves update first.
  if (reader < leastAppContract()) return refuse(outdated());
  const deadline = performance.now() + timing.authMs;
  const check = await verifyBearer(request, ["oauth_token"], {
    timeoutMs: timing.authMs,
  });
  if (!check.ok) {
    if (check.failure === "unconfigured" || check.failure === "unavailable")
      return refuse(unavailable());
    return refuse(failure("Sign in to Fitness again.", "unauthorized", 401));
  }
  const { bearer } = check;
  if (!bearer.userId?.startsWith("user_"))
    return refuse(
      failure(
        "Use a token that belongs to a Fitness account.",
        "unauthorized",
        401,
      ),
    );
  if (!bearer.clientId || !deviceClientIds().has(bearer.clientId))
    return refuse(
      failure(
        "Only the bent Fitness app can use this endpoint.",
        "client_not_allowed",
        403,
      ),
    );
  const scopes = needs.map((need) =>
    need === "read" ? fitnessScopes.read : fitnessScopes.write,
  );
  if (!scopes.every((scope) => bearer.scopes.includes(scope)))
    return refuse(
      failure(
        "Approve Fitness read and write access when you sign in.",
        "insufficient_scope",
        403,
      ),
    );
  let email: string | null;
  try {
    const userId = bearer.userId;
    email = await until(() => eligibleEmail(userId), deadline);
  } catch {
    return refuse(unavailable());
  }
  if (!email)
    return refuse(failure(accountAccessMessage(), "not_invited", 403));
  let minimum: number;
  try {
    minimum = await minimumAppContract();
  } catch (error) {
    return refuse(contractFailure(error) ?? serverError(error));
  }
  if (reader < minimum) return refuse(outdated());
  return { ok: true, owner: bearer.userId, reader };
}

/** A JSON body up to `limit` bytes, parsed with `schema`. */
async function readJson<T>(
  request: Request,
  limit: number,
  schema: z.ZodType<T>,
): Promise<{ ok: true; value: T } | { ok: false; response: Response }> {
  const text = await readBodyUpTo(request, limit);
  if (text === null)
    return {
      ok: false,
      response: failure("The request is too large.", "payload_too_large", 413),
    };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {
      ok: false,
      response: failure("Send a JSON body.", "invalid_request", 400),
    };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false,
      response: failure(
        parsed.error.issues[0]?.message ?? "Check the values and try again.",
        "invalid_request",
        400,
      ),
    };
  return { ok: true, value: parsed.data };
}

/**
 * Runs a handler, replying with a safe message for rule errors, 503 while
 * photo storage is unavailable and 500 otherwise.
 */
async function guarded(work: () => Promise<Response>) {
  try {
    return await work();
  } catch (error) {
    const refused = contractFailure(error);
    if (refused) return refused;
    if (
      error instanceof StoreRuleError ||
      error instanceof PhotoRuleError ||
      error instanceof ReportRuleError
    )
      return failure(error.message, "invalid_request", 422);
    if (error instanceof PhotosUnavailable)
      return failure(error.message, "server_error", 503);
    return serverError(error);
  }
}
/**
 * The reply for a records contract this build or deployment can't serve:
 * builds older than the minimum, or a deployment older than the stored
 * contract, ask to update; a database without one is unavailable.
 */
function contractFailure(error: unknown) {
  if (error instanceof ReaderOutdated) return outdated();
  if (error instanceof ContractUnavailable)
    return failure(error.message, "server_error", 503);
  return undefined;
}
function serverError(error: unknown) {
  console.error("fitness.app.failed", {
    name: error instanceof Error ? error.name : typeof error,
  });
  return failure(
    "Fitness had a problem. Try again shortly.",
    "server_error",
    500,
  );
}

function deletionInProgress() {
  return failure(
    "Your Fitness account deletion is in progress.",
    "not_invited",
    403,
  );
}

/** `GET /api/app/records`: the owner and every record. */
export async function handleRecordsLoad(request: Request) {
  const auth = await authenticateApp(request, ["read"]);
  if (!auth.ok) return auth.response;
  return guarded(async () => {
    if (await hasPendingDeletion(auth.owner)) return deletionInProgress();
    // The records and the contract they're served under are read together.
    const served = await loadServed(auth.owner, auth.reader);
    return json({ owner: auth.owner, ...served });
  });
}

/**
 * `POST /api/app/records`: saves one mutation. The reply is the save
 * result, including `conflict` with the current record, as the web app
 * receives it.
 */
export async function handleRecordSave(request: Request) {
  const auth = await authenticateApp(request, ["read", "write"]);
  if (!auth.ok) return auth.response;
  const body = await readJson(request, limits.record, mutationSchema);
  if (!body.ok) return body.response;
  return guarded(async () => {
    if (await hasPendingDeletion(auth.owner)) return deletionInProgress();
    return json(await saveRecord(auth.owner, body.value, auth.reader));
  });
}

/** `GET /api/app/photos`: the owner's equipment photos. */
export async function handlePhotoList(request: Request) {
  const auth = await authenticateApp(request, ["read"]);
  if (!auth.ok) return auth.response;
  return guarded(async () => json({ photos: await photoList(auth.owner) }));
}

/** `POST /api/app/photos`: saves one photo; a repeated ID saves once. */
export async function handlePhotoUpload(request: Request) {
  const auth = await authenticateApp(request, ["write"]);
  if (!auth.ok) return auth.response;
  const body = await readJson(request, limits.photo, PhotoUpload);
  if (!body.ok) return body.response;
  return guarded(async () => json(await photoSave(auth.owner, body.value)));
}

const photoId = z.uuid();

/** `GET /api/app/photos/:id`: the photo's bytes. */
export async function handlePhotoRead(request: Request, id: string) {
  const auth = await authenticateApp(request, ["read"]);
  if (!auth.ok) return auth.response;
  const parsed = photoId.safeParse(id);
  if (!parsed.success)
    return failure("Photo not found.", "invalid_request", 404);
  return guarded(() => photoResponse(auth.owner, parsed.data));
}

/** `DELETE /api/app/photos/:id`: removes the photo. */
export async function handlePhotoDelete(request: Request, id: string) {
  const auth = await authenticateApp(request, ["write"]);
  if (!auth.ok) return auth.response;
  const parsed = photoId.safeParse(id);
  if (!parsed.success)
    return failure("Photo not found.", "invalid_request", 404);
  return guarded(async () => json(await photoRemove(auth.owner, parsed.data)));
}

/**
 * `POST /api/app/illustration-reports`: reports that an exercise
 * illustration looks wrong. The reply's `status` is `updated` when the
 * account already had an open report of that sheet.
 */
export async function handleIllustrationReport(request: Request) {
  const auth = await authenticateApp(request, ["write"]);
  if (!auth.ok) return auth.response;
  const body = await readJson(request, limits.report, IllustrationReport);
  if (!body.ok) return body.response;
  return guarded(async () =>
    json(await saveIllustrationReport(auth.owner, body.value)),
  );
}

/** `GET /api/app/export`: the `bent-fitness-v1` account export. */
export async function handleExport(request: Request) {
  const auth = await authenticateApp(request, ["read"]);
  if (!auth.ok) return auth.response;
  // The export checks the build's contract against the one it reads.
  return guarded(() => exportResponse(auth.owner, auth.reader));
}
