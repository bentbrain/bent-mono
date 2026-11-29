import { describe, expect, test } from "bun:test";
import { acknowledgedRecords } from "../src/domain";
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
  test("a first reply installs the saved record", () => {
    expect(
      acknowledgedRecords([other], request, {
        status: "saved",
        record: weighIn(1, 80),
      }),
    ).toEqual([other, weighIn(1, 80)]);
  });

  test("a replayed reply holds the record as Fitness has it now", () => {
    // Another device removed it after the first save.
    expect(
      acknowledgedRecords([other], request, {
        status: "saved",
        record: weighIn(1, 80),
        replayed: { current: null },
      }),
    ).toEqual([other]);
    // Or changed it.
    expect(
      acknowledgedRecords([other, weighIn(1, 80)], request, {
        status: "saved",
        record: weighIn(1, 80),
        replayed: { current: weighIn(2, 82) },
      }),
    ).toEqual([other, weighIn(2, 82)]);
  });

  test("a reply from a release without replays never replaces a newer record", () => {
    expect(
      acknowledgedRecords([other, weighIn(2, 82)], request, {
        status: "saved",
        record: weighIn(1, 80),
      }),
    ).toEqual([other, weighIn(2, 82)]);
    // A removal saves no record.
    expect(
      acknowledgedRecords(
        [other, weighIn(1, 80)],
        { ...request, revision: 1, data: null },
        {
          status: "saved",
          record: null,
        },
      ),
    ).toEqual([other]);
  });

  test("a reply without replayed to a change a later load already covered keeps what the load showed", () => {
    // First sent at 100; a load that started at 150 shows it removed.
    const reply = { status: "saved" as const, record: weighIn(1, 80) };
    expect(
      acknowledgedRecords([other], request, reply, {
        sentAt: 100,
        loadStartedAt: 150,
      }),
    ).toEqual([other]);
    expect(
      acknowledgedRecords([other, weighIn(2, 82)], request, reply, {
        sentAt: 100,
        loadStartedAt: 150,
      }),
    ).toEqual([other, weighIn(2, 82)]);
    // A load from before the first send can't have seen it.
    expect(
      acknowledgedRecords([other], request, reply, {
        sentAt: 100,
        loadStartedAt: 90,
      }),
    ).toEqual([other, weighIn(1, 80)]);
    expect(
      acknowledgedRecords([other], request, reply, { sentAt: 100 }),
    ).toEqual([other, weighIn(1, 80)]);
    // A replayed reply says how Fitness has it now, whatever loaded since.
    expect(
      acknowledgedRecords(
        [other],
        request,
        { ...reply, replayed: { current: weighIn(3, 83) } },
        { sentAt: 100, loadStartedAt: 150 },
      ),
    ).toEqual([other, weighIn(3, 83)]);
  });
});
