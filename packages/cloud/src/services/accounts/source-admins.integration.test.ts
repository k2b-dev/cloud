import { afterAll, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import * as settings from "../settings";
import { withAdminTransaction } from "./admin-guard";
import { applySourceAdmins } from "./source-admins";

suiteFor("database", "valkey")("source administrator reports", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const at = "2030-01-02T03:04:05.000001Z";
  const later = "2030-01-02T03:04:05.000002Z";
  const person = async (uid: string, admin = false, source = "freeipa", expires: string | null = null) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin,admin_claim,mail,account_expires)
      VALUES (${uid},${source},'user',${admin},${admin},${`${uid}@example.test`},${expires}::timestamptz) RETURNING id`;
    await sql`INSERT INTO auth.webauthn_credentials(user_id,name,credential_id,public_key,rp_id)
      VALUES (${row!.id}::uuid,'Key',${uid},${new Uint8Array([1])},'localhost')`;
    return row!.id;
  };
  const report = (id: string, admin: boolean, observedAt = at) => ({ id, admin, observedAt });
  const apply = (reports: ReturnType<typeof report>[]) => sql.begin((tx) => applySourceAdmins(tx, "freeipa", reports));
  const state = async (id: string) => (await sql`SELECT admin_claim,is_admin FROM auth.users WHERE id=${id}::uuid`)[0];
  beforeAll(async () => {
    database = await useMigratedDatabase("source_admins");
  });
  beforeEach(async () => {
    setSystemTime(new Date("2030-01-02T03:04:05Z"));
    await settings.set("app.url", "http://localhost:3000");
    await sql`TRUNCATE auth.users,audit.events CASCADE`.simple();
    await sql`UPDATE auth.sources SET may_set_admin=true WHERE id='freeipa'`;
    await settings.set("user.app_approval.enabled", false);
  });
  afterAll(async () => {
    setSystemTime();
    await database?.drop();
  });

  test("newer observations win at microsecond precision, including a delayed grant after a withdrawal", async () => {
    await person("core-admin", true, "core");
    const id = await person("directory-admin", true);
    await apply([report(id, false, later)]);
    await apply([report(id, true, at)]);
    await apply([report(id, true, later)]);
    expect(await state(id)).toMatchObject({ admin_claim: false, is_admin: false });
    expect(await sql<{ action: string }[]>`SELECT action FROM audit.events WHERE target_id=${id}`).toEqual([
      { action: "accounts.admin.revoked" },
    ]);
  });
  test("Core ownership records claims without changing the field; wrong-source reports are ignored", async () => {
    await sql`UPDATE auth.sources SET may_set_admin=false WHERE id='freeipa'`;
    const id = await person("core-owned");
    const other = await person("core-account", true, "core");
    await apply([report(id, true), report(other, false)]);
    expect(await state(id)).toMatchObject({ admin_claim: true, is_admin: false });
    expect(await state(other)).toMatchObject({ admin_claim: true, is_admin: true });
  });
  test("a source may exchange all admins in one report, applying grants first", async () => {
    const old = await person("old", true);
    const next = await person("new");
    expect(await apply([report(old, false), report(next, true)])).toMatchObject({ protected: [] });
    expect(await state(old)).toMatchObject({ admin_claim: false, is_admin: false });
    expect(await state(next)).toMatchObject({ admin_claim: true, is_admin: true });
  });
  test("all withdrawals are held if they would remove the last permanent usable administrator; repeat observations do not spam audit", async () => {
    const a = await person("permanent-a", true);
    const b = await person("permanent-b", true);
    await person("temporary", true, "core", "2030-02-01T00:00:00Z");
    expect((await apply([report(a, false), report(b, false)])).protected.sort()).toEqual([a, b].sort());
    expect(await state(a)).toMatchObject({ admin_claim: false, is_admin: true });
    expect(await state(b)).toMatchObject({ admin_claim: false, is_admin: true });
    await apply([report(a, false, later), report(b, false, later)]);
    expect(await sql`SELECT 1 FROM audit.events WHERE action='accounts.admin.kept_last'`).toHaveLength(2);
    const replacement = await person("replacement");
    expect((await apply([report(replacement, true, later)])).protected).toEqual([]);
    expect(await state(a)).toMatchObject({ is_admin: false });
    expect(await state(b)).toMatchObject({ is_admin: false });
  });
  test("report and concurrent human withdrawal serialize on the same invariant", async () => {
    const core = await person("core", true, "core");
    const directory = await person("directory", true);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let acquired!: () => void;
    const started = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const human = withAdminTransaction({ action: "accounts.admin.test" }, async (tx) => {
      await tx`UPDATE auth.users SET is_admin=false WHERE id=${core}::uuid`;
      acquired();
      await gate;
    });
    await started;
    const source = apply([report(directory, false)]);
    release();
    await human;
    expect((await source).protected).toEqual([directory]);
    expect(await state(directory)).toMatchObject({ is_admin: true, admin_claim: false });
  });
  test("source report audit and state roll back together", async () => {
    const id = await person("rollback");
    await expect(
      sql.begin(async (tx) => {
        await applySourceAdmins(tx, "freeipa", [report(id, true)]);
        throw new Error("abort");
      }),
    ).rejects.toThrow("abort");
    expect(await state(id)).toMatchObject({ admin_claim: false, is_admin: false });
    expect(await sql`SELECT 1 FROM audit.events`).toHaveLength(0);
  });
});
