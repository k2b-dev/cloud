import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { TransactionSQL } from "bun";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../_internal/process-identity";
import { ACCOUNT_SOURCE_LIMITS, type SourceAccount } from "../../contracts/account-source";
import * as accessEvents from "../../events/app-access";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import { localGroups } from "../accounts";
import { lockAdmins } from "../accounts/admin-guard";
import { setAccountAdmin } from "../accounts/admins";
import * as switching from "../accounts/switching";
import { updateProfile } from "../ipa/users";
import * as settings from "../settings";
import { accountSource, SOURCE_CALL_BUDGET_MS } from ".";
import { applySourceSnapshot } from "./apply";
import { switchSourceOwner } from "./owner";

suiteFor("database", "valkey")("account source writes", () => {
  /** Pinned: begin, isolation, lock timeout, source, accounts, groups, access, code policy, three administrator policy reads, the usable administrators, Core email addresses, commit. */
  const PREVIEW_STATEMENTS = 15;
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let generation = 0;
  const at = (second: number) => `2030-01-02T03:04:${String(second).padStart(2, "0")}.000001Z`;
  const person = (externalId: string, handle: string, extra: Partial<SourceAccount> = {}): SourceAccount => ({
    externalId,
    handle,
    profile: "user",
    givenName: handle,
    familyName: "Example",
    displayName: `${handle} Example`,
    email: `${handle}@example.test`,
    expiresAt: null,
    locked: false,
    admin: false,
    ...extra,
  });
  const group = (externalId: string, handle: string) => ({ externalId, handle, label: null, description: null });
  const sync = (input: Record<string, unknown>) =>
    accountSource.sync({
      generation: ++generation,
      observedAt: at(10),
      final: true,
      groups: [],
      memberships: [],
      knownNames: [],
      ...input,
    });
  const account = async (externalId: string) =>
    (await sql`SELECT id, uid, mail, status, display_name FROM auth.users WHERE source = 'freeipa' AND external_id = ${externalId}`)[0];
  /** A write by the application that owns the source, as its own transactions name themselves. */
  const asSource = <T>(work: (tx: TransactionSQL) => Promise<T>) =>
    sql.begin(async (tx) => {
      await tx`SELECT set_config('cloud.account_source', 'freeipa', true)`;
      return work(tx);
    });
  /** Waits until another session queues on a lock of this kind, so a test can show that a writer waits. */
  const waitsOn = async (kind: "Lock" | "advisory", query: string) => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const [row] = await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
        AND (${kind} = 'Lock' OR wait_event = 'advisory') AND query LIKE ${`%${query}%`}`;
      if (row) return true;
      await Bun.sleep(50);
    }
    return false;
  };
  const memberships = async () =>
    (
      await sql<{ uid: string; cn: string }[]>`SELECT u.uid, g.cn FROM auth.user_groups_v2 ug
        JOIN auth.users u ON u.id = ug.user_id JOIN auth.groups g ON g.id = ug.group_id ORDER BY u.uid, g.cn`
    ).map((row) => `${row.uid}:${row.cn}`);

  beforeAll(async () => {
    database = await useMigratedDatabase("account_source");
  });
  beforeEach(async () => {
    generation = 0;
    await settings.set("app.url", "http://localhost:3000");
    await settings.set("freeipa.sync_guard.max_user_change_percent", 100);
    await settings.set("freeipa.sync_guard.max_group_deletion_percent", 100);
    await sql`TRUNCATE auth.users, auth.groups, auth.handle_reservations, auth.source_names, auth.source_id_ranges, auth.source_group_tombstones, audit.events CASCADE`.simple();
    await switchSourceOwner("freeipa", true);
    await sql`UPDATE auth.sources SET sync_generation = 0, reserved_generation = 0, reserved_observed_at = '-infinity', final_observed_at = '-infinity', may_set_admin = false
      WHERE id = 'freeipa'`;
    bindProcessApplicationId("freeipa", ["accounts:source"]);
  });
  afterEach(() => clearProcessApplicationId());
  afterAll(async () => {
    await database?.drop();
  });

  test("only a declared application that owns its source may write", async () => {
    clearProcessApplicationId();
    bindProcessApplicationId("freeipa", []);
    expect(await sync({ accounts: [] })).toMatchObject({ ok: false, error: { code: "account_source_not_declared" } });
    expect(await accountSource.status()).toMatchObject({ ok: false, error: { code: "account_source_not_declared" } });
    clearProcessApplicationId();
    bindProcessApplicationId("freeipa", ["accounts:source"]);
    expect(await sync({ accounts: [] })).toMatchObject({ ok: true });
    expect(await accountSource.status()).toMatchObject({ ok: true, data: { owned: true, generation } });
    await switchSourceOwner("freeipa", false);
    expect(await accountSource.status()).toEqual({ ok: true, data: { owned: false, generation, next: null } });
    expect(await sync({ accounts: [] })).toMatchObject({ ok: false, error: { code: "account_source_not_owner" } });
    expect(await accountSource.reserveHandle({ kind: "account", handle: "x" })).toMatchObject({
      ok: false,
      error: { code: "account_source_not_owner" },
    });
  });

  test("overlapping readers: the one that asked later wins on Core's clock, so an older unlocked read never unlocks", async () => {
    await sync({ observedAt: "2020-01-01T00:00:00Z", accounts: [person("e-ada", "ada")] });
    const first = await accountSource.status();
    const second = await accountSource.status();
    if (!first.ok || !second.ok || !first.data.next || !second.data.next) throw new Error("status failed");
    // Issued by the database, in the order of the calls, above the last applied generation.
    expect(first.data.next.generation).toBeGreaterThan(first.data.generation);
    expect(second.data.next.generation).toBeGreaterThan(first.data.next.generation);
    expect(second.data.next.observedAt > first.data.next.observedAt).toBe(true);
    const snapshot = (next: { generation: number; observedAt: string }, locked: boolean) =>
      accountSource.sync({
        ...next,
        final: true,
        accounts: [person("e-ada", "ada", { locked })],
        groups: [],
        memberships: [],
        knownNames: [],
      });
    // The later reader saw the lock and finishes first; the earlier reader's unlocked read arrives late.
    expect(await snapshot(second.data.next, true)).toMatchObject({ ok: true });
    expect(await snapshot(first.data.next, false)).toMatchObject({ ok: false, error: { code: "stale_generation" } });
    expect((await account("e-ada"))?.status).toBe("locked");
  });

  test("every caller gets its own increasing generation and observation time, also after the clock stepped back", async () => {
    // The last issue lies ahead of the database clock, as after a clock rollback.
    await sql`UPDATE auth.sources SET reserved_generation = 41, reserved_observed_at = '2099-01-01T00:00:00Z' WHERE id = 'freeipa'`;
    const calls = await Promise.all(Array.from({ length: 8 }, () => accountSource.status()));
    const issued = calls.map((call) => (call.ok && call.data.next ? call.data.next : null));
    expect(issued.every((next) => next !== null)).toBe(true);
    const generations = issued.map((next) => next?.generation ?? 0).sort((a, b) => a - b);
    expect(generations).toEqual([42, 43, 44, 45, 46, 47, 48, 49]);
    const times = issued.map((next) => next?.observedAt ?? "").sort();
    expect(new Set(times).size).toBe(8);
    expect(times.every((time) => time > "2099-01-01T00:00:00")).toBe(true);
    // A lock stored ahead of the clock (written with clock_timestamp() before it stepped back) is still below the
    // next observation, so the next snapshot can unlock the account.
    await sql`UPDATE auth.sources SET reserved_observed_at = '-infinity' WHERE id = 'freeipa'`;
    await sync({ observedAt: "2020-01-01T00:00:00Z", accounts: [person("e-lock", "lock")] });
    await asSource(
      (tx) => tx`UPDATE auth.users SET status = 'locked', status_observed_at = '2098-06-01T00:00:00Z'
        WHERE source = 'freeipa' AND external_id = 'e-lock'`,
    );
    const unlock = await accountSource.status();
    if (!unlock.ok || !unlock.data.next) throw new Error("status failed");
    expect(unlock.data.next.observedAt > "2098-06-01T00:00:00").toBe(true);
    expect(
      await accountSource.sync({
        ...unlock.data.next,
        final: true,
        accounts: [person("e-lock", "lock")],
        groups: [],
        memberships: [],
        knownNames: [],
      }),
    ).toMatchObject({ ok: true });
    expect((await account("e-lock"))?.status).toBe("active");
    // A generation applied above the reservations still moves the next one past it.
    await sync({ generation: 100, accounts: [] });
    const after = await accountSource.status();
    expect(after.ok && after.data.next?.generation).toBe(101);
  });

  test("a final snapshot writes accounts, flat groups and memberships, and older readers' compatibility rows", async () => {
    const result = await sync({
      accounts: [person("e-ada", "ada", { locked: true }), person("e-bob", "bob")],
      groups: [group("g-staff", "staff"), group("g-ops", "ops")],
      memberships: [
        { group: "g-staff", account: "e-ada" },
        { group: "g-ops", account: "e-ada" },
        { group: "g-staff", account: "e-bob" },
      ],
      knownNames: ["ada", "bob", "staff", "ops", "retired"],
      idRanges: [{ first: 100000, last: 299999 }],
    });
    expect(result).toMatchObject({ ok: true, data: { accounts: { created: 2 }, groups: { created: 2 }, memberships: 3, conflicts: [] } });
    expect(await memberships()).toEqual(["ada:ops", "ada:staff", "bob:staff"]);
    expect((await account("e-ada"))?.status).toBe("locked");
    const [mirror] = await sql`SELECT d.ipa_entry_id, d.locked_at IS NOT NULL AS locked FROM auth.user_ipa_data d
      JOIN auth.users u ON u.id = d.user_id WHERE u.uid = 'ada'`;
    expect(mirror).toMatchObject({ ipa_entry_id: "e-ada", locked: true });
    expect(
      (
        await sql`SELECT group_name FROM auth.ipa_user_effective_groups eg JOIN auth.users u ON u.id = eg.user_id
        WHERE u.uid = 'ada' ORDER BY group_name`
      ).map((row: { group_name: string }) => row.group_name),
    ).toEqual(["ops", "staff"]);
    expect(await sql<{ first_id: number; last_id: number }[]>`SELECT first_id::int, last_id::int FROM auth.source_id_ranges`).toEqual([
      { first_id: 100000, last_id: 299999 },
    ]);
    // An older snapshot is refused as a whole.
    expect(
      await accountSource.sync({ generation: 1, observedAt: at(11), final: false, accounts: [], groups: [], memberships: [] }),
    ).toMatchObject({
      ok: false,
      error: { code: "stale_generation" },
    });
  });

  test("the Unix identity follows the newest observation, stays when left out, and never replaces one Core manages", async () => {
    const posix = (uidNumber: number | null, home: string | null = null) => ({
      uidNumber,
      primaryGidNumber: uidNumber,
      homeDirectory: home,
      loginShell: null,
    });
    const identities = async () =>
      sql<{ uid: string; managed_by: string; uid_number: number | null; home_directory: string | null }[]>`SELECT u.uid, p.managed_by,
          p.uid_number, p.home_directory
        FROM auth.user_posix p JOIN auth.users u ON u.id = p.user_id ORDER BY u.uid`;
    await sync({
      accounts: [person("e-ada", "ada", { posix: posix(5001, "/home/ada") }), person("e-bob", "bob", { posix: posix(5002) })],
      groups: [{ ...group("g-staff", "staff"), gidNumber: 6001 }],
    });
    expect(await identities()).toEqual([
      { uid: "ada", managed_by: "ipa", uid_number: 5001, home_directory: "/home/ada" },
      { uid: "bob", managed_by: "ipa", uid_number: 5002, home_directory: null },
    ]);
    // An older observation changes nothing; a newer one without the field keeps the identity and the group ID.
    expect(
      await accountSource.upsert({ observedAt: at(5), account: person("e-ada", "ada", { posix: posix(9999) }), groups: [] }),
    ).toMatchObject({ ok: true, data: { accounts: { skipped: 1 } } });
    await sync({
      observedAt: at(20),
      accounts: [person("e-ada", "ada"), person("e-bob", "bob", { posix: posix(null) })],
      groups: [group("g-staff", "staff")],
    });
    expect(await identities()).toEqual([
      { uid: "ada", managed_by: "ipa", uid_number: 5001, home_directory: "/home/ada" },
      { uid: "bob", managed_by: "ipa", uid_number: null, home_directory: null },
    ]);
    expect(await sql<{ gid: number }[]>`SELECT gid_number AS gid FROM auth.groups WHERE cn = 'staff'`).toEqual([{ gid: 6001 }]);
    // An identity Core manages itself stays Core's.
    await sql`UPDATE auth.user_posix SET managed_by = 'local', login_shell = '/bin/sh',
        primary_group_id = (SELECT id FROM auth.groups WHERE cn = 'staff') WHERE user_id = (SELECT id FROM auth.users WHERE uid = 'ada')`;
    await sync({
      observedAt: at(30),
      accounts: [person("e-ada", "ada", { posix: posix(7001) }), person("e-bob", "bob")],
      groups: [group("g-staff", "staff")],
    });
    expect((await identities())[0]).toEqual({ uid: "ada", managed_by: "local", uid_number: 5001, home_directory: "/home/ada" });
  });

  test("a newer upsert replaces the Unix identity, the same one is not written again, and a group upsert keeps its ID", async () => {
    const posix = (uidNumber: number, home = "/home/ada") => ({
      uidNumber,
      primaryGidNumber: uidNumber,
      homeDirectory: home,
      loginShell: "/bin/bash",
    });
    const upsert = (second: number, uidNumber: number, home?: string) =>
      accountSource.upsert({ observedAt: at(second), account: person("e-ada", "ada", { posix: posix(uidNumber, home) }), groups: [] });
    const identity = async () =>
      (
        await sql<{ uid_number: number; home_directory: string; version: string }[]>`SELECT p.uid_number, p.home_directory,
            p.xmin::text AS version
          FROM auth.user_posix p JOIN auth.users u ON u.id = p.user_id WHERE u.uid = 'ada'`
      )[0];
    await sync({ accounts: [person("e-ada", "ada", { posix: posix(5001) })], groups: [group("g-staff", "staff")] });
    const first = await identity();
    expect(first).toMatchObject({ uid_number: 5001, home_directory: "/home/ada" });
    // A newer observation of the same identity leaves its row as it is.
    expect(await upsert(20, 5001)).toMatchObject({ ok: true });
    expect((await identity())?.version).toBe(first?.version);
    expect(await upsert(30, 5101, "/srv/home/ada")).toMatchObject({ ok: true });
    expect(await identity()).toMatchObject({ uid_number: 5101, home_directory: "/srv/home/ada" });
    // A group upsert stores its ID; a newer one without it keeps the ID.
    expect(await accountSource.upsertGroup({ observedAt: at(40), group: { ...group("g-staff", "staff"), gidNumber: 6101 } })).toMatchObject(
      {
        ok: true,
      },
    );
    expect(await accountSource.upsertGroup({ observedAt: at(41), group: group("g-staff", "staff") })).toMatchObject({ ok: true });
    expect(await sql<{ gid: number }[]>`SELECT gid_number AS gid FROM auth.groups WHERE cn = 'staff'`).toEqual([{ gid: 6101 }]);
    // A path with a control character or a lone half of a UTF-16 pair is refused.
    for (const home of ["/home/a\nb", "/home/\u0000", "/home/\uD800"])
      expect(await upsert(50, 5101, home)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await identity()).toMatchObject({ uid_number: 5101, home_directory: "/srv/home/ada" });
  });

  test("renames keep account and group IDs; an older observation never overwrites a newer one, but a lock always applies", async () => {
    await sync({
      accounts: [person("e-ada", "ada")],
      groups: [group("g-staff", "staff")],
      memberships: [{ group: "g-staff", account: "e-ada" }],
    });
    const before = await account("e-ada");
    const [staff] = await sql`SELECT id FROM auth.groups WHERE cn = 'staff'`;
    await sync({
      observedAt: at(20),
      accounts: [person("e-ada", "ada.l", { displayName: "Ada L" })],
      groups: [group("g-staff", "team")],
      memberships: [{ group: "g-staff", account: "e-ada" }],
    });
    expect(await account("e-ada")).toMatchObject({ id: before?.id, uid: "ada.l", display_name: "Ada L" });
    expect(await sql<{ id: string }[]>`SELECT id FROM auth.groups WHERE cn = 'team'`).toEqual([{ id: staff?.id }]);
    const stale = await accountSource.upsert({
      observedAt: at(15),
      account: person("e-ada", "ada.l", { displayName: "Old name", locked: true }),
      groups: [],
    });
    expect(stale).toMatchObject({ ok: true, data: { accounts: { skipped: 1 } } });
    expect(await account("e-ada")).toMatchObject({ display_name: "Ada L", status: "locked" });
    expect(await memberships()).toEqual(["ada.l:team"]);
    expect(await accountSource.upsert({ observedAt: at(30), account: person("e-ada", "ada.l"), groups: [] })).toMatchObject({ ok: true });
    expect(await memberships()).toEqual([]);
    expect((await account("e-ada"))?.status).toBe("active");
  });

  test("a group change writes memberships only and preserves newer account fields and administrator claims", async () => {
    await sync({ accounts: [person("e-ada", "ada")], groups: [group("g-staff", "staff")] });
    const newer = person("e-ada", "ada", { displayName: "New name", expiresAt: "2035-01-01T00:00:00Z", profile: "guest", admin: true });
    await accountSource.upsert({ observedAt: at(20), account: newer });
    const before = await sql`SELECT display_name, profile, account_expires, account_expires_observed_at, source_observed_at,
      status, status_observed_at, admin, admin_claim, admin_observed_at FROM auth.users WHERE external_id = 'e-ada'`;
    expect(await accountSource.setMemberships({ observedAt: at(30), externalId: "e-ada", groups: ["g-staff", "g-staff"] })).toEqual({
      ok: true,
      data: { applied: true, conflicts: [] },
    });
    expect(await memberships()).toEqual(["ada:staff"]);
    expect(
      await sql`SELECT display_name, profile, account_expires, account_expires_observed_at, source_observed_at,
      status, status_observed_at, admin, admin_claim, admin_observed_at FROM auth.users WHERE external_id = 'e-ada'`,
    ).toEqual(before);
  });

  test("a newer field-only write does not move the membership observation of an account without one", async () => {
    await sync({ accounts: [person("e-ada", "ada")], groups: [group("g-staff", "staff")] });
    // Created by a field-only write, as a request creates an account: no membership observation yet.
    await accountSource.upsert({ observedAt: at(15), account: person("e-bob", "bob") });
    await accountSource.upsert({ observedAt: at(30), account: person("e-bob", "bob", { displayName: "Signed in" }) });
    expect(await accountSource.setMemberships({ observedAt: at(20), externalId: "e-bob", groups: ["g-staff"] })).toEqual({
      ok: true,
      data: { applied: true, conflicts: [] },
    });
    expect(await memberships()).toContain("bob:staff");
    expect((await account("e-bob"))?.display_name).toBe("Signed in");
  });

  test("an older full snapshot cannot undo a newer membership write", async () => {
    await sync({ accounts: [person("e-ada", "ada")], groups: [group("g-staff", "staff")], memberships: [] });
    await accountSource.setMemberships({ observedAt: at(30), externalId: "e-ada", groups: ["g-staff"] });
    await sync({
      observedAt: at(20),
      accounts: [person("e-ada", "ada", { displayName: "Fields at twenty" })],
      groups: [group("g-staff", "staff")],
      memberships: [],
    });
    expect(await memberships()).toEqual(["ada:staff"]);
    expect((await account("e-ada"))?.display_name).toBe("Fields at twenty");
    expect(await sql`SELECT group_name FROM auth.ipa_user_effective_groups WHERE group_name = 'staff'`).toHaveLength(1);
  });

  test("an older membership write cannot undo a newer snapshot and unknown entries remain data conflicts", async () => {
    await sync({
      observedAt: at(30),
      accounts: [person("e-ada", "ada")],
      groups: [group("g-staff", "staff")],
      memberships: [{ account: "e-ada", group: "g-staff" }],
    });
    expect(await accountSource.setMemberships({ observedAt: at(20), externalId: "e-ada", groups: [] })).toEqual({
      ok: true,
      data: { applied: false, conflicts: [] },
    });
    expect(await memberships()).toEqual(["ada:staff"]);
    expect(await accountSource.setMemberships({ observedAt: at(40), externalId: "e-missing", groups: [] })).toMatchObject({
      ok: true,
      data: { applied: false, conflicts: [{ code: "unknown_account" }] },
    });
    expect(await accountSource.setMemberships({ observedAt: at(40), externalId: "e-ada", groups: ["g-missing"] })).toMatchObject({
      ok: true,
      data: { applied: false, conflicts: [{ code: "unknown_group" }] },
    });
    expect(await memberships()).toEqual(["ada:staff"]);
    expect(await accountSource.remove({ externalId: "e-ada", purge: false })).toMatchObject({ ok: true });
    expect(await accountSource.setMemberships({ observedAt: at(50), externalId: "e-ada", groups: [] })).toMatchObject({
      ok: true,
      data: { applied: false, conflicts: [{ code: "unknown_account" }] },
    });
  });

  test("a membership write never unlocks a locked account", async () => {
    await sync({ accounts: [person("e-ada", "ada", { locked: true })], groups: [group("g-staff", "staff")] });
    expect(await accountSource.setMemberships({ observedAt: at(30), externalId: "e-ada", groups: ["g-staff"] })).toMatchObject({
      ok: true,
      data: { applied: true },
    });
    expect((await account("e-ada"))?.status).toBe("locked");
  });

  test("snapshot memberships use exactly one additional observation statement; field-only writes use none", async () => {
    await sync({ accounts: [person("e-ada", "ada")], groups: [group("g-staff", "staff")] });
    const meter = await meterSql();
    try {
      const capture = (memberships: { account: string; group: string }[] | null) =>
        meter.during(() =>
          asSource((tx) =>
            applySourceSnapshot(tx, {
              source: "freeipa",
              observedAt: at(20),
              final: false,
              accounts: [person("e-ada", "ada")],
              groups: [],
              memberships,
            }),
          ),
        );
      const withMemberships = await capture([{ account: "e-ada", group: "g-staff" }]);
      const observation = withMemberships.filter((statement) => statement.startsWith("UPDATE auth.users SET memberships_observed_at"));
      expect(observation).toHaveLength(1);
      expect(observation[0]).toContain("COALESCE(memberships_ob");
      // Eighteen existing statements plus the one membership observation update.
      expect(withMemberships).toHaveLength(19);
      const fieldsOnly = await capture(null);
      expect(fieldsOnly.filter((statement) => statement.startsWith("UPDATE auth.users SET memberships_observed_at"))).toEqual([]);
    } finally {
      await meter.close();
    }
  });

  test("single group writes: an older snapshot neither resets a newer group nor brings a removed one back", async () => {
    const groupRow = async (externalId: string) =>
      (await sql`SELECT id, cn, description FROM auth.groups WHERE source = 'freeipa' AND external_id = ${externalId}`)[0];
    await sync({ observedAt: at(10), accounts: [person("e-ada", "ada")], groups: [group("g-staff", "staff")], memberships: [] });
    await accountSource.upsert({ observedAt: at(11), account: person("e-ada", "ada"), groups: ["g-staff"] });
    const staff = await groupRow("g-staff");
    const [grant] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (group_id, permission) VALUES (${staff?.id}::uuid, 'admin') RETURNING id`;
    await sql`INSERT INTO auth.app_access_state (app_id, configured_at) VALUES ('notes', now()) ON CONFLICT DO NOTHING`;
    await sql`INSERT INTO auth.app_access (app_id, access_id) VALUES ('notes', ${grant?.id}::uuid)`;

    // a rename keeps the group and its grant; an older snapshot does not undo it
    expect(
      await accountSource.upsertGroup({ observedAt: at(20), group: { ...group("g-staff", "team"), description: "The team" } }),
    ).toMatchObject({ ok: true, data: { groups: { created: 0, updated: 1, deleted: 0 }, conflicts: [] } });
    await sync({ observedAt: at(15), accounts: [person("e-ada", "ada")], groups: [group("g-staff", "staff")], memberships: [] });
    expect(await groupRow("g-staff")).toEqual({ id: staff?.id, cn: "team", description: "The team" });
    expect(await accountSource.groupAccess({ externalId: "g-staff" })).toEqual({
      ok: true,
      data: { grants: 1, apps: [{ id: "notes", manages: true }] },
    });
    expect(await accountSource.groupAccess({ externalId: "g-none" })).toEqual({ ok: true, data: null });

    // a new group; a removal observed before its creation keeps it
    expect(await accountSource.upsertGroup({ observedAt: at(21), group: group("g-new", "new") })).toMatchObject({
      ok: true,
      data: { groups: { created: 1 } },
    });
    expect(await accountSource.removeGroup({ observedAt: at(19), externalId: "g-new" })).toEqual({ ok: true, data: { removed: false } });
    expect(await groupRow("g-new")).toBeDefined();

    // a removal takes memberships and grants and tells the members' sessions; an older final snapshot does not bring the
    // group back
    await accountSource.upsert({ observedAt: at(23), account: person("e-ada", "ada"), groups: ["g-staff"] });
    expect(await memberships()).toEqual(["ada:team"]);
    const ada = await account("e-ada");
    const accessChanged = async () =>
      (await sql`SELECT 1 FROM events.outbox WHERE app_id = 'core' AND ordering_key = ${`identity.access:${ada?.id}`}`).length;
    await sql`DELETE FROM events.outbox WHERE app_id = 'core'`;
    expect(await accountSource.removeGroup({ observedAt: at(25), externalId: "g-staff" })).toEqual({ ok: true, data: { removed: true } });
    expect(await groupRow("g-staff")).toBeUndefined();
    expect(await sql`SELECT 1 FROM auth.access WHERE id = ${grant?.id}::uuid`).toHaveLength(0);
    expect(await memberships()).toEqual([]);
    expect(await sql`SELECT 1 FROM auth.ipa_user_effective_groups WHERE group_name IN ('staff', 'team')`).toHaveLength(0);
    expect(await accessChanged()).toBeGreaterThan(0);
    await sync({
      observedAt: at(22),
      accounts: [person("e-ada", "ada")],
      groups: [group("g-staff", "team"), group("g-new", "new")],
      memberships: [{ group: "g-staff", account: "e-ada" }],
    });
    expect(await groupRow("g-staff")).toBeUndefined();
    expect(await memberships()).toEqual([]);

    // a later final snapshot settles the removal; it omits a group created after its observation only if it is newer
    await accountSource.upsertGroup({ observedAt: at(40), group: group("g-late", "late") });
    await sync({ observedAt: at(30), accounts: [person("e-ada", "ada")], groups: [group("g-new", "new")], memberships: [] });
    expect(await sql`SELECT external_id FROM auth.source_group_tombstones`).toHaveLength(0);
    expect((await sql<{ cn: string }[]>`SELECT cn FROM auth.groups WHERE source = 'freeipa' ORDER BY cn`).map((row) => row.cn)).toEqual([
      "late",
      "new",
    ]);
    // a single write observed before that final snapshot does not bring back a group it left out
    expect(await accountSource.upsertGroup({ observedAt: at(26), group: group("g-staff", "team") })).toMatchObject({
      ok: true,
      data: { groups: { created: 0, updated: 0 } },
    });
    expect(await groupRow("g-staff")).toBeUndefined();
  });

  test("a source releases only its exact exclusive reservation; retries leave later reservations and account bindings intact", async () => {
    const reserved = await accountSource.reserveHandle({ kind: "group", handle: "abandoned", exclusive: true });
    expect(reserved.ok).toBe(true);
    if (!reserved.ok || !reserved.data.reservation) throw new Error("Missing exclusive reservation");
    const release = { kind: "group", handle: "abandoned", reservation: reserved.data.reservation };
    expect(await accountSource.reserveHandle({ kind: "group", handle: "abandoned", exclusive: true })).toMatchObject({
      ok: false,
      error: { code: "handle_taken" },
    });
    expect(await accountSource.releaseHandle(release)).toEqual({ ok: true, data: { released: true } });
    expect(await sql`SELECT 1 FROM auth.handle_reservations WHERE handle = 'abandoned'`).toHaveLength(0);
    const later = await accountSource.reserveHandle({ kind: "group", handle: "abandoned", exclusive: true });
    expect(later.ok).toBe(true);
    // A lost release answer can be retried without freeing a newer creation attempt.
    expect(await accountSource.releaseHandle(release)).toMatchObject({ ok: true });
    expect(await sql`SELECT 1 FROM auth.handle_reservations WHERE handle = 'abandoned'`).toHaveLength(1);
    const [local] = await sql<
      { id: string }[]
    >`INSERT INTO auth.users (uid, source, profile) VALUES ('local-reserved', 'core', 'user') RETURNING id`;
    expect(await accountSource.reserveHandle({ kind: "account", handle: "local-reserved", account: local!.id })).toMatchObject({
      ok: true,
    });
    expect(await accountSource.releaseHandle({ ...release, kind: "account", handle: "local-reserved" })).toMatchObject({ ok: true });
    expect(await sql`SELECT 1 FROM auth.handle_reservations WHERE handle = 'local-reserved'`).toHaveLength(1);
    expect(await accountSource.releaseHandle({ ...release, account: local!.id })).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    await switchSourceOwner("freeipa", false);
    expect(await accountSource.releaseHandle(release)).toMatchObject({ ok: false, error: { code: "account_source_not_owner" } });
    expect(await sql`SELECT 1 FROM auth.handle_reservations WHERE handle = 'abandoned'`).toHaveLength(1);
  });

  test("a removal that races a write creating the group waits for it and removes the group", async () => {
    await sync({ accounts: [] });
    // The write holds the new group while it waits for this reservation.
    expect(await accountSource.reserveHandle({ kind: "group", handle: "racing" })).toMatchObject({ ok: true });
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holder = sql.begin(async (tx) => {
      await tx`SELECT 1 FROM auth.handle_reservations WHERE kind = 'group' AND handle = 'racing' FOR UPDATE`;
      await released;
    });
    try {
      const write = accountSource.upsertGroup({ observedAt: at(20), group: group("g-racing", "racing") });
      expect(await waitsOn("Lock", "DELETE FROM auth.handle_reservations")).toBe(true);
      const removal = accountSource.removeGroup({ observedAt: at(25), externalId: "g-racing" });
      expect(await waitsOn("advisory", "hashtextextended")).toBe(true);
      release();
      expect(await write).toMatchObject({ ok: true, data: { groups: { created: 1 } } });
      expect(await removal).toEqual({ ok: true, data: { removed: true } });
    } finally {
      release();
      await holder;
    }
    expect(await sql`SELECT 1 FROM auth.groups WHERE source = 'freeipa' AND external_id = 'g-racing'`).toHaveLength(0);
  });

  test("the administrator guard names the usable administrators among the accounts a change affects", async () => {
    await sql`INSERT INTO auth.users (uid, source, profile, is_admin) VALUES ('keeper', 'core', 'user', true)`;
    await sql`UPDATE auth.sources SET may_set_admin = true WHERE id = 'freeipa'`;
    await settings.set("user.category.freeipa.enabled", true);
    await sync({ accounts: [person("e-ada", "ada", { admin: true }), person("e-bob", "bob")] });
    // a usable administrator signs in with a passkey
    await sql`INSERT INTO auth.webauthn_credentials (user_id, name, credential_id, public_key, rp_id)
      SELECT id, 'Key', 'ada-key', ${new Uint8Array([1])}, 'localhost' FROM auth.users WHERE uid = 'ada'`;
    expect(await accountSource.adminGuard({ externalIds: ["e-bob", "e-unknown"] })).toEqual({ ok: true, data: { outcome: "allowed" } });
    expect(await accountSource.adminGuard({ externalIds: [] })).toEqual({ ok: true, data: { outcome: "allowed" } });
    expect(await accountSource.adminGuard({ externalIds: ["e-bob", "e-ada"] })).toEqual({
      ok: true,
      data: { outcome: "remove_admin_first", accounts: [{ externalId: "e-ada", handle: "ada", displayName: "ada Example" }] },
    });
    // an administrator of Core is not one of the source's accounts
    expect(await accountSource.adminGuard({ externalIds: ["keeper"] })).toEqual({ ok: true, data: { outcome: "allowed" } });
  });

  test("omissions remove sign-in within the destruction limits; above them nothing changes", async () => {
    await sync({ accounts: [person("e-ada", "ada"), person("e-bob", "bob"), person("e-cy", "cy")], groups: [group("g-a", "a")] });
    await sync({ observedAt: at(20), accounts: [person("e-ada", "ada"), person("e-bob", "bob")], groups: [] });
    expect((await account("e-cy"))?.status).toBe("removed");
    expect(await sql`SELECT 1 FROM auth.groups`).toHaveLength(0);
    await settings.set("freeipa.sync_guard.max_user_change_percent", 20);
    const refused = await sync({ observedAt: at(30), accounts: [] });
    expect(refused).toMatchObject({ ok: false, error: { code: "destruction_limit" } });
    expect((await account("e-ada"))?.status).toBe("active");
    expect((await sql`SELECT sync_generation::int AS g FROM auth.sources WHERE id = 'freeipa'`)[0]).toEqual({ g: generation - 1 });
    // The omitted account returns with a newer snapshot.
    await settings.set("freeipa.sync_guard.max_user_change_percent", 100);
    await sync({ observedAt: at(40), accounts: [person("e-ada", "ada"), person("e-bob", "bob"), person("e-cy", "cy")] });
    expect((await account("e-cy"))?.status).toBe("active");
  });

  test("an email counts as taken by an account of any source, whatever its case", async () => {
    await sql`INSERT INTO auth.users (uid, source, profile, mail) VALUES ('core.person', 'core', 'user', ' Shared@Example.test')`;
    expect(await accountSource.emailTaken({ email: "shared@example.TEST" })).toEqual({ ok: true, data: { taken: true } });
    expect(await accountSource.emailTaken({ email: "other@example.test" })).toEqual({ ok: true, data: { taken: false } });
    expect(await accountSource.emailTaken({ email: "not an email" })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });

  test("the Core account of an entry is found, and looking for a missing one creates nothing", async () => {
    expect(await accountSource.upsert({ observedAt: at(30), account: person("e-ada", "ada") })).toMatchObject({ ok: true });
    expect(await accountSource.accountOf({ externalId: "e-ada" })).toEqual({ ok: true, data: { account: (await account("e-ada"))?.id } });
    expect(await accountSource.accountOf({ externalId: "e-missing" })).toEqual({ ok: true, data: { account: null } });
    expect(await account("e-missing")).toBeUndefined();
  });

  test("the entry of a Core account is found only for an account of the source", async () => {
    expect(await accountSource.upsert({ observedAt: at(30), account: person("e-ada", "ada") })).toMatchObject({ ok: true });
    const ada = (await account("e-ada"))!.id;
    const [state] = await sql<{ generation: string }[]>`SELECT sync_generation::text AS generation FROM auth.sources WHERE id = 'freeipa'`;
    const generation = Number(state!.generation);
    const bound = { externalId: "e-ada", profile: "user" as const, usable: true, owned: true, generation };
    expect(await accountSource.externalIdOf({ account: ada })).toEqual({ ok: true, data: bound });
    const [core] = await sql<
      { id: string }[]
    >`INSERT INTO auth.users (uid, source, profile) VALUES ('core.person', 'core', 'user') RETURNING id`;
    const none = { externalId: null, profile: null, usable: false, owned: true, generation };
    expect(await accountSource.externalIdOf({ account: core!.id })).toEqual({ ok: true, data: none });
    expect(await accountSource.externalIdOf({ account: "33333333-3333-4333-8333-333333333333" })).toEqual({ ok: true, data: none });
    expect(await accountSource.externalIdOf({ account: "not a uuid" })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    // a newer applied snapshot is the generation the source's own facts must match
    await sql`UPDATE auth.sources SET sync_generation = sync_generation + 1 WHERE id = 'freeipa'`;
    expect(await accountSource.externalIdOf({ account: ada })).toEqual({ ok: true, data: { ...bound, generation: generation + 1 } });
    await sql`UPDATE auth.sources SET sync_generation = sync_generation - 1 WHERE id = 'freeipa'`;
    // an account that may not act now is not usable: locked, expired, or its category switched off
    await asSource((tx) => tx`UPDATE auth.users SET status = 'locked' WHERE id = ${ada}::uuid`);
    expect(await accountSource.externalIdOf({ account: ada })).toEqual({ ok: true, data: { ...bound, usable: false } });
    await asSource(
      (tx) => tx`UPDATE auth.users SET status = 'active', account_expires = now() - interval '1 minute' WHERE id = ${ada}::uuid`,
    );
    expect(await accountSource.externalIdOf({ account: ada })).toEqual({ ok: true, data: { ...bound, usable: false } });
    await asSource((tx) => tx`UPDATE auth.users SET account_expires = now() + interval '1 day' WHERE id = ${ada}::uuid`);
    expect(await accountSource.externalIdOf({ account: ada })).toEqual({ ok: true, data: bound });
    await settings.set("user.category.freeipa.enabled", false);
    expect(await accountSource.externalIdOf({ account: ada })).toEqual({ ok: true, data: { ...bound, usable: false } });
    await settings.set("user.category.freeipa.enabled", true);
    // a guest keeps its profile, so a source can tell people from guests
    await asSource((tx) => tx`UPDATE auth.users SET profile = 'guest' WHERE id = ${ada}::uuid`);
    expect(await accountSource.externalIdOf({ account: ada })).toEqual({ ok: true, data: { ...bound, profile: "guest" } });
    await switchSourceOwner("freeipa", false);
    expect(await accountSource.externalIdOf({ account: ada })).toMatchObject({ ok: true, data: { externalId: "e-ada", owned: false } });
  });

  test("handles: Core and other writers cannot take a name the source knows or reserved; conflicts never select by email", async () => {
    await sql`INSERT INTO auth.users (uid, source, profile, mail) VALUES ('core.person', 'core', 'user', 'shared@example.test')`;
    expect(await accountSource.reserveHandle({ kind: "account", handle: "core.person" })).toMatchObject({
      ok: false,
      error: { code: "handle_taken", suggestion: "core.person2" },
    });
    expect(await accountSource.reserveHandle({ kind: "account", handle: "newcomer" })).toEqual({ ok: true, data: { handle: "newcomer" } });
    await sync({ accounts: [], knownNames: ["retired"] });
    // The unreported reservation survives this cycle; the known name binds every other writer.
    expect(await sql<{ handle: string }[]>`SELECT handle FROM auth.handle_reservations`).toEqual([{ handle: "newcomer" }]);
    const writes = [
      async () => sql`INSERT INTO auth.users (uid, source, profile) VALUES ('retired', 'core', 'user')`,
      async () => sql`INSERT INTO auth.users (uid, source, profile) VALUES ('newcomer', 'core', 'user')`,
      async () => sql`INSERT INTO auth.groups (cn, name, source) VALUES ('retired', 'retired', 'core')`,
    ];
    for (const write of writes) await expect(write()).rejects.toMatchObject({ errno: "23505", constraint: "source_handle_reserved" });
    // Core stores its own groups as local:<name>; the name is the handle.
    expect(await localGroups.create({ name: "Retired" })).toMatchObject({ ok: false, code: "group_conflict", status: 409 });
    const result = await sync({
      observedAt: at(20),
      accounts: [person("e-new", "newcomer"), person("e-dup", "core.person"), person("e-mail", "mailer", { email: "x@example.test" })],
      knownNames: ["newcomer", "mailer", "retired"],
    });
    expect(result).toMatchObject({ ok: true, data: { accounts: { created: 2 } } });
    if (!result.ok) return;
    expect(result.data.conflicts).toEqual([{ kind: "account", externalId: "e-dup", code: "handle_taken" }]);
    expect(await sql<{ handle: string }[]>`SELECT handle FROM auth.handle_reservations`).toEqual([]);
    await asSource((tx) => tx`UPDATE auth.users SET mail = 'shared@example.test' WHERE uid = 'mailer'`);
    const mail = await accountSource.upsert({ observedAt: at(30), account: person("e-new", "newcomer", { email: "shared@example.test" }) });
    expect(mail).toMatchObject({ ok: true, data: { conflicts: [{ externalId: "e-new", code: "email_taken" }] } });
    expect((await account("e-new"))?.mail).toBe("newcomer@example.test");
  });

  test("remove signs out or purges, and administrator claims apply when the source may set them", async () => {
    await sql`INSERT INTO auth.users (uid, source, profile, is_admin) VALUES ('keeper', 'core', 'user', true)`;
    await sql`UPDATE auth.sources SET may_set_admin = true WHERE id = 'freeipa'`;
    await sync({ accounts: [person("e-ada", "ada", { admin: true }), person("e-bob", "bob")] });
    expect((await sql`SELECT is_admin FROM auth.users WHERE uid = 'ada'`)[0]).toEqual({ is_admin: true });
    expect(await accountSource.remove({ externalId: "e-ada", purge: false })).toEqual({ ok: true, data: { removed: true } });
    expect((await account("e-ada"))?.status).toBe("removed");
    expect(await accountSource.remove({ externalId: "e-bob", purge: true })).toEqual({ ok: true, data: { removed: true } });
    expect(await account("e-bob")).toBeUndefined();
    expect(await sql<{ uid: string }[]>`SELECT uid FROM auth.deleted_accounts WHERE uid = 'bob'`).toEqual([{ uid: "bob" }]);
    expect(await accountSource.endSessions({ externalId: "e-bob" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  test("removal and its administrator audit commit together before identity delivery wakes", async () => {
    const config = {
      "user.category.freeipa.enabled": true,
      "freeipa.enable": true,
      "freeipa.url": "https://ipa.example.test",
      "freeipa.service_user": "fixture",
      "freeipa.service_password": "fixture",
      "freeipa.groups.base_sync": ["staff"],
      "freeipa.groups.base_ipa_realm": ["staff"],
    };
    const previous = await Promise.all(Object.keys(config).map(async (key) => ({ key, value: await settings.get(key) })));
    for (const [key, value] of Object.entries(config)) await settings.set(key, value);
    await sql`UPDATE auth.sources SET may_set_admin = true WHERE id = 'freeipa'`;
    await sync({ accounts: [person("e-ada", "ada", { admin: true })] });
    const wake = spyOn(accessEvents, "wakeIdentityAccessChanged").mockImplementation(() => {});
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        expect(await accountSource.remove({ externalId: "e-ada", purge: false })).toMatchObject({ ok: true });
      });
      expect(statements.filter((statement) => /^BEGIN\b/i.test(statement))).toHaveLength(1);
      expect(statements.filter((statement) => /^COMMIT\b/i.test(statement))).toHaveLength(1);
      expect(wake).toHaveBeenCalledTimes(1);
      expect(await account("e-ada")).toMatchObject({ status: "removed" });
      expect(await sql`SELECT 1 FROM audit.events WHERE action = 'accounts.admin.none_left'`).toHaveLength(1);
      wake.mockClear();
      expect(await accountSource.remove({ externalId: "missing", purge: false })).toMatchObject({ ok: false });
      expect(wake).not.toHaveBeenCalled();
    } finally {
      await meter.close();
      wake.mockRestore();
      for (const { key, value } of previous) await settings.set(key, value);
    }
  });

  /** A promise and the function that settles it, to hold a transaction open between two statements. */
  const latch = () => {
    let open!: () => void;
    const done = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { open, done };
  };

  test("ownership fence: a Core write that started before the switch commits first; afterwards only the owner writes", async () => {
    await sync({ accounts: [person("e-ada", "ada")], groups: [group("g-staff", "staff")] });
    const [ada] = await sql<{ id: string }[]>`SELECT id FROM auth.users WHERE uid = 'ada'`;
    const [staff] = await sql<{ id: string }[]>`SELECT id FROM auth.groups WHERE name = 'staff'`;
    await switchSourceOwner("freeipa", false);
    // Core's own directory sync, of this or an older release, read app_owned = false and is in its write transaction.
    const written = latch();
    const resume = latch();
    const coreSync = sql.begin(async (tx) => {
      await tx`UPDATE auth.users SET display_name = 'From Core' WHERE id = ${ada?.id}::uuid`;
      written.open();
      await resume.done;
      await tx`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${ada?.id}::uuid, ${staff?.id}::uuid)`;
    });
    await written.done;
    const switched = switchSourceOwner("freeipa", true).then(() => "switched");
    expect(await waitsOn("advisory", "pg_advisory_xact_lock")).toBe(true);
    resume.open();
    await coreSync;
    expect(await switched).toBe("switched");
    expect(await memberships()).toEqual(["ada:staff"]);

    const lateWrites = [
      async () => sql`UPDATE auth.users SET display_name = 'Late' WHERE id = ${ada?.id}::uuid`,
      async () => sql`INSERT INTO auth.users (uid, source, profile) VALUES ('late', 'freeipa', 'user')`,
      async () => sql`UPDATE auth.groups SET label = 'Late' WHERE id = ${staff?.id}::uuid`,
      async () => sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${ada?.id}::uuid`,
      async () => sql`INSERT INTO auth.ipa_user_effective_groups (user_id, group_name) VALUES (${ada?.id}::uuid, 'late')`,
    ];
    for (const write of lateWrites) await expect(write()).rejects.toMatchObject({ errno: "55000", constraint: "account_source_owned" });
    // Core still writes what the source does not own, and the owner writes everything.
    await sql`UPDATE auth.users SET auth_epoch = auth_epoch + 1 WHERE id = ${ada?.id}::uuid`;
    expect(
      await accountSource.upsert({ observedAt: at(20), account: person("e-ada", "ada", { displayName: "From source" }), groups: [] }),
    ).toMatchObject({ ok: true });
    expect(await account("e-ada")).toMatchObject({ display_name: "From source" });
    expect(await memberships()).toEqual([]);
  });

  const busy = {
    ok: false,
    error: { code: "account_source_unavailable", message: "Core is busy with another write of this source; try again.", status: 503 },
  } as const;

  test("a call waits for another write's lock only within its budget, then answers that Core is busy", async () => {
    const held = latch();
    const release = latch();
    // another writer of the source, such as Core's own directory sync, keeps the source row locked
    const holder = sql.begin(async (tx) => {
      await tx`SELECT 1 FROM auth.sources WHERE id = 'freeipa' FOR UPDATE`;
      held.open();
      await release.done;
    });
    // if the bound ever goes missing, the holder still lets go and the test fails instead of hanging
    const watchdog = setTimeout(release.open, SOURCE_CALL_BUDGET_MS * 3);
    await held.done;
    const started = performance.now();
    try {
      expect(await accountSource.status()).toEqual(busy);
      const waited = performance.now() - started;
      expect(waited).toBeGreaterThanOrEqual(SOURCE_CALL_BUDGET_MS - 50);
      expect(waited).toBeLessThan(SOURCE_CALL_BUDGET_MS + 1_000);
    } finally {
      clearTimeout(watchdog);
      release.open();
      await holder;
    }
    // once the other write ends, the call goes through
    expect(await accountSource.status()).toMatchObject({ ok: true, data: { owned: true } });
  }, 30_000);

  test("the budget covers the whole call: a second wait gets only what the first one left", async () => {
    const rowHeld = latch();
    const adminsHeld = latch();
    const release = latch();
    // another administrator change holds Core's administrator lock for most of the budget, an operator's switch the
    // source lock that the call needs next
    const admins = sql.begin(async (tx) => {
      await lockAdmins(tx);
      adminsHeld.open();
      await Bun.sleep(SOURCE_CALL_BUDGET_MS * 0.6);
    });
    const source = sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.source:freeipa', 0))`;
      rowHeld.open();
      await release.done;
    });
    const watchdog = setTimeout(release.open, SOURCE_CALL_BUDGET_MS * 3);
    await Promise.all([rowHeld.done, adminsHeld.done]);
    const started = performance.now();
    try {
      // the first wait takes most of the budget; the second one gets only the rest
      expect(await accountSource.upsert({ observedAt: at(30), account: person("e-ada", "ada") })).toEqual(busy);
      const waited = performance.now() - started;
      expect(waited).toBeGreaterThanOrEqual(SOURCE_CALL_BUDGET_MS - 50);
      expect(waited).toBeLessThan(SOURCE_CALL_BUDGET_MS + 1_000);
    } finally {
      clearTimeout(watchdog);
      release.open();
      await Promise.all([source, admins]);
    }
  }, 30_000);

  test("the budget covers every wait of one transaction, not each wait on its own", async () => {
    const sourceHeld = latch();
    const handlesHeld = latch();
    const release = latch();
    // the source lock for most of the budget, then the handle lock the same transaction needs next
    const source = sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.source:freeipa', 0))`;
      sourceHeld.open();
      await Bun.sleep(SOURCE_CALL_BUDGET_MS * 0.6);
    });
    const handles = sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.handles', 0))`;
      handlesHeld.open();
      await release.done;
    });
    const watchdog = setTimeout(release.open, SOURCE_CALL_BUDGET_MS * 3);
    await Promise.all([sourceHeld.done, handlesHeld.done]);
    const started = performance.now();
    try {
      expect(await accountSource.reserveHandle({ kind: "account", handle: "ada" })).toEqual(busy);
      const waited = performance.now() - started;
      expect(waited).toBeGreaterThanOrEqual(SOURCE_CALL_BUDGET_MS - 50);
      expect(waited).toBeLessThan(SOURCE_CALL_BUDGET_MS + 1_000);
    } finally {
      clearTimeout(watchdog);
      release.open();
      await Promise.all([source, handles]);
    }
    // the cancelled transaction left nothing behind
    expect(await sql`SELECT 1 FROM auth.handle_reservations WHERE handle = 'ada'`).toHaveLength(0);
  }, 30_000);

  test("with every connection of the pool taken, a call answers that Core is busy within its budget", async () => {
    const held: Awaited<ReturnType<typeof sql.reserve>>[] = [];
    try {
      // take connections until the pool has none left
      for (let attempt = 0; attempt < 500; attempt += 1) {
        const connection = await sql.reserve({ signal: AbortSignal.timeout(300) }).catch(() => null);
        if (!connection) break;
        held.push(connection);
      }
      expect(held.length).toBeGreaterThan(0);
      // the wait for a connection ends with the budget, rounded down, close to the call's deadline: never a failure
      for (let call = 0; call < 3; call += 1) {
        const started = performance.now();
        expect(await accountSource.status()).toEqual(busy);
        expect(performance.now() - started).toBeLessThan(SOURCE_CALL_BUDGET_MS + 1_000);
      }
    } finally {
      for (const connection of held) connection.release();
    }
  }, 60_000);

  test("the call answers by its deadline also while it waits outside a transaction", async () => {
    // a settings read that hangs, for example on a cold cache behind a busy pool
    const slow = spyOn(switching, "resolveDefaultLocalAccountExpiry").mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(null), SOURCE_CALL_BUDGET_MS * 2)),
    );
    const started = performance.now();
    try {
      const settled = accountSource.settle({
        action: "return",
        account: "00000000-0000-4000-8000-000000000001",
        generation: 1,
        reason: "out_of_scope",
        profile: "user",
      });
      expect(await settled).toEqual(busy);
      expect(performance.now() - started).toBeLessThan(SOURCE_CALL_BUDGET_MS + 1_000);
      expect(slow).toHaveBeenCalled();
    } finally {
      slow.mockRestore();
    }
  }, 30_000);

  test("reads end within the budget too", async () => {
    const held = latch();
    const release = latch();
    // a migration's exclusive lock blocks even a plain read
    const holder = sql.begin(async (tx) => {
      await tx`LOCK TABLE auth.users IN ACCESS EXCLUSIVE MODE`;
      held.open();
      await release.done;
    });
    const watchdog = setTimeout(release.open, SOURCE_CALL_BUDGET_MS * 3);
    await held.done;
    const started = performance.now();
    try {
      expect(await accountSource.accountOf({ externalId: "e-ada" })).toEqual(busy);
      expect(await accountSource.emailTaken({ email: "ada@example.test" })).toEqual(busy);
      expect(performance.now() - started).toBeLessThan(SOURCE_CALL_BUDGET_MS * 2 + 1_000);
    } finally {
      clearTimeout(watchdog);
      release.open();
      await holder;
    }
  }, 30_000);

  test("handle writes, reservations and known names serialize: no side misses the other's uncommitted name", async () => {
    const inserted = latch();
    const commitCore = latch();
    const coreCreate = sql.begin(async (tx) => {
      await tx`INSERT INTO auth.users (uid, source, profile) VALUES ('ada', 'core', 'user')`;
      inserted.open();
      await commitCore.done;
    });
    await inserted.done;
    const reserved = accountSource.reserveHandle({ kind: "account", handle: "ada" });
    expect(await waitsOn("advisory", "pg_advisory_xact_lock")).toBe(true);
    commitCore.open();
    await coreCreate;
    expect(await reserved).toMatchObject({ ok: false, error: { code: "handle_taken", suggestion: "ada2" } });

    // The other order, as a final snapshot replaces the names its source knows.
    const named = latch();
    const commitNames = latch();
    const knownNames = asSource(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.handles', 0))`;
      await tx`INSERT INTO auth.source_names (source, name) VALUES ('freeipa', 'bob')`;
      named.open();
      await commitNames.done;
    });
    await named.done;
    const coreBob = sql`INSERT INTO auth.groups (cn, name, source) VALUES ('local:bob', 'bob', 'core')`.then(
      () => "created",
      (error: unknown) => error,
    );
    expect(await waitsOn("advisory", "INSERT INTO auth.groups")).toBe(true);
    commitNames.open();
    await knownNames;
    expect(await coreBob).toMatchObject({ errno: "23505", constraint: "source_handle_reserved" });
  });

  test("after the switch Core still grants and withdraws administrators when the source may not set them", async () => {
    await sql`UPDATE settings.migrations SET applied_at = clock_timestamp() - interval '1 hour' WHERE name = 'account-admin-fields-v1'`;
    await sql`INSERT INTO auth.users (uid, source, profile, is_admin) VALUES ('keeper', 'core', 'user', true)`;
    await sync({ accounts: [person("e-ada", "ada")] });
    const ada = await account("e-ada");
    const projection = async () =>
      (await sql`SELECT 1 FROM auth.ipa_user_effective_groups WHERE user_id = ${ada?.id}::uuid AND group_name = 'cloud:admin'`).length;
    expect(await setAccountAdmin({ id: ada?.id, admin: true })).toMatchObject({ ok: true });
    expect(await projection()).toBe(1);
    expect(await setAccountAdmin({ id: ada?.id, admin: false })).toMatchObject({ ok: true });
    expect(await projection()).toBe(0);
  });

  test("a reservation for an account waits for a write that holds the account; neither waits for the other in turn", async () => {
    await sync({ accounts: [person("e-ada", "ada")] });
    const ada = await account("e-ada");
    const locked = latch();
    const rename = latch();
    // As an upsert does: the account row first, then a rename, which takes the handle lock.
    const upsert = asSource(async (tx) => {
      await tx`SELECT 1 FROM auth.users WHERE id = ${ada?.id}::uuid FOR UPDATE`;
      locked.open();
      await rename.done;
      await tx`UPDATE auth.users SET uid = 'ada.l', source_observed_at = clock_timestamp() WHERE id = ${ada?.id}::uuid`;
    });
    await locked.done;
    const reserved = accountSource.reserveHandle({ kind: "account", handle: "ada", account: ada?.id });
    expect(await waitsOn("Lock", "AND uid =")).toBe(true);
    rename.open();
    await upsert;
    // No deadlock: the reservation ran after the rename and finds the username changed.
    expect(await reserved).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });

  test("an owner change holding Core's administrator lock and a snapshot's administrator step do not wait for each other", async () => {
    await sql`UPDATE auth.sources SET may_set_admin = true WHERE id = 'freeipa'`;
    const held = latch();
    const release = latch();
    // As changeSourceAdminOwner does: Core's administrator lock first, then the source row.
    const owner = sql.begin(async (tx) => {
      await lockAdmins(tx);
      held.open();
      await release.done;
      await tx`SET LOCAL lock_timeout = '5s'`.simple();
      await tx`SELECT may_set_admin FROM auth.sources WHERE id = 'freeipa' FOR NO KEY UPDATE`;
      return "owner";
    });
    await held.done;
    const snapshot = sync({ accounts: [person("e-ada", "ada", { admin: true })] });
    // The accounts committed; the administrator step queues on Core's administrator lock and holds no source lock.
    expect(await waitsOn("advisory", "pg_advisory_xact_lock(hashtextextended('core.auth.admins'")).toBe(true);
    release.open();
    expect(await owner).toBe("owner");
    expect(await snapshot).toMatchObject({ ok: true });
    expect((await sql`SELECT is_admin FROM auth.users WHERE uid = 'ada'`)[0]).toEqual({ is_admin: true });
  });

  test("a call whose budget ends at Core's administrator step changed nothing, so the source can send it again", async () => {
    await sql`UPDATE auth.sources SET may_set_admin = true WHERE id = 'freeipa'`;
    await sync({ accounts: [person("e-ada", "ada", { admin: true })] });
    const held = latch();
    const release = latch();
    // another administrator change keeps Core's administrator lock past the call's budget
    const holder = sql.begin(async (tx) => {
      await lockAdmins(tx);
      held.open();
      await release.done;
    });
    const watchdog = setTimeout(release.open, SOURCE_CALL_BUDGET_MS * 3);
    await held.done;
    const change = { observedAt: at(20), account: person("e-ada", "ada", { displayName: "Ada L", admin: false }), groups: [] };
    try {
      expect(await accountSource.upsert(change)).toEqual(busy);
      expect(await account("e-ada")).toMatchObject({ display_name: "ada Example" });
    } finally {
      clearTimeout(watchdog);
      release.open();
      await holder;
    }
    expect(await accountSource.upsert(change)).toMatchObject({ ok: true, data: { accounts: { updated: 1 } } });
    expect(await account("e-ada")).toMatchObject({ display_name: "Ada L" });
    expect((await sql`SELECT is_admin FROM auth.users WHERE uid = 'ada'`)[0]).toEqual({ is_admin: false });
  }, 30_000);

  test("a call's administrator step and a snapshot that holds the source's accounts do not wait for each other", async () => {
    await sql`UPDATE auth.sources SET may_set_admin = true WHERE id = 'freeipa'`;
    await settings.set("user.category.freeipa.enabled", true);
    await sync({ accounts: [person("e-p1", "p1"), person("e-p2", "p2")] });
    // usable administrators sign in with a passkey
    await sql`INSERT INTO auth.webauthn_credentials (user_id, name, credential_id, public_key, rp_id)
      SELECT id, 'Key', id::text, ${new Uint8Array([1])}, 'localhost' FROM auth.users WHERE source = 'freeipa'`;
    // The administrator whose rights the call withdraws sorts first, as a snapshot locks accounts in ID order.
    const [kept, next] = await sql<{ id: string; external_id: string }[]>`SELECT id, external_id FROM auth.users
      WHERE source = 'freeipa' ORDER BY id`;
    const entry = (row: { external_id: string } | undefined, admin: boolean) =>
      person(row?.external_id ?? "", (row?.external_id ?? "").slice(2), { admin });
    const admin = async (row: { id: string } | undefined) =>
      (await sql<{ is_admin: boolean }[]>`SELECT is_admin FROM auth.users WHERE id = ${row?.id}::uuid`)[0]?.is_admin;
    await accountSource.upsert({ observedAt: at(11), account: entry(kept, true), groups: [] });
    // the claim ends, but the last usable administrator keeps the rights
    await accountSource.upsert({ observedAt: at(12), account: entry(kept, false), groups: [] });
    expect(await admin(kept)).toBe(true);
    const held = latch();
    const release = latch();
    // a snapshot under way holds the first account and locks the second next
    const snapshot = sql.begin(async (tx) => {
      await tx`SELECT 1 FROM auth.users WHERE id = ${kept?.id}::uuid FOR NO KEY UPDATE`;
      held.open();
      await release.done;
      await tx`SET LOCAL lock_timeout = '5s'`.simple();
      await tx`SELECT 1 FROM auth.users WHERE id = ${next?.id}::uuid FOR NO KEY UPDATE`;
      return "snapshot";
    });
    const watchdog = setTimeout(release.open, SOURCE_CALL_BUDGET_MS * 3);
    await held.done;
    try {
      // the second account becomes an administrator, so the first one's rights end in the same call
      const write = accountSource.upsert({ observedAt: at(20), account: entry(next, true), groups: [] });
      expect(await waitsOn("Lock", "auth.users")).toBe(true);
      release.open();
      expect(await snapshot).toBe("snapshot");
      expect(await write).toMatchObject({ ok: true });
    } finally {
      clearTimeout(watchdog);
      release.open();
      await snapshot.catch(() => undefined);
    }
    expect([await admin(kept), await admin(next)]).toEqual([false, true]);
  }, 30_000);

  test("a Core write that holds the account passes the fence while an owner change, also of an older release, holds the source row", async () => {
    await sync({ accounts: [person("e-ada", "ada")] });
    const ada = await account("e-ada");
    await switchSourceOwner("freeipa", false);
    const held = latch();
    const release = latch();
    // As changeSourceAdminOwner does before it applies the confirmed administrators: the source row, then accounts.
    // Older releases lock the row FOR UPDATE, the strongest mode; the fence must not need the row.
    const owner = sql.begin(async (tx) => {
      await tx`SELECT may_set_admin FROM auth.sources WHERE id = 'freeipa' FOR UPDATE`;
      held.open();
      await release.done;
      await tx`SELECT 1 FROM auth.users WHERE id = ${ada?.id}::uuid FOR UPDATE`;
      return "owner";
    });
    await held.done;
    // A Core profile write of an older release: the account row first, then a directory field, which the fence checks.
    const profile = sql.begin(async (tx) => {
      await tx`SET LOCAL lock_timeout = '5s'`.simple();
      await tx`SELECT 1 FROM auth.users WHERE id = ${ada?.id}::uuid FOR UPDATE`;
      release.open();
      expect(await waitsOn("Lock", "auth.users WHERE id = ")).toBe(true);
      await tx`UPDATE auth.users SET display_name = 'From Core' WHERE id = ${ada?.id}::uuid`;
      return "profile";
    });
    expect(await profile).toBe("profile");
    expect(await owner).toBe("owner");
    expect(await account("e-ada")).toMatchObject({ display_name: "From Core" });
  });

  test("Core refuses a profile change of an account an application manages before it calls the directory", async () => {
    await sync({ accounts: [person("e-ada", "ada")] });
    const ada = await account("e-ada");
    const call = spyOn(freeipa.client, "call");
    try {
      expect(await updateProfile({ ipaSession: "session", id: ada?.id, data: { displayName: "From Core" } })).toMatchObject({
        ok: false,
        status: 409,
        code: "ACCOUNT_SOURCE_OWNED",
      });
      expect(call).not.toHaveBeenCalled();
    } finally {
      call.mockRestore();
    }
  });

  test("a group name of another source is taken in both directions", async () => {
    expect(await localGroups.create({ name: "Staff" })).toMatchObject({ ok: true });
    const imported = await sync({ accounts: [], groups: [group("g-staff", "staff"), group("g-ops", "ops")] });
    expect(imported).toMatchObject({ ok: true, data: { conflicts: [{ kind: "group", externalId: "g-staff", code: "handle_taken" }] } });
    expect(await sql<{ cn: string }[]>`SELECT cn FROM auth.groups WHERE name = 'staff'`).toEqual([{ cn: "local:staff" }]);
    expect(await localGroups.create({ name: "Ops" })).toMatchObject({ ok: false, code: "group_conflict", status: 409 });
    expect(await accountSource.reserveHandle({ kind: "group", handle: "staff" })).toMatchObject({
      ok: false,
      error: { code: "handle_taken" },
    });
  });

  describe("preview", () => {
    /** Core's own FreeIPA sync wrote this state before any application owns the source. */
    const coreState = async () => {
      await switchSourceOwner("freeipa", false);
      await sql`UPDATE auth.sources SET may_set_admin = true WHERE id = 'freeipa'`;
      // A usable Core administrator: Core sign-in on, and an email to sign in with.
      await settings.set("user.category.login.enabled", true);
      await sql`INSERT INTO auth.users (uid, source, profile, is_admin, mail) VALUES ('keeper', 'core', 'user', true, 'keeper@example.test')`;
      await sql`INSERT INTO auth.users (uid, source, profile, external_id, is_admin) VALUES
        ('ada', 'freeipa', 'user', 'e-ada', true), ('bob', 'freeipa', 'user', 'e-bob', false),
        ('cy', 'freeipa', 'user', NULL, false), ('gone', 'freeipa', 'user', 'e-gone', false)`;
      await sql`INSERT INTO auth.groups (cn, name, source, external_id) VALUES ('staff', 'staff', 'freeipa', 'g-staff'),
        ('dev', 'dev', 'freeipa', 'g-dev'), ('ops', 'ops', 'freeipa', 'g-ops'), ('Domain Admins', 'Domain Admins', 'freeipa', 'g-da')`;
      const member = (uid: string, cn: string) => sql`INSERT INTO auth.user_groups_v2 (user_id, group_id)
        SELECT u.id, g.id FROM auth.users u, auth.groups g WHERE u.uid = ${uid} AND g.cn = ${cn}`;
      // ada: dev, nested in ops; staff only through a group the operator excluded, which only the code policy sees.
      await member("ada", "dev");
      await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id)
        SELECT p.id, c.id FROM auth.groups p, auth.groups c WHERE p.cn = 'ops' AND c.cn = 'dev'`;
      await sql`INSERT INTO auth.ipa_user_effective_groups (user_id, group_name)
        SELECT id, name FROM auth.users, unnest(ARRAY['dev', 'ops', 'staff']) AS name WHERE uid = 'ada'`;
      // bob: a group whose name the contract cannot carry, with a grant.
      await member("bob", "Domain Admins");
      await sql`INSERT INTO auth.ipa_user_effective_groups (user_id, group_name) SELECT id, 'Domain Admins' FROM auth.users WHERE uid = 'bob'`;
      await sql`INSERT INTO auth.access (group_id, permission) SELECT id, 'admin' FROM auth.groups WHERE cn = 'Domain Admins'`;
      // cy: Core never bound the entry; the username matches it.
      await member("cy", "staff");
      await sql`INSERT INTO auth.ipa_user_effective_groups (user_id, group_name) SELECT id, 'staff' FROM auth.users WHERE uid = 'cy'`;
      await member("gone", "staff");
      await sql`INSERT INTO auth.ipa_user_effective_groups (user_id, group_name) SELECT id, 'staff' FROM auth.users WHERE uid = 'gone'`;
      // cy manages staff in Core; source groups are flat.
      await sql`INSERT INTO auth.group_manager_users_v2 (group_id, user_id)
        SELECT g.id, u.id FROM auth.groups g, auth.users u WHERE g.cn = 'staff' AND u.uid = 'cy'`;
    };
    /** The application's snapshot: flat memberships, no excluded bridge, no group it cannot carry. */
    const snapshot = {
      accounts: [person("e-ada", "ada"), person("e-bob", "bob", { admin: true }), person("e-cy", "cy"), person("e-dan", "dan")],
      groups: [group("g-staff", "staff"), group("g-dev", "dev"), group("g-ops", "ops"), group("g-new", "new")],
      memberships: [
        { account: "e-ada", group: "g-dev" },
        { account: "e-ada", group: "g-ops" },
        { account: "e-cy", group: "g-staff" },
        { account: "e-dan", group: "g-new" },
        { account: "e-cy", group: "g-unknown" },
      ],
    };
    const state = async () => ({
      users: await sql`SELECT uid, status, is_admin, admin_claim, external_id FROM auth.users ORDER BY uid`,
      groups: await sql`SELECT cn, external_id FROM auth.groups ORDER BY cn`,
      memberships: await memberships(),
      effective: await sql`SELECT u.uid, e.group_name FROM auth.ipa_user_effective_groups e JOIN auth.users u ON u.id = e.user_id
        ORDER BY u.uid, e.group_name`,
    });

    test("names every difference by account and writes nothing, without owning the source", async () => {
      await coreState();
      const before = await state();
      const preview = await accountSource.preview(snapshot);
      if (!preview.ok) throw new Error(preview.error.message);
      const id = async (uid: string) => (await sql<{ id: string }[]>`SELECT id FROM auth.users WHERE uid = ${uid}`)[0]?.id;
      const [ada, bob, gone] = [await id("ada"), await id("bob"), await id("gone")];
      expect(preview.data).toMatchObject({
        accounts: { compared: 4, created: ["dan"], removed: [{ account: gone, handle: "gone" }], profile: [], status: [] },
        groups: {
          created: ["new"],
          deleted: [{ handle: "Domain Admins", grants: 1, portable: false }],
          managed: [{ handle: "staff", managers: 1 }],
        },
        // The excluded bridge changes only what the code policy sees; the group the contract cannot carry loses access.
        access: [
          { account: bob, handle: "bob", added: [], removed: ["Domain Admins"] },
          { account: null, handle: "dan", added: ["new"], removed: [] },
          { account: gone, handle: "gone", added: [], removed: ["staff"] },
        ],
        codePolicy: [
          { account: ada, handle: "ada", added: [], removed: ["staff"] },
          { account: bob, handle: "bob", added: [], removed: ["Domain Admins"] },
          { account: null, handle: "dan", added: ["new"], removed: [] },
          { account: gone, handle: "gone", added: [], removed: ["staff"] },
        ],
        admins: { granted: [{ account: bob, handle: "bob" }], revoked: [{ account: ada, handle: "ada" }], usableCoreAdmins: 1 },
        conflicts: [{ kind: "membership", externalId: "g-unknown", code: "unknown_group" }],
      });
      expect(preview.data.codePolicyFingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(await state()).toEqual(before);
    });

    test("after the snapshot is applied, access and the code policy see the same groups and nothing differs", async () => {
      await coreState();
      const { memberships: pairs, ...rest } = snapshot;
      const applied = { ...rest, memberships: pairs.filter((pair) => pair.group !== "g-unknown") };
      await switchSourceOwner("freeipa", true);
      expect(await sync(applied)).toMatchObject({ ok: true, data: { conflicts: [] } });
      const preview = await accountSource.preview(applied);
      expect(preview).toMatchObject({
        ok: true,
        data: {
          access: [],
          codePolicy: [],
          admins: { granted: [], revoked: [] },
          accounts: { created: [], removed: [], profile: [], status: [], expiry: [] },
          coreEmailSignIn: { ends: [] },
          groups: { created: [], deleted: [], managed: [] },
        },
      });
      // The fingerprint follows the code policy list.
      const empty = await accountSource.preview({ accounts: [], groups: [], memberships: [] });
      const again = await accountSource.preview({ accounts: [], groups: [], memberships: [] });
      if (!empty.ok || !again.ok || !preview.ok) throw new Error("preview failed");
      expect(empty.data.codePolicy).not.toEqual([]);
      expect(empty.data.codePolicyFingerprint).not.toBe(preview.data.codePolicyFingerprint);
      expect(again.data.codePolicyFingerprint).toBe(empty.data.codePolicyFingerprint);
    });

    test("a change of profile, lock, expiry or email, and administrators before and after, are differences too", async () => {
      await coreState();
      await sql`UPDATE auth.users SET status = 'removed' WHERE uid = 'gone'`;
      // dora is an administrator as a guest, erik one as a user, fred one whose account was removed.
      await sql`INSERT INTO auth.users (uid, source, profile, external_id, is_admin, status) VALUES
        ('dora', 'freeipa', 'guest', 'e-dora', true, 'active'), ('erik', 'freeipa', 'user', 'e-erik', true, 'active'),
        ('fred', 'freeipa', 'user', 'e-fred', true, 'removed')`;
      const id = async (uid: string) => (await sql<{ id: string }[]>`SELECT id FROM auth.users WHERE uid = ${uid}`)[0]?.id;
      const [ada, bob, cy, dora, erik, fred, gone, keeper] = await Promise.all(
        ["ada", "bob", "cy", "dora", "erik", "fred", "gone", "keeper"].map(id),
      );
      const past = "2000-01-01T00:00:00.000Z";
      const changed = {
        accounts: [
          // ada keeps her claim but is locked; bob claims and becomes a guest; cy claims with a past expiry.
          person("e-ada", "ada", { admin: true, locked: true }),
          person("e-bob", "bob", { admin: true, profile: "guest" }),
          person("e-cy", "cy", { admin: true, expiresAt: past }),
          // dora becomes a user; erik expires; fred and gone come back.
          person("e-dora", "dora", { admin: true }),
          person("e-erik", "erik", { admin: true, expiresAt: past }),
          person("e-fred", "fred", { admin: true }),
          person("e-gone", "gone"),
          // A new account claims administrator rights and takes the address of keeper, a Core administrator.
          person("e-eve", "eve", { admin: true, email: "keeper@example.test" }),
        ],
        groups: [],
        memberships: [],
      };
      const preview = await accountSource.preview(changed);
      expect(preview).toMatchObject({
        ok: true,
        data: {
          accounts: {
            compared: 7,
            created: ["eve"],
            removed: [],
            profile: [
              { account: bob, handle: "bob", from: "user", to: "guest" },
              { account: dora, handle: "dora", from: "guest", to: "user" },
            ],
            status: [
              { account: ada, handle: "ada", from: "active", to: "locked" },
              { account: fred, handle: "fred", from: "removed", to: "active" },
              { account: gone, handle: "gone", from: "removed", to: "active" },
            ],
            expiry: [
              { account: cy, handle: "cy", from: null, to: past },
              { account: erik, handle: "erik", from: null, to: past },
            ],
          },
          coreEmailSignIn: { ends: [{ account: keeper, handle: "keeper" }] },
          admins: {
            granted: [
              { account: dora, handle: "dora" },
              { account: null, handle: "eve" },
              { account: fred, handle: "fred" },
            ],
            revoked: [
              { account: ada, handle: "ada" },
              { account: erik, handle: "erik" },
            ],
          },
        },
      });
      // While the source may not set administrators, claims change nobody's rights; profile, lock, expiry and a return
      // still do.
      await sql`UPDATE auth.sources SET may_set_admin = false WHERE id = 'freeipa'`;
      expect(await accountSource.preview(changed)).toMatchObject({
        ok: true,
        data: {
          admins: {
            granted: [
              { account: dora, handle: "dora" },
              { account: fred, handle: "fred" },
            ],
            revoked: [
              { account: ada, handle: "ada" },
              { account: erik, handle: "erik" },
            ],
          },
        },
      });
    });

    test("a final snapshot that applies in full changes accounts, access and administrators exactly as previewed", async () => {
      await coreState();
      // cy's address is also the one a Core account signs in with.
      await sql`UPDATE auth.users SET mail = 'c@example.test' WHERE uid = 'cy'`;
      await sql`INSERT INTO auth.users (uid, source, profile, mail) VALUES ('ccore', 'core', 'user', 'c@example.test')`;
      await switchSourceOwner("freeipa", true);
      const changed = {
        accounts: [
          person("e-ada", "ada", { locked: true }),
          person("e-bob", "bob", { admin: true, profile: "guest" }),
          person("e-cy", "cy", { email: null, expiresAt: "2100-01-01T00:00:00.000Z" }),
          // A new administrator takes keeper's address in another case.
          person("e-dan", "dan", { admin: true, email: "Keeper@Example.TEST" }),
        ],
        groups: [group("g-staff", "staff"), group("g-dev", "dev")],
        memberships: [
          { account: "e-ada", group: "g-dev" },
          { account: "e-cy", group: "g-staff" },
          { account: "e-dan", group: "g-staff" },
        ],
      };
      const facts = async () => {
        const users = await sql<{ id: string; uid: string; status: string; profile: string; expires: string | null }[]>`
          SELECT id, uid, status, profile, account_expires::text AS expires FROM auth.users WHERE source = 'freeipa'`;
        const admins = await sql<{ id: string }[]>`SELECT id FROM auth.users WHERE source = 'freeipa' AND is_admin
          AND profile = 'user' AND status = 'active' AND (account_expires IS NULL OR account_expires > now())`;
        const blocked = await sql<{ id: string }[]>`SELECT c.id FROM auth.users c WHERE c.source = 'core'
          AND NULLIF(trim(c.mail), '') IS NOT NULL AND EXISTS (SELECT 1 FROM auth.users d
            WHERE d.source = 'freeipa' AND lower(trim(d.mail)) = lower(trim(c.mail)))`;
        const reach = await sql<{ user_id: string; cn: string }[]>`WITH RECURSIVE reach(user_id, group_id) AS (
            SELECT ug.user_id, ug.group_id FROM auth.user_groups_v2 ug JOIN auth.users u ON u.id = ug.user_id WHERE u.source = 'freeipa'
            UNION SELECT r.user_id, e.parent_group_id FROM reach r JOIN auth.group_groups_v2 e ON e.child_group_id = r.group_id
          ) SELECT r.user_id, g.cn FROM reach r JOIN auth.groups g ON g.id = r.group_id WHERE g.source = 'freeipa'`;
        // As the code policy reads FreeIPA groups: direct ones and the stored effective ones by name.
        const code = await sql<{ user_id: string; cn: string }[]>`SELECT ug.user_id, g.cn FROM auth.user_groups_v2 ug
            JOIN auth.users u ON u.id = ug.user_id JOIN auth.groups g ON g.id = ug.group_id
            WHERE u.source = 'freeipa' AND g.source = 'freeipa'
          UNION SELECT e.user_id, g.cn FROM auth.ipa_user_effective_groups e
            JOIN auth.users u ON u.id = e.user_id AND u.provider = 'ipa'
            JOIN auth.groups g ON g.provider = 'ipa' AND g.name = e.group_name
            WHERE u.source = 'freeipa' AND g.source = 'freeipa'`;
        const of = (pairs: { user_id: string; cn: string }[]) => (id: string) =>
          pairs.filter((row) => row.user_id === id).map((row) => row.cn);
        return {
          users: new Map(users.map((row) => [row.id, row])),
          admins: new Set(admins.map((row) => row.id)),
          blocked: new Set(blocked.map((row) => row.id)),
          access: of(reach),
          code: of(code),
        };
      };
      const before = await facts();
      const preview = await accountSource.preview(changed);
      if (!preview.ok) throw new Error(preview.error.message);
      expect(await sync(changed)).toMatchObject({ ok: true, data: { conflicts: [] } });
      const after = await facts();
      const { accounts, admins, access, codePolicy, coreEmailSignIn } = preview.data;
      const ids = (list: { account: string | null }[]) => list.map((entry) => entry.account ?? "").sort();
      const kept = [...after.users.keys()].filter((id) => before.users.has(id));
      const differs = (field: "status" | "profile" | "expires") =>
        kept.filter((id) => before.users.get(id)?.[field] !== after.users.get(id)?.[field]).sort();
      const only = (a: Set<string>, b: Set<string>) => [...a].filter((id) => !b.has(id)).sort();

      expect(accounts.created).toEqual(
        [...after.users.values()]
          .filter((row) => !before.users.has(row.id))
          .map((row) => row.uid)
          .sort(),
      );
      expect(ids([...accounts.status, ...accounts.removed])).toEqual(differs("status"));
      expect(ids(accounts.profile)).toEqual(differs("profile"));
      expect(ids(accounts.expiry)).toEqual(differs("expires"));
      const idOf = (handle: string) => [...after.users.values()].find((row) => row.uid === handle)?.id ?? "";
      // Every account afterwards, a new one included, by Core's ID.
      const groupChanges = (view: "access" | "code") =>
        [...after.users.keys()]
          .sort()
          .map((id) => {
            const [had, has] = [before.users.has(id) ? before[view](id) : [], after[view](id)];
            const added = has.filter((cn) => !had.includes(cn)).sort();
            return { account: id, added, removed: had.filter((cn) => !has.includes(cn)).sort() };
          })
          .filter((change) => change.added.length || change.removed.length);
      const byId = (list: { account: string | null; handle: string; added: string[]; removed: string[] }[]) =>
        list
          .map(({ account, handle, added, removed }) => ({ account: account ?? idOf(handle), added, removed }))
          .sort((a, b) => (a.account < b.account ? -1 : 1));
      expect(byId(access)).toEqual(groupChanges("access"));
      expect(byId(codePolicy)).toEqual(groupChanges("code"));
      expect(admins.granted.map((entry) => entry.account ?? idOf(entry.handle)).sort()).toEqual(only(after.admins, before.admins));
      expect(ids(admins.revoked)).toEqual(only(before.admins, after.admins));
      expect(ids(coreEmailSignIn.ends)).toEqual(only(after.blocked, before.blocked));
      // The cases this test is about did happen: ada's lock ended her rights, dan got his and his group, and his address
      // ended keeper's sign-in.
      expect(access.find((entry) => entry.handle === "dan")).toEqual({ account: null, handle: "dan", added: ["staff"], removed: [] });
      const keeper = (await sql<{ id: string }[]>`SELECT id FROM auth.users WHERE uid = 'keeper'`)[0]?.id ?? "";
      expect([ids(admins.revoked), admins.granted.map((entry) => entry.handle), ids(coreEmailSignIn.ends)]).toEqual([
        [idOf("ada")],
        ["dan"],
        [keeper],
      ]);
    });

    test("one read-only transaction of a fixed number of statements, for one account as for 2,000", async () => {
      await coreState();
      const many = Array.from({ length: ACCOUNT_SOURCE_LIMITS.accounts }, (_, n) => person(`e-many-${n}`, `many${n}`));
      await sql`INSERT INTO auth.users ${sql(many.map((entry) => ({ uid: entry.handle, source: "freeipa", profile: "user", external_id: entry.externalId })))}`;
      const meter = await meterSql();
      try {
        const one = await meter.during(() => accountSource.preview({ accounts: [person("e-ada", "ada")], groups: [], memberships: [] }));
        const all = await meter.during(() =>
          accountSource.preview({
            accounts: many,
            groups: [group("g-staff", "staff")],
            memberships: many.map((entry) => ({ account: entry.externalId, group: "g-staff" })),
          }),
        );
        expect(one).toEqual(all);
        expect(one.some((statement) => /REPEATABLE READ, READ ONLY/.test(statement))).toBe(true);
        expect(one).toHaveLength(PREVIEW_STATEMENTS);
      } finally {
        await meter.close();
      }
    });

    test("a snapshot with the same account twice is refused", async () => {
      expect(
        await accountSource.preview({ accounts: [person("e-ada", "ada"), person("e-ada", "eve")], groups: [], memberships: [] }),
      ).toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
    });
  });
});
