# Assistants and agents

Fitness runs an MCP server at `/api/mcp`. Tell an assistant what you ate and it logs each item with estimated calories, protein and the nutrients you track, then reports the day's totals. It can also log weigh-ins and runs, change your targets and propose a training plan.

## Tools

| Tool                          | What it does                                                                                               |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `fitness_get_day`             | One day's food, weigh-in, plan, workouts and runs, with optional section selection                         |
| `fitness_get_history`         | Daily food, weigh-ins, workouts and runs for up to 62 days                                                 |
| `fitness_search_meals`        | Logged or saved meals matching part of a name                                                              |
| `fitness_search_workouts`     | Completed strength workouts filtered by workout or exercise, with optional matching sets                   |
| `fitness_list_schedule`       | Scheduled strength and run sessions by date, type or status                                                |
| `fitness_get_protein_summary` | Days with and without logged meals and days at the current protein target                                  |
| `fitness_get_trends`          | Two to four weeks of weight, logged intake and completed training                                          |
| `fitness_get_weekly_training` | Weekly planned and completed runs and strength sessions                                                    |
| `fitness_review_runs`         | Weekly pace comparisons for completed runs matched to their plans                                          |
| `fitness_help`                | Tool schema version, usage guide and connection permissions                                                |
| `fitness_list_saved_meals`    | Saved meals                                                                                                |
| `fitness_add_meals`           | Logs meals to a day, with optional compact totals                                                          |
| `fitness_update_meal`         | Changes a meal                                                                                             |
| `fitness_add_saved_meals`     | Saves meals for one-tap logging                                                                            |
| `fitness_update_saved_meal`   | Changes a saved meal                                                                                       |
| `fitness_update_food_targets` | Changes calorie and protein targets and which of carbs, fat and fibre to track                             |
| `fitness_delete_entries`      | Removes meals, saved meals, runs or weigh-ins by ID                                                        |
| `fitness_undo_last_addition`  | Removes a connection's latest unchanged addition batch                                                     |
| `fitness_log_weight`          | Submits the day's bodyweight in kg or lb                                                                   |
| `fitness_log_run`             | Records a run today or earlier                                                                             |
| `fitness_list_exercises`      | The exercise catalogue, with optional name, muscle and equipment filters                                   |
| `fitness_get_training_plan`   | The goal, repeating week, routines, dumbbell weights, custom exercises, planning profile and any proposal  |
| `fitness_propose_plan`        | Proposes a repeating week and routines, with any custom exercises they use, for the owner to accept        |
| `fitness_get_plan_proposal`   | Whether a proposal is pending, accepted, dismissed or replaced                                             |
| `fitness_update_run_cues`     | Sets whether Apple Watch speaks run cues when iPhone can't play them through headphones or Bluetooth audio |

Dates use the account timezone. Single-day tools default to today. Strength workouts are read-only in MCP. Record and correct them in Fitness.

`fitness_get_day` and `fitness_list_saved_meals` return each meal, saved meal, run and weigh-in with its ID and revision; `fitness_get_history` returns daily summaries only. Updates and deletions send the revision they read and fail if the entry changed since.

Every change carries a `requestId` chosen by the assistant. Retry with the same connection, access and ID within 30 days to get the first result, or at any time for a plan proposal. A later retry fails and changes nothing, so check the entry in Fitness and send a new ID for a new change. Reusing that ID with different inputs, or from the same OAuth application after its access changed, fails. If an earlier version of Fitness already saved the request, check the entry in Fitness before submitting it again. A failed call saves nothing.

`fitness_add_saved_meals` skips meals already saved with the same name and values when the token has `fitness:read`. A write-only token skips repeats within the list it sends.

## Targeted reads

