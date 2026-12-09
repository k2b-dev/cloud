import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import type { SQL } from "bun";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { bindProcessApplicationId } from "../../_internal/process-identity";
import type { SourceAccount, SourceGroup, SourceMembership, SourceTakeoverStarter } from "../../contracts/account-source";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import { lockAdmins, lockAdminsShared } from "../accounts/admin-guard";
import { accountsAppService } from "../accounts/app";
import { accountIdentities } from "../accounts/identities";
import type { AccountsNotificationSender } from "../accounts/notification-sender";
import { audit } from "../audit";
import { flushLogWrites } from "../logging";
import { buildProjectedUser } from "../session/user";
import * as settings from "../settings";
import { accountSource, SOURCE_CALL_BUDGET_MS, switchTicketId } from ".";
import { SourceBusy, switchSourceOwner, switchSourceOwnerIn } from "./owner";
import { codePolicyReads } from "./preview";
import { TAKEOVER_MAX_ACCOUNTS, TAKEOVER_MAX_BUDGET_MS, takeoverSize } from "./takeover-budget";

type Snapshot = { accounts: SourceAccount[]; groups: SourceGroup[]; memberships: SourceMembership[] };

/** Statements of one attempt: pinned, so a change that adds per-row work shows here first (#6063). */
const STATEMENTS = { base: 170, perAccount: 16, firstGroup: 6, perGroup: 6 };

