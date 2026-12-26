import { randomUUID } from "node:crypto";

import { auth } from "@clerk/nextjs/server";
import { Effect, Result } from "effect";

import { redirectToAdmin } from "@/app/admin/invites/result";
import { AppConfigService, reveal } from "@/lib/config";
import { fingerprint } from "@/lib/crypto";
import { createInvite } from "@/lib/db/store";
import { requireAdminIdentity } from "@/lib/identity";
import { createInviteInputSchema } from "@/lib/invites";
import { isSameOriginFormPost } from "@/lib/oauth";
import { readRequestForm } from "@/lib/request-body";
import { runAppResponse } from "@/lib/runtime";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  await auth.protect();
  const program = Effect.gen(function* () {
    const config = yield* AppConfigService;
    if (!isSameOriginFormPost(request, config)) {
      return Response.json({ error: "forbidden" }, { status: 403 });
    }
    const identityResult = yield* Effect.result(requireAdminIdentity);
    if (Result.isFailure(identityResult)) {
      return Response.json({ error: "forbidden" }, { status: 403 });
    }
    const formResult = yield* Effect.result(readRequestForm(request, 4_096));
    if (Result.isFailure(formResult)) {
      return Response.json(
        { error: "invalid_invite" },
        { status: formResult.failure.reason === "too_large" ? 413 : 400 },
      );
    }
    const parsed = createInviteInputSchema.safeParse(formResult.success);
    if (!parsed.success) {
      return Response.json(
        { error: "invalid_invite", issues: parsed.error.flatten().fieldErrors },
        { status: 400 },
      );
    }
    const nowEpoch = Math.floor(Date.now() / 1_000);
    const expiresAtEpoch = nowEpoch + parsed.data.expiresInDays * 24 * 60 * 60;
    const invite = yield* createInvite(
      randomUUID(),
      parsed.data.githubAccount,
      expiresAtEpoch,
      randomUUID(),
      identityResult.success.clerkUserId,
      fingerprint(
        "github-account",
        parsed.data.githubAccount,
        reveal(config.tokenEncryptionKey),
      ),
    );
    return redirectToAdmin(
      config.appUrl,
      invite.status === "accepted" ? "already_member" : "invited",
    );
  }).pipe(Effect.withSpan("admin.invite.create"));

  return await runAppResponse("route.admin.invites.create", program, {
    "http.request.method": request.method,
  });
}
