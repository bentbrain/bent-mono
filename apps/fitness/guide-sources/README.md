# Exercise guide sources

Each catalogue exercise has a guide (`packages/fitness-contracts/src/guides.ts`) and a source record here, and most have an illustration sheet with a thumbnail. Both apps load the sheet and thumbnail from `https://assets.bent.build/fitness/exercise-guides/`, the Fitness asset bucket, as AVIF files (`<id>-<revision>.avif` and `thumbs/<id>-<revision>.avif`). See [Guide pictures](#guide-pictures) for where the files live. The linked video is the reference: the guide text and the sheet show the variation it demonstrates.

A source record holds:

- `video`: the YouTube video, its channel and the seconds where the clearest demonstration reps run. Use videos that allow embedding.
- `variation`: the variation seen in those frames, covering equipment, body position and support, grip, range of motion, the two camera angles, the three phases, the footer cues and what stays still during the movement.
- `thumbTop` and `thumbHeight`: where row 2 sits on the sheet, when it isn't at the standard position.
- `checksums`: the reviewed guide text, source inputs (video, demonstration window and variation), sheet and thumbnail. A guide without a sheet has empty sheet and thumbnail checksums.
- `review`: the reviewer, the number of review rounds, whether the sheet `passed` review or the owner `accepted` the closest round after the review limit, and the dates of the last review and the owner's approval. A guide without a sheet has no `review` until one is installed.

`tests/guide-sources.test.ts` reads the committed records and fails when a guide, its source, its sheet or its thumbnail changes without a new reviewed record, when a guide's `revision` doesn't match its sheet and thumbnail, and when a catalogue exercise has no guide or record. A guide with an empty `revision` has no sheet: both apps show its setup, steps, cues and tutorial video, and the test still checks its text and source against the record. Both apps load sheets and thumbnails from paths named by the revision, so a changed picture is never served from an old cache, and a website rollback can't put older pictures under a newer name.

## Adding an exercise

1. Add the entry to `packages/fitness-contracts/src/catalogue.ts` with the names people also use for it in `aliases`. An exercise an assistant wrote for an account links to the entry when its name matches the entry's name or an alias and it records the exercise the same way.
2. Add the exercise id to the next records contract in `packages/fitness-contracts/src/app.ts`, since earlier app builds don't know it. See `apps/fitness/src/server/contract.ts` for the release order.
3. Add its guide to `packages/fitness-contracts/src/guides.ts` with an empty `revision`, and its source record here, following the steps below.
4. Until a sheet passes review, `bun scripts/guides.ts record <id>` records the guide and source checksums, and the apps show the guide without pictures. `install` adds the sheet later.

## Adding or redrawing a guide

1. Choose the video first, then watch its demonstration and write the `variation` from what the demonstrator does. Write the guide's setup, steps and cues from the same frames.
2. `bun scripts/guides.ts frames <id>` downloads the video and cuts a key-frame grid of the demonstration.
3. `bun scripts/guides.ts panels <id> 1` draws the sheet one frame at a time with OpenAI's image model through `codex exec`, which runs in its workspace-write sandbox limited to the round's folder. Each view's first frame is drawn, and its other frames are edits that move only what the exercise moves. `--pose v1-2=<still.png>` adds a still from the video as a pose reference for a frame. `bun scripts/guides.ts compose <id> 1` lays the frames out with typeset labels.
4. `bun scripts/guides.ts snapshot <id> <round>` records a hash of the round's sheet, guide text and source. An independent reviewer compares the sheet with the guide text, the variation and the key frames: anatomy, equipment, grip, stance, range of motion, the three phases and the labels, and starts the verdict with `SNAPSHOT: <hash>`. A failed round redraws only the frames the review names: `panels <id> <next round> --base <previous round> --only <frames> --fix-file <notes>`, where a note line starting `[v1-2]` applies to that frame only. After four reviewed rounds the exercise goes to the owner.
5. `bun scripts/guides.ts page <batch> <id>...` builds a review page that shows each sheet beside its video link, key frames and guide. The owner approves the batch.
6. `bun scripts/guides.ts approve <id> <round>` records the owner's approval. It requires the round's verdict to name the snapshot of the current files and to pass, unless `--accepted` records a round the owner accepted after the review limit. `bun scripts/guides.ts install <id>` copies the approved sheet into a staging folder, checks that copy against the approval, crops the thumbnail from it, and only then writes both at their revision paths, records the checksums and updates the guide's `revision`.

Video frames and work files stay in `FITNESS_GUIDE_WORK` (default `~/.cache/bent-fitness-guides`) and are never committed. `FITNESS_GUIDE_SOURCES` names a folder of draft source records for exercises not yet in the catalogue.

## Reports

People can report that an illustration looks wrong from its guide, on the website and in the iPhone app. Each report names the exercise, the revision of the sheet they saw, a reason and an optional note. To act on them:

1. `bun run reports:illustrations` with the production `DATABASE_URL` lists open reports by exercise and revision, with their counts, reasons and notes. `--json` prints the same list for scripts. A sheet marked as an earlier sheet has already been replaced; check whether the current one has the same problem.
2. Copy the reported sheet, `<id>-<revision>.png` from the local pictures folder (see [Guide pictures](#guide-pictures)), into `$FITNESS_GUIDE_WORK/<id>/` as `round-<n>.png`, where `<n>` is the next unused round, and run `bun scripts/guides.ts snapshot <id> <n>`. Give the reviewer the snapshot, the guide text, the variation, the key frames and the report reasons and notes. The review starts with `SNAPSHOT: <hash>` as any other round.
3. If the reviewer agrees the sheet is wrong, redraw it through the normal loop, with the review's notes and the report reasons in the fix file. `panels <id> <n+1> --base <round> --only <frames> --fix-file <notes>` redraws the named frames and copies the others from `round-<round>/`, so `--base` names the approved round whose frames are still in the work folder (its `approval.json` records it). When those frames are gone, `panels <id> <n+1> --fix-file <notes>` redraws all six. `compose` typesets the view and phase labels and the footer cues from the source record's `variation`, so for wrong labels correct them there, copy the approved round's frames into `round-<n+1>/` and skip `panels`. Then `compose <id> <n+1>`, snapshot and review it, for up to four reviewed rounds, followed by the owner's approval and `install`. Release the new revision as below.
4. `bun run reports:illustrations --resolve <id>:<revision>` resolves that sheet's open reports, once it's replaced or the reviewer finds it correct. `--resolve <id>` resolves every revision of the exercise. Someone who sees a problem again can send a new report.

## Guide pictures

The pictures live in the asset bucket `bent-fitness-assets`, served at `https://assets.bent.build/fitness/exercise-guides/`, and in a local pictures folder. `public/exercise-guides/manifest.json` lists every file with its SHA-256 hash:

- `pictures`: each approved sheet (`<id>-<revision>.png`, 1024 × 1536) and its JPEG thumbnail (`thumbs/<id>-<revision>.jpg`), the revisions that released builds still use, and the plain `<id>.png` files the earliest builds load. These are the originals: revisions and source checksums are computed from them.
- `encoded`: the AVIF copy of each sheet and thumbnail, which current builds of both apps load. They are about 5% of the sheet's size and half the JPEG thumbnail's.

Released iPhone builds and open pages load the originals from `https://fitness.bent.build/exercise-guides/<path>`. Fitness serves those paths from the bucket (`vercel.json`), with the bucket's bytes, media type and year-long cache lifetime, and serves the manifest from this repository with a five-minute cache lifetime.

`bun scripts/guide-pictures.ts` manages the files. The local folder is `FITNESS_GUIDE_PICTURES`, by default `pictures` in `FITNESS_GUIDE_WORK`.

- `restore` copies every listed file from the bucket into the local folder. `restore --from-git <revision>` first takes PNG and JPEG files from a Git revision that has them in `public/exercise-guides`, such as `8069a5bd`, then the rest from the bucket. Every file must match the manifest's hash. It leaves AVIF copies that neither source has, as before the first upload, for `encode`, and says how many. `restore` only creates files: if a file appears with other bytes while it downloads, it stops and keeps that file.
- `encode` writes the AVIF copies of any sheet and thumbnail the manifest lists without them, and adds them to the manifest. It writes them under the install lock and never replaces an existing file. For a listed copy missing from the local folder, it encodes it again and requires the same bytes. It encodes only the current revision of each guide, using the thumbnail crop in its source record; run `restore` for copies of earlier revisions. Each copy must decode as AVIF at the sheet's or thumbnail's size and match its original to within the encoder's loss: a sheet copy is compared with the PNG sheet, and a thumbnail copy with the revision's JPEG thumbnail.
- `upload` checks every local file and AVIF copy against the manifest and its original, then uploads the files the bucket lacks, then the manifest. `upload --dry-run` lists what would change without changing anything. The bucket's manifest keeps every file it already lists, such as pictures uploaded from a change that isn't on main yet, and gains this checkout's. A picture never changes, so if the bucket holds different bytes for one, its manifest lists a file with another hash, or its manifest is unreadable or invalid, nothing is uploaded. Each write applies only if the object is still as the plan saw it; if another upload changed it, run `upload` again. Each picture is cached for a year (`public, max-age=31536000, immutable`) and the manifest for five minutes.

`upload` reads the bucket's S3 credentials from `FITNESS_ASSETS_R2_ACCOUNT_ID`, `FITNESS_ASSETS_R2_ACCESS_KEY_ID` and `FITNESS_ASSETS_R2_SECRET_ACCESS_KEY`. `FITNESS_ASSETS_R2_BUCKET` names another bucket. Export them from the credentials file for the session that uploads.

`install` writes the new sheet, thumbnail and AVIF copies to the local folder and lists them in the manifest.

## Releasing new sheets

Pictures are only ever added. `tests/guide-sources.test.ts` fails when a change drops or alters any file that main's manifest lists, or any of the original plain pictures, and when a listed sheet lacks its thumbnail or AVIF copies. Releases ship only current main, so every release keeps serving every picture an installed iPhone build loads. To undo a release, revert on main while keeping every manifest entry, and release forward. Once a release serves a records contract that adds catalogue entries, a revert also keeps those entries and that minimum contract: stored records may use them, and older iPhone builds would misread their loads.

Release in this order:

1. Before merging a change that adds pictures, upload them from its final commit: run `bun scripts/guide-pictures.ts restore` if the local folder lacks any file, then `bun scripts/guide-pictures.ts upload --dry-run` and `upload`. The bucket may list pictures before main does. For the first upload to an empty bucket, run these from `apps/fitness`:
   1. `bun scripts/guide-pictures.ts restore --from-git 8069a5bd` copies the original pictures from Git.
   2. `bun scripts/guide-pictures.ts encode` makes the AVIF copies the manifest lists, byte for byte.
   3. `bun scripts/guide-pictures.ts upload --dry-run`, then `upload`.
2. Release the website. Deploy Vercel promotes Fitness only after the staged deployment and the bucket serve every picture in the release's manifest.
3. Run `node apps/fitness/scripts/check-guide-assets.ts https://fitness.bent.build`. It checks that Fitness serves the manifest and every original at its released path, and that the bucket serves the manifest and every listed file, each byte for byte with its media type and cache lifetime. It prints each problem as it finds it and stops after three minutes.
4. Release the iPhone app. Its release workflow runs the same check before building and again before submitting, and stops unless both hosts serve every picture in the checkout.

To undo a sheet, install the earlier round again. It gets its own revision, which a new build of both apps uses.
