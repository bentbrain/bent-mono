import type { RevocationOutcome } from "@/lib/db/store";

export type AdminResult = RevocationOutcome | "invited" | "already_member";

const messages: Record<AdminResult, string> = {
  invited: "Invite saved. The person gets access when they next connect.",
  already_member:
    "This person already has access. Their invite now shows the new expiry date.",
  revoked: "Access revoked. Their MCP sessions have ended.",
  inactive:
    "Invite withdrawn. No active member matched it, so nobody lost access. Check the members list if you expected someone to.",
  protected:
    "Nothing changed. This account is an administrator in Drive's settings. Remove it there first.",
  not_found: "Nothing changed. That invite or member no longer exists.",
};

export function adminResultMessage(value: unknown): string | null {
  return isAdminResult(value) ? messages[value] : null;
}

/** Returns the browser to the admin page with the outcome of its request. */
export function redirectToAdmin(appUrl: string, result: AdminResult): Response {
  const url = new URL("/admin/invites", appUrl);
  url.searchParams.set("result", result);
  return Response.redirect(url, 303);
}

function isAdminResult(value: unknown): value is AdminResult {
  return typeof value === "string" && Object.hasOwn(messages, value);
}
