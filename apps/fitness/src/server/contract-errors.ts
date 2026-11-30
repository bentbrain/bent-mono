/** Thrown inside a load or save for a reader older than the minimum contract. */
export class ReaderOutdated extends Error {}
/**
 * Thrown inside a load or save when Fitness stores a newer records
 * contract than this deployment understands. Its records may use fields
 * this deployment would drop, so pages reload, iPhone builds update and
 * assistants try again once a newer deployment serves them.
 */
export class ContractAhead extends ReaderOutdated {
  constructor() {
    super("Fitness is being updated. Try again shortly.");
  }
}
/** Thrown when the database holds no records contract, before schema.sql. */
export class ContractUnavailable extends Error {
  constructor() {
    super("Fitness can't read its records contract. Try again shortly.");
  }
}
/**
 * What iPhone builds show when Fitness reads a newer records contract than
 * the build, or than the deployment that answered it.
 */
export const appOutdatedMessage =
  "Update bent Fitness to the latest version to keep syncing. Changes on this iPhone stay queued until then.";
