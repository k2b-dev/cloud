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
    >`INSERT INTO auth.mandates (subject_kind, subject_user_id, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
      VALUES (${"user" in subject ? "user" : "service_account"}, ${"user" in subject ? subject.user : null}::uuid,
        ${"account" in subject ? subject.account : null}::uuid, 'inventory', 'inventory.job', ${`job-${++count}`}, '{"version": 1}'::jsonb, ${person}::uuid) RETURNING id`.execute();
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
  const race = async (first: (db: SQL) => Promise<unknown>, second: (db: SQL) => Promise<unknown>, level = "READ COMMITTED") => {
    const waiting = Promise.withResolvers<number>();
    let later: Promise<unknown> = Promise.resolve();
    await sql.begin(async (tx) => {
      await first(tx);
      later = sql.begin(`ISOLATION LEVEL ${level}`, async (db) => {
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
        // Its foreign key does not find an account that came later.
        await expect(withOlderView(create, (db) => add(account, db))).rejects.toMatchObject({ errno: "23503" });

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

  /** A part of a statement. It brings a key or a mandate to the account `id` of the rows in `source`. */
  type Step = (source: string) => string;
  const newKey =
    (scopes: "NULL" | "'{read}'"): Step =>
    (source) =>
      `INSERT INTO auth.service_account_credentials (service_account_id, name, token_prefix, secret_hash, scopes)
        SELECT id, 'Example', 'own-rules-${++count}', 'hash', ${scopes} FROM ${source} RETURNING service_account_id AS id`;
  const newAccount: Step = (source) =>
    `INSERT INTO auth.service_accounts (id, name, kind, owned_by_user_id, account_access)
      SELECT id, 'Own', NULL, '${person}', 'own' FROM ${source} RETURNING id`;
  const bringing: Record<string, () => Promise<Step>> = {
    "a new key with scopes": async () => newKey("'{read}'"),
    "a new key of an app": async () => (source) =>
      `INSERT INTO auth.service_account_credentials (service_account_id, name, kind, public_key, fingerprint)
        SELECT id, 'Example', 'app_key', '${"A".repeat(43)}', '${"a".repeat(32)}' FROM ${source} RETURNING service_account_id AS id`,
    "a new mandate": async () => (source) =>
      `INSERT INTO auth.mandates (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
        SELECT 'service_account', id, 'inventory', 'inventory.job', 'job-${++count}', '{"version": 1}', '${person}'::uuid FROM ${source}
        RETURNING subject_service_account_id AS id`,
    "a key with scopes of another account": async () => {
      const key = idOf(await addKey(await others["of the organization"]!(), "'{read}'"));
      return (source) => `UPDATE auth.service_account_credentials SET service_account_id = source.id FROM ${source}
        WHERE service_account_credentials.id = '${key}' RETURNING service_account_id AS id`;
    },
    "a mandate of another account": async () => {
      const mandate = idOf(await addMandate({ account: await others["of the organization"]!() }));
      return (source) => `UPDATE auth.mandates SET subject_service_account_id = source.id FROM ${source}
        WHERE mandates.id = '${mandate}' RETURNING subject_service_account_id AS id`;
    },
  };
  const ways = Object.keys(bringing);
  /** Another rule can refuse the key of an app before this one, with the same code and a text of its own. */
  const refusedFor = (way: string) =>
    way === "a new key of an app"
      ? { errno: "23514", message: expect.stringMatching(/rights of its own|^App keys require a cloud\.app account$/) }
      : refused;
  const upserted: Step = (source) =>
    `INSERT INTO auth.service_accounts (id, name, kind, owned_by_user_id, account_access)
      SELECT id, 'Own', NULL, '${person}', 'own' FROM ${source}
      ON CONFLICT (id) DO UPDATE SET kind = NULL, delegated_user_id = NULL,
        owned_by_user_id = EXCLUDED.owned_by_user_id, account_access = EXCLUDED.account_access RETURNING id`;
  const personal = () => others["with all rights of its person"]!();
  /** The ways in which one statement can make an account of a person with rights of its own. */
  const making: { name: string; changes: boolean; id: () => Promise<string>; step: Step }[] = [
    { name: "INSERT", changes: false, id: async () => crypto.randomUUID(), step: newAccount },
    { name: "ON CONFLICT that adds", changes: false, id: async () => crypto.randomUUID(), step: upserted },
    { name: "ON CONFLICT that changes", changes: true, id: personal, step: upserted },
    {
      name: "UPDATE",
      changes: true,
      id: personal,
      step: (source) =>
        `UPDATE auth.service_accounts SET kind = NULL, delegated_user_id = NULL, owned_by_user_id = '${person}', account_access = 'own'
          FROM ${source} WHERE service_accounts.id = source.id RETURNING service_accounts.id`,
    },
  ];
  const LEVELS = ["READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE"];
  const the = (id: string) => `(VALUES ('${id}'::uuid)) AS source(id)`;
  /** One statement that does `steps` in this order, each for the account of the one before. */
  const inOneStatement = (id: string, first: Step, ...steps: Step[]) => {
    const parts = steps.reduce((all, step, index) => [...all, step(`step${index} AS source`)], [first(the(id))]);
    return `WITH ${parts.map((part, index) => `step${index} AS (${part})`).join(", ")} SELECT id FROM step${steps.length}`;
  };
  const at = (level: string, statement: string) => sql.begin(`ISOLATION LEVEL ${level}`, (db) => db.unsafe(statement).execute());
  const isOwn = async (id: string) =>
    (await sql`SELECT 1 FROM auth.service_accounts WHERE id = ${id}::uuid AND account_access = 'own'`).length > 0;

  test.each(LEVELS.flatMap((level) => ways.map((way) => [way, level] as const)))(
    "%s and its account in one statement are refused in both orders (%s)",
    async (way, level) => {
      for (const { name, changes, id: prepare, step } of making) {
        for (const accountFirst of [true, false]) {
          const id = await prepare();
          const bring = await bringing[way]!();
          const statement = accountFirst ? inOneStatement(id, step, bring) : inOneStatement(id, bring, step);
          // A change of an account needs READ COMMITTED. Whatever the statement wrote first is checked first.
          const first = changes && accountFirst && level !== "READ COMMITTED" && way !== "a new key of an app";
          const expected = first ? olderView : refusedFor(way);
          await expect(at(level, statement), `${name}, account first: ${accountFirst}`).rejects.toMatchObject(expected);
          expect(await isOwn(id)).toBe(false);
        }
      }
    },
  );

  test.each(LEVELS)("an account, a key and a mandate in one statement are refused in every order (%s)", async (level) => {
    for (const scopes of ["NULL", "'{read}'"] as const) {
      const key = newKey(scopes);
      const mandate = await bringing["a new mandate"]!();
      for (const steps of [
        [newAccount, key, mandate],
        [key, newAccount, mandate],
        [key, mandate, newAccount],
        [mandate, key, newAccount],
      ] as const) {
        const id = crypto.randomUUID();
        await expect(at(level, inOneStatement(id, ...steps))).rejects.toMatchObject(refused);
        expect(await isOwn(id)).toBe(false);
      }
    }
  });

  test.each(LEVELS)("an account can be created at %s, alone or with a key without scopes in the same statement", async (level) => {
    for (const steps of [[newAccount], [newAccount, newKey("NULL")], [newKey("NULL"), newAccount], [upserted, newKey("NULL")]] as const) {
      const id = crypto.randomUUID();
      const [first, ...rest] = steps;
      await at(level, inOneStatement(id, first, ...rest));
      expect(await isOwn(id)).toBe(true);
    }
  });

  test.each(ways)("%s is refused when another transaction adds the account while the statement runs", async (way) => {
    const id = crypto.randomUUID();
    const bring = await bringing[way]!();
    const lock = ++count;
    // The row is written, then the statement waits. The account comes before the statement ends and the foreign key is checked.
    const meanwhile = race(
      async (db) => {
        await db`SELECT pg_advisory_xact_lock(${lock})`;
        await db.unsafe(newAccount(the(id)));
      },
      (db) => db.unsafe(`WITH brought AS (${bring(the(id))}) SELECT pg_advisory_xact_lock(${lock}) FROM brought`).execute(),
    );
    await expect(meanwhile).rejects.toMatchObject(refusedFor(way));
    expect(await sql`SELECT 1 FROM auth.service_account_credentials WHERE service_account_id = ${id}::uuid`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM auth.mandates WHERE subject_service_account_id = ${id}::uuid`).toHaveLength(0);
  });

  const idKept = { errno: "23514", message: "The ID of a service account never changes. Create a new account instead." };
  /** A personal account whose key gets scopes later. */
  const withKey = async () => {
    const id = await personal();
    const key = idOf(await addKey(id, "NULL"));
    const limit = (db: SQL) => db`UPDATE auth.service_account_credentials SET scopes = '{read}' WHERE id = ${key}::uuid`.execute();
    const scopes = async () => (await sql`SELECT scopes FROM auth.service_account_credentials WHERE id = ${key}::uuid`)[0]?.scopes;
    return { id, limit, scopes };
  };
  const withAnotherId = (id: string) =>
    `UPDATE auth.service_accounts SET id = '${crypto.randomUUID()}' WHERE id = '${id}' RETURNING '${id}'::uuid AS id`;
  /** The ways in which one statement could bring an account with rights of its own to the id of another account. */
  const takingOver: Record<string, (id: string) => Promise<string>> = {
    "a new account": async (id) => `WITH away AS (${withAnotherId(id)}) ${newAccount("away")}`,
    "ON CONFLICT": async (id) => `WITH away AS (${withAnotherId(id)}) ${upserted("away")}`,
    "an existing account": async (id) => `WITH away AS (${withAnotherId(id)})
      UPDATE auth.service_accounts SET id = away.id FROM away WHERE service_accounts.id = '${await own()}'`,
  };

  test.each(LEVELS)("the id of an account never changes, whatever account it is (%s)", async (level) => {
    for (const create of [own, ...Object.values(others)]) {
      const id = await create();
      await expect(at(level, withAnotherId(id))).rejects.toMatchObject(idKept);
      await expect(
        at(
          level,
          `INSERT INTO auth.service_accounts (id, name, kind) VALUES ('${id}', 'Example ${++count}', 'agent')
            ON CONFLICT (id) DO UPDATE SET id = '${crypto.randomUUID()}'`,
        ),
      ).rejects.toMatchObject(idKept);
      await at(level, `UPDATE auth.service_accounts SET id = '${id}', name = 'Renamed ${++count}' WHERE id = '${id}'`);
    }
    for (const statement of Object.values(takingOver)) {
      const { id } = await withKey();
      await expect(at(level, await statement(id))).rejects.toMatchObject(idKept);
      expect(await isOwn(id)).toBe(false);
    }
  });

  test.each(LEVELS)("no account takes over an id while a key there gets scopes, in both orders (%s)", async (level) => {
    for (const statement of Object.values(takingOver)) {
      const later = await withKey();
      const change = await statement(later.id);
      await expect(race(later.limit, (db) => db.unsafe(change).execute(), level)).rejects.toMatchObject(idKept);
      const before = await withKey();
      const tried = await statement(before.id);
      await sql.begin(`ISOLATION LEVEL ${level}`, async (db) => {
        await expect(db.savepoint((part) => part.unsafe(tried).execute())).rejects.toMatchObject(idKept);
        await before.limit(sql);
      });
      for (const { id, scopes } of [later, before]) expect([await isOwn(id), await scopes()]).toEqual([false, ["read"]]);
    }
  });

  /** One transaction deletes the account `id` and adds one of a person with rights of its own with the same id. */
  const replacing: Record<string, (id: string, db: SQL) => Promise<unknown>> = {
    "in one statement": (id, db) =>
      db.unsafe(`WITH gone AS (DELETE FROM auth.service_accounts WHERE id = '${id}' RETURNING id) ${newAccount("gone")}`).execute(),
    "in two statements": async (id, db) => {
      await db`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
      await db.unsafe(newAccount(the(id)));
    },
  };
  /** What refers to the account already, and changes. */
  const changing: Record<string, (id: string) => Promise<(db: SQL) => Promise<unknown>>> = {
    "a key that gets scopes": async (id) => {
      const key = idOf(await addKey(id, "NULL"));
      return (db) => db`UPDATE auth.service_account_credentials SET scopes = '{read}' WHERE id = ${key}::uuid`.execute();
    },
    "a mandate that changes": async (id) => {
      const mandate = idOf(await addMandate({ account: id }));
      return (db) => db`UPDATE auth.mandates SET subject_service_account_id = ${id}::uuid WHERE id = ${mandate}::uuid`.execute();
    },
  };
  const writing = { ...changing };
  for (const way of ways)
    writing[way] = async (id) => {
      const bring = await bringing[way]!();
      return (db) => db.unsafe(bring(the(id))).execute();
    };
  const nothingRefersTo = async (id: string) => {
    expect(await sql`SELECT 1 FROM auth.service_account_credentials WHERE service_account_id = ${id}::uuid`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM auth.mandates WHERE subject_service_account_id = ${id}::uuid`).toHaveLength(0);
  };
  const replacements = Object.keys(writing).flatMap((what) => Object.keys(replacing).map((how) => [what, how] as const));

  test.each(replacements)("%s does not come to an account that replaces a deleted one with the same id %s", async (what, how) => {
    for (const level of LEVELS) {
      for (const start of [personal, own]) {
        // An account with rights of its own never had a mandate.
        if (start === own && what === "a mandate that changes") continue;
        const id = await start();
        const write = await writing[what]!(id);
        const outcome = await race((db) => replacing[how]!(id, db), write, level).then(
          () => "nothing left to change",
          (error) => error.errno,
        );
        const expected =
          level !== "READ COMMITTED" ? "40001" : what in changing ? "nothing left to change" : what.includes("key") ? "23514" : "23503";
        expect(outcome, level).toBe(expected);
        expect(await isOwn(id)).toBe(true);
        await nothingRefersTo(id);
      }
    }
  });

  test.each(replacements)("%s goes with its account when the account is deleted and replaced afterwards %s", async (what, how) => {
    // The key of an app is refused at this account anyway.
    if (what === "a new key of an app") return;
    for (const level of LEVELS) {
      const id = await personal();
      const write = await writing[what]!(id);
      const outcome = await race(write, (db) => replacing[how]!(id, db), level).then(
        () => "replaced",
        (error) => error.errno,
      );
      expect(outcome, level).toBe(level === "READ COMMITTED" ? "replaced" : "40001");
      expect(await isOwn(id)).toBe(outcome === "replaced");
      if (outcome === "replaced") await nothingRefersTo(id);
    }
  });

  test("a key that gets scopes while its account is being replaced: only one of both stays", async () => {
    const { id, limit, scopes } = await withKey();
    const lock = ++count;
    const waits = async (pid: number) => {
      const deadline = Date.now() + 5_000;
      while (!(await sql`SELECT 1 FROM pg_locks WHERE pid = ${pid} AND NOT granted`).length) {
        if (Date.now() > deadline) throw new Error("The transaction does not wait");
        await Bun.sleep(10);
      }
    };
    const run = (work: (db: SQL) => Promise<unknown>) => {
      const started = Promise.withResolvers<number>();
      const done = sql
        .begin(async (db) => {
          started.resolve((await db<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid);
          await work(db);
        })
        .then(
          () => "done",
          (error) => error.errno,
        );
      return { pid: started.promise, done };
    };
    let parts: Promise<string>[] = [];
    await sql.begin(async (holder) => {
      await holder`SELECT pg_advisory_xact_lock(${lock})`;
      // The account is deleted and added, but the foreign key has not deleted its key yet.
      const replaced = run((db) =>
        db
          .unsafe(`WITH gone AS (DELETE FROM auth.service_accounts WHERE id = '${id}' RETURNING id), added AS (${newAccount("gone")})
            SELECT pg_advisory_xact_lock(${lock}) FROM added`)
          .execute(),
      );
      await waits(await replaced.pid);
      const limited = run(limit);
      await waits(await limited.pid);
      parts = [replaced.done, limited.done];
    });
    const outcomes = await Promise.all(parts);
    expect(outcomes.toSorted()).toEqual(["40P01", "done"]);
    if (await isOwn(id)) await nothingRefersTo(id);
    else expect(await scopes()).toEqual(["read"]);
  });

  test("a key cannot get scopes in the statement that deletes its account", async () => {
    const { id, scopes } = await withKey();
    const statement = `WITH gone AS (DELETE FROM auth.service_accounts WHERE id = '${id}' RETURNING id)
      UPDATE auth.service_account_credentials SET scopes = '{read}' FROM gone WHERE service_account_id = gone.id`;
    await expect(sql.unsafe(statement).execute()).rejects.toMatchObject({
      errno: "23503",
      message: "The service account no longer exists",
    });
    expect(await scopes()).toBeNull();
  });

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
      sql`SELECT oid::text, tgname, pg_get_triggerdef(oid) AS definition FROM pg_trigger
        WHERE starts_with(tgname, 'own_account_') OR tgname = 'service_account_id_kept' ORDER BY tgname`;
    const installed = await triggers();
    expect(installed).toHaveLength(5);
    await migrate();
    expect(await triggers()).toEqual(installed);
    expect(await sql`SELECT id FROM auth.mandates WHERE id = ${before}::uuid`).toHaveLength(1);
    for (const { tgname, definition } of installed as { tgname: string; definition: string }[]) {
      const table = definition.match(/ ON (\S+) /)![1]!;
      expect(await replaceTrigger(sql, table, tgname, definition), tgname).toBe(false);
    }
  });
});
