import { hasPendingDeletion } from "./account-deletion";
import { OwnerAccessError, requireOwner } from "./auth";
import { testFlightInvite } from "./config";

export async function joinBeta() {
  const headers = { "Cache-Control": "private, no-store" };
  const invite = testFlightInvite();
  if (!invite)
    return new Response("TestFlight enrollment is closed.", {
      status: 404,
      headers,
    });
  try {
    const owner = await requireOwner();
    if (await hasPendingDeletion(owner))
      return new Response(null, {
        status: 302,
        headers: { ...headers, Location: "/delete-account" },
      });
  } catch (error) {
    if (!(error instanceof OwnerAccessError))
      return new Response(
        "Fitness couldn't check your account. Try again shortly.",
        { status: 503, headers: { ...headers, "Retry-After": "30" } },
      );
    return new Response(
      "Sign in with an eligible Fitness account and verify your primary email to join.",
      { status: 403, headers },
    );
  }
  return new Response(null, {
    status: 302,
    headers: { ...headers, Location: invite, "Referrer-Policy": "no-referrer" },
  });
}
