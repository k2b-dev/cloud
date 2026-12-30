import { afterAll, beforeAll, describe, expect } from "bun:test";
import { resolve } from "node:path";
import { sql } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { serviceAccounts } from "@k2b/cloud/services";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { Hono } from "hono";
import { asCore, bindProcessApplicationId, clearProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import v2SqlApi from "../api/v2-sql";
import { testUuid } from "../integration-test-utils";
import { type BaseCaller, grantBaseAccess, revokeBaseAccess } from "./access";
import { testCaller } from "./access.test-fixture";
import { createBase, deleteBase, getBase, listBases, openEngine } from "./bases";
import { createRecord, deleteRecord } from "./records";
import {
  changeSaved,
  deleteSaved,
  getSaved,
  LIST_BYTES,
  listRuns,
  listSaved,
  RUNS_KEPT,
  runSql,
  SAVED_MAX,
  type SqlOutcome,
  saveSql,
} from "./sql";
import { addTable, changeFields } from "./tables";

const baseTest = testFor("database", "valkey", "rsql");

const person = (id: string, name: string): { user: User; caller: BaseCaller } => {
  const user: User = {
    id,
    uid: `v2-sql-${id}`,
    roles: ["user"],
    provider: "local",
    profile: "user",
    givenname: name,
    sn: "Test",
    displayName: `${name} Test`,
    mail: null,
    avatarHash: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
    ipa: null,
  };
  return {
    user,
    get caller() {
      return { ...testCaller({ actor: { kind: "user", user }, accessSubject: { type: "user", userId: id } }), locale: "de" };
    },
  };
};

const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
const status = (result: { ok: true } | { ok: false; error: { status: number } }) => (result.ok ? 200 : result.error.status);
const rowsOf = (outcome: SqlOutcome) => {
  if (outcome.outcome !== "rows") throw new Error(`no rows: ${JSON.stringify(outcome.problem)}`);
  return outcome;
};

describe("Grids v2 SQL console", () => {
  const anna = person(testUuid(), "Anna");
  const ben = person(testUuid(), "Ben");
  const carla = person(testUuid(), "Carla");
  const created: string[] = [];
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  // the query check's program lies in the package's assets, whatever directory the runner starts in
  const previousAppDir = process.env.APP_DIR;

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    process.env.APP_DIR = resolve(import.meta.dir, "../..");
    database = await useMigratedDatabase("grids_v2_sql");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    for (const { user } of [anna, ben, carla])
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, given_name, sn)
        VALUES (${user.id}::uuid, ${user.uid}, 'local', 'user', ${user.displayName}, ${user.givenname}, ${user.sn})`;
  }, 120_000);
  afterAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    for (const id of created) await deleteBase(id, anna.caller).catch(() => undefined);
    clearProcessApplicationId();
    if (previousAppDir === undefined) delete process.env.APP_DIR;
    else process.env.APP_DIR = previousAppDir;
    await database?.drop();
  });

  /** A base with the table "Teile" and three parts, one of them in the trash; Ben reads it, Carla has no access. */
  const workshop = async () => {
    const base = must(await createBase({ name: "Werkstatt" }, anna.caller));
    created.push(base.id);
    const version = must(
      await addTable(base.id, { version: base.schemaVersion, name: "Teile", recordName: "Teil" }, anna.caller),
    ).schemaVersion;
    must(
      await changeFields(
        base.id,
        "teile",
        {
          version,
          fields: [
            { id: "name", name: "Name", type: "text" },
            { id: "bestand", name: "Bestand", type: "integer" },
          ],
        },
        anna.caller,
      ),
    );
    const records = [];
    for (const [name, bestand] of [
      ["Kette", 14],
      ["Schlauch", 42],
      ["Bremsbelag", 0],
    ] as const)
      records.push(must(await createRecord(base.id, "teile", { name, bestand }, anna.caller)).record);
    const gone = records[2]!;
    must(await deleteRecord(base.id, "teile", String(gone.id), { revision: Number(gone.revision) }, anna.caller));
    must(
      await grantBaseAccess({ baseId: base.id, principal: { type: "user", userId: ben.user.id }, permission: "read", caller: anna.caller }),
    );
    return base.id;
  };

  baseTest("Read runs a query over the read views in the order written; without access the base is not there", async () => {
    const id = await workshop();
    const text = "SELECT bestand, name, bestand * 2 AS doppelt FROM teile ORDER BY bestand DESC";
    const outcome = rowsOf(must(await runSql(id, text, ben.caller)));
    expect(outcome.columns.map((c) => c.name)).toEqual(["bestand", "name", "doppelt"]);
    // the part in the trash is not in the table's read view
    expect(outcome.rows).toEqual([
      [42, "Schlauch", 84],
      [14, "Kette", 28],
    ]);
    expect(outcome.truncated).toBeNull();

    expect(rowsOf(must(await runSql(id, "SELECT name FROM teile WHERE 0", ben.caller))).columns).toEqual([{ name: "name", type: null }]);
    expect(status(await runSql(id, text, carla.caller))).toBe(404);
    expect(status(await listRuns(id, carla.caller))).toBe(404);
    expect(status(await listSaved(id, carla.caller))).toBe(404);
    expect(status(await saveSql(id, { name: "Bestand", sql: text }, carla.caller))).toBe(404);
  });

  baseTest("trash, history and SQLite's own tables are refused, writes too, with their place", async () => {
    const id = await workshop();
    for (const [text, name] of [
      ["SELECT * FROM grids_trash", "grids_trash"],
      ["SELECT * FROM grids_audit", "grids_audit"],
      ["SELECT name FROM sqlite_master", "sqlite_master"],
    ] as const)
      expect(must(await runSql(id, text, ben.caller))).toMatchObject({ outcome: "error", problem: { code: "internal", name, line: 1 } });
    expect(must(await runSql(id, "UPDATE teile SET bestand = 0", anna.caller))).toMatchObject({
      outcome: "error",
      problem: { code: "read_only" },
    });
    expect(must(await runSql(id, "SELECT nam FROM teile", ben.caller))).toMatchObject({
      outcome: "error",
      problem: { code: "unknown_column", name: "nam", line: 1, column: 8, suggestion: "name" },
    });
    // two columns of one name both arrive, the second under SQLite's own name for it
    const twice = rowsOf(
      must(await runSql(id, "SELECT a.name, b.name AS name FROM teile a JOIN teile b ON b.id = a.id LIMIT 1", ben.caller)),
    );
    expect(twice.columns.map((c) => c.name)).toEqual(["name", "name:1"]);
    expect(twice.rows[0]?.[0]).toBe(twice.rows[0]?.[1]);
  });

  baseTest("a result over 1 MiB is cut after whole pages and says so", async () => {
    const id = await workshop();
    const text =
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000) SELECT i, printf('%0400d', i) AS pad FROM n";
    const outcome = rowsOf(must(await runSql(id, text, ben.caller)));
    expect(outcome.truncated).toBe("bytes");
    expect(outcome.bytes).toBeLessThanOrEqual(1_048_576);
    expect(outcome.rows.length).toBeGreaterThan(2_000);
    expect(outcome.rows.map((row) => row[0])).toEqual(Array.from({ length: outcome.rows.length }, (_, i) => i + 1));
  });

  baseTest("runs belong to the person who ran them; the last 50 are kept", async () => {
    const id = await workshop();
    must(await runSql(id, "SELECT 1 AS eins", ben.caller));
    must(await runSql(id, "SELECT count(*) AS n FROM teile", anna.caller));
    const own = must(await listRuns(id, ben.caller)).items;
    expect(own.map((r) => r.sql)).toEqual(["SELECT 1 AS eins"]);
    expect(own[0]?.summary).toMatchObject({ outcome: "rows", rows: 1, truncated: null });

    for (let i = 0; i < RUNS_KEPT + 2; i++) must(await runSql(id, `SELECT ${i} AS n`, ben.caller));
    const kept = must(await listRuns(id, ben.caller)).items;
    expect(kept.length).toBe(RUNS_KEPT);
    expect(kept[0]?.sql).toBe(`SELECT ${RUNS_KEPT + 1} AS n`);
    const [stored] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM grids.sql_runs WHERE base_id = ${id}::uuid AND owner = ${`account:${ben.user.id}`}`;
    expect(stored?.n).toBe(RUNS_KEPT);
  });

  baseTest("the runs come newest first, also where their number gets one digit more", async () => {
    const id = await workshop();
    const owner = `account:${ben.user.id}`;
    await sql`
      INSERT INTO grids.sql_runs (id, base_id, owner, sql, summary) OVERRIDING SYSTEM VALUE
      SELECT n, ${id}::uuid, ${owner}, 'SELECT ' || n, '{"outcome":"error","line":1}'::jsonb
      FROM generate_series(999999998::bigint, 1000000001) AS n`;
    expect(must(await listRuns(id, ben.caller)).items.map((run) => run.sql)).toEqual([
      "SELECT 1000000001",
      "SELECT 1000000000",
      "SELECT 999999999",
      "SELECT 999999998",
    ]);
  });

  baseTest("saved queries belong to their owner, at most 100 in a base", async () => {
    const id = await workshop();
    const saved = must(await saveSql(id, { name: " Lagerbestand ", sql: "SELECT name FROM teile", rows: 2 }, ben.caller));
    expect(saved).toMatchObject({ name: "Lagerbestand", sql: "SELECT name FROM teile", rows: 2 });
    expect(must(await listSaved(id, anna.caller)).items).toEqual([]);
    expect(status(await changeSaved(id, saved.id, { name: "Fremd" }, anna.caller))).toBe(404);
    expect(status(await deleteSaved(id, saved.id, anna.caller))).toBe(404);
    expect(status(await saveSql(id, { name: "  ", sql: "SELECT 1" }, ben.caller))).toBe(400);

    const changed = must(await changeSaved(id, saved.id, { sql: "SELECT bestand FROM teile", rows: null }, ben.caller));
    expect(changed).toMatchObject({ name: "Lagerbestand", sql: "SELECT bestand FROM teile", rows: null });
    must(await deleteSaved(id, saved.id, ben.caller));
    expect(must(await listSaved(id, ben.caller)).items).toEqual([]);

    for (let i = 0; i < SAVED_MAX; i++) must(await saveSql(id, { name: `Abfrage ${i}`, sql: "SELECT 1" }, ben.caller));
    expect(status(await saveSql(id, { name: "Eine zu viel", sql: "SELECT 1" }, ben.caller))).toBe(409);
    expect(must(await listSaved(id, ben.caller)).total).toBe(SAVED_MAX);
  });

  baseTest("a person and their API keys share runs and saved queries, also after a key has ended", async () => {
    const id = await workshop();
    const keyOf = async ({ user }: typeof ben, name: string): Promise<BaseCaller> => {
      const account = must(await asCore(() => serviceAccounts.createUserDelegated({ name, delegatedUserId: user.id })));
      return testCaller({
        actor: {
          kind: "service_account",
          serviceAccount: account,
          delegatedUser: user,
          scopes: [],
          unscoped: true,
          credentialId: testUuid(),
        },
        accessSubject: { type: "user", userId: user.id, delegatedByServiceAccountId: account.id },
      });
    };
    const [first, second, stranger] = [await keyOf(ben, "Laptop"), await keyOf(ben, "Server"), await keyOf(anna, "Laptop")];
    const saved = must(await saveSql(id, { name: "Bestand", sql: "SELECT bestand FROM teile" }, first));
    must(await runSql(id, "SELECT 1", first));
    // The key ends, and with it its account.
    if (first.actor.kind !== "service_account") throw new Error("Missing key");
    must(await serviceAccounts.setStatus({ id: first.actor.serviceAccount.id, status: "disabled" }));

    expect(must(await listSaved(id, second)).items.map((query) => query.id)).toEqual([saved.id]);
    expect(must(await listRuns(id, second)).items.map((run) => run.sql)).toEqual(["SELECT 1"]);
    expect(must(await getSaved(id, saved.id, second)).name).toBe("Bestand");
    expect(must(await changeSaved(id, saved.id, { name: "Lager" }, second)).name).toBe("Lager");
    // The limits count for the person, not for each key.
    await sql`INSERT INTO grids.sql_saved (base_id, owner, name, sql)
      SELECT ${id}::uuid, ${`service_account:${first.actor.serviceAccount.id}`}, 'Query ' || n, 'SELECT 1' FROM generate_series(2, ${SAVED_MAX}::int) n`;
    expect(status(await saveSql(id, { name: "Too many", sql: "SELECT 1" }, second))).toBe(409);
    expect(status(await saveSql(id, { name: "Too many", sql: "SELECT 1" }, ben.caller))).toBe(409);
    // The browser of the person shows them, and the keys see what the browser made.
    expect(must(await getSaved(id, saved.id, ben.caller)).name).toBe("Lager");
    must(await runSql(id, "SELECT 2", ben.caller));
    expect(must(await listRuns(id, second)).items.map((run) => run.sql)).toEqual(["SELECT 2", "SELECT 1"]);
    // Nobody else sees them, neither another person nor their key.
    for (const other of [stranger, anna.caller]) {
      expect(must(await listSaved(id, other)).items).toEqual([]);
      expect(must(await listRuns(id, other)).items).toEqual([]);
      expect(status(await getSaved(id, saved.id, other))).toBe(404);
      expect(status(await deleteSaved(id, saved.id, other))).toBe(404);
    }
    must(await deleteSaved(id, saved.id, ben.caller));
    expect(status(await getSaved(id, saved.id, second))).toBe(404);
    // Whose a run is gives no right to the base.
    const [grant] = await sql<{ id: string }[]>`SELECT access.id FROM auth.access access
      JOIN grids.base_access base ON base.access_id = access.id WHERE base.base_id = ${id}::uuid AND access.user_id = ${ben.user.id}::uuid`;
    must(await revokeBaseAccess({ baseId: id, accessId: grant!.id, caller: anna.caller }));
    // A new request: one request keeps the access that it has read.
    for (const caller of [testCaller(second), testCaller(ben.caller)]) expect(status(await listRuns(id, caller))).toBe(404);
  });

  baseTest("the route answers an outcome, refuses a text over 16 KiB and keeps others out", async () => {
    const id = await workshop();
    const as = (caller: BaseCaller) =>
      new Hono<AuthContext>()
        .use(async (c, next) => {
          c.set("actor", caller.actor);
          c.set("accessSubject", caller.accessSubject);
          c.set("credentialKind", caller.actor.kind === "user" ? "session" : "api_key");
          c.set("credentialScopes", caller.actor.kind === "service_account" ? caller.actor.scopes : []);
          await next();
        })
        .route("/:id/sql", v2SqlApi);
    const post = (caller: BaseCaller, body: unknown) =>
      as(caller).request(`/${id}/sql`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const answered = await post(ben.caller, { sql: "SELECT name FROM teile ORDER BY name" });
    expect(answered.status).toBe(200);
    expect(await answered.json()).toMatchObject({ outcome: "rows", rows: [["Kette"], ["Schlauch"]] });
    expect((await post(ben.caller, { sql: `SELECT '${"x".repeat(16_400)}'` })).status).toBe(400);
    // the limit counts bytes: 9,000 two-byte letters are over it
    expect((await post(ben.caller, { sql: `SELECT '${"ä".repeat(9_000)}'` })).status).toBe(400);
    expect((await post(carla.caller, { sql: "SELECT 1" })).status).toBe(404);
    expect((await as(carla.caller).request(`/${id}/sql/saved`)).status).toBe(404);
  });

  baseTest("a page over rsql's own response limit is asked again in halves", async () => {
    const id = await workshop();
    const text =
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000) SELECT i, printf('%04000d', i) AS pad FROM n";
    const outcome = rowsOf(must(await runSql(id, text, ben.caller)));
    expect(outcome.truncated).toBe("bytes");
    expect(outcome.rows.length).toBeGreaterThan(200);
    expect(outcome.rows.map((row) => row[0])).toEqual(Array.from({ length: outcome.rows.length }, (_, i) => i + 1));
  });

  baseTest("a run the person left is stopped and not kept; a text over the limit is no run either", async () => {
    const id = await workshop();
    const left = new AbortController();
    left.abort();
    expect(status(await runSql(id, "SELECT name FROM teile", ben.caller, left.signal))).toBe(503);
    const long = `SELECT '${"ä".repeat(9_000)}'`;
    expect(must(await runSql(id, long, ben.caller))).toMatchObject({ outcome: "error", problem: { code: "too_long" } });
    expect(must(await listRuns(id, ben.caller)).items).toEqual([]);
    await expect(
      sql`INSERT INTO grids.sql_runs (base_id, owner, sql, summary) VALUES (${id}::uuid, 'account:x', ${long}, '{}'::jsonb)`.execute(),
    ).rejects.toThrow();
  });

  baseTest("saves at the same time stop at 100", async () => {
    const id = await workshop();
    for (let i = 0; i < SAVED_MAX - 1; i++) must(await saveSql(id, { name: `Abfrage ${i}`, sql: "SELECT 1" }, ben.caller));
    // the same base in two spellings of its id is one quota
    const both = await Promise.all([
      saveSql(id.toLowerCase(), { name: "Eins", sql: "SELECT 1" }, ben.caller),
      saveSql(id.toUpperCase(), { name: "Zwei", sql: "SELECT 2" }, ben.caller),
    ]);
    expect(both.map(status).sort()).toEqual([200, 409]);
    expect(must(await listSaved(id, ben.caller)).total).toBe(SAVED_MAX);
  });

  baseTest("the lists come in pages of whole entries within their byte budget", async () => {
    const id = await workshop();
    const text = `SELECT '${"x".repeat(16_000)}' AS lang`;
    for (let i = 0; i < 20; i++) must(await saveSql(id, { name: `Lang ${i}`, sql: text }, ben.caller));
    const first = must(await listSaved(id, ben.caller));
    expect(first.total).toBe(20);
    expect(first.items.length).toBeLessThan(20);
    expect(Buffer.byteLength(JSON.stringify(first.items))).toBeLessThanOrEqual(LIST_BYTES);
    const ids = first.items.map((item) => item.id);
    for (let after = first.next; after !== null; ) {
      const page = must(await listSaved(id, ben.caller, after));
      ids.push(...page.items.map((item) => item.id));
      after = page.next;
    }
    expect(new Set(ids).size).toBe(20);

    // `?q=` of a saved query past the first page: the page finds it on its own, only for its owner and in its base
    const later = ids.at(-1)!;
    expect(first.items.some((item) => item.id === later)).toBe(false);
    expect(must(await getSaved(id, later, ben.caller))).toMatchObject({ id: later, name: "Lang 0", sql: text });
    expect(status(await getSaved(id, later, anna.caller))).toBe(404);
    expect(status(await getSaved(id, later, carla.caller))).toBe(404);
    const other = await workshop();
    expect(status(await getSaved(other, later, ben.caller))).toBe(404);
  });

  baseTest("DATA-13: a saved query past the first page costs its right and one read", async () => {
    const id = await workshop();
    const saved = must(await saveSql(id, { name: "Eine", sql: "SELECT 1" }, ben.caller));
    const meter = await meterSql();
    try {
      const read = await meter.during(async () => must(await getSaved(id, saved.id, ben.caller)));
      expect(read).toHaveLength(2);
    } finally {
      await meter.close();
    }
  });

  baseTest("DATA-13: a run costs the base's directory row and the kept run; each list its right and one read", async () => {
    const id = await workshop();
    must(await runSql(id, "SELECT 1", ben.caller));
    const meter = await meterSql();
    try {
      const run = await meter.during(async () => must(await runSql(id, "SELECT name FROM teile", ben.caller)));
      const runs = await meter.during(async () => must(await listRuns(id, ben.caller)));
      const saved = await meter.during(async () => must(await listSaved(id, ben.caller)));
      expect({ run: run.length, runs: runs.length, saved: saved.length }).toEqual({ run: 2, runs: 2, saved: 2 });
    } finally {
      await meter.close();
    }
  });

  baseTest(
    "DATA-13: the console page reads in a fixed seven statements: the base, the base list, the saved queries and the runs",
    async () => {
      const id = await workshop();
      must(await openEngine(id));
      const meter = await meterSql();
      try {
        const page = await meter.during(async () => {
          const caller = ben.caller;
          must(await getBase(id, caller, { activity: false }));
          await Promise.all([openEngine(id), listBases(caller, { limit: 1000 }), listSaved(id, caller), listRuns(id, caller)]);
        });
        // The base costs three statements and the list one. Both queries share one member check and read once each.
        expect(page).toHaveLength(7);
      } finally {
        await meter.close();
      }
    },
  );
});