- Search logged meals with `fitness_search_meals` and `query: "chicken"` to find names such as "Grilled Chicken Bowl" or "Roast chicken". The match is case-insensitive and checks the text in the name. Use `source: "saved"` for saved meals, or `from` and `to` to narrow the dates of logged meals. Each match has the ID and revision needed for an edit.
- Use `fitness_search_workouts` with `exercise: "bench press"`, `includeSets: true` and `limit: 1` to get the sets for the latest matching session. Use the exact `exerciseId` to distinguish variants. Exercise matches require at least one completed set and use corrected workout results.
- Use `fitness_list_schedule` with `type: "run"`, `status: "planned"` and `limit: 1` for the next run in the date range. The range defaults to seven calendar days starting today. If there are no matches, set a later `to` date to search farther ahead. Use `includeDetails: true` with `fitness:plan` for structured run steps or the strength routine.
- Use `fitness_get_day` with `sections: ["food"]` to read meals, totals and tracked nutrients. `fitness_add_meals` returns the new entries and, with read access, the updated totals and remaining targets. Send `verbose: true` to include the full meal list.
- Use `fitness_list_exercises` with `includeOptions: false` to get matching exercises without the lists of equipment and custom movement codes.
- Use `fitness_get_protein_summary` for up to 62 days. It applies the current target to each date with logged meals and counts dates without meals separately.

- Use `fitness_get_day` with `view: "food-summary"` for meal names, intake and remaining targets. If protein is still due, the summary includes how many grams remain.
- Use `fitness_get_trends` for 2 to 4 seven-day periods ending on `to` or today. Intake averages use days with meals. Weight averages use recorded weigh-ins. Training includes completed strength sets, run distance and run duration.
- With read access, link a logged run to its planned run by passing the session's `id` from `fitness_list_schedule` as `planSessionId` in `fitness_log_run`. Linking needs `runLinksSaved: true` from `fitness_help`; until then Fitness refuses it and the run can be logged without the link. Fitness also refuses a session that isn't a run on that date or already has a result.
- Use `fitness_get_weekly_training` for planned and completed counts for the week containing `date`. With read and plan access, use `fitness_review_runs` to compare matched runs with their current pace targets. Plan access also includes pace comparisons in linked run receipts. A run needs a recorded distance and the same target pace range on every step for a comparison. The review counts faster runs whose planned names start with "Easy".

Meal search, workout search and schedule results default to 10 matches per page. Pass `nextCursor` as `cursor` with the same filters to read the next page. Schedule listings include the repeating plan from its start date and added sessions on their own dates. After a settings edit, start a schedule listing again with the same date range and omit the cursor. Meal and workout searches cover all available dates when both date filters are omitted.

## Scopes

In `fitness_get_day`, the plan, in the full day or the `plan` section, returns each added session's ID, type and name with `fitness:read`, and its run steps or routine with `fitness:plan`.

| Scope             | Allows                                                                                                                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fitness:read`    | Reading meals, saved meals, bodyweight, runs, planned training, workouts with their sets and notes, the goal and food targets                                                                                                                           |
| `fitness:write`   | Adding, changing and removing meals, saved meals, bodyweight and runs                                                                                                                                                                                   |
| `fitness:targets` | Changing the calorie and protein targets, which of carbs, fat and fibre are tracked, and each tracked nutrient's daily target, through `fitness_update_food_targets`                                                                                    |
| `fitness:plan`    | Reading the training plan, the planning profile with its injury and limitation notes, and proposal summaries, proposing new plans to accept, and choosing whether Apple Watch speaks run cues: the five planning tools and the `set_up_training` prompt |

A token with none of these gets `403 insufficient_scope`. An API key without scopes, such as one made under Manage account, has all four. With write access alone, use that connection's receipts to update or remove entries it created. Once the app, another device or another connection changes one of those entries, only a connection with read and write access can change it. To update earlier entries or a weigh-in entered elsewhere, reconnect with read and write access.

A write-only weigh-in receipt echoes the submitted date and weight. Check Fitness to confirm the weigh-in was saved. To change a weigh-in this connection logged, call `fitness_log_weight` again for the same date, then check Fitness. If Fitness still shows the earlier weight, change it in Fitness or reconnect with read and write access. Remove weigh-ins in Fitness. Weigh-ins from the app and other connections keep their values in write-only mode.

A connection keeps the scopes it was approved with. To use a newer scope, remove the connection and connect again.

An OAuth connection is an OAuth application together with the access approved for it. Every grant one application holds for an account with the same access counts as the same connection, such as a reconnect or one client registration used on several devices: they share receipts, undo and the entries a write-only connection can change. A grant of that application with other access is a different connection. Each API key is its own connection.

Every request checks the token and the account's verified primary email. In invitation-only mode, that address must be on the invitation list. OAuth tokens must name the MCP endpoint as their audience. Browser cookies don't work here.

## Logging a saved meal

With read and write access, call `fitness_search_meals` with `source: "saved"` to find the saved meal, then pass its ID as `savedMealId` in `fitness_add_meals`. Include the `revision` to check you are logging the same version you read. Omit the portion for one saved serving, send `quantity: 0.67` for 67% of a serving, or send `portion: { "grams": 60, "servingGrams": 90 }` for 60 g of a 90 g serving. Use either `quantity` or `portion`.

Fitness copies the saved name and scales calories, protein and all recorded nutrients. The grams in the saved serving come from the caller. You can mix saved meals and meals with manually entered nutrition in the same call.

When `fitness_help` reports `mealDetailsSaved: true`, a saved meal can carry `servingGrams`. Pass `grams: 140` with its saved ID to log 140 g using the saved serving weight. Use `nutrition` to record a `source` of `label`, `database` or `estimate`, with optional `low`, `medium` or `high` confidence. Copies preserve the source. An edit to the nutrition or an existing serving weight clears the source unless the edit supplies a new one. Saved meals can have separate entries for different serving weights or nutrition sources.

Use `match: "similar"` when searching saved meals to match words in a different order and allow small typos. Choose the intended match before logging its ID. To repeat a logged meal, such as yesterday's breakfast, pass its `loggedMealId` and optional `revision` to `fitness_add_meals`. When a meal reaches three distinct logged days with the same name and nutrition, the receipt can suggest saving it.

Use `fitness_undo_last_addition` with a new `requestId` to remove the latest addition batch from this connection. It removes all entries together when their revisions still match the original receipt.

## Clerk setup

`FITNESS_MCP_URL` sets the endpoint and defaults to `https://fitness.bent.build/api/mcp`. Use `http://127.0.0.1:3025/api/mcp` in development. In each Clerk instance:

