/**
 * Checks that a Fitness deployment serves every guide picture in this
 * checkout byte for byte (see scripts/guide-assets.ts). iPhone builds load
 * them from the website, so the iPhone release runs it against production
 * before building and before submitting. Before promoting a website
 * deployment, run it against the candidate with production as the
 * baseline, so the release keeps every picture production serves:
 *
 *   node apps/fitness/scripts/check-guide-assets.ts <https origin>
 *     [--baseline https://fitness.bent.build --baseline-deployment <dpl_…>]
 *     [--bypass-env <NAME>]
 *
 * With a baseline, it prints the `guideAssets` entry for the candidate's
 * runtime receipt, naming the production deployment it was checked against;
 * scripts/release-vercel.mjs promotes only over that deployment.
 *
 * `--bypass-env` names an environment variable holding a Vercel deployment
 * protection bypass token for a candidate that isn't public yet; the token
 * never appears on the command line, and redirects are refused so it can't
 * reach another host.
 */
import { checkGuideAssets, picturesIn } from "./guide-assets.ts";

const https = /^https:\/\/[a-z0-9.-]+(:\d+)?$/i;
const [origin, ...rest] = process.argv.slice(2);
const option = (name: string) => {
  const index = rest.indexOf(name);
  return index === -1 ? undefined : (rest[index + 1] ?? "");
};
if (!origin || !https.test(origin))
  throw new Error(
    "Name the deployment's HTTPS origin, such as https://fitness.bent.build.",
  );
const baseline = option("--baseline");
if (baseline !== undefined && !https.test(baseline))
  throw new Error("--baseline takes an HTTPS origin.");
const baselineDeployment = option("--baseline-deployment");
if (
  (baseline === undefined) !== (baselineDeployment === undefined) ||
  (baselineDeployment !== undefined &&
    !/^dpl_[A-Za-z0-9]+$/.test(baselineDeployment))
)
  throw new Error(
    "--baseline and --baseline-deployment go together; name production's deployment ID (dpl_…).",
  );
const headers = new Headers();
const bypass = option("--bypass-env");
if (bypass !== undefined) {
  const token = process.env[bypass];
  if (!/^[A-Z][A-Z0-9_]*$/.test(bypass) || !token)
    throw new Error(
      "--bypass-env names an environment variable holding the token.",
    );
  headers.set("x-vercel-protection-bypass", token);
}

const checkout = picturesIn(
  new URL("../public/exercise-guides/", import.meta.url),
);
const failures = await checkGuideAssets({
  origin,
  checkout,
  baseline,
  headers,
});
if (failures.length) {
  console.error(`${origin} doesn't serve these guide pictures as it should:`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log(
  `${origin} serves all ${Object.keys(checkout).length} guide pictures${baseline ? `, including every one ${baseline} serves` : ""}.`,
);
if (baselineDeployment)
  console.log(
    `Runtime receipt checks: ${JSON.stringify({ guideAssets: { baselineDeploymentId: baselineDeployment } })}`,
  );
