import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { SQL } from "bun";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { toOldChats } from "../../../test/old-chats.test-fixture";
import { type AgentChangeoverStep, migrate } from "./agent-changeover";

databaseSuite()("the one conversion of old data to agents", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    database = await useMigratedDatabase("agent_changeover");
    await sql`CREATE TABLE public.old_data (name TEXT PRIMARY KEY, value INTEGER NOT NULL)`.simple();
    await sql`CREATE TABLE public.old_parts (name TEXT REFERENCES public.old_data(name) DEFERRABLE INITIALLY DEFERRED)`.simple();
  });
  // Before the conversion, which the setup of Core has already recorded.
  beforeEach(async () => {
    await toOldChats();
    await sql`DELETE FROM ai.agent_changeover`;
    await sql`TRUNCATE public.old_data, public.old_parts`;
    await sql`INSERT INTO public.old_data VALUES ('chats', 1)`;
  });
  afterAll(async () => {
    await database?.drop();
  });

  const mark = () => sql`SELECT xmin::text, converted_at FROM ai.agent_changeover`.values();
  const data = () => sql`SELECT name, value FROM public.old_data ORDER BY name`.values();
  const add = (n: number): AgentChangeoverStep => ({
    name: `add ${n}`,
    run: async (tx) => {
      await tx`UPDATE public.old_data SET value = value + ${n}`;
    },
  });
  const double: AgentChangeoverStep = {
    name: "double",
    run: async (tx) => {
      const rows = await tx`UPDATE public.old_data SET value = value * 2 RETURNING name`;
      return { rows: rows.length };
    },
  };
  /** The lines that a run writes for the operator. */
  const logged = async (run: () => Promise<unknown>) => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await run();
      return log.mock.calls.map(([line]) => String(line));
    } finally {
      log.mockRestore();
    }
  };

  test("the steps run in their order, their numbers stand in the log, and the mark says when", async () => {
    const lines = await logged(() => migrate(sql, [add(2), double]));
    // The other way around it would be 4.
    expect(await data()).toEqual([["chats", 6]]);
    expect(lines).toEqual(["  ✓ agents: add 2", "  ✓ agents: double, rows 1"]);
    const [row] = await sql<
      { recent: boolean }[]
    >`SELECT converted_at BETWEEN now() - interval '1 hour' AND now() AS recent FROM ai.agent_changeover`;
    expect(row?.recent).toBe(true);
  });

  test("a second start runs no step and writes nothing, whatever the list says", async () => {
    await logged(() => migrate(sql, [add(2)]));
    const [before, marked] = [await data(), await mark()];
    expect(await logged(() => migrate(sql, [add(2), double]))).toEqual([]);
    expect(await data()).toEqual(before);
    expect(await mark()).toEqual(marked);
  });

  test("a step that fails names itself, leaves all data as before and no mark, and the next start begins again", async () => {
    const failures: [run: AgentChangeoverStep["run"], reason: RegExp][] = [
      [() => Promise.reject(new Error("no space left")), /failed in the step "breaks".*no space left/],
      [async (tx) => void (await tx`INSERT INTO public.old_data VALUES ('chats', 1)`), /failed in the step "breaks".*old_data_pkey/],
      // Without the frame this one would only fail at the end, and no step would have a name.
      [async (tx) => void (await tx`INSERT INTO public.old_parts VALUES ('nobody')`), /failed in the step "breaks".*old_parts_name_fkey/],
    ];
    for (const [run, reason] of failures) {
      const lines = await logged(async () => {
        await expect(migrate(sql, [add(2), { name: "breaks", run }, double])).rejects.toThrow(reason);
      });
      expect(lines).toEqual([]);
      expect(await data()).toEqual([["chats", 1]]);
      expect(await mark()).toEqual([]);
    }
    await logged(() => migrate(sql, [add(2), double]));
    expect(await data()).toEqual([["chats", 6]]);
    expect(await mark()).toHaveLength(1);
  });

  test("every step may write a part before the thing that it belongs to", async () => {
    const steps = ["one", "two"].map(
      (name): AgentChangeoverStep => ({
        name,
        run: async (tx) => {
          await tx`INSERT INTO public.old_parts VALUES (${name})`;
          await tx`INSERT INTO public.old_data VALUES (${name}, 1)`;
        },
      }),
    );
    expect(await logged(() => migrate(sql, steps))).toHaveLength(2);
    expect(await sql`SELECT name FROM public.old_parts ORDER BY name`.values()).toEqual([["one"], ["two"]]);
  });

  test("two starts at the same time convert once", async () => {
    const other = await sql.reserve();
    const begun = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    let runs = 0;
    const steps: AgentChangeoverStep[] = [
      {
        name: "waits",
        run: async (tx) => {
          runs += 1;
          begun.resolve();
          await proceed.promise;
          await tx`UPDATE public.old_data SET value = value + 1`;
        },
      },
    ];
    try {
      const lines = await logged(async () => {
        const first = migrate(sql, steps);
        await begun.promise;
        const second = migrate(sql, steps);
        // The second start stands at the lock while the first one is in the middle of its step.
        while (
          !(
            await other`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`
          ).length
        );
        proceed.resolve();
        await Promise.all([first, second]);
      });
      expect(lines).toEqual(["  ✓ agents: waits"]);
    } finally {
      proceed.resolve();
      other.release();
    }
    expect(runs).toBe(1);
    expect(await data()).toEqual([["chats", 2]]);
    expect(await mark()).toHaveLength(1);
  });

  test("after a lock conflict every step starts again from the data as it was", async () => {
    let attempts = 0;
    const conflicts: AgentChangeoverStep = {
      name: "conflicts once",
      run: async (tx: SQL) => {
        attempts += 1;
        if (attempts === 1) await tx`DO $$ BEGIN RAISE EXCEPTION 'busy' USING ERRCODE = '55P03'; END $$`.simple();
      },
    };
    expect(await logged(() => migrate(sql, [add(2), conflicts]))).toContain("  ✓ agents: add 2");
    expect(attempts).toBe(2);
    expect(await data()).toEqual([["chats", 3]]);
  });

  test("an installation without any old data records the conversion too", async () => {
    expect(await logged(() => migrate())).toEqual([
      "  ✓ agents: default agents, created 0",
      "  ✓ agents: message drafts, drafts 0, of them empty 0, without a person, not converted 0, unreadable, now empty 0",
      "  ✓ agents: memories, entries 0, runs 0, observations 0",
      "  ✓ agents: chats, threads 0, removed with their person 0",
    ]);
    expect(await mark()).toHaveLength(1);
  });

  test("a new database has the tables of today from the start and only gets the mark", async () => {
    await logged(() => migrate());
    await sql`DELETE FROM ai.agent_changeover`;
    expect(await logged(() => migrate(sql, [add(2)]))).toEqual([]);
    expect(await data()).toEqual([["chats", 1]]);
    expect(await mark()).toHaveLength(1);
  });

  test("a backup that still reads the chats makes it wait before the first step", async () => {
    const backup = await sql.reserve();
    let runs = 0;
    const counts: AgentChangeoverStep = {
      name: "counts",
      run: async () => {
        runs += 1;
      },
    };
    try {
      await backup`BEGIN`;
      await backup`SELECT 1 FROM ai.conversations LIMIT 1`;
      const lines = logged(() => migrate(sql, [counts]));
      while (!(await backup`SELECT 1 FROM pg_locks WHERE relation = 'ai.conversations'::regclass AND NOT granted`).length)
        await Bun.sleep(5);
      expect(runs).toBe(0);
      await backup`COMMIT`;
      expect(await lines).toEqual(["  ✓ agents: counts"]);
      expect(runs).toBe(1);
    } finally {
      await backup`ROLLBACK`;
      backup.release();
    }
  }, 20_000);
});
