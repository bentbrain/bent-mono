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

Trackmap uses the shared Vercel release route from `apps/trackmap`, with Node 24, the pinned Bun bootstrap and workspace access. `bun run release:vercel` is the only route that assigns `trackmap.bent.build`.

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

Every release route runs `scripts/require-release-checks.mjs`. It starts from the commit production runs now and checks each commit after it, up to and including the release commit. Main uses squash merges, so each PR lands as one commit. Each PR's head must pass GitHub's native CodeQL check. A PR that changes reviewed paths also needs the `Independent review` status on its head, linked to the PR. A PR from a fork is checked the same way, on its head commit. A commit pushed to main without a PR stops the release when it changes reviewed paths. The release also stops when the starting commit is unknown or isn't an ancestor of the release commit.

These paths are reviewed: everything under `apps/`, `packages/`, `products/` and `.github/actions/`; files directly in `scripts/` whose names contain `release` or start with `vercel-`; `scripts/require-no-pending-migrations.mjs`; deploy workflows (`.github/workflows/deploy-*`); and the root `package.json`, `bun.lock`, `bunfig.toml`, `deployments.json` and `AGENTS.md`. An app's README is under `apps/`, so it is reviewed. A renamed file counts under both its old and new path. A change with an empty file list, or one that reaches GitHub's 3,000-file limit, counts as reviewed. Every other path is exempt, such as the root `README.md`, `docs/`, the other workflows and the other root scripts.

`release-reviews.json` records merged PRs that were reviewed only after merging, where the review asked for changes. Each entry gives the PR number, the head that merged, the link to the review comment on that PR, and each finding with the PR that fixed it (`fixedBy`, or `null` while the finding is open). A PR without an exact-head `Independent review` status passes when its entry matches its merged head, links to a comment on that PR, and names a fix for every finding. Each fix PR must be merged into main, be part of the release commit's history, and meet the review rule itself. The file is a reviewed path, and the gate reads it at the release commit.

The website, Stay, Collage, Drive, Trackmap and Fitness use Vercel projects with their app directory as the project root and access to the workspace. Their Vercel configuration pins Bun 1.4.4 for installation and builds. The production Deployment Check requires GitHub's `Release qualification`, which passes after every root Quality job succeeds. Each of these projects must have automatic domain assignment turned off, so that production domains change only through `bun run release:vercel` and its release review checks. The command refuses every action on a project that has it on.

For the website, Stay, Collage, Drive and Trackmap, configure the Ignored Build Step as `node "$(git rev-parse --show-toplevel)/scripts/vercel-ignore-build.mjs" --app <name>`, using `www`, `stay`, `collage`, `drive` or `trackmap`. Application and shared-package changes request builds. Root dependency and build configuration changes also request builds. Unrelated application, documentation and release-check changes skip application builds. Missing Git history requests a build. Keep native affected-project skipping enabled. Skipped builds still consume deployment quota and concurrent build slots.

Use `bun run release:vercel inspect|stage|promote --app <name> --config <protected-file>` for these applications. Inspection and promotion also require `--deployment <id>`. Staging and promotion require a new `--journal <private-file>`; promotion additionally requires `--qualification <private-file>`. The protected configuration supplies `teamId`, `projectId`, `expectedProductionId` and `requiredCheckId`. Set scoped `VERCEL_TOKEN` and `VERCEL_ORG_ID` credentials through the existing protected operator environment. Keep these files, credentials and journals outside public source.

For a new project, set `firstRelease: true` and `expectedProductionId: null` in the protected configuration. Staging requires an empty production deployment history. Promotion requires that only the qualified candidate exists and that production remains unassigned. A first release has no earlier production commit, so its qualification checks only the PR merged as the release commit. The command confirms through the Vercel API that the project has no production deployment, and stops when it has one. After promotion, record its deployment ID as `expectedProductionId` and remove `firstRelease` for subsequent releases.

Before staging or promotion, the shared command verifies current main and the entire latest Quality run. It then runs the release review checks described above, starting from the commit of the deployment production serves now. Outside a first release, the release also stops when production has no deployment, or when its deployment doesn't record a bent-mono commit. A runtime qualification receipt records the app, deployment ID, source revision, timestamp, inspected configuration hash, `runtimeQualified: true` and passing `checks`. Stay requires host access to the guide, photos and editor, guest access to the guide and photos, and host-only editor access. Other Vercel apps require `applicationSmoke`. Fitness also requires `recordsContract`, the staged deployment's `/api/contract` reply as `{"status": 200, "body": {"highest", "minimum", "deployment"}}`, where `deployment` is the staged deployment's ID, `highest` is the `appContract` its source declares and `minimum` is from 1 to `highest`; a deployment answers it only once `schema.sql` is applied. The operator records these results after testing the exact deployment.

Promotion checks GitHub's authoritative results directly. Vercel's imported GitHub check runs only with automatic domain assignment, so a staged build may have no native run. The command preserves the native check definition and rejects unsuccessful, ambiguous or unknown blocking results. Every other blocking check requires a successful result. After an accepted request, verify the deployment, canonical domains, protections, and that automatic assignment is still off. An uncertain request keeps its one-use journal for inspection before further action.

`scripts/vercel-bun.mjs` uses Node.js 24 to download the exact root `packageManager` into a temporary directory. It fetches Bun through npm with lifecycle scripts disabled, initializes Bun's native wrapper, verifies the version, then runs the app's frozen install or build. Application dependencies use Bun, the root lockfile and the workspace's lifecycle policy.

JP and Toolbar use root deployment workflows controlled by `JP_DEPLOYMENT_ENABLED` and `TOOLBAR_DEPLOYMENT_ENABLED`. Credentials belong in the `jp-production` and `toolbar-production` protected environments. Both routes verify current main and the complete Quality run. They then run the release review checks described above, starting from the commit of the workflow's most recent run attempt whose release step succeeded. JP preserves its Worker secrets and requires an up-to-date database schema. Toolbar publishes and verifies retained frontend assets before activating its Worker.

Home uses `bun run release:both` from `apps/home`, with its location, device bindings and private release settings in protected configuration. The paired release reads the source revision production reports before it starts and checks every PR merged since that commit. It checks the exact public source revision before advancing the private card.

Release from a clean, committed tree after its checks pass. Review evidence belongs to its exact revision. Preserve existing private content during setup, and run production migrations through their reviewed release procedure.