1. Add the endpoint under Agents → MCP servers.
2. Under OAuth applications → Scopes, create `fitness:read`, `fitness:write`, `fitness:targets` and `fitness:plan`. Use each scope's Allows column above as its consent screen description, so people see what an assistant can read and change.
3. Turn on dynamic client registration. Add `openid`, `profile`, `email` and the four scopes to both the scopes allowed for dynamically registered clients and the default scopes. ChatGPT registers without asking for scopes, so it gets the defaults.
4. Turn on API keys.

Then set `FITNESS_TARGETS_SCOPE=enabled` and `FITNESS_PLAN_SCOPE=enabled`, which add those scopes to what the sign-in asks for. Set each only after step 3, or clients can't sign in.

`/.well-known/oauth-protected-resource` names Clerk as the authorization server, and `/.well-known/oauth-authorization-server` mirrors Clerk's metadata.

## `/llms.txt`

`/llms.txt` tells an assistant how to connect and what each scope allows. With `FITNESS_PLAN_SCOPE=enabled` it also walks the assistant through setting up training. When the endpoint is also HTTPS on a public domain name, the website offers **Set up with an assistant** during onboarding and in Settings; for other endpoints the guide points to assistants on the same computer or network. If `FITNESS_MCP_URL` isn't a valid endpoint or account services aren't configured, the guide says the connection isn't set up.

`fitness_help` returns the guide URL and current `schemaVersion`. Tool replies also carry the version in `_meta["fitness/schemaVersion"]`. Clients can refresh their tool list when the version changes.

## Plans from an assistant

The `set_up_training` prompt has the assistant ask about goals, experience, available days and minutes, equipment and injuries. It builds a plan from `fitness_list_exercises` and sends it with `fitness_propose_plan`.

A plan names catalogue exercises by `id` with `sets`, `min` and `max` reps (seconds for timed exercises) and optional `rest` in seconds. A proposal adds a `summary`, the `schedule` from Monday to Sunday, and optionally a `goal`, `dumbbellsKg` and a `profile` with experience, session length, limitations, equipment, kettlebell sizes and weight increments.

`fitness_propose_plan` refuses unknown fields, exercises outside the catalogue and the custom exercises, and rep ranges that aren't whole numbers, listing every problem. Warnings, such as an exercise listed twice or equipment the profile doesn't have, come back with the proposal. The owner must have set up Fitness first, so proposals fail on an account without settings. An account keeps one pending proposal; a new one replaces it.

