# Exercise guide sources

Each catalogue exercise has a guide (`packages/fitness-contracts/src/guides.ts`), an illustration sheet (`public/exercise-guides/<id>-<revision>.png` with a thumbnail in `thumbs/`) and a source record here. The files at the plain `<id>.png` paths stay as earlier app builds expect them. The linked video is the reference: the guide text and the sheet show the variation it demonstrates.

A source record holds:

- `video`: the YouTube video, its channel and the seconds where the clearest demonstration reps run. Use videos that allow embedding.
- `variation`: the variation seen in those frames, covering equipment, body position and support, grip, range of motion, the two camera angles, the three phases, the footer cues and what stays still during the movement.
- `thumbTop` and `thumbHeight`: where row 2 sits on the sheet, when it isn't at the standard position.
- `checksums`: the reviewed guide text, source inputs (video, demonstration window and variation), sheet and thumbnail.
- `review`: the reviewer, the number of review rounds, whether the sheet `passed` review or the owner `accepted` the closest round after the review limit, and the dates of the last review and the owner's approval.

`tests/guide-sources.test.ts` reads the committed records and fails when a guide, its source, its sheet or its thumbnail changes without a new reviewed record, when a guide's `revision` doesn't match its sheet and thumbnail, and when a catalogue exercise has no guide or record. Both apps load sheets and thumbnails from paths named by the revision, so a changed picture is never served from an old cache, and a website rollback can't put older pictures under a newer name.

## Adding or redrawing a guide

1. Choose the video first, then watch its demonstration and write the `variation` from what the demonstrator does. Write the guide's setup, steps and cues from the same frames.
2. `bun scripts/guides.ts frames <id>` downloads the video and cuts a key-frame grid of the demonstration.
3. `bun scripts/guides.ts panels <id> 1` draws the sheet one frame at a time with OpenAI's image model through `codex exec`, which runs in its workspace-write sandbox limited to the round's folder. Each view's first frame is drawn, and its other frames are edits that move only what the exercise moves. `--pose v1-2=<still.png>` adds a still from the video as a pose reference for a frame. `bun scripts/guides.ts compose <id> 1` lays the frames out with typeset labels.
4. `bun scripts/guides.ts snapshot <id> <round>` records a hash of the round's sheet, guide text and source. An independent reviewer compares the sheet with the guide text, the variation and the key frames: anatomy, equipment, grip, stance, range of motion, the three phases and the labels, and starts the verdict with `SNAPSHOT: <hash>`. A failed round redraws only the frames the review names: `panels <id> <next round> --base <previous round> --only <frames> --fix-file <notes>`, where a note line starting `[v1-2]` applies to that frame only. After four reviewed rounds the exercise goes to the owner.
5. `bun scripts/guides.ts page <batch> <id>...` builds a review page that shows each sheet beside its video link, key frames and guide. The owner approves the batch.
6. `bun scripts/guides.ts approve <id> <round>` records the owner's approval. It requires the round's verdict to name the snapshot of the current files and to pass, unless `--accepted` records a round the owner accepted after the review limit. `bun scripts/guides.ts install <id>` copies the approved sheet into a staging folder, checks that copy against the approval, crops the thumbnail from it, and only then writes both at their revision paths, records the checksums and updates the guide's `revision`.

Video frames and work files stay in `FITNESS_GUIDE_WORK` (default `~/.cache/bent-fitness-guides`) and are never committed. `FITNESS_GUIDE_SOURCES` names a folder of draft source records for exercises not yet in the catalogue.

## Releasing new sheets

Picture files are only ever added: each revision's sheet and thumbnail, earlier revisions that released builds still use, and the plain `<id>.png` files the earliest builds load. `public/exercise-guides/manifest.json` lists them all with their hashes, and the site serves it. iPhone builds load the pictures from the website, so the website must keep serving every one of them.

- `node apps/fitness/scripts/check-guide-assets.ts <https origin>` checks that a deployment serves every picture in the checkout byte for byte. For a protected candidate, put a Vercel protection bypass token in an environment variable and add `--bypass-env <NAME>`.
- Release the website before an iPhone build that uses new revisions. The iPhone release workflow runs the check against production before building and again before submitting.
- Before promoting a website deployment, run the check against the candidate with `--baseline https://fitness.bent.build --baseline-deployment <production's dpl_ ID>`. It also fails when the candidate drops or changes any picture that production's manifest lists (or, before production has a manifest, any of the original plain pictures), or when the candidate's manifest doesn't match the checkout. Record the `guideAssets` entry it prints in the candidate's runtime receipt; `scripts/release-vercel.mjs` refuses a Fitness promotion unless that entry names the production deployment being replaced.
- `scripts/release-vercel.mjs` releases only current main. To undo a release, revert on main while keeping every picture file, and release forward; don't promote an older deployment.
- To undo a sheet, install the earlier round again. It gets its own revision, which a new build of both apps uses.
