/**
 * The save reply parsers in shipped iPhone builds 20 (d47496d5) and 35
 * (3aa614a2), copied from packages/fitness-contracts/src/domain.ts. Each
 * takes the build's `recordSchema` as an argument. See README.md.
 */
import { z } from "zod";

type Entry = { id: string; revision: number };
type Request = { id: string; revision: number };
type Saved<R> = {
  status: "saved";
  record: R | null;
  first?: true;
  replayed?: { current: R | null };
};

/** Build 20 (d47496d5). */
export function build20<R extends Entry>(recordSchema: z.ZodType<R>) {
  const resultSchema = z.discriminatedUnion("status", [
    z.object({
      status: z.literal("saved"),
      record: recordSchema.nullable(),
      first: z.literal(true).optional(),
      replayed: z.object({ current: recordSchema.nullable() }).optional(),
      contract: z.number().int().positive().optional(),
    }),
    z.object({
      status: z.literal("conflict"),
      current: recordSchema.nullable(),
      contract: z.number().int().positive().optional(),
    }),
  ]);
  function acknowledgedRecords(
    records: readonly R[],
    request: Request,
    result: Saved<R>,
  ): { records: R[]; settled: boolean } {
    const others = records.filter((r) => r.id !== request.id);
    if (result.replayed)
      return {
        records: result.replayed.current
          ? [...others, result.replayed.current]
          : others,
        settled: true,
      };
    if (!result.first) return { records: [...records], settled: false };
    const held = records.find((r) => r.id === request.id);
    if (held && held.revision > request.revision + 1)
      return { records: [...records], settled: true };
    return {
      records: result.record ? [...others, result.record] : others,
      settled: true,
    };
  }
  return { resultSchema, acknowledgedRecords };
}

/** Build 35 (3aa614a2). */
export function build35<R extends Entry>(recordSchema: z.ZodType<R>) {
  const resultSchema = z.discriminatedUnion("status", [
    z.object({
      status: z.literal("saved"),
      record: recordSchema.nullable(),
      first: z.literal(true).optional(),
      replayed: z.object({ current: recordSchema.nullable() }).optional(),
      contract: z.number().int().positive().optional(),
    }),
    z.object({
      status: z.literal("conflict"),
      current: recordSchema.nullable(),
      reason: z.string().optional(),
      contract: z.number().int().positive().optional(),
    }),
  ]);
  function sameRecordId(a: string, b: string) {
    return a.toLowerCase() === b.toLowerCase();
  }
  function acknowledgedRecords(
    records: readonly R[],
    request: Request,
    result: Saved<R>,
  ): { records: R[]; settled: boolean } {
    const others = records.filter((r) => !sameRecordId(r.id, request.id));
    if (result.replayed)
      return {
        records: result.replayed.current
          ? [...others, result.replayed.current]
          : others,
        settled: true,
      };
    if (!result.first) return { records: [...records], settled: false };
    const held = records.find((r) => sameRecordId(r.id, request.id));
    if (held && held.revision > request.revision + 1)
      return { records: [...records], settled: true };
    return {
      records: result.record ? [...others, result.record] : others,
      settled: true,
    };
  }
  return { resultSchema, acknowledgedRecords };
}
