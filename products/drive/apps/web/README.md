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

## Sessions

- A connection lasts up to `MCP_SESSION_TTL_DAYS` (90 by default), however often the client refreshes it. After that the member connects again.
- Each authorization code and refresh token works once. An app that repeats a renewal it already sent has to reconnect.
- `/connections` lists a member's connected apps. Disconnecting one ends its session and deletes its Tesla tokens. Revoking the member, or connecting the same app again, does the same.
- Session records are signed, and Tesla tokens are encrypted, with keys derived from `TOKEN_ENCRYPTION_KEY`. Drive refuses a record or token that does not match its signature, member, connection or purpose.
- Each member can make 30 vehicle requests a minute and 500 a day. Everyone together can make 120 a minute and 2,000 a day.
- Client registration allows 10 requests an hour from one network address, and 60 an hour and 200 a day in total.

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
5. **Verify.** `/api/health` returns `ok` with a matching `requiredSchemaVersion`. Connect an app and read a vehicle. For version 2, do this right after the deploy: the first connection starts the week that the rollback SQL below checks.

### Version 2

Everyone connects their apps again once after this version deploys.

To roll back, leave the database as it is and follow these steps:

1. Run the SQL below while version 2 is still live.
2. Restore the previous deployment.
3. Run the same SQL again, to cover apps that connected in between.
4. Check that `/api/health` returns `ok`.

The SQL ends every connection made under version 2, because the previous version cannot read its Tesla tokens. Connections from before version 2 work again for a rollback within a week of the first version 2 connection. After that week the SQL ends them too. Connections made after the rollback stay, also when the SQL runs again.

```sql
BEGIN;
-- Waits for renewals that are still running.
SELECT COUNT(*) FROM (SELECT id FROM app_users FOR UPDATE) members;
CREATE TEMP TABLE ended_connections ON COMMIT DROP AS
  SELECT id FROM tesla_connections earlier
  -- Only version 2 stores a client_id.
  WHERE client_id IS NOT NULL
    -- Earlier connections, once version 2 has been in use for a week.
    OR EXISTS (
      SELECT 1 FROM tesla_connections current
      WHERE current.client_id IS NOT NULL
        AND current.created_at > earlier.created_at
        AND current.created_at < NOW() - INTERVAL '7 days'
    );
UPDATE oauth_authorization_codes SET used_at = NOW()
  WHERE used_at IS NULL AND connection_id IN (SELECT id FROM ended_connections);
UPDATE oauth_access_tokens SET revoked_at = NOW()
  WHERE revoked_at IS NULL AND connection_id IN (SELECT id FROM ended_connections);
UPDATE oauth_refresh_tokens SET revoked_at = NOW()
  WHERE revoked_at IS NULL AND connection_id IN (SELECT id FROM ended_connections);
COMMIT;
```

Apps whose connection ended then connect again. Restore the backup only if the data itself is damaged, since it also brings back members and sessions revoked after it was taken.
