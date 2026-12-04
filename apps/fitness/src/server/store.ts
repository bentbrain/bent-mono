import { createHash } from "node:crypto";
import { requiredContract } from "@bent/fitness-contracts";
import { requireReader, storedContract } from "./contract";
import { relation, relationName, schemaIn, transaction, type Pool } from "./db";
import {
  mutationSchema,
  recordSchema,
  resultSchema,
  settingsId,
  settingsSchema,
  localDate,
  correctionProblem,
  plannedSession,
  regularSessionId,
  sameData,
  trainingRecords,
  unplannedWorkoutSessionId,
} from "@bent/fitness-contracts/domain";
import type {
  Entity,
  Mutation,
  RecordEntry,
  SaveResult,
  Settings,
  Workout,
} from "@bent/fitness-contracts/domain";
import {
  planProposalRecordSchema,
  proposalPageVersion,
  proposalStatuses,
  reviewPlan,
} from "@bent/fitness-contracts/proposal";
import type {
  PlanProposalRecord,
  StoredPlan,
} from "@bent/fitness-contracts/proposal";
import { customMovementSchema } from "@bent/fitness-contracts/custom";
import type { CustomMovement } from "@bent/fitness-contracts/custom";
import type { CustomExercise } from "@bent/fitness-contracts/domain";
import {
  extraSessionLocked,
  movedWeekDays,
  regularSessionChange,
  weekActivityConflict,
} from "@bent/fitness-contracts/week";
import { z } from "zod";
import type { TransactionSql } from "postgres";
const rowSchema = z.object({
  id: z.string(),
  revision: z.number(),
  data: z.unknown(),
  updated_at: z.coerce.date(),
});
function entry(row: unknown) {
  const r = rowSchema.parse(row);
  return recordSchema.parse({ ...r, updatedAt: r.updated_at.toISOString() });
}
/**
 * The records, receipts and plan proposals tables, as identifiers, once
 * the stored records contract is read with a shared lock held until the
 * transaction ends.
 */
async function tablesIn(sql: TransactionSql) {
  await storedContract(sql);
  return {
    records: relation(sql, "fitness_records"),
    operations: relation(sql, "fitness_operations"),
    proposals: relation(sql, "fitness_plan_proposals"),
  };
}
/** Runs `work` in `sql`'s transaction, or in a transaction of its own. */
function within<T>(
  sql: TransactionSql | undefined,
  work: (sql: TransactionSql) => Promise<T>,
): Promise<T> {
  return sql ? work(sql) : transaction(work);
}
/**
 * The account's records, read with the stored records contract in one
 * transaction. Refuses while the database holds no records contract, or a
 * newer one than this deployment understands.
 */
export async function loadRecords(
  owner: string,
  sql?: TransactionSql,
): Promise<RecordEntry[]> {
  return within(sql, async (tx) => {
    const t = await tablesIn(tx);
    const rows =
      await tx`SELECT id, revision, data, updated_at FROM ${t.records} WHERE owner_id=${owner} AND deleted=false ORDER BY updated_at DESC`;
    return rows.map(entry);
  });
}
/**
 * The records and the minimum contract Fitness serves, read in one
 * transaction for a reader built for contract `reader`. Throws
 * `ReaderOutdated` when the reader is older than the minimum.
 */
export async function loadServed(owner: string, reader: number) {
  return transaction(async (sql) => {
    const contract = (await storedContract(sql)).minimum;
    requireReader(reader, contract);
    return { records: await loadRecords(owner, sql), contract };
  });
}
/**
 * Saves one change. With `reader`, the contract the client was built with,
 * a client older than the minimum gets `ReaderOutdated` and nothing saves.
 * The reply carries the stored contract this transaction read.
 */
export async function saveRecord(
  owner: string,
  input: Mutation,
  reader?: number,
): Promise<SaveResult> {
  const request = mutationSchema.parse(input);
  return transaction(async (sql) => {
    await lockAccount(sql, owner);
    const result = await saveWithin(sql, owner, request, reader, {
      queued: true,
    });
    await compactReceipts(sql, owner);
    // The contract the reply's records belong to, from this transaction.
    return { ...result, contract: (await storedContract(sql)).minimum };
  });
}
/** A record rule rejected the change. The message is safe to show. */
export class StoreRuleError extends Error {}
export class ConnectionEntryDenied extends StoreRuleError {}
export class BatchConflict extends Error {
  constructor(readonly current: RecordEntry | null) {
    super("A record changed before this change could be saved.");
  }
}
export type AccountChange = {
  records(): Promise<RecordEntry[]>;
  /** Saves a change, or throws BatchConflict to roll back the request. */
  save(input: Mutation): Promise<RecordEntry | null>;
  /** The minimum contract Fitness serves, held until the request commits. */
  contract(): Promise<number>;
  proposals: PlanProposals;
  latestUndo(): Promise<{
    id: string;
    entries: { id: string; revision: number }[];
    undone?: boolean;
  } | null>;
  markUndone(id: string): Promise<void>;
};
/** The account's plan proposals within an open transaction. */
type PlanProposals = {
  /** Records `plan` as the pending proposal, replacing any earlier one. */
  propose(
    plan: StoredPlan,
    movements: Record<string, CustomMovement>,
  ): Promise<PlanProposalRecord>;
};
const proposalMovementsSchema = z.record(z.string(), z.unknown()).catch({});
const proposalRow = z.object({
  id: z.string(),
  status: z.enum(proposalStatuses),
  plan: z.unknown(),
  plan_details: z.unknown().optional(),
  created_at: z.coerce.date(),
  decided_at: z.coerce.date().nullable(),
});
export function proposalOf(row: unknown): PlanProposalRecord {
  const r = proposalRow.parse(row);
  return planProposalRecordSchema.parse({
    id: r.id,
    status: r.status,
    plan: r.plan_details ?? r.plan,
    createdAt: r.created_at.toISOString(),
    decidedAt: r.decided_at?.toISOString() ?? null,
  });
}
export const proposalColumns = (sql: TransactionSql) =>
  sql`id, status, plan, plan_details, created_at, decided_at`;
function planProposals(sql: TransactionSql, owner: string): PlanProposals {
  return {
    async propose(plan, movements) {
      const t = await tablesIn(sql);
      await sql`UPDATE ${t.proposals} SET status='replaced', decided_at=now() WHERE owner_id=${owner} AND status='pending'`;
      // Earlier deployments can still read the summary. Their review rejects
      // it as incomplete, so only a reader of the full plan can accept it.
      const details = plan.additionalSessions ? sql.json(plan) : null;
      const summary = sql.json(
        plan.additionalSessions ? { summary: plan.summary } : plan,
      );
      const [row] =
        await sql`INSERT INTO ${t.proposals}(owner_id,id,plan,plan_details,custom_exercise_movements) VALUES(${owner},${crypto.randomUUID()},${summary},${details},${sql.json(movements)}) RETURNING ${proposalColumns(sql)}`;
      return proposalOf(row);
    },
  };
}
/**
 * The account's pending plan proposal and its records, read in one
 * transaction for a reader built for contract `reader`, like `loadServed`.
 */
export async function proposalServed(
  owner: string,
  reader: number,
  version = 1,
) {
  return transaction(async (sql) => {
    requireReader(reader, (await storedContract(sql)).minimum);
    const proposal = await pendingProposal(owner, sql);
    if (proposal?.plan.additionalSessions)
      requireReader(version, proposalPageVersion);
    return {
      proposal,
      records: proposal ? await loadRecords(owner, sql) : [],
    };
  });
}
/** The account's pending plan proposal, if any. */
export async function pendingProposal(owner: string, sql?: TransactionSql) {
  return within(sql, async (tx) => {
    const t = await tablesIn(tx);
    const [row] =
      await tx`SELECT ${proposalColumns(tx)} FROM ${t.proposals} WHERE owner_id=${owner} AND status='pending'`;
    return row ? proposalOf(row) : null;
  });
}
/** One proposal and its preview records from the same database snapshot. */
export async function proposalById(
  owner: string,
  id: string,
  { preview, readActivity }: { preview: boolean; readActivity: boolean },
) {
  return within(undefined, async (tx) => {
    const t = await tablesIn(tx);
    const contract = (await storedContract(tx)).minimum;
    const [row] =
      await tx`SELECT ${proposalColumns(tx)}, CASE WHEN ${preview} AND p.status='pending' THEN (
        SELECT jsonb_agg(jsonb_build_object('id', r.id, 'revision', r.revision, 'data', r.data, 'updated_at', r.updated_at) ORDER BY r.updated_at DESC)
        FROM ${t.records} AS r
        WHERE r.owner_id=p.owner_id AND r.deleted=false
          AND (r.id=${settingsId} OR (${readActivity} AND r.data->>'kind' IN ('run', 'workout', 'workoutCorrection')))
      ) END AS records FROM ${t.proposals} AS p WHERE p.owner_id=${owner} AND p.id=${id}`;
    return row
      ? {
          proposal: proposalOf(row),
          records: z
            .array(z.unknown())
            .parse(row.records ?? [])
            .map(entry),
          contract,
        }
      : null;
  });
}
/** The account's runs, workouts and corrections, including hidden workouts. */
async function workoutRecords(sql: TransactionSql, owner: string) {
  const t = await tablesIn(sql);
  const rows =
    await sql`SELECT id,revision,data,updated_at FROM ${t.records} WHERE owner_id=${owner} AND deleted=false AND data->>'kind' IN ('run','workout','workoutCorrection')`;
  return rows.map(entry);
}
const decisionNames = {
  accepted: "accepted",
  dismissed: "dismissed",
  replaced: "replaced by a newer proposal",
} as const;
/** The settings changed after the owner reviewed a proposal against them. */
export class ProposalReviewStale extends StoreRuleError {}
/**
 * Accepts or dismisses a pending proposal. Accepting needs the settings
 * revision the owner reviewed the proposal against; it checks the plan
 * against those settings and saves them in the same transaction. Repeating
 * a decision already made returns the same result.
 */
