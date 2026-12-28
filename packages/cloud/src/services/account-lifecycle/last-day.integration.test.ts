import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { initializeTestPlatform, suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { quoteTestDatabase } from "../../../../../scripts/fixtures/test-infra-env";
import { sql } from "../../runtime/clients";
import { type AuthContext, auth } from "../../server/middleware/auth";
import { freeipa } from "../../server/services";
import { isAccountExpired } from "../accounts/model";
import { transitionIpaUserToLocal } from "../accounts/switching";
import * as users from "../accounts/users";
import { syncFromIpa, syncUser } from "../ipa/sync";
import { addIpa, demoteToGuest } from "../ipa/users";
import * as localUsers from "../providers/local/users";
import { serviceAccountCredentials } from "../service-account-credentials";
import { createTestBrowserSignIn } from "../session/session.test-fixture";
import * as settings from "../settings";
import { preserveTestSettings } from "../settings/settings.test-fixture";
import * as webauthn from "../webauthn";
import { accountLifecycle } from "./index";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("account_last_day");
  afterAll(() => database.drop());
  // The real clock until a test freezes it.
  await sql`CREATE SCHEMA last_day_clock`;
  await sql`CREATE TABLE last_day_clock.frozen AS SELECT NULL::timestamptz AS at`;
  for (const name of ["now", "clock_timestamp"])
    await sql.unsafe(`CREATE FUNCTION last_day_clock.${name}() RETURNS timestamptz LANGUAGE sql VOLATILE AS $$
      SELECT coalesce(at, pg_catalog.${name}()) FROM last_day_clock.frozen
    $$`);
  await sql.unsafe(`ALTER DATABASE ${quoteTestDatabase(database.name)} SET search_path TO last_day_clock, public, pg_catalog`);
  await initializeTestPlatform();
}
await import("../../../../../scripts/fixtures/authorization-preload");

const config = {
  "user.category.login.enabled": true,
  "user.category.guest.enabled": true,
  "user.account.local_guest_expires_days": 365,
  "user.account.local_user_expires_days": 30,
  "user.account.ipa_expires_days": 365,
  "freeipa.enable": true,
  "freeipa.url": "ipa.example.test",
  "freeipa.service_user": "fixture",
  "freeipa.service_password": "fictional",
  "freeipa.groups.base_sync": ["cloud"],
  "freeipa.groups.base_ipa_realm": ["people"],
  "freeipa.account_transition_policy": "delete",
  "freeipa.sync_guard.max_user_change_percent": 100,
};

