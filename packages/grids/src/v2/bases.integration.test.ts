import { afterAll, beforeAll, describe, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { type ServiceAccount, ServiceAccountSchema, type User } from "@k2b/cloud/contracts";
import type { LiveViewer } from "@k2b/cloud/events";
import { createLiveEngine, createMemoryLiveTopic } from "@k2b/cloud/events/testing";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../scripts/fixtures/caller-address";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { gridsLiveChannels } from "../api/live-channels";
import v2BasesApi from "../api/v2-bases";
import { GridsBase } from "../engine/base";
import { anna as engineAnna, frozenClock } from "../engine/engine.test-fixture";
import type { BaseSchema, Field } from "../engine/model";
import { applySchema, currentBackup } from "../engine/schema-change";
import { GridsDbError } from "../engine/store";
import { TABLE_CONFIGS } from "../frontend/v2/_fixtures/werkstatt";
import { testUuid } from "../integration-test-utils";
import { gridsLiveKey } from "../service/live";
import { type BaseCaller, grantBaseAccess, listBaseAccess, listV2BaseManagers, revokeBaseAccess, updateBaseAccess } from "./access";
import { cleanBaseBackups, createBase, deleteBase, getBase, listBases, updateBase } from "./bases";
import { CHANGE_BATCH, deliverChanges, sweepPage } from "./changes";
import { people } from "./people";
import { PlatformHost } from "./platform-store";
import { createRecord, deleteRecord, getRecord, recordPage, updateRecord } from "./records";
import { addTable, changeFields, previewFields, removeTable, renameTable, setGroups, tableConfig } from "./tables";

const baseTest = testFor("database", "valkey", "rsql");
const v2Router = new Hono().route("/api/grids/v2/bases", v2BasesApi);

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
  return { user, caller: { actor: { kind: "user", user }, accessSubject: { type: "user", userId: id }, locale: "de" } };
};

