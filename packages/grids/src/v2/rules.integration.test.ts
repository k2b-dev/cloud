import { afterAll, beforeAll, describe, expect, setSystemTime } from "bun:test";
import { sql } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { clearIdentityKeyCachesForTest, createIdentityPublicRoutes } from "@k2b/cloud/services/identity";
import { invalidateIdentityRuntimeConfig } from "@k2b/cloud/services/identity/runtime-config";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { ok, type Result } from "@k2b/stdlib";
import { Hono } from "hono";
import { generateSpecs } from "hono-openapi";
import { z } from "zod";
import { withAdminOAuth } from "../../../../scripts/fixtures/admin-oauth";
import { uniqueCallerAddress } from "../../../../scripts/fixtures/caller-address";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import v2BasesApi from "../api/v2-bases";
import { gridsCapabilities } from "../capabilities";
import type { Table, TableRules } from "../engine/model";
import { STORED_TABLE_FIELDS_MAX, TABLE_FIELDS_MAX } from "../engine/schema";
import { applySchema, schemaVersions } from "../engine/schema-change";
import { type BaseCaller, grantBaseAccess } from "./access";
import { createBase, deleteBase, openEngine } from "./bases";
import { createRecord, getRecord, updateRecord } from "./records";
import { fieldsOfTable } from "./schema-map";
import { changeRules, previewRules, tableConfig, tableRules } from "./tables";
import { installSchemaHoldGuard } from "./trash-contracts";

