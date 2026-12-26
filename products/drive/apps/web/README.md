# Drive web service

Next.js web service for drive.bent.build and tesla.bent.build. It provides authenticated Tesla OAuth, read-only MCP tools and protected account storage.

Install with Bun from the monorepo root. Run development commands from this directory. Configure the required values using `.env.example`; production configuration remains in the existing Vercel project.

## Access

Set both `BENT_DRIVE_ADMIN_GITHUB_USERS` and `BENT_DRIVE_ALLOWED_GITHUB_USERS` explicitly and keep them in protected configuration. Each is a comma-separated list. An entry made only of digits is a GitHub account ID; anything else is a username. Prefer account IDs. A username stays bound to the first account ID that signs in with it.

- People sign in with exactly one verified GitHub account.
- `/admin/invites` lists members and invites. Revoking either one ends the member's MCP sessions and spends their unused authorization codes.
- A revoked member stays revoked, including people on the allowlist, until an administrator invites them again.
- The administrator setting decides who is protected from revocation. To revoke an administrator, remove them from the setting first.

Pages that need a session run on the `APP_URL` host. Requests for them on another Drive host, including the Tesla callback, are redirected there. A Tesla sign-in must finish in the browser and session that approved it.

Keep GitHub-only sign-in and the read-only Tesla scope. `TESLA_SCOPES` can narrow the requested Tesla permissions but not add to them.

## Checks

Run `bun run lint`, `bun run typecheck`, `bun run test`, `bun run test:integration` and `bun run build` before publishing. Point `TEST_DATABASE_URL` at a disposable local Postgres server for the integration tests. Shared Tesla contract and MCP plugin changes also require their package checks.

## Deployment

The Vercel application root is `products/drive/apps/web`. Keep the existing project environment, data store, public Tesla verification key and OAuth callbacks. Database connections to other machines always verify the server certificate. Keep credentials, encryption keys, account data, tokens and vehicle records outside Git.
