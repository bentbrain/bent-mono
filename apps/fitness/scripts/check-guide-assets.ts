/**
 * Checks that a Fitness deployment serves every guide picture in this
 * checkout byte for byte, with a manifest that lists them (see
 * scripts/guide-assets.ts). iPhone builds load the pictures from the
 * website, so the iPhone release runs it against production before building
 * and again before submitting:
 *
 *   node apps/fitness/scripts/check-guide-assets.ts <https origin> [--bypass-env <NAME>]
 *
 * `--bypass-env` names an environment variable holding a Vercel deployment
 * protection bypass token for a deployment that isn't public; the token
 * never appears on the command line, and redirects are refused so it can't
 * reach another host.
 */
import { checkGuideAssets, picturesIn } from "./guide-assets.ts";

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

const checkout = picturesIn(
  new URL("../public/exercise-guides/", import.meta.url),
);
const failures = await checkGuideAssets({ origin, checkout, headers });
if (failures.length) {
  console.error(`${origin} doesn't serve these guide pictures as it should:`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log(
  `${origin} serves all ${Object.keys(checkout).length} guide pictures.`,
);
