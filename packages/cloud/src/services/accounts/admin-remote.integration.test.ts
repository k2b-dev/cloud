import { afterAll, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { lockAdmins } from "./admin-guard";
import { remoteAdminMutation } from "./admin-remote";
import { setAccountAdmin } from "./admins";
import * as users from "./users";
import { providers } from "../providers";
import * as settings from "../settings";

suiteFor("database", "valkey")("remote administrator decisions", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    database = await useMigratedDatabase("admin_remote");
  });
  beforeEach(async () => {
    setSystemTime(new Date("2030-01-02T03:04:05Z"));
    await settings.set("app.url", "http://localhost:3000");
    await sql`TRUNCATE auth.users,audit.events CASCADE`.simple();
    await sql`UPDATE settings.migrations SET applied_at=now()-interval '7 minutes' WHERE name='account-admin-fields-v1'`;
    await sql`UPDATE auth.sources SET may_set_admin=false WHERE id='freeipa'`;
  });
  afterAll(async () => {
    setSystemTime();
    await database?.drop();
  });

  test("a grant during the unlocked RPC cannot reverse deletion and its last-admin loss is recorded", async () => {
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,mail)
      VALUES ('remote-target','freeipa','user','remote@example.test') RETURNING id`;
    const [admin] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin,mail)
      VALUES ('previous-admin','core','user',true,'previous@example.test') RETURNING id`;
    const result = await remoteAdminMutation(
      { id: user!.id, source: "freeipa", operation: "remove", rejectAdmin: true, removesUsable: true },
      async () => {
        // Another transaction can immediately take both locks while the RPC is in flight.
        await sql.begin(async (tx) => {
          await tx`SET LOCAL lock_timeout='100ms'`;
          await lockAdmins(tx);
          await tx`SELECT id FROM auth.users WHERE id=${user!.id}::uuid FOR UPDATE NOWAIT`;
        });
        // A passkey is a configured sign-in way even without a directory connection.
        await sql`INSERT INTO auth.webauthn_credentials(user_id,name,credential_id,public_key,rp_id)
        VALUES (${user!.id}::uuid,'Key','remote-key',${new Uint8Array([1])},'localhost')`;
        expect(await setAccountAdmin({ id: user!.id, admin: true })).toMatchObject({ ok: true });
        expect(await setAccountAdmin({ id: admin!.id, admin: false })).toMatchObject({ ok: true });
        return { ok: true, data: undefined };
      },
      async (tx) => {
        await tx`DELETE FROM auth.users WHERE id=${user!.id}::uuid`;
        return { ok: true, data: undefined };
      },
    );
    expect(result.ok).toBe(true);
    expect(await sql`SELECT 1 FROM auth.users WHERE id=${user!.id}::uuid`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM audit.events WHERE action='accounts.admin.none_left' AND target_id=${user!.id}`).toHaveLength(1);
  });

  test("an administrator is refused before a destructive RPC even when another admin exists", async () => {
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin,mail)
      VALUES ('remote-admin','core','user',true,'remote-admin@example.test') RETURNING id`;
    await sql`INSERT INTO auth.users(uid,source,profile,is_admin,mail) VALUES ('other-admin','core','user',true,'other@example.test')`;
    let called = false;
    expect(
      await remoteAdminMutation(
        { id: user!.id, source: "core", operation: "switch_provider", rejectAdmin: true, removesUsable: true },
        async () => {
          called = true;
          return { ok: true, data: undefined };
        },
        async () => ({ ok: true, data: undefined }),
      ),
    ).toMatchObject({ ok: false, code: "ADMIN_REMOVE_FIRST" });
    expect(called).toBe(false);
  });

  test("expiry of the last administrator is refused before the RPC", async () => {
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin,mail)
      VALUES ('expiry-admin','core','user',true,'expiry@example.test') RETURNING id`;
    expect(
      await remoteAdminMutation(
        { id: user!.id, source: "core", operation: "set_expiry", rejectAdmin: false, removesUsable: true },
        async () => {
          throw new Error("Must not call directory");
        },
        async () => ({ ok: true, data: undefined }),
      ),
    ).toMatchObject({ ok: false, code: "LAST_ADMIN" });
    expect(await sql`SELECT 1 FROM audit.events WHERE error_code='LAST_ADMIN' AND outcome='denied'`).toHaveLength(1);
  });

  test("an observation made during the RPC is newer than the operation's preflight", async () => {
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile)
      VALUES ('remote-newer','freeipa','guest') RETURNING id`;
    const result = await remoteAdminMutation(
      { id: user!.id, source: "freeipa", operation: "set_expiry", rejectAdmin: false, removesUsable: false },
      async () => {
        await sql.begin(async (tx) => {
          await lockAdmins(tx);
          await tx`UPDATE auth.users SET account_expires='2035-01-01T00:00:00Z',admin_observed_at=clock_timestamp() WHERE id=${user!.id}::uuid`;
        });
        return { ok: true, data: undefined };
      },
      async (tx, _data, observedAt) => {
        const [order] = await tx`SELECT admin_observed_at>${observedAt}::timestamptz AS newer FROM auth.users WHERE id=${user!.id}::uuid`;
        expect(order?.newer).toBe(true);
        return { ok: true, data: undefined };
      },
    );
    expect(result.ok).toBe(true);
  });

  test("an unsuccessful RPC never commits or writes a success event", async () => {
    const [user] = await sql<
      { id: string }[]
    >`INSERT INTO auth.users(uid,source,profile) VALUES ('remote-error','freeipa','guest') RETURNING id`;
    expect(
      await remoteAdminMutation(
        { id: user!.id, source: "freeipa", operation: "remove", rejectAdmin: true, removesUsable: true },
        async () => ({ ok: false, error: "Directory unavailable", status: 503 }),
        async () => {
          throw new Error("Must not commit");
        },
      ),
    ).toMatchObject({ ok: false, status: 503 });
    expect(await sql`SELECT 1 FROM audit.events WHERE target_id=${user!.id} AND outcome='allowed'`).toHaveLength(0);
  });

  test("creating at an existing Core address uses the same admin refusal as switching; ordinary promotion still works", async () => {
    await settings.set("freeipa.enable", true);
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin,mail)
      VALUES ('create-existing','core','user',true,'existing@example.test') RETURNING id`;
    const login = spyOn(providers.ipa.auth, "getServiceSession").mockResolvedValue("service-fixture");
    const create = spyOn(providers.ipa.users, "create").mockImplementation(async () => {
      await sql`UPDATE auth.users SET source='freeipa',admin=false WHERE id=${user!.id}::uuid`;
      return { ok: true, data: { id: user!.id, uid: "create-existing", accountExpires: null, _temporaryPassword: "", reactivated: false } };
    });
    const data = {
      provider: "ipa",
      profile: "user",
      email: "existing@example.test",
      givenname: "Example",
      sn: "Person",
      accountExpires: null,
    } as const;
    try {
      const refused = await users.create({ data });
      expect(refused).toMatchObject({ ok: false, code: "ADMIN_REMOVE_FIRST" });
      const switched = await users.switchProvider({ id: user!.id, provider: "ipa" });
      if (refused.ok || switched.ok) throw new Error("An administrator must not be promoted");
      expect(switched).toEqual(refused);
      expect(create).not.toHaveBeenCalled();
      expect((await sql`SELECT is_admin,source FROM auth.users WHERE id=${user!.id}::uuid`)[0]).toMatchObject({
        is_admin: true,
        source: "core",
      });
      await sql`UPDATE auth.users SET is_admin=false WHERE id=${user!.id}::uuid`;
      expect(await users.create({ data })).toMatchObject({ ok: true });
      expect(create).toHaveBeenCalledTimes(1);
      expect((await sql`SELECT source FROM auth.users WHERE id=${user!.id}::uuid`)[0]?.source).toBe("freeipa");
    } finally {
      create.mockRestore();
      login.mockRestore();
      await settings.set("freeipa.enable", false);
    }
  });
});
