# Save replies in shipped iPhone builds

`save-replies.ts` holds how two shipped bent Fitness builds read a reply to `POST /api/app/records`: `resultSchema` and `acknowledgedRecords` from `packages/fitness-contracts/src/domain.ts`, as build 20 (d47496d5) and build 35 (3aa614a2) have them. The copies keep their logic and replace the record schema and types with arguments. The tests pass the current `recordSchema`, which reads the synthetic meals and workouts they save; those records have the same fields in both builds.

`tests/receipts.integration.test.ts` checks that both builds read every replay reply and keep the record Fitness has now.
