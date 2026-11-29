/**
 * Reports that an exercise illustration looks wrong. Both apps show the same
 * form with this wording, check it with the same rules and send the same
 * request: the website through a server function, the iPhone app to
 * `POST /api/app/illustration-reports`. Reports sit outside the synced
 * records, so they need no records contract.
 */
import { z } from "zod";

/** What a person can say is wrong, in the order both apps list them. */
export const illustrationReportReasons = [
  { value: "video", label: "Doesn't match the video" },
  { value: "body", label: "Body position looks wrong" },
  { value: "equipment", label: "Equipment looks wrong" },
  { value: "labels", label: "Labels are wrong" },
  { value: "other", label: "Other" },
] as const;
export type IllustrationReportReason =
  (typeof illustrationReportReasons)[number]["value"];
/** One of the report reasons, by value. */
export const reportReason = z.enum(
  illustrationReportReasons.map(({ value }) => value),
);

/** The longest note a report keeps, in characters. */
export const illustrationNoteLimit = 280;

/** The wording both apps use for reports. */
export const reportCopy = {
  action: "Report a problem with this illustration",
  title: "Report a problem",
  intro:
    "Your report goes to the app owner with this exercise and the illustration you're viewing.",
  reasonLabel: "What looks wrong?",
  noteLabel: "Note (optional)",
  /** The note's label once Other is chosen, which needs one. */
  noteRequiredLabel: "Note",
  noteHint: `Up to ${illustrationNoteLimit} characters.`,
  send: "Send report",
  sending: "Sending…",
  cancel: "Cancel",
  done: "Done",
  chooseReason: "Choose what looks wrong.",
  explainOther: "Add a note that says what looks wrong.",
  noteTooLong: `Keep the note to ${illustrationNoteLimit} characters or fewer.`,
  noteHasNull: "Remove the hidden null character from the note.",
  unknownExercise: "This exercise has no illustration to report.",
  unknownRevision:
    "This illustration has changed. Reopen the guide to report the one it shows now.",
  failed: "Your report didn't send. Try again shortly.",
  offline: "You're offline. Try again when you're connected.",
  signInChanged: "Your Fitness sign-in changed. Sign in again to continue.",
} as const;

/** What the confirmation says once a report is saved. */
export const reportConfirmation = {
  sent: {
    title: "Report sent",
    body: "Thanks. The app owner checks each reported illustration against its video.",
  },
  updated: {
    title: "Report updated",
    body: "You'd already reported this illustration, so your report now has this reason and note.",
  },
} as const;

/**
 * The problem with a report's reason and note, or null when it can be sent.
 * Apps send the note trimmed, as Fitness keeps it.
 */
export function reportProblem(
  reason: IllustrationReportReason | null,
  note: string,
) {
  if (!reason) return reportCopy.chooseReason;
  const text = note.trim();
  if ([...text].length > illustrationNoteLimit) return reportCopy.noteTooLong;
  // Fitness stores notes as Postgres text, which can't hold one.
  if (text.includes("\u0000")) return reportCopy.noteHasNull;
  if (reason === "other" && !text) return reportCopy.explainOther;
  return null;
}

/**
 * A report of one illustration sheet: the exercise, the sheet's `revision`
 * from its guide, a reason and an optional note.
 */
export const IllustrationReport = z
  .object({
    exercise: z.string().regex(/^[a-z0-9-]{1,80}$/, reportCopy.unknownExercise),
    revision: z.string().regex(/^[0-9a-f]{10}$/, reportCopy.unknownRevision),
    reason: z.enum(reportReason.options, reportCopy.chooseReason),
    note: z
      .string()
      .trim()
      .refine(
        (note) => [...note].length <= illustrationNoteLimit,
        reportCopy.noteTooLong,
      )
      .refine((note) => !note.includes("\u0000"), reportCopy.noteHasNull)
      .default(""),
  })
  .strict()
  .refine((report) => report.reason !== "other" || report.note !== "", {
    message: reportCopy.explainOther,
    path: ["note"],
  });
export type IllustrationReport = z.input<typeof IllustrationReport>;

/**
 * The reply to a report. `updated` means the person already had an open
 * report of this sheet, which now has the new reason and note.
 */
export const IllustrationReportReply = z.object({
  status: z.enum(["sent", "updated"]),
});
export type IllustrationReportReply = z.infer<typeof IllustrationReportReply>;

/**
 * Sends reports of the same sheet one at a time, in the order they were
 * sent. A report sent after the sheet closed and opened again waits for the
 * earlier one to finish, so Fitness saves the later reason and note last.
 * Each app keeps one queue for as long as it runs, so `work` must carry the
 * account it was sent for and refuse to send for another.
 */
export function reportQueue() {
  const pending = new Map<string, Promise<unknown>>();
  return function send<T>(
    report: Pick<IllustrationReport, "exercise" | "revision">,
    work: () => Promise<T>,
  ): Promise<T> {
    const key = `${report.exercise}-${report.revision}`;
    const run = (pending.get(key) ?? Promise.resolve()).then(work);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    pending.set(key, settled);
    void settled.then(() => {
      if (pending.get(key) === settled) pending.delete(key);
    });
    return run;
  };
}
