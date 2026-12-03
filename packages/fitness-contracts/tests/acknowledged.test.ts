import { describe, expect, test } from "bun:test";
import { acknowledgedRecords, resultSchema } from "../src/domain";
import type { RecordEntry } from "../src/domain";

const id = "00000000-0000-4000-8000-0000000000c1";
const weighIn = (revision: number, kg: number): RecordEntry => ({
  id,
  revision,
  data: { kind: "weight", date: "2026-11-20", kg },
  updatedAt: "2026-11-20T00:00:00.000Z",
});
const other: RecordEntry = {
  ...weighIn(1, 70),
  id: "00000000-0000-4000-8000-0000000000c2",
};
const request = {
  operationId: "00000000-0000-4000-8000-0000000000c3",
  id,
  revision: 0,
  data: { kind: "weight" as const, date: "2026-11-20", kg: 80 },
};

describe("acknowledged saves", () => {
  test("a first save's reply installs the saved record and settles the change", () => {
    expect(
      acknowledgedRecords([other], request, {
        status: "saved",
        record: weighIn(1, 80),
        first: true,
      }),
    ).toEqual({ records: [other, weighIn(1, 80)], settled: true });
    // A removal saves no record.
    expect(
      acknowledgedRecords(
        [other, weighIn(1, 80)],
        { ...request, revision: 1, data: null },
        { status: "saved", record: null, first: true },
      ),
    ).toEqual({ records: [other], settled: true });
    // A newer revision the client already holds stays.
    expect(
      acknowledgedRecords([other, weighIn(3, 83)], request, {
        status: "saved",
        record: weighIn(1, 80),
        first: true,
      }),
    ).toEqual({ records: [other, weighIn(3, 83)], settled: true });
  });

  test("a change queued under an upper-case ID replaces the record Fitness stores in lower case", () => {
    const upper = { ...request, id: id.toUpperCase() };
    expect(
      acknowledgedRecords(
        [other, weighIn(1, 80)],
        { ...upper, revision: 1 },
        {
          status: "saved",
          record: weighIn(2, 81),
          first: true,
        },
      ),
    ).toEqual({ records: [other, weighIn(2, 81)], settled: true });
  });

  test("a replayed reply holds the record as Fitness has it now", () => {
    // Another device removed it after the first save.
    expect(
      acknowledgedRecords([other], request, {
        status: "saved",
        record: weighIn(1, 80),
        replayed: { current: null },
      }),
    ).toEqual({ records: [other], settled: true });
    // Or changed it.
    expect(
      acknowledgedRecords([other, weighIn(1, 80)], request, {
        status: "saved",
        record: weighIn(1, 80),
        replayed: { current: weighIn(2, 82) },
      }),
    ).toEqual({ records: [other, weighIn(2, 82)], settled: true });
  });

  test("a reply without either marker changes nothing and leaves the change for a load to settle", () => {
    for (const held of [[other], [other, weighIn(2, 82)]])
      expect(
        acknowledgedRecords(held, request, {
          status: "saved",
          record: weighIn(1, 80),
        }),
      ).toEqual({ records: held, settled: false });
  });

  test("replies from releases without the markers still parse", () => {
    expect(
      resultSchema.parse({ status: "saved", record: weighIn(1, 80) }),
    ).toEqual({ status: "saved", record: weighIn(1, 80) });
    expect(
      resultSchema.parse({ status: "saved", record: null, first: true }),
    ).toEqual({ status: "saved", record: null, first: true });
  });
});