/** The tables Core's code policy and access reads join; their statistics decide the plans of a check. */
const membershipTables = ["auth.users", "auth.groups", "auth.user_groups_v2", "auth.ipa_user_effective_groups"];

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
  const groups = (count: number) => Array.from({ length: count }, (_, n) => group(n));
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
  const starter = (): SourceTakeoverStarter => ({ userId: administrator, serviceAccountId: null });
  const attempt = async (snapshot: Snapshot, ticket: string, startedBy: SourceTakeoverStarter = starter()) => {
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
      startedBy,
    );
  };
  /** A Core administrator, who confirms takeovers. */
  const addAdministrator = async () => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, source, profile, admin, mail, display_name)
      VALUES ('root', 'core', 'user', true, 'root@example.test', 'Root') RETURNING id`;
    if (!row) throw new Error("no administrator");
    return row.id;
  };
  const reset = async () => {
    await switchSourceOwner("freeipa", false);
    await sql`TRUNCATE auth.users, auth.groups, auth.source_switch_tickets CASCADE`.simple();
    administrator = await addAdministrator();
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
  /** Backends of this database that wait for a lock, other than this query's. */
  const lockWaiters = async () =>
    (
      await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`
    )[0]?.n ?? 0;
  /** Connections of this database that run or wait in a transaction, other than this query's. */
  const busyConnections = async () =>
    (
      await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND state <> 'idle' AND pid <> pg_backend_pid()`
    )[0]?.n ?? 0;
  const until = async (check: () => Promise<boolean>) => {
    for (let round = 0; round < 200; round++) {
      if (await check()) return;
      await Bun.sleep(25);
    }
    throw new Error("the condition did not hold within 5 s");
  };
  /** The statements one attempt for `snapshot` sends, after Core's sync wrote the same snapshot. */
  const statementsOf = async (snapshot: Snapshot) => {
    await reset();
    await seed(snapshot);
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    const reserved = await accountSource.reserveTakeover();
    if (!reserved.ok || reserved.data.switched) throw new Error("no reservation");
    const { generation, observedAt } = reserved.data;
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        expect(
          await accountSource.takeOverSource({ generation, observedAt, ...snapshot, knownNames: knownNames(snapshot), ticket }, starter()),
        ).toMatchObject({ ok: true, data: { outcome: "switched" } });
      });
      return statements.length;
    } finally {
      await meter.close();
    }
  };

  beforeAll(async () => {
    database = await useMigratedDatabase("account_source_takeover");
    await settings.set("app.url", "http://localhost:3000");
    await settings.set("freeipa.sync_guard.max_user_change_percent", 100);
    await settings.set("freeipa.sync_guard.max_group_deletion_percent", 100);
    bindProcessApplicationId("freeipa", ["accounts:source"]);
    // Statistics change only by an explicit ANALYZE: the checks below read tables that were never analyzed first.
    for (const table of membershipTables) await sql.unsafe(`ALTER TABLE ${table} SET (autovacuum_enabled = false)`);
  });
  beforeEach(async () => {
    await reset();
    await sql`DELETE FROM audit.events WHERE action = 'accounts.source.switch'`;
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

  test("after a takeover, applications still read the Unix identity of a FreeIPA account and check it live through Core", async () => {
    const snapshot: Snapshot = { accounts: people(1), groups: [], memberships: [] };
    // Core's FreeIPA connection as an installation has it before the takeover. Files checks identities live through it
    // until its network drives move to the application, so the takeover leaves it in place.
    const connection = {
      "freeipa.enable": true,
      "freeipa.url": "fixture.invalid",
      "freeipa.service_user": "fixture",
      "freeipa.service_password": "fixture-only",
      "freeipa.groups.base_sync": ["cloud"],
      "freeipa.groups.base_ipa_realm": ["cloud-users"],
    };
    for (const [key, value] of Object.entries(connection)) await settings.set(key, value);
    const session = spyOn(freeipa.session, "getServiceSession").mockResolvedValue("fixture-session");
    const read = spyOn(freeipa.client, "read").mockResolvedValue({
      result: { result: { uid: ["person1"], uidnumber: [1_284_400_101], gidnumber: [1_284_400_101] } },
      error: null,
      id: 0,
    });
    try {
      await seed(snapshot);
      expect(await attempt(snapshot, await ticketFor(await fingerprintOf(snapshot)))).toMatchObject({ ok: true });
      const kept: Record<string, unknown> = {};
      for (const key of Object.keys(connection)) kept[key] = await settings.get(key);
      expect(kept).toEqual(connection);
      /** One sync of the application that owns the source now, as its own sync job sends it. */
      const syncAsOwner = async (accounts: SourceAccount[], gidNumber: number) => {
        const status = await accountSource.status();
        if (!status.ok || !status.data.next) throw new Error("no reservation");
        const next = {
          accounts,
          groups: [{ ...group(1), gidNumber }],
          memberships: accounts.map((entry) => ({ group: "g-1", account: entry.externalId })),
        };
        expect(await accountSource.sync({ ...status.data.next, final: true, ...next, knownNames: knownNames(next) })).toMatchObject({
          ok: true,
          data: { conflicts: [] },
        });
      };
      const posix = (uidNumber: number, home = `/home/u${uidNumber}`) => ({
        uidNumber,
        primaryGidNumber: uidNumber,
        homeDirectory: home,
        loginShell: "/bin/bash",
      });
      const accountOf = async (externalId: string) => {
        const [row] = await sql<{ id: string }[]>`SELECT id FROM auth.users WHERE source = 'freeipa' AND external_id = ${externalId}`;
        if (!row) throw new Error(`no account ${externalId}`);
        return row.id;
      };
      const identityOf = async (externalId: string) => {
        const page = await accountIdentities.provisioningUsers({ provider: "ipa", id: await accountOf(externalId) });
        return page.items.map((item) => ({ username: item.username, posix: item.posix }));
      };
      await syncAsOwner([person(0, { posix: posix(1_284_400_000) }), person(1, { posix: posix(1_284_400_001) })], 1_284_500_001);
      expect(await identityOf("e-1")).toEqual([
        { username: "person1", posix: { uidNumber: 1_284_400_001, primaryGidNumber: 1_284_400_001 } },
      ]);
      expect(await identityOf("e-0")).toEqual([
        { username: "person0", posix: { uidNumber: 1_284_400_000, primaryGidNumber: 1_284_400_000 } },
      ]);
      // A changed ID in the directory reaches Core with the next sync, for the account and for the group.
      await syncAsOwner([person(0, { posix: posix(1_284_400_000) }), person(1, { posix: posix(1_284_400_101) })], 1_284_500_101);
      expect(await identityOf("e-1")).toEqual([
        { username: "person1", posix: { uidNumber: 1_284_400_101, primaryGidNumber: 1_284_400_101 } },
      ]);
      expect(await sql<{ gid: number }[]>`SELECT gid_number AS gid FROM auth.groups WHERE external_id = 'g-1'`).toEqual([
        { gid: 1_284_500_101 },
      ]);
      // What Files reads for the person who signed in, and its live check against the directory.
      const id = await accountOf("e-1");
      const self = await accountIdentities.self({
        kind: "user",
        user: buildProjectedUser({ id, uid: "person1", provider: "ipa", profile: "user", effective_admin: false }),
      });
      expect(self.user).toEqual({
        id,
        provider: "ipa",
        username: "person1",
        profile: "user",
        posix: { uidNumber: 1_284_400_101, primaryGidNumber: 1_284_400_101 },
      });
      expect(await accountIdentities.provisioningIdentity({ kind: "users", provider: "ipa", name: "person1", identityId: id })).toEqual({
        state: "present",
        identity: { id: null, name: "person1", uidNumber: 1_284_400_101, gidNumber: 1_284_400_101 },
        eligible: true,
      });
      expect(read.mock.calls.map(([call]) => [call.method, call.args])).toEqual([["user_show", ["person1"]]]);
    } finally {
      read.mockRestore();
      session.mockRestore();
      for (const key of Object.keys(connection)) await settings.remove(key);
    }
  });

  test("the audit names a service account only when an agent started the takeover, for a refusal as for a success", async () => {
    const snapshot: Snapshot = { accounts: people(1), groups: [], memberships: [] };
    const audited = () =>
      sql<{ outcome: string; actor: string; kind: string | null; agent: string | null }[]>`SELECT outcome,
          actor_user_id::text AS actor, metadata->>'actorKind' AS kind, metadata->>'serviceAccountId' AS agent
        FROM audit.events WHERE action = 'accounts.source.switch' ORDER BY outcome DESC`;
    await seed(snapshot);
    const agent = crypto.randomUUID();
    const byAgent = { userId: administrator, serviceAccountId: agent };
    expect(await attempt(snapshot, await ticketFor("0".repeat(64)), byAgent)).toMatchObject({
      ok: false,
      error: { code: "ticket_invalid" },
    });
    expect(await attempt(snapshot, await ticketFor(await fingerprintOf(snapshot)), byAgent)).toMatchObject({ ok: true });
    expect(await audited()).toEqual([
      { outcome: "denied", actor: administrator, kind: "service_account", agent },
      { outcome: "allowed", actor: administrator, kind: "service_account", agent },
    ]);
    // A person: the record names no service account, so the audit's service-account view does not list it.
    await reset();
    await sql`DELETE FROM audit.events WHERE action = 'accounts.source.switch'`;
    await seed(snapshot);
    expect(await attempt(snapshot, await ticketFor("0".repeat(64)))).toMatchObject({ ok: false });
    expect(await attempt(snapshot, await ticketFor(await fingerprintOf(snapshot)))).toMatchObject({ ok: true });
    expect(await audited()).toEqual([
      { outcome: "denied", actor: administrator, kind: null, agent: null },
      { outcome: "allowed", actor: administrator, kind: null, agent: null },
    ]);
    expect(
      await sql<
        { hit: number }[]
      >`SELECT 1 AS hit FROM audit.events WHERE action = 'accounts.source.switch' AND metadata ? 'serviceAccountId'`,
    ).toEqual([]);
  });

  test("a snapshot above the limit refuses before it locks anything and keeps the ticket", async () => {
    const snapshot: Snapshot = { accounts: people(TAKEOVER_MAX_ACCOUNTS + 1), groups: [], memberships: [] };
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    // Core's administrator lock held: an attempt that locked anything would wait for it.
    const release = await hold((tx) => lockAdmins(tx));
    try {
      const started = performance.now();
      const taken = await attempt(snapshot, ticket);
      const waited = await lockWaiters();
      expect({ taken, waited }).toMatchObject({
        taken: {
          ok: false,
          error: {
            code: "too_large_for_one_attempt",
            status: 409,
            size: { accounts: TAKEOVER_MAX_ACCOUNTS + 1, groups: 0, maxBudgetMs: 30_000 },
          },
        },
        waited: 0,
      });
      if (!taken.ok) expect(taken.error.size?.budgetMs).toBeGreaterThan(30_000);
      expect(performance.now() - started).toBeLessThan(5_000);
    } finally {
      await release();
    }
    expect(await ticketKept(ticket)).toBe(true);
    expect(await owned()).toBe(false);
    expect(await audits("denied")).toBe(0);
  }, 60_000);

  test("groups count toward the limit: accounts that fit alone do not fit with many groups", async () => {
    const accountsAlone: Snapshot = { accounts: people(500), groups: [], memberships: [] };
    const preview = await accountSource.preview(accountsAlone);
    expect(preview.ok && preview.data.takeover.budgetMs).toBeLessThanOrEqual(30_000);
    const snapshot: Snapshot = { accounts: people(500), groups: groups(1_000), memberships: [] };
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    expect(await attempt(snapshot, ticket)).toMatchObject({
      ok: false,
      error: { code: "too_large_for_one_attempt", size: { accounts: 500, groups: 1_000 } },
    });
    expect(await ticketKept(ticket)).toBe(true);
  }, 60_000);

  test("open account requests in Core refuse a takeover before any lock; nothing changes and the ticket stays", async () => {
    const snapshot: Snapshot = { accounts: people(2), groups: [], memberships: [] };
    await seed(snapshot);
    const [applicant] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, source, profile, mail)
      VALUES ('applicant', 'core', 'guest', 'applicant@example.test') RETURNING id`;
    await sql`INSERT INTO auth.account_requests (user_id, accepted_agb) VALUES (${applicant?.id}::uuid, true)`;
    const preview = await accountSource.preview(snapshot);
    expect(preview.ok && preview.data.pendingRequests).toBe(1);
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    const accounts = async () => sql<{ uid: string; source: string }[]>`SELECT uid, source FROM auth.users ORDER BY uid`;
    const before = await accounts();
    const release = await hold((tx) => lockAdmins(tx));
    try {
      expect(await attempt(snapshot, ticket)).toMatchObject({
        ok: false,
        error: { code: "pending_requests", status: 409, pendingRequests: 1 },
      });
      expect(await lockWaiters()).toBe(0);
    } finally {
      await release();
    }
    expect(await accounts()).toEqual(before);
    expect(await ticketKept(ticket)).toBe(true);
    expect(await owned()).toBe(false);
    expect(await audits("denied")).toBe(0);
    // Decided in Core, the same ticket takes the source over.
    await sql`UPDATE auth.account_requests SET status = 'denied', processed_at = now()`;
    expect(await attempt(snapshot, ticket)).toMatchObject({ ok: true, data: { outcome: "switched" } });
  }, 60_000);

  test("with Core's pool taken, a takeover answers within a source call's budget", async () => {
    const snapshot: Snapshot = { accounts: people(1), groups: [], memberships: [] };
    await seed(snapshot);
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    const reserved = await accountSource.reserveTakeover();
    if (!reserved.ok || reserved.data.switched) throw new Error("no reservation");
    const { generation, observedAt } = reserved.data;
    // Counted from the call through a moment after the pool is free again: the refused check must not run on then.
    const meter = await meterSql();
    try {
      const max = sql.options.max ?? 10;
      const connections = await Promise.all(Array.from({ length: max }, () => sql.reserve()));
      const statements = await meter.during(async () => {
        try {
          const started = performance.now();
          const taken = await accountSource.takeOverSource({
            generation,
            observedAt,
            ...snapshot,
            knownNames: knownNames(snapshot),
            ticket,
          });
          const answeredMs = Math.round(performance.now() - started);
          console.log(`TAKEOVER-POOL max=${max} answeredMs=${answeredMs}`);
          expect(taken).toMatchObject({ ok: false, error: { code: "account_source_unavailable", status: 503 } });
          expect(answeredMs).toBeLessThan(SOURCE_CALL_BUDGET_MS + 1_000);
        } finally {
          for (const connection of connections) connection.release();
        }
        await Bun.sleep(500);
      });
      // Neither the check nor its transaction starts once the answer is out.
      expect(
        statements.filter(
          (statement) => statement.includes("auth.sources") || statement.includes("statement_timeout") || /^BEGIN/i.test(statement),
        ),
      ).toEqual([]);
    } finally {
      await meter.close();
    }
    expect(await ticketKept(ticket)).toBe(true);
    expect(await owned()).toBe(false);
  }, 60_000);

  /** `accounts` accounts with `groups` groups, the memberships spread evenly up to the contract's 20,000. */
  const directory = (accountCount: number, groupCount: number): Snapshot => {
    const accounts = people(accountCount);
    const each = groupCount ? Math.min(groupCount, Math.floor(20_000 / accountCount)) : 0;
    return {
      accounts,
      groups: groups(groupCount),
      memberships: accounts.flatMap((entry, n) =>
        Array.from({ length: each }, (_, k) => ({ account: entry.externalId, group: `g-${(n * each + k) % groupCount}` })),
      ),
    };
  };

  test("at the contract's limits the size refuses at once, before Core reads the snapshot", async () => {
    const full = directory(2_000, 1_000);
    const ticket = await ticketFor("0".repeat(64));
    const asked = performance.now();
    const taken = await attempt(full, ticket);
    const refusedMs = Math.round(performance.now() - asked);
    expect(taken).toMatchObject({ ok: false, error: { code: "too_large_for_one_attempt", size: { accounts: 2_000, groups: 1_000 } } });
    expect(refusedMs).toBeLessThan(1_000);
    expect(await ticketKept(ticket)).toBe(true);
  });

  // The largest snapshots the size lets through, with the contract's 20,000 memberships: the check reads each within
  // a source call's budget with room to spare, so a size never ends as a passing timeout. First on tables a sync has
  // just written and nobody analyzed, as right after Core's last sync; then analyzed, the normal case.
  const corners = [
    [TAKEOVER_MAX_ACCOUNTS, 0],
    [1_000, 150],
    [400, 1_000],
  ] as const;
  const checkWithinBudget = async (snapshot: Snapshot, state: string) => {
    const started = performance.now();
    const preview = await accountSource.preview(snapshot);
    const previewMs = Math.round(performance.now() - started);
    console.log(
      `TAKEOVER-CHECK accounts=${snapshot.accounts.length} groups=${snapshot.groups.length} memberships=${snapshot.memberships.length} ${state} previewMs=${previewMs}`,
    );
    expect(preview.ok).toBe(true);
    expect(previewMs).toBeLessThan(SOURCE_CALL_BUDGET_MS / 2);
  };
  type PlanNode = { "Node Type": string; "Actual Loops": number; Plans?: PlanNode[] };
  const nodesOf = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(nodesOf)];
  for (const [accountCount, groupCount] of corners)
    test(`on tables never analyzed, the check reads ${accountCount} accounts with ${groupCount} groups, each code policy table once`, async () => {
      const snapshot = directory(accountCount, groupCount);
      expect(takeoverSize(accountCount, groupCount).budgetMs).toBeLessThanOrEqual(TAKEOVER_MAX_BUDGET_MS);
      await seed(snapshot);
      expect(
        await sql<
          { relname: string }[]
        >`SELECT relname FROM pg_stat_user_tables WHERE relid = ANY(${sql.array(membershipTables, "text")}::regclass[])
          AND (last_analyze IS NOT NULL OR last_autoanalyze IS NOT NULL)`,
      ).toEqual([]);
      const accounts = await sql<{ id: string; provider: string }[]>`SELECT id, provider FROM auth.users WHERE source = 'freeipa'`;
      const reads = codePolicyReads(
        sql,
        accounts.map((row) => row.id),
        accounts.filter((row) => row.provider === "ipa").map((row) => row.id),
      );
      // No join and no repeated scan: the work grows with the rows read, whatever the planner believes about the tables.
      for (const query of [reads.direct, reads.effective]) {
        const [explained] = await sql<{ "QUERY PLAN": { Plan: PlanNode }[] }[]>`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`;
        const nodes = nodesOf(explained!["QUERY PLAN"][0]!.Plan);
        expect(nodes.filter((node) => /Join|Nested Loop/.test(node["Node Type"]) || node["Actual Loops"] !== 1)).toEqual([]);
      }
      await checkWithinBudget(snapshot, "never-analyzed");
    }, 300_000);
  for (const [accountCount, groupCount] of corners)
    test(`after ANALYZE, the check reads ${accountCount} accounts with ${groupCount} groups within its budget`, async () => {
      const snapshot = directory(accountCount, groupCount);
      await seed(snapshot);
      await sql.unsafe(`ANALYZE ${membershipTables.join(", ")}`);
      await checkWithinBudget(snapshot, "analyzed");
    }, 300_000);

  test("a snapshot at the limit runs through, with the statements the pin predicts", async () => {
    const statements = await statementsOf({ accounts: people(TAKEOVER_MAX_ACCOUNTS), groups: [], memberships: [] });
    expect((await sql`SELECT count(*)::int AS n FROM auth.users WHERE source = 'freeipa'`)[0]?.n).toBe(TAKEOVER_MAX_ACCOUNTS);
    expect(statements).toBe(STATEMENTS.base + STATEMENTS.perAccount * TAKEOVER_MAX_ACCOUNTS);
  }, 300_000);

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

  test("a final refusal whose cleanup fails stays final: the caller gets it, not a passing error", async () => {
    const snapshot: Snapshot = { accounts: people(1), groups: [], memberships: [] };
    await seed(snapshot);
    const ticket = await ticketFor("0".repeat(64));
    const recording = spyOn(audit, "record").mockRejectedValue(new Error("the audit store is unavailable"));
    try {
      expect(await attempt(snapshot, ticket)).toMatchObject({ ok: false, error: { code: "ticket_invalid", status: 403 } });
    } finally {
      recording.mockRestore();
    }
    // The cleanup rolled back: the ticket expires on its own, and no denial was recorded.
    expect(await ticketKept(ticket)).toBe(true);
    expect(await audits("denied")).toBe(0);
    expect(await owned()).toBe(false);
  });

  test("a preview the administrator did not confirm is final", async () => {
    const snapshot: Snapshot = { accounts: people(2), groups: [], memberships: [] };
    await seed(snapshot);
    const ticket = await ticketFor("0".repeat(64));
    expect(await attempt(snapshot, ticket)).toMatchObject({ ok: false, error: { code: "ticket_invalid" } });
    expect(await ticketKept(ticket)).toBe(false);
    expect(await owned()).toBe(false);
  });

  test("a ticket whose administrator signed out everywhere, or is no longer usable, is final", async () => {
    const snapshot: Snapshot = { accounts: people(1), groups: [], memberships: [] };
    await seed(snapshot);
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    await sql`UPDATE auth.users SET auth_epoch = auth_epoch + 1 WHERE id = ${administrator}::uuid`;
    expect(await attempt(snapshot, ticket)).toMatchObject({ ok: false, error: { code: "ticket_invalid" } });
    for (const change of [sql`status = 'locked'`, sql`account_expires = now() - interval '1 minute'`]) {
      await reset();
      await seed(snapshot);
      const issued = await ticketFor(await fingerprintOf(snapshot));
      await sql`UPDATE auth.users SET ${change} WHERE id = ${administrator}::uuid`;
      expect(await attempt(snapshot, issued)).toMatchObject({ ok: false, error: { code: "ticket_invalid" } });
    }
    expect(await owned()).toBe(false);
  });

  test("a writer that holds the source is passing: the attempt ends with its budget, frees its connections and keeps the ticket", async () => {
    const snapshot: Snapshot = { accounts: people(1), groups: [], memberships: [] };
    await seed(snapshot);
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    const before = await busyConnections();
    const release = await hold((tx) => tx`SELECT auth.account_source_owned('freeipa')`);
    try {
      const started = performance.now();
      const taking = attempt(snapshot, ticket);
      // The attempt holds Core's administrator lock while it waits: administrator reads wait behind it.
      await until(async () => (await lockWaiters()) >= 1);
      const readers = Array.from({ length: 3 }, () => sql.begin((tx) => lockAdminsShared(tx)));
      await until(async () => (await lockWaiters()) >= 4);
      const during = { waiting: await lockWaiters(), busy: await busyConnections() };
      const taken = await taking;
      const answeredMs = Math.round(performance.now() - started);
      await Promise.all(readers);
      // The holder of the source lock remains; every connection of the attempt and the readers comes back.
      await until(async () => (await busyConnections()) === before + 1);
      console.log(
        `TAKEOVER-HANG answeredMs=${answeredMs} busyBefore=${before} waiting=${during.waiting} busyDuring=${during.busy} busyAfter=${before + 1}`,
      );
      expect(taken).toMatchObject({ ok: false, error: { code: "account_source_unavailable", status: 503 } });
      expect(answeredMs).toBeLessThan(SOURCE_CALL_BUDGET_MS + 1_500);
    } finally {
      await release();
    }
    expect(await ticketKept(ticket)).toBe(true);
    expect(await attempt(snapshot, ticket)).toMatchObject({ ok: true, data: { outcome: "switched" } });
  }, 60_000);

  test("a writer that holds the source and then waits for Core's administrator lock deadlocks; the attempt answers 503", async () => {
    const snapshot: Snapshot = { accounts: people(1), groups: [], memberships: [] };
    await seed(snapshot);
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    let takeoverWaits = () => {};
    const waiting = new Promise<void>((resolve) => {
      takeoverWaits = resolve;
    });
    let sourceHeld = () => {};
    const held = new Promise<void>((resolve) => {
      sourceHeld = resolve;
    });
    // A sign-in that changes its account: the source lock shared, then Core's administrator lock.
    const writer = sql.begin(async (tx) => {
      await tx`SELECT auth.account_source_owned('freeipa')`;
      sourceHeld();
      await waiting;
      await lockAdmins(tx);
      return "writer";
    });
    await held;
    const started = performance.now();
    const taking = attempt(snapshot, ticket);
    await until(async () => (await lockWaiters()) >= 1);
    takeoverWaits();
    const taken = await taking;
    const answeredMs = Math.round(performance.now() - started);
    expect(await writer).toBe("writer");
    expect(taken).toMatchObject({ ok: false, error: { code: "account_source_unavailable", status: 503 } });
    // PostgreSQL's deadlock check (deadlock_timeout, 1 s by default) ended it, long before the attempt's budget.
    expect(answeredMs).toBeLessThan(SOURCE_CALL_BUDGET_MS - 1_000);
    expect(await ticketKept(ticket)).toBe(true);
    expect(await owned()).toBe(false);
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

  test("the ticket never reaches a log or an audit record; Core stores only its hash", async () => {
    const snapshot: Snapshot = { accounts: people(1), groups: [], memberships: [] };
    await seed(snapshot);
    const refused = await ticketFor("0".repeat(64));
    expect(await attempt(snapshot, refused)).toMatchObject({ ok: false });
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    expect(await sql<{ id: string }[]>`SELECT id FROM auth.source_switch_tickets`).toEqual([{ id: switchTicketId(ticket) }]);
    expect(await attempt(snapshot, ticket)).toMatchObject({ ok: true });
    await flushLogWrites();
    for (const token of [refused, ticket]) {
      expect(
        await sql<
          { hit: number }[]
        >`SELECT 1 AS hit FROM logging.entries WHERE strpos(message || coalesce(metadata::text, ''), ${token}) > 0`,
      ).toEqual([]);
      expect(await sql<{ hit: number }[]>`SELECT 1 AS hit FROM audit.events e WHERE strpos(row_to_json(e)::text, ${token}) > 0`).toEqual(
        [],
      );
    }
  });

  test("while the application owns the source, Core neither accepts nor denies an account request", async () => {
    for (const [key, value] of Object.entries({
      "freeipa.enable": true,
      "freeipa.url": "fixture.invalid",
      "freeipa.service_user": "fixture",
      "freeipa.service_password": "fixture-only",
      "freeipa.groups.base_sync": ["cloud"],
      "freeipa.groups.base_ipa_realm": ["cloud-users"],
    }))
      await settings.set(key, value);
    const [applicant] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, source, profile, mail, given_name, sn)
      VALUES ('applicant', 'core', 'guest', 'applicant@example.test', 'Ada', 'Applicant') RETURNING id`;
    const [request] = await sql<{ id: string }[]>`INSERT INTO auth.account_requests (user_id, accepted_agb)
      VALUES (${applicant?.id}::uuid, true) RETURNING id`;
    if (!request) throw new Error("no request");
    const delivered = { id: "fixture", status: "queued" as const };
    const sender: AccountsNotificationSender = {
      sendFreeIpaWelcome: async () => delivered,
      sendLocalWelcome: async () => delivered,
      sendLoginLink: async () => delivered,
      sendRequestDenied: async () => delivered,
      sendAdministrativeMessage: async () => delivered,
    };
    const actor = { userId: administrator, uid: "root", roles: ["admin"], provider: "local" };
    const refused = { ok: false, error: { code: "ACCOUNT_SOURCE_OWNED", status: 409 } };
    await switchSourceOwner("freeipa", true);
    const session = spyOn(freeipa.session, "getServiceSession").mockResolvedValue("fixture-session");
    const call = spyOn(freeipa.client, "call");
    try {
      const accepted = await accountsAppService.user.create({
        actor,
        processedBy: administrator,
        notificationSender: sender,
        data: { provider: "ipa", email: "applicant@example.test", givenname: "Ada", sn: "Applicant", requestId: request.id },
      });
      expect(accepted).toMatchObject(refused);
      expect(await accountsAppService.accountRequest.deny({ id: request.id, actor, notificationSender: sender })).toMatchObject(refused);
      expect(call).not.toHaveBeenCalled();
    } finally {
      call.mockRestore();
      session.mockRestore();
    }
    expect((await sql`SELECT status FROM auth.account_requests WHERE id = ${request.id}`)[0]?.status).toBe("pending");
    await switchSourceOwner("freeipa", false);
    expect(await accountsAppService.accountRequest.deny({ id: request.id, actor, notificationSender: sender })).toMatchObject({ ok: true });
    expect((await sql`SELECT status FROM auth.account_requests WHERE id = ${request.id}`)[0]?.status).toBe("denied");
  });

  /** Core takes account requests and FreeIPA accounts; the applicant is a local guest. */
  const requestsOpen = async () => {
    for (const [key, value] of Object.entries({
      "user.account_requests.enabled": true,
      "freeipa.enable": true,
      "freeipa.url": "fixture.invalid",
      "freeipa.service_user": "fixture",
      "freeipa.service_password": "fixture-only",
      "freeipa.groups.base_sync": ["cloud"],
      "freeipa.groups.base_ipa_realm": ["cloud-users"],
    }))
      await settings.set(key, value);
    const [applicant] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, source, profile, mail, given_name, sn)
      VALUES ('applicant', 'core', 'guest', 'applicant@example.test', 'Ada', 'Applicant') RETURNING id`;
    if (!applicant) throw new Error("no applicant");
    const user = { id: applicant.id, uid: "applicant", mail: "applicant@example.test", provider: "local" as const, roles: [] };
    return () => accountsAppService.accountRequest.create({ user, data: { acceptedAgb: true } });
  };
  const requests = async () => (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM auth.account_requests`)[0]?.n;

  test("an account request sent during a takeover waits for its commit and is refused", async () => {
    const snapshot: Snapshot = { accounts: people(1), groups: [], memberships: [] };
    await seed(snapshot);
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    const request = await requestsOpen();
    // The takeover stops at its ticket while it holds the source's exclusive lock.
    const release = await hold((tx) => tx`SELECT 1 FROM auth.source_switch_tickets FOR UPDATE`);
    const taking = attempt(snapshot, ticket);
    let sent: Awaited<ReturnType<typeof request>> | undefined;
    let sending: Promise<void> | undefined;
    try {
      await until(async () => (await lockWaiters()) === 1);
      sending = request().then((result) => {
        sent = result;
      });
      await until(async () => (await lockWaiters()) === 2);
      expect(sent).toBeUndefined();
    } finally {
      await release();
    }
    expect(await taking).toMatchObject({ ok: true, data: { outcome: "switched" } });
    await sending;
    expect(sent).toMatchObject({ ok: false, error: { code: "ACCOUNT_SOURCE_OWNED", status: 409 } });
    expect(await requests()).toBe(0);
    // A writer that does not ask first, such as an older Core release, cannot add one either.
    await expect(
      sql`INSERT INTO auth.account_requests (user_id, accepted_agb) SELECT id, true FROM auth.users WHERE uid = 'applicant'`.execute(),
    ).rejects.toMatchObject({ constraint: "account_source_owned" });
    expect(await requests()).toBe(0);
    await switchSourceOwner("freeipa", false);
    expect(await request()).toMatchObject({ ok: true });
  }, 60_000);

  test("an account request that arrives between the check and the attempt refuses the takeover; the ticket stays", async () => {
    const snapshot: Snapshot = { accounts: people(1), groups: [], memberships: [] };
    await seed(snapshot);
    const ticket = await ticketFor(await fingerprintOf(snapshot));
    const request = await requestsOpen();
    // The check passed; the attempt waits for Core's administrator lock, before the source's.
    const release = await hold((tx) => lockAdmins(tx));
    const taking = attempt(snapshot, ticket);
    try {
      await until(async () => (await lockWaiters()) === 1);
      expect(await request()).toMatchObject({ ok: true });
    } finally {
      await release();
    }
    expect(await taking).toMatchObject({ ok: false, error: { code: "pending_requests", status: 409, pendingRequests: 1 } });
    expect(await ticketKept(ticket)).toBe(true);
    expect(await owned()).toBe(false);
    expect(await requests()).toBe(1);
  }, 60_000);

  test("an account request cannot be completed as a local account, whoever owns the source; it stays open", async () => {
    const request = await requestsOpen();
    const sent = await request();
    if (!sent.ok) throw new Error(`request refused: ${sent.error.code}`);
    const delivered = { id: "fixture", status: "queued" as const };
    const sender = { sendFreeIpaWelcome: async () => delivered, sendLocalWelcome: async () => delivered };
    const actor = { userId: administrator, uid: "root", roles: ["admin"], provider: "local" };
    const asLocal = (email: string) =>
      accountsAppService.user.create({
        actor,
        processedBy: administrator,
        notificationSender: sender,
        data: { provider: "local", profile: "user", email, givenname: "Ada", sn: "Applicant", requestId: sent.data.id },
      });
    // The applicant's own guest account holds the email; another email does not match the request.
    const taken = { ok: false, error: { code: "CONFLICT", status: 409 } };
    const unmatched = { ok: false, error: { status: 400 } };
    expect(await asLocal("applicant@example.test")).toMatchObject(taken);
    expect(await asLocal("free@example.test")).toMatchObject(unmatched);
    await switchSourceOwner("freeipa", true);
    expect(await asLocal("applicant@example.test")).toMatchObject(taken);
    expect(await asLocal("free@example.test")).toMatchObject(unmatched);
    expect(await sql<{ status: string }[]>`SELECT status FROM auth.account_requests`).toEqual([{ status: "pending" }]);
    expect(await sql<{ hit: number }[]>`SELECT 1 AS hit FROM auth.users WHERE lower(mail) = 'free@example.test'`).toEqual([]);
    // The profile offers no new request while the application owns the source.
    expect(await accountsAppService.accountRequest.isEnabled()).toBe(false);
    await switchSourceOwner("freeipa", false);
    expect(await accountsAppService.accountRequest.isEnabled()).toBe(true);
  });

  test("statements of an attempt grow by a fixed count per account and per group", async () => {
    const byAccounts: number[] = [];
    for (const size of [1, 2, 3]) byAccounts.push(await statementsOf({ accounts: people(size), groups: [], memberships: [] }));
    const byGroups: number[] = [];
    for (const size of [1, 2, 3]) byGroups.push(await statementsOf({ accounts: people(1), groups: groups(size), memberships: [] }));
    console.log(`TAKEOVER-STATEMENTS accounts=${byAccounts.join(",")} groups=${byGroups.join(",")}`);
    const perAccount = byAccounts[1]! - byAccounts[0]!;
    const perGroup = byGroups[1]! - byGroups[0]!;
    expect({
      base: byAccounts[0]! - perAccount,
      perAccount,
      linearAccounts: byAccounts[2]! - byAccounts[1]!,
      firstGroup: byGroups[0]! - byAccounts[0]!,
      perGroup,
      linearGroups: byGroups[2]! - byGroups[1]!,
    }).toEqual({ ...STATEMENTS, linearAccounts: STATEMENTS.perAccount, linearGroups: STATEMENTS.perGroup });
  }, 120_000);
});