Send `dryRun: true` to check a draft and preview its dated sessions, the sessions they replace or sit alongside, and dated overrides the draft clears. Dry runs leave the pending proposal in place and can omit `requestId`. `fitness_get_plan_proposal` returns the same preview for a pending proposal or status alone with `includePreview: false`. `checksActivity` indicates whether the preview checks recorded and in-progress training. Fitness checks training history again when the owner accepts the proposal.

Nothing changes until the owner opens `/proposal` and accepts. That page shows the plan, its warnings and every setting it changes. Accepting a proposal with routines or a repeating week resets future dated overrides for strength, easy runs and rest. Dated overrides on dates with added sessions stay, such as a date's eighth session or a removed regular session. It applies the goal, dumbbell weights and planning profile fields the proposal supplies. A supplied `incrementsKg` replaces all the weight increments, so load types it leaves out go back to their defaults. Other values it leaves out, recorded workouts, food settings and earlier plans stay as they are. Dismissing changes nothing.

### Structured runs

Read the current plan with `fitness_get_training_plan`. When `structuredRunsSaved` is true, ask the runner about their goal and propose workouts with `fitness_propose_plan`. A running-only proposal needs a `summary` and either `weeklyRuns` or `datedRuns`. Use `goal` for the runner's own wording if they want to update their profile goal.

Each run has a `name` and ordered `steps`, each with a `name`, a `metric` of `time` or `distance`, and a whole-number `target` in seconds or metres. A step can have a `pace` range with `fast` and `slow` bounds in seconds per kilometre. Include every repeat in order. For a halfway cue, set `distanceGoalMetres`. If every step ends at a distance, Fitness can add the steps to find the run distance.

- `weeklyRuns` replaces the recurring run steps when supplied. Key entries by weekday name, such as `Tuesday`. With no `schedule` field, a recurring run can use an existing run day or turn a rest day into a run day.
- `datedRuns` adds or replaces individual runs on dates written as `YYYY-MM-DD`. Each date overrides that day's repeating plan. Choose today or a future date without a recorded run or started workout.

The owner reviews the steps on the website before accepting. A running-only proposal keeps existing routines and unrelated dated plans. Accepted sessions appear in the week on the website and iPhone.

### Additional sessions

When `fitness_get_training_plan` returns `additionalSessionsSaved: true`, a proposal can add sessions alongside the current plan with `additionalSessions`. Leave out `schedule` and `routines`. Key each entry by a date written as `YYYY-MM-DD`, today or later, with a list of sessions: a run with `type: "run"` and its `run` steps, or a strength session with `type: "strength"` and its own `routine`. A date holds up to 7 added sessions, counting those already planned, and a proposal adds up to 180. Accepting keeps the repeating week, its routines and the sessions already planned on those dates. Warnings and errors name these sessions by their place in `additionalSessions`.

### Custom exercises

When no catalogue exercise fits, a proposal can carry `customExercises`: up to 10 exercises written for the account. Each has an `id` of `custom-` followed by lowercase words joined by hyphens, which catalogue ids never use, and a `name`, `equipment`, `load`, `pattern`, `muscles`, optional `level`, `mode`, `side`, a starting `sets`, `min`, `max` and `rest`, and a written guide: `setup`, one to six `steps` and `avoid`. Routines name it by `id` and take its name, mode, sides and load type. A routine can also name a custom exercise the account already has.

The proposal fails when a custom exercise isn't in any routine, or when the catalogue already has it: the same name or alias, recorded the same way, with no equipment the custom one doesn't use. The error names the catalogue id to use. `fitness_list_exercises` and this check cover the catalogue exercises Fitness can save under the records contract it stores, so a proposal can't use, or be refused for, an exercise from a newer contract until Fitness stores it. Reusing a custom `id` the account has, or one its recorded workouts used, rewrites the guide but must keep the name and how it is recorded, and the `id` of an exercise switched to the catalogue can't be reused. Accepted custom exercises stay in the account, up to 40, whether or not later plans use them, so an `id` keeps naming one movement; a plan that would pass 40 fails. `fitness_get_training_plan` returns `customExercisesSaved`, and `fitness_propose_plan` offers `customExercises` once Fitness serves records contract 4 and newer.

