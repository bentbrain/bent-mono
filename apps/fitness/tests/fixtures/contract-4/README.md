# Fitness before records contract 5

`store.ts`, `contract.ts`, `db.ts` and `schema.sql` are the Fitness server's store, records contract, database pool and schema as main had them at 0658658, before records contract 5, copied unchanged. `tests/contract.integration.test.ts` runs them against a raised database to check that this earlier code fails on the tombstones instead of reading or saving records.
