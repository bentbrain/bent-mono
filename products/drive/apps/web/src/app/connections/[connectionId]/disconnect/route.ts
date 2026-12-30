import { auth } from "@clerk/nextjs/server";
import { Data, Effect } from "effect";

import { AppConfigService } from "@/lib/config";
import { disconnect } from "@/lib/db/connections";
import { isSameOriginFormPost } from "@/lib/oauth";
import { runAppResponse } from "@/lib/runtime";

export const runtime = "nodejs";

class RouteParametersError extends Data.TaggedError("RouteParametersError")<{
  message: string;
}> {}

interface DisconnectRouteContext {
  params: Promise<{ connectionId: string }>;
}

export async function POST(
  request: Request,
  context: DisconnectRouteContext,
): Promise<Response> {
  const { userId } = await auth.protect();
  const program = Effect.gen(function* () {
    const config = yield* AppConfigService;
    if (!isSameOriginFormPost(request, config)) {
      return Response.json({ error: "forbidden" }, { status: 403 });
    }
    const { connectionId } = yield* Effect.tryPromise({
      try: () => context.params,
      catch: () =>
        new RouteParametersError({
          message: "Could not read the connection ID.",
        }),
    });
    const isEnded = yield* disconnect(connectionId, userId);
    const url = new URL("/connections", config.appUrl);
    url.searchParams.set("result", isEnded ? "disconnected" : "not_found");
    return Response.redirect(url, 303);
  }).pipe(Effect.withSpan("connection.disconnect"));

  return await runAppResponse("route.connections.disconnect", program, {
    "http.request.method": request.method,
  });
}
