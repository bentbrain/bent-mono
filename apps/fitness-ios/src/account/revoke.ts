/**
 * Asks Clerk to revoke a refresh token (RFC 7009). Clerk answers 200 once
 * the token is revoked, or was already invalid; any other answer rejects, so
 * the caller keeps the token to ask again.
 */
/** The part of `fetch` that revocation uses. */
export type RevokeRequest = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number }>;

export async function revokeToken(
  request: RevokeRequest,
  endpoint: string,
  clientId: string,
  token: string,
): Promise<void> {
  const response = await request(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token, client_id: clientId }).toString(),
  });
  if (!response.ok) throw new Error(`Clerk could not revoke the sign-in (${response.status}).`);
}
