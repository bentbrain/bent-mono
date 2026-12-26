import { randomUUID } from "node:crypto";

import { auth } from "@clerk/nextjs/server";
import { Data, Effect, Result } from "effect";

import { redirectToAdmin } from "@/app/admin/invites/result";
import { AppConfigService } from "@/lib/config";
import { revokeInvite } from "@/lib/db/store";
import { requireAdminIdentity } from "@/lib/identity";
import { inviteIdSchema } from "@/lib/invites";
import { isSameOriginFormPost } from "@/lib/oauth";
import { runAppResponse } from "@/lib/runtime";

export const runtime = "nodejs";

class RouteParametersError extends Data.TaggedError("RouteParametersError")<{
  message: string;
}> {}

interface RevokeRouteContext {
  params: Promise<{ inviteId: string }>;
}

export async function POST(
  request: Request,
  context: RevokeRouteContext,
): Promise<Response> {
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
    const params = yield* Effect.tryPromise({
      try: () => context.params,
      catch: () =>
        new RouteParametersError({ message: "Could not read the invite ID." }),
    });
    const inviteId = inviteIdSchema.safeParse(params.inviteId);
    if (!inviteId.success) {
      return Response.json({ error: "invalid_invite" }, { status: 400 });
    }
    const outcome = yield* revokeInvite(
      inviteId.data,
      randomUUID(),
      identityResult.success.clerkUserId,
      config.accessPolicy,
    );
    return redirectToAdmin(config.appUrl, outcome);
  }).pipe(Effect.withSpan("admin.invite.revoke"));

  return await runAppResponse("route.admin.invites.revoke", program, {
    "http.request.method": request.method,
  });
}
