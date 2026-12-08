import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { SQL } from "bun";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { bindProcessApplicationId } from "../../_internal/process-identity";
import type { SourceAccount, SourceGroup, SourceMembership } from "../../contracts/account-source";
import { sql } from "../../runtime/clients";
import { lockAdmins } from "../accounts/admin-guard";
import * as settings from "../settings";
import { accountSource, switchTicketId } from ".";
import { SourceBusy, switchSourceOwner, switchSourceOwnerIn } from "./owner";
import { TAKEOVER_MAX_ACCOUNTS } from "./takeover-budget";

type Snapshot = { accounts: SourceAccount[]; groups: SourceGroup[]; memberships: SourceMembership[] };

suiteFor("database", "valkey")("account source takeover", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let administrator = "";
  const person = (n: number, extra: Partial<SourceAccount> = {}): SourceAccount => ({
    externalId: `e-${n}`,
    handle: `person${n}`,
    profile: "user",
    givenName: `P${n}`,
    familyName: "Example",
    displayName: `P${n} Example`,
    email: `person${n}@example.test`,
    expiresAt: null,
    locked: false,
    admin: false,
    ...extra,
  });
  const group = (n: number): SourceGroup => ({ externalId: `g-${n}`, handle: `group${n}`, label: null, description: null });
  const people = (count: number) => Array.from({ length: count }, (_, n) => person(n));
  const knownNames = (snapshot: Snapshot) => [...snapshot.accounts.map((a) => a.handle), ...snapshot.groups.map((g) => g.handle)];

  /** What Core's own directory sync wrote before the switch release: the source applies it once, then Core owns it again. */
  const seed = async (snapshot: Snapshot) => {
    await switchSourceOwner("freeipa", true);
    const status = await accountSource.status();
    if (!status.ok || !status.data.next) throw new Error("no reservation");
    expect(await accountSource.sync({ ...status.data.next, final: true, ...snapshot, knownNames: knownNames(snapshot) })).toMatchObject({
      ok: true,
    });
    await switchSourceOwner("freeipa", false);
  };
  const fingerprintOf = async (snapshot: Snapshot) => {
    const preview = await accountSource.preview(snapshot);
    if (!preview.ok) throw new Error(`preview refused: ${preview.error.code}`);
    return preview.data.fingerprint;
  };
  /** A ticket as Core's confirmation page issues it: only its SHA-256 is stored. */
  const ticketFor = async (fingerprint: string) => {
    const token = crypto.randomUUID() + crypto.randomUUID();
    await sql`INSERT INTO auth.source_switch_tickets (id, source, issued_by, auth_epoch, fingerprint, expires_at)
      SELECT ${switchTicketId(token)}, 'freeipa', id, auth_epoch, ${fingerprint}, now() + interval '15 minutes'
      FROM auth.users WHERE id = ${administrator}::uuid
      ON CONFLICT (source) DO UPDATE SET id = EXCLUDED.id, fingerprint = EXCLUDED.fingerprint, expires_at = EXCLUDED.expires_at`;
    return token;
  };
  const ticketKept = async (token: string) =>
    (await sql`SELECT 1 FROM auth.source_switch_tickets WHERE id = ${switchTicketId(token)}`).length > 0;
  const attempt = async (snapshot: Snapshot, ticket: string) => {
    const reserved = await accountSource.reserveTakeover();
    if (!reserved.ok) throw new Error(`reservation refused: ${reserved.error.code}`);
    if (reserved.data.switched) throw new Error("already switched");
    return accountSource.takeOverSource(
      {
        generation: reserved.data.generation,
        observedAt: reserved.data.observedAt,
        ...snapshot,
        knownNames: knownNames(snapshot),
        ticket,
      },
      administrator,
    );
  };
  /** A Core administrator, who confirms takeovers. */
  const addAdministrator = async () => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, source, profile, admin, mail, display_name)
      VALUES ('root', 'core', 'user', true, 'root@example.test', 'Root') RETURNING id`;
    if (!row) throw new Error("no administrator");
    return row.id;
  };
  const owned = async () => (await sql<{ app_owned: boolean }[]>`SELECT app_owned FROM auth.sources WHERE id = 'freeipa'`)[0]?.app_owned;
  const audits = async (outcome: string) =>
    (await sql`SELECT 1 FROM audit.events WHERE action = 'accounts.source.switch' AND outcome = ${outcome}`).length;
  /** Holds `work`'s locks in an open transaction until the returned release. */
  const hold = async (work: (tx: SQL) => Promise<unknown>) => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = () => {};
    const holding = new Promise<void>((resolve) => {
      held = resolve;
    });
    const done = sql.begin(async (tx) => {
      await work(tx);
      held();
      await gate;
    });
    await holding;
    return async () => {
      release();
      await done;
    };
  };

  beforeAll(async () => {
    database = await useMigratedDatabase("account_source_takeover");
    await settings.set("app.url", "http://localhost:3000");
    await settings.set("freeipa.sync_guard.max_user_change_percent", 100);
    await settings.set("freeipa.sync_guard.max_group_deletion_percent", 100);
    bindProcessApplicationId("freeipa", ["accounts:source"]);
  });
  beforeEach(async () => {
    await switchSourceOwner("freeipa", false);
    await sql`TRUNCATE auth.users, auth.groups, auth.source_switch_tickets CASCADE`.simple();
    await sql`DELETE FROM audit.events WHERE action = 'accounts.source.switch'`;
    administrator = await addAdministrator();
  });
  afterAll(async () => {
    await database?.drop();
  });

  test("a takeover makes the application the owner and applies its snapshot in one transaction", async () => {
    const snapshot: Snapshot = { accounts: people(3), groups: [group(1)], memberships: [{ group: "g-1", account: "e-0" }] };
    await seed(snapshot);
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    const taken = await attempt(snapshot, ticket);
    expect(taken).toMatchObject({ ok: true, data: { outcome: "switched", result: { conflicts: [], accounts: { skipped: 0 } } } });
    expect(await owned()).toBe(true);
    expect(await ticketKept(ticket)).toBe(false);
    expect(await audits("allowed")).toBe(1);
    // Done once: a restart without the ticket learns it from Core.
    expect(await accountSource.reserveTakeover()).toEqual({ ok: true, data: { switched: true } });
    expect(
      await accountSource.takeOverSource({ generation: 1, observedAt: new Date().toISOString(), ...snapshot, knownNames: [], ticket }),
    ).toEqual({ ok: true, data: { outcome: "already_switched" } });
  });

  test("a snapshot above the limit refuses before it locks anything and keeps the ticket", async () => {
    const snapshot: Snapshot = { accounts: people(TAKEOVER_MAX_ACCOUNTS + 1), groups: [], memberships: [] };
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    // Core's administrator lock held: an attempt that locked anything would wait for it.
    const release = await hold((tx) => lockAdmins(tx));
    try {
      const started = performance.now();
      const taken = await attempt(snapshot, ticket);
      const waited = await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      expect({ taken, waited: waited.length }).toMatchObject({
        taken: {
          ok: false,
          error: {
            code: "too_large_for_one_attempt",
            status: 409,
            size: { accounts: TAKEOVER_MAX_ACCOUNTS + 1, maxAccounts: TAKEOVER_MAX_ACCOUNTS },
          },
        },
        waited: 0,
      });
      expect(performance.now() - started).toBeLessThan(5_000);
    } finally {
      await release();
    }
    expect(await ticketKept(ticket)).toBe(true);
    expect(await owned()).toBe(false);
    expect(await audits("denied")).toBe(0);
  }, 60_000);

  test("a snapshot at the limit runs through", async () => {
    const snapshot: Snapshot = { accounts: people(TAKEOVER_MAX_ACCOUNTS), groups: [], memberships: [] };
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    expect(await attempt(snapshot, ticket)).toMatchObject({ ok: true, data: { outcome: "switched" } });
    expect((await sql`SELECT count(*)::int AS n FROM auth.users WHERE source = 'freeipa'`)[0]?.n).toBe(TAKEOVER_MAX_ACCOUNTS);
  }, 180_000);

  test("a difference an account changed after the read is passing; the next read succeeds with the same ticket", async () => {
    const snapshot: Snapshot = { accounts: [person(0, { admin: true }), person(1)], groups: [], memberships: [] };
    await seed(snapshot);
    await sql`UPDATE auth.users SET is_admin = true WHERE source = 'freeipa' AND external_id = 'e-0'`;
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    const reserved = await accountSource.reserveTakeover();
    if (!reserved.ok || reserved.data.switched) throw new Error("no reservation");
    // Core locks the administrator after the reservation, as a sign-in that sees the directory's lock does.
    await sql`UPDATE auth.users SET status = 'locked', status_observed_at = clock_timestamp() WHERE external_id = 'e-0'`;
    const first = await accountSource.takeOverSource({
      generation: reserved.data.generation,
      observedAt: reserved.data.observedAt,
      ...snapshot,
      knownNames: knownNames(snapshot),
      ticket,
    });
    expect(first).toMatchObject({ ok: false, error: { code: "changed_after_read", status: 409 } });
    expect(await ticketKept(ticket)).toBe(true);
    expect(await owned()).toBe(false);
    // The next read of the directory carries the lock.
    const reread: Snapshot = { ...snapshot, accounts: [person(0, { admin: true, locked: true }), person(1)] };
    expect(await attempt(reread, ticket)).toMatchObject({ ok: true, data: { outcome: "switched" } });
  });

  test("a difference without a newer account is final: the ticket is used up and the refusal recorded", async () => {
    const seeded: Snapshot = { accounts: people(2), groups: [group(1)], memberships: [{ group: "g-1", account: "e-0" }] };
    await seed(seeded);
    const snapshot: Snapshot = { ...seeded, memberships: [] };
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    expect(await attempt(snapshot, ticket)).toMatchObject({ ok: false, error: { code: "account_conflict", status: 409 } });
    expect(await ticketKept(ticket)).toBe(false);
    expect(await owned()).toBe(false);
    expect(await audits("denied")).toBe(1);
  });

  test("a preview the administrator did not confirm is final", async () => {
    const snapshot: Snapshot = { accounts: people(2), groups: [], memberships: [] };
    await seed(snapshot);
    const ticket = await ticketFor("0".repeat(64));
    expect(await attempt(snapshot, ticket)).toMatchObject({ ok: false, error: { code: "ticket_invalid" } });
    expect(await ticketKept(ticket)).toBe(false);
    expect(await owned()).toBe(false);
  });

  test("a ticket whose administrator signed out everywhere is final", async () => {
    const snapshot: Snapshot = { accounts: people(1), groups: [], memberships: [] };
    await seed(snapshot);
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    await sql`UPDATE auth.users SET auth_epoch = auth_epoch + 1 WHERE id = ${administrator}::uuid`;
    expect(await attempt(snapshot, ticket)).toMatchObject({ ok: false, error: { code: "ticket_invalid" } });
    expect(await owned()).toBe(false);
  });

  test("a writer that holds the source is passing: the attempt ends with its budget and keeps the ticket", async () => {
    const snapshot: Snapshot = { accounts: people(1), groups: [], memberships: [] };
    await seed(snapshot);
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    const release = await hold((tx) => tx`SELECT auth.account_source_owned('freeipa')`);
    try {
      expect(await attempt(snapshot, ticket)).toMatchObject({ ok: false, error: { code: "account_source_unavailable", status: 503 } });
    } finally {
      await release();
    }
    expect(await ticketKept(ticket)).toBe(true);
    expect(await attempt(snapshot, ticket)).toMatchObject({ ok: true, data: { outcome: "switched" } });
  }, 60_000);

  test("giving the source back waits for its writers for a call's budget and tells whether it changed", async () => {
    await switchSourceOwner("freeipa", true);
    const release = await hold((tx) => tx`SELECT auth.account_source_owned('freeipa')`);
    try {
      await expect(sql.begin((tx) => switchSourceOwnerIn(tx, "freeipa"))).rejects.toBeInstanceOf(SourceBusy);
    } finally {
      await release();
    }
    expect(await sql.begin((tx) => switchSourceOwnerIn(tx, "freeipa"))).toBe(true);
    expect(await sql.begin((tx) => switchSourceOwnerIn(tx, "freeipa"))).toBe(false);
  }, 30_000);

  test("statements of an attempt grow by a fixed count per account", async () => {
    const counts: number[] = [];
    for (const size of [1, 2, 3]) {
      await switchSourceOwner("freeipa", false);
      await sql`TRUNCATE auth.users, auth.groups, auth.source_switch_tickets CASCADE`.simple();
      administrator = await addAdministrator();
      const snapshot: Snapshot = { accounts: people(size), groups: [], memberships: [] };
      await seed(snapshot);
      const ticket = await ticketFor(await fingerprintOf(snapshot));
      const reserved = await accountSource.reserveTakeover();
      if (!reserved.ok || reserved.data.switched) throw new Error("no reservation");
      const { generation, observedAt } = reserved.data;
      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => {
          expect(
            await accountSource.takeOverSource({
              generation,
              observedAt,
              ...snapshot,
              knownNames: knownNames(snapshot),
              ticket,
            }),
          ).toMatchObject({ ok: true, data: { outcome: "switched" } });
        });
        counts.push(statements.length);
      } finally {
        await meter.close();
      }
    }
    // Pinned: each account writes on its own (#6063), so an attempt costs 146 + 16 per account statements.
    const perAccount = counts[1]! - counts[0]!;
    expect({ perAccount, linear: counts[2]! - counts[1]!, base: counts[0]! - perAccount }).toEqual({
      perAccount: 16,
      linear: 16,
      base: 146,
    });
  }, 60_000);
});
