import { afterAll, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import settingsRoutes from "../../api/admin-core-settings";
import { type AppDeviceProof, AppDevicePublicKeySchema, type AppDeviceRequest, appDeviceProofMessage } from "../../contracts/app-approval";
import * as accessEvents from "../../events/app-access";
import { sql } from "../../runtime/clients";
import { accountLifecycle } from "../account-lifecycle";
import { type AppDeviceActions, createAppApprovalService } from "../app-approval";
import { audit } from "../audit";
import * as localUsers from "../providers/local/users";
import { session } from "../session";
import { createTestBrowserSignIn } from "../session/session.test-fixture";
import { buildProjectedUser } from "../session/user";
import * as settings from "../settings";
import { deleteForUser } from "../webauthn";
import { AdminGuardError, listUsableAdmins, lockAdmins, withAdminTransaction } from "./admin-guard";
import { setAccountAdmin, setAccountLocked } from "./admins";

let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
// The imported browser-sign-in fixture releases its keys in a global teardown first.
afterAll(async () => {
  await database?.drop();
});
suiteFor("database", "valkey")("usable administrator invariant", () => {
  const at = new Date("2030-01-02T03:04:05Z");
  const change = { action: "accounts.admin.test", target: { type: "user", id: "fixture" } };
  const person = async (uid: string, extra: { expires?: Date; mail?: string; emergency?: boolean } = {}) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin,mail,account_expires,emergency_admin)
      VALUES (${uid},'core','user',true,${extra.mail ?? `${uid}@example.test`},${extra.expires ?? null},${extra.emergency ?? false}) RETURNING id`;
    return row!.id;
  };
  beforeAll(async () => {
    database = await useMigratedDatabase("admin_guard");
  });
  beforeEach(async () => {
    setSystemTime(at);
    await sql`TRUNCATE auth.users,audit.events CASCADE`.simple();
    await settings.set("user.app_approval.enabled", false);
  });
  afterAll(async () => {
    setSystemTime();
  });

  test("refuses removing the last usable administrator and keeps denial audit after rollback", async () => {
    const id = await person("sole");
    await expect(
      withAdminTransaction(change, async (tx) => {
        await tx`UPDATE auth.users SET is_admin=false WHERE id=${id}::uuid`;
        await audit.record({ ...change, outcome: "allowed" }, tx);
      }),
    ).rejects.toMatchObject({ code: "LAST_ADMIN", status: 409 });
    expect((await sql`SELECT is_admin FROM auth.users WHERE id=${id}::uuid`)[0]?.is_admin).toBe(true);
    expect(
      await sql<{ outcome: string; error_code: string }[]>`SELECT outcome,error_code FROM audit.events WHERE action=${change.action}`,
    ).toEqual([{ outcome: "denied", error_code: "LAST_ADMIN" }]);
  });

  test("a bounded administrator transaction wakes identity delivery only after its commit", async () => {
    const id = await person("bounded");
    const wake = spyOn(accessEvents, "wakeIdentityAccessChanged").mockImplementation(() => {});
    try {
      await withAdminTransaction({ ...change, lockWaitMs: 40 }, async (tx) => {
        expect((await tx`SELECT current_setting('lock_timeout') AS timeout`)[0]?.timeout).toBe("40ms");
        await tx`UPDATE auth.users SET display_name = 'Committed' WHERE id = ${id}::uuid`;
        expect(wake).not.toHaveBeenCalled();
      });
      expect(wake).toHaveBeenCalledTimes(1);
      expect((await sql`SELECT display_name FROM auth.users WHERE id = ${id}::uuid`)[0]?.display_name).toBe("Committed");
      wake.mockClear();
      await expect(
        withAdminTransaction({ ...change, lockWaitMs: 40 }, (tx) => tx`UPDATE auth.users SET is_admin = false WHERE id = ${id}::uuid`),
      ).rejects.toBeInstanceOf(AdminGuardError);
      expect(wake).not.toHaveBeenCalled();
      expect((await sql`SELECT is_admin FROM auth.users WHERE id = ${id}::uuid`)[0]?.is_admin).toBe(true);
    } finally {
      wake.mockRestore();
    }
  });

  test("preserves an unexpired administrator even when a temporary administrator remains", async () => {
    const id = await person("permanent");
    await person("temporary", { expires: new Date("2030-02-01T00:00:00Z") });
    for (const mutation of [
      (tx: typeof sql) => tx`UPDATE auth.users SET account_expires='2030-02-02T00:00:00Z' WHERE id=${id}::uuid`,
      (tx: typeof sql) => tx`UPDATE auth.users SET status='locked' WHERE id=${id}::uuid`,
      (tx: typeof sql) => tx`DELETE FROM auth.users WHERE id=${id}::uuid`,
    ])
      await expect(withAdminTransaction(change, mutation)).rejects.toBeInstanceOf(AdminGuardError);
    expect((await listUsableAdmins(sql)).filter((row) => row.account_expires === null)).toHaveLength(1);
  });

  test("expired, locked, emergency and accounts without a sign-in way do not count", async () => {
    const id = await person("sole");
    await person("expired", { expires: new Date("2029-01-01T00:00:00Z") });
    const locked = await person("locked");
    await sql`UPDATE auth.users SET status='locked' WHERE id=${locked}::uuid`;
    await person("admin", { emergency: true });
    await person("no-way", { mail: "" });
    expect((await listUsableAdmins(sql)).map((row) => row.id)).toEqual([id]);
    await expect(withAdminTransaction(change, (tx) => tx`UPDATE auth.users SET mail=NULL WHERE id=${id}::uuid`)).rejects.toMatchObject({
      code: "LAST_ADMIN",
    });
  });

  test("a shared FreeIPA email and a disabled category cannot provide a sign-in way", async () => {
    const id = await person("shared");
    await sql`INSERT INTO auth.users(uid,source,profile,mail) VALUES ('directory','freeipa','user','shared@example.test')`;
    expect(await listUsableAdmins(sql)).toEqual([]);
    await sql`UPDATE auth.users SET mail='other@example.test' WHERE source='freeipa'`;
    expect((await listUsableAdmins(sql)).map((row) => row.id)).toEqual([id]);
    await expect(withAdminTransaction(change, (tx) => settings.set("user.category.login.enabled", false, tx))).rejects.toMatchObject({
      code: "LAST_ADMIN",
    });
  });

  test("an unmarked reserved-name account cannot supply an email sign-in method", async () => {
    await person("admin", { emergency: false });
    const id = await person("ordinary");
    expect((await listUsableAdmins(sql)).map((row) => row.id)).toEqual([id]);
    expect(await setAccountAdmin({ id, admin: false })).toMatchObject({ ok: false, code: "LAST_ADMIN" });
  });

  test("forced directory loss commits and records that no administrator remains", async () => {
    const id = await person("forced");
    await withAdminTransaction(
      { ...change, target: { type: "user", id }, forced: true },
      (tx) => tx`UPDATE auth.users SET status='locked' WHERE id=${id}::uuid`,
    );
    expect(await listUsableAdmins(sql)).toEqual([]);
    expect(await sql`SELECT action FROM audit.events WHERE action='accounts.admin.none_left'`).toHaveLength(1);
  });

  test("account mutations enforce the invariant at their shared service boundary", async () => {
    const id = await person("writers");
    await settings.set("user.local_email_optional", true);
    for (const mutate of [
      () => setAccountAdmin({ id, admin: false }),
      () => setAccountLocked({ id, locked: true }),
      () => localUsers.setExpiry({ id, profile: "user", accountExpires: new Date("2030-02-01T00:00:00Z") }),
      () => localUsers.update({ id, data: { mail: null } }),
      () => localUsers.setProfile({ id, profile: "guest", accountExpires: null }),
      () => localUsers.remove({ id, actor: { userId: id, uid: "writers" } }),
    ])
      expect(await mutate()).toMatchObject({ ok: false, code: "LAST_ADMIN", status: 409 });
  });

  test("the passkey service refuses removing the final sign-in method", async () => {
    const id = await person("passkey", { mail: "" });
    await settings.set("app.url", "http://localhost:3000");
    const [credential] = await sql<{ id: string }[]>`INSERT INTO auth.webauthn_credentials(user_id,name,credential_id,public_key,rp_id)
      VALUES (${id}::uuid,'Example key','guard-key',${new Uint8Array([1, 2, 3])},'localhost') RETURNING id`;
    const user = buildProjectedUser({ id, provider: "local", profile: "user", effective_admin: true });
    expect(await deleteForUser({ user, id: credential!.id })).toMatchObject({ ok: false, error: { code: "LAST_ADMIN" } });
    expect(await sql`SELECT 1 FROM auth.webauthn_credentials WHERE id=${credential!.id}::uuid`).toHaveLength(1);
  });

  test("expiry backfill preserves the complete protected set", async () => {
    const first = await person("backfill-first");
    const second = await person("backfill-second");
    await sql`INSERT INTO auth.users(uid,source,profile,mail) VALUES ('backfill-person','core','user','person@example.test')`;
    await settings.set("user.account.local_user_expires_days", 30);
    expect((await accountLifecycle.runLocalUserBackfill()).changed).toBe(1);
    expect(
      await sql<
        { id: string }[]
      >`SELECT id FROM auth.users WHERE id=ANY(${sql.array([first, second], "uuid")}) AND account_expires IS NULL`,
    ).toHaveLength(2);
  });

  test("every device revocation path and closing the trusted origin preserve the final sign-in way", async () => {
    const id = await person("device-admin", { mail: "" });
    const issuer = "https://guard.example.test";
    await settings.set("app.url", issuer);
    await settings.set("user.app_approval.enabled", true);
    await settings.set("user.app_approval.origin", "https://phone.example.test");
    const deviceId = crypto.randomUUID();
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const publicKey = AppDevicePublicKeySchema.parse({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y });
    await sql`INSERT INTO auth.app_devices(id,issuer,user_id,name,public_key,assisted,accepts)
      VALUES (${deviceId}::uuid,${issuer},${id}::uuid,'Key',${JSON.stringify(publicKey)}::text::jsonb,false,ARRAY['device-changes'])`;
    const service = createAppApprovalService(sql);
    const unexpected = async (): Promise<never> => {
      throw new Error("Device actions must not run");
    };
    const actions: AppDeviceActions = { inbox: unexpected, view: unexpected, decide: unexpected };
    const request = async (command: AppDeviceProof["command"]): Promise<AppDeviceRequest> => {
      const issuedAt = Math.floor(at.getTime() / 1000);
      const proof: AppDeviceProof = { issuer, deviceId, jti: crypto.randomUUID(), issuedAt, expiresAt: issuedAt + 60, command };
      const signature = Buffer.from(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          pair.privateKey,
          new TextEncoder().encode(appDeviceProofMessage(proof)),
        ),
      ).toString("base64url");
      return { proof, signature };
    };
    const invalid = await request({ operation: "revoke" });
    invalid.signature = Buffer.alloc(64).toString("base64url");
    const ready = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const blocker = sql.begin(async (tx) => {
      await lockAdmins(tx);
      ready.resolve();
      await release.promise;
    });
    await ready.promise;
    const denied = service.deviceCommand(invalid, actions).catch((error) => error);
    try {
      expect(await Promise.race([denied, Bun.sleep(200).then(() => null)])).toMatchObject({ code: "FORBIDDEN" });
    } finally {
      release.resolve();
      await blocker;
      await denied;
    }
    await expect(service.revokeUserDevice({ userId: id, admin: true }, id, deviceId)).rejects.toMatchObject({ code: "LAST_ADMIN" });
    await expect(service.deviceCommand(await request({ operation: "revoke" }), actions)).rejects.toMatchObject({ code: "LAST_ADMIN" });
    const actor = await createTestBrowserSignIn(id);
    const changeId = crypto.randomUUID();
    await sql`INSERT INTO auth.app_device_changes(id,issuer,user_id,kind,device_id,end_sessions,requested_by_sid,auth_epoch,expires_at)
      SELECT ${changeId}::uuid,${issuer},id,'revoke',${deviceId}::uuid,true,${actor.sid}::uuid,auth_epoch,${new Date(at.getTime() + 300_000)}
      FROM auth.users WHERE id=${id}::uuid`;
    await expect(
      service.deviceCommand(
        await request({ operation: "change", changeId, kind: "revoke", targetId: deviceId, endSessions: true, decision: "approve" }),
        actions,
      ),
    ).rejects.toMatchObject({ code: "LAST_ADMIN" });
    expect((await sql`SELECT state FROM auth.app_device_changes WHERE id=${changeId}::uuid`)[0]?.state).toBe("pending");
    expect((await sql`SELECT revoked_at FROM auth.app_devices WHERE id=${deviceId}::uuid`)[0]?.revoked_at).toBeNull();

    const user = buildProjectedUser({ id, provider: "local", profile: "user", effective_admin: true });
    const auth = spyOn(session, "authenticateRequest").mockResolvedValue({
      user,
      data: { userId: id, sid: actor.sid, authEpoch: 0, kind: "web", expiresAt: "2030-01-03T03:04:05.000Z" },
    });
    try {
      for (const [key, value] of [
        ["user.app_approval.origin", ""],
        ["app.url", "https://different-issuer.example.test"],
        ["user.app_approval.enabled", false],
        ["user.category.login.enabled", false],
      ] as const) {
        const before = await settings.get<unknown>(key);
        const response = await settingsRoutes.request("/", {
          method: "PUT",
          headers: { "Content-Type": "application/json", Cookie: "session_token=test" },
          body: JSON.stringify({ updates: { [key]: value } }),
        });
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ code: "LAST_ADMIN" });
        expect(await settings.get<unknown>(key)).toEqual(before);
      }
      const reset = await settingsRoutes.request("/user.app_approval.enabled", {
        method: "DELETE",
        headers: { Cookie: "session_token=test" },
      });
      expect(reset.status).toBe(409);
      expect(await reset.json()).toMatchObject({ code: "LAST_ADMIN" });
    } finally {
      auth.mockRestore();
    }
    await session.revokeAllForUser(id);
    expect((await sql`SELECT revoked_at FROM auth.app_devices WHERE id=${deviceId}::uuid`)[0]?.revoked_at).not.toBeNull();
    expect(await sql`SELECT 1 FROM audit.events WHERE action='accounts.admin.none_left' AND target_id=${id}`).toHaveLength(1);
  });

  test("only a fully configured directory password and a device of the current issuer count as sign-in ways", async () => {
    const id = await person("directory-password", { mail: "" });
    await sql`UPDATE auth.users SET source='freeipa' WHERE id=${id}::uuid`;
    await sql`UPDATE auth.users SET is_admin=true WHERE id=${id}::uuid`;
    for (const [key, value] of Object.entries({
      "freeipa.enable": true,
      "freeipa.url": "ipa.example.test",
      "freeipa.service_user": "fixture",
      "freeipa.service_password": "fictional",
      "freeipa.groups.base_sync": ["cloud"],
      "freeipa.groups.base_ipa_realm": ["people"],
    }))
      await settings.set(key, value);
    expect((await listUsableAdmins(sql)).map((row) => row.id)).toEqual([id]);
    await settings.set("freeipa.service_password", "");
    expect(await listUsableAdmins(sql)).toEqual([]);
    await settings.set("app.url", "https://current-issuer.example.test");
    await settings.set("user.app_approval.enabled", true);
    await settings.set("user.app_approval.origin", "https://phone.example.test");
    await sql`INSERT INTO auth.app_devices(id,issuer,user_id,name,public_key,assisted) VALUES (${crypto.randomUUID()}::uuid,'https://old-issuer.example.test',${id}::uuid,'Old','{}',false)`;
    expect(await listUsableAdmins(sql)).toEqual([]);
    await sql`UPDATE auth.app_devices SET issuer='https://current-issuer.example.test' WHERE user_id=${id}::uuid`;
    expect((await listUsableAdmins(sql)).map((row) => row.id)).toEqual([id]);
  });

  test("foreign authority has one owner and a six-minute manual-change wait", async () => {
    await person("owner-admin");
    const [foreign] = await sql<
      { id: string }[]
    >`INSERT INTO auth.users(uid,source,profile) VALUES ('foreign-owner','freeipa','user') RETURNING id`;
    await sql`UPDATE settings.migrations SET applied_at=clock_timestamp() WHERE name='account-admin-fields-v1'`;
    expect(await setAccountAdmin({ id: foreign!.id, admin: true })).toMatchObject({ ok: false, code: "ADMIN_UPGRADE_PENDING" });
    await sql`UPDATE settings.migrations SET applied_at=clock_timestamp()-interval '6 minutes' WHERE name='account-admin-fields-v1'`;
    expect(await setAccountAdmin({ id: foreign!.id, admin: true })).toMatchObject({ ok: true });
    await sql`UPDATE auth.sources SET may_set_admin=true WHERE id='freeipa'`;
    expect(await setAccountAdmin({ id: foreign!.id, admin: false })).toMatchObject({ ok: false, code: "ADMIN_SOURCE_MANAGED" });
    await sql`UPDATE auth.sources SET may_set_admin=false WHERE id='freeipa'`;
    expect(await setAccountAdmin({ id: foreign!.id, admin: false })).toMatchObject({ ok: true });
  });

  test("two concurrent withdrawals serialize; the second reads the committed population", async () => {
    const first = await person("race-first");
    const second = await person("race-second");
    const locked = Promise.withResolvers<number>();
    const release = Promise.withResolvers<void>();
    const one = withAdminTransaction(change, async (tx) => {
      await tx`UPDATE auth.users SET is_admin=false WHERE id=${first}::uuid`;
      const [backend] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      locked.resolve(backend!.pid);
      await release.promise;
    });
    const pid = await locked.promise;
    const two = withAdminTransaction(change, (tx) => tx`UPDATE auth.users SET is_admin=false WHERE id=${second}::uuid`);
    try {
      // Observe actual lock contention rather than depending on scheduler timing.
      let waiting = false;
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline && !waiting) {
        const [row] = await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory'
          AND ${pid}=ANY(pg_blocking_pids(pid))`;
        waiting = !!row;
        if (!waiting) await Bun.sleep(10);
      }
      expect(waiting).toBe(true);
    } finally {
      release.resolve();
    }
    await one;
    await expect(two).rejects.toMatchObject({ code: "LAST_ADMIN" });
    expect((await listUsableAdmins(sql)).map((row) => row.id)).toEqual([second]);
  });

  test("a withdrawal racing a device revocation keeps the surviving administrator able to sign in", async () => {
    const first = await person("withdraw-device-first");
    const second = await person("withdraw-device-second", { mail: "" });
    const issuer = "https://race-device.example.test";
    await settings.set("app.url", issuer);
    await settings.set("user.app_approval.enabled", true);
    await settings.set("user.app_approval.origin", "https://phone.example.test");
    const [device] = await sql<{ id: string }[]>`INSERT INTO auth.app_devices(id,issuer,user_id,name,public_key,assisted)
      VALUES (${crypto.randomUUID()}::uuid,${issuer},${second}::uuid,'Key','{}',false) RETURNING id`;
    const ready = Promise.withResolvers<number>(),
      release = Promise.withResolvers<void>();
    const withdrawal = withAdminTransaction({ action: "test.withdraw" }, async (tx) => {
      await tx`UPDATE auth.users SET is_admin=false WHERE id=${first}::uuid`;
      const [backend] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      ready.resolve(backend!.pid);
      await release.promise;
    });
    const pid = await ready.promise;
    const revoke = createAppApprovalService(sql).revokeUserDevice({ userId: first, admin: true }, second, device!.id);
    const refusal = revoke.catch((error) => error);
    try {
      let waiting = false;
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline && !waiting) {
        waiting =
          (
            await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory'
          AND ${pid}=ANY(pg_blocking_pids(pid))`
          ).length > 0;
        if (!waiting) await Bun.sleep(10);
      }
      expect(waiting).toBe(true);
    } finally {
      release.resolve();
    }
    await withdrawal;
    expect(await refusal).toMatchObject({ code: "LAST_ADMIN" });
    expect((await sql`SELECT revoked_at FROM auth.app_devices WHERE id=${device!.id}::uuid`)[0]?.revoked_at).toBeNull();
    expect((await listUsableAdmins(sql)).map((row) => row.id)).toEqual([second]);
  });
});