export async function decideProposal(
  owner: string,
  id: string,
  decision:
    { status: "accepted"; reviewedRevision: number } | { status: "dismissed" },
  reader?: number,
  version = 1,
): Promise<PlanProposalRecord> {
  return transaction(async (sql) => {
    await lockAccount(sql, owner);
    requireReader(reader, (await storedContract(sql)).minimum);
    const t = await tablesIn(sql);
    const [pending] =
      await sql`SELECT ${proposalColumns(sql)}, custom_exercise_movements FROM ${t.proposals} WHERE owner_id=${owner} AND id=${id}`;
    if (!pending)
      throw new StoreRuleError("This plan proposal is no longer available.");
    const proposal = proposalOf(pending);
    if (proposal.status === decision.status) return proposal;
    if (proposal.status !== "pending")
      throw new StoreRuleError(
        `This plan proposal was ${decisionNames[proposal.status]}.`,
      );
    if (decision.status === "accepted") {
      if (reader !== undefined && proposal.plan.additionalSessions)
        requireReader(version, proposalPageVersion);
      const [row] =
        await sql`SELECT id,revision,data,updated_at FROM ${t.records} WHERE owner_id=${owner} AND id=${settingsId} AND deleted=false`;
      const record = row ? entry(row) : null;
      if (record?.data.kind !== "settings")
        throw new StoreRuleError("Set up Fitness before accepting a plan.");
      if (record.revision !== decision.reviewedRevision)
        throw new ProposalReviewStale(
          "Your settings changed after you opened this plan. Check its changes again before accepting.",
        );
      const settings = record.data;
      const check = reviewPlan(
        settings,
        proposal.plan,
        localDate(settings.timezone),
        await workoutRecords(sql, owner),
        { stored: true },
      );
      if (!check.ok)
        throw new StoreRuleError(
          `This plan no longer fits your account: ${check.errors.map((e) => e.message).join(" ")}`,
        );
      const saved = await saveWithin(sql, owner, {
        operationId: crypto.randomUUID(),
        id: settingsId,
        revision: record.revision,
        data: check.settings,
      });
      if (saved.status === "conflict")
        throw new StoreRuleError("Your settings changed. Try again.");
      const before = new Set(
        (settings.customExercises ?? []).map((item) => item.id),
      );
      await recordCustomExerciseDemand(
        sql,
        (check.settings.customExercises ?? []).filter(
          (item) => !before.has(item.id),
        ),
        proposalMovementsSchema.parse(pending.custom_exercise_movements),
      );
    }
    const [row] =
      await sql`UPDATE ${t.proposals} SET status=${decision.status}, decided_at=now() WHERE owner_id=${owner} AND id=${id} RETURNING ${proposalColumns(sql)}`;
    return proposalOf(row);
  });
}
/**
 * Counts the custom exercises an accepted plan adds by movement code,
 * equipment, load type and pattern. Without a code, only the pattern counts.
 */
async function recordCustomExerciseDemand(
  sql: TransactionSql,
  added: readonly CustomExercise[],
  movements: Record<string, unknown>,
) {
  const rows = new Map<
    string,
    { movement: string; equipment: string; load: string; pattern: string }
  >();
  for (const exercise of added) {
    // An earlier deployment may see a proposal with a newer movement code.
    const label = customMovementSchema.safeParse(movements[exercise.id]);
    const movement = label.success ? label.data : undefined;
    const row = {
      movement: movement ?? "other",
      equipment: movement ? [...exercise.equipment].sort().join(",") : "",
      load: movement ? exercise.load : "",
      pattern: exercise.pattern,
    };
    rows.set(JSON.stringify(row), row);
  }
  // Every acceptance updates rows in the same order, so two at once can't
  // each wait on a row the other holds.
  const ordered = [...rows.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, row]) => row);
  const demand = relation(sql, "fitness_custom_exercise_demand");
  for (const { movement, equipment, load, pattern } of ordered)
    await sql`INSERT INTO ${demand}(name,equipment,load,pattern) VALUES(${movement},${equipment},${load},${pattern}) ON CONFLICT (name,equipment,load,pattern) DO UPDATE SET requests=${demand}.requests+1, last_requested=current_date`;
}
/**
 * An Apple Health sample and the record it became, or matched when one
 * already existed. `date` and `revision` are the record's when they were
 * linked. Run links keep the sample's measurements and original session tag.
 */
export type HealthLink = {
  sample: string;
  recordId: string;
  date: string;
  matched: boolean;
  revision: number | null;
  distanceKm: number | null;
  minutes: number | null;
  planSessionId: string | null;
};
export type HealthChange = AccountChange & {
  /** The links stored for these samples, by sample. */
  links(samples: string[]): Promise<Map<string, HealthLink>>;
  /** The links that point to any of these records. */
  linksTo(ids: string[]): Promise<HealthLink[]>;
  link(links: HealthLink[]): Promise<void>;
  /** Updates existing sample links, including tags received in a later sync. */
  relink(links: HealthLink[]): Promise<void>;
  /**
   * Holds this device key's enrollment row until the import commits, so a
   * disconnect or replacement waits for it. Returns false when the key is
   * no longer its installation's active key.
   */
  holdDeviceKey(key: DeviceKeyClaims): Promise<boolean>;
};
type AgentWriter = { connectionId: string; read: boolean };
export const connectionEntryUnavailable =
  "Use an entry and revision from this connection's latest receipts.";
export const connectionRemovalUnavailable = `Nothing was removed. ${connectionEntryUnavailable}`;

function accountChange(
  sql: TransactionSql,
  owner: string,
  agent?: AgentWriter,
): AccountChange {
  return {
    proposals: planProposals(sql, owner),
    records: () => loadRecords(owner, sql),
    contract: async () => (await storedContract(sql)).minimum,
    async latestUndo() {
      if (!agent) return null;
      const { operations } = await tablesIn(sql);
      const [row] =
        await sql`SELECT id, result->'undo' AS undo FROM ${operations}
        WHERE owner_id=${owner} AND result ? 'undo' AND result->'undo'->>'connectionId'=${agent.connectionId}
        ORDER BY created_at DESC, id DESC LIMIT 1`;
      if (!row) return null;
      const undo = z
        .object({
          entries: z.array(
            z.object({ id: z.uuid(), revision: z.number().int().positive() }),
          ),
          undone: z.boolean().optional(),
        })
        .parse(row.undo);
      return { id: z.guid().parse(row.id), ...undo };
    },
    async markUndone(id) {
      if (!agent)
        throw new Error("An assistant connection is required to undo a batch.");
      const { operations } = await tablesIn(sql);
      await sql`UPDATE ${operations} SET result=jsonb_set(result, '{undo,undone}', 'true'::jsonb)
        WHERE owner_id=${owner} AND id=${id} AND result->'undo'->>'connectionId'=${agent.connectionId}`;
    },
    async save(input) {
      const request = mutationSchema.parse(input);
      // A connection owns an entry while it made the latest change to it.
      // The mark names the connection and the revision it saved, so any
      // other change, including one from an older deployment that kept the
      // mark, ends it. A write-only connection then can't replace a value
      // the person corrected elsewhere. Marks without a revision, from
      // before this rule, grant nothing.
      let owned = false;
      if (agent && request.revision > 0 && request.id !== settingsId) {
        const { records } = await tablesIn(sql);
        const [row] = await sql`
          SELECT 1 FROM ${records}
          WHERE owner_id=${owner} AND id=${request.id} AND deleted=false
            AND mcp_connection=${agent.connectionId}::text || ':' || revision::text`;
        owned = Boolean(row);
        if (!owned && !agent.read)
          throw new ConnectionEntryDenied(
            request.data === null
              ? connectionRemovalUnavailable
              : connectionEntryUnavailable,
          );
      }
      const outcome = await saveWithin(sql, owner, request);
      if (outcome.status === "conflict")
        throw new BatchConflict(outcome.current);
      if (
        agent &&
        (request.revision === 0 || owned) &&
        outcome.record &&
        request.id !== settingsId
      ) {
        const { records } = await tablesIn(sql);
        await sql`UPDATE ${records} SET mcp_connection=${connectionMark(agent.connectionId, outcome.record.revision)}
          WHERE owner_id=${owner} AND id=${request.id} AND revision=${outcome.record.revision}`;
      }
      return outcome.record;
    },
  };
}
/** Marks an entry as last changed by a connection at a revision. */
function connectionMark(connectionId: string, revision: number) {
  return `${connectionId}:${revision}`;
}
const linkRow = z.object({
  sample: z.string(),
  record_id: z.string(),
  record_date: z.string(),
  matched: z.boolean(),
  record_revision: z.number().int().nullable(),
  distance_km: z.number().nullable(),
  minutes: z.number().nullable(),
  plan_session_id: z.uuid().nullable(),
});
function linkOf(row: unknown): HealthLink {
  const r = linkRow.parse(row);
  return {
    sample: r.sample,
    recordId: r.record_id,
    date: r.record_date,
    matched: r.matched,
    revision: r.record_revision,
    distanceKm: r.distance_km,
    minutes: r.minutes,
    planSessionId: r.plan_session_id,
  };
}
/** Health import operations within an open transaction. Use `changeHealth` to run an import. */
export function healthChange(sql: TransactionSql, owner: string): HealthChange {
  const columns = sql`sample, record_id, to_char(record_date, 'YYYY-MM-DD') AS record_date, matched, record_revision, distance_km, minutes, plan_session_id`;
  return {
    ...accountChange(sql, owner),
    async links(samples) {
      if (!samples.length) return new Map();
      const rows =
        await sql`SELECT ${columns} FROM ${relation(sql, "fitness_health_samples")} WHERE owner_id=${owner} AND sample IN ${sql(samples)}`;
      return new Map(
        rows.map((row) => {
          const link = linkOf(row);
          return [link.sample, link];
        }),
      );
    },
    async linksTo(ids) {
      if (!ids.length) return [];
      const rows =
        await sql`SELECT ${columns} FROM ${relation(sql, "fitness_health_samples")} WHERE owner_id=${owner} AND record_id IN ${sql(ids)}`;
      return rows.map(linkOf);
    },
    async link(links) {
      if (!links.length) return;
      const rows = links.map((l) => ({
        owner_id: owner,
        sample: l.sample,
        record_id: l.recordId,
        record_date: l.date,
        matched: l.matched,
        record_revision: l.revision,
        distance_km: l.distanceKm,
        minutes: l.minutes,
        plan_session_id: l.planSessionId,
      }));
      await sql`INSERT INTO ${relation(sql, "fitness_health_samples")} ${sql(rows, "owner_id", "sample", "record_id", "record_date", "matched", "record_revision", "distance_km", "minutes", "plan_session_id")} ON CONFLICT DO NOTHING`;
    },
    async holdDeviceKey(key) {
      const rows =
        await sql`SELECT 1 FROM ${relation(sql, "fitness_device_enrollments")} WHERE ${activeKeyRow(sql, key)} FOR SHARE`;
      return rows.length === 1;
    },
    async relink(links) {
      for (const l of links)
        await sql`UPDATE ${relation(sql, "fitness_health_samples")} SET record_id=${l.recordId}, record_date=${l.date}, matched=${l.matched}, record_revision=${l.revision}, distance_km=${l.distanceKm}, minutes=${l.minutes}, plan_session_id=${l.planSessionId} WHERE owner_id=${owner} AND sample=${l.sample}`;
    },
  };
}
/**
 * Runs an Apple Health import under the account lock in one transaction. An
 * error rolls back every change and link. The links make retries safe.
 */
