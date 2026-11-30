/**
 * Lists the open reports that exercise illustrations look wrong, grouped by
 * exercise and sheet revision, with their counts, reasons and notes, and
 * resolves them once a sheet has been checked.
 *
 *   bun run reports:illustrations                    print open reports
 *   bun run reports:illustrations --json             print them as JSON
 *   bun run reports:illustrations --resolve <id>[:<revision>]
 *                                                    resolve an exercise's open
 *                                                    reports, or one revision's
 *
 * Reports name no account. Use the production DATABASE_URL to read what
 * people reported.
 */
import { illustrationReportReasons } from "@bent/fitness-contracts/reports";
import { processPool } from "../src/server/db";
import {
  openIllustrationReports,
  printable,
  resolveIllustrationReports,
} from "../src/server/illustration-reports";
import type { ReportedSheet } from "../src/server/illustration-reports";

if (!process.env.DATABASE_URL)
  throw new Error("Set the dedicated fitness database URL.");
const args = process.argv.slice(2);
const resolveAt = args.indexOf("--resolve");
const resolving = resolveAt === -1 ? null : args[resolveAt + 1];
if (resolveAt !== -1 && !resolving)
  throw new Error("Name the exercise to resolve, as <id> or <id>:<revision>.");
const known = new Set(["--json", "--resolve", resolving]);
const unknown = args.filter((arg) => !known.has(arg));
if (unknown.length)
  throw new Error(
    `Unknown option ${unknown.join(" ")}. Use --json or --resolve <id>[:<revision>].`,
  );

const labels = new Map<string, string>(
  illustrationReportReasons.map(({ value, label }) => [value, label]),
);
/** "Body position looks wrong × 2, Other × 1" */
function reasonsText(sheet: ReportedSheet) {
  return Object.entries(sheet.reasons)
    .map(([reason, count]) => `${labels.get(reason) ?? reason} × ${count}`)
    .join(", ");
}

const pool = processPool();
try {
  if (resolving) {
    const match = /^([a-z0-9-]{1,80})(?::([0-9a-f]{10}))?$/.exec(resolving);
    if (!match?.[1])
      throw new Error(
        `${resolving} isn't an exercise id or <id>:<revision> pair.`,
      );
    const count = await resolveIllustrationReports(match[1], match[2] ?? null);
    console.log(
      `Resolved ${count} open report${count === 1 ? "" : "s"} of ${resolving}.`,
    );
  } else {
    const sheets = await openIllustrationReports();
    if (args.includes("--json")) console.log(JSON.stringify(sheets, null, 2));
    else if (!sheets.length) console.log("No open illustration reports.");
    else
      for (const sheet of sheets) {
        console.log(
          `${sheet.exercise} ${sheet.revision}${sheet.current ? " (current sheet)" : " (an earlier sheet)"}: ${sheet.reports} open report${sheet.reports === 1 ? "" : "s"}, ${sheet.firstReported.slice(0, 10)} to ${sheet.lastReported.slice(0, 10)}`,
        );
        console.log(`  ${reasonsText(sheet)}`);
        for (const note of sheet.notes) console.log(`  - ${printable(note)}`);
      }
  }
} finally {
  await pool.end();
}
