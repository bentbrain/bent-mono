import type { TransactionSql } from "postgres";
import { z } from "zod";
import { recordSchema } from "@bent/fitness-contracts/domain";
import { relation, transaction } from "./db";
import { proposalColumns, proposalOf } from "./store";
import { requireReader, storedContractReadOnly } from "./contract";
import { ContractUnavailable, ReaderOutdated } from "./contract-errors";
import { pageOutdatedMessage } from "../page-outdated";
import { PhotosUnavailable, photoObjects } from "./photo-objects";

/** Thrown inside an export's snapshot once the client stops the download. */
class ExportCancelled extends Error {}
/**
 * Thrown inside an export's snapshot when the bucket no longer holds a
 * photo the snapshot names, as when the photo was removed after the
 * snapshot began.
 */
class PhotoGone extends Error {}
/** Snapshots an export tries before a missing photo refuses it. */
const exportAttempts = 3;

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
 * The bytes of the owner's photos stored in the photo bucket, by photo ID.
 * Throws `PhotosUnavailable` when storage isn't configured, isn't the
 * bucket the database records or can't be reached, and `PhotoGone` when
 * it lacks one of them.
 */
async function bucketPhotos(sql: TransactionSql, owner: string) {
  const photos = new Map<string, Uint8Array>();
  const rows = z
    .array(z.object({ id: z.string(), object_key: z.string() }))
    .parse(
      await sql`SELECT id::text AS id, object_key FROM ${relation(sql, "fitness_photos")} WHERE owner_id=${owner} AND object_key IS NOT NULL`,
    );
  if (!rows.length) return photos;
  const objects = photoObjects();
  if (!objects) throw new PhotosUnavailable();
  const [bucket] =
    await sql`SELECT location FROM ${relation(sql, "fitness_photo_bucket")}`;
  if (bucket?.location !== objects.location) {
    console.error("fitness.photos.bucket_mismatch");
    throw new PhotosUnavailable();
  }
  for (const row of rows) {
    const bytes = await objects.get(row.object_key).catch((error: unknown) => {
      console.error("fitness.photos.export_failed", {
        name: error instanceof Error ? error.name : typeof error,
      });
      throw new PhotosUnavailable();
    });
    if (!bytes) throw new PhotoGone();
    photos.set(row.id, bytes);
  }
  return photos;
}

/**
 * The owner's records, plan proposals, illustration reports and photos as
 * one `bent-fitness-v1` JSON download, streamed from a single read-only
 * snapshot. With `reader`, the contract the client was built with, it
 * throws `ReaderOutdated` before replying when that snapshot's stored
 * contract is newer, so the status matches the records the export holds.
 * A photo removed while its snapshot reads the bucket sends it to a fresh
 * snapshot, which leaves the photo out.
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
  const snapshot = () =>
    transaction(
      async (sql) => {
        const { minimum } = await storedContractReadOnly(sql);
        requireReader(reader, minimum);
        // Photos in the bucket are read before the reply starts, so a photo
        // removed during the download is still in it, and storage that
        // can't serve them refuses the export instead of cutting it short.
        const fromBucket = await bucketPhotos(sql, owner);
        ready();
        push(
          encoder.encode(
            '{"format":"bent-fitness-v1","exportedAt":' +
              JSON.stringify(new Date().toISOString()) +
              ',"records":[',
          ),
        );
        let separator = "";
        for await (const rows of sql`SELECT id,revision,data,updated_at FROM ${relation(sql, "fitness_records")} WHERE owner_id=${owner} AND deleted=false ORDER BY updated_at`.cursor(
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
        for await (const rows of sql`SELECT ${proposalColumns(sql)} FROM ${relation(sql, "fitness_plan_proposals")} WHERE owner_id=${owner} ORDER BY created_at`.cursor(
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
        for await (const rows of sql`SELECT exercise,revision,reason,note,status,created_at,updated_at,resolved_at FROM ${relation(sql, "fitness_illustration_reports")} WHERE owner_id=${owner} ORDER BY created_at`.cursor(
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
        for await (const rows of sql`SELECT id,name,content_type,bytes,object_key FROM ${relation(sql, "fitness_photos")} WHERE owner_id=${owner} ORDER BY created_at`.cursor(
          1,
        )) {
          for (const row of rows) {
            const photo = z
              .object({
                id: z.string(),
                name: z.string(),
                content_type: z.string(),
              })
              .parse(row);
            const bytes =
              fromBucket.get(photo.id) ??
              z.instanceof(Uint8Array).parse(row.bytes);
            push(
              encoder.encode(
                separator +
                  JSON.stringify({
                    id: photo.id,
                    name: photo.name,
                    type: photo.content_type,
                    base64: Buffer.from(bytes).toString("base64"),
                  }),
              ),
            );
            separator = ",";
          }
        }
        push(encoder.encode("]}"));
      },
      { mode: "isolation level repeatable read read only" },
    );
  void (async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        await snapshot();
        if (!cancelled) controller.close();
        return;
      } catch (thrown) {
        // `PhotoGone` comes before the reply starts.
        if (thrown instanceof PhotoGone && attempt < exportAttempts) continue;
        if (thrown instanceof PhotoGone)
          console.error("fitness.photos.export_failed", { name: "PhotoGone" });
        const error =
          thrown instanceof PhotoGone ? new PhotosUnavailable() : thrown;
        // Before the reply, the error decides its status; after, it ends
        // the download, unless the client already stopped it.
        refuse(error);
        if (!cancelled) controller.error(error);
        return;
      }
    }
  })().catch(() => undefined);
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

/**
 * The export a signed-in page downloads. When this deployment is older
 * than the records Fitness stores it answers 409 with the message pages
 * show to reload, and when the database holds no contract, or photo
 * storage isn't configured and the account has photos stored there, 503,
 * before any record is sent.
 */
export async function browserExport(owner: string) {
  try {
    return await exportResponse(owner);
  } catch (error) {
    const headers = { "Cache-Control": "no-store" };
    if (error instanceof ReaderOutdated)
      return new Response(pageOutdatedMessage, { status: 409, headers });
    if (
      error instanceof ContractUnavailable ||
      error instanceof PhotosUnavailable
    )
      return new Response(error.message, { status: 503, headers });
    throw error;
  }
}
