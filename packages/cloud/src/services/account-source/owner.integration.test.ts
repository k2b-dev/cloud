import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { switchSourceOwner } from "./owner";

suiteFor("database")("account source owner switch", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    database = await useMigratedDatabase("account_source_owner");
  });
  afterAll(async () => {
    await database?.drop();
  });
  beforeEach(async () => {
    await sql`UPDATE auth.sources SET app_owned = false WHERE id = 'freeipa'`;
  });

  const latch = () => {
    let open = () => {};
    const done = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { open, done };
  };
  /** Waits until another session queues on an advisory lock, so a test can show that the switch waits. */
  const waitsOnAdvisory = async (query: string) => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const [row] = await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
        AND wait_event = 'advisory' AND query LIKE ${`%${query}%`}`;
      if (row) return true;
      await Bun.sleep(50);
    }
    return false;
  };
  /** A writer of the source: it holds the shared source lock, then advances the source's own row, as a snapshot does. */
  const writer = () => {
    const holding = latch();
    const resume = latch();
    const done = sql.begin(async (tx) => {
      const [fence] = await tx<{ owned: boolean }[]>`SELECT auth.account_source_owned('freeipa') AS owned`;
      holding.open();
      await resume.done;
      await tx`UPDATE auth.sources SET sync_generation = sync_generation WHERE id = 'freeipa'`;
      return fence?.owned;
    });
    return { holding: holding.done, resume: resume.open, done };
  };

  test("the switch waits for a running writer without holding the source row, then hands the writes over", async () => {
    const running = writer();
    await running.holding;
    const switched = switchSourceOwner("freeipa", true).then(() => "switched");
    expect(await waitsOnAdvisory("pg_advisory_xact_lock")).toBe(true);
    // While the switch waits, nobody holds the row: another session locks it at once.
    await sql.begin((tx) => tx`SELECT 1 FROM auth.sources WHERE id = 'freeipa' FOR UPDATE NOWAIT`);
    running.resume();
    expect(await running.done).toBe(false);
    expect(await switched).toBe("switched");
    expect(await sql<{ app_owned: boolean }[]>`SELECT app_owned FROM auth.sources WHERE id = 'freeipa'`).toEqual([{ app_owned: true }]);
    await switchSourceOwner("freeipa", false);
    expect(await sql<{ app_owned: boolean }[]>`SELECT app_owned FROM auth.sources WHERE id = 'freeipa'`).toEqual([{ app_owned: false }]);
  });

  test("an UPDATE alone holds the row while it waits, and the same writer deadlocks with it", async () => {
    const running = writer();
    await running.holding;
    const updated = sql`UPDATE auth.sources SET app_owned = true WHERE id = 'freeipa'`.then(
      () => "switched",
      (error: { errno?: string }) => error.errno,
    );
    expect(await waitsOnAdvisory("UPDATE auth.sources SET app_owned = true")).toBe(true);
    running.resume();
    const outcomes = await Promise.all([running.done.then(String, (error: { errno?: string }) => error.errno), updated]);
    expect(outcomes).toContain("40P01");
  });

  test("an unknown source is refused", async () => {
    await expect(switchSourceOwner("nobody", true)).rejects.toThrow("Unknown account source: nobody");
  });
});
