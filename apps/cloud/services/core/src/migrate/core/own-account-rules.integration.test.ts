import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccounts } from "@k2b/cloud/services";
import { replaceTrigger } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { migrate } from "./own-account-rules";

databaseSuite()("an account of a person with rights of its own has only keys without scopes and no mandate", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let person = "";
  let count = 0;
  const idOf = (rows: { id: string }[]) => {
    const id = rows[0]?.id;
    if (!id) throw new Error("The row is missing");
    return id;
  };
  beforeAll(async () => {
    database = await useMigratedDatabase("own_account_rules");
    person = idOf(
      await sql`INSERT INTO auth.users (uid, provider, profile, display_name) VALUES ('own-rules', 'local', 'user', 'Example Person') RETURNING id`,
    );
  }, 60_000);
  afterAll(async () => {
    await database?.drop();
  });

  // Everything here is written by hand: the rule holds for every writer, not only for the functions of this version.
  const own = async () => {
    const created = await serviceAccounts.createOwnOfPerson({ name: `Own ${++count}`, userId: person });
    if (!created.ok) throw new Error(created.error.message);
    return created.data.id;
  };
  const others: Record<string, () => Promise<string>> = {
    "with all rights of its person": async () =>
      idOf(
        await sql`INSERT INTO auth.service_accounts (name, kind, delegated_user_id) VALUES ('Personal', 'user_delegated', ${person}::uuid) RETURNING id`,
      ),
    "of an object": async () =>
      idOf(
        await sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
          VALUES ('Object', 'resource_bound', 'inventory', 'item', ${`item-${++count}`}) RETURNING id`,
      ),
    "of the organization": async () =>
      idOf(await sql`INSERT INTO auth.service_accounts (name, kind) VALUES (${`Organization ${++count}`}, 'agent') RETURNING id`),
  };
  const addKey = (account: string, scopes: "NULL" | "'{}'" | "'{read}'", db: SQL = sql) =>
    db
      .unsafe<{ id: string }[]>(
        `INSERT INTO auth.service_account_credentials (service_account_id, name, token_prefix, secret_hash, scopes)
         VALUES ('${account}', 'Example', 'own-rules-${++count}', 'hash', ${scopes}) RETURNING id`,
      )
      .execute();
  const addMandate = (subject: { account: string } | { user: string }, db: SQL = sql) =>
    db<
      { id: string }[]
    >`INSERT INTO auth.mandates (subject_kind, subject_user_id, subject_service_account_id, owner_app_id, workload_type, workload_id, policy)
      VALUES (${"user" in subject ? "user" : "service_account"}, ${"user" in subject ? subject.user : null}::uuid,
        ${"account" in subject ? subject.account : null}::uuid, 'inventory', 'inventory.job', ${`job-${++count}`}, '{"version": 1}'::jsonb) RETURNING id`.execute();
  const toOwn = (account: string, db: SQL = sql) =>
    db`UPDATE auth.service_accounts SET kind = NULL, delegated_user_id = NULL, owned_by_user_id = ${person}::uuid, account_access = 'own'
      WHERE id = ${account}::uuid`.execute();
  const refused = { errno: "23514", message: expect.stringContaining("rights of its own") };
  const olderView = { errno: "25000" };

  test("a new key with scopes and a new mandate are refused, a key without scopes is not", async () => {
    const account = await own();
    for (const scopes of ["'{}'", "'{read}'"] as const) await expect(addKey(account, scopes)).rejects.toMatchObject(refused);
    await expect(addMandate({ account })).rejects.toMatchObject(refused);
    await addKey(account, "NULL");
  });

  test("a change of a key, a mandate or the account does not get around it", async () => {
    const account = await own();
    const key = idOf(await addKey(account, "NULL"));
    await expect(
      sql`UPDATE auth.service_account_credentials SET scopes = '{read}' WHERE id = ${key}::uuid`.execute(),
    ).rejects.toMatchObject(refused);

    const personal = await others["with all rights of its person"]!();
    const limited = idOf(await addKey(personal, "'{read}'"));
    await expect(
      sql`UPDATE auth.service_account_credentials SET service_account_id = ${account}::uuid WHERE id = ${limited}::uuid`.execute(),
    ).rejects.toMatchObject(refused);
    await expect(toOwn(personal)).rejects.toMatchObject(refused);

    const ofPerson = idOf(await addMandate({ user: person }));
    await expect(
      sql`UPDATE auth.mandates SET subject_kind = 'service_account', subject_user_id = NULL, subject_service_account_id = ${account}::uuid
        WHERE id = ${ofPerson}::uuid`.execute(),
    ).rejects.toMatchObject(refused);
    const agent = await others["of the organization"]!();
    const ofAgent = idOf(await addMandate({ account: agent }));
    await expect(
      sql`UPDATE auth.mandates SET subject_service_account_id = ${account}::uuid WHERE id = ${ofAgent}::uuid`.execute(),
    ).rejects.toMatchObject(refused);
    await expect(toOwn(agent)).rejects.toMatchObject(refused);

    // Without a key with scopes and without a mandate nothing stands against it.
    const free = await others["with all rights of its person"]!();
    await addKey(free, "NULL");
    await toOwn(free);
    await expect(addKey(free, "'{read}'")).rejects.toMatchObject(refused);
  });

  const adding = {
    "a key with scopes": (account: string, db: SQL) => addKey(account, "'{read}'", db),
    "a mandate": (account: string, db: SQL) => addMandate({ account }, db),
  };
  /** Starts `second` while the transaction of `first` is open, and lets `first` end only when `second` waits for it. */
  const race = async (first: (db: SQL) => Promise<unknown>, second: (db: SQL) => Promise<unknown>) => {
    const waiting = Promise.withResolvers<number>();
    let later: Promise<unknown> = Promise.resolve();
    await sql.begin(async (tx) => {
      await first(tx);
      later = sql.begin(async (db) => {
        const [me] = await db<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        waiting.resolve(me!.pid);
        await second(db);
      });
      later.catch(() => {});
      const pid = await waiting.promise;
      const deadline = Date.now() + 5_000;
      while (!(await sql`SELECT 1 FROM pg_locks WHERE pid = ${pid} AND NOT granted`).length) {
        if (Date.now() > deadline) throw new Error("The second transaction does not wait");
        await Bun.sleep(10);
      }
    });
    return later;
  };
  test.each(Object.entries(adding))("%s and the change of its account at the same time: the later one is refused", async (_name, add) => {
    const changed = await others["with all rights of its person"]!();
    await expect(
      race(
        (db) => toOwn(changed, db),
        (db) => add(changed, db),
      ),
    ).rejects.toMatchObject(refused);
    const used = await others["with all rights of its person"]!();
    await expect(
      race(
        (db) => add(used, db),
        (db) => toOwn(used, db),
      ),
    ).rejects.toMatchObject(refused);
  });

  test.each(["REPEATABLE READ", "SERIALIZABLE"])(
    "a transaction with an older view of the data (%s) does not get around it",
    async (level) => {
      for (const add of Object.values(adding)) {
        const withOlderView = (meanwhile: () => Promise<unknown>, then: (db: SQL) => Promise<unknown>) =>
          sql.begin(`ISOLATION LEVEL ${level}`, async (db) => {
            await db`SELECT count(*) FROM auth.service_accounts`;
            await meanwhile();
            await then(db);
          });
        let account = "";
        const create = async () => {
          account = await own();
        };
        await expect(withOlderView(create, (db) => add(account, db))).rejects.toMatchObject(olderView);

        const changed = await others["with all rights of its person"]!();
        const during = withOlderView(
          () => toOwn(changed),
          (db) => add(changed, db),
        );
        await expect(during).rejects.toMatchObject({ errno: "40001" });

        const used = await others["with all rights of its person"]!();
        await expect(
          withOlderView(
            () => add(used, sql),
            (db) => toOwn(used, db),
          ),
        ).rejects.toMatchObject(olderView);
      }
    },
  );

  test.each(Object.entries(others))("an account %s keeps its keys with and without scopes and its mandates", async (_name, create) => {
    const account = await create();
    const key = idOf(await addKey(account, "'{read}'"));
    await sql`UPDATE auth.service_account_credentials SET scopes = NULL WHERE id = ${key}::uuid`;
    await sql`UPDATE auth.service_account_credentials SET scopes = '{}' WHERE id = ${key}::uuid`;
    await addKey(account, "NULL");
    const mandate = idOf(await addMandate({ account }));
    await sql`UPDATE auth.mandates SET subject_service_account_id = ${await create()}::uuid WHERE id = ${mandate}::uuid`;
    await sql`UPDATE auth.service_accounts SET name = 'Renamed', status = 'disabled' WHERE id = ${account}::uuid`;
  });

  test("a second start changes nothing and leaves rows from before alone", async () => {
    const account = await own();
    await sql`ALTER TABLE auth.mandates DISABLE TRIGGER own_account_without_mandate`.simple();
    const before = idOf(await addMandate({ account }));
    await sql`ALTER TABLE auth.mandates ENABLE TRIGGER own_account_without_mandate`.simple();
    const triggers = () =>
      sql`SELECT oid::text, tgname, pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE starts_with(tgname, 'own_account_') ORDER BY tgname`;
    const installed = await triggers();
    expect(installed).toHaveLength(3);
    await migrate();
    expect(await triggers()).toEqual(installed);
    expect(await sql`SELECT id FROM auth.mandates WHERE id = ${before}::uuid`).toHaveLength(1);
    for (const { tgname, definition } of installed as { tgname: string; definition: string }[]) {
      const table = definition.match(/ ON (\S+) /)![1]!;
      expect(await replaceTrigger(sql, table, tgname, definition), tgname).toBe(false);
    }
  });
});
