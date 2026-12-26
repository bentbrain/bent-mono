# Drive web service

Next.js web service for drive.bent.build and tesla.bent.build. It provides authenticated Tesla OAuth, MCP tools and protected account storage.

Install with Bun from the monorepo root. Run development commands from this directory. Configure the required values using `.env.example`; production configuration remains in the existing Vercel project.

## Access

Set both `BENT_DRIVE_ADMIN_GITHUB_USERS` and `BENT_DRIVE_ALLOWED_GITHUB_USERS` explicitly and keep them in protected configuration. Each is a comma-separated list. An entry made only of digits is a GitHub account ID; anything else is a username. Prefer account IDs. A username stays bound to the first account ID that signs in with it.

- People sign in with exactly one verified GitHub account.
- `/admin/invites` lists members and invites. Revoking either one ends the member's MCP sessions and spends their unused authorization codes.
- A revoked member stays revoked, including people on the allowlist, until an administrator invites them again.
- The administrator setting decides who is protected from revocation. To revoke an administrator, remove them from the setting first.

Pages that need a session run on the `APP_URL` host. Requests for them on another Drive host, including the Tesla callback, are redirected there. A Tesla sign-in must finish in the browser and session that approved it.

Keep GitHub-only sign-in. `TESLA_SCOPES` can narrow the requested Tesla permissions but not add to them. Drive adds `vehicle_cmds` only as described in [Climate changes](#climate-changes).

## Sessions

- A connection lasts up to `MCP_SESSION_TTL_DAYS` (90 by default), however often the client refreshes it. After that the member connects again.
- `/connections` lists a member's connected apps. Disconnecting one ends its session and deletes its Tesla tokens. Revoking the member, or connecting the same app again, does the same.
- Session records are signed, and Tesla tokens are encrypted, with keys derived from `TOKEN_ENCRYPTION_KEY`. Drive refuses a record or token that does not match its signature, member, connection or purpose.
- Each member can make 30 vehicle requests a minute and 500 a day. Everyone together can make 120 a minute and 2,000 a day.
- Client registration allows 10 requests an hour from one network address, and 60 an hour and 200 a day in total.

## Climate changes

Drive reads only, until `CLIMATE_SIGNER_URL` and `CLIMATE_SIGNER_SIGNING_KEY` name a [climate signer](../../services/climate-signer/README.md). The [go-live guide](../../services/climate-signer/GO-LIVE.md) covers the setup. Without both values, or with an invalid one, the climate scope, tools, pages and wording do not appear. `/api/health` reports `mode` as `read-only` or `climate-requests`.

- An app gets the `tesla.climate` scope only if it asks for it, the signer lists the member, and the member ticks the box on the consent page. Tesla's `vehicle_cmds` permission is requested only then. If Tesla does not grant it, the connection is read-only.
- Existing connections keep the scopes they have.
- A connection with `tesla.climate` has access tokens that last 10 minutes, and ends after 7 days at most.
- `tesla_request_climate_change` passes a request to the signer with the member's current Tesla access token. Drive records the request first. The member approves it on the signer's own page.
- Just before a send, the signer calls `/api/commands/grant`. Drive answers that access is active only while the member, connection and session all are.
- `/commands` shows a member's setup, requests and results, and their Drive member ID.
- Each member can call the climate tools 30 times a minute and 500 times a day. The signer has its own, lower limits for requests.

## Replacing the encryption key

To replace the encryption key, move the current value to the front of `TOKEN_ENCRYPTION_PREVIOUS_KEYS`, set a new `TOKEN_ENCRYPTION_KEY` and deploy. Existing sessions keep working. Remove the old key once `MCP_SESSION_TTL_DAYS` have passed. If the old key may be known to someone else, leave it out of `TOKEN_ENCRYPTION_PREVIOUS_KEYS`, and everyone connects again.

## Checks

Run `bun run lint`, `bun run typecheck`, `bun run test`, `bun run test:integration` and `bun run build` before publishing. Point `TEST_DATABASE_URL` at a disposable local Postgres server for the integration tests. Shared Tesla contract and MCP plugin changes also require their package checks.

## Deployment

The Vercel application root is `products/drive/apps/web`. Keep the existing project environment, data store, public Tesla verification key and OAuth callbacks. Database connections to other machines always verify the server certificate. Keep credentials, encryption keys, account data, tokens and vehicle records outside Git.

`/api/health` returns `ok` when the database has the schema this version needs. Until then it returns HTTP 503 with `schema_behind`, and every route that uses the database fails. The release workflow does not promote a build in that state.

## Database changes

Migrations run by hand. `db/schema.sql` only adds to the schema, so the version that is already live keeps working after the migration.

1. **Back up.** Create a branch or snapshot of the production database with the database provider and note its name.
2. **Migrate.** Check out the commit to be released, install dependencies, and run this from this directory. Use the direct (unpooled) connection string.

   ```sh
   DATABASE_URL='<production connection string>' bun run db:migrate
   ```

   It prints the schema version before and after. The migration is one transaction. If it fails, nothing has changed and it can run again.

3. **Check the live version.** `/api/health` still returns `ok`, and `schemaVersion` shows the new number.
4. **Deploy.** Merge the change. If the release stopped because the migration had not run, migrate and rerun the failed job.
5. **Verify.** `/api/health` returns `ok` with a matching `requiredSchemaVersion`. Connect an app and read a vehicle.

### Version 2

Everyone connects their apps again once after this version deploys.

To roll back, restore the previous deployment and leave the database as it is. Then run this SQL, because the previous version cannot read the Tesla tokens that version 2 stored. It covers every connection made under version 2, including sessions renewed since the switch, and leaves later connections alone. It can run again.

```sql
BEGIN;
-- Waits for renewals that are still running.
SELECT COUNT(*) FROM (SELECT id FROM app_users FOR UPDATE) members;
UPDATE oauth_authorization_codes SET used_at = NOW()
  WHERE used_at IS NULL AND connection_id IN
    (SELECT id FROM tesla_connections WHERE client_id IS NOT NULL);
UPDATE oauth_access_tokens SET revoked_at = NOW()
  WHERE revoked_at IS NULL AND connection_id IN
    (SELECT id FROM tesla_connections WHERE client_id IS NOT NULL);
UPDATE oauth_refresh_tokens SET revoked_at = NOW()
  WHERE revoked_at IS NULL AND connection_id IN
    (SELECT id FROM tesla_connections WHERE client_id IS NOT NULL);
COMMIT;
```

Apps connected under version 2 then connect again. Restore the backup only if the data itself is damaged, since it also brings back members and sessions revoked after it was taken.
