/** Every table schema.sql creates in Fitness's schema. */
export const fitnessTables = [
  "fitness_accounts",
  "fitness_records_contract",
  "fitness_records",
  "fitness_operations",
  "fitness_plan_proposals",
  "fitness_photos",
  "fitness_pending_photo_deletions",
  "fitness_photo_bucket",
  "fitness_health_samples",
  "fitness_device_enrollments",
  "fitness_device_issuance_leases",
  "fitness_device_attempt_windows",
  "fitness_device_sequences",
  "fitness_custom_exercise_demand",
  "fitness_illustration_reports",
  "fitness_account_deletions",
  "fitness_pending_clerk_deletions",
  "fitness_account_deletion_receipts",
] as const;

/**
 * The tables whose rows a records contract shapes, which the write guard
 * in schema.sql protects: code declaring an older contract than the stored
 * one can't insert, update, delete or truncate them.
 *
 * - `fitness_records`: the synced records every reader loads.
 * - `fitness_operations`: a receipt for each save, so a repeated save is
 *   never applied twice. Assistant requests keep their results for a time.
 * - `fitness_plan_proposals`: the plans assistants propose, which name
 *   exercises from the catalogue the contract covers.
 * - `fitness_health_samples`: which record and revision each Apple Health
 *   sample became, written with those records.
 */
export const guardedTables = [
  "fitness_records",
  "fitness_operations",
  "fitness_plan_proposals",
  "fitness_health_samples",
] as const;

/** The SQLSTATE the write guard raises for code declaring an older contract. */
export const contractGuardState = "FC001";
/** The SQLSTATE it raises while the stored contract's row is missing. */
export const contractMissingState = "FC002";
