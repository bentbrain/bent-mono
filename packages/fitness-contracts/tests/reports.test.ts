import { describe, expect, test } from "bun:test";
import {
  IllustrationReport,
  IllustrationReportReply,
  illustrationNoteLimit,
  illustrationReportReasons,
  reportCopy,
  reportProblem,
  reportQueue,
} from "../src/reports";

const report = {
  exercise: "squat",
  revision: "29e7c9a82d",
  reason: "body",
  note: "",
} as const;

describe("illustration reports", () => {
  test("list the five reasons in order", () => {
    expect(illustrationReportReasons.map((reason) => reason.label)).toEqual([
      "Doesn't match the video",
      "Body position looks wrong",
      "Equipment looks wrong",
      "Labels are wrong",
      "Other",
    ]);
  });

  test("need a reason, and a note for Other", () => {
    expect(reportProblem(null, "")).toBe(reportCopy.chooseReason);
    expect(reportProblem("other", "  ")).toBe(reportCopy.explainOther);
    expect(reportProblem("other", "The bench is missing")).toBeNull();
    expect(reportProblem("video", "")).toBeNull();
  });

  test("limit the note by characters after trimming", () => {
    const longest = "é".repeat(illustrationNoteLimit);
    expect(reportProblem("labels", ` ${longest} `)).toBeNull();
    expect(reportProblem("labels", `${longest}é`)).toBe(reportCopy.noteTooLong);
    expect(
      IllustrationReport.safeParse({ ...report, note: `${longest}é` }).success,
    ).toBe(false);
  });

  test("refuse a note with a null character, which Fitness can't store", () => {
    expect(reportProblem("body", "before\u0000after")).toBe(
      reportCopy.noteHasNull,
    );
    const parsed = IllustrationReport.safeParse({
      ...report,
      note: "before\u0000after",
    });
    expect(parsed.error?.issues[0]?.message).toBe(reportCopy.noteHasNull);
  });

  test("trim the note and default it to empty", () => {
    expect(
      IllustrationReport.parse({ ...report, note: "  Arms bend  " }).note,
    ).toBe("Arms bend");
    expect(
      IllustrationReport.parse({
        exercise: report.exercise,
        revision: report.revision,
        reason: report.reason,
      }).note,
    ).toBe("");
  });

  test("refuse Other without a note, with its message", () => {
    const parsed = IllustrationReport.safeParse({
      ...report,
      reason: "other",
      note: " ",
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toBe(reportCopy.explainOther);
  });

  test("refuse unknown fields, reasons and malformed ids", () => {
    for (const change of [
      { reason: "colour" },
      { revision: "29E7C9A82D" },
      { revision: "29e7c9a8" },
      { exercise: "Squat" },
      { exercise: "../squat" },
      { owner: "user_1" },
    ])
      expect(
        IllustrationReport.safeParse({ ...report, ...change }).success,
      ).toBe(false);
  });

  test("reply sent or updated", () => {
    expect(IllustrationReportReply.parse({ status: "sent" })).toEqual({
      status: "sent",
    });
    expect(IllustrationReportReply.safeParse({ status: "saved" }).success).toBe(
      false,
    );
  });

  test("send reports of one sheet in order, and other sheets alongside", async () => {
    const send = reportQueue();
    const order: string[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const squat = { exercise: "squat", revision: "29e7c9a82d" };
    const first = send(squat, async () => {
      await held;
      order.push("first");
      throw new Error("offline");
    });
    const second = send(squat, async () => {
      order.push("second");
      return "updated";
    });
    const bench = send(
      { exercise: "bench", revision: "ea0b563645" },
      async () => {
        order.push("bench");
        return "sent";
      },
    );
    expect(await bench).toBe("sent");
    expect(order).toEqual(["bench"]);
    release();
    await expect(first).rejects.toThrow("offline");
    // A failed earlier report doesn't stop the later one.
    expect(await second).toBe("updated");
    expect(order).toEqual(["bench", "first", "second"]);
  });
});
