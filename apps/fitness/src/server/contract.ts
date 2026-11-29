import { z } from "zod";
import { mutationSchema } from "@bent/fitness-contracts/domain";
/**
 * The oldest records contract (`X-Fitness-Contract`) Fitness serves. Raise
 * it when stored data starts using a shape that older iPhone builds refuse,
 * once a build that reads it is available. Until then, saves that need a
 * newer contract are refused, so every stored record stays readable by the
 * builds Fitness serves. Never lower it, including when reverting a release:
 * records saved under the higher minimum may need it.
 *
 * Contract 2 stores carbs, fat and fibre and the nutrients settings track.
 * Release the iPhone build that declares 2 to TestFlight before the
 * website release that raises the minimum to 2.
 *
 * Contract 3 stores load types on exercises outside the catalogue and the
 * planning profile. Both apps label weights by load type, leave weight
 * entry out of band exercises and show the planning profile. Release the
 * iPhone build that declares 3 to TestFlight before the website release
 * that raises the minimum to 3.
 *
 * Contract 4 stores exercises an assistant writes for the account. Both
 * apps show them with their written guide and a demonstration search, and
 * offer to switch to a catalogue entry once one covers them. Release the
 * iPhone build that declares 4 to TestFlight before the website release
 * that raises the minimum to 4.
 *
 * Contract 5 stores routines, dated plans, links and workouts that use the
 * catalogue exercises contract 5 added. Both apps record their barbell,
 * machine, cable and bodyweight loads and show their guides, including
 * guides without an illustration. Release the iPhone build that declares 5
 * to TestFlight before the website release that raises the minimum to 5.
 * That iPhone release requires production to serve the new guide sheets
 * already, so a website release that adds only the sheets, and refuses
 * saves that use the new exercises, goes first. Against it, the build
 * keeps the new exercises out of the routine editor.
 */
const defaultMinimum = 5;
let minimum = defaultMinimum;
export function minimumAppContract() {
  return minimum;
}
const contract = z.number().int().positive();
/** Pages from releases before the records contract was sent call with nothing. */
export const pageLoad = z.object({ contract }).strict().optional();
/** Those pages also sent the change by itself. */
export const pageSave = z.union([
  mutationSchema.transform((request) => ({ request, contract: undefined })),
  z.object({ request: mutationSchema, contract }).strict(),
]);
/**
 * Whether a website page can load and save records. Each page sends the
 * records contract it was built with; pages from releases that sent none
 * read contract 4. An older page would show records that use newer fields
 * the wrong way, so it reloads first.
 */
export function pageCurrent(contract: number | undefined) {
  return (contract ?? 4) >= minimum;
}
/** Thrown for a page older than the minimum contract. */
export class PageOutdated extends Error {
  constructor() {
    super(
      "Fitness has been updated. Reload this page to keep syncing. Your changes stay in this browser until then.",
    );
  }
}
/** Throws `PageOutdated` unless the page can load and save records. */
export function requireCurrentPage(contract: number | undefined) {
  if (!pageCurrent(contract)) throw new PageOutdated();
}
/** A decision on a plan proposal, with the page's contract when it sends one. */
export const pageDecision = z.discriminatedUnion("decision", [
  z
    .object({
      id: z.uuid(),
      decision: z.literal("accepted"),
      reviewedRevision: z.number().int().nonnegative(),
      contract: contract.optional(),
    })
    .strict(),
  z
    .object({
      id: z.uuid(),
      decision: z.literal("dismissed"),
      contract: contract.optional(),
    })
    .strict(),
]);
/** Sets the minimum contract, or restores the default, for tests. */
export function setMinimumAppContractForTests(value = defaultMinimum) {
  minimum = value;
}
