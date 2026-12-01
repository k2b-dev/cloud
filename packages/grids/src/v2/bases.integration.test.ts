import { afterAll, beforeAll, describe, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { type ServiceAccount, ServiceAccountSchema, type User } from "@k2b/cloud/contracts";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../scripts/fixtures/platform";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { GridsBase } from "../engine/base";
import { anna as engineAnna, frozenClock } from "../engine/engine.test-fixture";
import type { BaseSchema, Field } from "../engine/model";
import { applySchema, currentBackup } from "../engine/schema-change";
import { GridsDbError } from "../engine/store";
import { testUuid } from "../integration-test-utils";
import { type BaseCaller, grantBaseAccess, listBaseAccess, revokeBaseAccess, updateBaseAccess } from "./access";
import { createBase, deleteBase, getBase, listBases, renameBase } from "./bases";
import { PlatformHost } from "./platform-store";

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
    expect([base.data.name, base.data.permission, base.data.tables]).toEqual(["Werkstatt", "admin", []]);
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
    const rename = await renameBase(base.data.id, { name: "Lager Nord" }, ben.caller);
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
    const renamed = await renameBase(base.data.id, { name: "Lager Nord" }, anna.caller);
    expect(renamed.ok && renamed.data.name).toBe("Lager Nord");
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
    await host.cleanBackups(id, 1);
    expect((await host.copies(id)).length).toBe(2);
    await host.cleanBackups(id, 1);
    await host.cleanBackups(id, 1);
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
});
