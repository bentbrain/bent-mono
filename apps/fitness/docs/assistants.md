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

`fitness_get_day` and `fitness_list_saved_meals` return each meal, saved meal, run and weigh-in with its ID and revision; `fitness_get_history` returns daily summaries only. Updates and deletions send the revision they read and fail if the entry changed since.

Every change carries a `requestId` chosen by the assistant. Retrying with the same ID returns the first result without saving again, and reusing it for different input fails. A failed call saves nothing.

`fitness_add_saved_meals` skips meals already saved with the same name and values when the token has `fitness:read`. Without it, the call only skips repeats within its own list. Retry with the same access: a retry after the connection gains or loses `fitness:read` fails with the request ID error.

## Scopes

| Scope             | Allows                                                                                                                                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fitness:read`    | Reading meals, saved meals, bodyweight, runs, planned training, workouts with their sets and notes, the goal and food targets                                                                             |
| `fitness:write`   | Adding, changing and removing meals, saved meals, bodyweight and runs                                                                                                                                     |
| `fitness:targets` | Changing the calorie and protein targets, which of carbs, fat and fibre are tracked, and each tracked nutrient's daily target, through `fitness_update_food_targets`                                      |
| `fitness:plan`    | Reading the training plan, the planning profile with its injury and limitation notes, and proposal summaries, and proposing new plans to accept: the four planning tools and the `set_up_training` prompt |

A token with none of these gets `403 insufficient_scope`. An API key without scopes, such as one made under Manage account, has all four. Without `fitness:read`, write results only confirm what was saved.

A connection keeps the scopes it was approved with. To use a newer scope, remove the connection and connect again.

Every request checks the token and the invitation list. OAuth tokens must name the MCP endpoint as their audience. Browser cookies don't work here.

## Clerk setup

`FITNESS_MCP_URL` sets the endpoint and defaults to `https://fitness.bent.build/api/mcp`. Use `http://127.0.0.1:3025/api/mcp` in development. In each Clerk instance:

1. Add the endpoint under Agents → MCP servers.
2. Under OAuth applications → Scopes, create `fitness:read`, `fitness:write`, `fitness:targets` and `fitness:plan`. Use each scope's Allows column above as its consent screen description, so people see what an assistant can read and change.
3. Turn on dynamic client registration. Add `openid`, `profile`, `email` and the four scopes to both the scopes allowed for dynamically registered clients and the default scopes. ChatGPT registers without asking for scopes, so it gets the defaults.
4. Turn on API keys.

Then set `FITNESS_TARGETS_SCOPE=enabled` and `FITNESS_PLAN_SCOPE=enabled`, which add those scopes to what the sign-in asks for. Set each only after step 3, or clients can't sign in.

`/.well-known/oauth-protected-resource` names Clerk as the authorization server, and `/.well-known/oauth-authorization-server` mirrors Clerk's metadata.

## `/llms.txt`

`/llms.txt` tells an assistant how to connect and what each scope allows. With `FITNESS_PLAN_SCOPE=enabled` it also walks the assistant through setting up training. When the endpoint is also HTTPS on a public domain name, the signed-out page invites people to send the site to their assistant; for other endpoints the guide points to assistants on the same computer or network. If `FITNESS_MCP_URL` isn't a valid endpoint or account services aren't configured, the guide says the connection isn't set up.

## Plans from an assistant

The `set_up_training` prompt has the assistant ask about goals, experience, available days and minutes, equipment and injuries. It builds a plan from `fitness_list_exercises` and sends it with `fitness_propose_plan`.

A plan names catalogue exercises by `id` with `sets`, `min` and `max` reps (seconds for timed exercises) and optional `rest` in seconds. A proposal adds a `summary`, the `schedule` from Monday to Sunday, and optionally a `goal`, `dumbbellsKg` and a `profile` with experience, session length, limitations, equipment, kettlebell sizes and weight increments.

`fitness_propose_plan` refuses unknown fields, exercises outside the catalogue and rep ranges that aren't whole numbers, listing every problem. Warnings, such as an exercise listed twice or equipment the profile doesn't have, come back with the proposal. The owner must have set up Fitness first, so proposals fail on an account without settings. An account keeps one pending proposal; a new one replaces it.

Nothing changes until the owner opens `/proposal` and accepts. That page shows the plan, its warnings and every setting it changes. Accepting replaces the routines, the repeating week and dated plans from that day on, and sets the goal, dumbbell weights and planning profile fields the proposal supplies. A supplied `incrementsKg` replaces all the weight increments, so load types it leaves out go back to their defaults. Other values it leaves out, recorded workouts, food settings and earlier plans stay as they are. Dismissing changes nothing.

## Browser agents

While you're signed in, the Week, Exercises, Food, Progress and Settings screens register `snapshot`, `query` and `act` tools through WebMCP (`document.modelContext`), using the [UI SDK](https://ui-sdk.dev) agent bridge. An agent built into the browser finds controls by their accessible names and uses the same buttons, links and fields you do. When a name matches more than one control, the step fails and lists each control's ref, and the agent can send the step again with one of them.

On the workout screen, the agent can enter set values, tick Controlled, mark sets Done or Skip, write session notes and choose a rest length. It opens and closes sections such as Rest controls, Manage saved meals and each routine in Settings itself. Its set values and notes save straight away and must be written the way the field shows them, such as `12.5`. Values you've typed stay on this device until you leave the set or field. The agent is told when a value it asks for is one you typed and haven't saved, and it can't clear a set value or the rest length.

Controls marked `data-agent-confirm` wait until you choose Allow in the app: exporting data, accepting or dismissing a plan, choosing the cloud version in a conflict, and every remove, discard, restore and reset. Once you allow one, it doesn't ask you again in the page. The agent can't see or answer that question, or the questions the app asks you when you press those controls yourself, and the step is refused while another modal sheet is open. Signing out removes the tools; a call still running then returns no page content and its remaining steps are refused. The account pages under `/account` register no tools. Tool names change on every registration, so read the tool list again after reloading or signing in.

The bridge only sees UI SDK components, so build controls from `@bent/ui/sdk/*`. `e2e/agent.spec.ts` checks that each screen's controls are listed and named.
