import { expect, test } from "bun:test";
import { customMovements } from "@bent/fitness-contracts/custom";
import { applySchema } from "./apply-schema";
import { isolatedSchema } from "./isolated-schema";

const configured = Boolean(process.env.FITNESS_TEST_DATABASE_URL);
if (process.env.CI && !configured)
  throw new Error("FITNESS_TEST_DATABASE_URL is required in CI.");

test.skipIf(!configured)(
  "the movement migration groups old counts and keeps earlier writers working",
  async () => {
    const database = isolatedSchema("exercise_demand");
    await database.create();
    try {
      const sql = database.pool();
      await sql`
        CREATE TABLE fitness_custom_exercise_demand (
          name text NOT NULL, equipment text NOT NULL, load text NOT NULL,
          pattern text NOT NULL, requests integer NOT NULL DEFAULT 1,
          first_requested date NOT NULL DEFAULT current_date,
          last_requested date NOT NULL DEFAULT current_date,
          PRIMARY KEY (name, equipment, load, pattern)
        )`;
      await sql`
        INSERT INTO fitness_custom_exercise_demand VALUES
        ('sled push', '', 'machine', 'carry', 2, '2026-01-03', '2026-01-18'),
        ('Example User rehab', 'dumbbells', 'dumbbell', 'carry', 4, '2026-01-02', '2026-01-15'),
        ('other', '', '', 'carry', 3, '2026-01-04', '2026-01-20')`;

      await applySchema(sql);
      await applySchema(sql);
      const counts = () => sql`
        SELECT name, equipment, load, pattern, requests,
          first_requested::text AS first, last_requested::text AS latest
        FROM fitness_custom_exercise_demand ORDER BY name`;
      expect([...(await counts())]).toEqual([
        {
          name: "other",
          equipment: "",
          load: "",
          pattern: "carry",
          requests: 9,
          first: "2026-01-02",
          latest: "2026-01-20",
        },
      ]);

      await sql.begin(async (tx) => {
        const role = tx(database.schema);
        await tx`CREATE ROLE ${role}`;
        await tx`REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA ${tx(database.schema)} FROM PUBLIC`;
        await tx`GRANT USAGE ON SCHEMA ${tx(database.schema)} TO ${role}`;
        await tx`GRANT SELECT, INSERT, UPDATE ON fitness_custom_exercise_demand TO ${role}`;
        await tx`SET LOCAL ROLE ${role}`;
        for (const name of ["Example User rehab", ...customMovements])
          await tx`
            INSERT INTO fitness_custom_exercise_demand (name, equipment, load, pattern)
            VALUES (${name}, 'dumbbells', 'dumbbell', 'carry')
            ON CONFLICT (name, equipment, load, pattern) DO UPDATE
            SET requests = fitness_custom_exercise_demand.requests + 1,
              last_requested = current_date`;
        await tx`RESET ROLE`;
        await tx`DROP OWNED BY ${role}`;
        await tx`DROP ROLE ${role}`;
      });
      const rows = await counts();
      expect(rows.filter(({ name }) => name === "other")).toMatchObject([
        { equipment: "", load: "", requests: 10 },
      ]);
      expect(rows.map(({ name }) => name).sort()).toEqual(
        [...customMovements, "other"].sort(),
      );
    } finally {
      await database.drop();
    }
  },
);