const rulesTest = testFor("database", "nats", "valkey", "rsql");
const must = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
const status = (result: Result<unknown>) => (result.ok ? 200 : result.error.status);
const person = (name: string): BaseCaller => {
  const id = crypto.randomUUID();
  const user: User = {
    id,
    uid: `rules-${id}`,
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
  return { actor: { kind: "user", user }, accessSubject: { type: "user", userId: id } };
};
const entries: Table = {
  name: "entries",
  label: "Entries",
  rules: {},
  fields: [
    { name: "amount", type: "integer" },
    { name: "title", type: "text" },
  ],
};
const positive: TableRules = {
  checks: [{ name: "positive", message: "Amount must be positive.", when: { op: "gt", args: [{ ref: "amount" }, { const: "0" }] } }],
};
const router = new Hono().route("/api/grids/v2/bases", v2BasesApi);
// Select the final database before the identity authority loads its signing keys.
const database = testInfra.database && testInfra.nats && testInfra.rsql ? await useMigratedDatabase("grids_v2_rules") : undefined;

describe("Grids v2 table rules", () => {
  const manager = person("Mia"),
    reader = person("Ben"),
    writer = person("Tom"),
    outsider = person("Lia");
  const bases: string[] = [];
  beforeAll(async () => {
    if (!testInfra.database || !testInfra.nats || !testInfra.rsql) return;
    setSystemTime(new Date("2026-12-03T12:00:00Z"));
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    createAppEventTestHarness("grids", gridsCapabilities);
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await writeKey("grids.v2_preview", true);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets", "grids.v2_preview"]);
    for (const caller of [manager, reader, writer, outsider]) {
      if (caller.actor.kind !== "user") throw new Error("fixture is a person");
      const { user } = caller.actor;
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, given_name, sn)
        VALUES (${user.id}::uuid, ${user.uid}, 'local', 'user', ${user.displayName}, ${user.givenname}, ${user.sn})`;
    }
  }, 120_000);
  afterAll(async () => {
    if (!testInfra.database || !testInfra.nats || !testInfra.rsql) return;
    for (const id of bases) await deleteBase(id, manager);
    clearProcessApplicationId();
    await database?.drop();
    setSystemTime();
  }, 120_000);
  const base = async () => {
    const made = must(await createBase({ name: "Rules" }, manager));
    bases.push(made.id);
    await applySchema(
      must(await openEngine(made.id)),
      { id: "account:fixture" },
      { version: 1, tables: [entries] },
      { expectVersion: 1, backupName: "v2" },
    );
    for (const [caller, permission] of [
      [reader, "read"],
      [writer, "write"],
    ] as const) {
      if (caller.accessSubject.type !== "user") throw new Error("fixture is a person");
      must(
        await grantBaseAccess({
          baseId: made.id,
          principal: { type: "user", userId: caller.accessSubject.userId },
          permission,
          caller: manager,
        }),
      );
    }
    return made.id;
  };
  const bookingFields = async (id: string) => {
    const engine = must(await openEngine(id));
    await applySchema(
      engine,
      { id: "account:fixture" },
      {
        ...engine.schema,
        tables: [
          { name: "resources", label: "Resources", fields: [], rules: {} },
          {
            ...entries,
            fields: [
              ...entries.fields,
              { name: "resource", type: "reference", table: "resources" },
              { name: "start", type: "date", time: true },
              { name: "end", type: "date", time: true },
            ],
          },
        ],
      },
      { expectVersion: 2, backupName: "booking_fields" },
    );
    return Number(must(await createRecord(id, "resources", {}, manager)).record.id);
  };
  const noOverlap: TableRules = {
    noOverlap: [
      {
        name: "resource_time",
        reference: "resource",
        start: "start",
        end: "end",
        when: { op: "empty", ref: "title" },
        message: "Choose a free interval with the end after its start.",
      },
    ],
  };

  rulesTest("combined rules retain their count, overlap message and existing record write budget", async () => {
    const id = await base(),
      resource = await bookingFields(id);
    const values = { resource, amount: 1, start: "2026-12-01T10:00:00Z", end: "2026-12-01T12:00:00Z" };
    const first = must(await createRecord(id, "entries", values, writer)).record;
    const meter = await meterSql();
    try {
      const before = await meter.during(async () => {
        must(await createRecord(id, "entries", { ...values, start: "2026-12-01T13:00:00Z", end: "2026-12-01T14:00:00Z" }, writer));
      });
      expect(before).toHaveLength(1);
      const combined: TableRules = {
        ...positive,
        ...noOverlap,
        unique: [{ name: "title_amount", fields: ["title", "amount"], message: "Distinct title and amount." }],
      };
      must(await changeRules(id, "entries", { version: 3, rules: combined }, manager));
      expect(must(await tableConfig(id, "entries", manager)).rules).toBe(3);
      const after = await meter.during(async () => {
        must(await createRecord(id, "entries", { ...values, start: "2026-12-01T14:00:00Z", end: "2026-12-01T15:00:00Z" }, writer));
      });
      expect(after).toEqual(before);
      const refused = await createRecord(id, "entries", values, writer);
      expect(refused.ok ? refused : refused.error).toMatchObject({
        code: "OVERLAP",
        status: 400,
        message: noOverlap.noOverlap![0]!.message,
        details: { rule: "resource_time", fields: ["resource", "start", "end"] },
      });
      expect(must(await getRecord(id, "entries", String(first.id), reader)).record).toEqual(first);
    } finally {
      await meter.close();
    }
  });

  rulesTest("Read reveals rules, only Manage can preview or save, and missing targets stay hidden", async () => {
    const id = await base();
    const change = { version: 2, rules: positive };
    expect(must(await tableRules(id, "entries", reader))).toEqual({ id: "entries", schemaVersion: 2, rules: {} });
    for (const caller of [reader, writer, outsider]) {
      const expected = caller === outsider ? 404 : 403;
      expect(status(await previewRules(id, "entries", change, caller))).toBe(expected);
      expect(status(await changeRules(id, "entries", change, caller))).toBe(expected);
    }
    expect(status(await tableRules(id, "entries", outsider))).toBe(404);
    expect(status(await tableRules(id, "missing", manager))).toBe(404);
    expect(status(await previewRules(id, "missing", change, manager))).toBe(404);
    expect(status(await changeRules(id, "missing", change, manager))).toBe(404);
    expect(must(await tableRules(id, "entries", manager)).schemaVersion).toBe(2);
  });

  rulesTest("a schema version installs rules on service, engine and SQL writes without changing existing records", async () => {
    const id = await base();
    const record = must(await createRecord(id, "entries", { amount: 2, title: "Kept" }, writer)).record;
    const change = { version: 2, rules: positive };
    const preview = must(await previewRules(id, "entries", change, manager));
    expect(preview).toMatchObject({ version: 3, destructive: false, violations: [] });
    expect(must(await tableRules(id, "entries", manager)).schemaVersion).toBe(2);
    expect(must(await changeRules(id, "entries", change, manager))).toEqual({ id: "entries", schemaVersion: 3, rules: positive });
    expect(must(await getRecord(id, "entries", String(record.id), reader)).record).toEqual(record);
    for (const result of [
      await createRecord(id, "entries", { amount: -1 }, writer),
      await updateRecord(id, "entries", String(record.id), { revision: 0, values: { amount: -1 } }, writer),
    ]) {
      expect(result.ok ? result : result.error).toMatchObject({
        code: "CHECK",
        status: 400,
        message: "Amount must be positive.",
        details: { rule: "positive", fields: ["amount"] },
      });
    }
    const engine = must(await openEngine(id));
    await expect(engine.insert({ id: "account:fixture" }, "entries", { amount: -1 })).rejects.toMatchObject({ code: "check" });
    await expect(
      engine.tx({ id: "account:fixture" }, [{ sql: "UPDATE entries SET amount = -1 WHERE id = ?", params: [Number(record.id)] }]),
    ).rejects.toMatchObject({ code: "check" });
    expect((await schemaVersions(engine))[0]!.steps).toEqual([{ kind: "edit_rules", table: "entries" }]);
    expect(status(await changeRules(id, "entries", change, manager))).toBe(409);
    expect(status(await previewRules(id, "entries", change, manager))).toBe(409);
  });

  rulesTest("an empty configured rule message falls back to a visible refusal", async () => {
    const id = await base();
    must(
      await changeRules(
        id,
        "entries",
        { version: 2, rules: { checks: positive.checks?.map((rule) => ({ ...rule, message: "" })) } },
        manager,
      ),
    );
    const result = await createRecord(id, "entries", { amount: -1 }, writer);
    expect(result.ok ? result : result.error).toMatchObject({
      code: "CHECK",
      status: 400,
      message: expect.stringMatching(/\S/),
      details: { rule: "positive", fields: ["amount"] },
    });
  });

  rulesTest("compound and conditional uniqueness return named refusals with the unchanged record write budget", async () => {
    const id = await base();
    const rules: TableRules = {
      unique: [
        {
          name: "positive_title",
          fields: ["title"],
          when: { op: "gt", args: [{ ref: "amount" }, { const: "0" }] },
          message: "Only one positive entry per title.",
        },
      ],
    };
    const meter = await meterSql();
    try {
      const before = await meter.during(async () => {
        must(await createRecord(id, "entries", { amount: 1, title: "First" }, writer));
      });
      must(await changeRules(id, "entries", { version: 2, rules }, manager));
      const after = await meter.during(async () => {
        must(await createRecord(id, "entries", { amount: 1, title: "Second" }, writer));
      });
      expect(before).toHaveLength(1);
      expect(after).toEqual(before);
      expect(after).toHaveLength(1);
      const result = await createRecord(id, "entries", { amount: 2, title: "First" }, writer);
      expect(result.ok ? result : result.error).toMatchObject({
        code: "UNIQUE",
        status: 400,
        message: "Only one positive entry per title.",
        details: { rule: "positive_title", fields: ["title"] },
      });
      must(await createRecord(id, "entries", { amount: 0, title: "First" }, writer));
      expect(
        must(
          await previewRules(
            id,
            "entries",
            { version: 3, rules: { unique: [{ name: "title_amount", fields: ["title", "amount"], message: "Keep distinct pairs." }] } },
            manager,
          ),
        ).duplicates,
      ).toEqual([]);
    } finally {
      await meter.close();
    }
  });

  rulesTest("preview reports failing IDs and a rejected save leaves schema, records and history unchanged", async () => {
    const id = await base();
    const record = must(await createRecord(id, "entries", { amount: -1 }, writer)).record;
    const before = must(await openEngine(id));
    const history = await before.audit("entries", Number(record.id));
    const change = { version: 2, rules: positive };
    expect(must(await previewRules(id, "entries", change, manager)).violations).toEqual([
      { table: "entries", rows: 1, ids: [Number(record.id)] },
    ]);
    const saved = await changeRules(id, "entries", change, manager);
    expect(!saved.ok && saved.error.code).toBe("SCHEMA_SCHEMA_ROWS");
    expect(must(await tableRules(id, "entries", manager))).toEqual({ id: "entries", schemaVersion: 2, rules: {} });
    expect(await before.audit("entries", Number(record.id))).toEqual(history);
    expect(must(await getRecord(id, "entries", String(record.id), reader)).record).toEqual(record);
  });

  rulesTest("rule services refuse reference sums and read-time fields with a visible field identifier", async () => {
    const id = await base();
    const engine = must(await openEngine(id));
    await applySchema(
      engine,
      { id: "account:fixture" },
      {
        version: 2,
        tables: [
          ...engine.schema.tables,
          {
            ...entries,
            name: "totals",
            fields: [
              ...entries.fields,
              { name: "total", type: "refsum", table: "children", ref: "entry", of: "amount" },
              { name: "twice", type: "decimal", scale: 0, formula: { op: "mul", args: [{ ref: "total" }, { const: "2" }] } },
            ],
          },
          {
            name: "children",
            label: "Children",
            fields: [
              { name: "entry", type: "reference", table: "totals" },
              { name: "amount", type: "integer" },
            ],
            rules: {},
          },
        ],
      },
      { expectVersion: 2, backupName: "computed" },
    );
    for (const field of ["total", "twice"]) {
      const change: { version: number; rules: TableRules } = {
        version: 3,
        rules: {
          checks: [{ name: "positive", message: "Positive total.", when: { op: "gt", args: [{ ref: field }, { const: "0" }] } }],
        },
      };
      for (const result of [await previewRules(id, "totals", change, manager), await changeRules(id, "totals", change, manager)])
        expect(result.ok ? result : result.error).toMatchObject({
          code: "BAD_INPUT",
          status: 400,
          message: expect.stringContaining(field),
        });
    }
    expect(must(await tableRules(id, "totals", reader))).toEqual({ id: "totals", schemaVersion: 3, rules: {} });
    const record = must(await createRecord(id, "totals", { amount: 2 }, writer)).record;
    expect(record).toMatchObject({ total: 0, twice: 0 });
  });

  rulesTest("numbered legacy drafts appear in the rule preview, while record refusals retain field and row details", async () => {
    const id = await base();
    const table: Table = {
      ...entries,
      fields: [
        { name: "title", type: "text", required: true },
        { name: "number", type: "sequence", prefix: "N-", width: 4 },
        { name: "items", type: "list", maxItems: 3, fields: [{ name: "name", type: "text", required: true }] },
      ],
    };
    await applySchema(
      must(await openEngine(id)),
      { id: "account:fixture" },
      { version: 2, tables: [table] },
      {
        expectVersion: 2,
        backupName: "v3",
      },
    );
    const missing = await createRecord(id, "entries", {}, writer);
    expect(missing.ok ? missing : missing.error).toMatchObject({ code: "REQUIRED", details: { field: "title" } });
    const badRow = await createRecord(id, "entries", { title: "Invalid list", items: [{ name: "First" }, {}] }, writer);
    expect(badRow.ok ? badRow : badRow.error).toMatchObject({ code: "LIST_ITEMS", details: { field: "items", row: 2 } });
    const record = must(await createRecord(id, "entries", { title: "Legacy", number: "N-0042" }, writer)).record;
    const change = { version: 3, rules: { finalise: { sequenceField: "number" } } };
    expect(must(await previewRules(id, "entries", change, manager)).violations).toEqual([
      { table: "entries", rows: 1, ids: [Number(record.id)] },
    ]);
    const saved = await changeRules(id, "entries", change, manager);
    expect(saved.ok ? saved : saved.error).toMatchObject({ status: 409, code: "SCHEMA_SCHEMA_ROWS" });
    expect(must(await tableRules(id, "entries", manager)).schemaVersion).toBe(3);
  });

  rulesTest("reading and previewing rules each cost one warm Postgres permission statement", async () => {
    const id = await base();
    must(await tableRules(id, "entries", manager));
    const meter = await meterSql();
    try {
      expect(
        (
          await meter.during(async () => {
            must(await tableRules(id, "entries", reader));
          })
        ).length,
      ).toBe(1);
      expect(
        (
          await meter.during(async () => {
            must(await previewRules(id, "entries", { version: 2, rules: positive }, manager));
          })
        ).length,
      ).toBe(1);
    } finally {
      await meter.close();
    }
  });

  rulesTest("HTTP permits read-only OAuth previews for managers, validates rule trees and guards the preview switch", async () => {
    const id = await base();
    const specification = await generateSpecs(router);
    expect(specification.paths?.["/api/grids/v2/bases/{id}/tables/{table}/rules"]?.put?.responses?.["200"]).toBeDefined();
    const recordErrors = specification.paths?.["/api/grids/v2/bases/{id}/tables/{table}/records"]?.post?.responses?.["400"];
    expect(JSON.stringify(recordErrors)).toMatch(/"row":\{[^}]*"maximum":1000000/);
    // The test authority owns signing; Grids owns every request and its RSQL placement.
    clearProcessApplicationId();
    bindProcessApplicationId("core");
    // A previous file's preload authority may already have stopped in this shared test process.
    // This test owns its listener and binds every verifier to that listener for its full lifetime.
    const authority = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: createIdentityPublicRoutes().fetch });
    const origins = ["CLOUD_CORE_INTERNAL_ORIGIN", "CLOUD_IDENTITY_JWKS_ORIGIN", "CLOUD_OAUTH_JWKS_ORIGIN"] as const;
    const previous = origins.map((key) => process.env[key]);
    for (const key of origins) process.env[key] = authority.url.origin;
    // Core serves OAuth keys on its internal identity route, not the public OAuth path.
    delete process.env.CLOUD_OAUTH_JWKS_ORIGIN;
    clearIdentityKeyCachesForTest();
    invalidateIdentityRuntimeConfig();
    try {
      await withAdminOAuth(
        async ({ userId, readHeaders, writeHeaders }) => {
          clearProcessApplicationId();
          bindProcessApplicationId("grids");
          // The field-reduction request below has an effective retention guard.
          installSchemaHoldGuard(async () => ok());
          try {
            must(await grantBaseAccess({ baseId: id, principal: { type: "user", userId }, permission: "admin", caller: manager }));
            const call = (method: string, suffix: string, body?: unknown, headers = readHeaders) =>
              router.request(`/api/grids/v2/bases/${id}/tables/entries/rules${suffix}`, {
                method,
                headers: { ...headers, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
              });
            const change = { version: 2, rules: positive };
            expect((await call("GET", "")).status).toBe(200);
            expect((await call("POST", "/preview", change)).status).toBe(200);
            expect((await call("PUT", "", change)).status).toBe(403);
            for (const rules of [
              { checks: [{ name: "sql", sql: "1=1", message: "Unsafe." }] },
              { checks: [{ name: "field", when: { op: "empty", ref: "missing" }, message: "Missing." }] },
              { checks: [{ name: "draft", when: { op: "draft" }, message: "Draft." }] },
            ])
              expect((await call("POST", "/preview", { version: 2, rules })).status).toBe(400);
            const saved = await call("PUT", "", change, writeHeaders);
            expect(saved.status).toBe(200);
            expect(z.object({ schemaVersion: z.number() }).parse(await saved.json()).schemaVersion).toBe(3);
            const rejected = await router.request(`/api/grids/v2/bases/${id}/tables/entries/records`, {
              method: "POST",
              headers: { ...writeHeaders, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
              body: JSON.stringify({ values: { amount: -1 } }),
            });
            expect(rejected.status).toBe(400);
            expect(await rejected.json()).toMatchObject({
              code: "CHECK",
              message: "Amount must be positive.",
              details: { rule: "positive", fields: ["amount"] },
            });
            const fieldsRequest = (fields: unknown[], version: number) =>
              router.request(`/api/grids/v2/bases/${id}/tables/entries/fields`, {
                method: "PUT",
                headers: { ...writeHeaders, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
                body: JSON.stringify({ version, fields }),
              });
            const extras = Array.from({ length: STORED_TABLE_FIELDS_MAX - entries.fields.length }, (_, i) => ({
              name: `extra_${i}`,
              type: "integer" as const,
            }));
            const engine = must(await openEngine(id));
            const fields = [...fieldsOfTable(engine.schema, "entries"), ...extras.map((f) => ({ id: f.name, name: f.name, type: f.type }))];
            const growth = await fieldsRequest(fields.slice(0, TABLE_FIELDS_MAX + 1), 3);
            expect(growth.status).toBe(400);
            expect(await growth.json()).toMatchObject({
              code: "BAD_INPUT",
              message: expect.stringContaining(`at most ${TABLE_FIELDS_MAX}`),
            });
            const transport = await fieldsRequest([...fields, { id: "extra_last", name: "Extra last", type: "integer" }], 3);
            expect(transport.status).toBe(400);
            // A genuine stored 250-field table from before the growth limit, still within SQLite's physical budget.
            for (let at = 0; at < extras.length; at += 100)
              await engine.store.transaction(
                extras.slice(at, at + 100).map((f) => ({ sql: `ALTER TABLE entries ADD COLUMN "${f.name}" INTEGER` })),
              );
            const stored = {
              ...engine.schema,
              tables: engine.schema.tables.map((t) => (t.name === "entries" ? { ...t, fields: [...t.fields, ...extras] } : t)),
            };
            await engine.store.transaction([
              { sql: "UPDATE grids_meta SET value = ? WHERE key = 'schema'", params: [JSON.stringify(stored)] },
            ]);
            installSchemaHoldGuard();
            const unguarded = await fieldsRequest(fields.slice(0, -1), 3);
            expect(unguarded.status).toBe(503);
            expect(await unguarded.json()).toMatchObject({ code: "PURGE_GUARD_UNAVAILABLE" });
            installSchemaHoldGuard(async () => ok());
            const shrunk = await fieldsRequest(fields.slice(0, -1), 3);
            expect(shrunk.status).toBe(200);
            expect(z.object({ fields: z.array(z.unknown()) }).parse(await shrunk.json()).fields).toHaveLength(STORED_TABLE_FIELDS_MAX - 1);
            const uniqueBase = await base();
            must(await grantBaseAccess({ baseId: uniqueBase, principal: { type: "user", userId }, permission: "admin", caller: manager }));
            const uniqueCall = (method: string, suffix: string, body: unknown) =>
              router.request(`/api/grids/v2/bases/${uniqueBase}/tables/entries/${suffix}`, {
                method,
                headers: {
                  ...(suffix === "rules/preview" ? readHeaders : writeHeaders),
                  "content-type": "application/json",
                  "x-forwarded-for": uniqueCallerAddress(),
                },
                body: JSON.stringify(body),
              });
            const uniqueRules: TableRules = {
              unique: [
                {
                  name: "title_amount",
                  fields: ["title", "amount"],
                  when: { op: "not", arg: { op: "empty", ref: "title" } },
                  message: "This title and amount already exist.",
                },
              ],
            };
            expect((await uniqueCall("PUT", "rules", { version: 2, rules: uniqueRules })).status).toBe(200);
            expect((await uniqueCall("POST", "records", { values: { title: "Invoice", amount: 12 } })).status).toBe(200);
            const duplicate = await uniqueCall("POST", "records", { values: { title: "Invoice", amount: 12 } });
            expect(duplicate.status).toBe(400);
            expect(await duplicate.json()).toMatchObject({
              code: "UNIQUE",
              message: "This title and amount already exist.",
              details: { rule: "title_amount", fields: ["title", "amount"] },
            });
            const duplicatePreview = await uniqueCall("POST", "rules/preview", { version: 3, rules: uniqueRules });
            expect(duplicatePreview.status).toBe(200);
            expect(await duplicatePreview.json()).toMatchObject({ duplicates: [] });
            expect((await uniqueCall("POST", "records", { values: { title: "Other invoice", amount: 12 } })).status).toBe(200);
            const refusedUnique = await uniqueCall("PUT", "rules", {
              version: 3,
              rules: { unique: [{ name: "amount", fields: ["amount"], message: "Distinct amounts." }] },
            });
            expect(refusedUnique.status).toBe(409);
            expect(await refusedUnique.json()).toMatchObject({ code: "SCHEMA_UNIQUE" });
            const bookingBase = await base(),
              resource = await bookingFields(bookingBase);
            must(await grantBaseAccess({ baseId: bookingBase, principal: { type: "user", userId }, permission: "admin", caller: manager }));
            const bookingCall = (method: string, suffix: string, body: unknown) =>
              router.request(`/api/grids/v2/bases/${bookingBase}/tables/entries/${suffix}`, {
                method,
                headers: {
                  ...(suffix === "rules/preview" ? readHeaders : writeHeaders),
                  "content-type": "application/json",
                  "x-forwarded-for": uniqueCallerAddress(),
                },
                body: JSON.stringify(body),
              });
            expect((await bookingCall("PUT", "rules", { version: 3, rules: noOverlap })).status).toBe(200);
            const values = { resource, start: "2026-12-01T10:00:00Z", end: "2026-12-01T12:00:00Z" };
            expect((await bookingCall("POST", "records", { values })).status).toBe(200);
            const overlap = await bookingCall("POST", "records", { values });
            expect(overlap.status).toBe(400);
            expect(await overlap.json()).toMatchObject({
              code: "OVERLAP",
              message: noOverlap.noOverlap![0]!.message,
              details: { rule: "resource_time", fields: ["resource", "start", "end"] },
            });
            expect((await bookingCall("POST", "records", { values: { ...values, title: "Cancelled" } })).status).toBe(200);
            expect((await bookingCall("POST", "rules/preview", { version: 4, rules: noOverlap })).status).toBe(200);
            await writeKey("grids.v2_preview", false);
            await invalidateSettingsCache(["grids.v2_preview"]);
            try {
              expect((await call("GET", "")).status).toBe(404);
              expect((await call("POST", "/preview", change)).status).toBe(404);
              expect((await call("PUT", "", change, writeHeaders)).status).toBe(404);
            } finally {
              await writeKey("grids.v2_preview", true);
              await invalidateSettingsCache(["grids.v2_preview"]);
            }
          } finally {
            installSchemaHoldGuard();
            clearProcessApplicationId();
            bindProcessApplicationId("core");
          }
        },
        { admin: false },
      );
    } finally {
      await authority.stop(true);
      origins.forEach((key, index) => {
        if (previous[index] === undefined) delete process.env[key];
        else process.env[key] = previous[index];
      });
      invalidateIdentityRuntimeConfig();
      clearIdentityKeyCachesForTest();
      clearProcessApplicationId();
      bindProcessApplicationId("grids");
      setSystemTime(new Date("2026-12-03T12:00:00Z"));
    }
  });
});
