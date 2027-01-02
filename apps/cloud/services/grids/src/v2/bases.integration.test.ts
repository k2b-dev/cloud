import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn } from "bun:test";
import { sql } from "@k2b/cloud";
import { CodeProjectSourceSchema, type ServiceAccount, ServiceAccountSchema, type User } from "@k2b/cloud/contracts";
import type { LiveViewer } from "@k2b/cloud/events";
import { createAppEventTestHarness, createLiveEngine, createMemoryLiveTopic } from "@k2b/cloud/events/testing";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { connectRsql } from "@k2b/cloud/services/rsql";
import { get as settingsGet } from "@k2b/cloud/services/settings";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { fail, ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { generateSpecs } from "hono-openapi";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import {
  initializeTestPlatform,
  requireInfraUrl,
  testFor,
  testInfra,
  useMigratedDatabase,
} from "../../../../../../scripts/fixtures/test-infra";
import { gridsLiveChannels } from "../api/live-channels";
import v2BasesApi from "../api/v2-bases";
import { gridsCapabilities } from "../capabilities";
import { app } from "../config";
import { GridsBase } from "../engine/base";
import { anna as engineAnna, frozenClock } from "../engine/engine.test-fixture";
import type { BaseSchema, Field } from "../engine/model";
import { cursorOf, type PageCursor, type PageQuery } from "../engine/page";
import { applySchema, currentBackup, retire } from "../engine/schema-change";
import { GridsDbError } from "../engine/store";
import { activeTableIdentity } from "../engine/table-lifetimes";
import { TABLE_CONFIGS } from "../frontend/v2/_fixtures/werkstatt";
import type { Field as UiField } from "../frontend/v2/model";
import { testUuid } from "../integration-test-utils";
import { type BaseCaller, grantBaseAccess, listBaseAccess, listV2BaseManagers, revokeBaseAccess, updateBaseAccess } from "./access";
import { testCaller } from "./access.test-fixture";
import {
  baseStorage,
  cleanBaseBackups,
  createBase,
  deleteBase,
  getBase,
  listBases,
  openEngine,
  restoreBackup,
  sweepOrphanObjects,
  updateBase,
} from "./bases";
import { acknowledgeChanges, publishStoreChanges } from "./change-delivery";
import { CHANGE_BATCH, deliverChanges, startV2Changes, stopV2Changes, sweepPage } from "./changes";
import { clearTestObjects, configureTestObjects } from "./file-objects.test-fixture";
import { gridsLiveKey } from "./live";
import { people } from "./people";
import { attemptObject, GRIDS_RSQL_BUDGETS, PlatformHost } from "./platform-store";
import { createRecord, deleteRecord, getRecord, recordPage, recordTitles, updateRecord } from "./records";
import { retentionBackupHoldGuard } from "./retention-guard";
import { addTable, changeFields, previewFields, removeTable, renameTable, setGroups, tableConfig } from "./tables";
import { templateSummaries } from "./templates/summaries";
import { installPurgeGuard, installSchemaHoldGuard, type SchemaContentTarget } from "./trash-contracts";

const baseTest = testFor("database", "valkey", "rsql");
const attachmentTest = testFor("s3", "database", "valkey", "rsql");
/**
 * Postgres statements of one page of a table's records (`recordPage`), the first and each next one ("N weitere"): the
 * base and the caller's access to it. The records themselves come from rsql.
 */
const NEXT_PAGE_STATEMENTS = 2;
/** A base that never restored lives in generation 0, in the object named by its id. */
const firstPlacement = (id: string) => async () => ({ generation: 0, object: id });
const v2Router = new Hono().route("/api/grids/bases", v2BasesApi);

const person = (id: string, name: string): { user: User; caller: BaseCaller } => {
  const user: User = {
    id,
    uid: `v2-bases-${id}`,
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

describe("Grids v2 base directory", () => {
  const created: string[] = [];
  const anna = person(testUuid(), "Anna");
  const ben = person(testUuid(), "Ben");
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;

  // These existing schema cases model an available schema Hold guard.
  // The missing-guard case below explicitly unbinds it before destructive work.
  beforeEach(() => {
    installSchemaHoldGuard(async () => ok());
    installPurgeGuard(retentionBackupHoldGuard);
  });
  afterEach(() => {
    installSchemaHoldGuard();
    installPurgeGuard();
  });

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    database = await useMigratedDatabase("grids_v2_bases");
    await initializeTestPlatform("grids");
    installSchemaHoldGuard();
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    await configureTestObjects();
    createAppEventTestHarness("grids", gridsCapabilities);
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    for (const { user } of [anna, ben])
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, given_name, sn)
        VALUES (${user.id}::uuid, ${user.uid}, 'local', 'user', ${user.displayName}, ${user.givenname}, ${user.sn})`;
    // The first clone builds the migrated template of every app.
  }, 120_000);
  afterAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    for (const id of created) await deleteBase(id, anna.caller).catch(() => undefined);
    if (database) await clearTestObjects(created);
    clearProcessApplicationId();
    await database?.drop();
  });

  baseTest("unconfirmed FTS protection gives localized guidance, logs once and removes the failed directory entry", async () => {
    const create = spyOn(PlatformHost.prototype, "create").mockRejectedValue(
      new GridsDbError("RSQL did not confirm protection", "fts_protection_unavailable"),
    );
    const warning = spyOn(console, "warn");
    try {
      for (const [locale, message] of [
        [
          "de",
          "Die Base konnte nicht erstellt werden, weil der Datenbankserver den FTS-Speicherschutz nicht bestätigt. Bitte einen Administrator prüfen lassen, ob RSQL 1.3.0 oder neuer läuft.",
        ],
        [
          "en",
          "The base could not be created because the database server does not confirm FTS storage protection. Ask an administrator to check that RSQL 1.3.0 or later is running.",
        ],
      ] as const) {
        warning.mockClear();
        const name = `FTS refused ${locale}`;
        const result = await createBase({ name }, { ...anna.caller, locale });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toMatchObject({ status: 503, message });
        expect(warning).toHaveBeenCalledTimes(1);
        expect(warning).toHaveBeenCalledWith(
          "[grids:v2-create]",
          "Base creation requires RSQL FTS storage protection",
          expect.objectContaining({ code: "fts_protection_unavailable" }),
        );
        expect(await sql`SELECT id FROM grids.bases WHERE name = ${name}`).toHaveLength(0);
      }
    } finally {
      create.mockRestore();
      warning.mockRestore();
    }
  });

  baseTest("a new base is empty, its creator manages it, and nobody else sees it", async () => {
    const base = await createBase({ name: "  Werkstatt  " }, anna.caller);
    if (!base.ok) throw new Error(base.error.message);
    created.push(base.data.id);
    expect([base.data.name, base.data.permission, base.data.tables, base.data.schemaVersion]).toEqual(["Werkstatt", "admin", [], 1]);
    const mine = await listBases(anna.caller);
    expect(mine.ok && mine.data.some((b) => b.id === base.data.id)).toBe(true);
    const theirs = await listBases(ben.caller);
    expect(theirs.ok && theirs.data.some((b) => b.id === base.data.id)).toBe(false);
    const peek = await getBase(base.data.id, ben.caller);
    expect(peek.ok ? 200 : peek.error.status).toBe(404);
  });

  attachmentTest("storage sums published file headers once per hash without reading chunks or unfinished uploads", async () => {
    const made = await createBase({ name: "File sizes" }, anna.caller);
    if (!made.ok) throw new Error(made.error.message);
    created.push(made.data.id);
    const store = await new PlatformHost(async () => 1_048_576).open(made.data.id);
    const base = await GridsBase.open(store, frozenClock());
    const actor = { id: `account:${anna.user.id}` };
    const bytes = new Uint8Array([1, 2, 3]);
    const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    await base.stageFile(actor, { sha256, bytes, maxBytes: 3 });
    await base.publishFile(actor, {
      uploadId: (await base.readFileUpload(sha256))!.uploadId,
      sha256,
      type: "application/pdf",
      size: 3,
      chunks: 1,
    });
    const unfinished = new Uint8Array([4, 5]);
    await base.stageFile(actor, {
      sha256: new Bun.CryptoHasher("sha256").update(unfinished).digest("hex"),
      bytes: unfinished,
      maxBytes: 2,
    });
    const opening = spyOn(PlatformHost.prototype, "open").mockResolvedValue(store);
    const query = spyOn(store, "query");
    const meter = await meterSql();
    try {
      let storage: Awaited<ReturnType<typeof baseStorage>> = null;
      expect(
        await meter.during(async () => {
          storage = await baseStorage(made.data.id);
        }),
      ).toHaveLength(1);
      expect(storage).toMatchObject({ files: 3, used: expect.any(Number) });
      expect(query).toHaveBeenCalledTimes(1);
      expect(query.mock.calls[0]?.[0]).toContain("coalesce(sum(size), 0)");
      expect(query.mock.calls[0]?.[0]).not.toContain("grids_file_chunks");
    } finally {
      query.mockRestore();
      opening.mockRestore();
      await meter.close();
    }
  });

  baseTest("invoice templates publish only when all ordinary example writes exist", async () => {
    const insert = GridsBase.prototype.insert;
    let reservations = 0;
    const installing = spyOn(GridsBase.prototype, "insert").mockImplementation(async function (this: GridsBase, actor, table, values) {
      reservations++;
      expect(await sql`SELECT base_id FROM grids.base_access WHERE base_id = ${this.store.name}::uuid`).toHaveLength(0);
      const mine = await listBases(anna.caller);
      expect(mine.ok && mine.data.some((b) => b.id === this.store.name)).toBe(false);
      return insert.call(this, actor, table, values);
    });
    try {
      const result = await createBase({ name: "Vorlage", template: "rechnungen", examples: true }, anna.caller);
      if (!result.ok) throw new Error(result.error.message);
      created.push(result.data.id);
      expect(reservations).toBe(9);
      expect(result.data).toMatchObject({ icon: "receipt", color: "blue", permission: "admin", schemaVersion: 1 });
      expect(result.data.tables.map((t) => t.records)).toEqual([3, 4, 0, 2]);
      const engine = await openEngine(result.data.id);
      if (!engine.ok) throw new Error(engine.error.message);
      expect(await engine.data.store.query("SELECT DISTINCT actor FROM grids_audit")).toEqual([{ actor: `account:${anna.user.id}` }]);
      expect((await getBase(result.data.id, ben.caller)).ok).toBe(false);
    } finally {
      installing.mockRestore();
    }
  });

  baseTest(
    "appointment examples use the creation clock and creator zone, with the app zone as fallback",
    async () => {
      const previous = await settingsGet<string>("app.timezone");
      const now = "2027-07-11T22:30:00.000Z";
      await writeKey("app.timezone", "Pacific/Auckland");
      await invalidateSettingsCache(["app.timezone"]);
      try {
        for (const fixture of [
          { timeZone: "Europe/Berlin", start: "2027-07-12T07:00:00Z" },
          { timeZone: "America/New_York", start: "2027-07-05T13:00:00Z" },
          { timeZone: undefined, start: "2027-07-11T21:00:00Z" },
        ]) {
          const made = await createBase(
            { name: "Appointment creation week", template: "termine", examples: true },
            { ...anna.caller, timeZone: fixture.timeZone },
            { clock: () => now },
          );
          if (!made.ok) throw new Error(made.error.message);
          created.push(made.data.id);
          const engine = await openEngine(made.data.id);
          if (!engine.ok) throw new Error(engine.error.message);
          expect(await engine.data.get("buchungen", 1)).toMatchObject({ beginn: fixture.start, created_at: now });
          const [code] = await engine.data.store.query("SELECT value FROM grids_meta WHERE key='template_code'");
          const source = CodeProjectSourceSchema.parse(JSON.parse(String(code?.value)));
          expect(source.files["code.ts"]).toContain(`const bookingTimeZone = "${fixture.timeZone ?? "Pacific/Auckland"}";`);
        }
      } finally {
        await writeKey("app.timezone", previous);
        await invalidateSettingsCache(["app.timezone"]);
      }
    },
    30_000,
  );

  baseTest.each([
    [false, 36],
    [true, 37],
  ] as const)("invoice template examples=%s uses %s PostgreSQL statements", async (examples, budget) => {
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        const result = await createBase({ name: "Statement pin", template: "rechnungen", examples }, anna.caller);
        if (!result.ok) throw new Error(result.error.message);
        created.push(result.data.id);
      });
      // Only the final response's people read may differ; installation itself never reaches PostgreSQL per row.
      expect(statements).toHaveLength(budget);
    } finally {
      await meter.close();
    }
  });

  baseTest("failed invoice installation is never published and removes its reservation and namespace", async () => {
    let target: string | undefined;
    const insert = spyOn(GridsBase.prototype, "insert").mockImplementation(async function (this: GridsBase) {
      target = this.store.name;
      throw new GridsDbError("private record and schema contents", "schema");
    });
    const warning = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await createBase({ name: "Failed invoice template", template: "rechnungen", examples: true }, anna.caller);
      expect(result).toMatchObject({ ok: false, error: { status: 503, message: "The base could not be created. Try again." } });
      expect(target).toBeDefined();
      expect(warning.mock.calls.filter(([source]) => source === "[grids:v2-create]")).toHaveLength(1);
      expect(warning).toHaveBeenCalledWith("[grids:v2-create]", "Base creation failed", {
        baseId: target,
        phase: "template_installation",
        code: "schema",
        cause: "schema",
      });
      expect(await sql`SELECT id FROM grids.bases WHERE id = ${target!}::uuid`).toHaveLength(0);
      expect(await sql`SELECT base_id FROM grids.base_access WHERE base_id = ${target!}::uuid`).toHaveLength(0);
      // Nobody can give it a service account afterwards.
      expect(await sql`SELECT id FROM auth.ended_resources WHERE type = 'grids.base' AND id = ${target!}`).toHaveLength(1);
      const host = new PlatformHost(async () => 1_048_576);
      await expect(GridsBase.open(await host.open(target!), frozenClock())).rejects.toBeInstanceOf(GridsDbError);
    } finally {
      insert.mockRestore();
      warning.mockRestore();
    }
  });

  baseTest("a template storage timeout logs its original cause once and keeps the generic refusal", async () => {
    const deadline = new AbortController();
    let target: string | undefined;
    const original = GridsBase.prototype.insert;
    const writing = spyOn(GridsBase.prototype, "insert").mockImplementation(async function (this: GridsBase, ...args) {
      target = this.store.name;
      deadline.abort(new DOMException("Installation deadline", "TimeoutError"));
      return original.call(this, ...args);
    });
    const warning = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await createBase({ name: "Timed out template", template: "rechnungen", examples: true }, anna.caller, {
        signal: deadline.signal,
      });
      expect(result).toMatchObject({ ok: false, error: { status: 503, message: "The base could not be created. Try again." } });
      expect(target).toBeDefined();
      expect(warning.mock.calls.filter(([source]) => source === "[grids:v2-create]")).toHaveLength(1);
      expect(warning).toHaveBeenCalledWith("[grids:v2-create]", "Base creation failed", {
        baseId: target,
        phase: "template_installation",
        code: "unavailable",
        cause: "rsql_timeout",
      });
      expect(await sql`SELECT id FROM grids.bases WHERE id=${target!}::uuid`).toHaveLength(0);
    } finally {
      writing.mockRestore();
      warning.mockRestore();
    }
  });

  baseTest("a canceled template installation removes its unpublished reservation", async () => {
    const result = await createBase({ name: "Canceled template", template: "rechnungen", examples: true }, anna.caller, {
      signal: AbortSignal.abort(),
    });
    expect(result.ok ? 200 : result.error.status).toBe(503);
    expect(await sql`SELECT id FROM grids.bases WHERE name = 'Canceled template'`).toHaveLength(0);
  });

  baseTest(
    "invoice template publication rechecks the creator and collects a stopped private installation",
    async () => {
      const insert = GridsBase.prototype.insert;
      let target: string | undefined;
      const installing = spyOn(GridsBase.prototype, "insert").mockImplementation(async function (this: GridsBase, actor, table, values) {
        target = this.store.name;
        await sql`UPDATE auth.users SET account_expires = now() - interval '1 day' WHERE id = ${ben.user.id}::uuid`;
        return insert.call(this, actor, table, values);
      });
      try {
        const result = await createBase({ name: "Expired template creator", template: "rechnungen", examples: true }, ben.caller);
        expect(result.ok ? 200 : result.error.status).toBe(403);
        expect(await sql`SELECT id FROM grids.bases WHERE id = ${target!}::uuid`).toHaveLength(0);
      } finally {
        installing.mockRestore();
        await sql`UPDATE auth.users SET account_expires = NULL WHERE id = ${ben.user.id}::uuid`;
      }
      const id = crypto.randomUUID();
      const beforeNamespace = crypto.randomUUID();
      const published = crypto.randomUUID();
      await sql`INSERT INTO grids.bases (id, name, initializing_at) VALUES (${id}::uuid, 'Stopped private installation', now() - interval '10 minutes')`;
      await sql`INSERT INTO grids.bases (id, name, initializing_at)
      VALUES (${beforeNamespace}::uuid, 'Stopped before namespace', now() - interval '10 minutes'), (${published}::uuid, 'Published base without grants', NULL)`;
      const host = new PlatformHost(async () => 1_048_576);
      await GridsBase.create(host, id, { version: 1, tables: [] }, frozenClock());
      for (let page = 0; page < 16; page++) await sweepOrphanObjects(100);
      expect(await sql`SELECT id FROM grids.bases WHERE id = ${id}::uuid`).toHaveLength(0);
      expect(await sql`SELECT id FROM grids.bases WHERE id = ${beforeNamespace}::uuid`).toHaveLength(0);
      expect(await sql`SELECT id FROM grids.bases WHERE id = ${published}::uuid`).toHaveLength(1);
      await sql`DELETE FROM grids.bases WHERE id = ${published}::uuid`;
      await expect(GridsBase.open(await host.open(id), frozenClock())).rejects.toBeInstanceOf(GridsDbError);
    },
    30_000,
  );

  attachmentTest(
    "HTTP creates localized available templates, ignores examples without a template and rejects unknown templates",
    async () => {
      const accountId = crypto.randomUUID();
      await sql`INSERT INTO auth.service_accounts (id, name, kind) VALUES (${accountId}::uuid, 'Template creator', 'standalone')`;
      const token = await serviceAccountCredentials.createApiToken({
        serviceAccountId: accountId,
        name: "Templates",
        scopes: ["grids:write"],
      });
      if (!token.ok) throw new Error(token.error.message);
      const call = (body: unknown) =>
        v2Router.request("/api/grids/bases", {
          method: "POST",
          headers: {
            authorization: `Bearer ${token.data.token}`,
            "content-type": "application/json",
            "accept-language": "en",
            "x-forwarded-for": uniqueCallerAddress(),
          },
          body: JSON.stringify(body),
        });
      const ids: string[] = [];
      try {
        const specification = await generateSpecs(v2Router);
        const requestBody = specification.paths?.["/api/grids/bases"]?.post?.requestBody;
        expect(JSON.stringify(requestBody)).toContain(`"enum":${JSON.stringify(templateSummaries("en").map((t) => t.id))}`);
        expect((await call({ name: "Unavailable template", template: "unknown-template" })).status).toBe(400);
        expect(await sql`SELECT id FROM grids.bases WHERE name = 'Unavailable template'`).toHaveLength(0);
        const response = await call({ name: "Invoices from HTTP", template: "rechnungen", examples: false });
        expect(response.status).toBe(200);
        const base = (await response.json()) as { id: string; tables: { label: string; records: number }[] };
        ids.push(base.id);
        expect(base.tables).toMatchObject([
          { label: "Customers", records: 0 },
          { label: "Invoices", records: 0 },
          { label: "Dunning status", records: 0 },
          { label: "Payments", records: 0 },
        ]);
        const examplesResponse = await call({ name: "English examples from HTTP", template: "rechnungen", examples: true });
        expect(examplesResponse.status).toBe(200);
        const exampleBase = (await examplesResponse.json()) as { id: string };
        ids.push(exampleBase.id);
        const engine = await openEngine(exampleBase.id);
        if (!engine.ok) throw new Error(engine.error.message);
        expect(await engine.data.get("rechnungen", 1)).toMatchObject({
          bestellnummer: "EXAMPLE-1",
          positionen: [{ bezeichnung: "Workshop service" }],
        });
        expect(await engine.data.get("zahlungen", 1)).toMatchObject({ notiz: "Example payment" });
        for (const summary of templateSummaries("en").filter((summary) => summary.id !== "rechnungen")) {
          const response = await call({ name: `${summary.title} from HTTP`, template: summary.id, examples: true });
          expect(response.status).toBe(200);
          const base = (await response.json()) as { id: string; icon: string; color: string; tables: { label: string; records: number }[] };
          ids.push(base.id);
          expect(base).toMatchObject(summary.sign);
          expect(base.tables).toMatchObject(summary.examples.map(({ table, count }) => ({ label: table, records: count })));
        }
        const blank = await call({ name: "Blank despite examples", examples: true });
        expect(blank.status).toBe(200);
        const empty = (await blank.json()) as { id: string; tables: unknown[] };
        ids.push(empty.id);
        expect(empty.tables).toEqual([]);
      } finally {
        await clearTestObjects(ids);
        for (const id of ids) {
          await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM grids.base_access WHERE base_id = ${id}::uuid)`;
          await sql`DELETE FROM grids.bases WHERE id = ${id}::uuid`;
          await new PlatformHost(async () => 1_048_576).remove(id);
        }
        await sql`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
      }
    },
    30_000,
  );

  baseTest("grants decide who reads and who manages; one manager always remains", async () => {
    const base = await createBase({ name: "Lager" }, anna.caller);
    if (!base.ok) throw new Error(base.error.message);
    created.push(base.data.id);
    const grant = await grantBaseAccess({
      baseId: base.data.id,
      principal: { type: "user", userId: ben.user.id },
      permission: "read",
      caller: anna.caller,
    });
    if (!grant.ok) throw new Error(grant.error.message);
    const seen = await getBase(base.data.id, ben.caller);
    expect(seen.ok && seen.data.permission).toBe("read");
    const rename = await updateBase(base.data.id, { name: "Lager Nord" }, ben.caller);
    expect(rename.ok ? 200 : rename.error.status).toBe(403);
    const sneak = await grantBaseAccess({
      baseId: base.data.id,
      principal: { type: "authenticated" },
      permission: "admin",
      caller: ben.caller,
    });
    expect(sneak.ok ? 200 : sneak.error.status).toBe(403);
    const own = (await listBaseAccess(base.data.id)).find(
      (entry) => entry.principal.type === "user" && entry.principal.userId === anna.user.id,
    )!;
    const lowered = await updateBaseAccess({ baseId: base.data.id, accessId: own.id, permission: "read", caller: anna.caller });
    expect(lowered.ok ? 200 : lowered.error.status).toBe(409);
    const removed = await revokeBaseAccess({ baseId: base.data.id, accessId: own.id, caller: anna.caller });
    expect(removed.ok ? 200 : removed.error.status).toBe(409);
    const renamed = await updateBase(base.data.id, { name: "Lager Nord" }, anna.caller);
    expect(renamed.ok && renamed.data.name).toBe("Lager Nord");
    // A base has an identity: it starts as a blue database; who manages it changes icon and colour, audited.
    expect(renamed.ok && [renamed.data.icon, renamed.data.color]).toEqual(["database", "blue"]);
    const dressed = await updateBase(base.data.id, { icon: "tool", color: "orange" }, anna.caller);
    expect(dressed.ok && [dressed.data.name, dressed.data.icon, dressed.data.color]).toEqual(["Lager Nord", "tool", "orange"]);
    const listed = await listBases(anna.caller);
    expect(listed.ok && listed.data.find((b) => b.id === base.data.id)).toMatchObject({ icon: "tool", color: "orange" });
    // Only icons of Cloud's catalogue: a well-formed name that draws nothing is refused like markup.
    for (const icon of ["<svg>", "star-filled", "no-such-icon"]) {
      const odd = await updateBase(base.data.id, { icon }, anna.caller);
      expect(odd.ok ? 200 : odd.error.status, icon).toBe(400);
    }
    const readerDresses = await updateBase(base.data.id, { color: "red" }, ben.caller);
    expect(readerDresses.ok ? 200 : readerDresses.error.status).toBe(403);
    const [audited] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit.events WHERE action = 'grids.base.update' AND target_id = ${base.data.id}`;
    expect(audited!.n).toBe(2);
  });

  baseTest("deleting a base removes its namespace, its grants and its directory row", async () => {
    const base = await createBase({ name: "Probe" }, anna.caller);
    if (!base.ok) throw new Error(base.error.message);
    const grants = (await listBaseAccess(base.data.id)).map((entry) => entry.id);
    const transfers = [testUuid(), testUuid(), testUuid()];
    for (const [index, transfer] of transfers.entries()) {
      await sql`INSERT INTO grids.transfers
        (id, owner, subject, actor_id, request_key, kind, source_base_id, name, file_name, max_bytes, reserved_bytes, status, run_token, expires_at)
        VALUES (${transfer}::uuid, ${"account:" + anna.user.id}, '{}'::jsonb, ${"account:" + anna.user.id}, ${testUuid()}::uuid,
          ${index === 2 ? "import" : "export"}, ${base.data.id}::uuid, 'Fixture', 'fixture.sqlite', 1048576, 1048576,
          ${index === 1 ? "running" : "ready"}, ${index === 1 ? testUuid() : null}::uuid, '2099-01-01')`;
      await sql`INSERT INTO grids.transfer_chunks (transfer_id, side, part, body)
        VALUES (${transfer}::uuid, 'output', 0, ${Buffer.from("fixture")})`;
    }
    const denied = await deleteBase(base.data.id, ben.caller);
    expect(denied.ok ? 200 : denied.error.status).toBe(404);
    expect((await sql`SELECT transfer_id FROM grids.transfer_chunks WHERE transfer_id IN ${sql(transfers)}`).length).toBe(3);
    expect((await deleteBase(base.data.id, anna.caller)).ok).toBe(true);
    expect(
      await sql<
        { status: string; error: string | null; run_token: string | null }[]
      >`SELECT status, error, run_token FROM grids.transfers WHERE id IN ${sql(transfers.slice(0, 2))}`,
    ).toEqual([
      { status: "expired", error: "source_deleted", run_token: null },
      { status: "expired", error: "source_deleted", run_token: null },
    ]);
    expect(
      await sql<{ transfer_id: string }[]>`SELECT transfer_id FROM grids.transfer_chunks WHERE transfer_id IN ${sql(transfers)}`,
    ).toEqual([{ transfer_id: transfers[2]! }]);
    expect((await getBase(base.data.id, anna.caller)).ok).toBe(false);
    const [left] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM auth.access WHERE id IN ${sql(grants)}`;
    expect(left!.n).toBe(grants.length);
    const store = await new PlatformHost(async () => 1_048_576).open(base.data.id);
    expect(await store.query("SELECT 1 AS n")).toEqual([{ n: 1 }]);
    await expect(GridsBase.open(store, frozenClock())).rejects.toMatchObject({ code: "trashed" });
  });

  baseTest("FTS storage protection starts at creation; backups and imported search indexes finish storage cleanup", async () => {
    const created = await createBase({ name: "FTS storage protection" }, anna.caller);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.data.id;
    const host = new PlatformHost(async () => 1_048_576);
    try {
      const base = await GridsBase.open(await host.open(id), frozenClock());
      await applySchema(
        base,
        engineAnna,
        {
          version: base.schema.version,
          tables: [
            {
              name: "notes",
              label: "Notes",
              fields: [
                { name: "text", type: "text" },
                { name: "items", type: "list", maxItems: 10, fields: [{ name: "label", type: "text" }], search: ["label"] },
              ],
              rules: { search: ["text"] },
            },
          ],
        },
        { expectVersion: base.schema.version, backupName: "setup" },
      );
      const record = await base.insert(engineAnna, "notes", { text: "old search value", items: [{ label: "listword" }] });
      await base.update(engineAnna, "notes", record, { text: "current search value" });
      expect(await base.store.query("SELECT rowid FROM notes_search WHERE notes_search MATCH ?", ["current"])).toEqual([{ rowid: record }]);
      await host.finishErasure(id, AbortSignal.timeout(5000));
      const backup = await base.store.duplicate("fts-protected");
      await host.finishErasure(backup.name, AbortSignal.timeout(5000));
      // The engine's restore reader selects the backup named by the committed schema change.
      await base.store.transaction([
        {
          sql: "UPDATE grids_migrations SET report = json_set(report, '$.backup', ?) WHERE version = ?",
          params: [backup.name, base.schema.version],
        },
      ]);
      const next = await host.nextGeneration(id, attemptObject(id, 1, "fts-protected"));
      await host.finishErasure(next, AbortSignal.timeout(5000));
      const imported = `${id}:g2.fts-import`;
      const store = await host.importFile(imported, await base.store.exportFile());
      await host.finishErasure(imported, AbortSignal.timeout(5000));
      const copy = await GridsBase.open(store, frozenClock());
      expect(copy.schema).toEqual(base.schema);
      expect(await copy.get("notes", record)).toEqual(await base.get("notes", record));
      expect(await copy.audit("notes", record)).toEqual(await base.audit("notes", record));
      expect(await store.query("SELECT * FROM grids_table_lifetimes")).toEqual(
        await base.store.query("SELECT * FROM grids_table_lifetimes"),
      );
      for (const word of ["current", "listword"])
        expect(await store.query("SELECT rowid FROM notes_search WHERE notes_search MATCH ?", [word])).toEqual([{ rowid: record }]);
      await copy.update(engineAnna, "notes", record, { text: "changed after import" });
      expect(await store.query("SELECT rowid FROM notes_search WHERE notes_search MATCH ?", ["changed"])).toEqual([{ rowid: record }]);
      await host.finishErasure(imported, AbortSignal.timeout(5000));
      expect((await base.get("notes", record))?.text).toBe("current search value");
      expect(await backup.query("SELECT text FROM notes")).toEqual([{ text: "current search value" }]);
      await expect(host.finishErasure(id, AbortSignal.abort())).rejects.toMatchObject({ code: "unavailable" });
      const old = await connectRsql(GRIDS_RSQL_BUDGETS).database(`${id}:legacy`);
      expect((await old.create(1048576, 30000, { ftsSecureDelete: false })).ok).toBe(true);
      expect((await old.query.exec({ sql: "CREATE VIRTUAL TABLE search USING fts5(value)" })).ok).toBe(true);
      expect((await old.query.exec({ sql: "INSERT INTO search VALUES ('old unprotected value')" })).ok).toBe(true);
      await expect(host.finishErasure(`${id}:legacy`, AbortSignal.timeout(5000))).rejects.toMatchObject({ code: "fts_purge_disabled" });
      await expect(host.finishErasure(`${id}:absent`, AbortSignal.timeout(5000))).rejects.toMatchObject({ code: "not_found" });
    } finally {
      await host.remove(id);
    }
  });

  baseTest(
    "imported search rebuilds separate atomic DDL from bounded refills and complete without search tables too",
    async () => {
      const id = testUuid();
      const imported = `${id}:g0.import`;
      const host = new PlatformHost(async () => 16 * 1024 ** 2);
      const schema: BaseSchema = {
        version: 1,
        tables: [
          ...Array.from({ length: 12 }, (_, n) => ({
            name: `search${n}`,
            label: `Search ${n}`,
            fields: [{ name: "text", type: "text" as const }],
            rules: { search: ["text"] },
          })),
          { name: "plain", label: "Plain", fields: [{ name: "text", type: "text" }], rules: {} },
        ],
      };
      const turns: number[] = [];
      const open = host.open.bind(host);
      const observe = spyOn(host, "open").mockImplementation(async (name, signal) => {
        const store = await open(name, signal);
        if (name === imported) {
          const transaction = store.transaction.bind(store);
          store.transaction = (statements) => {
            turns.push(statements.length);
            return transaction(statements);
          };
        }
        return store;
      });
      const completion = spyOn(host, "finishErasure");
      try {
        const base = await GridsBase.create(host, id, schema, frozenClock());
        for (const table of ["search0", "search11", "plain"]) await base.insert(engineAnna, table, { text: "preserved" });
        const gap = await base.insert(engineAnna, "search0", { text: "" });
        await base.delete(engineAnna, "search0", gap);
        await base.insert(engineAnna, "search0", { text: "preserved" });
        const store = await host.importFile(imported, await base.store.exportFile());
        expect(turns).toEqual([8, 1, ...Array(10).fill(8), 8, 1, 1]); // Eight-statement DDL per index, single-statement refills, then stamp.
        expect(completion).toHaveBeenCalledTimes(1);
        const copy = await GridsBase.open(store, frozenClock());
        for (const table of ["search0", "search11"]) {
          expect(
            await store.query(`SELECT rowid FROM "${table}_search" WHERE "${table}_search" MATCH ? ORDER BY rowid`, ["preserved"]),
          ).toEqual((table === "search0" ? [1, 3] : [1]).map((rowid) => ({ rowid })));
          expect(await copy.get(table, 1)).toEqual(await base.get(table, 1));
        }
        expect(await copy.get("plain", 1)).toEqual(await base.get("plain", 1));
        const empty = await GridsBase.create(host, `${id}:empty`, { version: 1, tables: [] }, frozenClock());
        const noSearch = await host.importFile(`${id}:empty-import`, await empty.store.exportFile());
        expect((await GridsBase.open(noSearch, frozenClock())).schema.tables).toEqual([]);
        expect(completion).toHaveBeenCalledTimes(2);
      } finally {
        observe.mockRestore();
        completion.mockRestore();
        await host.remove(id);
      }
    },
    60_000,
  );

  baseTest("backup copies: every one is known, cleanups converge to one, and a lost reply after the commit is no failure", async () => {
    const created = await createBase({ name: "Sicherung" }, anna.caller);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.data.id;
    const host = new PlatformHost(async () => 1_048_576);
    const base = await GridsBase.open(await host.open(id), frozenClock());
    const note = { name: "note", type: "text" } as const;
    const items = (...fields: Field[]): BaseSchema => ({
      version: base.schema.version,
      tables: [{ name: "item", label: "Items", fields, rules: {} }],
    });
    const apply = (target: GridsBase, next: BaseSchema) =>
      applySchema(target, engineAnna, next, { expectVersion: next.version, backupName: `v${next.version + 1}` });
    const notes = async (name: string) => (await (await host.open(name)).query("SELECT note FROM item")).map((row) => row.note);
    await apply(base, items({ name: "title", type: "text" }, note));
    await base.insert(engineAnna, "item", { title: "eins", note: "weg" });
    // Three changes that remove data, no cleanup in between: three copies, all of them known.
    const first = await apply(base, items({ name: "title", type: "text" }));
    await apply(base, items({ name: "title", type: "text" }, note));
    await apply(base, items({ name: "title", type: "text" }));
    await apply(base, items({ name: "title", type: "text" }, note));
    await apply(base, items({ name: "title", type: "text" }));
    expect(await notes(first.backup!)).toEqual(["weg"]);
    expect((await host.copies(id)).length).toBe(3);
    // A cleanup that may remove one copy at a time still ends with exactly the current backup.
    await host.cleanBackups(id, firstPlacement(id), { limit: 1 });
    expect((await host.copies(id)).length).toBe(2);
    await host.cleanBackups(id, firstPlacement(id), { limit: 1 });
    await host.cleanBackups(id, firstPlacement(id), { limit: 1 });
    expect(await host.copies(id)).toHaveLength(1);
    await apply(base, items({ name: "title", type: "text" }, note));

    // A change whose outcome cannot be read keeps its copy; the listing still names it, and a cleanup takes it.
    const real = await host.open(id);
    const unreadable = await GridsBase.open(
      {
        name: real.name,
        objects: real.objects,
        query: (sql, params) =>
          sql.includes("FROM grids_migrations WHERE version")
            ? Promise.reject(new GridsDbError("probe", "unavailable"))
            : real.query(sql, params),
        exportFile: () => real.exportFile(),
        duplicate: (target) => real.duplicate(target),
        transaction: (statements) =>
          statements.some((s) => s.sql.includes("INSERT INTO grids_migrations"))
            ? Promise.reject(new GridsDbError("probe", "unavailable"))
            : real.transaction(statements),
      },
      frozenClock(),
    );
    const removeNote = items({ name: "title", type: "text" });
    await expect(apply(unreadable, removeNote)).rejects.toThrow("probe");
    expect((await host.copies(id)).length).toBe(2);
    await host.cleanBackups(id, firstPlacement(id));
    expect(await host.copies(id)).toHaveLength(1);

    // A reply lost after the commit: the change is done, nothing after it can fail it.
    const lostReply = await GridsBase.open(
      {
        name: real.name,
        objects: real.objects,
        query: (sql, params) => real.query(sql, params),
        exportFile: () => real.exportFile(),
        duplicate: (target) => real.duplicate(target),
        transaction: async (statements) => {
          const results = await real.transaction(statements);
          if (statements.some((s) => s.sql.includes("INSERT INTO grids_migrations"))) throw new GridsDbError("reply lost", "unavailable");
          return results;
        },
      },
      frozenClock(),
    );
    const second = await apply(lostReply, removeNote);
    expect(await notes(second.backup!)).toEqual([null]);
    await host.cleanBackups(id, firstPlacement(id));
    expect(await host.copies(id)).toEqual([second.backup!]);

    // A reply lost after the commit, and the probe for it cannot read: the outcome is unknown, so the change fails.
    // It did commit, so its report names its copy, and that is the copy a cleanup keeps.
    const current = await GridsBase.open(real, frozenClock());
    await apply(current, { ...items({ name: "title", type: "text" }, note), version: current.schema.version });
    await current.insert(engineAnna, "item", { title: "zwei", note: "bleibt" });
    const blind = await GridsBase.open(
      {
        name: real.name,
        objects: real.objects,
        query: (sql, params) =>
          sql === "SELECT count(*) AS n FROM grids_migrations WHERE version = ?"
            ? Promise.reject(new GridsDbError("probe", "unavailable"))
            : real.query(sql, params),
        exportFile: () => real.exportFile(),
        duplicate: (target) => real.duplicate(target),
        transaction: async (statements) => {
          const results = await real.transaction(statements);
          if (statements.some((s) => s.sql.includes("INSERT INTO grids_migrations"))) throw new GridsDbError("reply lost", "unavailable");
          return results;
        },
      },
      frozenClock(),
    );
    await expect(apply(blind, { ...items({ name: "title", type: "text" }), version: blind.schema.version })).rejects.toThrow("reply lost");
    const kept = await currentBackup(real);
    expect(kept).not.toBe(second.backup!);
    expect(await notes(kept!)).toEqual([null, "bleibt"]);
    await host.cleanBackups(id, firstPlacement(id));
    expect(await host.copies(id)).toEqual([kept!]);

    // Trashing the base preserves every known copy, including more than a page of them.
    await sql`INSERT INTO rsql.namespaces(app_id, object_id, namespace, server_url)
      SELECT 'grids', ${`${id}:backup:lost-`} || lpad(fixture.n::text, 3, '0'),
        ${`lost_${id.slice(0, 8)}_`} || fixture.n::text, source.server_url
      FROM rsql.namespaces source CROSS JOIN generate_series(0, 204) AS fixture(n)
      WHERE source.app_id = 'grids' AND source.object_id = ${id}`;
    expect((await host.copies(id)).length).toBe(206);
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
    expect((await host.copies(id)).length).toBe(206);
    await host.remove(id);
  });

  baseTest("a key that may only read creates no base; someone whose account expired grants nothing", async () => {
    const id = testUuid();
    await sql`INSERT INTO auth.service_accounts (id, name, kind) VALUES (${id}::uuid, 'Grids v2 key', 'standalone')`;
    const account: ServiceAccount = ServiceAccountSchema.parse({
      id,
      name: "Grids v2 key",
      owner: { kind: "organization" },
      access: "own",
      managedBy: null,
      status: "active",
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: new Date().toISOString(),
    });
    const key = (scopes: string[]): BaseCaller =>
      testCaller({
        actor: { kind: "service_account", serviceAccount: account, delegatedUser: null, scopes },
        accessSubject: { type: "service_account", serviceAccountId: id },
      });
    const before = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM grids.bases`;
    const readOnly = await createBase({ name: "Nur lesen" }, key(["read"]));
    expect(readOnly.ok ? 200 : readOnly.error.status).toBe(403);
    expect((await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM grids.bases`)[0]!.n).toBe(before[0]!.n);
    const writing = await createBase({ name: "Schreiben" }, key(["read", "write"]));
    if (!writing.ok) throw new Error(writing.error.message);
    created.push(writing.data.id);
    // Keys name their scopes for the app too, as Grids does everywhere else.
    const appRead = await createBase({ name: "Nur lesen" }, key(["grids:read"]));
    expect(appRead.ok ? 200 : appRead.error.status).toBe(403);
    expect((await getBase(writing.data.id, key(["grids:read"]))).ok).toBe(true);
    const appWrite = await createBase({ name: "Schreiben" }, key(["grids:write"]));
    if (!appWrite.ok) throw new Error(appWrite.error.message);
    created.push(appWrite.data.id);

    // Ben manages a base; once his account has expired, the grant he tries is refused.
    const base = await createBase({ name: "Ablauf" }, anna.caller);
    if (!base.ok) throw new Error(base.error.message);
    created.push(base.data.id);
    const manager = await grantBaseAccess({
      baseId: base.data.id,
      principal: { type: "user", userId: ben.user.id },
      permission: "admin",
      caller: anna.caller,
    });
    if (!manager.ok) throw new Error(manager.error.message);
    await sql`UPDATE auth.users SET account_expires = now() - interval '1 day' WHERE id = ${ben.user.id}::uuid`;
    try {
      const late = await grantBaseAccess({
        baseId: base.data.id,
        principal: { type: "authenticated" },
        permission: "read",
        caller: ben.caller,
      });
      expect(late.ok ? 200 : late.error.status).toBe(403);
      expect((await listBaseAccess(base.data.id)).some((entry) => entry.principal.type === "authenticated")).toBe(false);
      // Nor does an expired account create a base: no row, no namespace, no grant.
      const rows = async () => (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM grids.bases`)[0]!.n;
      const before = await rows();
      const stale = await createBase({ name: "Nach Ablauf" }, ben.caller);
      expect(stale.ok ? 200 : stale.error.status).toBe(403);
      expect(await rows()).toBe(before);
    } finally {
      await sql`UPDATE auth.users SET account_expires = NULL WHERE id = ${ben.user.id}::uuid`;
    }
  });
  baseTest("tables and fields: the invoice of the mockups is built, read back, previewed, guarded and removed", async () => {
    const created = await createBase({ name: "Werkstatt" }, anna.caller);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.data.id;
    const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    };
    // An empty base names its schema version, so its first table can be added.
    let version = created.data.schemaVersion;
    const add = async (name: string, recordName?: string) => {
      const table = must(await addTable(id, { version, name, recordName }, anna.caller));
      version = table.schemaVersion;
      return table;
    };
    const kunden = await add("Kunden", "Kunde");
    const rechnungen = await add("Rechnungen", "Rechnung");
    const zahlungen = await add("Zahlungen");
    expect([kunden.id, rechnungen.id, zahlungen.id]).toEqual(["kunden", "rechnungen", "zahlungen"]);
    version = must(await changeFields(id, "kunden", { version, fields: TABLE_CONFIGS.kunden!.fields }, anna.caller)).schemaVersion;
    // a choice's colours are stored with its field and read back by option
    const coloured = TABLE_CONFIGS.kunden!.fields.map((f) => (f.type === "select" ? { ...f, colors: { Karte: "blue" as const } } : f));
    version = must(await changeFields(id, "kunden", { version, fields: coloured }, anna.caller)).schemaVersion;
    expect(must(await tableConfig(id, "kunden", anna.caller)).fields.find((f) => f.id === "zahlungsart")).toMatchObject({
      colors: { Karte: "blue" },
    });
    version = must(
      await changeFields(
        id,
        "zahlungen",
        {
          version,
          fields: [
            { id: "rechnung", name: "Rechnung", type: "reference", table: "Rechnungen", required: true },
            { id: "betrag", name: "Betrag", type: "money", currency: "EUR" },
          ],
        },
        anna.caller,
      ),
    ).schemaVersion;
    const invoice = must(await changeFields(id, "rechnungen", { version, fields: TABLE_CONFIGS.rechnungen!.fields }, anna.caller));
    version = invoice.schemaVersion;
    expect(invoice.fields.map((f) => f.name)).toEqual(TABLE_CONFIGS.rechnungen!.fields.map((f) => f.name));
    expect(invoice).toMatchObject({ recordName: "Rechnung", records: 0, finalised: null, rules: 0 });
    expect(invoice.baseSize).toBeGreaterThan(0);
    expect(invoice.versions[0]).toMatchObject({
      version,
      by: { id: `account:${anna.user.id}`, name: anna.user.displayName },
      backup: false,
    });
    expect(invoice.versions[0]!.steps).toContainEqual({ kind: "add_field", field: { id: "offen", name: "Offen" } });

    // Stored records decide what a later change may do; the preview says so first.
    const base = await GridsBase.open(await new PlatformHost(async () => 1_048_576).open(id), frozenClock());
    await base.insert({ id: `account:${anna.user.id}` }, "kunden", { name: "Küche Lindqvist", rabatt: "zehn" });
    // The base home counts per table in one read: all records, those since a moment, the last change.
    const home = must(await getBase(id, anna.caller, { since: "2026-11-29T00:00:00+01:00" }));
    expect(home.tables.find((t) => t.name === "kunden")).toMatchObject({ records: 1, createdSince: 1, changedAt: expect.any(String) });
    expect(home.tables.find((t) => t.name === "zahlungen")).toMatchObject({
      records: 0,
      createdSince: 0,
      changedAt: null,
      changedBy: null,
    });
    const annaPerson = { id: `account:${anna.user.id}`, name: anna.user.displayName, kind: "user" as const };
    expect(home.tables.find((t) => t.name === "kunden")?.changedBy).toEqual(annaPerson);
    expect(home.activity).toEqual([
      { at: expect.any(String), by: annaPerson, table: "kunden", record: 1, op: "insert", title: "Küche Lindqvist" },
    ]);
    // However many tables and writes: the base row, the permission (with its grants) and the names.
    const meter = await meterSql();
    try {
      expect(await meter.during(() => getBase(id, anna.caller, { since: "2026-11-29T00:00:00Z" }))).toHaveLength(3);
      // What the settings say the base holds: rsql's count and the budget the base got when it was made, read with
      // the base's directory row only
      const read: { storage?: Awaited<ReturnType<typeof baseStorage>> } = {};
      expect(
        await meter.during(async () => {
          read.storage = await baseStorage(id);
        }),
      ).toHaveLength(1);
      expect(read.storage).toEqual({ used: expect.any(Number), limit: Number(await app.settings.get("grids.base_bytes")), files: 0 });
      expect(read.storage?.used).toBeGreaterThan(0);
    } finally {
      await meter.close();
    }
    const grouped = must(
      await setGroups(id, { version, groups: [{ name: "Abrechnung", tables: ["rechnungen", "zahlungen"] }] }, anna.caller),
    );
    version = grouped.schemaVersion;
    expect(must(await getBase(id, anna.caller)).groups).toEqual([{ name: "Abrechnung", tables: ["rechnungen", "zahlungen"] }]);
    const lost = await setGroups(id, { version, groups: [{ name: "Lager", tables: ["teile"] }] }, anna.caller);
    expect(lost.ok ? 200 : lost.error.status).toBe(400);
    const later = must(await getBase(id, anna.caller, { since: "2026-11-29T12:00:01Z" }));
    expect(later.tables.find((t) => t.name === "kunden")?.createdSince).toBe(0);
    expect(must(await getBase(id, anna.caller)).tables[0]).not.toHaveProperty("createdSince");
    const shown = must(await tableConfig(id, "kunden", anna.caller));
    const decimal = shown.fields.map((f) => (f.id === "rabatt" ? { id: f.id, name: f.name, type: "decimal" as const, scale: 2 } : f));
    const preview = must(await previewFields(id, "kunden", { version, fields: decimal }, anna.caller));
    expect(preview.preview?.conversions[0]).toMatchObject({ field: "rabatt", convertible: 0, failingCount: 1 });
    const refused = await changeFields(id, "kunden", { version, fields: decimal }, anna.caller);
    expect(refused.ok ? 200 : [refused.error.status, refused.error.code]).toEqual([409, "SCHEMA_CONVERSION"]);
    const broken = must(
      await previewFields(
        id,
        "kunden",
        {
          version,
          fields: [
            ...shown.fields,
            { id: "x", name: "X", type: "formula", expression: "Rabatt ×", result: { type: "decimal", scale: 2 }, rounding: "half-up" },
          ],
        },
        anna.caller,
      ),
    );
    expect(broken).toMatchObject({ issues: [{ field: "x", code: "expression" }], preview: null });

    // Only Manage changes; a stale version is a conflict, not a lost change.
    const read = await grantBaseAccess({
      baseId: id,
      principal: { type: "user", userId: ben.user.id },
      permission: "read",
      caller: anna.caller,
    });
    if (!read.ok) throw new Error(read.error.message);
    expect(must(await tableConfig(id, "kunden", ben.caller)).fields.length).toBe(TABLE_CONFIGS.kunden!.fields.length);
    const sneak = await changeFields(id, "kunden", { version, fields: shown.fields.slice(1) }, ben.caller);
    expect(sneak.ok ? 200 : sneak.error.status).toBe(403);
    const renamed = must(await renameTable(id, "kunden", { version, name: "Kundschaft", recordName: null }, anna.caller));
    expect([renamed.name, renamed.recordName]).toEqual(["Kundschaft", null]);
    const stale = await renameTable(id, "kunden", { version, name: "Kunden" }, anna.caller);
    expect(stale.ok ? 200 : stale.error.status).toBe(409);
    version = renamed.schemaVersion;

    // A table others point to or sum over stays: payments point to invoices, invoices sum the payments.
    const pointed = await removeTable(id, "rechnungen", { version }, anna.caller);
    expect(pointed.ok ? 200 : pointed.error.status).toBe(400);
    const summed = await removeTable(id, "zahlungen", { version }, anna.caller);
    expect(summed.ok ? 200 : summed.error.status).toBe(400);
    const current = must(await tableConfig(id, "rechnungen", anna.caller));
    const withoutPayments = current.fields.filter((f) => f.id !== "bezahlt" && f.id !== "offen");
    version = must(await changeFields(id, "rechnungen", { version, fields: withoutPayments }, anna.caller)).schemaVersion;
    must(await removeTable(id, "zahlungen", { version }, anna.caller));
    // The removed table leaves its group; the group stays.
    expect(must(await getBase(id, anna.caller)).groups).toEqual([{ name: "Abrechnung", tables: ["rechnungen"] }]);
    const gone = await tableConfig(id, "zahlungen", anna.caller);
    expect(gone.ok ? 200 : gone.error.status).toBe(404);

    // The field editor works out "Netto" from the first two stored rows of the newest record, at the factors' places.
    const fieldId = (name: string) => current.fields.find((f) => f.name === name)?.id ?? "";
    const lines = current.fields.find((f) => f.type === "list");
    const columnId = (name: string) => (lines?.type === "list" ? lines.columns.find((c) => c.name === name)?.id : undefined) ?? "";
    const [menge, einzelpreis, netto] = [columnId("Menge"), columnId("Einzelpreis"), columnId("Netto")];
    const row = (bezeichnung: string, values: Record<string, number>) => ({ [columnId("Bezeichnung")]: bezeichnung, ...values });
    await (await GridsBase.open(await new PlatformHost(async () => 1_048_576).open(id), frozenClock())).insert(
      { id: `account:${anna.user.id}` },
      "rechnungen",
      {
        [fieldId("Kunde")]: 1,
        [fieldId("Datum")]: "2026-11-30",
        [lines!.id]: [
          row("Arbeitszeit", { [menge]: 2500, [einzelpreis]: 840336 }),
          row("Kabelbinder", { [menge]: 3000, [einzelpreis]: 3333 }),
          row("Kaffee", { [menge]: 1250, [einzelpreis]: 49900 }),
        ],
      },
    );
    expect(must(await tableConfig(id, "rechnungen", anna.caller)).examples).toEqual({
      [`${lines!.id}/${netto}`]: {
        expression: "Menge × Einzelpreis",
        factors: [menge, einzelpreis],
        pairs: [
          ["2.500", "84.0336"],
          ["3.000", "0.3333"],
        ],
      },
    });
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
  });
  /** A restore test's base: a table with a note field that a destructive change removed again, so a backup exists. */
  const restorable = async (name: string) => {
    const created = await createBase({ name }, anna.caller);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.data.id;
    const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    };
    const host = new PlatformHost(async () => 1_048_576);
    const fields = {
      name: { id: "name", name: "Name", type: "text" as const },
      note: { id: "notiz", name: "Notiz", type: "text" as const },
    };
    let version = must(await addTable(id, { version: created.data.schemaVersion, name: "Kunden" }, anna.caller)).schemaVersion;
    version = must(await changeFields(id, "kunden", { version, fields: [fields.name, fields.note] }, anna.caller)).schemaVersion;
    const placement = async () =>
      (await sql<{ generation: number; object: string | null }[]>`SELECT generation, object FROM grids.bases WHERE id = ${id}::uuid`)[0]!;
    const generation = async () => (await placement()).generation;
    const object = async () => (await placement()).object ?? id;
    const current = async () => host.open(await object());
    const engine = async () => GridsBase.open(await current(), frozenClock());
    await (await engine()).insert({ id: `account:${anna.user.id}` }, "kunden", { name: "Mia", notiz: "Stammkundin" });
    version = must(await changeFields(id, "kunden", { version, fields: [fields.name] }, anna.caller)).schemaVersion;
    const names = async (store: Awaited<ReturnType<PlatformHost["open"]>>) =>
      (await store.query("SELECT name FROM kunden ORDER BY id")).map((row) => String(row.name));
    return { id, must, host, fields, version, generation, object, current, engine, names, actor: { id: `account:${anna.user.id}` } };
  };
  const codeOf = (error: unknown) => (error instanceof GridsDbError ? error.code : String(error));

  baseTest("schema content loss checks the locked incarnation and Holds before data or backups change", async () => {
    const { id, must, version, fields, host, engine, actor } = await restorable("Held schema");
    const added = must(await changeFields(id, "kunden", { version, fields: [fields.name, fields.note] }, anna.caller));
    const current = await engine();
    await current.update(actor, "kunden", 1, { notiz: "Held contents" });
    const tableId = await activeTableIdentity(current.store, "kunden");
    const copies = await host.copies(id);
    const delegated: BaseCaller = testCaller({ ...anna.caller, actor: ben.caller.actor });
    const targets: SchemaContentTarget[] = [];
    let held = true;
    installSchemaHoldGuard();
    const input = { version: added.schemaVersion, fields: [fields.name] };
    const unbound = await changeFields(id, "kunden", input, delegated);
    expect(!unbound.ok && unbound.error.code).toBe("PURGE_GUARD_UNAVAILABLE");
    expect((await current.get("kunden", 1))?.notiz).toBe("Held contents");
    expect(await host.copies(id)).toEqual(copies);
    installSchemaHoldGuard(async (target, context) => {
      expect(context.caller).toBe(delegated);
      expect((await context.tx`SELECT id FROM grids.bases WHERE id = ${id}::uuid FOR UPDATE NOWAIT`)[0]?.id).toBe(id);
      targets.push(target);
      return held ? fail({ code: "PURGE_HELD", message: "A Hold protects this table.", status: 409 }) : ok();
    });
    try {
      expect((await changeFields(id, "kunden", input, ben.caller)).ok).toBe(false);
      expect((await changeFields(id, "kunden", { ...input, version: version - 1 }, delegated)).ok).toBe(false);
      expect(targets).toEqual([]);
      const refused = await changeFields(id, "kunden", input, delegated);
      expect(!refused.ok && refused.error.code).toBe("PURGE_HELD");
      expect(targets).toEqual([
        { kind: "schema", baseId: id, version: added.schemaVersion, tables: [{ table: "kunden", tableId, fields: ["notiz"] }] },
      ]);
      expect((await engine()).schema.version).toBe(added.schemaVersion);
      expect((await current.get("kunden", 1))?.notiz).toBe("Held contents");
      expect(await host.copies(id)).toEqual(copies);
      installSchemaHoldGuard(async () => {
        throw new Error("Hold service unavailable");
      });
      const unavailable = await changeFields(id, "kunden", input, delegated);
      expect(!unavailable.ok && unavailable.error.status).toBe(503);
      expect((await current.get("kunden", 1))?.notiz).toBe("Held contents");
      installSchemaHoldGuard(async (target) => {
        targets.push(target);
        return held ? fail({ code: "PURGE_HELD", message: "A Hold protects this table.", status: 409 }) : ok();
      });
      held = false;
      const removed = must(await changeFields(id, "kunden", input, delegated));
      const [migration] = await current.store.query("SELECT actor FROM grids_migrations WHERE version = ?", [removed.schemaVersion]);
      expect(migration?.actor).toBe(`account:${ben.user.id}`);
      held = true;
      installSchemaHoldGuard();
      const unboundTable = await removeTable(id, "kunden", { version: removed.schemaVersion }, delegated);
      expect(!unboundTable.ok && [unboundTable.error.status, unboundTable.error.code]).toEqual([503, "PURGE_GUARD_UNAVAILABLE"]);
      installSchemaHoldGuard(async (target) => {
        targets.push(target);
        return fail({ code: "PURGE_HELD", message: "A Hold protects this table.", status: 409 });
      });
      const refusedTable = await removeTable(id, "kunden", { version: removed.schemaVersion }, delegated);
      expect(!refusedTable.ok && refusedTable.error.code).toBe("PURGE_HELD");
      expect(targets.at(-1)).toEqual({
        kind: "schema",
        baseId: id,
        version: removed.schemaVersion,
        tables: [{ table: "kunden", tableId, fields: null }],
      });
      expect((await engine()).schema.tables.map((table) => table.name)).toEqual(["kunden"]);
      const checked = targets.length;
      const renamed = must(await renameTable(id, "kunden", { version: removed.schemaVersion, name: "Customer label" }, delegated));
      expect(renamed.name).toBe("Customer label");
      expect(targets).toHaveLength(checked);
    } finally {
      installSchemaHoldGuard();
    }
  });

  baseTest("schema Holds cover converted values and removed list columns, while unguarded additions and labels work", async () => {
    const { id, must, version, fields, host, engine, actor } = await restorable("Held field contents");
    const lines: Extract<UiField, { type: "list" }> = {
      id: "lines",
      name: "Lines",
      type: "list",
      maxItems: 10,
      columns: [
        { id: "text", name: "Text", type: "text" },
        { id: "amount", name: "Amount", type: "integer" },
      ],
    };
    installSchemaHoldGuard();
    const added = must(await changeFields(id, "kunden", { version, fields: [fields.name, fields.note, lines] }, anna.caller));
    const renamed = must(await renameTable(id, "kunden", { version: added.schemaVersion, name: "Customers" }, anna.caller));
    const current = await engine();
    await current.update(actor, "kunden", 1, { notiz: "42", lines: [{ text: "Retained", amount: 12 }] });
    const record = await current.get("kunden", 1);
    const backups = await host.copies(id);
    const migrations = await current.store.query("SELECT * FROM grids_migrations");
    const tableId = await activeTableIdentity(current.store, "kunden");
    const targets: SchemaContentTarget[] = [];
    installSchemaHoldGuard(async (target) => {
      targets.push(target);
      return fail({ code: "PURGE_HELD", message: "A Hold protects these values.", status: 409 });
    });
    for (const [next, field] of [
      [[fields.name, { ...fields.note, type: "integer" }, lines], "notiz"],
      [[fields.name, fields.note, { ...lines, columns: lines.columns.slice(0, 1) }], "lines"],
    ] satisfies [UiField[], string][]) {
      installSchemaHoldGuard();
      const unbound = await changeFields(id, "kunden", { version: renamed.schemaVersion, fields: next }, anna.caller);
      expect(!unbound.ok && [unbound.error.status, unbound.error.code]).toEqual([503, "PURGE_GUARD_UNAVAILABLE"]);
      installSchemaHoldGuard(async (target) => {
        targets.push(target);
        return fail({ code: "PURGE_HELD", message: "A Hold protects these values.", status: 409 });
      });
      const result = await changeFields(id, "kunden", { version: renamed.schemaVersion, fields: next }, anna.caller);
      expect(!result.ok && result.error.code).toBe("PURGE_HELD");
      expect(targets.at(-1)).toEqual({
        kind: "schema",
        baseId: id,
        version: renamed.schemaVersion,
        tables: [{ table: "kunden", tableId, fields: [field] }],
      });
      expect(await current.get("kunden", 1)).toEqual(record);
      expect(await host.copies(id)).toEqual(backups);
      expect(await current.store.query("SELECT * FROM grids_migrations")).toEqual(migrations);
    }
  });

  baseTest("schema refusals precede Holds and adding a computed field stays unguarded", async () => {
    const { id, must, version, fields, engine, actor, host } = await restorable("Schema refusal order");
    installSchemaHoldGuard();
    const amount: UiField = { id: "amount", name: "Amount", type: "integer" };
    const added = must(await changeFields(id, "kunden", { version, fields: [fields.name, fields.note, amount] }, anna.caller));
    const current = await engine();
    await current.update(actor, "kunden", 1, { notiz: "not a number", amount: 7 });
    const backups = await host.copies(id);
    const invalid = await changeFields(
      id,
      "kunden",
      { version: added.schemaVersion, fields: [fields.name, { ...fields.note, type: "integer" }, amount] },
      anna.caller,
    );
    expect(!invalid.ok && [invalid.error.status, invalid.error.code]).toEqual([409, "SCHEMA_CONVERSION"]);
    const computed: UiField = {
      id: "double",
      name: "Double",
      type: "formula",
      expression: "Amount * 2",
      result: { type: "decimal", scale: 0 },
      rounding: "half-up",
    };
    const changed = must(
      await changeFields(id, "kunden", { version: added.schemaVersion, fields: [fields.name, fields.note, amount, computed] }, anna.caller),
    );
    expect((await (await engine()).get("kunden", 1))?.double).toBe(14);
    expect(await host.copies(id)).toEqual(backups);
    await (await engine()).delete(actor, "kunden", 1);
    const trashed = await removeTable(id, "kunden", { version: changed.schemaVersion }, anna.caller);
    expect(!trashed.ok && [trashed.error.status, trashed.error.code]).toEqual([409, "SCHEMA_TRASH_SCHEMA"]);
    expect((await engine()).schema.version).toBe(changed.schemaVersion);
    expect(await host.copies(id)).toEqual(backups);
  });

  const restoreEvents = async (id: string) =>
    await sql<{ id: string; payload: { type: string; data: Record<string, unknown> } }[]>`
      SELECT id, payload FROM events.outbox
      WHERE app_id = 'grids' AND kind = 'event' AND payload->'place'->>'id' = ${id} ORDER BY seq`;

  baseTest("repeated restores retain record identities from rows deleted after the backup", async () => {
    const { id, must, version, engine, actor } = await restorable("Reserved identities");
    const before = await engine();
    const old = await before.insert(actor, "kunden", { name: "Deleted after backup" });
    await before.delete(actor, "kunden", old);
    must(await restoreBackup(id, { version, before: version }, anna.caller));
    // Neither generation has this record any more. Each restore must still carry the reservation forward.
    must(await restoreBackup(id, { version: version + 1, before: version + 1 }, anna.caller));
    must(await restoreBackup(id, { version: version + 2, before: version + 2 }, anna.caller));
    const next = await engine();
    const history = await next.audit("kunden", old);
    const fresh = must(await createRecord(id, "kunden", { name: "Different record" }, anna.caller));
    expect(fresh.record.id).toBeGreaterThan(old);
    expect(await next.audit("kunden", old)).toEqual(history);
    const stale = await updateRecord(id, "kunden", String(old), { revision: 0, values: { name: "Stale editor" } }, anna.caller);
    expect(stale.ok ? 200 : stale.error.status).toBe(404);
    expect(must(await getRecord(id, "kunden", String(fresh.record.id), anna.caller)).record.name).toBe("Different record");
    must(await deleteBase(id, anna.caller));
  });

  baseTest("an older backup reserves later IDs for caller transactions and concurrent record creation", async () => {
    const { id, must, version, engine, actor } = await restorable("Concurrent restored identities");
    created.push(id);
    const previous = await engine();
    const old = await previous.insert(actor, "kunden", { name: "Only in the later generation" });
    let duringRestore = 0;
    must(
      await restoreBackup(id, { version, before: version }, anna.caller, {
        drained: async () => {
          duringRestore = await previous.insert(actor, "kunden", { name: "Written after pre-drain, before retirement" });
        },
      }),
    );
    expect(duringRestore).toBeGreaterThan(old);
    const next = await engine();
    expect(await next.get("kunden", old)).toBeNull();
    expect(await next.get("kunden", duringRestore)).toBeNull();
    const stamps =
      "(SELECT now FROM grids_context), (SELECT actor FROM grids_context), (SELECT now FROM grids_context), (SELECT actor FROM grids_context)";
    const snapshot = () =>
      Promise.all([
        next.store.query("SELECT id, name FROM kunden ORDER BY id"),
        next.store.query("SELECT id, row_id, actor, op FROM grids_audit ORDER BY id"),
        next.store.query("SELECT value FROM grids_meta WHERE key = 'record_floor'"),
        next.store.query("SELECT actor, now FROM grids_context"),
      ]);
    const before = await snapshot();
    for (const statement of [
      {
        sql: `INSERT INTO kunden (id, name, created_at, created_by, updated_at, updated_by) VALUES (?, 'Reused', ${stamps})`,
        params: [old],
      },
      { sql: `INSERT INTO kunden (name, created_at, created_by, updated_at, updated_by) VALUES ('Reused', ${stamps})` },
    ]) {
      const error = await next.tx(actor, [statement]).catch((error: unknown) => error);
      expect(codeOf(error)).toBe("record_id");
      expect(await snapshot()).toEqual(before);
    }
    const values = ["First concurrent insert", "Second concurrent insert"];
    const saved = await Promise.all(values.map(async (name) => must(await createRecord(id, "kunden", { name }, anna.caller))));
    expect(new Set(saved.map(({ record }) => record.id)).size).toBe(2);
    for (const [index, { record }] of saved.entries()) {
      const recordId = record.id;
      if (typeof recordId !== "number") throw new Error("Record creation must return a numeric ID.");
      expect(recordId).toBeGreaterThan(duringRestore);
      expect(must(await getRecord(id, "kunden", String(recordId), anna.caller)).record.name).toBe(values[index]);
      expect(await next.audit("kunden", recordId)).toHaveLength(1);
    }
    expect(await next.audit("kunden", old)).toEqual([]);
    expect(await next.audit("kunden", duringRestore)).toEqual([]);
  });

  baseTest("a restored backup reserves identities of tables absent from that backup", async () => {
    const { id, must, version, engine, actor } = await restorable("Recreated table identity");
    const added = must(await addTable(id, { version, name: "Archive" }, anna.caller));
    const before = await engine();
    const old = await before.insert(actor, "archive", {});
    must(await restoreBackup(id, { version: added.schemaVersion, before: version }, anna.caller));
    expect((await engine()).schema.tables.some((table) => table.name === "archive")).toBe(false);
    must(await addTable(id, { version: added.schemaVersion + 1, name: "Archive" }, anna.caller));
    const next = await engine();
    expect(await next.audit("archive", old)).toEqual([]);
    const fresh = must(await createRecord(id, "archive", {}, anna.caller));
    expect(fresh.record.id).toBeGreaterThan(old);
    expect(await next.audit("archive", old)).toEqual([]);
    must(await deleteBase(id, anna.caller));
  });

  baseTest("delivery contention: a second replica waits out a short delivery and publishes within one second", async () => {
    const { id, must, current, engine, actor } = await restorable("Short delivery contention");
    const store = await current();
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    // The other replica's real publication holds the same directory lock until its outbox commit.
    const first = sql.begin(async (tx) => {
      await tx`SELECT id FROM grids.bases WHERE id = ${id}::uuid FOR UPDATE`;
      const batch = await publishStoreChanges(tx, id, store);
      held.resolve();
      await release.promise;
      return batch;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await held.promise;
      await (await engine()).insert(actor, "kunden", { name: "Second replica" });
      const began = performance.now();
      // fixed wait: model an ordinary short delivery transaction, below the 200 ms lock budget.
      timer = setTimeout(() => release.resolve(), 75);
      expect(await deliverChanges(id)).toBeGreaterThan(0);
      expect(performance.now() - began).toBeLessThan(1_000);
      expect((await restoreEvents(id)).map((row) => row.payload.data.change)).toEqual([1, 2]);
    } finally {
      if (timer) clearTimeout(timer);
      release.resolve();
      await acknowledgeChanges(store, await first);
      must(await deleteBase(id, anna.caller));
    }
  });

  baseTest("delivery contention: an expired lock wait retries pending work within one second", async () => {
    const { id, must } = await restorable("Long delivery contention");
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const holder = sql.begin(async (tx) => {
      await tx`SELECT id FROM grids.bases WHERE id = ${id}::uuid FOR UPDATE`;
      held.resolve();
      await release.promise;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await held.promise;
      const began = performance.now();
      // fixed wait: force the first 200 ms lock wait to expire before releasing this longer holder.
      timer = setTimeout(() => release.resolve(), 350);
      await startV2Changes();
      let events = await restoreEvents(id);
      while (events.length === 0 && performance.now() - began < 1_000) {
        await Bun.sleep(10);
        events = await restoreEvents(id);
      }
      expect(events.map((row) => row.payload.data.change)).toEqual([1]);
      expect(performance.now() - began).toBeLessThan(1_000);
    } finally {
      if (timer) clearTimeout(timer);
      release.resolve();
      await holder;
      await stopV2Changes();
      must(await deleteBase(id, anna.caller));
    }
  });

  baseTest(
    "restore delivery: write, restore, write keeps both writes in order and one restore event",
    async () => {
      const { id, must, version, engine, actor } = await restorable("Delivery generations");
      const before = await engine();
      const old = await before.insert(actor, "kunden", { name: "Before" });
      must(await restoreBackup(id, { version, before: version }, anna.caller));
      const next = await engine();
      const fresh = await next.insert(actor, "kunden", { name: "After" });
      // The retired generation's record identities stay reserved, even though its rows are absent now.
      expect(fresh).toBeGreaterThan(old);
      expect(await next.audit("kunden", old)).toEqual([]);
      expect(await deliverChanges(id)).toBe(1);
      expect(await deliverChanges(id)).toBe(0);
      const events = await restoreEvents(id);
      expect(events.map((row) => row.payload.type)).toEqual([
        "grids.record.saved",
        "grids.record.saved",
        "grids.base.restored",
        "grids.record.saved",
      ]);
      expect(events.filter((row) => row.payload.type.endsWith("saved")).map((row) => row.payload.data.record)).toEqual([1, old, fresh]);
      expect(events.filter((row) => row.payload.type.endsWith("saved")).map((row) => row.payload.data.change)).toEqual([1, 2, 3]);
      expect(new Set(events.map((row) => row.id)).size).toBe(4);
      const frames = await sql<{ payload: { d: { type: string; version?: number } } }[]>`
      SELECT payload FROM events.outbox WHERE app_id = 'grids' AND kind = 'live'
      AND ordering_key = ${gridsLiveKey.base(id)} AND payload->'d'->>'type' = 'base.restored'`;
      expect(frames.map((row) => row.payload.d)).toEqual([{ type: "base.restored", version: version + 1 }]);
      must(await deleteBase(id, anna.caller));
    },
    30_000,
  );

  baseTest(
    "restore delivery: a pending fenced write is published exactly once before the restore signal",
    async () => {
      const { id, must, version, generation, engine, actor } = await restorable("Stalled delivery");
      const waiting = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const restoring = restoreBackup(id, { version, before: version }, anna.caller, {
        drained: async () => {
          await (await engine()).insert(actor, "kunden", { name: "Pending" });
        },
        delivering: async () => {
          waiting.resolve();
          await release.promise;
        },
      });
      let result: Awaited<ReturnType<typeof restoreBackup>>;
      try {
        await waiting.promise;
        expect(await generation()).toBe(0);
        // The pre-drain published Mia; Pending has never been published. The final fenced delivery is held above.
        expect((await restoreEvents(id)).map((row) => row.payload.data.change)).toEqual([1]);
        // Ordinary delivery stops waiting after its lock budget rather than blocking throughout the copy/drain.
        expect(await deliverChanges(id)).toBe(0);
      } finally {
        release.resolve();
        result = await restoring;
      }
      must(result);
      const events = await restoreEvents(id);
      expect(events.map((row) => row.payload.type)).toEqual(["grids.record.saved", "grids.record.saved", "grids.base.restored"]);
      expect(events.filter((row) => row.payload.type.endsWith("saved")).map((row) => row.payload.data.change)).toEqual([1, 2]);
      expect(await deliverChanges(id)).toBe(0);
      expect(await restoreEvents(id)).toEqual(events);
      must(await deleteBase(id, anna.caller));
    },
    30_000,
  );

  baseTest(
    "restore delivery: a lost post-commit cursor acknowledgement reports success and does not leak retired GC",
    async () => {
      const { id, must, version, current, fields } = await restorable("Retired delivery GC");
      const old = await current();
      const restored = await restoreBackup(id, { version, before: version }, anna.caller, {
        drained: async () => {
          await (await GridsBase.open(old, frozenClock())).insert({ id: `account:${anna.user.id}` }, "kunden", { name: "Pending" });
        },
        acknowledging: async () => {
          throw new GridsDbError("cursor acknowledgement lost", "unavailable");
        },
      });
      expect(restored.ok).toBe(true);
      expect((await old.query("SELECT CAST(value AS INTEGER) AS n FROM grids_meta WHERE key = 'events_sent'"))[0]!.n).toBe(1);
      // It is still the current backup and cannot go, even though its drain committed with the switch.
      await cleanBaseBackups(id);
      expect((await old.query("SELECT count(*) AS n FROM grids_audit"))[0]!.n).toBe(2);
      must(await changeFields(id, "kunden", { version: version + 1, fields: [fields.name] }, anna.caller));
      await cleanBaseBackups(id);
      // Its committed drain remains authoritative; published history still requires confirmed destruction.
      expect((await old.query("SELECT count(*) AS n FROM grids_audit"))[0]!.n).toBe(2);
      expect((await restoreEvents(id)).map((row) => row.payload.type)).toEqual([
        "grids.record.saved",
        "grids.record.saved",
        "grids.base.restored",
      ]);
      must(await deleteBase(id, anna.caller));
    },
    30_000,
  );

  baseTest(
    "restore delivery: more than a turn of writes during the copy is pre-drained without retry livelock",
    async () => {
      const { id, must, version, current, actor } = await restorable("Copy backlog");
      const writes = CHANGE_BATCH * 10 + 1;
      must(
        await restoreBackup(id, { version, before: version }, anna.caller, {
          built: async () => {
            expect(await deliverChanges(id)).toBe(0);
            await (await current()).transaction([
              { sql: "UPDATE grids_context SET actor = ?, now = ? WHERE id = 1", params: [actor.id, "2026-11-29T12:00:00.000Z"] },
              {
                sql: `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
            INSERT INTO kunden (name, created_at, updated_at, created_by, updated_by)
            SELECT 'Copy ' || i, '2026-11-29T12:00:00.000Z', '2026-11-29T12:00:00.000Z', ?, ? FROM n`,
                params: [writes, actor.id, actor.id],
              },
              { sql: "UPDATE grids_context SET actor = NULL, now = NULL WHERE id = 1" },
            ]);
          },
        }),
      );
      const events = await restoreEvents(id);
      expect(events.length).toBe(writes + 2);
      expect(events.at(-1)!.payload.type).toBe("grids.base.restored");
      expect(events.slice(0, -1).map((row) => row.payload.data.change)).toEqual(Array.from({ length: writes + 1 }, (_, i) => i + 1));
      must(await deleteBase(id, anna.caller));
    },
    60_000,
  );

  baseTest("a removed field comes back with its values; the restore is a version, audited, and can itself be undone", async () => {
    const { id, must, host, version, generation, object, current } = await restorable("Zurück");
    // Only Manage restores, only the newest backup, only from the version the screen shows.
    must(await grantBaseAccess({ baseId: id, principal: { type: "user", userId: ben.user.id }, permission: "read", caller: anna.caller }));
    const sneak = await restoreBackup(id, { version, before: version }, ben.caller);
    expect(sneak.ok ? 200 : sneak.error.status).toBe(403);
    const older = await restoreBackup(id, { version, before: version - 1 }, anna.caller);
    expect(older.ok ? 200 : older.error.status).toBe(409);
    const stale = await restoreBackup(id, { version: version - 1, before: version }, anna.caller);
    expect(stale.ok ? 200 : stale.error.status).toBe(409);

    const restored = must(await restoreBackup(id, { version, before: version }, anna.caller));
    expect(restored.schemaVersion).toBe(version + 1);
    expect(await generation()).toBe(1);
    const back = must(await tableConfig(id, "kunden", anna.caller));
    expect(back.fields.map((f) => f.id)).toEqual(["name", "notiz"]);
    expect(back.versions[0]).toMatchObject({ version: version + 1, steps: [{ kind: "restore", before: version }], backup: true });
    expect(await (await GridsBase.open(await current(), frozenClock())).get("kunden", 1)).toMatchObject({
      name: "Mia",
      notiz: "Stammkundin",
    });
    const [audited] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit.events WHERE action = 'grids.base.restore' AND target_id = ${id}`;
    expect(audited!.n).toBe(1);
    // Both the replaced generation and the published source backup remain retained.
    const first = await object();
    expect(first).toStartWith(`${id}:g1.`);
    expect(await currentBackup(await current())).toBe(id);
    expect(await host.copies(id)).toEqual([`${id}:backup:v${version}`, first]);

    // Undoing the restore brings that generation back as the next one, and removes the field again.
    const undone = must(await restoreBackup(id, { version: version + 1, before: version + 1 }, anna.caller));
    expect(undone.schemaVersion).toBe(version + 2);
    expect(must(await tableConfig(id, "kunden", anna.caller)).fields.map((f) => f.id)).toEqual(["name"]);
    expect(await generation()).toBe(2);
    expect(await object()).toStartWith(`${id}:g2.`);
    expect(await currentBackup(await current())).toBe(first);
    expect(await host.copies(id)).toEqual([`${id}:backup:v${version}`, first, await object()]);
    expect(await (await host.open(id)).query("SELECT 1 AS n")).toEqual([{ n: 1 }]);
    const retained = await host.copies(id);
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
    expect(await host.copies(id)).toEqual(retained);
  });

  baseTest("a write meets a restore that stops after it fenced the base: refused with a reason, never taken and lost", async () => {
    const { id, must, version, engine, current, names, actor } = await restorable("Halten");
    const writer = await engine();
    let release!: () => void;
    let reached!: () => void;
    const fenced = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const restoring = restoreBackup(id, { version, before: version }, anna.caller, {
      fenced: async () => {
        reached();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    });
    await fenced;
    // However long the restore stays here, the retired generation takes no write, through the engine or the API.
    expect(await writer.insert(actor, "kunden", { name: "dazwischen" }).then(() => "ok", codeOf)).toBe("restoring");
    const record = await createRecord(id, "kunden", { name: "dazwischen" }, anna.caller);
    expect(record.ok ? "ok" : [record.error.status, record.error.code]).toEqual([409, "BASE_RESTORING"]);
    release();
    must(await restoring);
    // Nothing was taken in between, so nothing is lost; the restored base takes writes at once.
    expect(await names(await current())).toEqual(["Mia"]);
    must(await createRecord(id, "kunden", { name: "danach" }, anna.caller));
    expect(await names(await current())).toEqual(["Mia", "danach"]);
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
  });

  baseTest("a writer during a whole restore loses nothing it was told: each write is in the base or in its backup", async () => {
    const { id, must, version, engine, current, host, actor } = await restorable("Mitschreiben");
    const writer = await engine();
    const acknowledged: string[] = [];
    const refused = new Set<string>();
    let done = false;
    const restoring = restoreBackup(id, { version, before: version }, anna.caller).finally(() => {
      done = true;
    });
    for (let n = 0; !done && n < 2000; n++) {
      const value = `w${n}`;
      await writer.insert(actor, "kunden", { name: value }).then(
        () => acknowledged.push(value),
        (error: unknown) => refused.add(codeOf(error)),
      );
    }
    must(await restoring);
    const kept = async (store: Awaited<ReturnType<PlatformHost["open"]>>) =>
      (await store.query("SELECT name FROM kunden")).map((row) => String(row.name));
    const backup = await currentBackup(await current());
    const survived = new Set([...(await kept(await current())), ...(await kept(await host.open(backup!)))]);
    expect(acknowledged.filter((value) => !survived.has(value))).toEqual([]);
    expect([...refused].filter((code) => code !== "restoring")).toEqual([]);
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
  });

  baseTest("a restore that fails before its switch changes nothing; a stopped one is let go by the next reader", async () => {
    const { id, must, version, generation, current, host, names } = await restorable("Abgebrochen");
    const before = await host.copies(id);
    const fail = async () => {
      throw new GridsDbError("probe", "unavailable");
    };
    // The next generation is built, then the restore fails: nobody sees it, and the cleanup removes it.
    const warning = spyOn(console, "warn");
    try {
      const built = await restoreBackup(id, { version, before: version }, anna.caller, { built: fail });
      expect(built.ok ? 200 : built.error.status).toBe(503);
      expect(warning).toHaveBeenCalledWith("[grids:v2-restore]", "Backup restore failed", {
        baseId: id,
        before: version,
        version,
        code: "unavailable",
        error: "probe",
      });
    } finally {
      warning.mockRestore();
    }
    // It fails after fencing the current generation: that one takes writes again, the directory never moved.
    const fenced = await restoreBackup(id, { version, before: version }, anna.caller, { fenced: fail });
    expect(fenced.ok ? 200 : fenced.error.status).toBe(503);
    expect(await generation()).toBe(0);
    expect(await host.copies(id)).toEqual(before);
    expect(await names(await current())).toEqual(["Mia"]);
    must(await createRecord(id, "kunden", { name: "weiter" }, anna.caller));

    // A process that stopped right after the fence left its mark and no cleanup: the next reader holds the base's
    // lock, finds the directory still naming that generation, and lets it take writes again.
    expect(await retire(await current(), "stopped")).toBe(true);
    expect(await await GridsBase.open(await host.open(id), frozenClock()).then(() => "open", codeOf)).toBe("moved");
    must(await createRecord(id, "kunden", { name: "wieder" }, anna.caller));
    expect(await names(await current())).toEqual(["Mia", "weiter", "wieder"]);
    // And the next restore goes through.
    must(await restoreBackup(id, { version, before: version }, anna.caller));
    expect(must(await tableConfig(id, "kunden", anna.caller)).fields.map((f) => f.id)).toEqual(["name", "notiz"]);
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
  });

  baseTest("a restore that lost its lock builds only its own copy, never touches what the winner built, and its copy goes", async () => {
    const { id, must, version, object, current, host, names } = await restorable("Verbindung");
    // Restore A read generation 0, lost its lock and goes on in rsql: it builds generation 1 under a name of its own.
    const stale = await host.nextGeneration(id, attemptObject(id, 1, "stale-attempt"));
    // Meanwhile restore B runs through and makes generation 1; A's copy is never what it replaces or names.
    must(await restoreBackup(id, { version, before: version }, anna.caller));
    const won = await object();
    expect(won).toStartWith(`${id}:g1.`);
    expect(won).not.toBe(stale);
    expect(await names(await current())).toEqual(["Mia"]);
    // The cleanup after B took A's copy: same generation as the current one, but not the one the directory names.
    expect(await host.copies(id)).not.toContain(stale);
    expect(await host.copies(id)).toContain(won);
    must(await createRecord(id, "kunden", { name: "weiter" }, anna.caller));
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
  });

  baseTest("a cleanup that lost its lock never removes the generation a restore made meanwhile", async () => {
    const { id, must, version, object, current, host, names } = await restorable("Aufräumen verloren");
    // A cleanup without the lock lists what it sees, stops, a restore makes generation 1, then it goes on: it reads
    // the directory again right before removing, and nothing newer than what it listed is ever a candidate.
    let restored = false;
    await host.cleanBackups(
      id,
      async () => {
        const [row] = await sql<{ generation: number; object: string | null }[]>`
          SELECT generation, object FROM grids.bases WHERE id = ${id}::uuid`;
        return { generation: row!.generation, object: row!.object ?? id };
      },
      {
        paused: async () => {
          restored = (await restoreBackup(id, { version, before: version }, anna.caller)).ok;
        },
      },
    );
    expect(restored).toBe(true);
    expect(await object()).toStartWith(`${id}:g1.`);
    expect(await names(await current())).toEqual(["Mia"]);
    // The generation the restore replaced is its backup and stays too.
    expect(await currentBackup(await current())).toBe(id);
    expect(await names(await host.open(id))).toEqual(["Mia"]);
    must(await createRecord(id, "kunden", { name: "weiter" }, anna.caller));
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
  });

  baseTest("a switch whose answer never arrived keeps the base it made, also once a later restore took it as its backup", async () => {
    const { id, must, version, object, current, host, names } = await restorable("Antwort verloren");
    const lost = async () => {
      throw new GridsDbError("the answer to the commit never arrived", "unavailable");
    };
    // The switch commits, then its answer is lost: the restore reports a failure, but the directory names its copy.
    const first = await restoreBackup(id, { version, before: version }, anna.caller, { switched: lost });
    expect(first.ok ? 200 : first.error.status).toBe(503);
    const made = await object();
    expect(made).toStartWith(`${id}:g1.`);
    expect(await host.copies(id)).toContain(made);
    expect(await names(await current())).toEqual(["Mia"]);
    // The same, but a later restore (undo) ran before the failed one cleaned up: its copy is that restore's backup now.
    const undone = await restoreBackup(id, { version: version + 1, before: version + 1 }, anna.caller, {
      switched: async () => {
        must(await restoreBackup(id, { version: version + 2, before: version + 2 }, anna.caller));
        await lost();
      },
    });
    expect(undone.ok).toBe(false);
    const second = await currentBackup(await current());
    expect(second).toStartWith(`${id}:g2.`);
    expect(await host.copies(id)).toContain(second!);
    expect(await names(await host.open(second!))).toEqual(["Mia"]);
    must(await createRecord(id, "kunden", { name: "weiter" }, anna.caller));
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
  });

  baseTest("trashing a base waits for a restore and preserves its objects; an orphan without a directory row goes", async () => {
    const { id, must, version, host } = await restorable("Löschen");
    let release!: () => void;
    let reached!: () => void;
    const fenced = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const restoring = restoreBackup(id, { version, before: version }, anna.caller, {
      fenced: async () => {
        reached();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    });
    await fenced;
    let deleted = false;
    const deleting = deleteBase(id, anna.caller).finally(() => {
      deleted = true;
    });
    const waiting = async () =>
      (
        await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query LIKE '%grids.bases%FOR UPDATE%'`
      )[0]!.n;
    while (!deleted && (await waiting()) === 0) await Bun.sleep(20);
    expect(deleted).toBe(false);
    release();
    must(await restoring);
    expect((await deleting).ok).toBe(true);
    expect((await host.copies(id)).length).toBeGreaterThan(0);

    // An object whose base has no directory row (a restore that lost its lock after the base was deleted) is swept.
    const orphan = await createBase({ name: "Verwaist" }, anna.caller);
    if (!orphan.ok) throw new Error(orphan.error.message);
    await sql`DELETE FROM grids.bases WHERE id = ${orphan.data.id}::uuid`;
    const gone = async () =>
      (await host.open(orphan.data.id))
        .query("SELECT 1")
        .then(() => false)
        .catch(() => true);
    for (let page = 0; page < 64 && !(await gone()); page++) await sweepOrphanObjects();
    expect(await gone()).toBe(true);
  });

  baseTest("orphan collection preserves import targets through expiry grace and retry", async () => {
    const host = new PlatformHost(async () => 1_048_576);
    const targets: { id: string; object: string; transfer: string; protected: boolean }[] = [];
    for (const [status, age, protectedTarget] of [
      ["uploading", 3600, true],
      ["queued", 3600, true],
      ["running", 3600, true],
      ["failed", 3600, true],
      ["cancelled", 3600, true],
      ["running", -3600, false],
      ["running", -1, true],
      ["ready", 3600, false],
    ] as const) {
      const id = testUuid();
      const transfer = testUuid();
      const object = `${id}:g0.${transfer}`;
      targets.push({ id, object, transfer, protected: protectedTarget });
      await sql`INSERT INTO grids.transfers
        (id, owner, subject, actor_id, request_key, kind, target_base_id, name, file_name, max_bytes, reserved_bytes, status, expires_at)
        VALUES (${transfer}::uuid, ${"account:" + anna.user.id}, '{}'::jsonb, ${"account:" + anna.user.id}, ${testUuid()}::uuid,
          'import', ${id}::uuid, 'Fixture', 'fixture.sqlite', 1048576, 1048576, ${status},
          now() + ${age} * interval '1 second')`;
      await GridsBase.create(host, object, { version: 1, tables: [] }, frozenClock());
    }
    const exists = (id: string) =>
      host
        .open(id)
        .then((store) => store.query("SELECT 1"))
        .then(
          () => true,
          () => false,
        );
    try {
      // Two complete prefix cycles also cover a cursor left by a previous collection.
      for (let page = 0; page < 32; page++) await sweepOrphanObjects();
      for (const target of targets) expect(await exists(target.object)).toBe(target.protected);
      const meter = await meterSql();
      try {
        const counts = [];
        for (let prefix = 0; prefix < 16; prefix++) counts.push((await meter.during(() => sweepOrphanObjects())).length);
        // One bounded installation cleanup, one platform object listing and one combined directory/import-target lookup.
        expect(Math.max(...counts)).toBe(3);
      } finally {
        await meter.close();
      }
      await sql`UPDATE grids.transfers SET expires_at = now() - interval '1 hour'
        WHERE id IN ${sql(targets.map((target) => target.transfer))}`;
      for (let page = 0; page < 32; page++) await sweepOrphanObjects();
      for (const target of targets) expect(await exists(target.object)).toBe(false);
    } finally {
      for (const target of targets) await host.remove(target.object, { backup: false });
      await sql`DELETE FROM grids.transfers WHERE id IN ${sql(targets.map((target) => target.transfer))}`;
    }
  });

  baseTest("a base names its managers; a Code account is named as the platform names it", async () => {
    const base = await createBase({ name: "Verwaltung" }, anna.caller);
    if (!base.ok) throw new Error(base.error.message);
    created.push(base.data.id);
    expect(await listV2BaseManagers({ id: base.data.id, limit: 50 }, new AbortController().signal)).toEqual([anna.user.id]);
    const code = testUuid();
    await sql`INSERT INTO auth.service_accounts (id, name, kind, title) VALUES (${code}::uuid, ${`code:grids.base:${code}`}, 'code', 'Geheime Basis')`;
    const named = await people([`service_account:${code}`]);
    expect(named.get(`service_account:${code}`)).toMatchObject({ kind: "code" });
    expect(named.get(`service_account:${code}`)!.name).not.toContain("Geheime Basis");
    // the access list says the same in the viewer's language, not always in English
    const [grant] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (service_account_id, permission) VALUES (${code}::uuid, 'read') RETURNING id`;
    await sql`INSERT INTO grids.base_access (base_id, access_id) VALUES (${base.data.id}::uuid, ${grant!.id}::uuid)`;
    const nameIn = async (locale: string) =>
      (await listBaseAccess(base.data.id, undefined, locale)).find((entry) => entry.id === grant!.id)?.displayName;
    expect([await nameIn("de"), await nameIn("en")]).toEqual(["Code eines Objekts", "Code of a resource"]);
  });
  // Core resolves who may grant access from these managers: groups count through their nesting as they stand now, and a
  // grant to everyone signed in pages by user ID.
  baseTest("a base's managers follow nested groups as they stand and page by user ID", async () => {
    const base = await createBase({ name: "Gruppen" }, anna.caller);
    if (!base.ok) throw new Error(base.error.message);
    created.push(base.data.id);
    const managers = (input: { afterId?: string; userId?: string; limit: number }) =>
      listV2BaseManagers({ id: base.data.id, ...input }, new AbortController().signal);
    const link = async (accessId: string) =>
      sql`INSERT INTO grids.base_access (base_id, access_id) VALUES (${base.data.id}::uuid, ${accessId}::uuid)`;
    const suffix = testUuid().slice(0, 8);
    const [parent] = await sql<{ id: string }[]>`
      INSERT INTO auth.groups (cn, name, provider) VALUES (${`managers-parent-${suffix}`}, ${`managers-parent-${suffix}`}, 'local') RETURNING id`;
    const [child] = await sql<{ id: string }[]>`
      INSERT INTO auth.groups (cn, name, provider) VALUES (${`managers-child-${suffix}`}, ${`managers-child-${suffix}`}, 'local') RETURNING id`;
    await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parent!.id}::uuid, ${child!.id}::uuid)`;
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${ben.user.id}::uuid, ${child!.id}::uuid)`;
    const [group] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (group_id, permission) VALUES (${parent!.id}::uuid, 'admin') RETURNING id`;
    await link(group!.id);
    const meter = await meterSql();
    try {
      const reads = await meter.during(async () => {
        expect((await managers({ limit: 50 })).sort()).toEqual([anna.user.id, ben.user.id].sort());
      });
      // One shared grant decision for both managers, regardless of direct or inherited access.
      expect(reads.filter((query) => query.includes("s.position::int"))).toHaveLength(1);
    } finally {
      await meter.close();
    }
    await sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${ben.user.id}::uuid AND group_id = ${child!.id}::uuid`;
    expect(await managers({ limit: 50 })).toEqual([anna.user.id]);

    const [everyone] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (authenticated_only, permission) VALUES (true, 'admin') RETURNING id`;
    await link(everyone!.id);
    expect(await managers({ limit: 50, userId: ben.user.id })).toEqual([ben.user.id]);
    const [first] = await managers({ limit: 1 });
    const [second] = await managers({ limit: 1, afterId: first });
    expect(first! < second!).toBe(true);
  });
  baseTest("a change that waited for the base counts Manage as it stands when the base is its turn", async () => {
    const created = await createBase({ name: "Warten" }, anna.caller);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.data.id;
    const table = await addTable(id, { version: created.data.schemaVersion, name: "Kunden" }, anna.caller);
    if (!table.ok) throw new Error(table.error.message);
    const version = table.data.schemaVersion;
    const grant = await grantBaseAccess({
      baseId: id,
      principal: { type: "user", userId: ben.user.id },
      permission: "admin",
      caller: anna.caller,
    });
    if (!grant.ok) throw new Error(grant.error.message);
    let release!: () => void;
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const held = sql.begin(async (tx) => {
      await tx`SELECT id FROM grids.bases WHERE id = ${id}::uuid FOR UPDATE`;
      locked();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    await isLocked;
    const renaming = renameTable(id, "kunden", { version, name: "Kundschaft" }, ben.caller);
    // Ben's change now waits for the base; meanwhile he is lowered to Read.
    const waiting = async () =>
      (
        await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query LIKE '%grids.bases%FOR UPDATE%'`
      )[0]!.n;
    while ((await waiting()) === 0) await Bun.sleep(20);
    await sql`UPDATE auth.access SET permission = 'read' WHERE id = ${grant.data.id}::uuid`;
    release();
    await held;
    const renamed = await renaming;
    expect(renamed.ok ? 200 : renamed.error.status).toBe(403);
    const after = await getBase(id, anna.caller);
    expect(after.ok && after.data.tables.map((t) => t.label)).toEqual(["Kunden"]);
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
  });
  baseTest("records: written with one permission check, read as pages with groups, never overwritten unseen", async () => {
    const created = await createBase({ name: "Datensätze" }, anna.caller);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.data.id;
    const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    };
    let version = must(await addTable(id, { version: created.data.schemaVersion, name: "Kunden" }, anna.caller)).schemaVersion;
    version = must(
      await changeFields(
        id,
        "kunden",
        {
          version,
          fields: [
            { id: "name", name: "Name", type: "text", required: true },
            { id: "stufe", name: "Stufe", type: "select", options: ["a", "b"] },
            { id: "umsatz", name: "Umsatz", type: "money", currency: "EUR" },
          ],
        },
        anna.caller,
      ),
    ).schemaVersion;
    const mia = must(await createRecord(id, "kunden", { name: "Mia", stufe: "a", umsatz: 1000 }, anna.caller)).record;
    must(await createRecord(id, "kunden", { name: "Tom", stufe: "b", umsatz: 250 }, anna.caller));
    must(await createRecord(id, "kunden", { name: "Ida", stufe: "a", umsatz: 50 }, anna.caller));
    const missing = await createRecord(id, "kunden", { stufe: "a" }, anna.caller);
    expect(missing.ok ? "ok" : [missing.error.status, missing.error.code]).toEqual([400, "REQUIRED"]);

    const page = must(await recordPage(id, "kunden", { group: "stufe", sort: { field: "name", direction: "asc" } }, anna.caller));
    expect([page.total, page.matching, page.rows.map((r) => r.name)]).toEqual([3, 3, ["Ida", "Mia", "Tom"]]);
    expect(page.groups).toEqual([
      { key: "a", count: 2, sums: { umsatz: 1050 } },
      { key: "b", count: 1, sums: { umsatz: 250 } },
    ]);
    expect(page.people[`account:${anna.user.id}`]?.name).toBe(anna.user.displayName);
    const filtered = must(await recordPage(id, "kunden", { filters: [{ field: "name", contains: "i" }] }, anna.caller));
    expect(filtered.matching).toBe(2);

    // Reading needs Read, writing Write; a record changed since it was read comes back as it is now.
    must(await grantBaseAccess({ baseId: id, principal: { type: "user", userId: ben.user.id }, permission: "read", caller: anna.caller }));
    expect(must(await getRecord(id, "kunden", String(mia.id), ben.caller)).record.name).toBe("Mia");
    const readerWrites = await updateRecord(
      id,
      "kunden",
      String(mia.id),
      { revision: Number(mia.revision), values: { stufe: "b" } },
      ben.caller,
    );
    expect(readerWrites.ok ? 200 : readerWrites.error.status).toBe(403);
    const changed = must(
      await updateRecord(id, "kunden", String(mia.id), { revision: Number(mia.revision), values: { umsatz: 1200 } }, anna.caller),
    );
    const stale = await updateRecord(id, "kunden", String(mia.id), { revision: Number(mia.revision), values: { umsatz: 1 } }, anna.caller);
    expect(stale.ok ? "ok" : [stale.error.status, stale.error.code, stale.error.current?.umsatz]).toEqual([409, "RECORD_CHANGED", 1200]);
    const staleDelete = await deleteRecord(id, "kunden", String(mia.id), { revision: Number(mia.revision) }, anna.caller);
    expect(staleDelete.ok ? 200 : staleDelete.error.status).toBe(409);

    // Postgres per request: a write is its permission check alone; a read adds the names of the people it shows.
    const meter = await meterSql();
    try {
      const count = async (work: () => Promise<unknown>) => (await meter.during(work)).length;
      expect(await count(() => createRecord(id, "kunden", { name: "Ole" }, anna.caller))).toBe(1);
      expect(
        await count(() =>
          updateRecord(id, "kunden", String(mia.id), { revision: Number(changed.record.revision), values: { stufe: "a" } }, anna.caller),
        ),
      ).toBe(1);
      expect(await count(() => recordPage(id, "kunden", { group: "stufe" }, anna.caller))).toBe(2);
      expect(await count(() => getRecord(id, "kunden", String(mia.id), anna.caller))).toBe(2);
      const current = must(await getRecord(id, "kunden", String(mia.id), anna.caller)).record;
      expect(await count(() => deleteRecord(id, "kunden", String(mia.id), { revision: Number(current.revision) }, anna.caller))).toBe(1);
    } finally {
      await meter.close();
    }
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
  });

  baseTest(
    "records with long titles: the base home and a page that points to them read, each title cut to what a title holds",
    async () => {
      const created = await createBase({ name: "Lange Titel" }, anna.caller);
      if (!created.ok) throw new Error(created.error.message);
      const id = created.data.id;
      const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
        if (!result.ok) throw new Error(result.error.message);
        return result.data;
      };
      let version = must(await addTable(id, { version: created.data.schemaVersion, name: "Notizen" }, anna.caller)).schemaVersion;
      version = must(await addTable(id, { version, name: "Aufgaben" }, anna.caller)).schemaVersion;
      version = must(
        await changeFields(id, "notizen", { version, fields: [{ id: "titel", name: "Titel", type: "text", required: true }] }, anna.caller),
      ).schemaVersion;
      must(
        await changeFields(
          id,
          "aufgaben",
          { version, fields: [{ id: "notiz", name: "Notiz", type: "reference", table: "Notizen" }] },
          anna.caller,
        ),
      );
      // Five titles of 215 KiB each: whole, the base's latest writes and a page of their references are more than one
      // answer may hold (1 MiB), as the base GR-UI met in #5463.
      const long = (n: number) => `Notiz ${n} `.padEnd(215 * 1024, "x");
      const notes = [];
      for (const n of [1, 2, 3, 4, 5]) notes.push(must(await createRecord(id, "notizen", { titel: long(n) }, anna.caller)).record);
      for (const note of notes) must(await createRecord(id, "aufgaben", { notiz: Number(note.id) }, anna.caller));
      // the five latest writes of the base are the notes again, each with its long title
      for (const [i, note] of notes.entries())
        must(
          await updateRecord(
            id,
            "notizen",
            String(note.id),
            { revision: Number(note.revision), values: { titel: long(11 + i) } },
            anna.caller,
          ),
        );

      // the base home names its latest writes, each by its title cut to 500 characters
      const base = must(await getBase(id, anna.caller));
      expect(base.activity.map((write) => [write.table, write.title?.length, write.title?.slice(0, 8)])).toEqual([
        ["notizen", 500, "Notiz 15"],
        ["notizen", 500, "Notiz 14"],
        ["notizen", 500, "Notiz 13"],
        ["notizen", 500, "Notiz 12"],
        ["notizen", 500, "Notiz 11"],
      ]);
      // the table page reads, and its references are named by their cut titles
      const page = must(await recordPage(id, "aufgaben", {}, anna.caller));
      expect(
        Object.entries(page.titles.notiz ?? {})
          .sort(([a], [b]) => Number(a) - Number(b))
          .map(([, title]) => [title.length, title.slice(0, 8)]),
      ).toEqual([
        [500, "Notiz 11"],
        [500, "Notiz 12"],
        [500, "Notiz 13"],
        [500, "Notiz 14"],
        [500, "Notiz 15"],
      ]);
      // a reference picker reads only the titles, cut, where it read whole records before
      const offered = must(await recordTitles(id, "notizen", { search: "notiz 1", limit: 50 }, anna.caller));
      expect(offered.items.map((item) => [String(item.title).length, String(item.title).slice(0, 8)])).toEqual([
        [500, "Notiz 11"],
        [500, "Notiz 12"],
        [500, "Notiz 13"],
        [500, "Notiz 14"],
        [500, "Notiz 15"],
      ]);
      expect((await deleteBase(id, anna.caller)).ok).toBe(true);
    },
  );

  baseTest(
    "many long titles: a page grouped by a reference, a long page and a picker take only the titles one answer holds",
    async () => {
      const created = await createBase({ name: "Viele Titel" }, anna.caller);
      if (!created.ok) throw new Error(created.error.message);
      const id = created.data.id;
      const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
        if (!result.ok) throw new Error(result.error.message);
        return result.data;
      };
      let version = must(await addTable(id, { version: created.data.schemaVersion, name: "Notizen" }, anna.caller)).schemaVersion;
      version = must(await addTable(id, { version, name: "Aufgaben" }, anna.caller)).schemaVersion;
      version = must(
        await changeFields(id, "notizen", { version, fields: [{ id: "titel", name: "Titel", type: "text", required: true }] }, anna.caller),
      ).schemaVersion;
      must(
        await changeFields(
          id,
          "aufgaben",
          { version, fields: [{ id: "notiz", name: "Notiz", type: "reference", table: "Notizen" }] },
          anna.caller,
        ),
      );
      // 400 notes whose titles are 500 times "<", which rsql writes as six bytes each: their cut titles alone are
      // about 1.2 MB, more than one answer holds (1 MiB), and one task points to each note
      const COUNT = 400;
      const batch = async (n: number, write: (i: number) => Promise<unknown>) => {
        for (let from = 0; from < n; from += 50)
          await Promise.all(Array.from({ length: Math.min(50, n - from) }, (_, i) => write(from + i)));
      };
      const notes: number[] = [];
      await batch(COUNT, async (i) => {
        notes[i] = Number(
          must(await createRecord(id, "notizen", { titel: `${String(i).padStart(3, "0")}${"<".repeat(600)}` }, anna.caller)).record.id,
        );
      });
      await batch(COUNT, async (i) => must(await createRecord(id, "aufgaben", { notiz: notes[i]! }, anna.caller)));
      const named = (page: { titles: Record<string, Record<string, string>> }) => Object.entries(page.titles.notiz ?? {});

      // grouped by the reference: every group's key may want its title, the page's one row first
      const grouped = must(await recordPage(id, "aufgaben", { group: "notiz", limit: 1 }, anna.caller));
      expect(grouped.groups.length).toBe(COUNT);
      const row = String(grouped.rows[0]?.notiz);
      expect(named(grouped).length).toBeGreaterThan(0);
      expect(named(grouped).length).toBeLessThan(COUNT);
      expect(grouped.titles.notiz?.[row]?.length).toBe(500);
      // a long page without groups: its rows' titles, as many as the answer holds
      const long = must(await recordPage(id, "aufgaben", { limit: 1000 }, anna.caller));
      expect(long.rows.length).toBe(COUNT);
      expect(named(long).length).toBeGreaterThan(0);
      expect(named(long).length).toBeLessThan(COUNT);
      expect(named(long).every(([, title]) => title.length === 500)).toBe(true);
      // a picker: the titles in their order, as many as the answer holds
      const offered = must(await recordTitles(id, "notizen", { limit: 1000 }, anna.caller)).items;
      expect(offered.length).toBeGreaterThan(0);
      expect(offered.length).toBeLessThan(COUNT);
      expect(offered.slice(0, 2).map((item) => String(item.title).slice(0, 4))).toEqual(["000<", "001<"]);
      // Postgres per picker search: the same statements for one title as for as many as the answer holds
      const meter = await meterSql();
      try {
        const count = async (work: () => Promise<unknown>) => (await meter.during(work)).length;
        const few = await count(() => recordTitles(id, "notizen", { search: "001", limit: 5 }, anna.caller));
        const many = await count(() => recordTitles(id, "notizen", { limit: 1000 }, anna.caller));
        expect(few).toBeGreaterThan(0);
        expect(many).toBe(few);
      } finally {
        await meter.close();
      }
      expect((await deleteBase(id, anna.caller)).ok).toBe(true);
    },
    120_000,
  );

  baseTest("a table's next page continues after the last row it showed, within its group, and costs what the first costs", async () => {
    const created = await createBase({ name: "Weitere Seiten" }, anna.caller);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.data.id;
    const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    };
    const version = must(await addTable(id, { version: created.data.schemaVersion, name: "Kunden" }, anna.caller)).schemaVersion;
    must(
      await changeFields(
        id,
        "kunden",
        {
          version,
          fields: [
            { id: "name", name: "Name", type: "text" },
            { id: "stufe", name: "Stufe", type: "select", options: ["a", "b"] },
          ],
        },
        anna.caller,
      ),
    );
    for (let n = 0; n < 7; n++) must(await createRecord(id, "kunden", { name: `Kunde ${n}`, stufe: n % 2 ? "a" : "b" }, anna.caller));
    // the table's "N weitere": grouped and ordered as the screen asks, three to a page, each after the last row before
    const query: PageQuery = { sort: { field: "name", direction: "asc" }, group: "stufe", limit: 3 };
    const read = async (after?: PageCursor) => must(await recordPage(id, "kunden", { ...query, ...(after ? { after } : {}) }, anna.caller));
    const shown: string[] = [];
    let page = await read();
    shown.push(...page.rows.map((row) => String(row.name)));
    // each page says whether records follow it, and the screen goes on while they do
    const more = [page.more];
    while (page.more) {
      page = await read(cursorOf(query, page.rows.at(-1)!));
      expect(page.matching).toBe(7);
      shown.push(...page.rows.map((row) => String(row.name)));
      more.push(page.more);
    }
    expect(shown).toEqual(["Kunde 1", "Kunde 3", "Kunde 5", "Kunde 0", "Kunde 2", "Kunde 4", "Kunde 6"]);
    expect(more).toEqual([true, true, false]);
    // a record shown on the first page is deleted before the next: six match, and six are shown after two pages, yet one
    // follows them; counting the shown rows against the matching ones ended the list there
    const opening = await read();
    const gone = opening.rows.find((row) => row.name === "Kunde 3")!;
    must(await deleteRecord(id, "kunden", String(gone.id), { revision: Number(gone.revision) }, anna.caller));
    const second = await read(cursorOf(query, opening.rows.at(-1)!));
    expect(second.rows.map((row) => row.name)).toEqual(["Kunde 0", "Kunde 2", "Kunde 4"]);
    expect({ matching: second.matching, more: second.more }).toEqual({ matching: 6, more: true });
    const third = await read(cursorOf(query, second.rows.at(-1)!));
    expect({ rows: third.rows.map((row) => row.name), more: third.more }).toEqual({ rows: ["Kunde 6"], more: false });
    // Postgres per page: the next page reads with the caller's rights as the first does, no statement more
    const first = await read();
    const meter = await meterSql();
    try {
      const statements = {
        first: (await meter.during(() => read())).length,
        next: (await meter.during(() => read(cursorOf(query, first.rows.at(-1)!)))).length,
      };
      expect(statements).toEqual({ first: NEXT_PAGE_STATEMENTS, next: NEXT_PAGE_STATEMENTS });
    } finally {
      await meter.close();
    }
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
  });

  baseTest("records over the API: a read-only key queries, an empty record is made, a value of the wrong kind is a 400", async () => {
    const created = await createBase({ name: "Über die API" }, anna.caller);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.data.id;
    const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    };
    const version = must(await addTable(id, { version: created.data.schemaVersion, name: "Notizen" }, anna.caller)).schemaVersion;
    must(
      await changeFields(
        id,
        "notizen",
        {
          version,
          fields: [
            { id: "text", name: "Text", type: "text" },
            { id: "stufe", name: "Stufe", type: "select", options: ["a", "b"] },
          ],
        },
        anna.caller,
      ),
    );
    const accountId = crypto.randomUUID();
    await sql`INSERT INTO auth.service_accounts (id, name, kind) VALUES (${accountId}::uuid, 'Grids v2 Leser', 'standalone')`;
    must(
      await grantBaseAccess({
        baseId: id,
        principal: { type: "service_account", serviceAccountId: accountId },
        permission: "write",
        caller: anna.caller,
      }),
    );
    const call = async (scopes: string[], path: string, body: unknown) => {
      const token = await serviceAccountCredentials.createApiToken({ serviceAccountId: accountId, name: `Grids v2 ${scopes}`, scopes });
      if (!token.ok) throw new Error(token.error.message);
      return v2Router.request(`/api/grids/bases/${id}/tables/notizen/records${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token.data.token}`,
          "content-type": "application/json",
          "x-forwarded-for": uniqueCallerAddress(),
        },
        body: JSON.stringify(body),
      });
    };
    // A query only reads: a key that may only read sends it; creating stays a write.
    expect((await call(["grids:read"], "/query", {})).status).toBe(200);
    expect((await call(["grids:read"], "", { values: {} })).status).toBe(403);
    // A record that names no field is a record; an object for a text field is refused with a code, not a crash.
    const empty = await call(["grids:write"], "", { values: {} });
    expect(empty.status).toBe(200);
    expect(((await empty.json()) as { record: { text: unknown } }).record.text).toBeNull();
    const wrong = await call(["grids:write"], "", { values: { text: { a: 1 } } });
    expect([wrong.status, ((await wrong.json()) as { code: string }).code]).toEqual([400, "VALUE"]);
    // A board's column read from its start (`inGroup`) is the page's own bound beside the person's filters: it reads
    // with the 20 filters a view may hold, and a 21st filter is still refused
    must(await createRecord(id, "notizen", { text: "Notiz a", stufe: "a" }, anna.caller));
    must(await createRecord(id, "notizen", { text: "Notiz b", stufe: "b" }, anna.caller));
    const twenty = Array.from({ length: 20 }, () => ({ field: "text", contains: "Notiz" }));
    const column = await call(["grids:read"], "/query", {
      filters: twenty,
      group: "stufe",
      inGroup: { key: "b" },
      perGroup: 20,
      limit: 20,
    });
    expect(column.status).toBe(200);
    expect(((await column.json()) as { rows: { text: string }[] }).rows.map((row) => row.text)).toEqual(["Notiz b"]);
    const more = await call(["grids:read"], "/query", { filters: [...twenty, twenty[0]], group: "stufe", inGroup: { key: "b" } });
    expect(more.status).toBe(400);
    expect((await call(["grids:read"], "/query", { inGroup: { key: "b" } })).status).toBe(400);
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
    await sql`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
  });

  baseTest("every change cleans copies best effort; an unreachable copy does not block trash", async () => {
    const created = await createBase({ name: "Aufräumen" }, anna.caller);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.data.id;
    const host = new PlatformHost(async () => 1_048_576);
    const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    };
    const name = { id: "name", name: "Name", type: "text" as const };
    const note = { id: "notiz", name: "Notiz", type: "text" as const };
    let version = must(await addTable(id, { version: created.data.schemaVersion, name: "Kunden" }, anna.caller)).schemaVersion;
    version = must(await changeFields(id, "kunden", { version, fields: [name, note] }, anna.caller)).schemaVersion;
    version = must(await changeFields(id, "kunden", { version, fields: [name] }, anna.caller)).schemaVersion;
    // A copy the platform knows but cannot reach: it stays, and nothing about the change fails.
    await sql`INSERT INTO rsql.namespaces(app_id, object_id, namespace, server_url)
      VALUES ('grids', ${`${id}:backup:unreachable`}, ${`unreachable_${id.slice(0, 8)}`}, 'http://elsewhere.test')`;
    version = must(await changeFields(id, "kunden", { version, fields: [name, note] }, anna.caller)).schemaVersion;
    expect((await host.copies(id)).sort()).toEqual([`${id}:backup:unreachable`, `${id}:backup:v${version - 1}`].sort());
    // Trashing only fences the current file; the unreachable copy remains retained.
    const retained = await host.copies(id);
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
    expect((await getBase(id, anna.caller)).ok).toBe(false);
    expect(await host.copies(id)).toEqual(retained);
    await sql`DELETE FROM rsql.namespaces WHERE app_id = 'grids' AND object_id = ${`${id}:backup:unreachable`}`;
    await host.remove(id);
    expect(await host.copies(id)).toEqual([]);
  });

  baseTest(
    "record changes: open screens follow behind access changes, app events come from the audit log, each change once",
    async () => {
      const created = await createBase({ name: "Mitlesen" }, anna.caller);
      if (!created.ok) throw new Error(created.error.message);
      const id = created.data.id;
      const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
        if (!result.ok) throw new Error(result.error.message);
        return result.data;
      };
      const version = must(await addTable(id, { version: created.data.schemaVersion, name: "Kunden" }, anna.caller)).schemaVersion;
      must(await changeFields(id, "kunden", { version, fields: [{ id: "name", name: "Name", type: "text" }] }, anna.caller));
      const key = gridsLiveKey.base(id);
      const store = () => new PlatformHost(async () => 1_048_576).open(id);
      const viewer = (caller: BaseCaller, name: string): LiveViewer => ({ id: name, ...caller, scopes: [] });
      const viewers = [viewer(anna.caller, "anna"), viewer(ben.caller, "ben")];
      // A first call warms the caches every request shares.
      await gridsLiveChannels.base.authorize(key, viewers);
      const meter = await meterSql();
      try {
        // Who may follow the base is decided for all viewers in one statement, once per subscription.
        let allowed: ReadonlySet<string> = new Set();
        expect(
          await meter.during(async () => {
            allowed = await gridsLiveChannels.base.authorize(key, viewers);
          }),
        ).toHaveLength(1);
        expect([...allowed]).toEqual(["anna"]);
        const grant = must(
          await grantBaseAccess({ baseId: id, principal: { type: "user", userId: ben.user.id }, permission: "read", caller: anna.caller }),
        );
        expect([...(await gridsLiveChannels.base.authorize(key, viewers))].sort()).toEqual(["anna", "ben"]);
        // Taking the grant back tells open screens in its own transaction; a record change after it reaches them
        // through the same ordered outbox, behind the access event, never ahead of it.
        must(await revokeBaseAccess({ baseId: id, accessId: grant.id, caller: anna.caller }));
        const mia = must(await createRecord(id, "kunden", { name: "Mia" }, anna.caller)).record;
        expect(await deliverChanges(id)).toBe(1);
        const live = await sql<{ payload: Record<string, unknown> }[]>`
          SELECT payload FROM events.outbox WHERE app_id = 'grids' AND kind = 'live' AND ordering_key = ${key} ORDER BY seq`;
        expect(live.map((row) => row.payload).slice(-2)).toEqual([
          { v: 1, k: key, a: true },
          { v: 1, k: key, d: { type: "record.saved", table: "kunden", record: Number(mia.id), revision: 0 } },
        ]);

        // An open screen, once subscribed, gets every update of its base without a single statement.
        const topic = createMemoryLiveTopic();
        const engine = createLiveEngine({ appId: "grids", topic: () => topic, channels: gridsLiveChannels });
        const frames: { t: string; data?: unknown }[] = [];
        const ready = Promise.withResolvers<void>();
        const arrivals = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
        const socket = engine.open(
          {
            send: (frame) => {
              const received: { t: string; data?: unknown } = JSON.parse(frame);
              frames.push(received);
              if (received.t === "ready") ready.resolve();
              if (received.t === "event") arrivals[frames.filter((item) => item.t === "event").length - 1]?.resolve();
            },
            close: () => {},
            getBufferedAmount: () => 0,
          },
          viewers[0]!,
          async () => viewers[0]!,
        );
        socket.message(JSON.stringify({ t: "sub", id: "base", channel: "base", scope: { base: id }, after: await topic.head() }));
        await ready.promise;
        for (const [n, arrival] of arrivals.entries()) {
          const data = { type: "record.saved", table: "kunden", record: Number(mia.id), revision: n };
          expect(
            await meter.during(async () => {
              topic.publish({ v: 1, k: key, d: data });
              await arrival.promise;
            }),
          ).toEqual([]);
          expect(frames.filter((frame) => frame.t === "event").at(-1)?.data).toEqual(data);
        }
        socket.closed();
        engine.stop();
      } finally {
        await meter.close();
      }

      // App events: the writes' own audit rows, sent after the commit, in order, each change once.
      await (await store()).transaction([{ sql: "UPDATE grids_meta SET value = '0' WHERE key = 'events_sent'" }]);
      await sql`DELETE FROM events.outbox WHERE app_id = 'grids' AND kind = 'event' AND payload->'place'->>'id' = ${id}`;
      const tom = must(await createRecord(id, "kunden", { name: "Tom" }, anna.caller)).record;
      const mia = must(await recordPage(id, "kunden", { filters: [{ field: "name", contains: "Mia" }] }, anna.caller)).rows[0]!;
      must(await updateRecord(id, "kunden", String(mia.id), { revision: Number(mia.revision), values: { name: "Mia K." } }, anna.caller));
      must(await deleteRecord(id, "kunden", String(tom.id), { revision: Number(tom.revision) }, anna.caller));
      const events = async () =>
        (
          await sql<{ payload: { type: string; data: Record<string, unknown> } }[]>`
          SELECT payload FROM events.outbox WHERE app_id = 'grids' AND kind = 'event' AND payload->'place'->>'id' = ${id} ORDER BY seq`
        ).map((row) => [row.payload.type, row.payload.data]);
      expect(await deliverChanges(id)).toBe(4);
      const sent = [
        ["grids.record.saved", { table: "kunden", record: Number(mia.id), revision: 0, created: true, change: 1 }],
        ["grids.record.saved", { table: "kunden", record: Number(tom.id), revision: 0, created: true, change: 2 }],
        ["grids.record.saved", { table: "kunden", record: Number(mia.id), revision: 1, created: false, change: 3 }],
        ["grids.record.deleted", { table: "kunden", record: Number(tom.id), change: 4, action: "trash" }],
      ];
      expect(await events()).toEqual(sent);
      expect(await deliverChanges(id)).toBe(0);
      // A delivery cut off before it moved the cursor publishes the same changes again under the same event IDs:
      // the platform keeps the first, so nothing runs twice.
      await (await store()).transaction([{ sql: "UPDATE grids_meta SET value = '2' WHERE key = 'events_sent'" }]);
      expect(await deliverChanges(id)).toBe(2);
      expect(await events()).toEqual(sent);
      // A long backlog goes out a bounded batch at a time.
      for (let n = 0; n < CHANGE_BATCH + 1; n++) must(await createRecord(id, "kunden", { name: `R${n}` }, anna.caller));
      expect(await deliverChanges(id)).toBe(CHANGE_BATCH);
      expect(await deliverChanges(id)).toBe(1);
      await sql`DELETE FROM events.outbox WHERE app_id = 'grids' AND payload->'place'->>'id' = ${id}`;
      expect((await deleteBase(id, anna.caller)).ok).toBe(true);
    },
    60_000,
  );

  baseTest("the sweep finds every base page by page; a page it could not read is read again on the next tick", async () => {
    const created = await createBase({ name: "Gefegt" }, anna.caller);
    if (!created.ok) throw new Error(created.error.message);
    const asked: string[] = [];
    const fail = async (after: string): Promise<{ id: string }[]> => {
      asked.push(after);
      throw new Error("Postgres is away");
    };
    await expect(sweepPage(fail)).rejects.toThrow("Postgres is away");
    // The next tick starts where the failed one did, and the page it reads names the base.
    const found = await sweepPage(async (after) => {
      asked.push(after);
      return sql<{ id: string }[]>`SELECT id::text AS id FROM grids.bases WHERE id > ${after}::uuid ORDER BY id LIMIT 500`;
    });
    expect(asked[1]).toBe(asked[0]!);
    expect(found).toContain(created.data.id);
    expect((await deleteBase(created.data.id, anna.caller)).ok).toBe(true);
  });

  baseTest(
    "a change waits for working-copy cleanup while both published backups survive",
    async () => {
      const created = await createBase({ name: "Gleichzeitig" }, anna.caller);
      if (!created.ok) throw new Error(created.error.message);
      const id = created.data.id;
      const host = new PlatformHost(async () => 1_048_576);
      const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
        if (!result.ok) throw new Error(result.error.message);
        return result.data;
      };
      const name = { id: "name", name: "Name", type: "text" as const };
      const note = { id: "notiz", name: "Notiz", type: "text" as const };
      let version = must(await addTable(id, { version: created.data.schemaVersion, name: "Kunden" }, anna.caller)).schemaVersion;
      version = must(await changeFields(id, "kunden", { version, fields: [name, note] }, anna.caller)).schemaVersion;
      version = must(await changeFields(id, "kunden", { version, fields: [name] }, anna.caller)).schemaVersion;
      version = must(await changeFields(id, "kunden", { version, fields: [name, note] }, anna.caller)).schemaVersion;
      const older = await currentBackup(await host.open(id));
      expect(await host.copies(id)).toEqual([older!]);

      // A cleanup has read which backup to keep and stops there; a change that removes data starts meanwhile.
      let reached!: () => void;
      let release!: () => void;
      const atPause = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const cleaning = cleanBaseBackups(id, async () => {
        reached();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      });
      await atPause;
      let changed = false;
      const changing = changeFields(id, "kunden", { version, fields: [name] }, anna.caller).finally(() => {
        changed = true;
      });
      const waiting = async () =>
        (
          await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query LIKE '%grids.bases%FOR UPDATE%'`
        )[0]!.n;
      while (!changed && (await waiting()) === 0) await Bun.sleep(20);
      expect(changed).toBe(false);
      release();
      await cleaning;
      must(await changing);
      const newer = await currentBackup(await host.open(id));
      expect(newer).not.toBe(older);
      expect(await host.copies(id)).toEqual([older!, newer!].sort());

      // A cleanup never waits for a base someone else holds: it leaves its copies for the next one.
      await sql`INSERT INTO rsql.namespaces(app_id, object_id, namespace, server_url)
      SELECT 'grids', ${`${id}:backup:v${version + 2}`}, ${`left_${id.slice(0, 8)}`}, server_url
      FROM rsql.namespaces WHERE app_id = 'grids' AND object_id = ${id}`;
      let free!: () => void;
      let holding!: () => void;
      const held = new Promise<void>((resolve) => {
        holding = resolve;
      });
      const holder = sql.begin(async (tx) => {
        await tx`SELECT id FROM grids.bases WHERE id = ${id}::uuid FOR UPDATE`;
        holding();
        await new Promise<void>((resolve) => {
          free = resolve;
        });
      });
      await held;
      await cleanBaseBackups(id);
      expect((await host.copies(id)).sort()).toEqual([`${id}:backup:v${version + 2}`, older!, newer!].sort());
      free();
      await holder;

      // Nor longer than its deadline for a placement someone holds: it gives up, and the base is free again at once.
      let freePlacement!: () => void;
      let placementHeld!: () => void;
      const placementLocked = new Promise<void>((resolve) => {
        placementHeld = resolve;
      });
      const placementHolder = sql.begin(async (tx) => {
        await tx`SELECT 1 FROM rsql.namespaces WHERE app_id = 'grids' AND object_id = ${`${id}:backup:v${version + 2}`} FOR UPDATE`;
        placementHeld();
        await new Promise<void>((resolve) => {
          freePlacement = resolve;
        });
      });
      await placementLocked;
      const started = performance.now();
      await cleanBaseBackups(id);
      // It waited for the placement until its deadline, not longer.
      expect(performance.now() - started).toBeGreaterThan(4_000);
      expect(performance.now() - started).toBeLessThan(9_000);
      const [unlocked] = await sql.begin((tx) => tx`SELECT id FROM grids.bases WHERE id = ${id}::uuid FOR UPDATE NOWAIT`);
      expect(unlocked).toBeDefined();
      freePlacement();
      await placementHolder;
      await cleanBaseBackups(id);
      expect(await host.copies(id)).toEqual([older!, newer!].sort());
      expect((await deleteBase(id, anna.caller)).ok).toBe(true);
    },
    30_000,
  );
});
