import { z } from "zod";
import { recordSchema } from "@bent/fitness-contracts/domain";
import { database } from "./db";
import { proposalOf } from "./store";
import { requireReader, storedContractReadOnly } from "./contract";

/** Thrown inside an export's snapshot once the client stops the download. */
class ExportCancelled extends Error {}

const reportRow = z.object({
  exercise: z.string(),
  revision: z.string(),
  reason: z.string(),
  note: z.string(),
  status: z.string(),
  created_at: z.coerce.date(),
  updated_at: z.coerce.date(),
  resolved_at: z.coerce.date().nullable(),
});

/**
 * The owner's records, plan proposals, illustration reports and photos as
 * one `bent-fitness-v1` JSON download, streamed from a single read-only
 * snapshot. With `reader`, the contract the client was built with, it
 * throws `ReaderOutdated` before replying when that snapshot's stored
 * contract is newer, so the status matches the records the export holds.
 */
export async function exportResponse(owner: string, reader?: number) {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  // A download the client stops ends the snapshot early; nothing is sent
  // to the stream after that.
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(started) {
      controller = started;
    },
    cancel() {
      cancelled = true;
    },
  });
  const push = (chunk: Uint8Array) => {
    if (cancelled) throw new ExportCancelled();
    controller.enqueue(chunk);
  };
  let ready = () => {};
  let refuse: (error: unknown) => void = () => {};
  const decided = new Promise<void>((resolve, reject) => {
    ready = resolve;
    refuse = reject;
  });
  void database()
    .begin("isolation level repeatable read read only", async (sql) => {
      const { tables, minimum } = await storedContractReadOnly(sql);
      requireReader(reader, minimum);
      ready();
      push(
        encoder.encode(
          '{"format":"bent-fitness-v1","exportedAt":' +
            JSON.stringify(new Date().toISOString()) +
            ',"records":[',
        ),
      );
      let separator = "";
      for await (const rows of sql`SELECT id,revision,data,updated_at FROM ${sql(tables.records)} WHERE owner_id=${owner} AND deleted=false ORDER BY updated_at`.cursor(
        25,
      )) {
        for (const row of rows) {
          const record = recordSchema.parse({
            ...row,
            updatedAt: z.coerce.date().parse(row.updated_at).toISOString(),
          });
          push(encoder.encode(separator + JSON.stringify(record)));
          separator = ",";
        }
      }
      // Plan proposals assistants made, with their status, outside the
      // synced records.
      push(encoder.encode('],"planProposals":['));
      separator = "";
      for await (const rows of sql`SELECT id,status,plan,created_at,decided_at FROM ${sql(tables.proposals)} WHERE owner_id=${owner} ORDER BY created_at`.cursor(
        25,
      )) {
        for (const row of rows) {
          push(encoder.encode(separator + JSON.stringify(proposalOf(row))));
          separator = ",";
        }
      }
      // Reports the owner sent about exercise illustrations.
      push(encoder.encode('],"illustrationReports":['));
      separator = "";
      for await (const rows of sql`SELECT exercise,revision,reason,note,status,created_at,updated_at,resolved_at FROM fitness_illustration_reports WHERE owner_id=${owner} ORDER BY created_at`.cursor(
        25,
      )) {
        for (const row of rows) {
          const report = reportRow.parse(row);
          push(
            encoder.encode(
              separator +
                JSON.stringify({
                  exercise: report.exercise,
                  revision: report.revision,
                  reason: report.reason,
                  note: report.note,
                  status: report.status,
                  createdAt: report.created_at.toISOString(),
                  updatedAt: report.updated_at.toISOString(),
                  resolvedAt: report.resolved_at?.toISOString() ?? null,
                }),
            ),
          );
          separator = ",";
        }
      }
      push(encoder.encode('],"photos":['));
      separator = "";
      for await (const rows of sql`SELECT id,name,content_type,bytes FROM fitness_photos WHERE owner_id=${owner} ORDER BY created_at`.cursor(
        1,
      )) {
        for (const row of rows) {
          const photo = z
            .object({
              id: z.string(),
              name: z.string(),
              content_type: z.string(),
              bytes: z.instanceof(Uint8Array),
            })
            .parse(row);
          push(
            encoder.encode(
              separator +
                JSON.stringify({
                  id: photo.id,
                  name: photo.name,
                  type: photo.content_type,
                  base64: Buffer.from(photo.bytes).toString("base64"),
                }),
            ),
          );
          separator = ",";
        }
      }
      push(encoder.encode("]}"));
    })
    .then(
      () => {
        if (!cancelled) controller.close();
      },
      (error: unknown) => {
        // Before the reply, the error decides its status; after, it ends
        // the download, unless the client already stopped it.
        refuse(error);
        if (!cancelled) controller.error(error);
      },
    )
    .catch(() => undefined);
  await decided;
  return new Response(stream, {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": 'attachment; filename="fitness-export.json"',
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
