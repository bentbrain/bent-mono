/**
 * Checks that every guide picture this checkout's manifest lists is served
 * byte for byte: the originals from a Fitness deployment at the paths
 * released builds load, and every file from the asset bucket that current
 * builds load (see scripts/guide-assets.ts). The iPhone release runs it
 * against production before building and again before submitting:
 *
 *   node apps/fitness/scripts/check-guide-assets.ts <https origin> [--bypass-env <NAME>]
 *
 * `--bypass-env` names an environment variable holding a Vercel deployment
 * protection bypass token for a deployment that isn't public. The token
 * never appears on the command line and is sent only in requests to that
 * deployment, and redirects are refused so the client never sends it on.
 * Each request, body included, fails after 30 seconds with its URL, and
 * the check stops after three minutes. Each problem is printed as it's found.
 */
import { allPictures, checkGuideAssets, readManifest } from "./guide-assets.ts";

const [origin, ...rest] = process.argv.slice(2);
if (!origin || !/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin))
  throw new Error(
    "Name the deployment's HTTPS origin, such as https://fitness.bent.build.",
  );
const headers = new Headers();
const flag = rest.indexOf("--bypass-env");
if (flag !== -1) {
  const name = rest[flag + 1] ?? "";
  const token = process.env[name];
  if (!/^[A-Z][A-Z0-9_]*$/.test(name) || !token)
    throw new Error(
      "--bypass-env names an environment variable holding the token.",
    );
  headers.set("x-vercel-protection-bypass", token);
}

const manifest = readManifest();
let heading = false;
const failures = await checkGuideAssets({
  origin,
  manifest,
  headers,
  onFailure: (failure) => {
    if (!heading)
      console.error("These guide pictures aren't served as they should be:");
    heading = true;
    console.error(`- ${failure}`);
  },
});
if (failures.length) process.exit(1);
console.log(
  `${origin} and the asset bucket serve all ${Object.keys(allPictures(manifest)).length} guide pictures.`,
);
