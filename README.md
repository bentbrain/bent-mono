# bent.build

A Bun monorepo for bent.build and its subdomains. The apps share design tokens, React controls and build tooling. Each app owns its routing, authentication, storage and release process.

| Application      | Domains                                                                              | Source                                     |
| ---------------- | ------------------------------------------------------------------------------------ | ------------------------------------------ |
| Website          | [bent.build](https://bent.build), www.bent.build                                     | [apps/www](apps/www/README.md)             |
| Blog             | [jp.bent.build](https://jp.bent.build)                                               | [apps/jp](apps/jp/README.md)               |
| Stay guide       | [stay.bent.build](https://stay.bent.build)                                           | [apps/stay](apps/stay/README.md)           |
| Feedback toolbar | [toolbar.bent.build](https://toolbar.bent.build)                                     | [apps/toolbar](apps/toolbar/README.md)     |
| Collage          | [maya-collage.bent.build](https://maya-collage.bent.build), maya-collages.bent.build | [apps/collage](apps/collage/README.md)     |
| Drive            | [drive.bent.build](https://drive.bent.build), tesla.bent.build                       | [products/drive](products/drive/README.md) |
| Home             | [home.bent.build](https://home.bent.build)                                           | [apps/home](apps/home/README.md)           |
| Trackmap         | [trackmap.bent.build](https://trackmap.bent.build)                                   | [apps/trackmap](apps/trackmap/README.md)   |
| Fitness          | [fitness.bent.build](https://fitness.bent.build)                                     | [apps/fitness](apps/fitness/README.md)     |

`deployments.json` lists the apps and their deployment settings. Drive keeps its internal packages and services under `products/`.

[`apps/fitness-ios`](apps/fitness-ios/README.md) is bent Fitness, the native Expo iPhone app for Fitness. It has the website's week, workouts, exercises, food, progress and settings, and works offline. It syncs Apple Health weigh-ins and runs in the background, sends a daily reminder of the planned workout, shows the day's plan and food in a Home Screen and Lock Screen widget, and shows rests and holds in a Live Activity during a workout. Releases go to TestFlight. Its README covers setup, the Simulator workflow, its tests and the release workflow.

`packages/fitness-contracts` holds the schemas, domain rules, week rules, progress summaries, exercise catalogue and guides that the website and the iPhone app share.

## Development

Use Node.js 24 and Bun 1.4.4.

```sh
bun install --frozen-lockfile
bun run dev --filter=bent-build
bun run dev --filter=japan-blog
bun run dev --filter=@bent/stay
bun run check:source
bun run test:workspace
bun run format
bun run format:check
```

Prettier formats the whole repository from the root. `bun run format` rewrites files and `bun run format:check` reports unformatted ones; the `lint` check in CI runs it on every pull request. The root `.prettierrc.json` uses Prettier's defaults, and apps with their own Prettier config keep it. The commands format the files Git manages: tracked files and new files Git doesn't ignore. Local files such as credentials and tool output stay untouched. `.prettierignore` adds generated output, lockfiles and files whose exact bytes tools check. Each file uses the nearest tracked Prettier config.

Run app commands from their directories or use Bun workspace filters. Each app's example environment file describes its configuration. Store credentials and production content in the app's protected environment and storage.

The root `bun.lock` manages workspace dependencies.

CI checks affected workspaces and their consumers, including dependency changes in the root lockfile. Required checks cover lint, types, builds and security. Weekly and manually dispatched Quality runs execute the full regression suite. Root automation changes and incomplete comparison history trigger validation of every workspace.

Quality runs full CodeQL analysis of the JavaScript and TypeScript with both security suites. On pull requests, the merge queue, scheduled runs and dispatch, it runs the native iPhone build and tests when a change reaches the iPhone app, its contracts or the Fitness handlers it calls, or changes a native root input. `iosNativeInputs` in `scripts/ci-scope.mjs` lists those inputs: the root package manifest, lockfile, Bun and Turbo configuration, the setup action, the reviewed CodeQL flows, the Quality and Fitness iOS Verification workflows, and the root scripts they run. Documentation and other root files leave the native suite out. On main pushes, Quality leaves that suite to Fitness iOS Verification. The required `fitness-ios-native` check passes when that suite passes or when the run leaves it out. Pull requests that change application, server, shared package or release code require independent review of the exact head against the current base. CI-only and documentation-only pull requests merge once their checks pass. Production releases have their own qualification checks.

Every Quality job stops within 20 minutes, and the longest chain of dependent jobs, from CI scope through the native iPhone suite to `Release qualification`, stays under 30 minutes. Browser shards stop at 15 minutes.

Fitness iOS Verification (`.github/workflows/fitness-ios-verify.yml`) runs on main pushes that touch a path in `iosNativeInputs`, daily at 17:00 UTC, and on dispatch. It reports on main, and releases do not wait for it. Four macOS jobs start together: a production build for Swift CodeQL, a Swift CodeQL job for the Health Seed tool with the Health module's Swift package, a production build that also runs the rest of the native suite (the artifact check, SwiftLint, the XCTest suite and the contract round trip), and a build of the development app and seeder for the Simulator flows. When the CodeQL build finishes, two Swift CodeQL jobs replay its logged compile commands: one for the app target with the widget extension, and one for the Health, chart and workout-activity modules. All three CodeQL jobs run both security suites. The three Simulator flows start when the flow build finishes and a runner is free, and run its app. The tools CodeQL job stops at 27 minutes, the app and modules CodeQL jobs and the flows at 25, the builds at 20, and the final `Fitness iOS verification` job at 2, so the longest chain of jobs stops within 47 minutes. Each CodeQL job runs with `upload: never` and `upload-database: false`, requires zero raw findings through `scripts/check-sarif.mjs`, and keeps its original SARIF report as a workflow artifact for 90 days. The Swift reports stay in these artifacts and the run's log, and the Security tab lists Quality's CodeQL analysis.

## Trackmap

`bun run dev --filter=@bent/trackmap` starts the activity card editor. Import GPX, TCX, FIT or GeoJSON files from Strava or another GPS recorder. Activity files and background media are processed in the browser. A synthetic sample route is included.

The editor turns recorded coordinates and elevation into a rotating 3D route. Adjust the camera, colour, title, units and route endpoints. Export a 9:16 Story or 1:1 square H.264 MP4 at 1080 px wide with a plain background or a local photo or video. Export a transparent or styled PNG at 1080 px wide, or a looping GIF at 540 px wide. PNG and GIF exports can be used as layers in an editor.

Trackmap uses the shared Vercel release route from `apps/trackmap`, with Node 24, the pinned Bun bootstrap and workspace access. Assigning `trackmap.bent.build` requires the exact-head `Release qualification` production Deployment Check.

## Shared design system

`packages/design-tokens` defines the bent font, cobalt accents, backgrounds, border width and square corners. Import `@bent/design-tokens/tokens.css` and map the tokens to the app's own styles and reset.

`packages/ui` provides shared React controls. Buttons support `primary`, `outline` and `ghost` appearances through the `appearance` prop. App wrappers define their own variants. Import `@bent/ui/field` for labelled fields, inputs and selects, and `@bent/ui/controls.css` for control styles. Validate every consumer when changing a shared package.

## Public source and private data

`SOURCE_PROVENANCE.json` records the audited source snapshots, original repositories and revisions. Each app retains its original license.

Stay loads guide content, photos and home-control configuration from private Blob storage after authorization. Public previews use synthetic fixtures. Production serves content only after a successful private-storage load. Saving requires a production content source and editor authorization.

Home uses protected build configuration for its location, device bindings and private release settings. Example files document the required fields with synthetic values.

Before publishing, run the source policy check and Gitleaks, then review content and binary assets for private information.

## Releases

Each release requires verified source, protected configuration and app-specific qualification. JP checks exact commits, Toolbar retains browser assets, and Home verifies compatibility between its public app and private card.

The website, Stay, Collage, Drive, Trackmap and Fitness use Vercel projects with their app directory as the project root and access to the workspace. Their Vercel configuration pins Bun 1.4.4 for installation and builds. The production Deployment Check requires GitHub's `Release qualification`, which passes after every root Quality job succeeds.

Production builds come only from the release routes below. Each app's `vercel.json` turns off Git deployments of `main`, and staging and promotion refuse to run without that setting. Vercel's Git integration uses `scripts/vercel-ignore-build.mjs` to select the builds it still makes. GitHub Actions uses `scripts/release-scope.mjs` to compare each app with its live production source and supplies its build decision on the staged deployment request. Application, workspace-dependency and root build-input changes request builds. Missing Git history also requests a build.

`Deploy Vercel` (`.github/workflows/deploy-vercel.yml`) runs automatically after a passing `Quality` run on `main` when `VERCEL_DEPLOYMENT_ENABLED` is `true`, using credentials and project bindings in the `vercel-production` protected environment. For `www`, `collage`, `drive`, `trackmap` and `fitness`, it checks prior workflow attempts for unresolved stage or promotion mutations, compares the live production deployment's commit against `main`, skips apps whose inputs are unchanged, and otherwise checks the pull requests the release adds, stages, smoke-tests (plus `/api/contract`, single-issuer OAuth metadata and listed/unlisted iPhone client readiness for Fitness) and promotes through `scripts/release-vercel.mjs`. A deploy job that leaves the queue after a newer commit reached `main` skips releasing the application and finishes without changing production; repeat a forced or reconciling dispatch against current `main`. The mutation check reads the workflow's `main` runs back to the application's newest release, plus the 66 days in which GitHub can still re-run or finish an older run. A successful deploy job settles earlier attempts only when its release step completed successfully. If a stage or promotion step fails without a confirmed outcome, or the lookup limits leave part of that history unread, subsequent runs stop until an operator inspects Vercel and dispatches `Deploy Vercel` for that application with `reconciled_run` set to the reported `<run_id>-<attempt>` or `history-limit`. Fitness's `oauthClientId` and `oauthIssuer` in `VERCEL_PROJECTS_JSON` must match `FITNESS_OAUTH_CLIENT_ID` and `FITNESS_OAUTH_ISSUER` in the production EAS environment. Stay requires authenticated host and guest verification and continues to promote manually through `bun run release:vercel`.

To take a bad release out of production, use Vercel's Instant Rollback on the project. `Deploy Vercel` then refuses to release that application with `PRODUCTION_ROLLED_BACK`, because `main` still holds the change that was rolled back; the other applications keep releasing. Once `main` holds the fix, dispatch `Deploy Vercel` for that application with `supersede_rollback`. It releases current `main` over the rollback even when the inputs match, and its promotion ends the pause. Promoting out of a rollback can turn Vercel's automatic production domain assignment back on, so every promotion waits up to a minute for its own alias request to finish, then turns assignment off and fails if it stays on. This also runs when the promotion request fails, and that attempt stays for an operator to reconcile. A release also stops if production's alias history changes between its check and its promotion. Promoting an older deployment from the Vercel dashboard is recorded as a promotion, not a rollback, so use Instant Rollback when releases must pause.

Vercel promotes without a condition on the project's state, so a change made in the Vercel dashboard between a release's final checks and its promotion request can go live with the promotion. Avoid editing a project's settings, domains or rollbacks while `Deploy Vercel` is promoting it. [#213](https://github.com/bentbrain/bent-mono/issues/213) tracks this.

Use `bun run release:vercel inspect|stage|promote --app <name> --config <protected-file>` for manual releases. Inspection and promotion also require `--deployment <id>`. Staging and promotion require a new `--journal <private-file>`; promotion additionally requires `--qualification <private-file>`. The protected configuration supplies `teamId`, `projectId`, `expectedProductionId` and `requiredCheckId`. Set scoped `VERCEL_TOKEN` and `VERCEL_ORG_ID` credentials through the existing protected operator environment. Keep these files, credentials and journals outside public source.

For a new project, set `firstRelease: true` and `expectedProductionId: null` in the protected configuration. Staging requires an empty production deployment history. Promotion requires that only the qualified candidate exists and that production remains unassigned. After promotion, record its deployment ID as `expectedProductionId` and remove `firstRelease` for subsequent releases.

Stage the first production build with manual domain assignment. Before staging or promotion, the shared command verifies current main, the entire latest Quality run, and the merged PR's native security check, plus its independent review when the PR changed application, package or release code.

A release ships every commit since the previous release, so the automated routes also check each pull request merged after it, the release commit's included. Each one that changed the application's inputs, root build inputs included, or release code needs its own exact-head native security check and `Independent review` status. `Deploy Vercel` starts from the commit the live production deployment was built from and from each commit any production domain of the Vercel project still serves from another deployment, since promotion moves every one of them, including domains `deployments.json` doesn't list. It refuses when a domain `deployments.json` lists is missing from the project, when the project's domains or a domain's deployment cannot be read, or when a deployment's Git source and metadata disagree. It checks the range again before promotion, stopping if the project's production domains or their deployments changed since the check. A first release, with no production deployment and no domain serving one, checks only its own commit's changes. JP, Toolbar, Fitness iOS and the Fitness database start from the newest release in their workflow's history (`scripts/release-scope.mjs`), counting any attempt whose deploy step succeeded, and refuse when the history holds none. A run's release commit comes from its title, or for a manual dispatch from the commit the run started from. Other runs are read from their deploy job's log. JP and Toolbar name that release in a `Previous release (<sha>)` step, so later runs still find it after repeated failures. The Fitness database tracks migrations and contract raises separately, in `Previous migrate release (<sha>)` and `Previous raise release (<sha>)` steps. When a Fitness iOS run cannot find it, dispatch again with `previous_release` set to the commit of the newest TestFlight release; the run confirms that one of that commit's runs submitted a build. To check a range by hand, run `node scripts/require-release-checks.mjs --sha <release> --previous <previous release> --app <app>`. Fitness iOS counts every reviewed path, since its build is not described in `deployments.json`. When a release refuses an earlier pull request, review that pull request's head and record its status; the next run proceeds. A runtime qualification receipt records the app, deployment ID, source revision, timestamp, inspected configuration hash, `runtimeQualified: true` and passing `checks`. Stay requires host access to the guide, photos and editor, guest access to the guide and photos, and host-only editor access. Other Vercel apps require `applicationSmoke`. Fitness also requires `guidePictures`, which passes when `node apps/fitness/scripts/check-guide-assets.ts https://<staged host> --bypass-env <NAME>` succeeds against the staged deployment, and `recordsContract`, the staged deployment's `/api/contract` reply as `{"status": 200, "body": {"highest", "minimum", "deployment"}}`, where `deployment` is the staged deployment's ID, `highest` is the `appContract` its source declares and `minimum` is from 1 to `highest`; a deployment answers it only once `schema.sql` is applied. The operator records these results after testing the exact deployment.

Manual promotion checks GitHub's authoritative results directly. Vercel's imported GitHub check starts with automatic domain assignment, so staging can precede its native run. The command preserves the native check definition and rejects unsuccessful, ambiguous or unknown blocking results. Every other blocking check requires a successful result. After an accepted request, verify the deployment, canonical domains, protections and automatic-assignment setting. An uncertain request keeps its one-use journal for inspection before further action. When the decision list in [Raising the records contract](apps/fitness/README.md#raising-the-records-contract) calls for a deployment built from current main, promote it through this route.

`scripts/vercel-bun.mjs` uses Node.js 24 to download the exact root `packageManager` into a temporary directory. It fetches Bun through npm with lifecycle scripts disabled, initializes Bun's native wrapper, verifies the version, then runs the app's frozen install or build. Application dependencies use Bun, the root lockfile and the workspace's lifecycle policy.

JP and Toolbar use root deployment workflows controlled by `JP_DEPLOYMENT_ENABLED` and `TOOLBAR_DEPLOYMENT_ENABLED`. Credentials belong in the `jp-production` and `toolbar-production` protected environments. On `workflow_run`, each workflow skips deployment when `scripts/release-scope.mjs` finds no affected inputs since its last successful `main` run; manual `workflow_dispatch` runs always deploy. Both routes verify current main, the complete Quality run, and the merged PR's exact-head security check, plus its independent review when the PR changed application, package or release code. Every earlier pull request since the last release that changed the application's inputs or release code needs its own exact-head security check and independent review. JP preserves its Worker secrets and requires an up-to-date database schema. Toolbar publishes and verifies retained frontend assets before activating its Worker.

Home uses `bun run release:both` from `apps/home`, with its location, device bindings and private release settings in protected configuration. The paired release checks the exact public source revision before advancing the private card.

Release from a clean, committed tree after its checks pass. Review evidence belongs to its exact revision. Preserve existing private content during setup, and run production migrations through their reviewed release procedure.