type Account = { source?: "core" | "freeipa"; profile?: "user" | "guest"; expires: string | null };
let sequence = 0;
const account = async ({ source = "core", profile = "guest", expires }: Account) => {
  const uid = `last-day-${++sequence}`;
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,given_name,sn,mail,account_expires)
    VALUES (${uid},${source},${profile},'Ada','Lovelace',${`${uid}@example.test`},${expires}::timestamptz) RETURNING id`;
  return { id: row!.id, uid };
};
/** The stored end; `null` without one, `undefined` once the account is deleted. */
const end = async (id: string): Promise<string | null | undefined> => {
  const [row] = await sql<{ account_expires: Date | null }[]>`SELECT account_expires FROM auth.users WHERE id=${id}::uuid`;
  return row ? (row.account_expires?.toISOString() ?? null) : undefined;
};
const at = (moment: string) => setSystemTime(new Date(moment));

suiteFor(
  "database",
  "valkey",
  "nats",
)("the last day of an account", () => {
  preserveTestSettings(Object.keys(config));
  beforeEach(async () => {
    at("2025-12-27T00:30:00Z");
    await sql`TRUNCATE auth.users CASCADE`.simple();
    for (const [key, value] of Object.entries(config)) await settings.set(key, value);
  });
  afterAll(() => setSystemTime());

  // Each moment with the day 365 days later and the day 30 days later.
  describe.each([
    ["half past midnight", "2025-12-27T00:30:00Z", "2026-12-27", "2026-01-26"],
    ["the last minute of a day", "2025-12-27T23:59:00Z", "2026-12-27", "2026-01-26"],
    ["29 February", "2028-02-29T10:00:00Z", "2029-02-28", "2028-03-30"],
    ["the end of a month", "2027-01-31T12:00:00Z", "2028-01-31", "2027-03-02"],
    ["the clocks go forward", "2027-03-28T00:30:00Z", "2028-03-27", "2027-04-27"],
    ["the clocks go back", "2026-10-25T00:30:00Z", "2027-10-25", "2026-11-24"],
  ])("%s", (_, moment, guestDay, userDay) => {
    beforeEach(() => at(moment));

    test.each([
      ["guest", guestDay],
      ["user", userDay],
    ] as const)("a new %s with the preset ends like one with the same day entered by hand", async (profile, day) => {
      const create = async (accountExpires?: string) => {
        const uid = `new-${++sequence}`;
        const created = await users.create({
          data: { provider: "local", profile, email: `${uid}@example.test`, givenname: "Ada", sn: "Lovelace", accountExpires },
        });
        if (!created.ok) throw new Error(created.error);
        return end(created.data.user.id);
      };
      const preset = await create();
      expect(preset).toBe(`${day}T23:59:59.000Z`);
      expect(await create(day)).toBe(preset);
    });

    test("a guest who signs up, an extension and a repair end with the day", async () => {
      const guest = await localUsers.createGuest({ email: "signed-up@example.test" });
      if (!guest.ok) throw new Error(guest.error);
      expect(await end(guest.data.id)).toBe(`${guestDay}T23:59:59.000Z`);
      for (const [profile, day] of [
        ["guest", guestDay],
        ["user", userDay],
      ] as const) {
        const soon = new Date(Date.now() + 60_000).toISOString();
        const extended = await account({ profile, expires: soon });
        const user = await users.get({ id: extended.id });
        if (!user) throw new Error("Missing fixture account");
        expect(await accountLifecycle.extendCurrentUserAccount({ user })).toMatchObject({
          ok: true,
          data: { newExpiry: `${day}T23:59:59.000Z` },
        });
        expect(await end(extended.id)).toBe(`${day}T23:59:59.000Z`);
        const repaired = await account({ profile, expires: soon });
        await (profile === "guest" ? accountLifecycle.runGuestBackfill() : accountLifecycle.runLocalUserBackfill());
        expect(await end(repaired.id)).toBe(`${day}T23:59:59.000Z`);
      }
    });
  });

  test("a change into another kind ends with the day the account had, or with the preset day", async () => {
    const old = await account({ profile: "guest", expires: "2026-05-04T10:15:00Z" });
    // the same kind again is no change
    expect(await users.setProfile({ id: old.id, profile: "guest" })).toMatchObject({ ok: true });
    expect(await end(old.id)).toBe("2026-05-04T10:15:00.000Z");
    expect(await users.setProfile({ id: old.id, profile: "user" })).toMatchObject({ ok: true });
    expect(await end(old.id)).toBe("2026-05-04T23:59:59.000Z");

    const endless = await account({ profile: "user", expires: null });
    expect(await users.setProfile({ id: endless.id, profile: "user" })).toMatchObject({ ok: true });
    expect(await end(endless.id)).toBeNull();
    expect(await users.setProfile({ id: endless.id, profile: "guest" })).toMatchObject({ ok: true });
    expect(await end(endless.id)).toBe("2026-12-27T23:59:59.000Z");
  });

  describe("with FreeIPA", () => {
    type Entry = { uid: string; expires?: string; absent?: true; locked?: true };
    /** Runs against a directory that holds one account and maybe others, and returns the ends that were sent to it. */
    const withDirectory = async (entry: Entry, run: () => Promise<void>, others: Entry[] = []) => {
      const recordOf = ({ uid, expires, locked }: Entry) => ({
        uid: [uid],
        givenname: ["Ada"],
        sn: ["Lovelace"],
        mail: [`${uid}@example.test`],
        ...(expires ? { krbprincipalexpiration: [expires] } : {}),
        ...(locked ? { nsaccountlock: ["TRUE"] } : {}),
      });
      const record = recordOf(entry);
      const sent: { method: string; expires: unknown }[] = [];
      const login = spyOn(freeipa.session, "getServiceSession").mockResolvedValue("fixture-session");
      const rpc = spyOn(freeipa.client, "call").mockImplementation(async ({ method, options }) => {
        const list = (result: unknown) => ({ id: 0, error: null, result: { truncated: false, result } });
        if (method === "user_find") return list([entry, ...others].map(recordOf));
        if (method === "group_find")
          return list(["cloud", "people"].map((cn) => ({ cn: [cn], member_user: [entry, ...others].map(({ uid }) => uid) })));
        if (method === "user_show" && entry.absent)
          return { id: 0, error: { kind: "rpc", code: 4001, name: "NotFound", message: "user not found" }, result: null };
        if (method === "user_show") return { id: 0, error: null, result: { result: record } };
        sent.push({ method, expires: options?.krbprincipalexpiration });
        return { id: 0, error: null, result: { result: record } };
      });
      try {
        await run();
        return sent;
      } finally {
        login.mockRestore();
        rpc.mockRestore();
      }
    };

    test("an account that changes between Cloud and FreeIPA ends with its day", async () => {
      const toCloud = await account({ source: "freeipa", profile: "user", expires: "2026-05-04T10:15:00Z" });
      await withDirectory(toCloud, async () => {
        expect(await users.switchProvider({ id: toCloud.id, provider: "local" })).toMatchObject({ ok: true });
      });
      expect(await end(toCloud.id)).toBe("2026-05-04T23:59:59.000Z");

      const demoted = await account({ source: "freeipa", profile: "user", expires: null });
      await withDirectory(demoted, async () => {
        const actor = { userId: demoted.id, uid: demoted.uid };
        expect(await demoteToGuest({ id: demoted.id, ipaSession: "fixture-session", actor })).toMatchObject({ ok: true });
      });
      expect(await end(demoted.id)).toBe("2026-12-27T23:59:59.000Z");

      await settings.set("freeipa.account_transition_policy", "demote_to_local_guest");
      const expired = await account({ source: "freeipa", profile: "user", expires: "2025-12-26T10:15:00Z" });
      await withDirectory({ uid: expired.uid, expires: "20251226101500Z" }, async () => {
        expect(await syncUser(expired.uid)).toMatchObject({ status: "expired" });
      });
      expect(await end(expired.id)).toBe("2026-12-27T23:59:59.000Z");
    });

    test("a new FreeIPA account without an end of its own gets the end of the preset day", async () => {
      const sent = await withDirectory({ uid: "directory-new", absent: true }, async () => {
        const created = await addIpa({
          ipaSession: "fixture-session",
          data: { email: "directory-new@example.test", givenname: "Ada", sn: "Lovelace" },
        });
        expect(created).toMatchObject({ ok: true, data: { accountExpires: "2026-12-27T23:59:59.000Z" } });
      });
      expect(sent).toContainEqual({ method: "user_add", expires: "20261227235959Z" });
    });

    test.each(["full sync", "sign-in", "expiry job"])(
      "the %s deletes no account on its last day, but signs it out at its stored end",
      async (path) => {
        const old = await account({ source: "freeipa", profile: "user", expires: "2025-12-27T10:15:00Z" });
        const epoch = async () => (await sql`SELECT auth_epoch FROM auth.users WHERE id=${old.id}::uuid`)[0]?.auth_epoch;
        const run = () =>
          withDirectory({ uid: old.uid, expires: "20251227101500Z" }, async () => {
            if (path === "full sync") await syncFromIpa();
            else if (path === "sign-in") expect(await syncUser(old.uid)).toMatchObject({ status: "expired" });
            else await accountLifecycle.demoteExpiredIpaUsers();
          });
        const before = await epoch();
        at("2025-12-27T23:59:59.500Z");
        const sent = await run();
        expect(sent).toEqual([]);
        expect(await end(old.id)).toBe("2025-12-27T10:15:00.000Z");
        expect(await epoch()).not.toBe(before);
        at("2025-12-28T00:00:00Z");
        await run();
        expect(await end(old.id)).toBeUndefined();
      },
    );

    describe.each(["full sync", "sign-in"])("an end that FreeIPA brings forward to today, seen by the %s", (path) => {
      const sync = (uid: string, expires: string) =>
        withDirectory({ uid, expires }, async () => {
          if (path === "full sync") await syncFromIpa();
          else expect(await syncUser(uid)).toMatchObject({ status: "expired" });
        });
      // far for the real clock too: the key and its sign-in are made with it
      const far = "2099-07-16T23:59:59.000Z";

      test.each([
        ["at noon", "2025-12-27T12:00:00Z", "20251227110000Z", "2025-12-27T11:00:00.000Z"],
        ["just after midnight", "2025-12-27T00:30:00Z", "20251227001000Z", "2025-12-27T00:10:00.000Z"],
      ])("ends every access at once and keeps the account until the day is over: %s", async (_, moment, remote, stored) => {
        const { id, uid } = await account({ source: "freeipa", profile: "user", expires: far });
        const user = await users.get({ id });
        if (!user) throw new Error("Missing fixture account");
        setSystemTime();
        const key = await serviceAccountCredentials.createUserApiToken({
          user,
          browserSignIn: await createTestBrowserSignIn(id),
          name: "Fixture key",
        });
        if (!key.ok) throw new Error(key.error.message);
        await sql`INSERT INTO auth.webauthn_credentials(user_id,name,credential_id,public_key,rp_id)
          VALUES (${id}::uuid,'Fixture passkey',${id},${Buffer.from([1, 2, 3])},'cloud.example.test')`;
        const app = new Hono<AuthContext>().get("/", auth.requireRole("authenticated"), (c) => c.text("in"));
        const withKey = async () => (await app.request("/", { headers: { Authorization: `Bearer ${key.data.token}` } })).status;
        // an account that has not ended gets as far as the check of the invented signature
        const withPasskey = async () => {
          const response = { id, rawId: id, type: "public-key" as const, clientExtensionResults: {} };
          const signed = { clientDataJSON: "", authenticatorData: "", signature: "" };
          const result = await webauthn.finishAuthentication({ response: { ...response, response: signed } });
          return result.ok ? "in" : result.error.message;
        };
        at(moment);
        expect([await withKey(), await withPasskey()]).toEqual([200, "Passkey could not be verified."]);

        await sync(uid, remote);
        expect(await end(id)).toBe(stored);
        expect(isAccountExpired(stored)).toBe(true);
        expect([await withKey(), await withPasskey()]).toEqual([401, "Your account has expired. Contact an administrator."]);

        at("2025-12-28T00:00:00Z");
        await sync(uid, remote);
        expect(await end(id)).toBeUndefined();
      });

      test("leaves an end alone that was observed later", async () => {
        at("2025-12-27T12:00:00Z");
        const { id, uid } = await account({ source: "freeipa", profile: "user", expires: far });
        await sql`UPDATE auth.users SET account_expires_observed_at = now() + interval '1 hour' WHERE id = ${id}::uuid`;
        await sync(uid, "20251227110000Z");
        expect(await end(id)).toBe(far);
      });
    });

    describe("with the default limits for a synchronization", () => {
      const far = "2099-07-16T23:59:59.000Z";
      /** Freezes the clock of the database too: it stamps when a run read the end of an account. */
      const bothAt = async (moment: string) => {
        at(moment);
        await sql`UPDATE last_day_clock.frozen SET at = ${moment}::timestamptz`;
      };
      beforeEach(() => settings.set("freeipa.sync_guard.max_user_change_percent", 20));
      afterEach(() => sql`UPDATE last_day_clock.frozen SET at = NULL`);

      /** Accounts that end far away, the directory that holds them, and the scheduled job. */
      const people = async (count: number) => {
        await bothAt("2025-12-27T00:10:00Z");
        const accounts: { id: string; uid: string }[] = [];
        for (let index = 0; index < count; index += 1) accounts.push(await account({ source: "freeipa", profile: "user", expires: far }));
        const directory: Entry[] = accounts.map(({ uid }) => ({ uid }));
        const setEnd = (index: number, moment: string) => {
          directory[index]!.expires = freeipa.util.toGeneralizedTime(new Date(moment));
        };
        for (const index of accounts.keys()) setEnd(index, far);
        // the expiry job follows the synchronization only when that one succeeded
        const job = async (moment: string) => {
          await bothAt(moment);
          const [first, ...others] = directory;
          await withDirectory(
            first!,
            async () => {
              await syncFromIpa();
              await accountLifecycle.demoteExpiredIpaUsers();
            },
            others,
          );
        };
        const ends = async () => {
          const stored: (string | null | undefined)[] = [];
          for (const { id } of accounts) stored.push(await end(id));
          return stored;
        };
        return { accounts, directory, setEnd, job, ends };
      };

      test("ends and locks of one day arrive although Cloud keeps the accounts that ended before", async () => {
        const { accounts, directory, setEnd, job, ends } = await people(9);
        const keys: string[] = [];
        for (const { id } of accounts.slice(0, 3)) {
          const user = await users.get({ id });
          if (!user) throw new Error("Missing fixture account");
          const browserSignIn = await createTestBrowserSignIn(id);
          const key = await serviceAccountCredentials.createUserApiToken({ user, browserSignIn, name: "Fixture key" });
          if (!key.ok) throw new Error(key.error.message);
          keys.push(key.data.token);
        }
        const app = new Hono<AuthContext>().get("/", auth.requireRole("authenticated"), (c) => c.text("in"));
        const withKeys = async () => {
          const answers: number[] = [];
          for (const key of keys) answers.push((await app.request("/", { headers: { Authorization: `Bearer ${key}` } })).status);
          return answers;
        };
        await job("2025-12-27T09:55:00Z");
        expect(await withKeys()).toEqual([200, 200, 200]);

        setEnd(0, "2025-12-27T10:00:00Z");
        await job("2025-12-27T10:05:00Z");
        expect(await withKeys()).toEqual([401, 200, 200]);
        setEnd(1, "2025-12-27T15:00:00Z");
        await job("2025-12-27T15:05:00Z");
        expect(await withKeys()).toEqual([401, 401, 200]);
        directory[2]!.locked = true;
        await job("2025-12-27T15:10:00Z");
        expect(await withKeys()).toEqual([401, 401, 401]);
        expect((await ends()).slice(0, 3)).toEqual(["2025-12-27T10:00:00.000Z", "2025-12-27T15:00:00.000Z", far]);

        await job("2025-12-28T00:05:00Z");
        expect((await ends()).slice(0, 3)).toEqual([undefined, undefined, far]);
      });

      test("more accounts than one run may remove end during one day and go together after midnight", async () => {
        const { accounts, setEnd, job, ends } = await people(60);
        // three each at four times of the day, twelve in all
        const ended = ["01", "02", "15", "23"].flatMap((hour) => Array.from({ length: 3 }, () => `2025-12-27T${hour}:00:00.000Z`));
        for (const [index, moment] of ended.entries()) setEnd(index, moment);
        const others = accounts.slice(ended.length).map(() => far);
        for (const hour of ["00", "01", "02", "15", "23"]) await job(`2025-12-27T${hour}:30:00Z`);
        expect(await ends()).toEqual([...ended, ...others]);
        await job("2025-12-28T00:05:00Z");
        expect(await ends()).toEqual([...ended.map(() => undefined), ...others]);
      });

      test.each([
        ["an end that Cloud knew before", "2025-12-27T10:00:00.000Z", "2025-12-27T10:00:00Z"],
        ["an end of today that FreeIPA brings forward", far, "2025-12-27T10:00:00Z"],
        ["an old end that FreeIPA names suddenly", far, "2025-11-02T10:00:00Z"],
      ])("too many accounts that end at once stay refused, and nothing changes: %s", async (_, before, after) => {
        const { accounts, setEnd, job, ends } = await people(9);
        for (const index of [0, 1, 2]) setEnd(index, before);
        await job("2025-12-27T09:55:00Z");
        for (const index of [0, 1, 2]) setEnd(index, after);
        const unchanged = accounts.map((_, index) => (index < 3 ? before : far));
        for (const moment of ["2025-12-27T10:05:00Z", "2025-12-27T10:10:00Z", "2025-12-28T00:05:00Z"]) {
          await expect(job(moment)).rejects.toThrow("(users 3/9 = 33.33%");
          expect(await ends()).toEqual(unchanged);
        }
      });

      test("an account whose end FreeIPA moves back into the future stays, and counts again when it ends", async () => {
        const { setEnd, job, ends } = await people(9);
        setEnd(0, "2025-12-27T10:00:00Z");
        await job("2025-12-27T10:05:00Z");
        setEnd(0, "2025-12-27T14:00:00Z");
        setEnd(1, "2025-12-27T12:00:00Z");
        await job("2025-12-27T12:05:00Z");
        const [moved, kept] = ["2025-12-27T14:00:00.000Z", "2025-12-27T12:00:00.000Z"];
        expect((await ends()).slice(0, 3)).toEqual([moved, kept, far]);

        // of the eight accounts that have not ended, two end at once
        setEnd(2, "2025-12-27T14:00:00Z");
        await expect(job("2025-12-27T14:05:00Z")).rejects.toThrow("(users 2/8 = 25.00%");
        setEnd(2, far);
        await job("2025-12-27T14:10:00Z");
        expect((await ends()).slice(0, 3)).toEqual([moved, kept, far]);
        await job("2025-12-28T00:05:00Z");
        expect((await ends()).slice(0, 3)).toEqual([undefined, undefined, far]);
      });
    });

    test("a brought forward end counts also while a duplicate email holds back the move to a local account", async () => {
      await settings.set("freeipa.account_transition_policy", "demote_to_local_guest");
      at("2025-12-27T12:00:00Z");
      const held = await account({ source: "freeipa", profile: "user", expires: "2026-07-16T23:59:59Z" });
      const local = await account({ expires: null });
      await sql`UPDATE auth.users SET mail = ${`${held.uid}@example.test`} WHERE id = ${local.id}::uuid`;
      await withDirectory({ uid: held.uid, expires: "20251227101500Z" }, () => syncFromIpa());
      expect(await end(held.id)).toBe("2025-12-27T10:15:00.000Z");
    });
  });

  test.each(["guest", "user"] as const)("the cleanup deletes no %s on the last day that is shown", async (profile) => {
    const cleanup = () => (profile === "guest" ? accountLifecycle.cleanupExpiredGuests() : accountLifecycle.cleanupExpiredLocalUsers());
    const ends = ["2025-12-27T00:00:00.000Z", "2025-12-27T00:30:00.000Z", "2025-12-27T12:00:00.000Z", "2025-12-27T23:59:59.000Z"];
    const ids = await Promise.all(ends.map(async (expires) => (await account({ profile, expires })).id));
    const endless = await account({ profile, expires: null });
    for (const moment of ["2025-12-27T00:30:00Z", "2025-12-27T04:00:00Z", "2025-12-27T23:59:00Z", "2025-12-27T23:59:59.999Z"]) {
      at(moment);
      expect(await cleanup()).toMatchObject({ scanned: 0, changed: 0, failed: 0 });
      // the cleanup reads the stored end and never moves it
      expect(await Promise.all(ids.map(end))).toEqual(ends);
    }
    at("2025-12-28T00:00:00Z");
    expect(await cleanup()).toMatchObject({ scanned: 4, changed: 4, failed: 0 });
    expect(await Promise.all(ids.map(end))).toEqual(ends.map(() => undefined));
    expect(await end(endless.id)).toBeNull();
  });

  test("the emergency account gets no end", async () => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin,emergency_admin,mail)
      VALUES ('admin','core','user',true,true,'admin@example.test') RETURNING id`;
    expect(await users.setProfile({ id: row!.id, profile: "guest" })).toMatchObject({ ok: true });
    await accountLifecycle.runGuestBackfill();
    expect(await end(row!.id)).toBeNull();
    await sql.begin((tx) =>
      transitionIpaUserToLocal({ userId: row!.id, targetProfile: "user", accountExpires: new Date("2026-05-04T23:59:59Z"), db: tx }),
    );
    expect(await end(row!.id)).toBeNull();
  });
});