describe("Grids v2 base directory", () => {
  const created: string[] = [];
  const anna = person(testUuid(), "Anna");
  const ben = person(testUuid(), "Ben");
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    database = await useMigratedDatabase("grids_v2_bases");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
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
    clearProcessApplicationId();
    await database?.drop();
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
      SELECT count(*)::int AS n FROM audit.events WHERE action = 'grids.v2_base.update' AND target_id = ${base.data.id}`;
    expect(audited!.n).toBe(2);
  });

  baseTest("deleting a base removes its namespace, its grants and its directory row", async () => {
    const base = await createBase({ name: "Probe" }, anna.caller);
    if (!base.ok) throw new Error(base.error.message);
    const grants = (await listBaseAccess(base.data.id)).map((entry) => entry.id);
    const denied = await deleteBase(base.data.id, ben.caller);
    expect(denied.ok ? 200 : denied.error.status).toBe(404);
    expect((await deleteBase(base.data.id, anna.caller)).ok).toBe(true);
    expect((await getBase(base.data.id, anna.caller)).ok).toBe(false);
    const [left] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM auth.access WHERE id IN ${sql(grants)}`;
    expect(left!.n).toBe(0);
    const store = await new PlatformHost(async () => 1_048_576).open(base.data.id);
    await expect(store.query("SELECT 1")).rejects.toThrow();
  });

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
    await host.cleanBackups(id, { limit: 1 });
    expect((await host.copies(id)).length).toBe(2);
    await host.cleanBackups(id, { limit: 1 });
    await host.cleanBackups(id, { limit: 1 });
    expect(await host.copies(id)).toHaveLength(1);
    await apply(base, items({ name: "title", type: "text" }, note));

    // A change whose outcome cannot be read keeps its copy; the listing still names it, and a cleanup takes it.
    const real = await host.open(id);
    const unreadable = await GridsBase.open(
      {
        name: real.name,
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
    await host.cleanBackups(id);
    expect(await host.copies(id)).toHaveLength(1);

    // A reply lost after the commit: the change is done, nothing after it can fail it.
    const lostReply = await GridsBase.open(
      {
        name: real.name,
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
    await host.cleanBackups(id);
    expect(await host.copies(id)).toEqual([second.backup!]);

    // A reply lost after the commit, and the probe for it cannot read: the outcome is unknown, so the change fails.
    // It did commit, so its report names its copy, and that is the copy a cleanup keeps.
    const current = await GridsBase.open(real, frozenClock());
    await apply(current, { ...items({ name: "title", type: "text" }, note), version: current.schema.version });
    await current.insert(engineAnna, "item", { title: "zwei", note: "bleibt" });
    const blind = await GridsBase.open(
      {
        name: real.name,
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
    await host.cleanBackups(id);
    expect(await host.copies(id)).toEqual([kept!]);

    // Deleting the base goes through every copy the platform knows, also more than a page of them.
    for (let n = 0; n < 205; n++)
      await sql`INSERT INTO rsql.namespaces(app_id, object_id, namespace, server_url)
        SELECT 'grids', ${`${id}:backup:lost-${String(n).padStart(3, "0")}`}, ${`lost_${id.slice(0, 8)}_${n}`}, server_url
        FROM rsql.namespaces WHERE app_id = 'grids' AND object_id = ${id}`;
    expect((await host.copies(id)).length).toBe(206);
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
    expect(await host.copies(id)).toEqual([]);
  });

  baseTest("a key that may only read creates no base; someone whose account expired grants nothing", async () => {
    const id = testUuid();
    await sql`INSERT INTO auth.service_accounts (id, name, kind) VALUES (${id}::uuid, 'Grids v2 key', 'standalone')`;
    const account: ServiceAccount = ServiceAccountSchema.parse({
      id,
      name: "Grids v2 key",
      kind: "standalone",
      status: "active",
      delegatedUserId: null,
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: new Date().toISOString(),
    });
    const key = (scopes: string[]): BaseCaller => ({
      actor: { kind: "service_account", serviceAccount: account, delegatedUser: null, scopes },
      accessSubject: { type: "service_account", serviceAccountId: id },
    });
    const before = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM grids.v2_bases`;
    const readOnly = await createBase({ name: "Nur lesen" }, key(["read"]));
    expect(readOnly.ok ? 200 : readOnly.error.status).toBe(403);
    expect((await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM grids.v2_bases`)[0]!.n).toBe(before[0]!.n);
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
      const rows = async () => (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM grids.v2_bases`)[0]!.n;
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
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
  });
  baseTest("managers are named only while Grids v2 is on; a Code account is named as the platform names it", async () => {
    const base = await createBase({ name: "Verwaltung" }, anna.caller);
    if (!base.ok) throw new Error(base.error.message);
    created.push(base.data.id);
    const managers = () => listV2BaseManagers({ id: base.data.id, limit: 50 }, new AbortController().signal);
    await writeKey("grids.v2_preview", false);
    expect(await managers()).toEqual([]);
    await writeKey("grids.v2_preview", true);
    try {
      expect(await managers()).toEqual([anna.user.id]);
    } finally {
      await writeKey("grids.v2_preview", false);
    }
    const code = testUuid();
    await sql`INSERT INTO auth.service_accounts (id, name, kind, title) VALUES (${code}::uuid, 'code-probe', 'code', 'Geheime Basis')`;
    const named = await people([`service_account:${code}`]);
    expect(named.get(`service_account:${code}`)).toMatchObject({ kind: "code" });
    expect(named.get(`service_account:${code}`)!.name).not.toContain("Geheime Basis");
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
      await tx`SELECT id FROM grids.v2_bases WHERE id = ${id}::uuid FOR UPDATE`;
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
          WHERE wait_event_type = 'Lock' AND query LIKE '%v2_bases%FOR UPDATE%'`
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

  baseTest("records over the API: a read-only key queries, an empty record is made, a value of the wrong kind is a 400", async () => {
    const created = await createBase({ name: "Über die API" }, anna.caller);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.data.id;
    const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    };
    const version = must(await addTable(id, { version: created.data.schemaVersion, name: "Notizen" }, anna.caller)).schemaVersion;
    must(await changeFields(id, "notizen", { version, fields: [{ id: "text", name: "Text", type: "text" }] }, anna.caller));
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
      return v2Router.request(`/api/grids/v2/bases/${id}/tables/notizen/records${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token.data.token}`,
          "content-type": "application/json",
          "x-forwarded-for": uniqueCallerAddress(),
        },
        body: JSON.stringify(body),
      });
    };
    await writeKey("grids.v2_preview", true);
    await invalidateSettingsCache(["grids.v2_preview"]);
    try {
      // A query only reads: a key that may only read sends it; creating stays a write.
      expect((await call(["grids:read"], "/query", {})).status).toBe(200);
      expect((await call(["grids:read"], "", { values: {} })).status).toBe(403);
      // A record that names no field is a record; an object for a text field is refused with a code, not a crash.
      const empty = await call(["grids:write"], "", { values: {} });
      expect(empty.status).toBe(200);
      expect(((await empty.json()) as { record: { text: unknown } }).record.text).toBeNull();
      const wrong = await call(["grids:write"], "", { values: { text: { a: 1 } } });
      expect([wrong.status, ((await wrong.json()) as { code: string }).code]).toEqual([400, "VALUE"]);
    } finally {
      await writeKey("grids.v2_preview", false);
      await invalidateSettingsCache(["grids.v2_preview"]);
    }
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
    await sql`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
  });

  baseTest("every change cleans copies best effort; a copy that cannot go keeps the base until it can", async () => {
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
    // Deleting the base cannot remove it either: the base stays, ready for another try.
    const blocked = await deleteBase(id, anna.caller);
    expect(blocked.ok ? 200 : blocked.error.status).toBe(503);
    expect((await getBase(id, anna.caller)).ok).toBe(true);
    await sql`DELETE FROM rsql.namespaces WHERE app_id = 'grids' AND object_id = ${`${id}:backup:unreachable`}`;
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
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
      const key = gridsLiveKey.v2Base(id);
      const store = () => new PlatformHost(async () => 1_048_576).open(id);
      const viewer = (caller: BaseCaller, name: string): LiveViewer => ({ id: name, ...caller, scopes: [] });
      const viewers = [viewer(anna.caller, "anna"), viewer(ben.caller, "ben")];
      await writeKey("grids.v2_preview", true);
      await invalidateSettingsCache(["grids.v2_preview"]);
      // The switch is read once and kept in the settings cache, like on every other request.
      await gridsLiveChannels.v2.authorize(key, viewers);
      const meter = await meterSql();
      try {
        // Who may follow the base is decided for all viewers in one statement, once per subscription.
        let allowed: ReadonlySet<string> = new Set();
        expect(
          await meter.during(async () => {
            allowed = await gridsLiveChannels.v2.authorize(key, viewers);
          }),
        ).toHaveLength(1);
        expect([...allowed]).toEqual(["anna"]);
        const grant = must(
          await grantBaseAccess({ baseId: id, principal: { type: "user", userId: ben.user.id }, permission: "read", caller: anna.caller }),
        );
        expect([...(await gridsLiveChannels.v2.authorize(key, viewers))].sort()).toEqual(["anna", "ben"]);
        // Taking the grant back tells open screens in its own transaction; a record change after it reaches them
        // through the same ordered outbox, behind the access event, never ahead of it.
        must(await revokeBaseAccess({ baseId: id, accessId: grant.id, caller: anna.caller }));
        const mia = must(await createRecord(id, "kunden", { name: "Mia" }, anna.caller)).record;
        expect(await deliverChanges(id)).toBe(1);
        const live = await sql<{ payload: Record<string, unknown> }[]>`
          SELECT payload FROM events.outbox WHERE app_id = 'grids' AND kind = 'live' AND ordering_key = ${key} ORDER BY seq`;
        expect(live.map((row) => row.payload).slice(-2)).toEqual([
          { v: 1, k: key, a: true },
          { v: 1, k: key, d: { type: "v2.record.saved", table: "kunden", record: Number(mia.id), revision: 0 } },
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
        socket.message(JSON.stringify({ t: "sub", id: "base", channel: "v2", scope: { base: id }, after: await topic.head() }));
        await ready.promise;
        for (const [n, arrival] of arrivals.entries()) {
          const data = { type: "v2.record.saved", table: "kunden", record: Number(mia.id), revision: n };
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
        ["grids.v2_record.saved", { table: "kunden", record: Number(mia.id), revision: 0, created: true, change: 1 }],
        ["grids.v2_record.saved", { table: "kunden", record: Number(tom.id), revision: 0, created: true, change: 2 }],
        ["grids.v2_record.saved", { table: "kunden", record: Number(mia.id), revision: 1, created: false, change: 3 }],
        ["grids.v2_record.deleted", { table: "kunden", record: Number(tom.id), change: 4 }],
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
      return sql<{ id: string }[]>`SELECT id::text AS id FROM grids.v2_bases WHERE id > ${after}::uuid ORDER BY id LIMIT 500`;
    });
    expect(asked[1]).toBe(asked[0]!);
    expect(found).toContain(created.data.id);
    expect((await deleteBase(created.data.id, anna.caller)).ok).toBe(true);
  });

  baseTest(
    "a change waits for a cleanup that already chose which backup to keep, so its own backup survives",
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
          WHERE wait_event_type = 'Lock' AND query LIKE '%v2_bases%FOR UPDATE%'`
        )[0]!.n;
      while (!changed && (await waiting()) === 0) await Bun.sleep(20);
      expect(changed).toBe(false);
      release();
      await cleaning;
      must(await changing);
      const newer = await currentBackup(await host.open(id));
      expect(newer).not.toBe(older);
      expect(await host.copies(id)).toEqual([newer!]);

      // A cleanup never waits for a base someone else holds: it leaves its copies for the next one.
      await sql`INSERT INTO rsql.namespaces(app_id, object_id, namespace, server_url)
      SELECT 'grids', ${`${id}:backup:left`}, ${`left_${id.slice(0, 8)}`}, server_url
      FROM rsql.namespaces WHERE app_id = 'grids' AND object_id = ${id}`;
      let free!: () => void;
      let holding!: () => void;
      const held = new Promise<void>((resolve) => {
        holding = resolve;
      });
      const holder = sql.begin(async (tx) => {
        await tx`SELECT id FROM grids.v2_bases WHERE id = ${id}::uuid FOR UPDATE`;
        holding();
        await new Promise<void>((resolve) => {
          free = resolve;
        });
      });
      await held;
      await cleanBaseBackups(id);
      expect((await host.copies(id)).sort()).toEqual([`${id}:backup:left`, newer!].sort());
      free();
      await holder;

      // Nor longer than its deadline for a placement someone holds: it gives up, and the base is free again at once.
      let freePlacement!: () => void;
      let placementHeld!: () => void;
      const placementLocked = new Promise<void>((resolve) => {
        placementHeld = resolve;
      });
      const placementHolder = sql.begin(async (tx) => {
        await tx`SELECT 1 FROM rsql.namespaces WHERE app_id = 'grids' AND object_id = ${`${id}:backup:left`} FOR UPDATE`;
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
      const [unlocked] = await sql.begin((tx) => tx`SELECT id FROM grids.v2_bases WHERE id = ${id}::uuid FOR UPDATE NOWAIT`);
      expect(unlocked).toBeDefined();
      freePlacement();
      await placementHolder;
      await cleanBaseBackups(id);
      expect(await host.copies(id)).toEqual([newer!]);
      expect((await deleteBase(id, anna.caller)).ok).toBe(true);
    },
    30_000,
  );
});