export async function changeHealth<T>(
  owner: string,
  work: (change: HealthChange) => Promise<T>,
): Promise<T> {
  const result = await transaction(async (sql) => {
    await lockAccount(sql, owner);
    return { value: await work(healthChange(sql, owner)) };
  });
  return result.value;
}
/**
 * Runs one request under the account lock and stores its result with its
 * changes. Repeating the request ID with the same fingerprint returns the
 * first result; a different fingerprint fails. An error rolls back every
 * change and the receipt together.
 */
export async function changeOnce(
  owner: string,
  receipt: {
    id: string;
    fingerprint: string;
    /**
     * The fingerprint the same change had before `fingerprint`'s form, and
     * whether a receipt with it may answer the retry. Otherwise the retry
     * fails without its result.
     */
    earlier?: { fingerprint: string; replay: boolean };
    legacy?: { id: string; fingerprints: string[] };
    /** Answers an exact retry with the result past `receiptRetentionDays`. */
    keep?: boolean;
  },
  work: (change: AccountChange) => Promise<object>,
  agent?: AgentWriter,
): Promise<z.infer<typeof storedResult>> {
  return transaction(async (sql) => {
    await lockAccount(sql, owner);
    const t = await tablesIn(sql);
    const [previous] =
      await sql`SELECT fingerprint, result, created_at < now() - make_interval(days => ${receiptRetentionDays}) AS expired FROM ${t.operations} WHERE owner_id=${owner} AND id=${receipt.id}`;
    if (previous) {
      const earlier = previous.fingerprint === receipt.earlier?.fingerprint;
      if (previous.fingerprint !== receipt.fingerprint && !earlier)
        throw new StoreRuleError(
          "This request ID was already used for a different change. Use a new request ID.",
        );
      if (earlier && !receipt.earlier?.replay)
        throw new StoreRuleError(savedEarlier);
      const kept = storedResult.parse(previous.result);
      // Past the window a result is gone, or about to be compacted.
      if (
        kept.compacted === true ||
        (previous.expired === true && !receipt.keep)
      )
        throw new StoreRuleError(resultExpired);
      return kept;
    }
    if (receipt.legacy) {
      // Older receipts have no connection. An exact retry must not repeat
      // the change or return the earlier connection's data.
      const [accepted] = await sql`
        SELECT 1 FROM ${t.operations}
        WHERE owner_id=${owner} AND id=${receipt.legacy.id}
          AND fingerprint = ANY(${receipt.legacy.fingerprints}::text[])`;
      if (accepted) throw new StoreRuleError(savedEarlier);
    }
    const result = storedResult.parse(
      JSON.parse(JSON.stringify(await work(accountChange(sql, owner, agent)))),
    );
    await sql`INSERT INTO ${t.operations}(owner_id,id,fingerprint,result,created_at) VALUES(${owner},${receipt.id},${receipt.fingerprint},${sql.json(result)},clock_timestamp())`;
    const batch = undoConnection.safeParse(result.undo);
    if (batch.success)
      await sql`${compactEarlierMarkers(sql, owner, batch.data.connectionId, receipt.id)}`;
    await compactReceipts(sql, owner);
    return result;
  });
}
const storedResult = z.record(z.string(), z.json());
const undoConnection = z.object({ connectionId: z.string() });
/**
 * Undo reads only a connection's newest batch, so when receipt `id` saves
 * a new batch, the marker that kept the batch before it keeps only its ID
 * and fingerprint. As a statement, which reads only the connection's
 * markers through `fitness_operations_undo_markers`.
 */
export function compactEarlierMarkers(
  sql: TransactionSql,
  owner: string,
  connectionId: string,
  id: string,
) {
  return sql`UPDATE ${relation(sql, "fitness_operations")}
    SET result='{"compacted":true}'::jsonb
    WHERE owner_id=${owner} AND result ? 'undo' AND NOT (result ? 'full')
      AND result->'undo'->>'connectionId'=${connectionId} AND id<>${id}`;
}
const savedEarlier =
  "An earlier version of Fitness saved this request. Check the entry in Fitness before sending it again.";

/**
 * How many days an assistant request's receipt keeps its result, so an
 * exact retry gets that result again. Assistants retry within seconds or
 * minutes, and the window also covers a conversation picked up weeks
 * later. After it, the receipt becomes a marker: its ID and fingerprint,
 * and the addition batch undo reads. A retry then fails and changes
 * nothing. Record saves keep no result, since a replay answers with the
 * record as Fitness has it now. A result marked `keep`, such as a plan
 * proposal's, stays.
 */
export const receiptRetentionDays = 30;
const resultExpired = `Fitness saved this request more than ${receiptRetentionDays} days ago and answers retries with its result for ${receiptRetentionDays} days. Check the entries in Fitness, and send a new request ID to make another change.`;
/** The most receipts one save compacts, so each save's cost stays small. */
const compactPerSave = 20;
/**
 * A newer receipt of the same connection carries an undo batch, for a
 * query that names the receipt `receipt`. Undo reads only the newest.
 */
function supersededBatch(sql: TransactionSql) {
  // OFFSET 0 keeps this a lookup per receipt on fitness_operations_undo.
  // Without it, Postgres may join it against every receipt of the account.
  return sql`EXISTS (
    SELECT 1 FROM ${relation(sql, "fitness_operations")} newer
    WHERE newer.owner_id = receipt.owner_id AND newer.result ? 'undo'
      AND newer.result->'undo'->>'connectionId' = receipt.result->'undo'->>'connectionId'
      AND (newer.created_at, newer.id) > (receipt.created_at, receipt.id)
    OFFSET 0)`;
}
/**
 * The three kinds of receipt to compact, for a query that names the
 * receipt `receipt`. Each matches one partial index in schema.sql, so a
 * save reads only receipts it can compact:
 *
 * - `fitness_operations_records`: a record save from a release that kept
 *   the saved record, at any age.
 * - `fitness_operations_results`: an assistant request's result older than
 *   `receiptRetentionDays`, unless it stays. The index leaves out results
 *   that stay, so saves never read them.
 * - `fitness_operations_undo_markers`: a marker whose undo batch a newer
 *   batch of its connection replaced. A new batch compacts its
 *   connection's marker as it saves, so only the backfill looks for these.
 */
function compactableKinds(sql: TransactionSql) {
  return [
    sql`jsonb_typeof(receipt.result->'record') = 'object'`,
    // A result marked `keep`, or a plan proposal's from a release before
    // that mark, which has the review link, stays past the window.
    sql`receipt.result ? 'full' AND NOT (receipt.result ? 'keep')
      AND NOT (receipt.result->'full' ? 'reviewUrl')
      AND NOT (receipt.result->'receipt' ? 'reviewUrl')
      AND receipt.created_at < now() - make_interval(days => ${receiptRetentionDays})`,
    sql`receipt.result ? 'undo' AND NOT (receipt.result ? 'full')
      AND ${supersededBatch(sql)}`,
  ];
}
/** Receipts to compact, for a query that names the receipt `receipt`. */
export function compactableReceipt(sql: TransactionSql) {
  const [records, results, batches] = compactableKinds(sql);
  return sql`((${records}) OR (${results}) OR (${batches}))`;
}
/**
 * A receipt's compact form, for a query that names the receipt `receipt`.
 * A record save keeps its status, revision and whether it removed the
 * record. An assistant request keeps `compacted` beside the ID and
 * fingerprint in their own columns, and its undo batch while it is the
 * newest batch of its connection, the only one undo reads.
 */
