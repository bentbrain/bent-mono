import { expect, test } from "bun:test";
import { revokeToken } from "../src/account/revoke";

function clerk(status: number) {
  const requests: { url: string; body: string }[] = [];
  const request = (async (url: string, init?: RequestInit) => {
    requests.push({ url, body: String(init?.body) });
    return new Response(status === 200 ? "" : JSON.stringify({ error: "temporarily_unavailable" }), { status });
  }) as typeof fetch;
  return { request, requests };
}

test("a revocation Clerk answers with 200 resolves", async () => {
  const { request, requests } = clerk(200);
  await revokeToken(request, "https://clerk.example/oauth/token/revoke", "client_synthetic", "refresh-1");
  expect(requests).toEqual([
    { url: "https://clerk.example/oauth/token/revoke", body: "token=refresh-1&client_id=client_synthetic" },
  ]);
});

test("a revocation Clerk answers with an error rejects, so the token is kept to ask again", async () => {
  const { request } = clerk(503);
  await expect(
    revokeToken(request, "https://clerk.example/oauth/token/revoke", "client_synthetic", "refresh-1"),
  ).rejects.toThrow("503");
});
