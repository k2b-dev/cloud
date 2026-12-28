// What stays of a deleted service account, for an application whose database role knows nothing of the table, and when
// an account and its person are deleted at the same moment.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { SQL } from "bun";
import { migrate } from "../../../apps/cloud/services/core/src/migrate/core/deleted-service-accounts";
import { bindPlatformClients, createSql, redis, sql } from "../../../packages/cloud/src/runtime/clients";
import { resolveHistoryActors } from "../../../packages/cloud/src/server";
import { audit } from "../../../packages/cloud/src/services";
import { historyActorLabel } from "../../../packages/cloud/src/shared";
import { databaseSuite, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

databaseSuite()("the names of deleted service accounts", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  // Roles belong to the whole server, so each run has its own.
  const role = `application_${crypto.randomUUID().slice(0, 8)}`;
  let number = 0;

  beforeAll(async () => {
    database = await useMigratedDatabase("deleted_service_accounts");
    // A role from before the upgrade: every right on everything, except on what this migration adds.
    await sql.unsafe(`CREATE ROLE ${role} NOLOGIN`).simple();
    for (const { name } of await sql<{ name: string }[]>`
      SELECT nspname AS name FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'`)
      await sql
        .unsafe(
          `GRANT USAGE ON SCHEMA "${name}" TO ${role};
          GRANT ALL ON ALL TABLES IN SCHEMA "${name}" TO ${role};
          GRANT ALL ON ALL SEQUENCES IN SCHEMA "${name}" TO ${role}`,
        )
        .simple();
    await sql.unsafe(`REVOKE ALL ON auth.deleted_service_accounts FROM ${role}`).simple();
  });
  afterAll(async () => {
    if (!database) return;
    await sql.unsafe(`DROP OWNED BY ${role}; DROP ROLE ${role}`).simple();
    await database.drop();
  });

  const createPerson = async () => {
    const uid = `person-${++number}`;
    const [person] = await sql<{ id: string }[]>`
      INSERT INTO auth.users(uid, provider, profile, display_name) VALUES (${uid}, 'local', 'user', ${uid}) RETURNING id`;
    return person!.id;
  };
  const keyOf = async (personId: string) => {
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts(name, kind, delegated_user_id)
      VALUES (${`Key ${++number}`}, 'user_delegated', ${personId}::uuid) RETURNING id`;
    return account!.id;
  };
  const ownOf = async (personId: string) => {
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts(name, owned_by_user_id, account_access)
      VALUES (${`Own ${++number}`}, ${personId}::uuid, 'own') RETURNING id`;
    return account!.id;
  };
  const accountOfObject = async (name: string) => {
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts(name, kind, app_id, resource_type, resource_id)
      VALUES (${name}, 'resource_bound', 'inventory', 'item', ${`item-${++number}`}) RETURNING id`;
    return account!.id;
  };
  const deleteAccount = (db: SQL, id: string) => db`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid RETURNING id`;
  const deletePerson = (db: SQL, id: string) => db`DELETE FROM auth.users WHERE id = ${id}::uuid RETURNING id`;
  const keptOf = async (personId: string) => sql`SELECT id FROM auth.deleted_service_accounts WHERE person_id = ${personId}::uuid`;
  const refused = async (work: PromiseLike<unknown>) => {
    try {
      await work;
      return null;
    } catch (error) {
      return error instanceof SQL.PostgresError ? error.errno : error;
    }
  };

  test("a role without a right on the kept names deletes accounts and people, and reads after one grant", async () => {
    const anna = await createPerson();
    const gone = await keyOf(anna);
    const goneOwn = await ownOf(anna);
    const ben = await createPerson();
    const bens = await keyOf(ben);
    const object = await accountOfObject("Import");
    const action = "test.deleted-service-account";
    await sql`INSERT INTO audit.events(action, outcome, actor_account_kind, actor_account_id)
      VALUES (${action}, 'allowed', 'service_account', ${object}::uuid)`;

    const application = createSql({ max: 1 });
    try {
      await application.unsafe(`SET ROLE ${role}`);
      for (const id of [gone, goneOwn, bens, object]) expect(await deleteAccount(application, id)).toHaveLength(1);
      expect(await keptOf(anna)).toHaveLength(2);
      // Two more accounts that go only with the person.
      const [cascaded, cascadedOwn] = [await keyOf(anna), await ownOf(anna)];
      expect(await deletePerson(application, anna)).toHaveLength(1);
      expect(await sql`SELECT 1 FROM auth.service_accounts WHERE id IN (${cascaded}::uuid, ${cascadedOwn}::uuid)`).toHaveLength(0);
      expect(await keptOf(anna)).toHaveLength(0);
      expect(await keptOf(ben)).toHaveLength(1);

      // It can neither write a name itself nor borrow the function for a table of its own.
      expect(
        await refused(application`INSERT INTO auth.deleted_service_accounts(id, name, kind, access)
          VALUES (gen_random_uuid(), 'Made up', 'agent', 'own')`),
      ).toBe("42501");
      await application`CREATE TEMPORARY TABLE mine(id uuid, name text, kind text, owned_by_user_id uuid, account_access text)`;
      for (const name of ["keep_service_account_name", "drop_service_account_names"])
        expect(
          await refused(application.unsafe(`CREATE TRIGGER mine AFTER DELETE ON mine FOR EACH ROW EXECUTE FUNCTION auth.${name}()`)),
        ).toBe("42501");

      // The documented grant is all that a history and the search of the audit log need.
      const restore = bindPlatformClients({ sql: application, redis });
      const read = async () => {
        const [named] = await resolveHistoryActors([{ account: { kind: "service_account", id: object } }], { locale: "en" });
        const found = await audit.list({ filter: { action, search: "import" } });
        return { label: historyActorLabel(named!, "en"), found: found.items.length };
      };
      try {
        expect(await refused(read())).toBe("42501");
      } finally {
        restore();
      }
      await sql.unsafe(`GRANT SELECT ON auth.deleted_service_accounts TO ${role}`).simple();
      const again = bindPlatformClients({ sql: application, redis });
      try {
        expect(await read()).toEqual({ label: "Import", found: 1 });
      } finally {
        again();
      }
    } finally {
      await application.close({ timeout: 0 });
    }
  });

  test("a role that changes people needs to read the service accounts, and nothing more", async () => {
    const person = await createPerson();
    await ownOf(person);
    const [group] = await sql<{ id: string }[]>`
      INSERT INTO auth.groups(cn, name, provider) VALUES (${role}, ${role}, 'local') RETURNING id`;
    const [entry] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id, permission) VALUES (${person}::uuid, 'read') RETURNING id`;
    await sql.unsafe(`REVOKE ALL ON auth.service_accounts FROM ${role}`).simple();
    const application = createSql({ max: 1 });
    const changes: Record<string, () => PromiseLike<unknown>> = {
      "remove a permission": () => application`DELETE FROM auth.access WHERE id = ${entry!.id}::uuid`,
      "join a group": () => application`INSERT INTO auth.user_groups_v2(user_id, group_id) VALUES (${person}::uuid, ${group!.id}::uuid)`,
      expire: () => application`UPDATE auth.users SET account_expires = now() + interval '1 day' WHERE id = ${person}::uuid`,
      lock: () => application`UPDATE auth.users SET status = 'locked' WHERE id = ${person}::uuid`,
      delete: () => application`DELETE FROM auth.users WHERE id = ${person}::uuid`,
    };
    try {
      await application.unsafe(`SET ROLE ${role}`);
      for (const [name, change] of Object.entries(changes)) expect(await refused(change()), name).toBe("42501");
      await sql.unsafe(`GRANT SELECT ON auth.service_accounts TO ${role}`).simple();
      for (const [name, change] of Object.entries(changes)) expect(await refused(change()), name).toBeNull();
    } finally {
      await application.close({ timeout: 0 });
      await sql.unsafe(`GRANT ALL ON auth.service_accounts TO ${role}`).simple();
    }
  });

  test("an account and its person are deleted at the same moment: both work and no name is left", async () => {
    const [one, two] = [createSql({ max: 1 }), createSql({ max: 1 })];
    try {
      for (const connection of [one, two]) await connection`SET lock_timeout = '5s'`;

      // The person is locked first, as their deletion does. The deletion of the account must not wait for that row.
      const anna = await createPerson();
      const key = await keyOf(anna);
      const accountDeleted = Promise.withResolvers<void>();
      const accountMayEnd = Promise.withResolvers<void>();
      const personLocked = Promise.withResolvers<void>();
      const person = two.begin(async (tx) => {
        await tx`SELECT 1 FROM auth.users WHERE id = ${anna}::uuid FOR UPDATE`;
        personLocked.resolve();
        await accountDeleted.promise;
        const deletion = deletePerson(tx, anna).execute();
        // The cascade now waits for the account, whose name the other transaction has written but not committed.
        for (;;) {
          const [waiting] = await sql<{ waiting: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0) AS waiting`;
          if (waiting!.waiting) break;
          await Bun.sleep(5);
        }
        accountMayEnd.resolve();
        expect(await deletion).toHaveLength(1);
      });
      await personLocked.promise;
      const account = one.begin(async (tx) => {
        expect(await deleteAccount(tx, key)).toHaveLength(1);
        accountDeleted.resolve();
        await accountMayEnd.promise;
      });
      await Promise.all([account, person]);
      expect(await keptOf(anna)).toHaveLength(0);

      // Without any order, as two people would do it.
      for (let round = 0; round < 25; round += 1) {
        const personId = await createPerson();
        const accountId = await keyOf(personId);
        await Promise.all([deleteAccount(one, accountId), deletePerson(two, personId)]);
        expect(await sql`SELECT 1 FROM auth.users WHERE id = ${personId}::uuid`).toHaveLength(0);
        expect(await keptOf(personId)).toHaveLength(0);
      }
    } finally {
      await Promise.all([one, two].map((connection) => connection.close({ timeout: 0 })));
    }
  }, 60_000);

  test("a table from before, which wanted a kind, accepts the account of a person with rights of its own after the migration", async () => {
    const kept = await accountOfObject("Kept from before");
    await sql`DELETE FROM auth.deleted_service_accounts`;
    await sql`ALTER TABLE auth.deleted_service_accounts ALTER COLUMN kind SET NOT NULL`.simple();
    expect(await deleteAccount(sql, kept)).toHaveLength(1);
    const person = await createPerson();
    const own = await ownOf(person);
    expect(await refused(deleteAccount(sql, own))).toBe("23502");

    await migrate();
    expect(await deleteAccount(sql, own)).toHaveLength(1);
    const names = await sql<{ id: string; kind: string | null }[]>`SELECT id, kind FROM auth.deleted_service_accounts ORDER BY deleted_at`;
    expect(names).toEqual([
      { id: kept, kind: "resource_bound" },
      { id: own, kind: null },
    ]);
  });

  test("another start of Core changes nothing", async () => {
    const triggers = () => sql`SELECT oid, xmin, tgname FROM pg_trigger WHERE tgname LIKE 'service_account_name%' ORDER BY tgname`;
    const before = await triggers();
    expect(before).toHaveLength(2);
    await migrate();
    expect(await triggers()).toEqual(before);
  });
});