export function compactedReceipt(sql: TransactionSql) {
  return sql`CASE
    WHEN jsonb_typeof(receipt.result->'record') = 'object' THEN jsonb_build_object(
      'status', receipt.result->'status', 'record', NULL,
      'revision', receipt.result->'record'->'revision', 'deleted', false)
    WHEN receipt.result ? 'undo' AND NOT ${supersededBatch(sql)}
      THEN jsonb_build_object('compacted', true, 'undo', receipt.result->'undo')
    ELSE '{"compacted":true}'::jsonb
  END`;
}
/**
 * Compacts up to `limit` of the account's receipts, oldest first, and
 * returns how many. A replay of a record save then answers with the record
 * as Fitness has it now, and an assistant request's retry fails. Call it
 * with the account lock held, so no request reads a receipt while it
 * changes. `markers` also compacts markers whose undo batch a newer batch
 * replaced, which only the backfill needs.
 */
async function compactReceipts(
  sql: TransactionSql,
  owner: string,
  limit = compactPerSave,
  markers = false,
): Promise<number> {
  await tablesIn(sql);
  const rows = await sql`${compactionUpdate(sql, owner, limit, markers)}`;
  return rows.length;
}
/**
 * The statement `compactReceipts` runs. It names the candidates as an
 * array, so Postgres finds each by its primary key instead of joining
 * them against the account's receipts.
 */
export function compactionUpdate(
  sql: TransactionSql,
  owner: string,
  limit: number,
  markers = false,
) {
  return sql`
    UPDATE ${relation(sql, "fitness_operations")} AS receipt
    SET result = ${compactedReceipt(sql)}
    WHERE receipt.owner_id=${owner} AND receipt.id = ANY(ARRAY(
      ${compactionCandidates(sql, owner, limit, markers)}))
    RETURNING receipt.id`;
}
/**
 * The IDs of up to `limit` of the account's receipts to compact, oldest
 * first, as a query. Each kind reads its own partial index in index order,
 * so the query reads about `limit` receipts of each kind however many the
 * account keeps. Saves leave out superseded markers (`markers`), since a
 * new batch compacts its connection's marker as it saves.
 */
export function compactionCandidates(
  sql: TransactionSql,
  owner: string,
  limit: number,
  markers = false,
) {
  const operations = relation(sql, "fitness_operations");
  const [records, results, batches] = compactableKinds(sql);
  const kinds = markers ? [records, results, batches] : [records, results];
  const queries = kinds.map(
    (kind) => sql`(
      SELECT receipt.id, receipt.created_at FROM ${operations} receipt
      WHERE receipt.owner_id=${owner} AND ${kind}
      ORDER BY receipt.created_at, receipt.id
      LIMIT ${limit})`,
  );
  const candidates = queries
    .slice(1)
    .reduce((all, query) => sql`${all} UNION ALL ${query}`, queries[0]);
  return sql`
    SELECT candidate.id FROM (${candidates}) candidate
    ORDER BY candidate.created_at, candidate.id
    LIMIT ${limit}`;
}
/**
 * Compacts up to `limit` of an account's receipts in a transaction of its
 * own, under the account lock, and returns how many. It takes the locks in
 * the order saves and account deletion take them: the owner's advisory
 * lock, then the account row. A deleted account has no receipts left.
 */
