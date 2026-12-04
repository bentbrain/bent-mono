import { z } from "zod";
import { guides } from "@bent/fitness-contracts/guides";
import {
  IllustrationReport,
  reportCopy,
  reportReason,
} from "@bent/fitness-contracts/reports";
import type {
  IllustrationReportReason,
  IllustrationReportReply,
} from "@bent/fitness-contracts/reports";
import manifest from "../../public/exercise-guides/manifest.json";
import { relation, transaction } from "./db";

/** A report Fitness refused. The message is safe to show. */
export class ReportRuleError extends Error {}
/** How many illustration reports one account can keep, open or resolved. */
export const accountReportLimit = 500;

/**
 * Every sheet Fitness serves, as `<id>-<revision>`. Released builds keep
 * showing the revisions they shipped with, and the manifest keeps each of
 * them, so a report of any sheet an app can show is accepted. An iPhone
 * build can show a sheet before this release's catalogue has its guide,
 * so reports follow the manifest rather than the guides here.
 */
const sheets = new Set(
  Object.keys(manifest.pictures).flatMap((path) => {
    const match = /^([a-z0-9-]+-[0-9a-f]{10})\.png$/.exec(path);
    return match?.[1] ? [match[1]] : [];
  }),
);
const reportable = new Set([...sheets].map((sheet) => sheet.slice(0, -11)));

/**
 * Saves a report the website sent for `sentFor`, the account its page
 * showed, once `owner` is signed in. A report that waited behind another
 * while a different account signed in is refused.
 */
export async function saveWebsiteReport(
  owner: string,
  sentFor: string,
  report: IllustrationReport,
) {
  if (sentFor !== owner) throw new ReportRuleError(reportCopy.signInChanged);
  return saveIllustrationReport(owner, report);
}

/**
 * Saves the account's report of one illustration sheet. A second report of
 * the same sheet while the first is open replaces its reason and note.
 */
export async function saveIllustrationReport(
  owner: string,
  input: IllustrationReport,
): Promise<IllustrationReportReply> {
  const parsed = IllustrationReport.safeParse(input);
  if (!parsed.success)
    throw new ReportRuleError(
      parsed.error.issues[0]?.message ?? reportCopy.failed,
    );
  const report = parsed.data;
  if (!reportable.has(report.exercise))
    throw new ReportRuleError(reportCopy.unknownExercise);
  if (!sheets.has(`${report.exercise}-${report.revision}`))
    throw new ReportRuleError(reportCopy.unknownRevision);
  const [row] = await transaction(async (sql) => {
    await sql`INSERT INTO ${relation(sql, "fitness_accounts")}(owner_id) VALUES(${owner}) ON CONFLICT DO NOTHING`;
    // Reports by one account are serialized, so the count holds.
    await sql`SELECT owner_id FROM ${relation(sql, "fitness_accounts")} WHERE owner_id=${owner} FOR UPDATE`;
    // An open report of this sheet takes the new reason and note.
    const updated =
      await sql`UPDATE ${relation(sql, "fitness_illustration_reports")} SET reason=${report.reason}, note=${report.note}, updated_at=now() WHERE owner_id=${owner} AND exercise=${report.exercise} AND revision=${report.revision} AND status='open' RETURNING false AS inserted`;
    if (updated.length) return updated;
    const [kept] =
      await sql`SELECT count(*) AS total FROM ${relation(sql, "fitness_illustration_reports")} WHERE owner_id=${owner}`;
    if (z.coerce.number().parse(kept?.total) >= accountReportLimit)
      throw new ReportRuleError(
        `This account has sent ${accountReportLimit} illustration reports, the most it can.`,
      );
    return sql`INSERT INTO ${relation(sql, "fitness_illustration_reports")}(owner_id,exercise,revision,reason,note) VALUES(${owner},${report.exercise},${report.revision},${report.reason},${report.note}) ON CONFLICT (owner_id,exercise,revision) WHERE status='open' DO UPDATE SET reason=EXCLUDED.reason, note=EXCLUDED.note, updated_at=now() RETURNING (xmax = 0) AS inserted`;
  });
  return {
    status: z.object({ inserted: z.boolean() }).parse(row).inserted
      ? "sent"
      : "updated",
  };
}

const openRow = z.object({
  exercise: z.string(),
  revision: z.string(),
  reason: reportReason,
  note: z.string(),
  created_at: z.coerce.date(),
  updated_at: z.coerce.date(),
});

/** The open reports of one sheet, for the app owner. */
export type ReportedSheet = {
  exercise: string;
  revision: string;
  /** Whether the guide still shows this sheet. */
  current: boolean;
  reports: number;
  reasons: Partial<Record<IllustrationReportReason, number>>;
  notes: string[];
  firstReported: string;
  lastReported: string;
};

/**
 * Open reports grouped by sheet, most reported first. Each group counts its
 * reports and reasons and lists the notes, without the accounts that sent
 * them.
 */
export async function openIllustrationReports(): Promise<ReportedSheet[]> {
  const rows = z
    .array(openRow)
    .parse(
      await transaction(
        (sql) =>
          sql`SELECT exercise, revision, reason, note, created_at, updated_at FROM ${relation(sql, "fitness_illustration_reports")} WHERE status='open' ORDER BY exercise, revision, updated_at`,
      ),
    );
  const current = new Map(guides.map((guide) => [guide.id, guide.revision]));
  const groups = new Map<string, ReportedSheet>();
  for (const row of rows) {
    const key = `${row.exercise}-${row.revision}`;
    const group = groups.get(key) ?? {
      exercise: row.exercise,
      revision: row.revision,
      current: current.get(row.exercise) === row.revision,
      reports: 0,
      reasons: {},
      notes: [],
      firstReported: row.created_at.toISOString(),
      lastReported: row.updated_at.toISOString(),
    };
    group.reports += 1;
    group.reasons[row.reason] = (group.reasons[row.reason] ?? 0) + 1;
    if (row.note) group.notes.push(row.note);
    if (row.created_at.toISOString() < group.firstReported)
      group.firstReported = row.created_at.toISOString();
    if (row.updated_at.toISOString() > group.lastReported)
      group.lastReported = row.updated_at.toISOString();
    groups.set(key, group);
  }
  return [...groups.values()].sort(
    (a, b) =>
      b.reports - a.reports ||
      a.exercise.localeCompare(b.exercise) ||
      a.revision.localeCompare(b.revision),
  );
}

/**
 * A note as one line of plain text: line breaks, terminal control codes and
 * invisible formatting characters print as escapes, so a note can't look
 * like a report header or change the terminal.
 */
export function printable(note: string) {
  return note.replace(
    /[\p{Cc}\p{Cf}\u2028\u2029]/gu,
    (character) =>
      `\\u{${(character.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}}`,
  );
}

/**
 * Resolves the open reports of an exercise's sheets: one revision, or every
 * revision when `revision` is null. Returns how many it resolved.
 */
export async function resolveIllustrationReports(
  exercise: string,
  revision: string | null,
) {
  const rows = await transaction((sql) =>
    revision
      ? sql`UPDATE ${relation(sql, "fitness_illustration_reports")} SET status='resolved', resolved_at=now() WHERE status='open' AND exercise=${exercise} AND revision=${revision} RETURNING id`
      : sql`UPDATE ${relation(sql, "fitness_illustration_reports")} SET status='resolved', resolved_at=now() WHERE status='open' AND exercise=${exercise} RETURNING id`,
  );
  return rows.length;
}
