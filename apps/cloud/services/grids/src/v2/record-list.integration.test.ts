import { afterAll, beforeAll, describe, expect, spyOn } from "bun:test";
import { dirname, join, resolve } from "node:path";
import { sql } from "@k2b/cloud";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { type CodeCheckHost, checkCode, generateCodeSdk } from "@k2b/cloud/code";
import { CAPABILITY_MAX_RESULT_BYTES, type CapabilityExecutionContext, type User } from "@k2b/cloud/contracts";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { z } from "zod";
import { getCheckerIsolate } from "../../../../../../scripts/fixtures/checker-isolate";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { gridsCapabilities } from "../capabilities";
import type { GridsBase, Row } from "../engine/base";
import { invoicesSchema, rng } from "../engine/engine.test-fixture";
import type { Field, Formula, Table } from "../engine/model";
import { applySchema } from "../engine/schema-change";
import { testUuid } from "../integration-test-utils";
import { grantBaseAccess } from "./access";
import { testCaller } from "./access.test-fixture";
import { createBase, deleteBase, openEngine } from "./bases";
import { v2RecordQueries } from "./capabilities";

// `records.list` as a script calls it: page after page by the mark of the page before, while others write.

const listTest = testFor("database", "valkey", "rsql");
const checked = testInfra.database && testInfra.rsql;
// Compiled at module load, as every checker suite does (`getCheckerIsolate`).
const isolate = checked ? await getCheckerIsolate() : "";

