# Fitness's schema.sql at 455732b4

`schema.sql` is `apps/fitness/schema.sql` as main had it at 455732b4, copied unchanged. That release names the records, receipts and plan proposals `<name>_c<contract>` once the stored contract reaches 5, and its schema.sql creates tables under those names. `tests/contract.integration.test.ts` applies it to a raised database to check that those names can't take reads or writes.
