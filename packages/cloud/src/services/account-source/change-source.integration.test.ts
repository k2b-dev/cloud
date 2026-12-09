import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { SQL } from "bun";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../_internal/process-identity";
import type { SourceAccount, SourceRemovedAccount } from "../../contracts/account-source";
import { sql } from "../../runtime/clients";
import { lockAdmins } from "../accounts/admin-guard";
import * as settings from "../settings";
import { accountSource, accountSourceTickets } from ".";
import { switchSourceOwner } from "./owner";

suiteFor("database")("account source changes", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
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
  const coreAccount = async (uid: string, admin = false) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, source, profile, admin, mail, display_name)
      VALUES (${uid}, 'core', 'user', ${admin}, ${`${uid}@example.test`}, ${uid}) RETURNING id`;
    return row!.id;
  };
  const state = async (id: string) =>
    (
      await sql<{ source: string; external_id: string | null; profile: string; status: string; account_expires: Date | null }[]>`
        SELECT source, external_id, profile, status, account_expires FROM auth.users WHERE id = ${id}::uuid`
    )[0];
  const liveSessions = async (id: string) =>
    (
      await sql`SELECT 1 FROM auth.session_families f JOIN auth.users u ON u.id = f.user_id
        WHERE f.user_id = ${id}::uuid AND f.revoked_at IS NULL AND f.auth_epoch = u.auth_epoch`
    ).length;
  const ticketFor = async (account: string) => {
    const admin = await createTestBrowserSignIn(administrator);
    const issued = await accountSourceTickets.issueForAdministrator({ signIn: admin, account, source: "freeipa" });
    if (!issued.ok) throw new Error(`ticket refused: ${issued.error.code}`);
    return issued.data.ticket;
  };
  const takeover = (ticket: string, account: SourceAccount, groups?: string[]) =>
    accountSource.changeSource({
      direction: "takeover",
      ticket,
      observedAt: "2030-01-02T03:04:05Z",
      account,
      ...(groups ? { groups } : {}),
    });
  let administrator = "";
  /** A browser sign-in of now; the database drop removes its rows. */
  const createTestBrowserSignIn = async (userId: string) => {
    const sid = crypto.randomUUID();
    await sql`INSERT INTO auth.signing_keys (purpose, state, kid, public_jwk, encrypted_private_jwk, encryption_key_id,
        activate_at, activated_at, sign_until, retired_at, verify_until)
      VALUES ('session', 'retired', ${sid}, '{}'::jsonb, 'test', 'test', now() - interval '2 days', now() - interval '2 days',
        now() - interval '1 day', now() - interval '1 day', now() - interval '1 hour')`;
    await sql`INSERT INTO auth.session_families (sid, user_id, auth_epoch, signing_kid, issued_at, expires_at)
      SELECT ${sid}::uuid, id, auth_epoch, ${sid}, now(), now() + interval '1 hour' FROM auth.users WHERE id = ${userId}::uuid`;
    return { userId, sid };
  };
  /** A directory group, written as the source that owns it. */
  const directoryGroup = (externalId: string, handle: string) =>
    sql.begin(async (tx) => {
      await tx`SELECT set_config('cloud.account_source', 'freeipa', true)`;
      await tx`INSERT INTO auth.groups (cn, name, source, external_id) VALUES (${handle}, ${handle}, 'freeipa', ${externalId})`;
    });

  /** Waits until `count` other connections of this database wait for a lock. */
  const waitingForLock = async (count = 1) => {
    for (let attempt = 0; attempt < 400; attempt++) {
      const [row] = await sql<{ waiting: number }[]>`SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if ((row?.waiting ?? 0) >= count) return;
      await Bun.sleep(25);
    }
    throw new Error(`expected ${count} connection(s) to wait for the held change`);
  };
  /**
   * Holds `change` uncommitted, starts `operation`, and commits the change only once `waiters` connections wait for it.
   * An operation that does not wait fails the test: it would have read past the change.
   */
  const racedBy = async <T>(change: (tx: SQL) => Promise<unknown>, operation: () => Promise<T>, waiters = 1): Promise<T> => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = () => {};
    const holding = new Promise<void>((resolve) => {
      held = resolve;
    });
    const committed = sql.begin(async (tx) => {
      await change(tx);
      held();
      await gate;
    });
    await Promise.race([holding, committed]);
    const result = operation();
    try {
      await waitingForLock(waiters);
    } catch (error) {
      release();
      await Promise.allSettled([committed, result]);
      throw error;
    } finally {
      release();
      await committed;
    }
    return result;
  };

  beforeAll(async () => {
    database = await useMigratedDatabase("account_source_change");
  });
  beforeEach(async () => {
    await settings.set("app.url", "http://localhost:3000");
    await settings.set("user.account.local_guest_expires_days", 30);
    await sql`TRUNCATE auth.users, auth.groups, auth.handle_reservations, auth.source_names, audit.events CASCADE`.simple();
    await switchSourceOwner("freeipa", true);
    await sql`UPDATE auth.sources SET sync_generation = 0, may_set_admin = false,
      reserved_generation = 0, reserved_observed_at = '-infinity', final_observed_at = '-infinity' WHERE id = 'freeipa'`;
    administrator = await coreAccount("root.admin", true);
    bindProcessApplicationId("freeipa", ["accounts:source"]);
  });
  afterEach(() => clearProcessApplicationId());
  afterAll(async () => {
    await database?.drop();
  });

  test("an administrator's ticket moves a Core account into the source once, and signs it out everywhere", async () => {
    const ada = await coreAccount("ada");
    await createTestBrowserSignIn(ada);
    const ticket = await ticketFor(ada);
    await directoryGroup("g-staff", "staff");

    expect(await takeover(ticket, person("e-ada", "ada"), ["g-staff"])).toEqual({ ok: true, data: { accountId: ada } });
    expect(await state(ada)).toMatchObject({ source: "freeipa", external_id: "e-ada", status: "active" });
    expect(await liveSessions(ada)).toBe(0);
    expect(
      await sql`SELECT 1 FROM auth.user_groups_v2 ug JOIN auth.groups g ON g.id = ug.group_id WHERE ug.user_id = ${ada}::uuid AND g.cn = 'staff'`,
    ).toHaveLength(1);
    expect(await sql<{ ipa_entry_id: string }[]>`SELECT ipa_entry_id FROM auth.user_ipa_data WHERE user_id = ${ada}::uuid`).toEqual([
      { ipa_entry_id: "e-ada" },
    ]);
    expect(
      await sql<{ kind: string }[]>`SELECT metadata->>'ticket' AS kind FROM audit.events WHERE action = 'accounts.source.changed'`,
    ).toEqual([{ kind: "administrator" }]);
    // Used once.
    expect(await takeover(ticket, person("e-ada", "ada"))).toMatchObject({ ok: false, error: { code: "ticket_invalid" } });
  });

  test("a Core account with a Linux identity from Core gets no ticket and does not move; the account, its identity and the ticket stay", async () => {
    const ada = await coreAccount("ada");
    const refused = { ok: false, error: { code: "local_linux_identity", status: 409 } };
    const [own] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, source, name, gid_number)
      VALUES ('local:ada', 'core', 'ada', 7001) RETURNING id`;
    const giveIdentity = () => sql`INSERT INTO auth.user_posix (user_id, managed_by, uid_number, primary_gid_number,
        primary_group_id, home_directory, login_shell)
      VALUES (${ada}::uuid, 'local', 7001, 7001, ${own!.id}::uuid, '/home/ada', '/bin/bash')`;
    await giveIdentity();
    const admin = await createTestBrowserSignIn(administrator);
    expect(await accountSourceTickets.issueForAdministrator({ signIn: admin, account: ada, source: "freeipa" })).toMatchObject(refused);
    expect(await accountSource.ticketForRequest(await createTestBrowserSignIn(ada), { request: "r-1" })).toMatchObject(refused);
    // An identity given after the ticket stops the move too.
    await sql`DELETE FROM auth.user_posix WHERE user_id = ${ada}::uuid`;
    const ticket = await ticketFor(ada);
    await giveIdentity();

    expect(
      await takeover(
        ticket,
        person("e-ada", "ada", { posix: { uidNumber: 9001, primaryGidNumber: 9001, homeDirectory: null, loginShell: null } }),
      ),
    ).toMatchObject(refused);
    expect(await state(ada)).toMatchObject({ source: "core", external_id: null });
    expect(
      await sql<
        { managed_by: string; uid_number: number }[]
      >`SELECT managed_by, uid_number FROM auth.user_posix WHERE user_id = ${ada}::uuid`,
    ).toEqual([{ managed_by: "local", uid_number: 7001 }]);
    // Without the identity, the same ticket moves the account.
    await sql`DELETE FROM auth.user_posix WHERE user_id = ${ada}::uuid`;
    expect(await takeover(ticket, person("e-ada", "ada"))).toEqual({ ok: true, data: { accountId: ada } });
  });

  test("a ticket ends with the epoch, its expiry, its administrator, and a newer ticket; a mismatch refuses and keeps the account", async () => {
    const ada = await coreAccount("ada");
    const epoch = await ticketFor(ada);
    await sql`UPDATE auth.users SET auth_epoch = auth_epoch + 1 WHERE id = ${ada}::uuid`;
    expect(await takeover(epoch, person("e-ada", "ada"))).toMatchObject({ ok: false, error: { code: "ticket_invalid" } });

    const expired = await ticketFor(ada);
    await sql`UPDATE auth.source_change_tickets SET expires_at = now() - interval '1 second'`;
    expect(await takeover(expired, person("e-ada", "ada"))).toMatchObject({ ok: false, error: { code: "ticket_invalid" } });

    const replaced = await ticketFor(ada);
    const newer = await ticketFor(ada);
    expect(await takeover(replaced, person("e-ada", "ada"))).toMatchObject({ ok: false, error: { code: "ticket_invalid" } });

    // A refused change rolls back as a whole: the ticket stays usable and the account stays in Core.
    expect(await takeover(newer, person("e-ada", "ada.other"))).toMatchObject({ ok: false, error: { code: "account_conflict" } });
    await sql`UPDATE auth.users SET admin = false WHERE id = ${administrator}::uuid`;
    expect(await takeover(newer, person("e-ada", "ada"))).toMatchObject({ ok: false, error: { code: "ticket_invalid" } });
    expect(await state(ada)).toMatchObject({ source: "core", external_id: null });
  });

  test("only a recent administrator sign-in issues a ticket, and never for an administrator's or a directory account", async () => {
    const ada = await coreAccount("ada");
    const bob = await coreAccount("bob");
    const stale = await createTestBrowserSignIn(administrator);
    await sql`UPDATE auth.session_families SET issued_at = now() - interval '11 minutes' WHERE sid = ${stale.sid}::uuid`;
    expect(await accountSourceTickets.issueForAdministrator({ signIn: stale, account: ada, source: "freeipa" })).toMatchObject({
      ok: false,
      error: { code: "reauthenticate" },
    });
    expect(
      await accountSourceTickets.issueForAdministrator({ signIn: await createTestBrowserSignIn(bob), account: ada, source: "freeipa" }),
    ).toMatchObject({ ok: false, error: { code: "ticket_invalid" } });
    const admin = await createTestBrowserSignIn(administrator);
    expect(await accountSourceTickets.issueForAdministrator({ signIn: admin, account: administrator, source: "freeipa" })).toMatchObject({
      ok: false,
      error: { code: "account_conflict" },
    });
    await switchSourceOwner("freeipa", false);
    expect(await accountSourceTickets.issueForAdministrator({ signIn: admin, account: ada, source: "freeipa" })).toMatchObject({
      ok: false,
      error: { code: "account_source_not_owner" },
    });
  });

  test("only the application of the ticket's source uses it; another application's call leaves it usable", async () => {
    const ada = await coreAccount("ada");
    const ticket = await ticketFor(ada);
    // Another application that owns an account source of its own and holds the ticket.
    await sql`INSERT INTO auth.sources (id, app_owned) VALUES ('receiver', true) ON CONFLICT (id) DO NOTHING`;
    clearProcessApplicationId();
    bindProcessApplicationId("receiver", ["accounts:source"]);
    expect(await takeover(ticket, person("e-ada", "ada"))).toMatchObject({ ok: false, error: { code: "ticket_invalid" } });
    expect(await sql`SELECT 1 FROM auth.source_change_tickets WHERE id = ${ticket}::uuid`).toHaveLength(1);
    expect(await state(ada)).toMatchObject({ source: "core", external_id: null });
    clearProcessApplicationId();
    bindProcessApplicationId("freeipa", ["accounts:source"]);
    expect(await takeover(ticket, person("e-ada", "ada"))).toEqual({ ok: true, data: { accountId: ada } });
  });

  test("a person's ticket for their own request moves only them; a dropped ticket ends", async () => {
    const ada = await coreAccount("ada");
    const signIn = await createTestBrowserSignIn(ada);
    const dropped = await accountSource.ticketForRequest(signIn, { request: "r-1" });
    if (!dropped.ok) throw new Error("ticket refused");
    expect(await accountSource.dropTicket({ ticket: dropped.data.ticket })).toEqual({ ok: true, data: { dropped: true } });
    expect(await takeover(dropped.data.ticket, person("e-ada", "ada"))).toMatchObject({ ok: false, error: { code: "ticket_invalid" } });

    const issued = await accountSource.ticketForRequest(signIn, { request: "r-2" });
    if (!issued.ok) throw new Error("ticket refused");
    expect(await sql<{ request: string; expires_at: null }[]>`SELECT request, expires_at FROM auth.source_change_tickets`).toEqual([
      { request: "r-2", expires_at: null },
    ]);
    expect(await takeover(issued.data.ticket, person("e-ada", "ada"))).toMatchObject({ ok: true });
    expect(
      await sql<{ request: string }[]>`SELECT metadata->>'request' AS request FROM audit.events WHERE action = 'accounts.source.changed'`,
    ).toEqual([{ request: "r-2" }]);
  });

  test("returning an account makes it a Core account with Core's expiry, outside the source's groups, signed out", async () => {
    const ada = await coreAccount("ada");
    const local = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups (cn, name, source) VALUES ('local:club', 'club', 'core') RETURNING id`;
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${ada}::uuid, ${local[0]!.id}::uuid)`;
    await directoryGroup("g-staff", "staff");
    expect(await takeover(await ticketFor(ada), person("e-ada", "ada", { locked: true }), ["g-staff"])).toMatchObject({ ok: true });
    await createTestBrowserSignIn(ada);

    expect(
      await accountSource.changeSource({ direction: "return", externalId: "e-ada", profile: "guest", reason: "out_of_scope" }),
    ).toEqual({ ok: true, data: { accountId: ada } });
    const after = await state(ada);
    expect(after).toMatchObject({ source: "core", external_id: null, profile: "guest", status: "active" });
    expect(after?.account_expires).not.toBeNull();
    expect(await liveSessions(ada)).toBe(0);
    expect(
      (
        await sql<{ cn: string }[]>`SELECT g.cn FROM auth.user_groups_v2 ug JOIN auth.groups g ON g.id = ug.group_id
          WHERE ug.user_id = ${ada}::uuid`
      ).map((row) => row.cn),
    ).toEqual(["local:club"]);
    expect(await sql`SELECT 1 FROM auth.user_ipa_data WHERE user_id = ${ada}::uuid`).toHaveLength(0);
    expect(
      await accountSource.changeSource({ direction: "return", externalId: "e-ada", profile: "guest", reason: "administrator" }),
    ).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  /** Accounts of the source that the last applied snapshot, generation 5, left out; one never got an external ID. */
  const leftAccounts = async () => {
    // Observed before the removals and the snapshot, as in a running installation.
    for (const handle of ["ada", "bob", "cyd"])
      expect(await accountSource.upsert({ observedAt: "2020-06-01T00:00:00Z", account: person(`e-${handle}`, handle) })).toMatchObject({
        ok: true,
      });
    for (const externalId of ["e-ada", "e-bob"])
      expect(await accountSource.remove({ externalId, purge: false })).toMatchObject({ ok: true });
    const [legacy] = await sql.begin(async (tx) => {
      await tx`SELECT set_config('cloud.account_source', 'freeipa', true)`;
      return tx<{ id: string }[]>`INSERT INTO auth.users (uid, source, profile, status, display_name)
        VALUES ('dan', 'freeipa', 'guest', 'removed', 'Dan') RETURNING id`;
    });
    // The full snapshot of generation 5 left them out. Its time is ahead of the clock, as after a clock step back, and
    // has microseconds: a settlement compares at that precision.
    const [snapshot] = await sql<{ at: string }[]>`SELECT (date_trunc('second', clock_timestamp() + interval '1 year')
      + interval '123456 microseconds')::text AS at`;
    const at = snapshot!.at;
    await sql`UPDATE auth.users SET status_observed_at = ${at}::timestamptz WHERE source = 'freeipa' AND status = 'removed'`;
    await sql`UPDATE auth.sources SET sync_generation = 5, final_observed_at = ${at}::timestamptz WHERE id = 'freeipa'`;
    const ids = Object.fromEntries(
      (await sql<{ uid: string; id: string }[]>`SELECT uid, id FROM auth.users WHERE source = 'freeipa'`).map((row) => [row.uid, row.id]),
    );
    return { ada: ids.ada!, bob: ids.bob!, cyd: ids.cyd!, dan: legacy!.id };
  };
  const history = async (id: string) =>
    sql<{ reason: string; previous_provider: string; meta: Record<string, unknown> }[]>`SELECT reason, previous_provider, meta
      FROM auth.deleted_accounts WHERE deleted_user_id = ${id}::uuid`;

  test("removed accounts are listed by account ID, also one without an entry, and settle by the source's rule", async () => {
    const left = await leftAccounts();
    const listed = await accountSource.removed();
    expect(listed.ok && listed.data.next).toBeNull();
    const byAccount = (a: SourceRemovedAccount, b: SourceRemovedAccount) => a.account.localeCompare(b.account);
    const expected: SourceRemovedAccount[] = [
      { account: left.ada, externalId: "e-ada", handle: "ada", profile: "user" },
      { account: left.bob, externalId: "e-bob", handle: "bob", profile: "user" },
      { account: left.dan, externalId: null, handle: "dan", profile: "guest" },
    ];
    expect(listed.ok && listed.data.accounts.toSorted(byAccount)).toEqual(expected.toSorted(byAccount));
    const settle = (account: string, extra: Record<string, unknown> = {}) =>
      accountSource.settle({ action: "return", account, generation: 5, reason: "out_of_scope", profile: "guest", ...extra });

    // Cyd is in the source, and a settlement for an older snapshot is stale: neither changes anything.
    expect(await settle(left.cyd)).toMatchObject({ ok: false, error: { code: "account_conflict", status: 409 } });
    expect(await settle(left.ada, { generation: 4 })).toMatchObject({ ok: false, error: { code: "stale_generation" } });
    expect(await state(left.cyd)).toMatchObject({ source: "freeipa", status: "active" });

    // A Core account holds Bob's email: he stays removed, and no history is written.
    const bobby = await coreAccount("bobby");
    await sql`UPDATE auth.users SET mail = 'bob@example.test' WHERE id = ${bobby}::uuid`;
    expect(await settle(left.bob)).toMatchObject({ ok: false, error: { code: "email_taken", status: 409 } });
    expect(await state(left.bob)).toMatchObject({ source: "freeipa", status: "removed" });
    expect(await history(left.bob)).toEqual([]);

    expect(await settle(left.ada, { reason: "expired" })).toEqual({ ok: true, data: { settled: true } });
    expect(await state(left.ada)).toMatchObject({ source: "core", external_id: null, profile: "guest", status: "active" });
    expect(await history(left.ada)).toEqual([
      expect.objectContaining({
        reason: "ipa_expired_demoted",
        previous_provider: "ipa",
        meta: expect.objectContaining({ targetProfile: "guest" }),
      }),
    ]);
    expect(await settle(left.dan, { profile: "user" })).toMatchObject({ ok: true });
    expect(await state(left.dan)).toMatchObject({ source: "core", profile: "user" });

    expect(await accountSource.settle({ action: "purge", account: left.bob, generation: 5, reason: "out_of_scope" })).toEqual({
      ok: true,
      data: { settled: true },
    });
    expect(await sql`SELECT 1 FROM auth.users WHERE id = ${left.bob}::uuid`).toHaveLength(0);
    expect(await history(left.bob)).toEqual([expect.objectContaining({ reason: "sync_out_of_scope_deleted" })]);
    expect(await accountSource.removed()).toEqual({ ok: true, data: { accounts: [], next: null } });
  });

  test("a settlement waits for a snapshot under way and is then stale", async () => {
    const left = await leftAccounts();
    const result = await racedBy(
      (tx) => tx`UPDATE auth.sources SET sync_generation = 6 WHERE id = 'freeipa'`,
      () => accountSource.settle({ action: "purge", account: left.ada, generation: 5, reason: "out_of_scope" }),
    );
    expect(result).toMatchObject({ ok: false, error: { code: "stale_generation" } });
    expect(await state(left.ada)).toMatchObject({ source: "freeipa", status: "removed" });
  });

  test("a lock reported after the full snapshot keeps the account until the next full snapshot", async () => {
    const left = await leftAccounts();
    // An older read that saw the lock commits only now: the account stays removed, and its lock is recorded after the
    // snapshot even though the clock is behind that snapshot.
    expect(
      await accountSource.upsert({ observedAt: "2020-01-01T00:00:00Z", account: person("e-ada", "ada", { locked: true }) }),
    ).toMatchObject({ ok: true });
    for (const settlement of [{ action: "return", profile: "guest" }, { action: "purge" }] as const)
      expect(await accountSource.settle({ ...settlement, account: left.ada, generation: 5, reason: "out_of_scope" })).toMatchObject({
        ok: false,
        error: { code: "account_conflict" },
      });
    expect(await state(left.ada)).toMatchObject({ source: "freeipa", status: "removed" });
    expect(await history(left.ada)).toEqual([]);
    // The next full snapshot saw the directory after the lock and decides.
    await sql`UPDATE auth.sources SET sync_generation = 6, final_observed_at = clock_timestamp() + interval '2 years' WHERE id = 'freeipa'`;
    expect(await accountSource.settle({ action: "purge", account: left.ada, generation: 6, reason: "out_of_scope" })).toMatchObject({
      ok: true,
    });
  });

  test("a lock or removal after repeated full snapshots stays newer than them, also with the clock behind them", async () => {
    await settings.set("freeipa.sync_guard.max_user_change_percent", 100);
    const fullSnapshot = async (accounts: SourceAccount[]) => {
      const status = await accountSource.status();
      if (!status.ok || !status.data.next) throw new Error("Core issued no snapshot time");
      const synced = await accountSource.sync({ ...status.data.next, final: true, accounts, groups: [], memberships: [], knownNames: [] });
      expect(synced).toMatchObject({ ok: true });
      return status.data.next.generation;
    };
    // Snapshot times ahead of the clock, as after the clock stepped back.
    await sql`UPDATE auth.sources SET reserved_observed_at = clock_timestamp() + interval '1 year' WHERE id = 'freeipa'`;
    const [ada, bob, cyd] = ["ada", "bob", "cyd"].map((handle) => person(`e-${handle}`, handle));
    await fullSnapshot([ada!, bob!, cyd!]);
    // Ada and Bob leave, and the next full snapshot leaves them out again.
    await fullSnapshot([cyd!]);
    const generation = await fullSnapshot([cyd!]);
    expect((await sql`SELECT final_observed_at > clock_timestamp() AS ahead FROM auth.sources WHERE id = 'freeipa'`)[0]).toEqual({
      ahead: true,
    });
    // An older read that saw Ada locked commits now; the source itself ends Bob's sign-in.
    expect(await accountSource.upsert({ observedAt: "2020-01-01T00:00:00Z", account: { ...ada!, locked: true } })).toMatchObject({
      ok: true,
    });
    expect(await accountSource.remove({ externalId: "e-bob", purge: false })).toMatchObject({ ok: true });
    const ids = await sql<{ id: string }[]>`SELECT id FROM auth.users WHERE external_id IN ('e-ada', 'e-bob') AND status = 'removed'`;
    expect(ids).toHaveLength(2);
    for (const { id } of ids)
      for (const settlement of [{ action: "return", profile: "guest" }, { action: "purge" }] as const)
        expect(await accountSource.settle({ ...settlement, account: id, generation, reason: "out_of_scope" })).toMatchObject({
          ok: false,
          error: { code: "account_conflict" },
        });
    // The next full snapshot comes after both and decides.
    const next = await fullSnapshot([cyd!]);
    for (const { id } of ids)
      expect(await accountSource.settle({ action: "purge", account: id, generation: next, reason: "out_of_scope" })).toMatchObject({
        ok: true,
      });
  });

  test("the removed list pages by account ID, so accounts that wait never hide later ones", async () => {
    await sql.begin(async (tx) => {
      await tx`SELECT set_config('cloud.account_source', 'freeipa', true)`;
      await tx`INSERT INTO auth.users (uid, source, profile, status, display_name, external_id)
        SELECT 'held' || n, 'freeipa', 'user', 'removed', 'Held', 'e-held' || n FROM generate_series(1, 2001) n`;
    });
    const first = await accountSource.removed();
    if (!first.ok) throw new Error(first.error.code);
    expect(first.data.accounts).toHaveLength(2000);
    expect(first.data.next).toBe(first.data.accounts[1999]!.account);
    const second = await accountSource.removed({ after: first.data.next });
    expect(second.ok && second.data).toEqual({ accounts: [expect.objectContaining({ profile: "user" })], next: null });
    expect(second.ok && second.data.accounts[0]!.account > first.data.next!).toBe(true);
  });

  test("a source that does not own its accounts changes none", async () => {
    const ada = await coreAccount("ada");
    const ticket = await ticketFor(ada);
    await switchSourceOwner("freeipa", false);
    expect(await takeover(ticket, person("e-ada", "ada"))).toMatchObject({ ok: false, error: { code: "account_source_not_owner" } });
    expect(
      await accountSource.changeSource({ direction: "return", externalId: "e-ada", profile: "guest", reason: "administrator" }),
    ).toMatchObject({ ok: false, error: { code: "account_source_not_owner" } });
    expect(await state(ada)).toMatchObject({ source: "core" });
  });

  test("issuing waits for a sign-out everywhere that is under way, and then refuses", async () => {
    const ada = await coreAccount("ada");
    const signIn = await createTestBrowserSignIn(ada);
    const signOut = (account: string) => (tx: SQL) => tx`UPDATE auth.users SET auth_epoch = auth_epoch + 1 WHERE id = ${account}::uuid`;
    expect(await racedBy(signOut(ada), () => accountSource.ticketForRequest(signIn, { request: "r-1" }))).toMatchObject({
      ok: false,
      error: { code: "reauthenticate" },
    });

    const admin = await createTestBrowserSignIn(administrator);
    expect(
      await racedBy(signOut(administrator), () =>
        accountSourceTickets.issueForAdministrator({ signIn: admin, account: ada, source: "freeipa" }),
      ),
    ).toMatchObject({ ok: false, error: { code: "reauthenticate" } });
    expect(await sql`SELECT 1 FROM auth.source_change_tickets`).toHaveLength(0);
  });

  test("a takeover waits for an administrator change that is under way, and the withdrawn administrator's ticket ends", async () => {
    const ada = await coreAccount("ada");
    const ticket = await ticketFor(ada);
    const withdraw = async (tx: SQL) => {
      await lockAdmins(tx);
      await tx`UPDATE auth.users SET admin = false WHERE id = ${administrator}::uuid`;
    };
    expect(await racedBy(withdraw, () => takeover(ticket, person("e-ada", "ada")))).toMatchObject({
      ok: false,
      error: { code: "ticket_invalid" },
    });
    expect(await state(ada)).toMatchObject({ source: "core", external_id: null });
  });

  test("two takeovers with one ticket at the same time: one moves the account, the other is refused", async () => {
    const ada = await coreAccount("ada");
    const ticket = await ticketFor(ada);
    const holdTicket = (tx: SQL) => tx`SELECT 1 FROM auth.source_change_tickets WHERE id = ${ticket}::uuid FOR UPDATE`;
    const results = await racedBy(
      holdTicket,
      () => Promise.all([takeover(ticket, person("e-ada", "ada")), takeover(ticket, person("e-ada", "ada"))]),
      2,
    );
    expect(results.filter((result) => result.ok)).toEqual([{ ok: true, data: { accountId: ada } }]);
    expect(results.filter((result) => !result.ok)).toMatchObject([{ ok: false, error: { code: "ticket_invalid" } }]);
    expect(await sql`SELECT 1 FROM audit.events WHERE action = 'accounts.source.changed'`).toHaveLength(1);
    expect(await state(ada)).toMatchObject({ source: "freeipa", external_id: "e-ada" });
  });

  /** A transaction that holds what `hold` locked until `release`; `pid` is its server process. */
  const holding = async (hold: (tx: SQL) => Promise<unknown>) => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = () => {};
    const ready = new Promise<void>((resolve) => {
      held = resolve;
    });
    let pid = 0;
    const done = sql.begin(async (tx) => {
      pid = (await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid;
      await hold(tx);
      held();
      await gate;
    });
    await Promise.race([ready, done]);
    return { pid, release, done };
  };
  /** The server process of the next statement that waits for a lock, other than `known`, and whether `by` holds it up. */
  const nextWaiter = async (known: number[], by: number, call: { done?: unknown }) => {
    for (let attempt = 0; attempt < 400; attempt++) {
      if (call.done) throw new Error(`the call finished without waiting: ${JSON.stringify(call.done)}`);
      const [row] = await sql<{ pid: number; held_by: boolean; wait_event: string }[]>`
        SELECT pid, ${by}::int = ANY(pg_blocking_pids(pid)) AS held_by, wait_event FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND cardinality(pg_blocking_pids(pid)) > 0
          AND NOT (pid::text = ANY(${sql.array(known.map(String), "text")}))
        LIMIT 1`;
      if (row) return row;
      await Bun.sleep(25);
    }
    throw new Error("no statement waits for a lock");
  };
  /**
   * Starts the takeover first and waits until it waits for the held ticket, then starts `competing` and checks that it
   * waits for the takeover, not for the ticket: the takeover holds its accounts before the ticket. A competitor that
   * takes Core's administrator lock waits on it: the takeover holds it for its administrator step.
   */
  const takeoverAgainst = async <T>(
    ticket: string,
    entry: SourceAccount,
    competing: () => Promise<T>,
    waitsFor: "row" | "administrators" = "row",
  ) => {
    const held = await holding((tx) => tx`SELECT 1 FROM auth.source_change_tickets WHERE id = ${ticket}::uuid FOR UPDATE`);
    const started: Promise<unknown>[] = [];
    try {
      const first: { done?: unknown } = {};
      const moving = takeover(ticket, entry).then((result) => (first.done = result));
      started.push(moving);
      const mover = await nextWaiter([], held.pid, first);
      expect(mover.held_by).toBe(true);
      const second: { done?: unknown } = {};
      const other = competing().then((result) => (second.done = result));
      started.push(other);
      expect(await nextWaiter([mover.pid], mover.pid, second)).toMatchObject({
        held_by: true,
        wait_event: waitsFor === "row" ? expect.not.stringMatching(/^advisory$/) : "advisory",
      });
      held.release();
      return await Promise.all([moving, other]);
    } finally {
      // A failed assertion still ends the held transaction and every started call, so later tests start clean.
      held.release();
      await held.done.catch(() => undefined);
      await Promise.allSettled(started);
    }
  };
  /** An administrator who is an account of the source, so the source may purge them. */
  const sourceAdministrator = async () => {
    await sql`UPDATE auth.sources SET may_set_admin = true WHERE id = 'freeipa'`;
    expect(
      await accountSource.upsert({
        observedAt: "2030-01-01T00:00:00Z",
        account: person("e-root", "root.ipa", { admin: true }),
        groups: [],
      }),
    ).toMatchObject({ ok: true });
    return (await sql<{ id: string }[]>`SELECT id FROM auth.users WHERE uid = 'root.ipa'`)[0]!.id;
  };

  test("a new ticket for an account waits for its takeover under way, and is refused after it", async () => {
    for (const issuer of ["person", "administrator"] as const) {
      const ada = await coreAccount(`ada.${issuer}`);
      const ticket = await ticketFor(ada);
      const signIn = await createTestBrowserSignIn(issuer === "person" ? ada : administrator);
      const [moved, issued] = await takeoverAgainst(
        ticket,
        person(`e-${issuer}`, `ada.${issuer}`),
        () =>
          issuer === "person"
            ? accountSource.ticketForRequest(signIn, { request: "r-1" })
            : accountSourceTickets.issueForAdministrator({ signIn, account: ada, source: "freeipa" }),
        issuer === "person" ? "row" : "administrators",
      );
      expect(moved).toEqual({ ok: true, data: { accountId: ada } });
      expect(issued).toMatchObject({ ok: false, error: { code: issuer === "person" ? "reauthenticate" : "ticket_invalid" } });
    }
  });

  test("the source's purge of the confirming administrator waits for a takeover under way", async () => {
    administrator = await sourceAdministrator();
    const ada = await coreAccount("ada");
    const ticket = await ticketFor(ada);
    const [moved, purged] = await takeoverAgainst(
      ticket,
      person("e-ada", "ada"),
      () => accountSource.remove({ externalId: "e-root", purge: true }),
      "administrators",
    );
    expect(moved).toEqual({ ok: true, data: { accountId: ada } });
    expect(purged).toEqual({ ok: true, data: { removed: true } });
    expect(await state(ada)).toMatchObject({ source: "freeipa", external_id: "e-ada" });
  });

  test("a takeover whose entry matches another account of the source holds it first, so a full sync waits and the takeover conflicts", async () => {
    administrator = await sourceAdministrator();
    // The other account sorts before the administrator, as in the order a full sync locks them.
    await sql.begin(async (tx) => {
      await tx`SELECT set_config('cloud.account_source', 'freeipa', true)`;
      await tx`INSERT INTO auth.users (id, uid, source, external_id, profile, mail, display_name)
        VALUES ('00000000-0000-4000-8000-000000000001', 'cleo', 'freeipa', 'e-cleo', 'user', 'cleo@example.test', 'cleo')`;
    });
    const ada = await coreAccount("ada");
    const ticket = await ticketFor(ada);
    const [moved, synced] = await takeoverAgainst(ticket, person("e-cleo", "ada"), () =>
      accountSource.sync({
        generation: 1,
        observedAt: "2030-01-03T00:00:00Z",
        final: true,
        accounts: [person("e-root", "root.ipa", { admin: true }), person("e-cleo", "cleo")],
        groups: [],
        memberships: [],
        knownNames: [],
      }),
    );
    expect(moved).toMatchObject({ ok: false, error: { code: "account_conflict" } });
    expect(synced).toMatchObject({ ok: true });
    expect(await state(ada)).toMatchObject({ source: "core", external_id: null });
  });
  test("a terminal sign-in decision on a device of the account completes while a takeover waits for that device", async () => {
    const ada = await coreAccount("ada");
    const device = crypto.randomUUID();
    await sql`INSERT INTO auth.app_devices (id, issuer, user_id, name, public_key, assisted, enrolled_by)
      VALUES (${device}::uuid, 'http://localhost:3000', ${ada}::uuid, 'Phone', '{}'::jsonb, false, ${ada}::uuid)`;
    const ticket = await ticketFor(ada);
    // A terminal sign-in decision locks the device first and then sets the account on the device authorization.
    let proceed = () => {};
    const decided = new Promise<void>((resolve) => {
      proceed = resolve;
    });
    let held = () => {};
    const holdingDevice = new Promise<void>((resolve) => {
      held = resolve;
    });
    let pid = 0;
    const decision = sql.begin(async (tx) => {
      pid = (await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid;
      await tx`SELECT 1 FROM auth.app_devices WHERE id = ${device}::uuid FOR UPDATE`;
      held();
      await decided;
      // What the foreign key check of `oauth.device_authorizations.user_id` takes on the account.
      await tx`SELECT 1 FROM auth.users WHERE id = ${ada}::uuid FOR KEY SHARE`;
    });
    await Promise.race([holdingDevice, decision]);
    const first: { done?: unknown } = {};
    const moving = takeover(ticket, person("e-ada", "ada")).then((result) => (first.done = result));
    try {
      // The takeover holds the account and waits for the device it signs out.
      expect(await nextWaiter([], pid, first)).toMatchObject({ held_by: true });
    } finally {
      proceed();
      await Promise.allSettled([decision, moving]);
    }
    await decision;
    expect(await moving).toEqual({ ok: true, data: { accountId: ada } });
    expect(await sql`SELECT 1 FROM auth.app_devices WHERE id = ${device}::uuid AND revoked_at IS NOT NULL`).toHaveLength(1);
  });

  test("the entry's email decides a takeover: a free one moves the account, one in use by the source conflicts", async () => {
    expect(
      await accountSource.upsert({
        observedAt: "2030-01-01T00:00:00Z",
        account: person("e-bea", "bea", { email: "ada@example.test" }),
        groups: [],
      }),
    ).toMatchObject({ ok: true });
    const ada = await coreAccount("ada");
    const ticket = await ticketFor(ada);
    expect(await takeover(ticket, person("e-ada", "ada", { email: "ada@example.test" }))).toMatchObject({
      ok: false,
      error: { code: "account_conflict" },
    });
    expect(await takeover(ticket, person("e-ada", "ada", { email: "ada.new@example.test" }))).toEqual({
      ok: true,
      data: { accountId: ada },
    });
  });
  test("an entry bound to the confirming administrator while the takeover waits for its lock conflicts; the ticket stays", async () => {
    administrator = await sourceAdministrator();
    await sql.begin(async (tx) => {
      await tx`SELECT set_config('cloud.account_source', 'freeipa', true)`;
      await tx`UPDATE auth.users SET external_id = NULL WHERE id = ${administrator}::uuid`;
    });
    const ada = await coreAccount("ada");
    const ticket = await ticketFor(ada);
    // A newer observation of the source binds the administrator to the entry; it commits while the takeover waits.
    const held = await holding(async (tx) => {
      await tx`SELECT set_config('cloud.account_source', 'freeipa', true)`;
      await tx`UPDATE auth.users SET external_id = 'e-ada', source_observed_at = '2031-01-01T00:00:00Z'
        WHERE id = ${administrator}::uuid`;
    });
    const first: { done?: unknown } = {};
    const moving = takeover(ticket, person("e-ada", "ada", { email: null })).then((result) => (first.done = result));
    try {
      expect(await nextWaiter([], held.pid, first)).toMatchObject({ held_by: true });
    } finally {
      held.release();
      await held.done.catch(() => undefined);
      await Promise.allSettled([moving]);
    }
    expect(await moving).toMatchObject({ ok: false, error: { code: "account_conflict" } });
    expect(await state(ada)).toMatchObject({ source: "core", external_id: null });
    expect(await sql`SELECT 1 FROM auth.source_change_tickets WHERE id = ${ticket}::uuid`).toHaveLength(1);
  });
});
