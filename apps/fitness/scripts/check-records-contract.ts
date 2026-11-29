/**
 * Checks that a Fitness deployment understands the records contract this
 * checkout's iPhone build declares (`appContract` in
 * packages/fitness-contracts/src/app.ts). The iPhone release runs it against
 * production before building and again before submitting:
 *
 *   node apps/fitness/scripts/check-records-contract.ts <https origin>
 */
import { readFileSync } from "node:fs";
import {
  declaredContract,
  recordsContractProblem,
} from "./records-contract.ts";

const [origin] = process.argv.slice(2);
if (!origin || !/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin))
  throw new Error(
    "Name the deployment's HTTPS origin, such as https://fitness.bent.build.",
  );
const declared = declaredContract(
  readFileSync(
    new URL("../../../packages/fitness-contracts/src/app.ts", import.meta.url),
    "utf8",
  ),
);
if (!declared) throw new Error("The checkout declares no records contract.");
const problem = await recordsContractProblem({ origin, declared });
if (problem) {
  console.error(problem);
  process.exit(1);
}
console.log(`${origin} understands records contract ${declared}.`);
