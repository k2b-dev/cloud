import { afterAll, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { type ProcessSync, startProcessSync } from "../../_internal/process-sync";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import { accountLifecycle } from "../account-lifecycle";
import { processIpaBackfillAccount } from "../account-lifecycle/ipa-backfill";
import { removeMember } from "../ipa/groups";
import { deleteUser, demoteToGuest, setExpiry } from "../ipa/users";
import { providers } from "../providers";
import { session } from "../session";
import * as settings from "../settings";
import { listUsableAdmins, lockAdmins, withAdminTransaction } from "./admin-guard";
import { remoteAdminMutation } from "./admin-remote";
import { setAccountAdmin } from "./admins";
import { accountsAppService } from "./app";
import * as users from "./users";

// Account changes wake Core's live delivery over NATS, as in every installation. Without Sync the wake logs a
// failure and the statement counts below measure that log write instead of the change.
suiteFor(
  "database",
  "nats",
  "valkey",
)("administrator review regressions", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let sync: ProcessSync | undefined;
  const person = async (uid: string, source = "core", expires: string | null = null) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin,mail,account_expires)
      VALUES (${uid},${source},'user',true,${`${uid}@example.test`},${expires}::timestamptz) RETURNING id`;
    return row!.id;
  };
  beforeAll(async () => {
    database = await useMigratedDatabase("admin_review");
    sync = await startProcessSync({ application: "core" });
  });
  beforeEach(async () => {
    setSystemTime(new Date("2030-01-02T03:04:05Z"));
    await sql`TRUNCATE auth.users,audit.events CASCADE`.simple();
    await sql`UPDATE auth.sources SET may_set_admin=false WHERE id='freeipa'`;
    await sql`UPDATE settings.migrations SET applied_at=now()-interval '7 minutes' WHERE name='account-admin-fields-v1'`;
    for (const [key, value] of Object.entries({
      "user.account.local_user_expires_days": 30,
      "freeipa.enable": true,
      "freeipa.url": "ipa.example.test",
      "freeipa.service_user": "fixture",
      "freeipa.service_password": "fictional",
      "freeipa.groups.base_sync": ["cloud"],
      "freeipa.groups.base_ipa_realm": ["people"],
      "user.app_approval.enabled": false,
    }))
      await settings.set(key, value);
  });
  afterAll(async () => {
    setSystemTime();
    await sync?.stop();
    await database?.drop();
  });

  test("local and directory expiry backfills together keep a permanent usable administrator without holding DB locks during RPC", async () => {
    const core = await person("core");
    const directory = await person("directory", "freeipa");
    const login = spyOn(freeipa.session, "getServiceSession").mockResolvedValue("fixture");
    const rpc = spyOn(freeipa.client, "call").mockImplementation(async () => {
      throw new Error("Protected admin must not reach the directory");
    });
    try {
      await accountLifecycle.runLocalUserBackfill();
      expect((await sql`SELECT account_expires FROM auth.users WHERE id=${core}::uuid`)[0]?.account_expires).not.toBeNull();
      await processIpaBackfillAccount({
        input: { userId: directory, uid: "directory", minimumExpiry: "2030-02-01T23:59:59Z" },
        signal: new AbortController().signal,
      });
      expect((await sql`SELECT account_expires FROM auth.users WHERE id=${directory}::uuid`)[0]?.account_expires).toBeNull();
      expect(rpc).not.toHaveBeenCalled();
    } finally {
      login.mockRestore();
      rpc.mockRestore();
    }
  });
  test("a guest's suspended administrator field may be removed and the account then deleted", async () => {
    const id = await person("guest", "freeipa");
    await sql`UPDATE auth.users SET profile='guest' WHERE id=${id}::uuid`;
    expect(await setAccountAdmin({ id, admin: false })).toMatchObject({ ok: true });
    await sql`UPDATE auth.users SET is_admin=true WHERE id=${id}::uuid`;
    expect(
      await remoteAdminMutation(
        { id, source: "freeipa", operation: "remove", rejectAdmin: true, removesUsable: true, calls: 1 },
        async () => ({ ok: true, data: undefined }),
        async (tx) => {
          await tx`DELETE FROM auth.users WHERE id=${id}::uuid`;
          return { ok: true, data: undefined };
        },
      ),
    ).toMatchObject({ ok: true });
  });
  test.each(["guest", "user"] as const)("expiry cleanup rechecks a renewed Core %s under the lock", async (profile) => {
    const id = await person(`renew-${profile}`, "core", "2000-01-01T00:00:00Z");
    if (profile === "guest") await sql`UPDATE auth.users SET profile='guest' WHERE id=${id}::uuid`;
    const ready = Promise.withResolvers<number>(),
      release = Promise.withResolvers<void>();
    const renewal = sql.begin(async (tx) => {
      await lockAdmins(tx);
      const [backend] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await tx`UPDATE auth.users SET profile='user',is_admin=true,account_expires=NULL WHERE id=${id}::uuid`;
      ready.resolve(backend!.pid);
      await release.promise;
    });
    const pid = await ready.promise;
    const cleanup = profile === "guest" ? accountLifecycle.cleanupExpiredGuests() : accountLifecycle.cleanupExpiredLocalUsers();
    try {
      let blocked = false;
      const deadline = performance.now() + 5000;
      while (!blocked && performance.now() < deadline) {
        blocked =
          (
            await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory'
          AND ${pid}=ANY(pg_blocking_pids(pid))`
          ).length > 0;
        if (!blocked) await Bun.sleep(10);
      }
      expect(blocked).toBe(true);
    } finally {
      release.resolve();
    }
    await renewal;
    expect(await cleanup).toMatchObject({ changed: 0, skipped: 1 });
    expect((await sql`SELECT is_admin,account_expires FROM auth.users WHERE id=${id}::uuid`)[0]).toMatchObject({
      is_admin: true,
      account_expires: null,
    });
  });
  test("a temporary directory administrator may extend or remove its expiry; expiry writes never fence administrator reports", async () => {
    const id = await person("temporary", "freeipa", "2030-02-01T00:00:00Z");
    const rpc = spyOn(freeipa.client, "call").mockResolvedValue({ id: 0, error: null, result: { result: {} } });
    try {
      expect(await setExpiry({ id, ipaSession: "fixture", expiryDate: "2030-03-01" })).toMatchObject({ ok: true });
      expect((await sql`SELECT admin_observed_at::text AS observation FROM auth.users WHERE id=${id}::uuid`)[0]?.observation).toBe(
        "-infinity",
      );
      expect(await setExpiry({ id, ipaSession: "fixture", expiryDate: null })).toMatchObject({ ok: true });
      expect((await sql`SELECT account_expires FROM auth.users WHERE id=${id}::uuid`)[0]?.account_expires).toBeNull();
    } finally {
      rpc.mockRestore();
    }
  });
  test.each([false, true])("removing realm membership of a usable administrator refuses before RPC (nested=%s)", async (nested) => {
    const id = await person(`realm-${nested}`, "freeipa");
    const [realm] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups(name,cn,source) VALUES (${`people-${nested}`},${`people-${nested}`},'freeipa') RETURNING id`;
    await settings.set("freeipa.groups.base_ipa_realm", [`people-${nested}`]);
    const [child] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups(name,cn,source) VALUES (${`child-${nested}`},${`child-${nested}`},'freeipa') RETURNING id`;
    await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES (${id}::uuid,${nested ? child!.id : realm!.id}::uuid)`;
    if (nested) await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES (${realm!.id}::uuid,${child!.id}::uuid)`;
    const rpc = spyOn(freeipa.client, "call").mockResolvedValue({ id: 0, error: null, result: { result: {} } });
    try {
      expect(await removeMember({ id: realm!.id, ipaSession: "fixture", ...(nested ? { group: child!.id } : { user: id }) })).toMatchObject(
        { ok: false, code: "ADMIN_REMOVE_FIRST", status: 409 },
      );
      expect(rpc).not.toHaveBeenCalled();
    } finally {
      rpc.mockRestore();
    }
  });
  test("changing RP hostname cannot spend the last administrator's passkey; the same hostname preserves it", async () => {
    const id = await person("rp-host");
    await sql`UPDATE auth.users SET mail=NULL WHERE id=${id}::uuid`;
    await settings.set("app.url", "https://rp.example.test");
    await sql`INSERT INTO auth.webauthn_credentials(user_id,name,credential_id,public_key,rp_id)
      VALUES (${id}::uuid,'Key','review-rp',${new Uint8Array([1])},'rp.example.test')`;
    const change = { action: "settings.update" };
    await withAdminTransaction(change, (tx) => settings.set("app.url", "https://rp.example.test:8443", tx));
    await expect(withAdminTransaction(change, (tx) => settings.set("app.url", "https://other.example.test", tx))).rejects.toMatchObject({
      code: "LAST_ADMIN",
    });
    await sql`UPDATE auth.users SET mail='rp@example.test' WHERE id=${id}::uuid`;
    await withAdminTransaction(change, (tx) => settings.set("app.url", "https://other.example.test", tx));
    await expect(withAdminTransaction(change, (tx) => tx`UPDATE auth.users SET mail=NULL WHERE id=${id}::uuid`)).rejects.toMatchObject({
      code: "LAST_ADMIN",
    });
  });
  test("ordinary sign-out does not wait for the administrator advisory lock", async () => {
    const id = await person("ordinary-signout");
    await sql`UPDATE auth.users SET is_admin=false WHERE id=${id}::uuid`;
    const meter = await meterSql();
    const ready = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const blocker = sql.begin(async (tx) => {
      await lockAdmins(tx);
      ready.resolve();
      await release.promise;
    });
    await ready.promise;
    const operation = meter.during(() => session.revokeAllForUser(id));
    let completed = false;
    try {
      completed = await Promise.race([
        operation.then(
          () => true,
          () => true,
        ),
        Bun.sleep(200).then(() => false),
      ]);
    } finally {
      release.resolve();
      await blocker;
    }
    const statements = await operation.finally(() => meter.close());
    expect(completed).toBe(true);
    expect(statements.filter((statement) => statement.includes("pg_advisory"))).toEqual([]);
    console.info("P4 ordinary sign-out SQL statements", statements.length);
    expect(statements).toHaveLength(6);
  });
  test("a forced loss is recorded once rather than on every later cleanup of the same administrator", async () => {
    const id = await person("lost");
    const change = { action: "test.forced", target: { type: "user", id }, forced: true };
    await withAdminTransaction(change, (tx) => tx`UPDATE auth.users SET status='locked' WHERE id=${id}::uuid`);
    await withAdminTransaction(change, (tx) => tx`UPDATE auth.users SET status='locked' WHERE id=${id}::uuid`);
    expect(await sql`SELECT 1 FROM audit.events WHERE action='accounts.admin.none_left'`).toHaveLength(1);
  });
  test.each(["core", "freeipa"] as const)(
    "expiry audit for %s writes exactly one attributed event for success and refusal",
    async (source) => {
      const id = await person(`audit-${source}`, source);
      const actor = { userId: id, uid: `audit-${source}`, roles: ["admin"] };
      const login = spyOn(providers.ipa.auth, "getServiceSession").mockResolvedValue("fixture");
      const rpc = spyOn(freeipa.client, "call").mockResolvedValue({ id: 0, error: null, result: { result: {} } });
      try {
        expect(await accountsAppService.user.setExpiry({ actor, id, expiryDate: "2030-03-01" })).toMatchObject({
          ok: false,
          error: { code: "LAST_ADMIN" },
        });
        expect(
          await sql<
            { actor_user_id: string; outcome: string }[]
          >`SELECT actor_user_id,outcome FROM audit.events WHERE action='accounts.user.set_expiry'`,
        ).toEqual([{ actor_user_id: id, outcome: "denied" }]);
        await sql`TRUNCATE audit.events`;
        await person("audit-other");
        expect(await accountsAppService.user.setExpiry({ actor, id, expiryDate: "2030-03-01" })).toMatchObject({ ok: true });
        expect(
          await sql<
            { actor_user_id: string; outcome: string }[]
          >`SELECT actor_user_id,outcome FROM audit.events WHERE action='accounts.user.set_expiry'`,
        ).toEqual([{ actor_user_id: id, outcome: "allowed" }]);
      } finally {
        login.mockRestore();
        rpc.mockRestore();
      }
    },
  );
  test.each(["delete", "demote", "return"] as const)(
    "actual directory %s refuses administrator before RPC then releases both DB locks for an ordinary account",
    async (operation) => {
      const id = await person(`rpc-${operation}`, "freeipa");
      const actor = { userId: id, uid: `rpc-${operation}`, roles: ["admin"] };
      const login = spyOn(providers.ipa.auth, "getServiceSession").mockResolvedValue("fixture");
      const rpc = spyOn(freeipa.client, "call").mockImplementation(async () => {
        await sql.begin(async (tx) => {
          await tx`SET LOCAL lock_timeout='100ms'`;
          await lockAdmins(tx);
          await tx`SELECT id FROM auth.users WHERE id=${id}::uuid FOR UPDATE NOWAIT`;
        });
        return { id: 0, error: null, result: { result: {} } };
      });
      const run = () =>
        operation === "delete"
          ? deleteUser({ id, actor, ipaSession: "fixture" })
          : operation === "demote"
            ? demoteToGuest({ id, actor, ipaSession: "fixture" })
            : users.switchProvider({ id, provider: "local" });
      try {
        expect(await run()).toMatchObject({ ok: false, code: "ADMIN_REMOVE_FIRST" });
        expect(rpc).not.toHaveBeenCalled();
        await sql`UPDATE auth.users SET is_admin=false WHERE id=${id}::uuid`;
        expect(await run()).toMatchObject({ ok: true });
        expect(rpc).toHaveBeenCalledTimes(1);
      } finally {
        login.mockRestore();
        rpc.mockRestore();
      }
    },
  );
  test("ordinary directory backfill releases administrator and row locks across both RPCs", async () => {
    const id = await person("rpc-backfill", "freeipa");
    await sql`UPDATE auth.users SET is_admin=false WHERE id=${id}::uuid`;
    const login = spyOn(freeipa.session, "getServiceSession").mockResolvedValue("fixture");
    const rpc = spyOn(freeipa.client, "call").mockImplementation(async () => {
      await sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout='100ms'`;
        await lockAdmins(tx);
        await tx`SELECT id FROM auth.users WHERE id=${id}::uuid FOR UPDATE NOWAIT`;
      });
      return { id: 0, error: null, result: { result: { uid: ["rpc-backfill"] } } };
    });
    try {
      await processIpaBackfillAccount({
        input: { userId: id, uid: "rpc-backfill", minimumExpiry: "2030-03-01T23:59:59Z" },
        signal: new AbortController().signal,
      });
      expect(rpc).toHaveBeenCalledTimes(2);
    } finally {
      login.mockRestore();
      rpc.mockRestore();
    }
  });
  test("a successful remote deletion whose local commit fails keeps a reconciliation diagnostic and no success audit", async () => {
    const id = await person("failed-commit", "freeipa");
    await sql`UPDATE auth.users SET is_admin=false WHERE id=${id}::uuid`;
    const log = spyOn(console, "error");
    try {
      await expect(
        remoteAdminMutation(
          { id, source: "freeipa", operation: "remove", rejectAdmin: true, removesUsable: true, calls: 1 },
          async () => ({ ok: true, data: undefined }),
          async () => {
            throw new Error("test local commit failure");
          },
        ),
      ).rejects.toThrow("test local commit failure");
      expect(log.mock.calls.some((call) => String(call[1]).includes("FreeIPA user was deleted but local DB update failed"))).toBe(true);
      expect(await sql`SELECT 1 FROM audit.events WHERE outcome='allowed' AND target_id=${id}`).toHaveLength(0);
    } finally {
      log.mockRestore();
    }
  });
  test.each(["delete", "demote_to_local"])(
    "directory expiry cleanup commits its actual deletion after a renewal during the unlocked delete (%s)",
    async (policy) => {
      await settings.set("freeipa.account_transition_policy", policy);
      const id = await person("renew-remote", "freeipa", "2000-01-01T00:00:00Z");
      const login = spyOn(freeipa.session, "getServiceSession").mockResolvedValue("fixture");
      const rpc = spyOn(freeipa.client, "call").mockImplementation(async () => {
        await withAdminTransaction({ action: "test.renew" }, (tx) => tx`UPDATE auth.users SET account_expires=NULL WHERE id=${id}::uuid`);
        return { id: 0, error: null, result: { result: {} } };
      });
      try {
        expect(await accountLifecycle.demoteExpiredIpaUsers()).toMatchObject({ changed: 1, skipped: 0, failed: 0 });
        const [current] = await sql`SELECT source,is_admin FROM auth.users WHERE id=${id}::uuid`;
        if (policy === "delete") expect(current).toBeUndefined();
        else expect(current).toMatchObject({ source: "core", is_admin: false });
        expect(await sql`SELECT 1 FROM audit.events WHERE action='accounts.admin.none_left' AND target_id=${id}`).toHaveLength(1);
      } finally {
        login.mockRestore();
        rpc.mockRestore();
      }
    },
  );
  test.each(["delete", "demote_to_local"])("directory expiry cleanup rechecks a renewal before its delete RPC (%s)", async (policy) => {
    await settings.set("freeipa.account_transition_policy", policy);
    const id = await person("renew-before-rpc", "freeipa", "2000-01-01T00:00:00Z");
    const login = spyOn(freeipa.session, "getServiceSession").mockImplementation(async () => {
      await withAdminTransaction({ action: "test.renew" }, (tx) => tx`UPDATE auth.users SET account_expires=NULL WHERE id=${id}::uuid`);
      return "fixture";
    });
    const rpc = spyOn(freeipa.client, "call");
    try {
      expect(await accountLifecycle.demoteExpiredIpaUsers()).toMatchObject({ changed: 0, skipped: 1, failed: 0 });
      expect(rpc).not.toHaveBeenCalled();
      expect((await sql`SELECT source,is_admin,account_expires FROM auth.users WHERE id=${id}::uuid`)[0]).toMatchObject({
        source: "freeipa",
        is_admin: true,
        account_expires: null,
      });
    } finally {
      login.mockRestore();
      rpc.mockRestore();
    }
  });
});
