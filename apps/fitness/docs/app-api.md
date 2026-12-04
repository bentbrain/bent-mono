# iPhone app API

The bent Fitness iPhone app reads and changes the account through `/api/app`.

## Authentication

Send an OAuth access token as `Authorization: Bearer <token>`. The token must name the MCP endpoint as its audience, come from an OAuth application listed in `FITNESS_DEVICE_CLIENT_IDS` and belong to an invited account. Reads need `fitness:read`. Saving a record needs `fitness:read` and `fitness:write`, and photo changes and illustration reports need `fitness:write`. API keys, device keys, other OAuth applications and browser cookies are refused.

## Contract version

Each request sends `X-Fitness-Contract` with the highest records version the build can read. The current app sends 5. Fitness serves the records version its database stores and up, 4 until the contract raise in the [release steps](../README.md#records-contract) stores 5. `GET /api/contract`, which needs no token, answers `{"highest", "minimum", "deployment", "database", "nonce", "schema"}`:

- `highest`: the highest version the deployment understands.
- `minimum`: the minimum it serves now, the version the database stores and at least 4.
- `deployment`: the Vercel deployment that answered, `dpl_…`, or `null` outside Vercel.
- `database`: the identity of the database it reads, a UUID `schema.sql` generates once.
- `nonce`: the UUID the last contract raise run stored in that database, or `null`.
- `schema`: the schema that holds Fitness's tables, which the deployment is configured to read with `FITNESS_DATABASE_SCHEMA` (`public` when unset).

It answers `503` with `{"error"}` when the database holds no stored contract, holds one newer than the deployment understands, or the role it connects as lacks a privilege loads and saves need, and until `schema.sql` adds every column it reads, `database_id` and `raise_nonce` included, and the indexes it uses to find receipts.

| Version | Adds                                                                                                                               |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 2       | Carbs, fat and fibre on meals and saved meals, and the tracked nutrients                                                           |
| 3       | Load types on custom exercises, and the planning profile in settings                                                               |
| 4       | Exercises an assistant wrote for the account (`customExercises`) and those switched to the catalogue (`exerciseLinks`) in settings |
| 5       | Routines, dated plans, links and workouts that use the 20 barbell, machine, cable and bodyweight exercises in the catalogue        |
| 6       | Named runs with ordered time or distance steps and optional pace ranges, either recurring or dated                                 |

A request without the header counts as version 1. An older build gets `426` asking to update the app, and keeps its queued changes. Fitness refuses any save, from any client, that would need a version newer than the minimum it serves, so every stored record stays readable. Each load and save reads the minimum in the same transaction as the records, so a raise applies between requests, never part way through one.

## Routes

- `GET /api/app/records` returns `{"owner", "records", "contract"}`: every record in the account, and in `contract` the minimum records version Fitness serves, which the app compares with its own before offering newer fields.
- `POST /api/app/records` saves one change: `{"id", "revision", "operationId", "data"}`, with `data: null` to remove the record. It returns `{"status": "saved", "record"}`, or `{"status": "conflict", "current"}` when the revision is out of date. Every reply to a save also has `contract`, the records contract Fitness stores, read in that save's own transaction, so the app keeps snapshots that earlier builds can read. A first save's reply also has `"first": true`. Once a save succeeds, repeating it with the same `operationId` returns `"status": "saved"` and `"record": null` with `"replayed": {"current"}`, the record as Fitness has it now, or `null` once it's removed. Earlier releases put the first reply's `record` there; the app keeps `replayed.current` either way. A reply with neither, from a release before these fields, may be either: the app keeps the change queued, unsent and out of view, until a load that starts after the reply shows how Fitness has it. It runs that load with its next retry, every 30 seconds while anything is queued. Reusing that ID for a different mutation gets `422`. A conflict records nothing, so retry it with a new ID after loading the current record.
- `GET /api/app/photos` lists equipment photos as `{"photos": [{"id", "name", "type"}]}`. `POST /api/app/photos` saves one as `{"id", "name", "type", "base64"}`, once per `id`. Photos are JPEG, PNG or WebP up to 2 MB, and an account keeps up to 20. `GET` and `DELETE /api/app/photos/<id>` read and remove one. Reading a photo answers `503` with plain text while photo storage is unavailable.
- `POST /api/app/illustration-reports` reports that an exercise illustration looks wrong: `{"exercise", "revision", "reason", "note"}`, where `revision` is the guide's illustration revision the app shows, `reason` is `video`, `body`, `equipment`, `labels` or `other`, and `note` is optional text up to 280 characters, required for `other`. It returns `{"status": "sent"}`, or `{"status": "updated"}` when the account already had an open report of that sheet, which now has the new reason and note. An exercise without an illustration, or a revision Fitness doesn't serve, gets `422`.
- `GET /api/app/export` returns the same `bent-fitness-v1` file as Settings → Export.

## Errors

| Reply                    | Cause                                                                                           |
| ------------------------ | ----------------------------------------------------------------------------------------------- |
| `400 invalid_request`    | The body isn't JSON or fails validation; `error` names the first problem                        |
| `401 unauthorized`       | The token is missing, unknown, expired or for another audience. Sign in again                   |
| `403 client_not_allowed` | The token's OAuth application isn't in `FITNESS_DEVICE_CLIENT_IDS`                              |
| `403 insufficient_scope` | The token lacks a scope the route needs                                                         |
| `403 not_invited`        | The account's verified primary email isn't on the invitation list                               |
| `413 payload_too_large`  | A record change over 4.5 MB, a photo request body over 3 MB or a report over 8 KB               |
| `422 invalid_request`    | A record, photo or report rule refused the change; `error` is safe to show                      |
| `426`                    | The app is older than Fitness serves. Update it; queued changes stay on the phone               |
| `503 server_error`       | Photo storage isn't available for an upload or export; `error` is safe to show                  |
| `503 auth_unavailable`   | Clerk didn't answer within 10 seconds, or account services aren't configured. Try again shortly |
