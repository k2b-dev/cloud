import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { useTestAppRegistry } from "../../../../../scripts/fixtures/app-registry";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { initializeTestPlatform, suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { quoteTestDatabase } from "../../../../../scripts/fixtures/test-infra-env";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import { accountLifecycle } from "../account-lifecycle";
import { isAccountLocked } from "../account-lock";
import { accounts } from "../accounts";
import { resolveInvocationAuthority } from "../identity/invocation-actor";
import type { CloudInvocationClaims } from "../identity/invocation-token";
import { mandates } from "../mandates";
import { resolveOAuthTokenActor } from "../oauth-tokens";
import { serviceAccountCredentials } from "../service-account-credentials";
import { session } from "../session";
import { createTestBrowserSignIn, createTestSession } from "../session/session.test-fixture";
import * as settings from "../settings";
import { preserveTestSettings } from "../settings/settings.test-fixture";
import { syncFromIpa, syncUser } from "./sync";

// Keep successive directory observations inside one millisecond, in a private database.
// PostgreSQL stores microseconds; converting an observation to Date must not reorder it before a prior lock.
if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("ipa_lock_clock");
  afterAll(() => database.drop());
  await sql`CREATE SCHEMA ipa_test_clock`;
  await sql`CREATE SEQUENCE ipa_test_clock.ticks`;
  await sql`CREATE TABLE ipa_test_clock.origin AS SELECT '2026-11-12T12:00:00.123000Z'::timestamptz AS at`;
  await sql`CREATE FUNCTION ipa_test_clock.clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE AS $$
    SELECT at + nextval('ipa_test_clock.ticks') * interval '1 microsecond' FROM ipa_test_clock.origin
  $$`;
  await sql.unsafe(`ALTER DATABASE ${quoteTestDatabase(database.name)} SET search_path TO ipa_test_clock, public, pg_catalog`);
  await sql.unsafe(`ALTER DATABASE ${quoteTestDatabase(database.name)} SET DateStyle TO 'German'`);
  await sql.unsafe(`ALTER DATABASE ${quoteTestDatabase(database.name)} SET TimeZone TO 'Europe/Berlin'`);
  await initializeTestPlatform();
}
await import("../../../../../scripts/fixtures/authorization-preload");

const config = {
  "freeipa.enable": true,
  "freeipa.url": "ipa.example.test",
  "freeipa.service_user": "example",
  "freeipa.service_password": "fictional",
  "freeipa.groups.base_sync": ["cloud"],
  "freeipa.groups.base_ipa_realm": ["people"],
  "freeipa.account_transition_policy": "delete",
  "freeipa.sync_guard.max_user_change_percent": 100,
};