const person = (name: string): User => {
  const id = testUuid();
  return {
    id,
    uid: `record-list-${id}`,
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
};

const list = v2RecordQueries["records.list"];
type Input = Record<string, unknown> & { table: string };

describe("reading a whole table with records.list", () => {
  const anna = person("Anna");
  const ben = person("Ben");
  const writer = { id: `account:${anna.id}` };
  const created: string[] = [];
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;

  const caller = (user: User) =>
    testCaller({ actor: { kind: "user" as const, user }, accessSubject: { type: "user" as const, userId: user.id } });
  const contextOf = (user: User, baseId: string): CapabilityExecutionContext => ({
    ...caller(user),
    user,
    locale: "en",
    requestId: testUuid(),
    idempotencyKey: testUuid(),
    origin: "app",
    signal: new AbortController().signal,
    target: { type: "grids.base", id: baseId },
  });

  beforeAll(async () => {
    if (!checked) return;
    database = await useMigratedDatabase("grids_v2_record_list");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    createAppEventTestHarness("grids", gridsCapabilities);
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    for (const user of [anna, ben])
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, given_name, sn)
        VALUES (${user.id}::uuid, ${user.uid}, 'local', 'user', ${user.displayName}, ${user.givenname}, ${user.sn})`;
  }, 120_000);

  afterAll(async () => {
    if (!checked) return;
    for (const id of created) await deleteBase(id, caller(anna)).catch(() => undefined);
    clearProcessApplicationId();
    await database?.drop();
  });

  const table = (name: string, fields: Field[], rules: Table["rules"] = {}): Table => ({ name, label: name, fields, rules });
  const ITEM: Field[] = [
    { name: "title", type: "text" },
    { name: "amount", type: "integer" },
    { name: "note", type: "longtext" },
  ];
  /** A base with these tables and records, and what a script and another writer do with it. */
  const baseWith = async (tables: Table[], records: Record<string, Row[]> = {}) => {
    const base = await createBase({ name: "Reading" }, caller(anna));
    if (!base.ok) throw new Error(base.error.message);
    const id = base.data.id;
    created.push(id);
    const opened = await openEngine(id);
    if (!opened.ok) throw new Error(opened.error.message);
    const engine: GridsBase = opened.data;
    await applySchema(engine, writer, { version: 1, tables }, { expectVersion: base.data.schemaVersion, backupName: "v2" });
    for (const [name, rows] of Object.entries(records)) for (const row of rows) await engine.insert(writer, name, row);
    const call = async (input: Input, user = anna) => list.run(list.input.parse(input), contextOf(user, id));
    /** One page as the platform returns it: within its schema and its size, envelope included. */
    const page = async (input: Input) => {
      const result = await call(input);
      if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
      expect(Buffer.byteLength(JSON.stringify(result.data))).toBeLessThanOrEqual(CAPABILITY_MAX_RESULT_BYTES);
      return { ...list.data.parse(result.data.data), page: result.data.page };
    };
    /** Reads on until the end as a script does, with `between` after the first page. */
    const readAll = async (input: Input, between?: () => Promise<unknown>, most = 100) => {
      const ids: number[] = [];
      const tooLarge: string[] = [];
      let cursor: string | undefined;
      let calls = 0;
      do {
        if (++calls > most) throw new Error("the reader does not end");
        const read = await page({ ...input, ...(cursor ? { cursor } : {}) });
        ids.push(...read.rows.map((row) => Number(row.id)));
        if (read.tooLarge) tooLarge.push(read.tooLarge);
        cursor = read.page.hasMore ? read.page.nextCursor : undefined;
        if (calls === 1) await between?.();
      } while (cursor);
      return { ids, tooLarge, calls };
    };
    const reshape = async (next: Table[]) => {
      const now = await openEngine(id);
      if (!now.ok) throw new Error(now.error.message);
      const { version } = now.data.schema;
      await applySchema(now.data, writer, { version, tables: next }, { expectVersion: version, backupName: `v${version + 1}` });
    };
    return { id, engine, call, page, readAll, reshape };
  };
  const refusal = (result: Awaited<ReturnType<typeof list.run>>) => (result.ok ? "OK" : result.error.code);

  const SORTS = [
    undefined,
    { field: "id", direction: "asc" },
    { field: "created_at", direction: "asc" },
    { field: "updated_at", direction: "desc" },
    { field: "title", direction: "asc" },
    { field: "title", direction: "desc" },
    { field: "amount", direction: "asc" },
    { field: "amount", direction: "desc" },
  ];

  listTest("every order reads each record once: equal values, empty values and long texts across the page borders", async () => {
    // Texts that are equal in far more characters than a mark holds, and amounts that repeat or are missing.
    const long = 'ä😀\u0001"<'.repeat(400);
    const { id, page, readAll } = await baseWith([table("items", ITEM)], {
      items: Array.from({ length: 23 }, (_, i) => ({
        title: i % 4 === 0 ? null : i % 4 === 1 ? `${long}${i}` : `Title ${i % 3}`,
        amount: i % 5 === 0 ? null : i % 3,
      })),
    });
    expect(id).toBeTruthy();
    for (const sort of SORTS) {
      const input = { table: "items", ...(sort ? { sort } : {}) };
      const whole = (await page({ ...input, limit: 200 })).rows.map((row) => Number(row.id));
      expect(new Set(whole).size).toBe(23);
      const { ids, calls } = await readAll({ ...input, limit: 3 });
      expect({ sort, ids, calls }).toEqual({ sort, ids: whole, calls: 8 });
    }
    // offset walks the same order as before
    const first = await page({ table: "items", sort: { field: "amount", direction: "desc" }, limit: 20 });
    const second = await page({ table: "items", sort: { field: "amount", direction: "desc" }, limit: 20, offset: 20 });
    expect([...first.rows, ...second.rows].map((row) => Number(row.id))).toEqual(
      (await page({ table: "items", sort: { field: "amount", direction: "desc" }, limit: 200 })).rows.map((row) => Number(row.id)),
    );
    expect([first.matching, first.total, second.page]).toEqual([23, 23, { hasMore: false }]);
  });

  /** Many records at once: a statement per record would take minutes. */
  const insertAll = async (engine: GridsBase, name: string, rows: Row[]) => {
    const fields = Object.keys(rows[0]!);
    const stamp = "(SELECT now FROM grids_context), (SELECT actor FROM grids_context)";
    for (let from = 0; from < rows.length; from += 100) {
      const part = rows.slice(from, from + 100);
      await engine.tx(writer, [
        {
          sql: `INSERT INTO ${name} (${fields.join(", ")}, created_at, created_by, updated_at, updated_by) VALUES ${part.map(() => `(${fields.map(() => "?").join(", ")}, ${stamp}, ${stamp})`).join(", ")}`,
          params: part.flatMap((row) => fields.map((field) => row[field] as string | number | null)),
        },
      ]);
    }
  };
  const accounts = (scale: number): Table[] => [
    table("accounts", [
      { name: "label", type: "text" },
      { name: "total", type: "refsum", table: "bookings", ref: "account", of: "amount", scale },
      { name: "half", type: "decimal", scale, formula: { op: "mul", args: [{ ref: "total" }, { const: "0.5" }] } },
    ]),
    table("bookings", [
      { name: "account", type: "reference", table: "accounts" },
      { name: "amount", type: "decimal", scale },
    ]),
  ];

  listTest(
    "sums over a reference that JavaScript cannot hold exactly are read once, as are formulas on them",
    async () => {
      const random = rng(7042);
      const between = (low: number, high: number) => low + Math.floor(random() * (high - low));
      const cases = [
        // totals of about 5,000 to 45,000 with 12 decimals, all of them past 2^53 as the whole numbers they are stored as
        { scale: 12, count: 300, bookings: () => Array.from({ length: 5 }, () => between(1_000 * 1e12, 9_000 * 1e12)) },
        // totals one apart near 2^54, where a JavaScript number holds only every second one
        { scale: 0, count: 6, bookings: (i: number) => [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, [4, 1, 6, 3, 2, 5][i]!] },
      ];
      for (const { scale, count, bookings } of cases) {
        const { engine, page, readAll } = await baseWith(accounts(scale));
        await insertAll(
          engine,
          "accounts",
          Array.from({ length: count }, (_, i) => ({ label: `A${i}` })),
        );
        await insertAll(
          engine,
          "bookings",
          Array.from({ length: count }, (_, i) => bookings(i).map((amount) => ({ account: i + 1, amount }))).flat(),
        );
        for (const field of ["total", "half"])
          for (const direction of ["asc", "desc"]) {
            const input = { table: "accounts", sort: { field, direction } };
            const [exact] = await engine.store.query(
              `SELECT json_group_array(id) AS ids FROM (SELECT id FROM (${engine.selectSql("accounts")}) ORDER BY ${field} ${direction}, id ${direction})`,
            );
            const order: number[] = JSON.parse(String(exact!.ids));
            expect(order).toHaveLength(count);
            // one record at a time only once over the long table: a page more for every record
            for (const limit of count > 200 && field === "half" ? [20, 200] : [1, 20, 200])
              expect({ scale, field, direction, limit, ids: (await readAll({ ...input, limit }, undefined, count + 1)).ids }).toEqual({
                scale,
                field,
                direction,
                limit,
                ids: order,
              });
            expect((await page({ ...input, limit: 200 })).matching).toBe(count);
          }
      }
    },
    120_000,
  );

  listTest(
    "every kind of value a table can be sorted by goes into the cursor and back unchanged",
    async () => {
      const random = rng(20_261_227);
      const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
      const MAX = Number.MAX_SAFE_INTEGER;
      const digits = 10 ** 15 - 1;
      const whole = (most: number) => () =>
        pick([0, 1, -1, most, -most, most - 1, 1 - most, Math.floor((random() * 2 - 1) * most), Math.floor(random() * 5)]);
      // what a text can hold on its way through JSON, SQL and base64, at its beginning, its end and past the 200th character
      const odd = [
        "\u0000",
        "\u0001",
        "\ufeff",
        "\u2028",
        "\uffff",
        '"',
        "\\",
        "<&>",
        "é",
        "e\u0301",
        "😀",
        "\ud800",
        "%",
        "1e5",
        "007",
        " ",
        "\n",
        "Z",
        "z",
      ];
      const words = (most: number) => () =>
        pick([
          "",
          "-0",
          "null",
          `${pick(odd)}a`,
          `a${pick(odd)}`,
          "x".repeat(199) + pick(odd) + pick(odd),
          pick(odd).repeat(most),
          pick(odd),
        ]);
      const kinds: [Field, () => unknown][] = [
        [{ name: "whole", type: "integer" }, whole(MAX)],
        [{ name: "fine", type: "decimal", scale: 12 }, whole(MAX)],
        [{ name: "price", type: "money", currency: "EUR" }, whole(digits)],
        [{ name: "word", type: "text" }, words(120)],
        [{ name: "story", type: "longtext" }, words(400)],
        [{ name: "day", type: "date" }, () => pick(["0001-01-01", "9999-12-31", "1969-12-31", "2024-02-29", "2026-12-27", "2026-12-28"])],
        [
          { name: "moment", type: "date", time: true },
          () => pick(["2026-12-27T00:00:00Z", "2026-12-27T23:59:59Z", "1970-01-01T00:00:00Z"]),
        ],
        [{ name: "done", type: "boolean" }, () => random() < 0.5],
        [{ name: "stage", type: "select", options: ["10", "9", "Ä", "a"] }, () => pick(["10", "9", "Ä", "a"])],
        [{ name: "partner", type: "reference", table: "partners" }, () => pick([1, 2, 3])],
        [{ name: "owner", type: "person" }, () => pick([`account:${anna.id}`, `account:${ben.id}`])],
      ];
      const ofSum: Field[] = [
        { name: "total", type: "refsum", table: "parts", ref: "item", of: "amount" },
        { name: "twice", type: "decimal", scale: 0, formula: { op: "add", args: [{ ref: "total" }, { ref: "total" }] } },
        // past 2^63 on the way for large totals: SQLite goes on with a fraction, or the value is empty
        {
          name: "share",
          type: "decimal",
          scale: 0,
          formula: { op: "div", args: [{ op: "mul", args: [{ ref: "total" }, { const: "1000" }] }, { const: "999999999999999" }] },
        },
      ];
      const { engine, page, readAll } = await baseWith(
        [
          table("partners", [{ name: "name", type: "text" }]),
          table("items", [...kinds.map(([field]) => field), ...ofSum]),
          table("parts", [
            { name: "item", type: "reference", table: "items" },
            { name: "amount", type: "integer" },
          ]),
        ],
        {
          partners: [{ name: "Mia" }, { name: "Tom" }, { name: "Mia" }],
          items: Array.from({ length: 30 }, () =>
            Object.fromEntries(kinds.map(([field, value]) => [field.name, random() < 0.15 ? null : value()])),
          ),
        },
      );
      await insertAll(
        engine,
        "parts",
        Array.from({ length: 30 }, (_, i) =>
          Array.from({ length: Math.floor(random() * 4) }, () => ({
            item: i + 1,
            amount: pick([MAX, -MAX, 1, 2, 7_000_000_000_000_001, whole(MAX)()]),
          })),
        ).flat(),
      );
      const [types] = await engine.store.query(
        `SELECT json_group_array(DISTINCT typeof(share)) AS share FROM (${engine.selectSql("items")})`,
      );
      expect(JSON.parse(String(types!.share)).sort()).toEqual(["integer", "null", "real"]);
      const own = ["id", "revision", "created_at", "updated_at", "created_by", "updated_by"];
      for (const field of [...own, ...kinds.map(([kind]) => kind.name), ...ofSum.map(({ name }) => name)])
        for (const direction of ["asc", "desc"]) {
          const input = { table: "items", sort: { field, direction } };
          const once = (await page({ ...input, limit: 200 })).rows.map((row) => Number(row.id));
          expect(new Set(once).size).toBe(30);
          for (const limit of ofSum.some(({ name }) => name === field) ? [1, 4] : [4])
            expect({ field, direction, limit, ids: (await readAll({ ...input, limit })).ids }).toEqual({
              field,
              direction,
              limit,
              ids: once,
            });
        }
    },
    60_000,
  );

  listTest("a page that would begin with the record its cursor names is an error, not a circle", async () => {
    const { engine, page, call } = await baseWith([table("items", ITEM)], { items: [{ title: "A" }, { title: "B" }, { title: "C" }] });
    const input = { table: "items", limit: 2, sort: { field: "title", direction: "asc" } };
    const first = await page(input);
    if (!first.page.hasMore) throw new Error("the first page is the last");
    // the database answers the next page as if the cursor had named a place in front of its own record: it starts over
    const store = Object.getPrototypeOf(engine.store);
    const query: GridsBase["store"]["query"] = store.query;
    const statements = spyOn(store, "query").mockImplementation(function (this: GridsBase["store"], text: string, params) {
      const over = text.startsWith("WITH b AS") ? text.replace(/ FROM f WHERE .* ORDER BY /, " FROM f ORDER BY ") : text;
      return query.call(this, over, over === text ? params : params!.slice(-3));
    } as typeof query);
    const second = await call({ ...input, cursor: first.page.nextCursor }).finally(() => statements.mockRestore());
    expect(refusal(second)).toBe("CURSOR_REPEATS");
    expect(refusal(await call({ ...input, cursor: first.page.nextCursor }))).toBe("OK");
  });

  listTest(
    "records written, changed and deleted between two pages neither repeat nor hide one that stays, in both directions",
    async () => {
      for (const sort of [undefined, { field: "id", direction: "asc" }, ...SORTS.slice(4)]) {
        const { engine, page, readAll } = await baseWith([table("items", ITEM)], {
          items: Array.from({ length: 12 }, (_, i) => ({ title: `T${i % 4}`, amount: i % 3 })),
        });
        const input = { table: "items", ...(sort ? { sort } : {}), limit: 4 };
        const order = (await page({ ...input, limit: 200 })).rows;
        const at = (n: number) => Number(order[n]!.id);
        const added: number[] = [];
        const { ids } = await readAll(input, async () => {
          // before and behind the place, at its own value, and the record the place names itself
          for (const n of [0, 3, 11])
            added.push(await engine.insert(writer, "items", { title: order[n]!.title, amount: order[n]!.amount }));
          await engine.delete(writer, "items", at(1));
          await engine.delete(writer, "items", at(3));
          await engine.delete(writer, "items", at(7));
          await engine.update(writer, "items", at(2), { note: "read already" });
          await engine.update(writer, "items", at(8), { note: "not read yet" });
        });
        expect(new Set(ids).size).toBe(ids.length);
        const stayed = order.map((row) => Number(row.id)).filter((id) => id !== at(7));
        expect({ sort, ids: ids.filter((id) => !added.includes(id)) }).toEqual({ sort, ids: stayed });
      }
    },
  );

  listTest("filters and a search go on, and the counts stay those of the first page", async () => {
    const { engine, page, readAll } = await baseWith([table("items", ITEM, { search: ["title"] })], {
      items: Array.from({ length: 15 }, (_, i) => ({ title: i % 2 ? `Blue lamp ${i}` : `Red chair ${i}`, amount: i })),
    });
    const query = {
      table: "items",
      search: "lamp",
      filters: [{ field: "amount", min: 3 }],
      sort: { field: "title", direction: "asc" },
      limit: 2,
    };
    const first = await page(query);
    if (!first.page.hasMore) throw new Error("the first page is the last");
    expect([first.matching, first.total]).toEqual([6, 15]);
    await engine.insert(writer, "items", { title: "Blue lamp 99", amount: 99 });
    const second = await page({ ...query, cursor: first.page.nextCursor });
    expect([second.matching, second.total]).toEqual([6, 15]);
    expect((await readAll(query)).ids).toHaveLength(7);
  });

  listTest("a page ends early when it would be too large, with its people and titles, and says where to go on", async () => {
    const { page, call, readAll } = await baseWith(
      [
        table("customers", [{ name: "name", type: "text" }]),
        table("orders", [
          { name: "text", type: "longtext" },
          { name: "customer", type: "reference", table: "customers" },
          { name: "owner", type: "person" },
        ]),
      ],
      {
        customers: Array.from({ length: 60 }, (_, i) => ({ name: `${i} ${"<é".repeat(240)}` })),
        orders: Array.from({ length: 60 }, (_, i) => ({
          text: `"${"x\n<".repeat(1500)}${i}`,
          customer: i + 1,
          owner: `account:${testUuid()}`,
        })),
      },
    );
    const first = await page({ table: "orders", limit: 200 });
    expect(first.rows.length).toBeGreaterThan(20);
    expect(first.rows.length).toBeLessThan(60);
    expect(first.page.hasMore).toBe(true);
    // the page is as full as it can be, and it names everyone and everything its records name, and no one else
    const each = Buffer.byteLength(JSON.stringify(first)) / first.rows.length;
    expect(Buffer.byteLength(JSON.stringify(first)) + 2 * each).toBeGreaterThan(CAPABILITY_MAX_RESULT_BYTES);
    expect(Object.keys(first.titles.customer!).sort()).toEqual(first.rows.map((row) => String(row.customer)).sort());
    expect(Object.keys(first.people).sort()).toEqual([`account:${anna.id}`, ...first.rows.map((row) => String(row.owner))].sort());
    const { ids, calls } = await readAll({ table: "orders", limit: 200 });
    expect(ids).toEqual(Array.from({ length: 60 }, (_, i) => 60 - i));
    expect(calls).toBeLessThan(5);
    // A caller of offset counts in whole pages: it gets the whole page, for the platform to refuse, and never a part of it.
    const old = await call({ table: "orders", limit: 50 });
    expect(old.ok && [old.data.data.rows.length, Buffer.byteLength(JSON.stringify(old.data)) > CAPABILITY_MAX_RESULT_BYTES]).toEqual([
      50,
      true,
    ]);
  });

  listTest("one record that is too large alone is named, and the page after it goes on behind it", async () => {
    const huge = "x".repeat(300_000);
    const { page, readAll } = await baseWith([table("items", ITEM)], {
      items: [{ title: "a", note: huge }, { title: "b" }, { title: "c", note: huge }, { title: "d", note: huge }, { title: "e" }],
    });
    for (const sort of [undefined, { field: "title", direction: "asc" }, { field: "note", direction: "desc" }]) {
      const { ids, tooLarge } = await readAll({ table: "items", limit: 200, ...(sort ? { sort } : {}) });
      expect([ids.toSorted(), tooLarge.toSorted()]).toEqual([
        [2, 5],
        ["1", "3", "4"],
      ]);
    }
    const first = await page({ table: "items", limit: 200, sort: { field: "id", direction: "asc" } });
    expect([first.rows, first.tooLarge, first.page.hasMore]).toEqual([[], "1", true]);
    // the last record of a table ends the reading, too large or not
    const only = await page({ table: "items", limit: 200, filters: [{ field: "id", in: [1] }] });
    expect([only.rows, only.tooLarge, only.page]).toEqual([[], "1", { hasMore: false }]);
    // it can be small enough for the base and too large only with the envelope
    const { readAll: readBorder } = await baseWith([table("items", ITEM)], { items: [{ note: "x".repeat(260_900) }, { title: "b" }] });
    expect(await readBorder({ table: "items", limit: 200 })).toMatchObject({ ids: [2], tooLarge: ["1"] });
  });

  listTest("a mark continues only the list it came from", async () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({ title: `T${i}`, amount: i }));
    const tables = [table("items", ITEM, { search: ["title"] }), table("others", ITEM, { search: ["title"] })];
    const { call, page, reshape } = await baseWith(tables, { items: rows, others: rows });
    const other = await baseWith(tables, { items: rows });
    const query = { table: "items", filters: [{ field: "amount", min: 1 }], sort: { field: "amount", direction: "asc" }, limit: 2 };
    const first = await page(query);
    if (!first.page.hasMore) throw new Error("the first page is the last");
    const cursor = first.page.nextCursor;
    expect(refusal(await call({ ...query, cursor }))).toBe("OK");
    expect(refusal(await call({ ...query, limit: 200, cursor }))).toBe("OK");

    const [body, signed] = cursor.split(".") as [string, string];
    const moved = JSON.parse(Buffer.from(body, "base64url").toString());
    moved[2] += 1;
    const strangers = {
      table: { ...query, table: "others", cursor },
      filter: { ...query, filters: [{ field: "amount", min: 2 }], cursor },
      "no filter": { ...query, filters: [], cursor },
      search: { ...query, search: "T1", cursor },
      order: { ...query, sort: { field: "title", direction: "asc" }, cursor },
      direction: { ...query, sort: { field: "amount", direction: "desc" }, cursor },
      "default order": { table: query.table, filters: query.filters, limit: 2, cursor },
      "made up": { ...query, cursor: "abc" },
      "a number": { ...query, cursor: "2" },
      "another place": { ...query, cursor: `${Buffer.from(JSON.stringify(moved)).toString("base64url")}.${signed}` },
      "without its signature": { ...query, cursor: body },
      "cut off": { ...query, cursor: cursor.slice(0, -2) },
      longer: { ...query, cursor: `${cursor}.x` },
    };
    for (const [name, input] of Object.entries(strangers)) expect(`${name}: ${refusal(await call(input))}`).toBe(`${name}: INVALID_CURSOR`);
    expect(refusal(await other.call({ ...query, cursor }))).toBe("INVALID_CURSOR");
    expect(refusal(await call({ ...query, cursor, offset: 2 }))).toBe("BAD_INPUT");
    expect(refusal(await call({ table: "items", limit: 51, offset: 1 }))).toBe("BAD_INPUT");
    expect(list.input.safeParse({ table: "items", limit: 201 }).success).toBe(false);

    // a new table under the old name is another table
    await reshape([tables[1]!]);
    await reshape(tables);
    expect(refusal(await call(query))).toBe("OK");
    expect(refusal(await call({ ...query, cursor }))).toBe("INVALID_CURSOR");
  });

  listTest("every page checks the access of its caller", async () => {
    const rows = Array.from({ length: 4 }, (_, i) => ({ title: `T${i}` }));
    const mine = await baseWith([table("items", ITEM)], { items: rows });
    const shared = await baseWith([table("items", ITEM)], { items: rows });
    const granted = await grantBaseAccess({
      baseId: shared.id,
      principal: { type: "user", userId: ben.id },
      permission: "read",
      caller: caller(anna),
    });
    if (!granted.ok) throw new Error(granted.error.message);
    const cursorOf = async (base: typeof mine) => {
      const first = await base.page({ table: "items", limit: 2 });
      return first.page.hasMore ? first.page.nextCursor : "";
    };
    expect(refusal(await shared.call({ table: "items", limit: 2, cursor: await cursorOf(shared) }, ben))).toBe("OK");
    // a mark from someone who may read the base opens nothing for someone who may not
    expect(refusal(await mine.call({ table: "items", limit: 2, cursor: await cursorOf(mine) }, ben))).toBe("NOT_FOUND");
    expect(refusal(await shared.call({ table: "items", limit: 2, cursor: await cursorOf(mine) }, ben))).toBe("INVALID_CURSOR");
  });

  listTest("a referenced record without a title is named by its ID, and the page stays readable", async () => {
    const { page } = await baseWith(
      [
        table("customers", [{ name: "name", type: "text" }]),
        table("orders", [{ name: "customer", type: "reference", table: "customers" }]),
      ],
      { customers: [{ name: null }, { name: "Mia" }], orders: [{ customer: 1 }, { customer: 2 }, { customer: null }] },
    );
    expect((await page({ table: "orders" })).titles).toEqual({ customer: { "2": "Mia" } });
  });

  listTest("tables with the deepest formulas, many references, finalising and reversals fit rsql's limits for a statement", async () => {
    const deep = (depth: number): Formula => (depth === 1 ? { ref: "a" } : { op: "div", args: [deep(depth - 1), { ref: "b" }] });
    const sums = table("sums", [
      { name: "title", type: "text" },
      { name: "customer", type: "reference", table: "customers" },
      { name: "a", type: "decimal", scale: 0 },
      { name: "b", type: "decimal", scale: 0 },
      { name: "x", type: "decimal", scale: 2, rounding: "half-even", formula: deep(8) },
    ]);
    const links = Array.from({ length: 40 }, (_, i) => `link_${i}`);
    const linked = table(
      "linked",
      links.map((name) => ({ name, type: "reference", table: "customers" })),
    );
    const { page } = await baseWith(
      [table("customers", [{ name: "name", type: "text" }]), { ...sums, rules: { search: ["title"] } }, linked],
      {
        customers: [{ name: "Mia" }],
        linked: [Object.fromEntries(links.map((name) => [name, 1]))],
        sums: [7, 8, 9].map((a) => ({ title: "One", customer: 1, a, b: 2 })),
      },
    );
    const refused: string[] = [];
    const attempt = async (name: string, read: () => Promise<unknown>) => {
      await read().catch((error) => refused.push(`${name}: ${error}`));
    };
    const narrow = { search: "One", filters: [{ field: "x", min: 0 }] };
    for (const query of [{}, narrow, { sort: { field: "x", direction: "asc" } }, { ...narrow, sort: { field: "x", direction: "desc" } }])
      await attempt(JSON.stringify(query), async () => {
        const first = await page({ table: "sums", limit: 2, ...query });
        if (!first.page.hasMore) throw new Error("the first page is the last");
        const last = await page({ table: "sums", limit: 2, ...query, cursor: first.page.nextCursor });
        expect([first.rows.length, last.rows.length, last.titles]).toEqual([2, 1, { customer: { "1": "Mia" } }]);
      });
    await attempt("linked", async () => {
      const { titles } = await page({ table: "linked", limit: 200 });
      expect(titles).toEqual(Object.fromEntries(links.map((name) => [name, { "1": "Mia" }])));
    });
    const invoices = await baseWith(invoicesSchema.tables);
    for (const { name } of invoicesSchema.tables) await attempt(name, () => invoices.page({ table: name, limit: 200 }));
    expect(refused).toEqual([]);
  });

  listTest("a page by the default order seeks its place instead of reading from the front", async () => {
    const { engine, page } = await baseWith([table("items", ITEM)], {
      items: Array.from({ length: 30 }, (_, i) => ({ title: `T${i}`, amount: i })),
    });
    for (const sort of [undefined, { field: "updated_at", direction: "asc" }]) {
      const query = { table: "items", limit: 5, ...(sort ? { sort } : {}) };
      const first = await page(query);
      if (!first.page.hasMore) throw new Error("the first page is the last");
      // the capability opens an engine of its own, so the statement is taken where every store sends it
      const statements = spyOn(Object.getPrototypeOf(engine.store), "query");
      await page({ ...query, cursor: first.page.nextCursor });
      const [statement, params] = statements.mock.calls.find(([text]) => String(text).startsWith("WITH b AS")) as [string, string[]];
      statements.mockRestore();
      // rsql's SELECT-only read route refuses EXPLAIN; its transaction query mode returns the plan
      const [explained] = await engine.store.transaction([{ sql: `EXPLAIN QUERY PLAN ${statement}`, params, mode: "query" }]);
      const plan = explained!.data!.map((row) => String(row.detail));
      expect(plan.join("\n")).toMatch(
        sort ? /SEARCH r USING INDEX grids_items_updated_at/ : /SEARCH r USING INTEGER PRIMARY KEY \(rowid[<>]\?\)/,
      );
      expect(plan.filter((line) => /^SCAN (r|items)\b/.test(line))).toEqual([]);
    }
  });

  listTest(
    "the documented loop reads a whole table and ends, as it stands in each place",
    async () => {
      const docs = resolve(import.meta.dir, "../../../..");
      const places = [
        "docs/apps-content/en/grids/automation.md",
        "docs/docs/en/platform/code-sdk.md",
        "services/assistant/src/skills/code-authoring/references/data.md",
      ];
      const loops = await Promise.all(
        places.map(async (place) => {
          const text = await Bun.file(join(docs, place)).text();
          return text.split("## Read a whole Grids table")[1]?.match(/```ts\n([\s\S]*?)```/)?.[1];
        }),
      );
      expect(new Set(loops).size).toBe(1);
      const compilerOf = dirname(Bun.resolveSync("typescript/package.json", import.meta.dir));
      const host: CodeCheckHost = {
        isolate,
        compiler: join(
          dirname(Bun.resolveSync(`@typescript/typescript-${process.platform}-${process.arch}/package.json`, compilerOf)),
          "lib/tsc",
        ),
        worker: resolve(docs, "../../packages/cloud/scripts/code-check-worker.ts"),
        bun: process.execPath,
      };
      const sdk = generateCodeSdk([compileCapabilityManifest("grids", gridsCapabilities)], { mode: "personal" });
      const result = await checkCode({ files: { "code.ts": loops[0]! }, entry: "code.ts", sdk, aiOperations: [] }, host);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));

      const { page } = await baseWith([table("orders", ITEM)], {
        orders: Array.from({ length: 45 }, (_, i) => ({ title: `Order ${i}`, note: "x".repeat(12_000) })),
      });
      const { id } = await baseWith([table("orders", ITEM)], {
        orders: [{ title: "small" }, { title: "huge", note: "x".repeat(300_000) }],
      });
      const Call = z.object({ call: z.object({ input: z.record(z.string(), z.unknown()) }) });
      const output = spyOn(console, "log").mockImplementation(() => {});
      try {
        let calls = 0;
        let runs = 0;
        // every run of a script loads it anew
        const run = async (read: (input: Input) => Promise<unknown>) => {
          const module: Record<string, (input: unknown, bridge: unknown) => Promise<unknown>> = await import(
            `data:text/javascript;base64,${Buffer.from(`${result.bundle}\n// run ${++runs}`).toString("base64")}`
          );
          return module["count-orders"]!(null, {
            call: async (operation: string, body: unknown) => {
              expect(operation).toBe("grids.records.list");
              calls++;
              return read(Call.parse(body).call.input as Input);
            },
          });
        };
        await run(async (input) => {
          const { page: position, ...data } = await page(input);
          return { data, page: position };
        });
        expect(calls).toBeGreaterThan(1);
        expect(output.mock.calls.flat().join(" ")).toContain("45");
        // one record that cannot be read stops the script instead of leaving a gap
        const failed = run(async (input) => {
          const read = await list.run(list.input.parse(input), contextOf(anna, id));
          if (!read.ok) throw new Error(read.error.message);
          return read.data;
        });
        await expect(failed).rejects.toThrow("Record 2 is too large");
      } finally {
        output.mockRestore();
      }
    },
    60_000,
  );
});
