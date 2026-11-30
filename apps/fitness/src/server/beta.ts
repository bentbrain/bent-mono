import { hasPendingDeletion } from "./account-deletion";
import { requireOwner } from "./auth";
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
  } catch {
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