suiteFor(
  "database",
  "valkey",
  "nats",
)("a FreeIPA account lock", () => {
  preserveTestSettings(Object.keys(config));
  useTestAppRegistry(["mail", "spaces"]);
  const uid = `locked-${crypto.randomUUID().slice(0, 8)}`;
  const remote: Record<string, unknown> = {
    uid: [uid],
    givenname: ["Ada"],
    sn: ["Lovelace"],
    mail: [`${uid}@example.test`],
    uidnumber: ["41000"],
    gidnumber: ["41000"],
    nsaccountlock: false,
  };
  let inScope = true;
  let rpc: ReturnType<typeof spyOn<typeof freeipa.client, "call">>;
  let ipaSession: ReturnType<typeof spyOn<typeof freeipa.session, "getServiceSession">>;
  const list = (result: unknown) => ({ id: 0, error: null, result: { truncated: false, result } });
  const userId = async () => (await sql<{ id: string }[]>`SELECT id FROM auth.users WHERE uid = ${uid} AND provider = 'ipa'`)[0]!.id;
  const epoch = async (id: string) =>
    Number((await sql<{ auth_epoch: string }[]>`SELECT auth_epoch FROM auth.users WHERE id = ${id}::uuid`)[0]!.auth_epoch);
  const invocation = (id: string): CloudInvocationClaims => ({
    iss: "http://example.test",
    aud: "app:mail",
    token_use: "invocation",
    sub: id,
    principal_type: "user",
    access_subject_type: "user",
    access_subject_id: id,
    act: { sub: "app:core" },
    credential_kind: "session",
    scopes: [],
    op: "capability.query:messages",
    schema_hash: null,
    ver: 1,
    jti: crypto.randomUUID(),
    iat: 1,
    nbf: 1,
    exp: 30,
  });

  const issues = async (id: string) => {
    const app = new Hono().post("/login", async (c) => c.json({ token: await session.create(c, id, { method: "passkey", notify: null }) }));
    return (await app.request("/login", { method: "POST" })).status;
  };

  beforeEach(async () => {
    inScope = true;
    for (const [key, value] of Object.entries(config)) await settings.set(key, value);
    ipaSession = spyOn(freeipa.session, "getServiceSession").mockResolvedValue("fictional-session");
    rpc = spyOn(freeipa.client, "call").mockImplementation(async ({ method }) => {
      if (method === "user_find") return list([remote]);
      if (method === "group_find")
        return list([
          { cn: ["cloud"], member_user: inScope ? [uid] : [] },
          { cn: ["people"], member_user: [uid] },
        ]);
      if (method === "user_show") return { id: 0, error: null, result: { result: remote } };
      throw new Error(`Unexpected FreeIPA call ${method}`);
    });
  });
  afterEach(() => {
    rpc.mockRestore();
    ipaSession.mockRestore();
  });
  afterAll(async () => {
    await sql`DELETE FROM auth.users WHERE uid = ${uid}`;
  });

  test("ends every credential at the next sync and unlocking restores the account", async () => {
    remote.nsaccountlock = false;
    await syncFromIpa();
    const id = await userId();
    const owner = await accounts.users.get({ id });
    if (!owner) throw new Error("Missing synced user");
    const token = await createTestSession(id);
    const apiKey = await serviceAccountCredentials.createUserApiToken({
      user: owner,
      browserSignIn: await createTestBrowserSignIn(id),
      name: "Lock test",
    });
    if (!apiKey.ok) throw new Error(apiKey.error.message);
    const created = await mandates.create({
      authority: { kind: "interactive", userId: id },
      subject: { type: "user", id },
      ownerAppId: "mail",
      workloadType: "incoming.automation",
      workloadId: crypto.randomUUID(),
      policy: { version: 1, apps: ["spaces"], operations: ["capability.query:space.read"], actions: "deny" },
    });
    if (!created.ok) throw new Error(created.error.message);
    const mandate = { mandateId: created.data.id, ownerAppId: "mail", targetAppId: "spaces", operation: "capability.query:space.read" };
    const oauth = async () => ({ client_id: "cloud-cli", id, sub: id, scope: "write", auth_epoch: await epoch(id) });

    expect((await session.authenticate(token))?.user.id).toBe(id);
    expect(await serviceAccountCredentials.authenticateApiToken(apiKey.data.token)).not.toBeNull();
    expect(await resolveOAuthTokenActor(await oauth())).not.toBeNull();
    expect(await resolveInvocationAuthority(invocation(id), sql)).not.toBeNull();
    expect((await mandates.validateIssueAuthority(mandate)).ok).toBe(true);

    remote.nsaccountlock = true;
    await syncFromIpa();

    expect(await userId()).toBe(id);
    expect(await session.authenticate(token)).toBeNull();
    await expect(createTestSession(id)).rejects.toThrow("403");
    expect(await serviceAccountCredentials.authenticateApiToken(apiKey.data.token)).toBeNull();
    expect(await resolveOAuthTokenActor(await oauth())).toBeNull();
    expect(await resolveInvocationAuthority(invocation(id), sql)).toBeNull();
    expect((await mandates.validateIssueAuthority(mandate)).ok).toBe(false);
    expect((await syncUser(uid)).status).toBe("locked");

    remote.nsaccountlock = false;
    await syncFromIpa();

    expect(await session.authenticate(token)).toBeNull();
    expect((await session.authenticate(await createTestSession(id)))?.user.id).toBe(id);
    expect(await serviceAccountCredentials.authenticateApiToken(apiKey.data.token)).not.toBeNull();
    expect(await resolveOAuthTokenActor(await oauth())).not.toBeNull();
    expect(await resolveInvocationAuthority(invocation(id), sql)).not.toBeNull();
    expect((await mandates.validateIssueAuthority(mandate)).ok).toBe(true);
    expect((await syncUser(uid)).status).toBe("synced");
  });

  test("a lock seen at sign-in ends the account's existing sessions", async () => {
    remote.nsaccountlock = false;
    await syncFromIpa();
    const id = await userId();
    const token = await createTestSession(id);
    remote.nsaccountlock = true;
    expect((await syncUser(uid)).status).toBe("locked");
    expect(await session.authenticate(token)).toBeNull();
    await expect(createTestSession(id)).rejects.toThrow("403");
    remote.nsaccountlock = false;
    expect((await syncUser(uid)).status).toBe("synced");
    expect((await session.authenticate(await createTestSession(id)))?.user.id).toBe(id);
  });

  test("an app request cannot open a session for a locked account", async () => {
    remote.nsaccountlock = true;
    await syncFromIpa();
    const id = await userId();
    const app = new Hono().post("/login", async (c) => c.json({ token: await session.create(c, id, { method: "passkey", notify: null }) }));
    expect((await app.request("/login", { method: "POST" })).status).toBe(403);
  });

  test("an unlocked observation that started before a newer lock keeps the lock", async () => {
    remote.nsaccountlock = false;
    await syncFromIpa();
    const id = await userId();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    rpc.mockImplementationOnce(async ({ method }) => {
      expect(method).toBe("user_show");
      const snapshot = { ...remote };
      started.resolve();
      await release.promise;
      return { id: 0, error: null, result: { result: snapshot } };
    });
    const olderSync = syncUser(uid);
    try {
      await started.promise;
      remote.nsaccountlock = true;
      expect((await syncUser(uid)).status).toBe("locked");
    } finally {
      release.resolve();
      await olderSync;
    }
    expect(await issues(id)).toBe(403);
    remote.nsaccountlock = false;
    expect((await syncUser(uid)).status).toBe("synced");
    expect(await issues(id)).toBe(200);
  });

  test("a lock is recorded even when its read started before an unlocked read", async () => {
    remote.nsaccountlock = false;
    await syncFromIpa();
    const id = await userId();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    rpc.mockImplementationOnce(async ({ method }) => {
      expect(method).toBe("user_show");
      started.resolve();
      await release.promise;
      return { id: 0, error: null, result: { result: { ...remote, nsaccountlock: true } } };
    });
    const olderSync = syncUser(uid);
    try {
      await started.promise;
      expect((await syncUser(uid)).status).toBe("synced");
    } finally {
      release.resolve();
      await olderSync;
    }
    expect(await isAccountLocked(id)).toBe(true);
    expect((await sql`SELECT status FROM auth.users WHERE id=${id}::uuid`)[0]?.status).toBe("locked");
    expect((await sql`SELECT locked_at FROM auth.user_ipa_data WHERE user_id=${id}::uuid`)[0]?.locked_at).not.toBeNull();
  });

  test.each(["pending", "finished"] as const)(
    "a full-sync lock supersedes an unlocked sign-in whose read is %s (S1/S2)",
    async (signInState) => {
      remote.nsaccountlock = false;
      await syncFromIpa();
      const id = await userId();
      const token = await createTestSession(id);
      const fullStarted = Promise.withResolvers<void>();
      const releaseFull = Promise.withResolvers<void>();
      const signInStarted = Promise.withResolvers<void>();
      const releaseSignIn = Promise.withResolvers<void>();
      rpc.mockImplementation(async ({ method }) => {
        if (method === "user_find") {
          fullStarted.resolve();
          await releaseFull.promise;
          return list([{ ...remote, nsaccountlock: true }]);
        }
        if (method === "group_find")
          return list([
            { cn: ["cloud"], member_user: [uid] },
            { cn: ["people"], member_user: [uid] },
          ]);
        if (method === "user_show") {
          signInStarted.resolve();
          if (signInState === "pending") await releaseSignIn.promise;
          return { id: 0, error: null, result: { result: { ...remote, nsaccountlock: false } } };
        }
        throw new Error(`Unexpected FreeIPA call ${method}`);
      });
      const fullSync = syncFromIpa();
      let signIn: ReturnType<typeof syncUser> | undefined;
      try {
        await fullStarted.promise;
        signIn = syncUser(uid);
        await signInStarted.promise;
        if (signInState === "finished") {
          expect((await signIn).status).toBe("synced");
          expect(await isAccountLocked(id)).toBe(false);
        }
        releaseFull.resolve();
        await fullSync;
        expect(await isAccountLocked(id)).toBe(true);
        expect(await session.authenticate(token)).toBeNull();
        releaseSignIn.resolve();
        await signIn;
        expect(await isAccountLocked(id)).toBe(true);
        expect(await issues(id)).toBe(403);
        expect((await sql`SELECT locked_at FROM auth.user_ipa_data WHERE user_id=${id}::uuid`)[0]?.locked_at).not.toBeNull();
      } finally {
        releaseFull.resolve();
        releaseSignIn.resolve();
        await Promise.allSettled([fullSync, ...(signIn ? [signIn] : [])]);
      }
    },
  );

  test("a repeated old-writer lock survives an active observation started before it", async () => {
    remote.nsaccountlock = true;
    await syncFromIpa();
    const id = await userId();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    remote.nsaccountlock = false;
    rpc.mockImplementationOnce(async ({ method }) => {
      expect(method).toBe("user_show");
      started.resolve();
      await release.promise;
      return { id: 0, error: null, result: { result: remote } };
    });
    const olderSync = syncUser(uid);
    try {
      await started.promise;
      await sql`INSERT INTO auth.user_ipa_data(user_id,locked_at) VALUES(${id}::uuid,clock_timestamp())
        ON CONFLICT(user_id) DO UPDATE SET locked_at=EXCLUDED.locked_at`;
    } finally {
      release.resolve();
      await olderSync;
    }
    expect(await isAccountLocked(id)).toBe(true);
    expect(
      (
        await sql`SELECT u.status_observed_at=i.locked_at AS same FROM auth.users u
      JOIN auth.user_ipa_data i ON i.user_id=u.id WHERE u.id=${id}::uuid`
      )[0]?.same,
    ).toBe(true);
    await syncUser(uid);
    expect(await isAccountLocked(id)).toBe(false);
  });

  test("an old-writer unlock cannot discard a directory lock observation already in flight", async () => {
    remote.nsaccountlock = true;
    await syncFromIpa();
    const id = await userId();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    rpc.mockImplementationOnce(async ({ method }) => {
      expect(method).toBe("user_show");
      started.resolve();
      await release.promise;
      return { id: 0, error: null, result: { result: remote } };
    });
    const lockSync = syncUser(uid);
    let token: string | undefined;
    try {
      await started.promise;
      // Old unlocked writes carry no observation timestamp; they must not invent a newer one.
      await sql`UPDATE auth.user_ipa_data SET locked_at=NULL WHERE user_id=${id}::uuid`;
      expect(await isAccountLocked(id)).toBe(false);
      token = await createTestSession(id);
    } finally {
      release.resolve();
      await lockSync;
    }
    expect(await isAccountLocked(id)).toBe(true);
    expect(await session.authenticate(token!)).toBeNull();
  });

  test("Core accounts and missing accounts use the same status check", async () => {
    const id = crypto.randomUUID();
    await sql`INSERT INTO auth.users(id,uid,source,profile) VALUES(${id}::uuid,${`core-${id}`},'core','user')`;
    try {
      expect(await isAccountLocked(id)).toBe(false);
      for (const status of ["locked", "removed"]) {
        await sql`UPDATE auth.users SET status=${status} WHERE id=${id}::uuid`;
        expect(await isAccountLocked(id)).toBe(true);
        expect(await issues(id)).toBe(403);
      }
      await expect(sql`UPDATE auth.users SET status='unknown' WHERE id=${id}::uuid`.execute()).rejects.toThrow();
    } finally {
      await sql`DELETE FROM auth.users WHERE id=${id}::uuid`;
    }
    expect(await isAccountLocked(id)).toBe(true);
  });

  test("a failed credential revocation rolls the new lock back with its mirror", async () => {
    remote.nsaccountlock = false;
    await syncFromIpa();
    const id = await userId();
    const token = await createTestSession(id);
    const before = await epoch(id);
    const revoke = spyOn(session, "revokeAllForUserInTransaction").mockRejectedValueOnce(new Error("deliberate revocation failure"));
    remote.nsaccountlock = true;
    try {
      await expect(syncUser(uid)).rejects.toThrow("deliberate revocation failure");
    } finally {
      revoke.mockRestore();
      remote.nsaccountlock = false;
    }
    expect(await epoch(id)).toBe(before);
    expect(await isAccountLocked(id)).toBe(false);
    expect((await sql`SELECT locked_at FROM auth.user_ipa_data WHERE user_id=${id}::uuid`)[0]?.locked_at).toBeNull();
    expect((await session.authenticate(token))?.user.id).toBe(id);
  });

  test("the last release's lock transaction ends credentials while new code reads status", async () => {
    remote.nsaccountlock = false;
    await syncFromIpa();
    const id = await userId();
    const token = await createTestSession(id);
    await sql.begin(async (tx) => {
      await tx`SELECT id FROM auth.users WHERE id=${id}::uuid FOR UPDATE`;
      const [previous] =
        await tx`SELECT EXISTS(SELECT 1 FROM auth.user_ipa_data WHERE user_id=${id}::uuid AND locked_at IS NOT NULL) AS locked`;
      await tx`INSERT INTO auth.user_ipa_data(user_id,locked_at) VALUES(${id}::uuid,clock_timestamp())
        ON CONFLICT(user_id) DO UPDATE SET locked_at=EXCLUDED.locked_at`;
      if (!previous?.locked) await session.revokeAllForUserInTransaction(tx, id);
    });
    expect(await isAccountLocked(id)).toBe(true);
    expect(await session.authenticate(token)).toBeNull();
    await syncUser(uid);
    expect(await isAccountLocked(id)).toBe(false);
    expect(await session.authenticate(token)).toBeNull();
  });

  test("pins SQL budgets for sign-in, session checks and an ordinary directory refresh", async () => {
    remote.nsaccountlock = false;
    await syncFromIpa();
    const id = await userId();
    const token = await createTestSession(id);
    const meter = await meterSql();
    try {
      await session.authenticate(token);
      await issues(id);
      await syncUser(uid);
      const sessionCheck = await meter.during(async () => {
        expect((await session.authenticate(token))?.user.id).toBe(id);
      });
      const signIn = await meter.during(async () => {
        expect(await issues(id)).toBe(200);
      });
      const refresh = await meter.during(async () => {
        expect((await syncUser(uid)).status).toBe("synced");
      });
      expect({ sessionCheck: sessionCheck.length, signIn: signIn.length, refresh: refresh.length }).toEqual({
        sessionCheck: 1,
        signIn: 12,
        // P4 checks the affected account's admin field before deciding whether the global guard is needed (main: 12).
        refresh: 13,
      });
      const fullSync = await meter.during(() => syncFromIpa());
      console.info("P4 unchanged full-sync SQL statements", fullSync.length);
      // Includes P4's source administrator observation and guard transaction, and two ownership reads: one before the
      // directory read, so Core skips without calling FreeIPA once the application owns the source, and the fence's
      // shared source lock in the write transaction (main: 44).
      expect(fullSync.length).toBe(46);
    } finally {
      await meter.close();
    }
  });

  test("a locked account that expires or leaves scope keeps its lock until FreeIPA unlocks it", async () => {
    remote.nsaccountlock = true;
    await syncFromIpa();
    const id = await userId();
    inScope = false;
    await syncFromIpa();
    expect(await userId()).toBe(id);
    await sql`UPDATE auth.users SET account_expires = now() - interval '1 day' WHERE id = ${id}::uuid`;
    // Expiry cleanup would delete the FreeIPA account (user_del, refused by the fixture) and demote it.
    expect((await accountLifecycle.demoteExpiredIpaUsers()).scanned).toBe(0);
    expect((await syncUser(uid)).status).toBe("locked");
    expect((await sql<{ provider: string }[]>`SELECT provider FROM auth.users WHERE id = ${id}::uuid`)[0]?.provider).toBe("ipa");
    expect(await issues(id)).toBe(403);
    remote.nsaccountlock = false;
    await syncFromIpa();
    // Unlocked and out of scope: the configured transition (delete) applies now.
    expect(await sql`SELECT id FROM auth.users WHERE id = ${id}::uuid`).toHaveLength(0);
  });
});
