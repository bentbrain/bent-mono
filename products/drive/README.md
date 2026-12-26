# Drive

Bent Drive Copilot is a Tesla MCP server for ChatGPT, with a Codex plugin package for local development. It reads vehicle status. An owner can also set up climate changes, which a member approves one at a time with a passkey.

Open [drive.bent.build](https://drive.bent.build) for the overview and [drive.bent.build/docs](https://drive.bent.build/docs) for the connection guide. Connecting requires an invited GitHub account and a Tesla account.

<img src="../../apps/www/assets/screenshots/drive-desktop.webp" width="720" alt="Drive website on desktop with an overview and the three connection steps.">

- Exposes an OAuth 2.1 MCP endpoint at `https://drive.bent.build/mcp` with dynamic client registration and S256 PKCE. Before a client connects, a consent page shows its registered name when it gave one, its return address, registration time and requested scope, and the signed-in user approves or denies it.
- Provides two read-only tools: `tesla_list_vehicles` and `tesla_get_vehicle_status` (battery, estimated range, charging, locks, cabin climate and Sentry state).
- Requests only Tesla's read-only vehicle scope (`openid offline_access vehicle_device_data`), unless climate changes are set up and the member chooses them. It cannot unlock, start or move a vehicle.
- With a configured [climate signer](services/climate-signer/README.md), offers a separate `tesla.climate` scope and two more tools. `tesla_request_climate_change` asks for a cabin temperature or Pet Mode, and `tesla_get_climate_request` reads the result. Neither can approve or send a change. The [go-live guide](services/climate-signer/GO-LIVE.md) has the setup.
- Encrypts rotating Tesla tokens per connection in Postgres, and deletes them when the connection ends. Members can end a connection at `/connections`. Members are identified by their numeric GitHub account ID. Revoking a member or an invite ends their MCP sessions, and access returns only with a new invite.

## Workspace layout

| Path                                                           | Package                                             | Role                                                                                                                     |
| -------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| [`apps/web`](apps/web/README.md)                               | `@bent-build/drive-copilot-web`                     | Next.js web service for `drive.bent.build` and `tesla.bent.build`, handling Clerk/GitHub sign-in, Tesla OAuth and `/mcp` |
| `packages/tesla-contracts`                                     | `@bent-build/tesla-contracts`                       | Shared Zod schemas and TypeScript contracts                                                                              |
| [`plugins/tesla-bridge`](plugins/tesla-bridge/README.md)       | `@tesla-bridge/mcp-server`                          | Codex plugin (`tesla-copilot` skill and `.mcp.json`) plus local stdio and HTTP MCP server tooling                        |
| `tooling/eslint`, `tooling/typescript`                         | `@bent-build/eslint-config`, `@bent-build/tsconfig` | Shared lint and TypeScript configuration                                                                                 |
| [`services/climate-signer`](services/climate-signer/README.md) | Go module                                           | Approval page and signer for climate changes. Commands are off by default                                                |

## Development

Use Node 24 and Bun 1.4.5. Install dependencies once from the monorepo root, then copy [`apps/web/.env.example`](apps/web/.env.example) to `apps/web/.env.local`:

```sh
bun install --frozen-lockfile
cd products/drive/apps/web
cp .env.example .env.local
```

Configure `apps/web/.env.local` before migrating or starting the server:

- Replace the example production URLs (`APP_URL` and `TESLA_REDIRECT_URI` default to `https://drive.bent.build`) with your local or development origin and matching registered Tesla callback (`<APP_URL>/auth/tesla/callback`). Set `ALLOW_LOCAL_OAUTH_REDIRECTS=true` when testing loopback OAuth redirects locally.
- Point `DATABASE_URL` at a dedicated development Postgres database and set `TOKEN_ENCRYPTION_KEY`.
- Set Clerk development keys, Tesla Fleet API credentials and both `BENT_DRIVE_ADMIN_GITHUB_USERS` and `BENT_DRIVE_ALLOWED_GITHUB_USERS` explicitly. Both take comma-separated GitHub account IDs or usernames.

Then run the migrations and start the development server:

```sh
bun run db:migrate
bun run dev
```

Keep all credentials, encryption keys, account data, tokens and vehicle records outside Git.

## Checks

Run checks for the web service and its supporting packages from their directories or via Turbo from the monorepo root:

```sh
bun run --cwd products/drive/apps/web lint
bun run --cwd products/drive/apps/web typecheck
bun run --cwd products/drive/apps/web test
TEST_DATABASE_URL=postgres://localhost/postgres bun run --cwd products/drive/apps/web test:integration
bun run --cwd products/drive/apps/web build
bun run --cwd products/drive/packages/tesla-contracts test
bun run --cwd products/drive/plugins/tesla-bridge test
bun run --cwd products/drive knip
```

The integration tests need a disposable local Postgres server. Each test file creates its own database and removes it afterwards.

## Deployment

The web service deploys to Vercel from `products/drive/apps/web` using Node 24, the pinned Bun bootstrap and the root lockfile. Preserve the existing Vercel project environment, database, public Tesla verification key and OAuth callbacks. Production releases use the root `bun run release:vercel` workflow with `Release qualification`. Git branches and pull requests do not get preview deployments.

The release workflow promotes a build only when its `/api/health` reports `ok`. That needs the current database schema, so run a pending migration before merging the change that needs it. [Database changes](apps/web/README.md#database-changes) has the steps.
