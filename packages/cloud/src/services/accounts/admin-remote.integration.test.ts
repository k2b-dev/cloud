import { afterAll, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import { setExpiry } from "../ipa/users";
import { providers } from "../providers";
import * as settings from "../settings";
import { lockAdmins } from "./admin-guard";
import { remoteAdminMutation } from "./admin-remote";
import { setAccountAdmin } from "./admins";
import * as users from "./users";

const configureDirectory = async () => {
  for (const [key, value] of Object.entries({
    "freeipa.enable": true,
    "freeipa.url": "fixture.invalid",
    "freeipa.service_user": "fixture",
    "freeipa.service_password": "fixture-only",
    "freeipa.groups.base_sync": ["cloud"],
    "freeipa.groups.base_ipa_realm": ["cloud-users"],
  }))
    await settings.set(key, value);
};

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
      { id: user!.id, source: "freeipa", operation: "remove", rejectAdmin: true, removesUsable: true, calls: 1 },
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
        { id: user!.id, source: "core", operation: "switch_provider", rejectAdmin: true, removesUsable: true, calls: 1 },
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
        { id: user!.id, source: "core", operation: "set_expiry", rejectAdmin: false, removesUsable: true, calls: 1 },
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
      { id: user!.id, source: "freeipa", operation: "set_expiry", rejectAdmin: false, removesUsable: false, calls: 1 },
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
        { id: user!.id, source: "freeipa", operation: "remove", rejectAdmin: true, removesUsable: true, calls: 1 },
        async () => ({ ok: false, error: "Directory unavailable", status: 503 }),
        async () => {
          throw new Error("Must not commit");
        },
      ),
    ).toMatchObject({ ok: false, status: 503 });
    expect(await sql`SELECT 1 FROM audit.events WHERE target_id=${user!.id} AND outcome='allowed'`).toHaveLength(0);
  });
  test.each(["expiry", "revoke"] as const)("an in-flight expiry reserves permanent administrator protection against %s", async (other) => {
    await configureDirectory();
    const [first, second] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin,mail)
      VALUES ('expiry-first','freeipa','user',true,'first@example.test'),('expiry-second',${other === "expiry" ? "freeipa" : "core"},'user',true,'second@example.test') RETURNING id`;
    await sql`INSERT INTO auth.webauthn_credentials(user_id,name,credential_id,public_key,rp_id)
      VALUES (${first!.id}::uuid,'Key','first-expiry',${new Uint8Array([1])},'localhost'),
        (${second!.id}::uuid,'Key','second-expiry',${new Uint8Array([1])},'localhost')`;
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const rpc = spyOn(freeipa.client, "call").mockImplementation(async ({ args }) => {
      if (args?.[0] === "expiry-first") {
        entered.resolve();
        await release.promise;
      }
      return { id: 0, error: null, result: { result: {} } };
    });
    const expire = (id: string) => setExpiry({ id, ipaSession: "fixture", expiryDate: "2031-01-01" });
    const pending = expire(first!.id);
    try {
      await Promise.race([
        entered.promise,
        pending.then((result) => {
          throw new Error(`Expiry did not reach directory: ${JSON.stringify(result)}`);
        }),
      ]);
      const result = other === "expiry" ? await expire(second!.id) : await setAccountAdmin({ id: second!.id, admin: false });
      expect(result).toMatchObject({ ok: false, code: "LAST_ADMIN" });
    } finally {
      release.resolve();
      try {
        await pending;
      } finally {
        rpc.mockRestore();
        await settings.set("freeipa.enable", false);
      }
    }
  });
  test("removing an expiry cannot count as permanent until the directory confirms it", async () => {
    await configureDirectory();
    const [temporary, permanent] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin,mail,account_expires)
      VALUES ('expiry-relaxed','freeipa','user',true,'temporary@example.test','2031-01-01'),
        ('expiry-permanent','core','user',true,'permanent@example.test',NULL) RETURNING id`;
    await sql`INSERT INTO auth.webauthn_credentials(user_id,name,credential_id,public_key,rp_id)
      VALUES (${temporary!.id}::uuid,'Key','temporary-expiry',${new Uint8Array([1])},'localhost'),
        (${permanent!.id}::uuid,'Key','permanent-expiry',${new Uint8Array([1])},'localhost')`;
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const rpc = spyOn(freeipa.client, "call").mockImplementation(async () => {
      entered.resolve();
      await release.promise;
      return { result: null, error: { kind: "rpc", code: 4301, name: "ACIError", message: "Directory refused expiry change" }, id: 0 };
    });
    const pending = setExpiry({ id: temporary!.id, ipaSession: "fixture", expiryDate: null });
    try {
      await Promise.race([
        entered.promise,
        pending.then((result) => {
          throw new Error(`Expiry did not reach directory: ${JSON.stringify(result)}`);
        }),
      ]);
      expect(await setExpiry({ id: permanent!.id, ipaSession: "fixture", expiryDate: "2031-01-01" })).toMatchObject({
        ok: false,
        code: "LAST_ADMIN",
      });
    } finally {
      release.resolve();
      try {
        expect(await pending).toMatchObject({ ok: false });
      } finally {
        rpc.mockRestore();
        await settings.set("freeipa.enable", false);
      }
    }
    expect((await sql`SELECT account_expires FROM auth.users WHERE id=${temporary!.id}::uuid`)[0]?.account_expires?.toISOString()).toBe(
      "2031-01-01T00:00:00.000Z",
    );
    expect((await sql`SELECT account_expires FROM auth.users WHERE id=${permanent!.id}::uuid`)[0]?.account_expires).toBeNull();
  });
  test.each([false, true])("failed expiry restores its previous date unless a newer observation owns it (%s)", async (newer) => {
    const [user] = await sql<
      { id: string }[]
    >`INSERT INTO auth.users(uid,source,profile) VALUES ('rollback-expiry','freeipa','user') RETURNING id`;
    const result = await remoteAdminMutation(
      {
        id: user!.id,
        source: "freeipa",
        operation: "set_expiry",
        rejectAdmin: false,
        removesUsable: true,
        nextExpiry: new Date("2031-01-01"),
        calls: 1,
      },
      async () => {
        expect((await sql`SELECT account_expires IS NOT NULL AS reserved FROM auth.users WHERE id=${user!.id}::uuid`)[0]?.reserved).toBe(
          true,
        );
        if (newer)
          await sql.begin(async (tx) => {
            await lockAdmins(tx);
            await tx`UPDATE auth.users SET account_expires='2035-01-01',account_expires_observed_at=clock_timestamp() WHERE id=${user!.id}::uuid`;
          });
        return { ok: false, status: 503, error: "Unavailable" };
      },
      async () => {
        throw new Error("Must not commit");
      },
    );
    expect(result).toMatchObject({ ok: false, status: 503 });
    const stored = (await sql`SELECT account_expires FROM auth.users WHERE id=${user!.id}::uuid`)[0]?.account_expires;
    if (newer) expect(stored?.toISOString()).toBe("2035-01-01T00:00:00.000Z");
    else expect(stored).toBeNull();
  });

  test("an email edit between creation preflight and promotion cannot take over a Core administrator", async () => {
    await configureDirectory();
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin,mail)
      VALUES ('promotion-race','core','user',true,'before@example.test') RETURNING id`;
    const actualCreate = providers.ipa.users.create;
    const login = spyOn(providers.ipa.auth, "getServiceSession").mockResolvedValue("service-fixture");
    const create = spyOn(providers.ipa.users, "create").mockImplementation(async (params) => {
      await sql`UPDATE auth.users SET mail='target@example.test' WHERE id=${user!.id}::uuid`;
      return actualCreate(params);
    });
    const rpc = spyOn(freeipa.client, "call").mockResolvedValue({
      result: null,
      error: { kind: "rpc", code: 4301, name: "ACIError", message: "Unexpected directory call" },
      id: 0,
    });
    try {
      expect(
        await users.create({
          data: {
            provider: "ipa",
            profile: "user",
            email: "target@example.test",
            givenname: "Example",
            sn: "Person",
            accountExpires: null,
          },
        }),
      ).toMatchObject({ ok: false, code: "ADMIN_REMOVE_FIRST" });
      expect((await sql`SELECT source,is_admin,profile FROM auth.users WHERE id=${user!.id}::uuid`)[0]).toMatchObject({
        source: "core",
        is_admin: true,
        profile: "user",
      });
      expect(rpc).not.toHaveBeenCalled();
    } finally {
      rpc.mockRestore();
      create.mockRestore();
      login.mockRestore();
      await settings.set("freeipa.enable", false);
    }
  });

  test("creating at an existing Core address uses the same admin refusal as switching; ordinary promotion still works", async () => {
    await configureDirectory();
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin,mail)
      VALUES ('create-existing','core','user',true,'existing@example.test') RETURNING id`;
    const login = spyOn(providers.ipa.auth, "getServiceSession").mockResolvedValue("service-fixture");
    const rpc = spyOn(freeipa.client, "call").mockImplementation(async ({ method }) =>
      method === "user_show"
        ? { result: null, error: { kind: "rpc", code: 4001, name: "NotFound", message: "not found" }, id: 0 }
        : { result: { result: { uid: ["create-existing"] } }, error: null, id: 0 },
    );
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
      expect(rpc).not.toHaveBeenCalled();
      expect((await sql`SELECT is_admin,source FROM auth.users WHERE id=${user!.id}::uuid`)[0]).toMatchObject({
        is_admin: true,
        source: "core",
      });
      await sql`UPDATE auth.users SET is_admin=false WHERE id=${user!.id}::uuid`;
      expect(await users.create({ data })).toMatchObject({ ok: true });
      expect(rpc.mock.calls.map(([call]) => call.method)).toEqual(["user_show", "user_add"]);
      expect((await sql`SELECT source FROM auth.users WHERE id=${user!.id}::uuid`)[0]?.source).toBe("freeipa");
    } finally {
      rpc.mockRestore();
      login.mockRestore();
      await settings.set("freeipa.enable", false);
    }
  });
});