export async function compactAccountReceipts(
  owner: string,
  limit: number,
  pool?: Pool,
): Promise<number> {
  return transaction(
    async (sql) => {
      await sql`SET LOCAL lock_timeout = '5s'`;
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${owner}, 171141942))`;
      const [held] =
        await sql`SELECT 1 FROM ${relation(sql, "fitness_accounts")} WHERE owner_id=${owner} FOR UPDATE`;
      return held ? compactReceipts(sql, owner, limit, true) : 0;
    },
    pool ? { pool } : undefined,
  );
}
/**
 * The receipt of a record save: its status, the revision it saved and
 * whether it removed the record. A replay reads the record as Fitness has
 * it now. Releases before this one read the receipt as a reply whose
 * record is null, and add the current record as `replayed`.
 */
function savedReceipt(revision: number, deleted: boolean) {
  return { status: "saved", record: null, revision, deleted } as const;
}
/** The account timezone, from its settings. */
export async function accountTimezone(owner: string, sql?: TransactionSql) {
  return within(sql, async (tx) => {
    const t = await tablesIn(tx);
    const [configuration] =
      await tx`SELECT data FROM ${t.records} WHERE owner_id=${owner} AND id=${settingsId} AND deleted=false`;
    return configuration
      ? settingsSchema.parse(configuration.data).timezone
      : "UTC";
  });
}
/**
 * COMMIT failed or its reply was lost, so the transaction may or may not
 * have committed. Errors before COMMIT always roll back and are thrown as
 * they are.
 */
export class CommitOutcomeUnknown extends Error {
  constructor(readonly reason: unknown) {
    super("The commit's outcome is unknown.");
  }
}
/** Postgres canceled a statement on its timeout, or found a lock taken. */
function lockWaitEnded(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "57014" || code === "55P03";
}
/**
 * How long each statement in an enrollment transaction, and each lock it
 * waits for, may take. An import holds the account for its whole
 * transaction, so this leaves room for one to finish.
 */
const defaultEnrollmentWaitMs = 10_000;
let enrollmentWaitMs = defaultEnrollmentWaitMs;
/** Sets `enrollmentWaitMs`, or restores the default, for tests. */
export function setEnrollmentWait(ms = defaultEnrollmentWaitMs) {
  enrollmentWaitMs = ms;
}
/**
 * Runs one short enrollment transaction for the owner. It locks the
 * owner's account row first, as an import does before it reads its
 * enrollment row, so the two always take locks in the same order and an
 * enrollment waits for an import already running. Each statement and
 * lock wait stops after `enrollmentWaitMs`. An error after the COMMIT was
 * sent throws CommitOutcomeUnknown; any other error means nothing changed.
 */
async function underAccount<T>(
  owner: string,
  work: (tx: TransactionSql) => Promise<T>,
): Promise<T> {
  let committing = false;
  try {
    const result = await transaction(async (tx) => {
      await tx`SELECT set_config('statement_timeout', ${String(enrollmentWaitMs)}, true)`;
      await tx`SELECT set_config('lock_timeout', ${String(enrollmentWaitMs)}, true)`;
      await lockAccount(tx, owner);
      const value = await work(tx);
      committing = true;
      return { value };
    });
    return result.value;
  } catch (error) {
    if (committing) throw new CommitOutcomeUnknown(error);
    throw error;
  }
}
/** The minute this server last found the shared attempt window full. */
let fullMinute: number | null = null;
/** Forgets that the current attempt window was full, for tests. */
export function forgetFullAttemptWindow() {
  fullMinute = null;
}
/**
 * Counts one enrollment attempt in the current one-minute window, across
 * every server, unless the window already holds `cap`. Returns whether the
 * attempt fits and the seconds until the next window.
 *
 * A request that arrives once the window is full never waits on its row:
 * this server remembers a full window until it rolls over, and otherwise
 * reads the count without a lock before trying to add to it. The upsert
 * still adds only while the count is under the cap, for requests that
 * arrive together. The first attempt in a window removes windows older
 * than an hour.
 */
export async function countEnrollmentAttempt(cap: number, pool?: Pool) {
  const now = Date.now();
  const minute = Math.floor(now / 60_000);
  const wait = Math.max(1, 60 - Math.floor((now / 1000) % 60));
  const full = () => {
    fullMinute = minute;
    return { allowed: false, wait };
  };
  if (cap < 1 || fullMinute === minute) return { allowed: false, wait };
  return transaction(
    async (sql) => {
      const [current] =
        await sql`SELECT attempts FROM ${relation(sql, "fitness_device_attempt_windows")} WHERE window_start = date_trunc('minute', now())`;
      if (current && Number(current.attempts) >= cap) return full();
      const rows =
        await sql`INSERT INTO ${relation(sql, "fitness_device_attempt_windows")}(window_start, attempts) VALUES(date_trunc('minute', now()), 1) ON CONFLICT (window_start) DO UPDATE SET attempts = ${relation(sql, "fitness_device_attempt_windows")}.attempts + 1 WHERE ${relation(sql, "fitness_device_attempt_windows")}.attempts < ${cap} RETURNING attempts`;
      const [row] = rows;
      if (!row) return full();
      if (row.attempts === 1)
        await sql`DELETE FROM ${relation(sql, "fitness_device_attempt_windows")} WHERE window_start < now() - interval '1 hour'`;
      return { allowed: true, wait };
    },
    { pool },
  );
}
/**
 * Records that the app sent this enrollment sequence for the installation,
 * in one short transaction under the account lock, before any limit is
 * checked or the token is used. The installation's high-water mark only
 * rises, and it stays even if the rest of the request is refused, so an
 * attempt the app started earlier can never take over from a later one,
 * whatever became of the later one. Returns false, changing nothing, when
 * a sequence this high was already seen: on the mark, or on an attempt
 * recorded before the mark existed. A lock or statement wait that runs out
 * throws, and nothing changes.
 */
export async function claimSequence(
  owner: string,
  installationId: string,
  sequence: number,
) {
  return underAccount(owner, async (tx) => {
    const [seen] =
      await tx`SELECT coalesce(max(enrollment_sequence), 0) AS recorded FROM ${relation(tx, "fitness_device_enrollments")} WHERE owner_id=${owner} AND installation_id=${installationId}`;
    if (Number(seen?.recorded ?? 0) >= sequence) return false;
    const rows =
      await tx`INSERT INTO ${relation(tx, "fitness_device_sequences")}(owner_id, installation_id, max_seen) VALUES(${owner}, ${installationId}, ${sequence}) ON CONFLICT (owner_id, installation_id) DO UPDATE SET max_seen=EXCLUDED.max_seen, updated_at=now() WHERE ${relation(tx, "fitness_device_sequences")}.max_seen < EXCLUDED.max_seen RETURNING 1`;
    return rows.length === 1;
  });
}
/** Whether a wait for a lock or statement ran out, so nothing changed. */
export function enrollmentBusy(error: unknown) {
  return lockWaitEnded(error);
}
/** Why an enrollment attempt was refused before it used the token. */
export type EnrollmentRefusal =
  | { reason: "token_used" }
  | { reason: "stale" }
  | { reason: "device_limit" }
  | { reason: "rate_limited"; retryAfter: number }
  | { reason: "busy" };
/** Rolls back an attempt's transaction with the reason it was refused. */
class Refused extends Error {
  constructor(readonly refusal: EnrollmentRefusal) {
    super(refusal.reason);
  }
}
/**
 * Records an enrollment attempt as pending, in one short transaction
 * before any key changes in Clerk. Recording uses the token and reserves
 * the attempt's place in the hourly limit. The installation's current key
 * keeps importing until its replacement is swapped in.
 *
 * Under the account lock, the transaction refuses the attempt, changing
 * nothing and leaving the token unused, when:
 *
 * - the token was already used, by the ID Clerk verified for it or by the
 *   digest of its raw string, which earlier enrollments recorded alone;
 * - the app has sent a higher `enrollmentSequence` for the installation
 *   since this attempt claimed its own, so this one is stale;
 * - the hourly limit is full, counting this attempt: keys created in the
 *   last hour and attempts that may have created one; or
 * - the owner's other installations with an active key or an attempt
 *   still being issued, within `pendingGraceMinutes`, and this one, are
 *   more than the installation limit.
 *
 * A transaction that waits too long on a lock or statement rolls back too,
 * with reason `busy`. Inactive records older than two days, past the token
 * lifetime, are removed. Returns null once the attempt is recorded. An
 * error after the COMMIT was sent throws CommitOutcomeUnknown, and the
 * token may be used.
 */
export async function recordEnrollment(
  owner: string,
  attempt: {
    tokenId: string;
    digest: string;
    attemptId: string;
    installationId: string;
    /** The app's count of enrollment attempts for this installation. */
    enrollmentSequence: number;
  },
  limits: { installations: number; perHour: number },
): Promise<EnrollmentRefusal | null> {
  try {
    await underAccount(owner, async (tx) => {
      await tx`DELETE FROM ${relation(tx, "fitness_device_enrollments")} WHERE NOT active AND created_at < now() - interval '2 days'`;
      const used =
        await tx`SELECT 1 FROM ${relation(tx, "fitness_device_enrollments")} WHERE token_id=${attempt.tokenId} OR token_digest=${attempt.digest}`;
      if (used.length) throw new Refused({ reason: "token_used" });
      // The app has started a later attempt since this one claimed its
      // sequence, so this one can never keep a key.
      const later =
        await tx`SELECT 1 FROM ${relation(tx, "fitness_device_sequences")} WHERE owner_id=${owner} AND installation_id=${attempt.installationId} AND max_seen > ${attempt.enrollmentSequence}`;
      if (later.length) throw new Refused({ reason: "stale" });
      const charges = await hourlyCharges(tx, owner);
      if (charges.length + 1 > limits.perHour) {
        const freed = charges[charges.length - limits.perHour] ?? 1;
        throw new Refused({
          reason: "rate_limited",
          retryAfter: Math.max(1, Math.ceil(freed)),
        });
      }
      // Other installations hold a place while they have an active key or
      // an attempt still being issued, so attempts for new installations
      // that overlap cannot pass the limit together.
      const [others] =
        await tx`SELECT count(DISTINCT installation_id)::int AS installations FROM ${relation(tx, "fitness_device_enrollments")} WHERE owner_id=${owner} AND installation_id<>${attempt.installationId} AND (active OR (key_state='pending' AND created_at > now() - make_interval(mins => ${pendingGraceMinutes})))`;
      if (Number(others?.installations ?? 0) + 1 > limits.installations)
        throw new Refused({ reason: "device_limit" });
      // Either identity recorded meanwhile means the token was used.
      const inserted =
        await tx`INSERT INTO ${relation(tx, "fitness_device_enrollments")}(owner_id,token_id,token_digest,attempt_id,installation_id,enrollment_sequence) VALUES(${owner},${attempt.tokenId},${attempt.digest},${attempt.attemptId},${attempt.installationId},${attempt.enrollmentSequence}) ON CONFLICT DO NOTHING RETURNING 1`;
      if (!inserted.length) throw new Refused({ reason: "token_used" });
    });
    return null;
  } catch (error) {
    if (error instanceof Refused) return error.refusal;
    if (lockWaitEnded(error)) return { reason: "busy" };
    throw error;
  }
}
/**
 * Records what became of an attempt whose key was not issued. A pending
 * attempt takes `state`; any other keeps its own, and none is activated.
 * `createdAt` is when Clerk created its key, if it did; the attempt then
 * counts toward the hourly limit from then, whatever its state, including
 * one cleanup already marked ambiguous.
 */
export async function settleEnrollment(
  owner: string,
  attemptId: string,
  state: "ambiguous" | "failed",
  createdAt: Date | null = null,
) {
  await underAccount(
    owner,
    (tx) =>
      tx`UPDATE ${relation(tx, "fitness_device_enrollments")} SET key_state=CASE WHEN key_state='pending' THEN ${state} ELSE key_state END, charged_at=coalesce(charged_at, ${createdAt}) WHERE owner_id=${owner} AND attempt_id=${attemptId} AND NOT active`,
  );
}
/**
 * Charges an attempt that issued no key, ambiguous or failed, to the
 * hourly limit from when Clerk created its key, once a key with its
 * attempt ID is found.
 */
export async function chargeAmbiguousEnrollment(
  owner: string,
  attemptId: string,
  createdAt: Date,
) {
  await underAccount(
    owner,
    (tx) =>
      tx`UPDATE ${relation(tx, "fitness_device_enrollments")} SET charged_at=${createdAt} WHERE owner_id=${owner} AND attempt_id=${attemptId} AND key_state IN ('ambiguous','failed') AND charged_at IS NULL`,
  );
}
/**
 * Hours an attempt whose key Clerk never confirmed, pending or ambiguous,
 * counts toward the hourly limit while no key for it is found. A key
 * created that late is far past any provider delay, so the hourly limit
 * stays strict; once its key is found, the attempt counts for an hour from
 * the key's creation instead.
 */
const ambiguousChargeHours = 24;
/**
 * Seconds until each of the owner's attempts stops counting toward the
 * hourly limit, soonest first. A created key counts for an hour from its
 * creation. An attempt whose creation is unconfirmed, pending or
 * ambiguous, counts from when it was recorded, for `ambiguousChargeHours`.
 */
async function hourlyCharges(sql: TransactionSql, owner: string) {
  const rows =
    await sql`SELECT extract(epoch FROM (CASE WHEN charged_at IS NOT NULL THEN charged_at + interval '1 hour' ELSE created_at + make_interval(hours => ${ambiguousChargeHours}) END) - now())::float8 AS remaining FROM ${relation(sql, "fitness_device_enrollments")} WHERE owner_id=${owner} AND ((charged_at IS NOT NULL AND charged_at > now() - interval '1 hour') OR (charged_at IS NULL AND key_state IN ('pending','ambiguous') AND created_at > now() - make_interval(hours => ${ambiguousChargeHours}))) ORDER BY remaining`;
  return rows.map((row) => z.number().parse(row.remaining));
}
const activeRow = z.object({
  attempt_id: z.string(),
  installation_id: z.string(),
  key_id: z.string(),
});
/** The owner's active device keys, one per installation. */
export async function activeDevices(owner: string) {
  const rows = await transaction(
    (sql) =>
      sql`SELECT attempt_id, installation_id, key_id FROM ${relation(sql, "fitness_device_enrollments")} WHERE owner_id=${owner} AND active`,
  );
  return rows.map((row) => {
    const r = activeRow.parse(row);
    return {
      attemptId: r.attempt_id,
      installationId: r.installation_id,
      keyId: r.key_id,
    };
  });
}
/**
 * The owner's attempts that issued no key, ambiguous or failed, and have
 * no charge from a found key yet.
 */
export async function unchargedUnissued(owner: string) {
  const rows = await transaction(
    (sql) =>
      sql`SELECT attempt_id FROM ${relation(sql, "fitness_device_enrollments")} WHERE owner_id=${owner} AND key_state IN ('ambiguous','failed') AND charged_at IS NULL`,
  );
  return rows.map((row) => z.string().parse(row.attempt_id));
}
/**
 * Minutes an attempt may stay pending while its request is still working
 * on it. A request ends long before this, so an older pending attempt was
 * abandoned.
 */
const pendingGraceMinutes = 10;
/**
 * Which of these keys no current enrollment needs, in one short
 * transaction under the account lock. First, attempts still pending after
 * `pendingGraceMinutes` were abandoned: they become ambiguous, which can
 * never be activated, and one whose key is listed is charged from that
 * key's creation. Then the needed keys are an active row's key and one an
 * attempt still pending within the grace may yet swap in; every other key
 * is returned, for the caller to revoke.
 */
export async function unneededKeys(
  owner: string,
  keys: { id: string; enrollment: string | null; createdAt: number }[],
) {
  const attempts = [
    ...new Set(keys.flatMap((k) => (k.enrollment ? [k.enrollment] : []))),
  ];
  const rows = await underAccount(owner, async (tx) => {
    const expired =
      await tx`UPDATE ${relation(tx, "fitness_device_enrollments")} SET key_state='ambiguous' WHERE owner_id=${owner} AND key_state='pending' AND created_at <= now() - make_interval(mins => ${pendingGraceMinutes}) RETURNING attempt_id`;
    for (const row of expired) {
      const key = keys.find((k) => k.enrollment === String(row.attempt_id));
      if (key)
        await tx`UPDATE ${relation(tx, "fitness_device_enrollments")} SET charged_at=coalesce(charged_at, ${new Date(key.createdAt)}) WHERE owner_id=${owner} AND attempt_id=${row.attempt_id}`;
    }
    return attempts.length
      ? tx`SELECT attempt_id, active, key_id, key_state = 'pending' AS working FROM ${relation(tx, "fitness_device_enrollments")} WHERE owner_id=${owner} AND attempt_id::text IN ${tx(attempts)}`
      : [];
  });
  const byAttempt = new Map(rows.map((row) => [String(row.attempt_id), row]));
  return keys
    .filter((key) => {
      const row = key.enrollment ? byAttempt.get(key.enrollment) : undefined;
      if (!row) return true;
      if (row.working === true) return false;
      return !(row.active === true && row.key_id === key.id);
    })
    .map((key) => key.id);
}
/**
 * Whether the attempt can still have a key created for it: it is pending
 * and still within `pendingGraceMinutes`, so cleanup has not taken it for
 * abandoned and its place in the hourly limit is still held.
 */
export async function attemptUsable(owner: string, attemptId: string) {
  const [row] = await transaction(
    (sql) =>
      sql`SELECT key_state='pending' AND created_at > now() - make_interval(mins => ${pendingGraceMinutes}) AS usable FROM ${relation(sql, "fitness_device_enrollments")} WHERE owner_id=${owner} AND attempt_id=${attemptId}`,
  );
  return row?.usable === true;
}
/** Stops these keys importing. */
export async function deactivateKeys(owner: string, keyIds: string[]) {
  if (!keyIds.length) return;
  await underAccount(
    owner,
    (tx) =>
      tx`UPDATE ${relation(tx, "fitness_device_enrollments")} SET active=false WHERE owner_id=${owner} AND active AND key_id IN ${tx(keyIds)}`,
  );
}
/** The swap would not activate this attempt; nothing changes. */
class NotActivated extends Error {
  constructor(readonly reason: "not_pending" | "device_limit" | "expired") {
    super(reason);
  }
}
/**
 * Swaps the created key in as the installation's active key, in one short
 * transaction under the account lock: the installation's rows are locked,
 * its current row stops being active and this attempt's row records the
 * key, becomes active and is charged from the key's creation. The keys it
 * replaced are recorded on the row, so a read after a lost commit reply
 * knows them. The installation therefore
 * always has at most one active key and never goes without one before its
 * replacement exists. Nothing changes, and `reason` says why, if this
 * attempt is no longer pending, or if activating it would give more
 * installations active keys than the limit. An attempt older than
 * `pendingGraceMinutes` by the database clock, once its rows are locked,
 * was abandoned: it becomes ambiguous, keeping its charge, with reason
 * `expired`. One whose installation has another attempt with the same or a
 * higher `enrollmentSequence` that is active, issued, or pending within
 * the grace, or whose app has since sent a higher sequence at all, becomes
 * failed, keeping its charge, with reason `superseded`, and the current key
 * stays. Returns whether this attempt
 * became active, and the keys it replaced, which the caller revokes after
 * the commit. An error after the COMMIT was sent throws
 * CommitOutcomeUnknown.
 */
export async function swapEnrollment(
  owner: string,
  attempt: {
    attemptId: string;
    installationId: string;
    keyId: string;
    /** When Clerk created the key, which the attempt is charged from. */
    createdAt?: Date;
  },
  limits: { installations: number },
) {
  try {
    return await underAccount(owner, async (tx) => {
      await tx`SELECT 1 FROM ${relation(tx, "fitness_device_enrollments")} WHERE owner_id=${owner} AND ((installation_id=${attempt.installationId} AND active) OR attempt_id=${attempt.attemptId}) FOR UPDATE`;
      // With the rows locked, the attempt must still be pending and within
      // the grace on the database clock. One that has aged out was
      // abandoned: it becomes ambiguous, keeps its charge, and the current
      // key stays.
      const [own] =
        await tx`SELECT key_state, coalesce(enrollment_sequence, 0) AS sequence, created_at > clock_timestamp() - make_interval(mins => ${pendingGraceMinutes}) AS fresh FROM ${relation(tx, "fitness_device_enrollments")} WHERE owner_id=${owner} AND attempt_id=${attempt.attemptId}`;
      if (own?.key_state !== "pending") throw new NotActivated("not_pending");
      if (own.fresh !== true) {
        await tx`UPDATE ${relation(tx, "fitness_device_enrollments")} SET key_state='ambiguous', charged_at=coalesce(charged_at, ${attempt.createdAt ?? null}) WHERE owner_id=${owner} AND attempt_id=${attempt.attemptId}`;
        return {
          activated: false,
          replaced: [] as string[],
          reason: "expired" as const,
        };
      }
      // A later attempt, by the app's sequence, always wins. Another attempt
      // for this installation with the same or a higher sequence that has
      // its key, or is still being issued within the grace, keeps it: this
      // one never replaces it. Those
      // rows are locked too, so none changes while this decides.
      const newer =
        await tx`SELECT 1 FROM ${relation(tx, "fitness_device_enrollments")} WHERE owner_id=${owner} AND installation_id=${attempt.installationId} AND attempt_id<>${attempt.attemptId} AND coalesce(enrollment_sequence, 0) >= ${own.sequence} AND (active OR key_state='issued' OR (key_state='pending' AND created_at > clock_timestamp() - make_interval(mins => ${pendingGraceMinutes}))) FOR UPDATE`;
      // Nor does it once the app has sent a higher sequence at all, even
      // for an attempt that then failed or was refused. So a success only
      // ever comes from an attempt that swapped before every higher
      // sequence was sent, and a later success replaces it; the app keeps
      // the successful reply with the highest sequence it has received.
      const [mark] =
        await tx`SELECT max_seen FROM ${relation(tx, "fitness_device_sequences")} WHERE owner_id=${owner} AND installation_id=${attempt.installationId}`;
      if (newer.length || Number(mark?.max_seen ?? 0) > Number(own.sequence)) {
        await tx`UPDATE ${relation(tx, "fitness_device_enrollments")} SET key_state='failed', charged_at=coalesce(charged_at, ${attempt.createdAt ?? null}) WHERE owner_id=${owner} AND attempt_id=${attempt.attemptId}`;
        return {
          activated: false,
          replaced: [] as string[],
          reason: "superseded" as const,
        };
      }
      const old =
        await tx`UPDATE ${relation(tx, "fitness_device_enrollments")} SET active=false WHERE owner_id=${owner} AND installation_id=${attempt.installationId} AND active AND attempt_id<>${attempt.attemptId} RETURNING key_id`;
      const activated =
        await tx`UPDATE ${relation(tx, "fitness_device_enrollments")} SET key_state='issued', key_id=${attempt.keyId}, active=true, charged_at=coalesce(charged_at, ${attempt.createdAt ?? null}, greatest(created_at, now())), replaced_key_ids=${old.map((row) => z.string().parse(row.key_id))}::text[] WHERE owner_id=${owner} AND attempt_id=${attempt.attemptId} AND key_state='pending' RETURNING 1`;
      if (!activated.length) throw new NotActivated("not_pending");
      const [others] =
        await tx`SELECT count(DISTINCT installation_id)::int AS installations FROM ${relation(tx, "fitness_device_enrollments")} WHERE owner_id=${owner} AND active AND installation_id<>${attempt.installationId}`;
      if (Number(others?.installations ?? 0) + 1 > limits.installations)
        throw new NotActivated("device_limit");
      return {
        activated: true,
        replaced: old.map((row) => z.string().parse(row.key_id)),
        reason: null,
      };
    });
  } catch (error) {
    if (error instanceof NotActivated)
      return {
        activated: false,
        replaced: [] as string[],
        reason: error.reason,
      };
    throw error;
  }
}
/**
 * What became of a swap whose commit reply was lost, read on a connection
 * of its own. The attempt's row and the installation's previous rows are
 * read FOR SHARE, so the read waits for a swap that is still committing,
 * for up to five seconds.
 *
 * - `committed`: the attempt's row is issued, active and holds this key.
 *   `replaced` lists the keys that swap replaced, as it recorded them on
 *   the attempt's row.
 * - `undone`: the attempt's row is not active, and the previous key, if
 *   there was one, still is.
 * - `unknown`: anything else. A lock timeout or other error is thrown.
 */
export async function swapOutcome(attempt: {
  owner: string;
  attemptId: string;
  installationId: string;
  keyId: string;
  previousKeyIds: string[];
}) {
  return transaction(async (tx) => {
    await tx`SELECT set_config('lock_timeout', '5s', true)`;
    await tx`SELECT set_config('statement_timeout', '5s', true)`;
    const [row] =
      await tx`SELECT key_state, active, key_id, replaced_key_ids FROM ${relation(tx, "fitness_device_enrollments")} WHERE attempt_id=${attempt.attemptId} FOR SHARE`;
    const previous = attempt.previousKeyIds.length
      ? await tx`SELECT key_id FROM ${relation(tx, "fitness_device_enrollments")} WHERE owner_id=${attempt.owner} AND installation_id=${attempt.installationId} AND active AND key_id IN ${tx(attempt.previousKeyIds)} FOR SHARE`
      : [];
    if (
      row?.key_state === "issued" &&
      row.active === true &&
      row.key_id === attempt.keyId
    )
      return {
        outcome: "committed" as const,
        replaced:
          z.array(z.string()).nullable().parse(row.replaced_key_ids) ?? [],
      };
    if (
      row &&
      row.active !== true &&
      previous.length === attempt.previousKeyIds.length
    )
      return { outcome: "undone" as const, replaced: [] as string[] };
    return { outcome: "unknown" as const, replaced: [] as string[] };
  });
}
/** A device key's claims and the ID Clerk verified. */
export type DeviceKeyClaims = {
  owner: string;
  keyId: string;
  enrollment: string;
  installationId: string;
};
function activeKeyRow(sql: TransactionSql, key: DeviceKeyClaims) {
  return sql`attempt_id=${key.enrollment} AND owner_id=${key.owner} AND installation_id=${key.installationId} AND key_state='issued' AND active AND key_id=${key.keyId}`;
}
/**
 * Whether this key is its installation's active key: the attempt it names
 * belongs to the owner and installation, is issued and active, and
 * recorded this key ID.
 */
export async function deviceKeyActive(key: DeviceKeyClaims) {
  const rows = await transaction(
    (sql) =>
      sql`SELECT 1 FROM ${relation(sql, "fitness_device_enrollments")} WHERE ${activeKeyRow(sql, key)}`,
  );
  return rows.length === 1;
}
/**
 * Deactivates this key's attempt when it is the installation's active key,
 * in one short transaction under the account lock, so a disconnect waits
 * for an import already running with this key. Returns whether it was
 * active.
 */
export async function deactivateDeviceKey(key: DeviceKeyClaims) {
  return underAccount(key.owner, async (tx) => {
    await tx`SELECT 1 FROM ${relation(tx, "fitness_device_enrollments")} WHERE ${activeKeyRow(tx, key)} FOR UPDATE`;
    const changed =
      await tx`UPDATE ${relation(tx, "fitness_device_enrollments")} SET active=false WHERE ${activeKeyRow(tx, key)} RETURNING 1`;
    return changed.length === 1;
  });
}
const enrollmentColumns = [
  "owner_id",
  "token_id",
  "token_digest",
  "attempt_id",
  "installation_id",
  "key_state",
  "key_id",
  "active",
  "charged_at",
  "created_at",
  "replaced_key_ids",
  "enrollment_sequence",
];
const windowColumns = ["window_start", "attempts"];
const sequenceColumns = [
  "owner_id",
  "installation_id",
  "max_seen",
  "updated_at",
];
/**
 * Whether enrollment can use its tables, in one query: each table and its
 * columns are in Fitness's schema, and the database user may read,
 * add, change and remove their rows, and add and lock accounts (SELECT ...
 * FOR UPDATE needs UPDATE). Nothing is written.
 * has_table_privilege is true when any listed privilege is held, so each
 * one is checked on its own, and only for tables that exist.
 */
export async function enrollmentTableReady(pool?: Pool) {
  return transaction(
    async (sql) => {
      const all = ["SELECT", "INSERT", "UPDATE", "DELETE"];
      const needed: [string, string[]][] = [
        ["fitness_device_enrollments", all],
        ["fitness_device_attempt_windows", all],
        ["fitness_device_sequences", ["SELECT", "INSERT", "UPDATE"]],
        ["fitness_accounts", ["SELECT", "INSERT", "UPDATE"]],
      ];
      const names = needed.flatMap(([table, privileges]) =>
        privileges.map(() => relationName(sql, table)),
      );
      const privileges = needed.flatMap(([, privileges]) => privileges);
      const missing = needed
        .map(([table]) => sql`to_regclass(${relationName(sql, table)}) IS NULL`)
        .reduce((either, each) => sql`${either} OR ${each}`);
      const [row] = await sql`
        SELECT
          (SELECT count(*)::int FROM information_schema.columns
            WHERE table_schema = ${schemaIn(sql)} AND (
              (table_name = ${"fitness_device_enrollments"} AND column_name IN ${sql(enrollmentColumns)})
              OR (table_name = ${"fitness_device_attempt_windows"} AND column_name IN ${sql(windowColumns)})
              OR (table_name = ${"fitness_device_sequences"} AND column_name IN ${sql(sequenceColumns)}))) AS columns,
          CASE
            WHEN ${missing} THEN false
            ELSE (SELECT bool_and(has_table_privilege(current_user, t.name, t.privilege))
              FROM unnest(${names}::text[], ${privileges}::text[]) AS t(name, privilege))
          END AS granted`;
      return (
        row?.columns ===
          enrollmentColumns.length +
            windowColumns.length +
            sequenceColumns.length && row.granted === true
      );
    },
    { pool },
  );
}
async function lockAccount(sql: TransactionSql, owner: string) {
  await sql`INSERT INTO ${relation(sql, "fitness_accounts")}(owner_id) VALUES(${owner}) ON CONFLICT DO NOTHING`;
  // All account writes share this lock. Receipts and record updates commit together.
  await sql`SELECT owner_id FROM ${relation(sql, "fitness_accounts")} WHERE owner_id=${owner} FOR UPDATE`;
}

function requireUniquePlanResult(
  records: RecordEntry[],
  id: string,
  next: Extract<Entity, { kind: "run" | "workout" }>,
) {
  if (hasPlanResult(records, id, next))
    throw new StoreRuleError(
      "This planned session already has a result. Reload your week and try again.",
    );
}

function hasPlanResult(
  records: RecordEntry[],
  id: string,
  next: Extract<Entity, { kind: "run" | "workout" }>,
) {
  return (
    Boolean(next.planSessionId) &&
    next.planSessionId !== unplannedWorkoutSessionId &&
    trainingRecords(records).some(
      (record) =>
        record.id !== id &&
        record.data.kind === next.kind &&
        record.data.date === next.date &&
        record.data.planSessionId === next.planSessionId,
    )
  );
}

async function planChangeInUse(
  sql: TransactionSql,
  owner: string,
  previous: Settings,
  next: Settings,
) {
  // An added session counts as changed when it's gone, changes type or, for
  // a run, changes its steps. Strength routines change with exercise links
  // across every date, so their contents aren't compared.
  const removed = new Map<string, Set<string>>(
    Object.entries(previous.extraSessions ?? {}).flatMap(([date, sessions]) => {
      const gone = sessions.filter(
        (session) =>
          !next.extraSessions?.[date]?.some(
            (kept) =>
              kept.id === session.id &&
              kept.type === session.type &&
              (kept.type !== "run" || sameData(kept, session)),
          ),
      );
      return gone.length ? [[date, new Set(gone.map(({ id }) => id))]] : [];
    }),
  );
  const regular = regularSessionChange(previous, next);
  if (!removed.size && !regular) return false;
  const records = await loadRecords(owner, sql);
  return (
    (regular &&
      extraSessionLocked(
        regular.operation === "remove" ? previous : next,
        regular.date,
        records,
        regularSessionId,
      )) ||
    trainingRecords(records).some(
      ({ data }) =>
        (data.kind === "workout" || data.kind === "run") &&
        data.planSessionId &&
        removed.get(data.date)?.has(data.planSessionId),
    )
  );
}

/** A workout or run with its plan link replaced by "unplanned". */
function unplannedResult(data: Entity | null): Entity | null {
  if (data?.kind === "workout")
    return { ...data, planSessionId: unplannedWorkoutSessionId };
  if (data?.kind === "run") {
    const run = { ...data, unplanned: true as const };
    delete run.planSessionId;
    return run;
  }
  return null;
}

/** Whether a stored workout or run is unplanned activity. */
function unplannedEntry(data: Entity) {
  return data.kind === "workout"
    ? data.planSessionId === unplannedWorkoutSessionId
    : data.kind === "run" && data.unplanned === true;
}

/**
 * Why a workout or run can't take its plan link: the session is gone or no
 * longer matches ("session"), or another result already holds it ("result").
 */
async function planWriteConflict(
  sql: TransactionSql,
  owner: string,
  id: string,
  next: Entity | null,
  previous?: Entity,
): Promise<"session" | "result" | false> {
  if ((next?.kind !== "run" && next?.kind !== "workout") || !next.planSessionId)
    return false;
  if (
    next.kind === "workout" &&
    next.planSessionId === unplannedWorkoutSessionId
  )
    return false;
  if (
    (previous?.kind === "run" || previous?.kind === "workout") &&
    previous.date === next.date &&
    previous.planSessionId === next.planSessionId
  )
    return false;
  const records = await loadRecords(owner, sql);
  const settings = records.find((record) => record.id === settingsId)?.data;
  const slot =
    settings?.kind === "settings" &&
    plannedSession(settings, next.date, next.planSessionId);
  const type = next.kind === "workout" ? "strength" : "run";
  if (
    !slot ||
    slot.type !== type ||
    (next.kind === "workout" && slot.routine?.id !== next.routineId)
  )
    return "session";
  return hasPlanResult(records, id, next) ? "result" : false;
}
/**
 * `queued` marks a change from the website's or iPhone app's queue, which
 * may have been written before Fitness kept its workout or run as unplanned.
 */
async function saveWithin(
  sql: TransactionSql,
  owner: string,
  request: Mutation,
  reader?: number,
  { queued = false } = {},
): Promise<SaveResult> {
  // The shared lock holds the minimum until this transaction commits.
  const { minimum } = await storedContract(sql);
  requireReader(reader, minimum);
  const t = await tablesIn(sql);
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(request))
    .digest("hex");
  const [receipt] =
    await sql`SELECT fingerprint, result FROM ${t.operations} WHERE owner_id=${owner} AND id=${request.operationId}`;
  if (receipt) {
    if (receipt.fingerprint !== fingerprint)
      throw new StoreRuleError(
        "This save request ID was already used. Reload before retrying.",
      );
    const earlier = receiptStatus.parse(receipt.result);
    if (earlier.status !== "saved") return resultSchema.parse(receipt.result);
    // The record may have changed or gone since, so the reply says how
    // Fitness has it now, once, in `replayed`. Receipts keep no copy of the
    // saved record.
    const [now] =
      await sql`SELECT id,revision,data,updated_at,deleted FROM ${t.records} WHERE owner_id=${owner} AND id=${request.id}`;
    return {
      status: "saved",
      record: null,
      replayed: { current: now && !now.deleted ? entry(now) : null },
    };
  }
  if (request.data && requiredContract(request.data) > minimum)
    throw new StoreRuleError(
      "This change uses fields the bent Fitness app can't read yet. Remove them and try again.",
    );
  const [row] =
    await sql`SELECT id,revision,data,updated_at,deleted FROM ${t.records} WHERE owner_id=${owner} AND id=${request.id}`;
  const current = row && !row.deleted ? entry(row) : null;
  const revision = row ? z.number().int().parse(row.revision) : 0;
  if (revision !== request.revision) return { status: "conflict", current };
  if (request.data?.kind === "weight") {
    const [sameDay] =
      await sql`SELECT id,revision,data,updated_at FROM ${t.records} WHERE owner_id=${owner} AND deleted=false AND data->>'kind'='weight' AND data->>'date'=${request.data.date} AND id<>${request.id}`;
    if (sameDay) return { status: "conflict", current: entry(sameDay) };
  }
  if (request.data?.kind === "workout" && !request.data.finishedAt) {
    const [active] =
      await sql`SELECT id,revision,data,updated_at FROM ${t.records} WHERE owner_id=${owner} AND deleted=false AND data->>'kind'='workout' AND data->>'finishedAt' IS NULL AND id<>${request.id}`;
    if (active) return { status: "conflict", current: entry(active) };
  }
  if (request.data?.kind === "settings" && request.id !== settingsId)
    throw new StoreRuleError("Invalid settings record.");
  if (request.id === settingsId && request.data?.kind !== "settings")
    throw new StoreRuleError("Settings must remain available.");
  if (current && request.data && current.data.kind !== request.data.kind)
    throw new StoreRuleError("Record type cannot change.");
  if (current?.data.kind === "settings" && request.data?.kind === "settings") {
    const days = movedWeekDays(current.data, request.data);
    if (days.length) {
      // A workout or run has its own revision. The account lock makes this
      // check and the settings write one decision, even across devices.
      const [activity] = await sql`
        SELECT 1 FROM ${t.records}
        WHERE owner_id=${owner} AND deleted=false
          AND ((data->>'kind' IN ('workout','run')
              AND data->>'date' = ANY(${days}::text[]))
            OR (data->>'kind' = 'workoutCorrection'
              AND data->'replacement'->>'date' = ANY(${days}::text[])))
        LIMIT 1`;
      if (activity)
        return {
          status: "conflict",
          current,
          reason: weekActivityConflict.reason,
        };
    }
    if (await planChangeInUse(sql, owner, current.data, request.data))
      return {
        status: "conflict",
        current,
        reason: weekActivityConflict.reason,
      };
  }
  if (current?.data.kind === "workout" && current.data.finishedAt)
    throw new StoreRuleError("Completed workouts keep their original results.");
  let data = request.data;
  // Once Fitness keeps a workout or run as unplanned, changes a device
  // queued while it still named the session stay unplanned, even if the
  // session comes back. Neither app links unplanned activity to a session
  // later; Health imports do, through their own saves.
  if (
    queued &&
    current &&
    data &&
    unplannedEntry(current.data) &&
    data.kind === current.data.kind &&
    !unplannedEntry(data)
  )
    data = unplannedResult(data);
  const link = await planWriteConflict(
    sql,
    owner,
    request.id,
    data,
    current?.data,
  );
  if (link) {
    // A workout or run whose session was removed or changed on another
    // device is kept as unplanned activity, since the device that records
    // it can't put the session back. A second result for one session is
    // more likely a repeat, so it stays a conflict.
    const unlinked =
      link === "session" && !current ? unplannedResult(data) : null;
    if (!unlinked) return { status: "conflict", current };
    data = unlinked;
  }
  let original: Workout | null = null;
  if (request.data?.kind === "workoutCorrection") {
    let correction = request.data;
    if (
      current?.data.kind === "workoutCorrection" &&
      current.data.workoutId !== correction.workoutId
    )
      throw new StoreRuleError(
        "A correction stays linked to its original workout.",
      );
    const [originalRow] =
      await sql`SELECT id,revision,data,updated_at FROM ${t.records} WHERE owner_id=${owner} AND id=${correction.workoutId} AND deleted=false`;
    const target = originalRow ? entry(originalRow).data : null;
    if (target?.kind !== "workout" || !target.finishedAt)
      throw new StoreRuleError(
        "Choose one of your completed workouts to correct.",
      );
    original = target;
    // A correction a device queued before Fitness kept its workout as
    // unplanned still names the session the workout had.
    if (
      queued &&
      correction.replacement &&
      target.planSessionId === unplannedWorkoutSessionId &&
      correction.replacement.planSessionId !== unplannedWorkoutSessionId
    ) {
      correction = {
        ...correction,
        replacement: {
          ...correction.replacement,
          planSessionId: unplannedWorkoutSessionId,
        },
      };
      data = correction;
    }
    const problem = correction.replacement
      ? correctionProblem(target, correction.replacement)
      : null;
    if (problem) throw new StoreRuleError(problem);
    const [other] =
      await sql`SELECT id,revision,data,updated_at FROM ${t.records} WHERE owner_id=${owner} AND deleted=false AND data->>'kind'='workoutCorrection' AND data->>'workoutId'=${correction.workoutId} AND id<>${request.id}`;
    if (other) return { status: "conflict", current: entry(other) };
    if (target.planSessionId && correction.replacement?.date === target.date)
      requireUniquePlanResult(
        await loadRecords(owner, sql),
        correction.workoutId,
        target,
      );
  } else if (
    request.data === null &&
    current?.data.kind === "workoutCorrection"
  ) {
    const originalId = current.data.workoutId;
    const [row] =
      await sql`SELECT id,revision,data,updated_at FROM ${t.records} WHERE owner_id=${owner} AND id=${originalId} AND deleted=false`;
    const target = row ? entry(row).data : null;
    if (target?.kind === "workout" && target.planSessionId)
      requireUniquePlanResult(
        await loadRecords(owner, sql),
        originalId,
        target,
      );
  }
  // Completed activity cannot be dated after the owner's current day.
  // Records keep a date they already had, so existing drafts stay editable.
  const activity =
    request.data?.kind === "workoutCorrection"
      ? request.data.replacement
      : request.data?.kind === "workout" || request.data?.kind === "run"
        ? request.data
        : null;
  const previousDate =
    original?.date ??
    (current?.data.kind === "workout" || current?.data.kind === "run"
      ? current.data.date
      : null);
  if (activity && activity.date !== previousDate) {
    const [configuration] =
      await sql`SELECT data FROM ${t.records} WHERE owner_id=${owner} AND id=${settingsId} AND deleted=false`;
    const timezone = configuration
      ? settingsSchema.parse(configuration.data).timezone
      : "UTC";
    if (activity.date > localDate(timezone))
      throw new StoreRuleError(
        "Record training on today or an earlier date. Future plans are for previewing.",
      );
  }
  const nextRevision = revision + 1;
  const [saved] =
    await sql`INSERT INTO ${t.records}(owner_id,id,revision,data,deleted) VALUES(${owner},${request.id},${nextRevision},${sql.json(data)},${data === null}) ON CONFLICT(owner_id,id) DO UPDATE SET revision=EXCLUDED.revision,data=EXCLUDED.data,deleted=EXCLUDED.deleted,mcp_connection=NULL,updated_at=now() RETURNING id,revision,data,updated_at`;
  await sql`INSERT INTO ${t.operations}(owner_id,id,fingerprint,result) VALUES(${owner},${request.operationId},${fingerprint},${sql.json(savedReceipt(nextRevision, data === null))})`;
  return { status: "saved", record: data ? entry(saved) : null, first: true };
}
const receiptStatus = z.object({ status: z.enum(["saved", "conflict"]) });
