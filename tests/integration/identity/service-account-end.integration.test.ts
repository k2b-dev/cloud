// After its start an application ends the service accounts from before whose object is gone or in the trash. The database is
// one of cloud-v0.102.0 that the new Core has converted.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { ok } from "@k2b/stdlib";
import { takeOverItemAccounts } from "../../../apps/cloud/docs/examples/cloud-docs/identity-object-service-accounts";
import { migrate as migrateAuth } from "../../../apps/cloud/services/core/src/migrate/core/auth";
import { migrate as migrateRailShortcuts } from "../../../apps/cloud/services/core/src/migrate/core/rail-shortcuts";
import { migrate as migrateRoomAccess } from "../../../apps/cloud/services/core/src/migrate/core/room-access-events";
import { migrate as changeOver } from "../../../apps/cloud/services/core/src/migrate/core/service-account-changeover";
import { toReleaseSchema } from "../../../apps/cloud/services/core/test/service-account-release.test-fixture";
import type { CapabilityDefinitions } from "../../../packages/cloud/src/contracts/capabilities";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import * as connectionState from "../../../packages/cloud/src/runtime/connections";
import {
  createAccess,
  deleteAccess,
  lockAccessMutationAuthority,
  resolveHistoryActors,
  updateAccess,
} from "../../../packages/cloud/src/server";
import { toPgUuidArray } from "../../../packages/cloud/src/services/postgres";
import { railShortcuts } from "../../../packages/cloud/src/services/rail-shortcuts";
import { resourceEnded, resourceRestored } from "../../../packages/cloud/src/services/resource-end";
import { serviceAccountCredentials } from "../../../packages/cloud/src/services/service-account-credentials";
import { endMissingAccounts, startEndingServiceAccounts } from "../../../packages/cloud/src/services/service-account-end";
import {
  type AccountsWithoutObject,
  accountsWithoutObject,
  type MissingAccount,
  type ServiceAccountsBefore,
  takeOverServiceAccounts,
  takeovers,
} from "../../../packages/cloud/src/services/service-account-takeover";
import { buildProjectedUser, loadCurrentUser } from "../../../packages/cloud/src/services/session/user";
import { historyActorLabel } from "../../../packages/cloud/src/shared";
import { requireInfraUrl, suiteFor, testInfra, testSyncNamespace, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";
import {
  createTables,
  hooks,
  LIBRARY,
  library,
  libraryProcess,
  METERS,
  meters,
  sensorsBefore,
  shelvesBefore,
} from "./service-account-takeover.test-fixture";

let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
if (testInfra.database && testInfra.valkey && testInfra.nats) {
  database = await useMigratedDatabase("account_end");
  afterAll(() => database!.drop());
}

/** Stands in the name of every account from before, as the applications wrote it. */
const TITLE = "Salaries";

suiteFor(
  "database",
  "valkey",
  "nats",
)("the end of service accounts whose object is gone", () => {
  let count = 0;
  let person: string;
  let atOnce: { shelf: string; account: Account }[];

  /** What the process of this application would do. */
  const as = async <T>(appId: string, run: () => Promise<T>): Promise<T> => {
    const own = connectionState.connections();
    const spy = spyOn(connectionState, "connections").mockReturnValue({ ...own, appId });
    try {
      return await run();
    } finally {
      spy.mockRestore();
    }
  };
  /** A start is a process of its own, which knows nothing of the one before. */
  const forgetStarts = () => {
    takeovers.length = 0;
    left = [];
  };
  /** What the job of the last start still has to end. */
  let left: AccountsWithoutObject[] = [];
  const start = async (takeOver: () => Promise<unknown>) => {
    forgetStarts();
    await as(LIBRARY, takeOver);
    left = accountsWithoutObject();
  };
  const startLibrary = (before: ServiceAccountsBefore = shelvesBefore) => start(() => takeOverServiceAccounts(library, "shelf", before));
  const pass = async () => {
    left = await endMissingAccounts(left, () => false);
  };

  /** An object of the library. Its number before is another one than today. */
  const addShelf = async (id = `shelf-${++count}`, oldId: string = crypto.randomUUID()) => {
    await sql`INSERT INTO library_shelves (id, old_id) VALUES (${id}, ${oldId})`;
    return { id, oldId };
  };
  const removeShelf = (id: string) => sql`DELETE FROM library_shelves WHERE id = ${id}`.execute();
  type Account = { id: string; token: string };
  let converted = false;
  /**
   * An account with one key, written like a release that knows only the columns from before. An active one is created the old
   * way after the conversion.
   */
  const addAccount = async (
    oldId: string,
    {
      key = "Import",
      status = "waiting",
      at = [LIBRARY, "bookcase"],
      client = false,
    }: { key?: string; status?: "active" | "waiting" | "disabled"; at?: [appId: string, type: string]; client?: boolean } = {},
  ): Promise<Account> => {
    const [row] = await sql<
      { id: string }[]
    >`INSERT INTO auth.service_accounts (name, kind, status, app_id, resource_type, resource_id, created_by)
      VALUES (${`${TITLE} API keys`}, 'resource_bound', ${status === "waiting" ? "active" : status}, ${at[0]}, ${at[1]}, ${oldId}, ${person}::uuid)
      RETURNING id`;
    const { id } = row!;
    if (converted && status !== "active")
      await sql`UPDATE auth.service_accounts SET status = ${status}, awaits_app = true WHERE id = ${id}::uuid`;
    const prefix = createHash("md5").update(id).digest("hex").slice(0, 24);
    const secret = createHash("sha256").update(`secret ${++count}`).digest("hex");
    await sql`INSERT INTO auth.service_account_credentials (service_account_id, name, kind, token_prefix, secret_hash, scopes, created_by)
      VALUES (${id}::uuid, ${key}, 'api_token', ${prefix}, ${`sha256:${createHash("sha256").update(secret).digest("hex")}`}, '{write}', ${person}::uuid)`;
    if (client)
      await sql`INSERT INTO oauth.clients (name, redirect_uris, service_account_id) VALUES (${`Program ${++count}`}, '{}', ${id}::uuid)`;
    return { id, token: `cld_${prefix}_${secret}` };
  };
  /** An account that people created with the declared type, under its name of that release. */
  const addDeclared = async (type: string, id: string): Promise<Account> => {
    const created = await as(LIBRARY, async () =>
      serviceAccountCredentials.createServiceAccountWithKey({
        owner: {
          type: "resource",
          appId: LIBRARY,
          resourceType: type,
          resourceId: id,
          actor: (await loadCurrentUser({ userId: person }))!,
          accessSubject: { type: "user", userId: person },
          authorize: async () => ok(),
        },
        name: "Today",
      }),
    );
    if (!created.ok) throw new Error(created.error.message);
    return { id: created.data.credential.serviceAccountId, token: created.data.token };
  };
  const addGrant = async (shelfId: string, accountId: string) => {
    const [access] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (service_account_id, permission) VALUES (${accountId}::uuid, 'write') RETURNING id`;
    await sql`INSERT INTO library_access (shelf_id, access_id) VALUES (${shelfId}, ${access!.id}::uuid)`;
  };
  /** Accounts at shelves of their own, which are gone. Each account also has access at a shelf that is there. */
  const addMissing = async (n: number, options?: Parameters<typeof addAccount>[1]) => {
    const { id: living } = await addShelf();
    const accounts: Account[] = [];
    for (let i = 0; i < n; i++) {
      const account = await addAccount(crypto.randomUUID(), options);
      await addGrant(living, account.id);
      accounts.push(account);
    }
    return accounts;
  };

  const signsIn = async (token: string) => (await serviceAccountCredentials.authenticateApiToken(token)) !== null;
  const existing = async (accounts: readonly { id: string }[]) =>
    (await sql<{ id: string }[]>`SELECT id FROM auth.service_accounts WHERE id IN ${sql(accounts.map(({ id }) => id))}`).length;
  const entriesAbout = async (accountId: string) =>
    (
      await sql<{ action: string; label: string; why: string; service: string; reason: string }[]>`
        SELECT action, target_label AS label, metadata->>'why' AS why, metadata->>'service' AS service, reason FROM audit.events
        WHERE metadata->>'serviceAccountId' = ${accountId} AND metadata->>'service' <> 'core' ORDER BY action`
    ).map((row) => ({ ...row }));
  /** The entries about an account that ended, and about its key if that was valid. */
  const endOf = (name: string, key: string | null) => {
    const entry = (action: string, label: string) => ({
      action,
      label,
      why: "The object no longer exists",
      service: LIBRARY,
      reason: "Changeover to one account for each API key",
    });
    return [entry("service_account.delete", name), ...(key ? [entry("service_account_credential.revoke", key)] : [])];
  };
  /** Everything about the accounts that are still there, with the transaction that wrote each row. */
  const living = async (without: readonly { id: string }[] = []) => {
    const [row] = await sql<{ all: unknown }[]>`WITH kept AS (
        SELECT a.*, a.xmin::text AS written FROM auth.service_accounts a WHERE a.id <> ALL(${toPgUuidArray(without.map(({ id }) => id))}::uuid[]))
      SELECT jsonb_build_object(
        'accounts', (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.id) FROM kept k),
        'keys', (SELECT jsonb_agg(to_jsonb(c) - 'last_used_at' ORDER BY c.id) FROM auth.service_account_credentials c JOIN kept k ON k.id = c.service_account_id),
        'access', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM auth.access x JOIN kept k ON k.id = x.service_account_id),
        'grants', (SELECT jsonb_agg(to_jsonb(g) ORDER BY g.access_id) FROM library_access g JOIN auth.access x ON x.id = g.access_id JOIN kept k ON k.id = x.service_account_id),
        'clients', (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id) FROM oauth.clients o JOIN kept k ON k.id = o.service_account_id),
        'ended', (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.type, e.id) FROM auth.ended_resources e)) AS all`;
    return row!.all;
  };
  /** Every place that keeps the name of an account that is gone. */
  const keptTexts = async (accounts: readonly { id: string }[]) => {
    const ids = accounts.map(({ id }) => id);
    const rows = await sql<
      { text: string }[]
    >`SELECT to_jsonb(d)::text AS text FROM auth.deleted_service_accounts d WHERE d.id IN ${sql(ids)}
      UNION ALL SELECT to_jsonb(e)::text FROM audit.events e WHERE e.metadata->>'serviceAccountId' IN ${sql(ids)}`;
    return rows.map(({ text }) => text).join("\n");
  };
  /** The lines of the log that the job wrote, without the time. */
  const logged = async (run: () => Promise<unknown>) => {
    const lines: unknown[][] = [];
    const spies = (["log", "warn", "error"] as const).map((method) =>
      spyOn(console, method).mockImplementation((...line: unknown[]) => void lines.push(line)),
    );
    try {
      await run();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    return lines.filter(([prefix]) => String(prefix).includes("service-account-end")).map((line) => line.slice(1));
  };
  const ANNOUNCED = expect.stringMatching(
    /no longer exists\. They end with their keys in 10 minutes if it is not back by then\. Another container that was ready earlier .*\. If .*, stop all containers of the application now$/,
  );
  const DONE = "Ended service accounts from before whose object no longer exists";
  const until = async (condition: () => boolean | Promise<boolean>) => {
    while (!(await condition())) await Bun.sleep(10);
  };
  /** Until the job asks the application a second time, because somebody blocked it the first time. */
  const triedTwice = () => {
    const second = Promise.withResolvers<void>();
    let asked = 0;
    hooks.before = () => void (++asked === 2 && second.resolve());
    return second.promise;
  };
  /** Runs while the job deletes an account, or its access, inside its transaction. */
  const duringDeletion = async (body: string, run: () => Promise<unknown>, table = "auth.service_accounts") => {
    await sql
      .unsafe(`CREATE FUNCTION public.during_deletion() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${body} RETURN OLD; END $$;
        CREATE TRIGGER during_deletion BEFORE DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION public.during_deletion()`)
      .simple();
    try {
      await run();
    } finally {
      await sql.unsafe(`DROP TRIGGER during_deletion ON ${table}; DROP FUNCTION public.during_deletion()`).simple();
    }
  };

  /** Until a deletion with a pause in `duringDeletion()` has begun. */
  const deleting = () =>
    until(async () => (await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'PgSleep'`).length > 0);

  /**
   * PostgreSQL looks for a deadlock once somebody has waited for a second. If the job needs a lock after this time, the other
   * side has waited for most of that second already.
   */
  const LATE = 0.8;
  /** No page offers this, but then the removal of the access writes the state of the bar with both triggers. */
  const shareShortcut = (account: Account) =>
    sql`INSERT INTO auth.rail_shortcut_access (shortcut_id, access_id)
      SELECT 'handbook', id FROM auth.access WHERE service_account_id = ${account.id}::uuid`.execute();

  /** A change of access as the dialogs of Cloud make it: decided under the lock of all memberships. */
  const changeAccess = async (meanwhile: () => Promise<unknown> = async () => {}) =>
    sql.begin(async (tx) => {
      const principal = { type: "user" as const, userId: person };
      expect(await lockAccessMutationAuthority({ subject: { type: "user", userId: person }, principal }, tx)).toBe(true);
      const created = await createAccess({ principal, permission: "read" }, tx);
      if (!created.ok) throw new Error(created.error.message);
      // A shortcut in the app bar needs this access, so its removal always writes the state of the bar.
      await tx`INSERT INTO auth.rail_shortcut_access (shortcut_id, access_id) VALUES ('handbook', ${created.data.id}::uuid)`;
      await meanwhile();
      expect(await updateAccess({ id: created.data.id, permission: "write" }, tx)).toMatchObject({ ok: true });
      expect(await deleteAccess({ id: created.data.id }, tx)).toMatchObject({ ok: true });
    });

  beforeAll(async () => {
    await toReleaseSchema();
    await createTables();
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES ('end', 'local', 'user', 'Mia Muster') RETURNING id`;
    person = row!.id;
    await sql`INSERT INTO auth.rail_shortcuts (id, position, shortcut) VALUES ('handbook', 0, '{}')`;
    // The only accounts here that really go through the conversion. The others are written as it leaves them.
    atOnce = [];
    for (const status of ["active", "disabled"] as const) {
      const { id, oldId } = await addShelf();
      const account = await addAccount(oldId, { status });
      await addGrant(id, account.id);
      atOnce.push({ shelf: id, account });
    }
    await migrateAuth();
    await migrateRoomAccess();
    await changeOver();
    converted = true;
  }, 120_000);
  beforeEach(async () => {
    hooks.before = undefined;
    forgetStarts();
  });
  afterEach(async () => {
    hooks.before = undefined;
    await sql`DELETE FROM auth.service_accounts WHERE taken_over_at IS NULL AND managed_by_app IS NULL`;
  });

  test("accounts end whose object is gone or in the trash, and every other one stays as it is", async () => {
    // The trash of this application, which the lookup leaves out.
    const trash = new Set<string>();
    const before: ServiceAccountsBefore = {
      ...shelvesBefore,
      objects: async (tx, ids) =>
        (await shelvesBefore.objects(tx, ids)).map((object) => (object.id && trash.has(object.id) ? { ...object, id: null } : object)),
    };
    const shelves = {
      kept: await addShelf(),
      blocked: await addShelf(),
      gone: await addShelf(),
      trash: await addShelf(),
      // Its number belongs to another shelf today.
      renumbered: await addShelf("before-renumbering", "17"),
    };
    const kept = {
      living: await addAccount(shelves.kept.oldId, { status: "waiting" }),
      blocked: await addAccount(shelves.blocked.oldId, { status: "disabled" }),
    };
    await addGrant(shelves.kept.id, kept.living.id);
    // Created the old way since the conversion: its key works, so it stays although its object is gone.
    const oldWay = await addAccount(shelves.gone.oldId, { status: "active", key: "Backup" });
    const gone = {
      waiting: await addAccount(shelves.gone.oldId, { status: "waiting", key: "Export" }),
      blocked: await addAccount(shelves.gone.oldId, { status: "disabled", key: "Blocked" }),
      program: await addAccount(shelves.gone.oldId, { status: "waiting", key: "Beside a program", client: true }),
      trash: await addAccount(shelves.trash.oldId, { status: "waiting", key: "In the trash" }),
      renumbered: await addAccount("17", { status: "waiting", key: "Seventeen" }),
      converted: atOnce[0]!.account,
      convertedBlocked: atOnce[1]!.account,
    };
    for (const account of [gone.waiting, oldWay, gone.trash]) await addGrant(shelves.kept.id, account.id);
    for (const { id } of [shelves.gone, shelves.renumbered, ...atOnce.map(({ shelf }) => ({ id: shelf }))]) await removeShelf(id);
    trash.add(shelves.trash.id);
    await addShelf("17");

    // People created these at a shelf of today, one of them at the number that another shelf had before.
    const today = [];
    for (const id of [shelves.kept.id, "17"]) today.push(await addDeclared("shelf", id));
    expect(await signsIn(oldWay.token)).toBe(true);

    await startLibrary(before);
    expect(await existing(Object.values(gone))).toBe(7);
    const all = await living(Object.values(gone));
    await as(LIBRARY, pass);

    expect(await existing(Object.values(gone))).toBe(0);
    expect(await living()).toEqual(all);
    for (const { token } of Object.values(gone)) expect(await signsIn(token)).toBe(false);
    for (const { token } of [kept.living, oldWay, ...today]) expect(await signsIn(token)).toBe(true);
    const [client] = await sql<
      { account: string | null }[]
    >`SELECT service_account_id AS account FROM oauth.clients ORDER BY created_at DESC, id LIMIT 1`;
    expect(client).toEqual({ account: null });
    expect(await sql`SELECT 1 FROM auth.ended_resources`).toHaveLength(0);
    expect(left).toEqual([]);

    // The history goes on naming them, never with the name that the application gave them.
    const named = [
      [gone.waiting, "Export"],
      [gone.blocked, "Blocked"],
      [gone.program, "API key", "Beside a program"],
      [gone.trash, "In the trash"],
      [gone.renumbered, "Seventeen"],
    ] as const;
    const actors = await resolveHistoryActors(
      named.map(([{ id }]) => ({ account: { kind: "service_account" as const, id } })),
      { locale: "en" },
    );
    expect(actors.map((actor) => historyActorLabel(actor!, "en"))).toEqual(named.map(([, name]) => name));
    for (const [{ id }, name, key] of named) expect(await entriesAbout(id)).toEqual(endOf(name, key ?? name));
    expect(await keptTexts(Object.values(gone))).not.toContain(TITLE);

    // Another start finds nothing more, also after somebody took the shelf out of the trash. It needs a new key.
    trash.clear();
    await startLibrary(before);
    expect(left).toEqual([]);
    expect(await logged(pass)).toEqual([]);
    expect(await living()).toEqual(all);
  }, 30_000);

  test("the log says at the start how many will end and when, and at the end how many have ended, without a name or an id", async () => {
    const accounts = await addMissing(12);
    await startLibrary();
    let asked = 0;
    hooks.before = () => void asked++;
    const timers = spyOn(globalThis, "setInterval");
    let first: unknown[][];
    try {
      first = await logged(async () => startEndingServiceAccounts()());
      // The time in the log is the real one.
      expect(timers.mock.calls.map(([, ms]) => ms)).toEqual([10 * 60_000]);
    } finally {
      timers.mockRestore();
    }
    expect(first).toEqual([[ANNOUNCED, { type: "library.shelf", accounts: 12 }]]);
    // Stopped before the time was over, so nothing happened.
    expect(asked).toBe(0);
    expect(await existing(accounts)).toBe(12);
    const second = await logged(pass);
    expect(second).toEqual([[DONE, { type: "library.shelf", accounts: 12, left: 0, seconds: expect.any(Number) }]]);
    for (const word of [TITLE, "Import", ...accounts.map(({ id }) => id)]) expect(JSON.stringify([first, second])).not.toContain(word);
  });

  test("an application that knows none of its objects at the start, but all of them later, loses nothing", async () => {
    const shelves = [await addShelf(), await addShelf(), await addShelf()];
    const accounts: Account[] = [];
    for (const { oldId } of shelves) accounts.push(await addAccount(oldId, { status: "waiting" }));
    let restored = false;
    const before: ServiceAccountsBefore = {
      ...shelvesBefore,
      objects: async (tx, ids) => {
        if (!restored) return ids.map((id) => ({ before: id, id: null }));
        return shelvesBefore.objects(tx, ids);
      },
    };
    await startLibrary(before);
    const all = await living();
    const lines = await logged(async () => {
      await startEndingServiceAccounts()();
      restored = true;
      await pass();
    });
    expect(lines).toEqual([
      [ANNOUNCED, { type: "library.shelf", accounts: 3 }],
      [DONE, { type: "library.shelf", accounts: 0, left: 0, seconds: expect.any(Number) }],
    ]);
    expect(await living()).toEqual(all);
    await startLibrary(before);
    for (const { token } of accounts) expect(await signsIn(token)).toBe(true);
  });

  test("an object that comes back after the start keeps its accounts, and the next start takes them over", async () => {
    const [returning, gone] = [await addShelf(), await addShelf()];
    const [back, ends] = [await addAccount(returning.oldId, { status: "waiting" }), await addAccount(gone.oldId)];
    await addGrant((await addShelf()).id, back.id);
    for (const { id } of [returning, gone]) await removeShelf(id);
    await startLibrary();
    hooks.before = async () => {
      hooks.before = undefined;
      await addShelf(returning.id, returning.oldId);
    };
    const before = await living([ends]);
    expect(await logged(pass)).toEqual([[DONE, { type: "library.shelf", accounts: 1, left: 0, seconds: expect.any(Number) }]]);
    expect(await living()).toEqual(before);
    expect(await signsIn(back.token)).toBe(false);
    await startLibrary();
    expect(left).toEqual([]);
    expect(await signsIn(back.token)).toBe(true);
  });

  test.each([
    ["one object with more accounts than a package has", [12]],
    ["objects whose accounts lie on both sides of the border of a package", [6, 6, 6]],
  ])("%s: an object that comes back in between has all of its old accounts or none", async (_what, sizes) => {
    const objects: { shelf: Awaited<ReturnType<typeof addShelf>>; accounts: Account[] }[] = [];
    for (const size of sizes) {
      const shelf = await addShelf();
      const accounts: Account[] = [];
      for (let i = 0; i < size; i++) accounts.push(await addAccount(shelf.oldId));
      await removeShelf(shelf.id);
      objects.push({ shelf, accounts });
    }
    await startLibrary();
    // They all come back after the first package, right before the job asks for the second one.
    let asked = 0;
    hooks.before = async () => {
      if (++asked === 2) for (const { shelf } of objects) await addShelf(shelf.id, shelf.oldId);
    };
    await pass();
    const kept = await Promise.all(objects.map(({ accounts }) => existing(accounts)));
    // Exactly one object ended, with everything.
    expect(kept.toSorted((a, b) => a - b)).toEqual([0, ...sizes.slice(1)]);
  });

  test("an object that comes back right after the lookup has lost all of its old accounts, and works with a new one", async () => {
    const shelf = await addShelf();
    const accounts = [await addAccount(shelf.oldId), await addAccount(shelf.oldId, { status: "disabled" })];
    for (const { id } of accounts) await addGrant(shelf.id, id);
    const ref = { type: "library.shelf", id: shelf.id };
    let trashed = false;
    let ending = false;
    const before: ServiceAccountsBefore = {
      ...shelvesBefore,
      objects: async (tx, ids) => {
        const found = await shelvesBefore.objects(tx, ids);
        const answer = trashed ? found.map((object) => ({ ...object, id: null })) : found;
        if (ending) {
          // Another connection restores it and commits, after the lookup has found nothing.
          await as(LIBRARY, () =>
            sql.begin(async (other) => {
              trashed = false;
              await resourceRestored(other, ref);
            }),
          );
        }
        return answer;
      },
    };
    await as(LIBRARY, () =>
      sql.begin(async (tx) => {
        trashed = true;
        await resourceEnded(tx, ref);
      }),
    );
    await startLibrary(before);
    ending = true;
    await pass();
    ending = false;

    expect(trashed).toBe(false);
    expect(await sql`SELECT 1 FROM auth.ended_resources WHERE id = ${shelf.id}`).toHaveLength(0);
    expect(await existing(accounts)).toBe(0);
    const ids = toPgUuidArray(accounts.map(({ id }) => id));
    expect(await sql`SELECT 1 FROM auth.service_account_credentials WHERE service_account_id = ANY(${ids}::uuid[])`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM auth.access WHERE service_account_id = ANY(${ids}::uuid[])`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM library_access WHERE shelf_id = ${shelf.id}`).toHaveLength(0);
    for (const { token } of accounts) expect(await signsIn(token)).toBe(false);

    const added = await addDeclared("shelf", shelf.id);
    expect(await signsIn(added.token)).toBe(true);
    await startLibrary(before);
    expect(left).toEqual([]);
    expect(await signsIn(added.token)).toBe(true);
  });

  describe("two types that had the same name before", () => {
    /** The drawers that are there, by their old id. */
    const drawers = new Map<string, string>();
    const both = {
      ...library,
      types: {
        ...library.types,
        drawer: {
          ...meters.types.sensor,
          serviceAccounts: { levels: ["write"], authorize: async (_tx, { id }) => ok({ id, level: "admin" }) },
        },
      },
    } satisfies CapabilityDefinitions;
    const drawersBefore: ServiceAccountsBefore = {
      type: shelvesBefore.type,
      objects: async (_tx, ids) => ids.map((before) => ({ before, id: drawers.get(before) ?? null })),
      scopes: { write: "write" },
    };
    const takeOver = {
      shelf: () => takeOverServiceAccounts(both, "shelf", shelvesBefore),
      drawer: (before = drawersBefore) => takeOverServiceAccounts(both, "drawer", before),
    };

    beforeEach(() => drawers.clear());

    test.each([["shelf", "drawer"] as const, ["drawer", "shelf"] as const])(
      "keep the accounts of every object that comes back, if the %s is taken over before the %s",
      async (first, second) => {
        const startBoth = () =>
          start(async () => {
            await takeOver[first]();
            await takeOver[second]();
          });
        const [shelf, returning] = [await addShelf(), await addShelf()];
        const [drawer, returningDrawer] = ["drawer-1", "drawer-2"];
        drawers.set(drawer, "today-1");
        const stays = [await addAccount(shelf.oldId, { status: "waiting" }), await addAccount(drawer, { status: "waiting" })];
        const back = [await addAccount(returning.oldId, { status: "waiting" }), await addAccount(returningDrawer, { status: "waiting" })];
        const gone = await addAccount(crypto.randomUUID(), { status: "waiting" });
        await removeShelf(returning.id);
        await startBoth();
        for (const { token } of stays) expect(await signsIn(token)).toBe(true);
        const type = `library.${first}, library.${second}`;
        // Each account counts once.
        expect(await logged(async () => startEndingServiceAccounts()())).toEqual([[ANNOUNCED, { type, accounts: 3 }]]);

        await addShelf(returning.id, returning.oldId);
        drawers.set(returningDrawer, "today-2");
        const before = await living([gone]);
        expect(await logged(pass)).toEqual([[DONE, { type, accounts: 1, left: 0, seconds: expect.any(Number) }]]);
        expect(await existing([gone])).toBe(0);
        expect(await living()).toEqual(before);
        await startBoth();
        expect(left).toEqual([]);
        for (const { token } of [...stays, ...back]) expect(await signsIn(token)).toBe(true);
      },
    );

    test("keep the accounts of an object that comes back, also if both takeovers get the same options object", async () => {
      const shelf = await addShelf();
      const account = await addAccount(shelf.oldId);
      await removeShelf(shelf.id);
      await start(async () => {
        const options = { ...shelvesBefore };
        await takeOverServiceAccounts(both, "shelf", options);
        Object.assign(options, drawersBefore);
        await takeOverServiceAccounts(both, "drawer", options);
      });
      await addShelf(shelf.id, shelf.oldId);
      await pass();
      expect(await existing([account])).toBe(1);
    });

    test("are counted right if both are taken over at the same time", async () => {
      // More objects than one package takes, so each takeover meets accounts that the other one has not reached yet.
      for (let i = 0; i < 65; i++) {
        const drawer = crypto.randomUUID();
        drawers.set(drawer, `today-${drawer}`);
        await addAccount(drawer, { status: "waiting" });
        await addAccount((await addShelf()).oldId, { status: "waiting" });
      }
      const gone = await addAccount(crypto.randomUUID(), { status: "waiting" });
      await start(() => Promise.all([takeOver.shelf(), takeOver.drawer()]));
      expect(left.map(({ accounts }) => accounts.map(({ id }) => id))).toEqual([[gone.id]]);
      const before = await living([gone]);
      await pass();
      expect(await existing([gone])).toBe(0);
      expect(await living()).toEqual(before);
    }, 30_000);

    test.each(["before", "after"])(
      "nothing ends if the application starts although a takeover was refused %s another one",
      async (when) => {
        drawers.set("drawer-3", "today-3");
        const accounts = [await addAccount("drawer-3"), await addAccount(crypto.randomUUID())];
        // An account under another old name, because the rule holds for the whole application.
        const crate = await addAccount(crypto.randomUUID(), { at: [LIBRARY, "crate"] });
        const refused = () =>
          expect(takeOver.drawer({ ...drawersBefore, scopes: undefined })).rejects.toThrow("Without grants name the scopes");
        await start(async () => {
          if (when === "before") await refused();
          await takeOver.shelf();
          await takeOverServiceAccounts(both, "shelf", { ...shelvesBefore, type: "crate" });
          if (when === "after") await refused();
        });
        const before = await living();
        const timers = spyOn(globalThis, "setInterval");
        try {
          expect(await logged(async () => startEndingServiceAccounts()())).toEqual([
            [
              expect.stringMatching(
                /the takeover of library\.drawer failed: Without grants name the scopes.* This container ends none of them before its next start\. Another container .* can still end them$/,
              ),
              { app: LIBRARY },
            ],
          ]);
          expect(timers).not.toHaveBeenCalled();
        } finally {
          timers.mockRestore();
        }
        await pass();
        expect(await living()).toEqual(before);

        // The next start, without the mistake.
        await start(async () => {
          await takeOver.shelf();
          await takeOver.drawer();
          await takeOverServiceAccounts(both, "shelf", { ...shelvesBefore, type: "crate" });
        });
        await pass();
        expect(await signsIn(accounts[0]!.token)).toBe(true);
        expect(await existing([accounts[1]!, crate])).toBe(0);
      },
    );

    test.each(["knows", "does not know"])("nothing ends either if a takeover that %s the object fails after the start", async (what) => {
      const account = await addAccount("drawer-4");
      await start(takeOver.shelf);
      if (what === "knows") drawers.set("drawer-4", "today-4");
      expect(left.map(({ accounts }) => accounts.map(({ id }) => id))).toEqual([[account.id]]);
      await as(LIBRARY, async () => {
        await expect(takeOver.drawer({ ...drawersBefore, scopes: undefined })).rejects.toThrow("Without grants name the scopes");
      });
      let asked = 0;
      hooks.before = () => void asked++;
      expect(await logged(pass)).toEqual([
        [
          expect.stringMatching(
            /could be ended: the takeover of library\.drawer failed: .*The next pass tries again, and it can begin soon\. If .*, stop all containers of the application now$/,
          ),
          { type: "library.shelf, library.drawer", left: 1 },
        ],
        [DONE, { type: "library.shelf, library.drawer", accounts: 0, left: 1, seconds: expect.any(Number) }],
      ]);
      expect(asked).toBe(0);
      expect(await existing([account])).toBe(1);
    });

    test("nothing ends either if the options of a takeover cannot be read after the start", async () => {
      const account = await addAccount("drawer-5");
      await start(takeOver.shelf);
      drawers.set("drawer-5", "today-5");
      expect(left.map(({ accounts }) => accounts.map(({ id }) => id))).toEqual([[account.id]]);
      await as(LIBRARY, async () => {
        const unreadable: ServiceAccountsBefore = {
          ...drawersBefore,
          get objects(): ServiceAccountsBefore["objects"] {
            throw new Error("The settings are not loaded");
          },
        };
        await expect(takeOver.drawer(unreadable)).rejects.toThrow("The settings are not loaded");
      });
      expect(await logged(pass)).toEqual([
        [
          expect.stringMatching(/could be ended: the takeover of library\.drawer failed: The settings are not loaded\. /),
          { type: "library.shelf", left: 1 },
        ],
        [DONE, { type: "library.shelf", accounts: 0, left: 1, seconds: expect.any(Number) }],
      ]);
      expect(await existing([account])).toBe(1);
    });
  });

  test("an application can keep its lookup in a class", async () => {
    class Shelves implements ServiceAccountsBefore {
      #asked = 0;
      get type() {
        return shelvesBefore.type;
      }
      get asked() {
        return this.#asked;
      }
      objects(...[tx, ids]: Parameters<ServiceAccountsBefore["objects"]>) {
        this.#asked++;
        return shelvesBefore.objects(tx, ids);
      }
    }
    const shelves = new Shelves();
    const living = await addAccount((await addShelf()).oldId, { status: "waiting" });
    const gone = await addAccount(crypto.randomUUID(), { status: "waiting" });
    await startLibrary(shelves);
    expect(await signsIn(living.token)).toBe(true);
    expect(shelves.asked).toBe(1);
    await pass();
    expect(shelves.asked).toBe(2);
    expect(await existing([gone])).toBe(0);
    expect(await signsIn(living.token)).toBe(true);
  });

  test.each(["a takeover is refused", "the application stops"])(
    "nothing ends if %s while accounts are being deleted",
    async (what) => {
      // Two packages.
      const accounts = await addMissing(12);
      await startLibrary();
      const before = await living();
      let stopped = false;
      await duringDeletion("PERFORM pg_sleep(0.1);", async () => {
        const running = as(LIBRARY, async () => {
          left = await endMissingAccounts(left, () => stopped);
        });
        await deleting();
        if (what === "the application stops") stopped = true;
        else {
          const undeclared = { types: { shelf: { title: "Shelf", description: "A shelf" } } };
          await expect(takeOverServiceAccounts(undeclared, "shelf", shelvesBefore)).rejects.toThrow("declares no serviceAccounts");
        }
        await running;
      });
      expect(await existing(accounts)).toBe(12);
      expect(await living()).toEqual(before);
      expect(left.map((task) => task.accounts.length)).toEqual([12]);
    },
    30_000,
  );

  // The type kept its name, or it has another one since.
  describe.each(["shelf", "bookcase"])("accounts created since the conversion under the name %s", (type) => {
    /** Runs the job beside an account from before that ends. The lookup knows only the ids from before. */
    const stay = async (accounts: Account[]) => {
      const gone = await addAccount(crypto.randomUUID(), { at: [LIBRARY, type] });
      for (const { token } of accounts) expect(await signsIn(token)).toBe(true);
      const all = await living([gone]);
      await startLibrary({ ...shelvesBefore, type });
      // The warning counts only the one from before.
      expect(await logged(async () => startEndingServiceAccounts()())).toEqual([[ANNOUNCED, { type: "library.shelf", accounts: 1 }]]);
      // The job asks the database again, so nothing ends either if they got onto its list.
      const [{ objects }] = await sql<[{ objects: MissingAccount[] }]>`
        SELECT jsonb_agg(jsonb_build_object('id', id, 'object_before', resource_id, 'awaits_app', true)) AS objects
        FROM auth.service_accounts WHERE id IN ${sql(accounts.map(({ id }) => id))}`;
      left[0]!.accounts.push(...objects);
      await pass();
      expect(await existing([gone])).toBe(0);
      expect(await living()).toEqual(all);
      for (const { token } of accounts) expect(await signsIn(token)).toBe(true);
    };

    test("stay with their keys if they have the id of today of an object that is there", async () => {
      const { id } = await addShelf();
      await stay([await addAccount(id, { status: "active", at: [LIBRARY, type] }), await addDeclared(type, id)]);
    });

    test("stay with their keys if their object is gone", async () => {
      const [byOldId, byNewId] = [await addShelf(), await addShelf()];
      const accounts = [
        await addAccount(byOldId.oldId, { status: "active", at: [LIBRARY, type] }),
        await addAccount(byNewId.id, { status: "active", at: [LIBRARY, type] }),
      ];
      for (const { id } of [byOldId, byNewId]) await removeShelf(id);
      await stay(accounts);
    });
  });

  test("a lookup that also knows the ids of today keeps the keys that somebody created with them", async () => {
    const before: ServiceAccountsBefore = {
      type: "bookcase",
      objects: async (tx, ids) => {
        const rows = await tx<{ id: string; old_id: string }[]>`
          SELECT id, old_id FROM library_shelves WHERE (old_id IN ${tx(ids)} OR id IN ${tx(ids)}) ORDER BY id FOR SHARE`;
        const today = new Map(rows.flatMap(({ id, old_id }) => [[id, id] as const, [old_id, id] as const]));
        return ids.map((id) => ({ before: id, id: today.get(id) ?? null }));
      },
    };
    const shelf = await addShelf();
    const old = await addAccount(shelf.oldId, { status: "waiting" });
    const oldWay = await addAccount(shelf.id, { status: "active" });
    const declared = await addDeclared("bookcase", shelf.id);
    const gone = await addAccount(crypto.randomUUID(), { status: "waiting" });
    await startLibrary(before);
    expect(left.map(({ accounts }) => accounts.map(({ id }) => id))).toEqual([[gone.id]]);
    await pass();
    expect(await existing([gone])).toBe(0);
    for (const token of [old.token, oldWay.token, declared.token]) expect(await signsIn(token)).toBe(true);
  });

  describe("the lookup in the guide", () => {
    beforeAll(async () => {
      await sql`CREATE SCHEMA inventory`;
      await sql`CREATE TABLE inventory.items (id uuid PRIMARY KEY, old_id text NOT NULL UNIQUE, deleted_at timestamptz)`;
      await sql`CREATE TABLE inventory.item_access (item_id uuid NOT NULL REFERENCES inventory.items(id) ON DELETE CASCADE,
        access_id uuid NOT NULL REFERENCES auth.access(id) ON DELETE CASCADE)`;
    });
    afterEach(() => sql`DELETE FROM inventory.items`.execute());

    // The letters are fixed, because a random UUID can consist of digits alone.
    const FIRST = "5b0c8a1e-7d42-4f6b-9a3d-c1e2f4a6b8d0";
    const SECOND = "6c1d9b2f-8e53-4a7c-8b4e-d2f3a5b7c9e1";
    const THIRD = "7d2eac30-9f64-4b8d-9c5f-e3a4b6c8d0f2";
    const addItem = async (oldId: string, id: string = crypto.randomUUID(), deleted = false) => {
      await sql`INSERT INTO inventory.items (id, old_id, deleted_at) VALUES (${id}::uuid, ${oldId}, ${deleted ? "2026-01-01T00:00:00Z" : null}::timestamptz)`;
      return { id, oldId };
    };
    const addAt = (id: string) => addAccount(id, { status: "waiting", at: ["inventory", "inventory_item"] });
    const takeOver = () => as("inventory", takeOverItemAccounts);

    test("finds a UUID of 8-4-4-4-12 digits in capital and small letters, and any other ID only as it is", async () => {
      const small = await addItem(FIRST);
      const capital = await addItem(SECOND.toUpperCase());
      const text = await addItem("Crate-7", THIRD);
      const trashed = await addItem("Crate-8", undefined, true);
      const found = {
        asStored: await addAt(small.oldId),
        inCapitals: await addAt(small.oldId.toUpperCase()),
        inSmallLetters: await addAt(capital.oldId.toLowerCase()),
        ofTodayInCapitals: await addAt(text.id.toUpperCase()),
        text: await addAt(text.oldId),
      };
      const gone = [await addAt(text.oldId.toUpperCase()), await addAt(trashed.oldId), await addAt("8E3FBD41-A075-4C9E-8D60-F4B5C7D9E1A3")];
      for (const [{ id }, itemId] of [
        [found.inCapitals, small.id],
        [found.ofTodayInCapitals, text.id],
      ] as const) {
        const [access] = await sql<{ id: string }[]>`
          INSERT INTO auth.access (service_account_id, permission) VALUES (${id}::uuid, 'write') RETURNING id`;
        await sql`INSERT INTO inventory.item_access (item_id, access_id) VALUES (${itemId}::uuid, ${access!.id}::uuid)`;
      }

      await takeOver();
      left = accountsWithoutObject();
      await pass();
      expect(left).toEqual([]);
      expect(await existing(gone)).toBe(0);
      for (const { token } of gone) expect(await signsIn(token)).toBe(false);
      const works: Record<string, boolean> = {};
      for (const [name, { token }] of Object.entries(found)) works[name] = await signsIn(token);
      expect(works).toEqual({ asStored: true, inCapitals: true, inSmallLetters: true, ofTodayInCapitals: true, text: true });
      const kept = await sql<{ id: string; item: string; level: string }[]>`
        SELECT a.id, i.item_id AS item, x.permission AS level FROM auth.service_accounts a
        JOIN auth.access x ON x.service_account_id = a.id JOIN inventory.item_access i ON i.access_id = x.id`;
      expect(new Map(kept.map(({ id, item, level }) => [id, { item, level }]))).toEqual(
        new Map([
          [found.inCapitals.id, { item: small.id, level: "write" }],
          [found.ofTodayInCapitals.id, { item: text.id, level: "write" }],
        ]),
      );
    });

    test.each<[string, () => Promise<unknown>]>([
      ["two old IDs that differ only in capital letters", () => Promise.all([addItem(FIRST), addItem(FIRST.toUpperCase())])],
      ["the old ID of one item that is the ID of another one today", () => Promise.all([addItem(FIRST), addItem("Crate-7", FIRST)])],
      ["one of the two items in the trash", () => Promise.all([addItem(FIRST), addItem("Crate-7", FIRST, true)])],
    ])("chooses no item and ends nothing: %s", async (_, addItems) => {
      await addItems();
      const account = await addAt(FIRST);
      await expect(takeOver()).rejects.toThrow(`Two items have the ID ${FIRST}`);
      expect(accountsWithoutObject()).toEqual([]);
      const [row] = await sql<{ waits: boolean }[]>`SELECT awaits_app AS waits FROM auth.service_accounts WHERE id = ${account.id}::uuid`;
      expect(row?.waits).toBe(true);
    });

    test("does not wait for an item whose name differs only in capital letters", async () => {
      await addItem("Crate");
      await addItem("crate");
      const account = await addAt("crate");
      await sql.begin(async (tx) => {
        await tx`SELECT 1 FROM inventory.items WHERE old_id = 'Crate' FOR UPDATE`;
        await takeOver();
      });
      expect(await signsIn(account.token)).toBe(true);
    });
  });

  test("two containers at the same time end each account once", async () => {
    const accounts = await addMissing(25);
    await startLibrary();
    const container = () => endMissingAccounts(left, () => false);
    expect(await Promise.all([container(), container()])).toEqual([[], []]);
    expect(await existing(accounts)).toBe(0);
    for (const { id } of accounts) expect(await entriesAbout(id)).toEqual(endOf("Import", "Import"));
  }, 30_000);

  test("an application that answers wrong or fails ends nothing, says so and tries again", async () => {
    const accounts = await addMissing(35);
    let answer = shelvesBefore.objects;
    await startLibrary({ ...shelvesBefore, objects: (tx, ids) => answer(tx, ids) });
    const before = await living();
    const wrong: [ServiceAccountsBefore["objects"], RegExp][] = [
      [
        async () => Promise.reject(new Error("The table of the shelves is locked")),
        /could not be looked up: The table of the shelves is locked/,
      ],
      [async (tx, ids) => (await shelvesBefore.objects(tx, ids)).slice(1), /did not say what became of/],
      // The last answer does not win, whichever it is.
      ...[
        ["today", null],
        [null, "today"],
      ].map((answers): [ServiceAccountsBefore["objects"], RegExp] => [
        async (_tx, ids) => ids.flatMap((before) => answers.map((id) => ({ before, id }))),
        /gave different answers for library\.bookcase\//,
      ]),
    ];
    for (const [objects, message] of wrong) {
      let asked = 0;
      answer = (tx, ids) => {
        asked++;
        return objects(tx, ids);
      };
      expect(await logged(pass)).toEqual([
        [expect.stringMatching(message), { type: "library.shelf", left: 35 }],
        [DONE, { type: "library.shelf", accounts: 0, left: 35, seconds: expect.any(Number) }],
      ]);
      expect(asked).toBe(3);
      expect(await living()).toEqual(before);
    }
    // One object that always fails does not keep the others from ending.
    const [failing] = left[0]!.accounts;
    answer = async (tx, ids) => {
      if (ids.includes(failing!.object_before)) throw new Error("This one fails");
      return shelvesBefore.objects(tx, ids);
    };
    await pass();
    expect(await existing(accounts)).toBe(10);
    // The same answer twice does no harm.
    answer = async (tx, ids) => [...(await shelvesBefore.objects(tx, ids)), ...(await shelvesBefore.objects(tx, ids))];
    await pass();
    expect(await existing(accounts)).toBe(0);
  }, 30_000);

  test("three failures under one old name do not keep the accounts under another one", async () => {
    const accounts = await addMissing(31);
    const crateId = crypto.randomUUID();
    const crate = await addAccount(crateId, { at: [LIBRARY, "crate"] });
    let fails = false;
    const objects: ServiceAccountsBefore["objects"] = async (tx, ids) => {
      if (fails && !ids.includes(crateId)) throw new Error("The table of the shelves is locked");
      return shelvesBefore.objects(tx, ids);
    };
    await start(async () => {
      for (const type of [shelvesBefore.type, "crate"]) await takeOverServiceAccounts(library, "shelf", { type, objects });
    });
    fails = true;
    await pass();
    expect(await existing(accounts)).toBe(31);
    expect(await existing([crate])).toBe(0);
    expect(left.map((task) => task.accounts.length)).toEqual([31]);
  });

  test("an application that hangs holds up neither another application nor people who change access, and loses its transaction", async () => {
    const accounts = await addMissing(1);
    await startLibrary();
    const asked = Promise.withResolvers<void>();
    hooks.before = () => {
      asked.resolve();
      // It never answers, not even after its transaction is over.
      return new Promise<void>(() => {});
    };
    let finished = false;
    const hanging = logged(pass).finally(() => {
      finished = true;
    });
    await asked.promise;
    hooks.before = undefined;

    await sql`INSERT INTO meters_sensors (id, old_id) VALUES ('sensor-1', 'old-sensor-1')`;
    const atSensor = await addAccount("old-sensor-1", { status: "waiting", at: [METERS, "meters_probe"] });
    await as(METERS, () => takeOverServiceAccounts(meters, "sensor", sensorsBefore));
    expect(await signsIn(atSensor.token)).toBe(true);
    await changeAccess();
    await sql.begin(async (tx) => {
      await tx`SET LOCAL lock_timeout = '1s'`;
      await tx`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${accounts[0]!.id}::uuid`;
      await tx`LOCK TABLE auth.service_account_groups, auth.access IN SHARE MODE`;
    });
    expect(finished).toBe(false);

    expect(await hanging).toEqual([
      [
        expect.stringMatching(
          /idle-in-transaction timeout \(25P03\).*ran no statement for 5 seconds.*The next pass tries again, and it can begin soon\. If .*, stop all containers of the application now$/,
        ),
        { type: "library.shelf", left: 1 },
      ],
      [DONE, { type: "library.shelf", accounts: 0, left: 1, seconds: expect.any(Number) }],
    ]);
    expect(await existing(accounts)).toBe(1);
    await pass();
    expect(await existing(accounts)).toBe(0);
  }, 30_000);

  test("a package that deletes waits for nobody and is ended after a second without a statement", async () => {
    const accounts = await addMissing(1);
    await startLibrary();
    await sql`CREATE TABLE public.limits (lock text, idle text)`.simple();
    try {
      await duringDeletion(
        "INSERT INTO public.limits VALUES (current_setting('lock_timeout'), current_setting('idle_in_transaction_session_timeout'));",
        pass,
      );
      expect(await existing(accounts)).toBe(0);
      const [limits] = await sql`SELECT lock, idle FROM public.limits`;
      expect({ ...limits }).toEqual({ lock: "1ms", idle: "1s" });
    } finally {
      await sql`DROP TABLE public.limits`.simple();
    }
  });

  test("a connection that ends in the middle of a deletion leaves every account whole, and the next pass ends them", async () => {
    const accounts = await addMissing(5);
    await startLibrary();
    const before = await living();
    let lines: unknown[][] = [];
    await duringDeletion("PERFORM pg_sleep(30);", async () => {
      const running = logged(pass);
      const endConnection = () =>
        sql<{ ended: boolean }[]>`SELECT pg_terminate_backend(pid, 5000) AS ended FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event = 'PgSleep'`;
      await until(async () => (await endConnection()).length > 0);
      lines = await running;
    });
    expect(lines[0]).toEqual([
      expect.stringContaining("Not all service accounts from before could be ended"),
      { type: "library.shelf", left: 5 },
    ]);
    expect(await living()).toEqual(before);
    expect(await sql`SELECT 1 FROM audit.events WHERE metadata->>'serviceAccountId' = ${accounts[0]!.id}`).toHaveLength(0);
    await pass();
    expect(await existing(accounts)).toBe(0);
  }, 30_000);

  test("the timer of the application ends them, and stops at once when the application stops", async () => {
    const accounts = await addMissing(3);
    await startLibrary();
    const people = await sql.reserve();
    await people`BEGIN`;
    await people`LOCK TABLE auth.service_account_groups IN SHARE MODE`;
    try {
      const lines = await logged(async () => {
        const blocked = triedTwice();
        const stop = startEndingServiceAccounts(20);
        await blocked;
        await stop();
      });
      expect(lines.at(-1)).toEqual([DONE, { type: "library.shelf", accounts: 0, left: 3, seconds: expect.any(Number) }]);
      expect(await existing(accounts)).toBe(3);
    } finally {
      await people`COMMIT`;
      people.release();
    }
    const stop = startEndingServiceAccounts(20);
    await until(async () => (await existing(accounts)) === 0);
    await stop();
  }, 30_000);

  test("a stop during the pause after a blocked attempt starts no new one", async () => {
    const accounts = await addMissing(3);
    await startLibrary();
    let asked = 0;
    hooks.before = () => void asked++;
    const people = await sql.reserve();
    await people`BEGIN`;
    await people`LOCK TABLE auth.service_account_groups IN SHARE MODE`;
    const pausing = Promise.withResolvers<void>();
    const { sleep } = Bun;
    const spy = spyOn(Bun, "sleep").mockImplementation((ms) => {
      if (ms === 500) pausing.resolve();
      return sleep(ms);
    });
    try {
      const stop = startEndingServiceAccounts(20);
      await pausing.promise;
      const stopping = stop();
      // Nothing blocks the next attempt any more.
      await people`COMMIT`;
      await stopping;
    } finally {
      spy.mockRestore();
      people.release();
    }
    expect(asked).toBe(1);
    expect(await existing(accounts)).toBe(3);
  });

  test("a stop while the application looks its objects up deletes nothing any more", async () => {
    const accounts = await addMissing(3);
    await startLibrary();
    let stopping: Promise<void> | undefined;
    const stop = startEndingServiceAccounts(20);
    const asked = Promise.withResolvers<void>();
    hooks.before = () => {
      stopping = stop();
      asked.resolve();
    };
    // A sequence keeps what it counted, also if the transaction is taken back.
    await sql`CREATE SEQUENCE public.deletions`.simple();
    try {
      await duringDeletion("PERFORM nextval('public.deletions');", async () => {
        await asked.promise;
        await stopping;
      });
      expect((await sql`SELECT is_called FROM public.deletions`)[0]).toEqual({ is_called: false });
    } finally {
      await sql`DROP SEQUENCE public.deletions`.simple();
    }
    expect(await existing(accounts)).toBe(3);
  });

  test("a stop while a package waits for its connection asks the application nothing any more", async () => {
    const accounts = await addMissing(3);
    await startLibrary();
    let asked = 0;
    hooks.before = () => void asked++;
    // The pass begins the package before the stop, and the package begins after it.
    let begun = false;
    await endMissingAccounts(left, () => {
      const stopped = begun;
      begun = true;
      return stopped;
    });
    expect(asked).toBe(0);
    expect(await existing(accounts)).toBe(3);
  });

  describe.each(["of this release", "of an older Core"])(
    "beside people who change access, with the trigger of the app bar %s",
    (trigger) => {
      beforeAll(async () => {
        if (trigger === "of this release") return;
        await sql`CREATE OR REPLACE TRIGGER rail_cache AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON auth.rail_shortcut_access
        FOR EACH STATEMENT EXECUTE FUNCTION auth.bump_rail_cache()`.simple();
        // Otherwise the test below would say nothing about the older trigger.
        const row = await sql.begin(async (tx) => {
          const [{ before }] = await tx<[{ before: string }]>`SELECT cache_version::text AS before FROM auth.rail_state`;
          await tx`DELETE FROM auth.rail_shortcut_access WHERE access_id = gen_random_uuid()`;
          const [{ after }] = await tx<[{ after: string }]>`SELECT cache_version::text AS after FROM auth.rail_state`;
          return { before, after };
        });
        expect(row.after).not.toBe(row.before);
      });
      afterAll(async () => {
        if (trigger !== "of this release") await migrateRailShortcuts();
      });

      test("an open change goes through first, and then the accounts end", async () => {
        const accounts = await addMissing(3);
        await startLibrary();
        let running: Promise<void> | undefined;
        await changeAccess(async () => {
          // The change holds the memberships. It still has to remove an access and to write the state of the app bar.
          const blocked = triedTwice();
          running = pass();
          await blocked;
          expect(await existing(accounts)).toBe(3);
        });
        await running;
        expect(await existing(accounts)).toBe(0);
      }, 30_000);

      test("a change that comes while accounts are deleted waits for the package and goes through", async () => {
        const accounts = await addMissing(3);
        await startLibrary();
        let running: Promise<void> | undefined;
        await duringDeletion("PERFORM pg_sleep(0.3);", async () => {
          running = pass();
          await deleting();
          await changeAccess();
          await running;
        });
        expect(await existing(accounts)).toBe(0);
      }, 30_000);

      test("an administrator who saves the app bar goes through, also if the job needs it only after a while", async () => {
        const accounts = await addMissing(1);
        await shareShortcut(accounts[0]!);
        await startLibrary();
        const admin = buildProjectedUser({ id: person, provider: "local", profile: "user", effective_admin: true });
        const [state] = await sql<{ revision: number }[]>`SELECT revision FROM auth.rail_state`;
        // The job holds the access of the account by then, and does not need the state of the bar yet.
        await duringDeletion(
          `PERFORM pg_sleep(${LATE});`,
          async () => {
            const running = pass();
            await deleting();
            const saved = await railShortcuts.save(admin, {
              revision: state!.revision,
              entries: [{ shortcut: { id: "handbook", kind: "app", appId: LIBRARY }, access: [] }],
            });
            expect(saved.revision).toBe(state!.revision + 1);
            await running;
          },
          "auth.access",
        );
        expect(await existing(accounts)).toBe(0);
      }, 30_000);

      test.each([
        ["the state of the app bar", 0],
        ["the state of the app bar", LATE],
        ["a program of the account", LATE],
      ])(
        "whoever holds %s goes through if the job needs it after %d s",
        async (what, pause) => {
          const accounts = await addMissing(1, { client: true });
          await shareShortcut(accounts[0]!);
          await startLibrary();
          const other = await sql.reserve();
          await other`BEGIN`;
          if (what === "a program of the account")
            await other`SELECT 1 FROM oauth.clients WHERE service_account_id = ${accounts[0]!.id}::uuid FOR UPDATE`;
          else await other`UPDATE auth.rail_state SET cache_version = gen_random_uuid() WHERE singleton`;
          let running: Promise<void> | undefined;
          await duringDeletion(`PERFORM pg_sleep(${pause});`, async () => {
            try {
              const blocked = triedTwice();
              running = pass();
              await (pause ? deleting() : blocked);
              // Needs the memberships that the job holds while it deletes.
              await other`LOCK TABLE auth.service_account_groups IN SHARE MODE`;
            } finally {
              await other`COMMIT`;
              other.release();
            }
            await running;
          });
          expect(await existing(accounts)).toBe(0);
        },
        30_000,
      );

      test("nobody fails while many accounts end", async () => {
        const accounts = await addMissing(60);
        await startLibrary();
        let running = true;
        let changes = 0;
        const people = Array.from({ length: 3 }, async () => {
          while (running) {
            await changeAccess();
            changes++;
            await Bun.sleep(50);
          }
        });
        const job = (async () => {
          while (left.length) await pass();
        })().finally(() => {
          running = false;
        });
        await Promise.all([job, ...people]);
        expect(changes).toBeGreaterThan(0);
        expect(await existing(accounts)).toBe(0);
      }, 60_000);
    },
  );

  describe("a whole start of the application", () => {
    const env = () => ({
      DATABASE_URL: database!.url,
      NATS_SERVERS: requireInfraUrl("nats"),
      REDIS_URL: requireInfraUrl("valkey"),
      NODE_ENV: "production",
      SYNC_NAMESPACE: testSyncNamespace("account-end"),
      SYNC_REPLICAS: "1",
      PORT: "0",
    });

    test("is ready although the job hangs, a second container too, and after a kill the next one goes on", async () => {
      const { id, oldId } = await addShelf();
      const takenOver = await addAccount(oldId, { status: "waiting" });
      const accounts = await addMissing(15);
      const own = env();
      // The first lookup is the one of the takeover, the second one ends ten accounts, and in the third one it hangs.
      const first = await libraryProcess(own, ["objects", "3", "start", "20"], ["stopped here", "ready"]);
      try {
        expect(await signsIn(takenOver.token)).toBe(true);
        // The start of the application says it, before the shorter time of this test begins.
        expect(first.output.slice(0, first.output.indexOf("\nready"))).toContain("They end with their keys in 10 minutes");
        expect(await existing(accounts)).toBe(5);
        const second = await libraryProcess(own, ["objects", "99", "start", "20"], ["ready", DONE]);
        expect(await existing(accounts)).toBe(0);
        await second.stop();
      } finally {
        await first.stop();
      }
      for (const account of accounts) expect(await entriesAbout(account.id)).toEqual(endOf("Import", "Import"));
      expect(await sql`SELECT 1 FROM library_shelves WHERE id = ${id}`).toHaveLength(1);
    }, 90_000);

    test("that is killed in the middle leaves whole packages, and the next start ends the rest", async () => {
      const accounts = await addMissing(15);
      const first = await libraryProcess(env(), ["objects", "3", "start", "20"], ["stopped here", "ready"]);
      await first.kill();
      expect(await existing(accounts)).toBe(5);
      for (const { id } of accounts) expect((await entriesAbout(id)).length).toBe((await existing([{ id }])) ? 0 : 2);
      await startLibrary();
      expect(left.map((task) => task.accounts.length)).toEqual([5]);
      await pass();
      expect(await existing(accounts)).toBe(0);
    }, 90_000);
  });
});