Exercises and the How to sheet show a custom exercise as "Written by your assistant", with its steps, how to record it and a Find a demonstration link that searches YouTube. A custom exercise matches a catalogue entry when its name is the entry's `name` or one of its `aliases`, ignoring case, punctuation, spacing and plurals, and it records the exercise the same way. Once the catalogue has the same exercise, Fitness can save that entry under the records contract it stores, and every routine and dated plan records both the way the catalogue entry does, its page offers Use the illustrated guide, or Use the catalogue guide when the entry's guide has written steps and a video but no pictures yet. That switches routines and dated plans to the catalogue entry, removes the custom exercise and records the switch in `exerciseLinks`, so earlier results recorded the way the entry records them count for Last time, weight suggestions and Progress. Recorded workouts keep the custom exercise's name.

Fitness counts the movements added by accepted plans to see which exercises to add to the catalogue. In a proposal, use a movement code from the `customMovements` list returned by `fitness_list_exercises` when one fits. A request with a code counts by movement, equipment, load type and pattern. An omitted or unrecognized code counts by pattern, under `other`. The exercise name and guide stay in the account. Run `bun run demand:custom-exercises [count]` with the production `DATABASE_URL` to print the most requested movements, 25 by default.

Apply `schema.sql` before releasing the proposal changes. It groups earlier demand rows by pattern and keeps their counts and dates. Earlier deployments can continue accepting plans, and their requests count by pattern.

## Browser agents

While you're signed in, the Week, Exercises, Food, Progress and Settings screens register `snapshot`, `query` and `act` tools through WebMCP (`document.modelContext`), using the [UI SDK](https://ui-sdk.dev) agent bridge. An agent built into the browser finds controls by their accessible names and uses the same buttons, links and fields you do. When a label's words also appear in another label, the agent puts the control's region first: `Main navigation > Week`, `Page sections > Sessions` for the Progress tabs, or `App header > Settings`. A step whose name still matches more than one control fails and lists each control's ref, and the agent can send it again with one of them.

On the workout screen, the agent can enter set values, tick Controlled, mark sets Done or Skip, write session notes and choose a rest length. It opens and closes sections such as Rest controls, Manage saved meals and each routine in Settings itself. Its set values and notes save straight away and must be written the way the field shows them, such as `12.5`. Values you've typed stay on this device until you leave the set or field. The agent is told when a value it asks for is one you typed and haven't saved, and it can't clear a set value or the rest length.

The charts on Progress and Body list each point's values as the agent's items, such as `Tue 6 Jan 2026: Weigh-in 71.2 kg, Average of 2 70.7 kg, Since Mon 5 Jan +1.0 kg.` The agent selects a point by its index, its text or its date with `select`, which shows you its card as the arrow keys do, and hides the card with `clear`. A chart with more than 10 points gives their number as `more` in the snapshot, and `query` with the chart as `within` lists them. A selection follows its point when other points are added or removed, and clears when its own point is removed. Strength charts that share an exercise name add what they measure, such as `Plank sessions (timed)` and `Plank sessions (each side, timed)`. Food's calorie, protein and nutrient totals read as meters toward their daily targets.

Controls marked `data-agent-confirm` wait until you choose Allow in the app: exporting your account data and photos, sending an illustration report, accepting or dismissing a plan, choosing the cloud version in a conflict, and every remove, discard, restore and reset. Once you allow one, it doesn't ask you again in the page. The agent can't see or answer that question, or the questions the app asks you when you press those controls yourself, and the step is refused while a native modal dialog is open. A report the agent sends returns once the server replies, or fails with the reason it didn't send, such as a missing reason. Signing out removes the tools; a call still running then returns no page content and its remaining steps are refused. The account pages under `/account` register no tools. Tool names change on every registration, so read the tool list again after reloading or signing in. You choose equipment photos to upload yourself, and an agent that tries is told to leave choosing a file to you.

An `act` result reports which controls ran and includes `saveStatus` for the account's sync queue. Read it again with `query({ "saveStatus": true })`. The `pending` count is the number of changes still on the device. The `status` is `queued` while changes wait to sync, `offline` while disconnected, `conflict` when a stale change needs review, or `failed` when a save or load needs attention. `loading` means the account is opening. `up_to_date` means the queue is clear. Use both the step result and the queue status when reporting what happened.

The bridge only sees UI SDK components, so build controls from `@bent/ui/sdk/*`, which `bun run lint` enforces. `e2e/agent.spec.ts` checks that every control on each screen is named and reachable by its name, or by its region and name.
