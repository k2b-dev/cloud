import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { SOURCE_CALL_BUDGET_MS } from ".";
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
    await switchSourceOwner("freeipa", false);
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
  const owned = async () => (await sql<{ app_owned: boolean }[]>`SELECT app_owned FROM auth.sources WHERE id = 'freeipa'`)[0]?.app_owned;
  const outcome = (promise: Promise<unknown>) =>
    promise.then(
      () => "done",
      (error: { errno?: string; constraint?: string; message?: string }) => error.constraint ?? error.errno ?? error.message,
    );

  test("the switch waits for a running writer without holding the source row, then hands the writes over", async () => {
    const running = writer();
    await running.holding;
    const switched = switchSourceOwner("freeipa", true).then(() => "switched");
    try {
      expect(await waitsOnAdvisory("pg_advisory_xact_lock")).toBe(true);
      // While the switch waits, nobody holds the row: another session locks it at once.
      await sql.begin((tx) => tx`SELECT 1 FROM auth.sources WHERE id = 'freeipa' FOR UPDATE NOWAIT`);
    } finally {
      running.resume();
    }
    expect(await running.done).toBe(false);
    expect(await switched).toBe("switched");
    expect(await owned()).toBe(true);
    await switchSourceOwner("freeipa", false);
    expect(await owned()).toBe(false);
  });

  test("a switch that waits longer than a source call's lock budget changes nothing, and the writers queued behind it go on", async () => {
    const long = writer();
    await long.holding;
    try {
      const switched = outcome(switchSourceOwner("freeipa", true));
      expect(await waitsOnAdvisory("pg_advisory_xact_lock")).toBe(true);
      // A new writer queues behind the waiting switch.
      const queued = sql.begin(
        async (tx) => (await tx<{ owned: boolean }[]>`SELECT auth.account_source_owned('freeipa') AS owned`)[0]?.owned,
      );
      expect(await waitsOnAdvisory("account_source_owned")).toBe(true);
      const late = Bun.sleep(SOURCE_CALL_BUDGET_MS + 5000).then(() => "still waiting");
      expect(await Promise.race([switched, late])).toBe(
        "Account source freeipa is still being written; its owner did not change. Retry the switch.",
      );
      // The long writer still holds its lock; the queued one finishes anyway.
      expect(await Promise.race([queued, late])).toBe(false);
      expect(await owned()).toBe(false);
    } finally {
      long.resume();
    }
    expect(await long.done).toBe(false);
  });

  test("a plain UPDATE of the owner is refused at once with a named error, also while a writer runs", async () => {
    expect(await outcome(sql`UPDATE auth.sources SET app_owned = true WHERE id = 'freeipa'`)).toBe("account_source_switch");
    const running = writer();
    await running.holding;
    try {
      const updated = outcome(sql`UPDATE auth.sources SET app_owned = true WHERE id = 'freeipa'`);
      expect(await Promise.race([updated, Bun.sleep(2000).then(() => "still waiting")])).toBe("account_source_switch");
    } finally {
      running.resume();
    }
    expect(await running.done).toBe(false);
    expect(await owned()).toBe(false);
  });

  test("an unknown source is refused", async () => {
    await expect(switchSourceOwner("nobody", true)).rejects.toThrow("Unknown account source: nobody");
  });
});
