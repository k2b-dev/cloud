import { afterAll, beforeAll, describe, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { GridsBase } from "../engine/base";
import { anna as engineAnna, frozenClock } from "../engine/engine.test-fixture";
import type { BaseSchema, Field } from "../engine/model";
import { applySchema, holdForRestore, releaseRestore } from "../engine/schema-change";
import { GridsDbError } from "../engine/store";
import { TABLE_CONFIGS } from "../frontend/v2/_fixtures/werkstatt";
import { testUuid } from "../integration-test-utils";
import { type BaseCaller, grantBaseAccess, listBaseAccess, revokeBaseAccess, updateBaseAccess } from "./access";
import { createBase, deleteBase, getBase, listBases, restoreBackup, updateBase } from "./bases";
import { PlatformHost } from "./platform-store";
import { addTable, changeFields, previewFields, removeTable, renameTable, setGroups, tableConfig } from "./tables";

const baseTest = testFor("database", "valkey", "rsql");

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

  baseTest("a destructive schema change keeps one backup, which goes with the base", async () => {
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
    const apply = (next: BaseSchema) => applySchema(base, engineAnna, next, { expectVersion: next.version, backupName: "pre" });
    await apply(items({ name: "title", type: "text" }, note));
    await base.insert(engineAnna, "item", { title: "eins", note: "weg" });
    const first = await apply(items({ name: "title", type: "text" }));
    expect(first.backup).toBe(`${id}:backup`);
    const backup = await host.open(`${id}:backup`);
    expect(await backup.query("SELECT note FROM item")).toEqual([{ note: "weg" }]);
    // The next destructive change replaces the backup instead of adding one.
    await apply(items({ name: "title", type: "text" }, note));
    await base.update(engineAnna, "item", 1, { note: "neu" });
    expect((await apply(items({ name: "title", type: "text" }))).backup).toBe(`${id}:backup`);
    expect(await backup.query("SELECT note FROM item")).toEqual([{ note: "neu" }]);
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
    await expect(backup.query("SELECT 1")).rejects.toThrow();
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
    // However many tables and writes: the base row, its grants, the effective permission and the names.
    const meter = await meterSql();
    try {
      expect(await meter.during(() => getBase(id, anna.caller, { since: "2026-11-29T00:00:00Z" }))).toHaveLength(4);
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
  baseTest("a removed field comes back with its values; the restore is a version, audited, and can itself be undone", async () => {
    const created = await createBase({ name: "Zurück" }, anna.caller);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.data.id;
    const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    };
    let version = must(await addTable(id, { version: created.data.schemaVersion, name: "Kunden" }, anna.caller)).schemaVersion;
    const name = { id: "name", name: "Name", type: "text" as const };
    const note = { id: "notiz", name: "Notiz", type: "text" as const };
    version = must(await changeFields(id, "kunden", { version, fields: [name, note] }, anna.caller)).schemaVersion;
    const base = await GridsBase.open(await new PlatformHost(async () => 1_048_576).open(id), frozenClock());
    await base.insert({ id: `account:${anna.user.id}` }, "kunden", { name: "Mia", notiz: "Stammkundin" });
    const removed = must(await changeFields(id, "kunden", { version, fields: [name] }, anna.caller));
    version = removed.schemaVersion;
    expect(removed.versions[0]).toMatchObject({ version, backup: true });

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
    const back = must(await tableConfig(id, "kunden", anna.caller));
    expect(back.fields.map((f) => f.id)).toEqual(["name", "notiz"]);
    expect(back.versions[0]).toMatchObject({ version: version + 1, steps: [{ kind: "restore", before: version }], backup: true });
    const reopened = await GridsBase.open(await new PlatformHost(async () => 1_048_576).open(id), frozenClock());
    expect(await reopened.get("kunden", 1)).toMatchObject({ name: "Mia", notiz: "Stammkundin" });
    const [audited] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit.events WHERE action = 'grids.v2_base.restore' AND target_id = ${id}`;
    expect(audited!.n).toBe(1);

    // The state the restore replaced is the new backup: undoing the restore removes the field again.
    const undone = must(await restoreBackup(id, { version: version + 1, before: version + 1 }, anna.caller));
    expect(undone.schemaVersion).toBe(version + 2);
    expect(must(await tableConfig(id, "kunden", anna.caller)).fields.map((f) => f.id)).toEqual(["name"]);
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
  });
  baseTest("writes while a restore holds the base are refused, never lost, and go through afterwards", async () => {
    const created = await createBase({ name: "Halten" }, anna.caller);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.data.id;
    const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    };
    const name = { id: "name", name: "Name", type: "text" as const };
    const note = { id: "notiz", name: "Notiz", type: "text" as const };
    let version = must(await addTable(id, { version: created.data.schemaVersion, name: "Kunden" }, anna.caller)).schemaVersion;
    version = must(await changeFields(id, "kunden", { version, fields: [name, note] }, anna.caller)).schemaVersion;
    const host = new PlatformHost(async () => 1_048_576);
    const writer = await GridsBase.open(await host.open(id), frozenClock());
    const actor = { id: `account:${anna.user.id}` };
    await writer.insert(actor, "kunden", { name: "vorher" });
    version = must(await changeFields(id, "kunden", { version, fields: [name] }, anna.caller)).schemaVersion;
    const codeOf = (error: unknown) => (error instanceof GridsDbError ? error.code : String(error));

    // Held: a record write and a field change are refused with a reason; nothing changed.
    await holdForRestore(writer.store, "probe");
    expect(await writer.insert(actor, "kunden", { name: "gehalten" }).then(() => "ok", codeOf)).toBe("restoring");
    const held = await changeFields(id, "kunden", { version, fields: [name, note] }, anna.caller);
    expect(held.ok ? "ok" : held.error.code).toBe("BASE_RESTORING");
    await releaseRestore(writer.store, "probe");

    // A writer runs while the restore does: every write it was told about survives, in the base or in the new backup.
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
    const survived = new Set([...(await kept(await host.open(id))), ...(await kept(await host.open(`${id}:backup`)))]);
    expect(acknowledged.filter((value) => !survived.has(value))).toEqual([]);
    expect([...refused].filter((code) => code !== "restoring" && code !== "unavailable")).toEqual([]);

    // Afterwards the base takes writes again.
    await writer.insert(actor, "kunden", { name: "danach" });
    expect(await kept(await host.open(id))).toContain("danach");
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
  });
  baseTest("a restore whose hold lapsed before the swap stops: the base, its data and its backup stay as they were", async () => {
    const created = await createBase({ name: "Verfallen" }, anna.caller);
    if (!created.ok) throw new Error(created.error.message);
    const id = created.data.id;
    const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    };
    const name = { id: "name", name: "Name", type: "text" as const };
    const note = { id: "notiz", name: "Notiz", type: "text" as const };
    let version = must(await addTable(id, { version: created.data.schemaVersion, name: "Kunden" }, anna.caller)).schemaVersion;
    version = must(await changeFields(id, "kunden", { version, fields: [name, note] }, anna.caller)).schemaVersion;
    const host = new PlatformHost(async () => 1_048_576);
    const writer = await GridsBase.open(await host.open(id), frozenClock());
    const actor = { id: `account:${anna.user.id}` };
    await writer.insert(actor, "kunden", { name: "vorher", notiz: "alt" });
    version = must(await changeFields(id, "kunden", { version, fields: [name] }, anna.caller)).schemaVersion;
    await writer.insert(actor, "kunden", { name: "nach der Änderung" });
    const names = async (store: Awaited<ReturnType<PlatformHost["open"]>>) =>
      (await store.query("SELECT name FROM kunden ORDER BY id")).map((row) => String(row.name));

    // The claim right before the swap fails, as when the hold lapsed while the copies ran.
    const lapsed = await host
      .restore(id, "lapse", async () => false)
      .then(
        () => "restored",
        (error: unknown) => (error instanceof GridsDbError ? error.code : String(error)),
      );
    expect(lapsed).toBe("restore_lapsed");
    expect(await names(await host.open(id))).toEqual(["vorher", "nach der Änderung"]);
    expect(must(await tableConfig(id, "kunden", anna.caller)).fields.map((f) => f.id)).toEqual(["name"]);
    expect(await names(await host.open(`${id}:backup`))).toEqual(["vorher"]);
    await expect((await host.open(`${id}:restore`)).query("SELECT 1")).rejects.toThrow();
    // The aborted restore released its hold: the base takes writes at once, and the next restore brings the backup back.
    await writer.insert(actor, "kunden", { name: "nach dem Abbruch" });
    must(await restoreBackup(id, { version, before: version }, anna.caller));
    expect(must(await tableConfig(id, "kunden", anna.caller)).fields.map((f) => f.id)).toEqual(["name", "notiz"]);
    expect((await deleteBase(id, anna.caller)).ok).toBe(true);
  });
});
