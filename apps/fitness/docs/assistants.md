# Assistants and agents

Fitness runs an MCP server at `/api/mcp`. Tell an assistant what you ate and it logs each item with estimated calories, protein and the nutrients you track, then reports the day's totals. It can also log weigh-ins and runs, change your targets and propose a training plan.

## Tools

| Tool                          | What it does                                                                            |
| ----------------------------- | --------------------------------------------------------------------------------------- |
| `fitness_get_day`             | One day's meals, totals against targets, weigh-in, plan, workouts and runs              |
| `fitness_get_history`         | Daily food, weigh-ins, workouts and runs for up to 62 days                              |
| `fitness_list_saved_meals`    | Saved meals                                                                             |
| `fitness_add_meals`           | Logs meals to a day                                                                     |
| `fitness_update_meal`         | Changes a meal                                                                          |
| `fitness_add_saved_meals`     | Saves meals for one-tap logging                                                         |
| `fitness_update_saved_meal`   | Changes a saved meal                                                                    |
| `fitness_update_food_targets` | Changes calorie and protein targets and which of carbs, fat and fibre to track          |
| `fitness_delete_entries`      | Removes meals, saved meals, runs or weigh-ins by ID                                     |
| `fitness_log_weight`          | Records the day's bodyweight in kg or lb, replacing that date's value                   |
| `fitness_log_run`             | Records a run today or earlier                                                          |
| `fitness_list_exercises`      | The exercise catalogue with equipment, load type, movement pattern, muscles and level   |
| `fitness_get_training_plan`   | The goal, repeating week, routines, dumbbell weights, planning profile and any proposal |
| `fitness_propose_plan`        | Proposes a repeating week and routines for the owner to accept                          |
| `fitness_get_plan_proposal`   | Whether a proposal is pending, accepted, dismissed or replaced                          |

Dates use the account timezone; a tool without a date uses today. Strength workouts are read-only here, so record and correct them in the app.

Reads return each entry's ID and revision. Updates and deletions send the revision they read and fail if the entry changed since. Every change carries a `requestId` chosen by the assistant: retrying with the same ID returns the first result without saving again, and reusing it for different input fails. A failed call saves nothing.

## Scopes

| Scope             | Tools                                                    |
| ----------------- | -------------------------------------------------------- |
| `fitness:read`    | The read tools                                           |
| `fitness:write`   | Adding, changing and removing entries                    |
| `fitness:targets` | `fitness_update_food_targets`                            |
| `fitness:plan`    | The four planning tools and the `set_up_training` prompt |

A token with none of these gets `403 insufficient_scope`. An API key without scopes, such as one made under Manage account, has all four. Without `fitness:read`, write results only confirm what was saved.

A connection keeps the scopes it was approved with. To use a newer scope, remove the connection and connect again.

Every request checks the token and the invitation list. OAuth tokens must name the MCP endpoint as their audience. Browser cookies don't work here.

## Clerk setup

`FITNESS_MCP_URL` sets the endpoint and defaults to `https://fitness.bent.build/api/mcp`. Use `http://127.0.0.1:3025/api/mcp` in development. In each Clerk instance:

1. Add the endpoint under Agents → MCP servers.
2. Under OAuth applications → Scopes, create `fitness:read`, `fitness:write`, `fitness:targets` and `fitness:plan`. Describe each on the consent screen by what it allows, as in the table above.
3. Turn on dynamic client registration. Add `openid`, `profile`, `email` and the four scopes to both the scopes allowed for dynamically registered clients and the default scopes. ChatGPT registers without asking for scopes, so it gets the defaults.
4. Turn on API keys.

Then set `FITNESS_TARGETS_SCOPE=enabled` and `FITNESS_PLAN_SCOPE=enabled`, which add those scopes to what the sign-in asks for. Set each only after step 3, or clients can't sign in.

`/.well-known/oauth-protected-resource` names Clerk as the authorization server, and `/.well-known/oauth-authorization-server` mirrors Clerk's metadata.

## `/llms.txt`

`/llms.txt` tells an assistant how to connect and what each scope allows. With `FITNESS_PLAN_SCOPE=enabled` it also walks the assistant through setting up training, and the signed-out page invites people to send the site to their assistant. If `FITNESS_MCP_URL` isn't a valid endpoint or account services aren't configured, the guide says the connection isn't set up.

## Plans from an assistant

The `set_up_training` prompt has the assistant ask about goals, experience, available days and minutes, equipment and injuries. It builds a plan from `fitness_list_exercises` and sends it with `fitness_propose_plan`.

A plan names catalogue exercises by `id` with `sets`, `min` and `max` reps (seconds for timed exercises) and optional `rest` in seconds. A proposal adds a `summary`, the `schedule` from Monday to Sunday, and optionally a `goal`, `dumbbellsKg` and a `profile` with experience, session length, limitations, equipment, kettlebell sizes and weight increments.

`fitness_propose_plan` refuses unknown fields, exercises outside the catalogue and rep ranges that aren't whole numbers, listing every problem. Warnings, such as an exercise listed twice or equipment the profile doesn't have, come back with the proposal. An account keeps one pending proposal; a new one replaces it.

Nothing changes until the owner opens `/proposal` and accepts. That page shows the plan, its warnings and every setting it changes. Accepting replaces the routines, the repeating week and dated plans from that day on, and sets the goal, dumbbell weights and planning profile. Recorded workouts, food settings and earlier plans stay as they are.

## Browser agents

While you're signed in, the Week, Exercises, Food, Progress and Settings screens register `snapshot`, `query` and `act` tools through WebMCP (`document.modelContext`), using the [UI SDK](https://ui-sdk.dev) agent bridge. An agent built into the browser finds controls by their accessible names and uses the same buttons, links and fields you do.

Controls marked `data-agent-confirm`, such as exporting data, accepting a plan or choosing the cloud version in a conflict, wait until you choose Allow. Signing out removes the tools. Tool names change on every registration, so read the tool list again after reloading or signing in.

The bridge only sees UI SDK components, so build controls from `@bent/ui/sdk/*`. `e2e/agent.spec.ts` checks that each screen's controls are listed and named.
