import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { SQL } from "bun";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { brokenRules } from "../../../test/service-account-rules.test-fixture";

/**
 * The rules for the keys, grants and mandates of a service account hold for every writer, in whatever order and with
 * whatever timing the account and what refers to it are written. Every row here is written by hand.
 */
const LEVELS = ["READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE"] as const;
type Level = (typeof LEVELS)[number];

/** How many random pairs one run tries. */
const RANDOM_PAIRS = 120;

let count = 0;
let person = "";
let otherPerson = "";
const idOf = (rows: { id: string }[]) => {
  const id = rows[0]?.id;
  if (!id) throw new Error("The row is missing");
  return id;
};

/** A part of a statement. It adds or changes something for the account `id` of the rows in `source`, and returns that id. */
type Step = (source: string) => string;
const the = (id: string) => `(VALUES ('${id}'::uuid)) AS source(id)`;
/** One statement that does `steps` in this order, each for the account of the one before. */
const inOneStatement = (id: string, first: Step, ...steps: Step[]) => {
  const parts = steps.reduce((all, step, index) => [...all, step(`step${index} AS source`)], [first(the(id))]);
  return `WITH ${parts.map((part, index) => `step${index} AS (${part})`).join(", ")} SELECT id FROM step${steps.length}`;
};
const at = (level: Level, statement: string) => sql.begin(`ISOLATION LEVEL ${level}`, (db) => db.unsafe(statement).execute());

type Columns = Record<string, string>;
const COLUMNS = [
  "name",
  "kind",
  "status",
  "delegated_user_id",
  "app_id",
  "resource_type",
  "resource_id",
  "owned_by_user_id",
  "owned_by_type",
].concat(["owned_by_id", "account_access", "managed_by_app", "managed_for_type", "managed_for_id"]);
/**
 * Every kind of account, with all columns that say what it is. Those at an object are disabled: only then can a transaction
 * of every level add them.
 */
const KINDS = {
  "of a person with rights of its own": () => ({ name: "'Own'", owned_by_user_id: `'${person}'`, account_access: "'own'" }),
  "that an app looks after": () => ({
    name: "'Rule'",
    status: "'disabled'",
    kind: "'resource_bound'",
    app_id: "'inventory'",
    resource_type: "'item'",
    resource_id: "'item-1'",
    owned_by_type: "'inventory.item'",
    owned_by_id: "'item-1'",
    account_access: "'own'",
    managed_by_app: "'inventory'",
    managed_for_type: "'inventory.rule'",
    managed_for_id: `'rule-${++count}'`,
  }),
  "of Code": () => {
    const item = `item-${++count}`;
    return {
      name: `'code:inventory.item:${item}'`,
      status: "'disabled'",
      kind: "'code'",
      owned_by_type: "'inventory.item'",
      owned_by_id: `'${item}'`,
      account_access: "'own'",
    };
  },
  "with which an app signs in": () => {
    const app = `'app-${++count}'`;
    return {
      name: "'App'",
      kind: "'resource_bound'",
      app_id: app,
      resource_type: "'cloud.app'",
      resource_id: app,
      owned_by_type: "'cloud.app'",
      owned_by_id: app,
      account_access: "'own'",
      managed_by_app: app,
    };
  },
  "of an object": () => {
    const item = `'item-${++count}'`;
    return {
      name: "'Object'",
      status: "'disabled'",
      kind: "'resource_bound'",
      app_id: "'inventory'",
      resource_type: "'item'",
      resource_id: item,
      owned_by_type: "'inventory.item'",
      owned_by_id: item,
      account_access: "'own'",
    };
  },
  "of the organization": () => ({ name: `'Organization ${++count}'`, kind: "'agent'", account_access: "'own'" }),
  "with all rights of its person": () => ({
    name: "'Personal'",
    kind: "'user_delegated'",
    delegated_user_id: `'${person}'`,
    owned_by_user_id: `'${person}'`,
    account_access: "'owner'",
  }),
  "of a personal agent": () => ({
    name: "'Agent'",
    owned_by_user_id: `'${person}'`,
    account_access: "'owner'",
    managed_by_app: "'core'",
    managed_for_type: "'core.agent'",
    managed_for_id: `'agent-${++count}'`,
  }),
} satisfies Record<string, () => Columns>;
type Kind = keyof typeof KINDS;
const kinds = Object.keys(KINDS) as Kind[];

const values = (kind: Kind) => {
  const columns: Columns = { status: "'active'", ...KINDS[kind]() };
  return COLUMNS.map((column) => `${columns[column] ?? "NULL"}::${column.endsWith("user_id") ? "uuid" : "text"}`);
};
const added =
  (kind: Kind): Step =>
  (source) =>
    `INSERT INTO auth.service_accounts (id, ${COLUMNS.join(", ")}) SELECT id, ${values(kind).join(", ")} FROM ${source} RETURNING id`;
const upserted =
  (kind: Kind): Step =>
  (source) =>
    `INSERT INTO auth.service_accounts (id, ${COLUMNS.join(", ")}) SELECT id, ${values(kind).join(", ")} FROM ${source}
      ON CONFLICT (id) DO UPDATE SET (${COLUMNS.join(", ")}) = (${COLUMNS.map((column) => `EXCLUDED.${column}`).join(", ")}) RETURNING id`;
const changed =
  (kind: Kind): Step =>
  (source) =>
    `UPDATE auth.service_accounts SET (${COLUMNS.join(", ")}) = ROW(${values(kind).join(", ")}) FROM ${source}
      WHERE service_accounts.id = source.id RETURNING service_accounts.id`;
const addPerson = async () =>
  idOf(
    await sql`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`rules-${++count}`}, 'local', 'user', 'Example Person') RETURNING id`,
  );
const create = async (kind: Kind) => idOf(await sql.unsafe(added(kind)(the(crypto.randomUUID()))));

const key = (scopes: "NULL" | "'{read}'"): Step => {
  const prefix = `rules-${++count}`;
  return (source) => `INSERT INTO auth.service_account_credentials (service_account_id, name, token_prefix, secret_hash, scopes)
    SELECT id, 'Example', '${prefix}', 'hash', ${scopes} FROM ${source} RETURNING service_account_id AS id`;
};
const appKey: Step = (source) => `INSERT INTO auth.service_account_credentials (service_account_id, name, kind, public_key, fingerprint)
  SELECT id, 'Example', 'app_key', '${"A".repeat(43)}', '${"a".repeat(32)}' FROM ${source} RETURNING service_account_id AS id`;
const grant =
  (permission: "write" | "admin"): Step =>
  (source) =>
    `INSERT INTO auth.access (service_account_id, permission) SELECT id, '${permission}' FROM ${source} RETURNING service_account_id AS id`;
const mandate =
  (creator: string): Step =>
  (source) =>
    `INSERT INTO auth.mandates (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy,
    created_by_user_id) SELECT 'service_account', id, 'inventory', 'inventory.job', 'job-${++count}', '{"version": 1}', '${creator}'::uuid
    FROM ${source} RETURNING subject_service_account_id AS id`;

const OWN: Kind = "of a person with rights of its own";
const MANAGED: Kind = "that an app looks after";
const CODE: Kind = "of Code";
const APP: Kind = "with which an app signs in";
const PERSONAL: Kind = "with all rights of its person";
/** No account becomes one of these later, so every change to it is refused. */
const AGENT: Kind = "of a personal agent";
const notOfApp = kinds.filter((kind) => kind !== APP);
/** What can refer to an account: how a statement adds it, and at which accounts the database refuses it. */
const REFERENCES: Record<string, { add: () => Step; refusedAt: readonly Kind[] }> = {
  "a key without scopes": { add: () => key("NULL"), refusedAt: [MANAGED, CODE, AGENT] },
  "a key with scopes": { add: () => key("'{read}'"), refusedAt: [OWN, MANAGED, CODE, AGENT] },
  "the key of an app": { add: () => appKey, refusedAt: notOfApp },
  "Edit without a basis": { add: () => grant("write"), refusedAt: [OWN, AGENT] },
  Manage: { add: () => grant("admin"), refusedAt: [OWN, MANAGED, APP, AGENT] },
  "a mandate": { add: () => mandate(person), refusedAt: [OWN, AGENT] },
  "a mandate that another person created": { add: () => mandate(otherPerson), refusedAt: [OWN, PERSONAL, AGENT] },
};
const references = Object.keys(REFERENCES);
const pairs = kinds.flatMap((kind) => references.map((reference) => [reference, kind] as const));

/** The kind that an account can have before a statement makes it one of `kind`. */
const before = (kind: Kind): Kind => (kind === OWN ? PERSONAL : kind === MANAGED ? "of an object" : "of the organization");
/** The ways in which a statement can make an account of a kind. */
const MAKING: { name: string; changes: boolean; step: (kind: Kind) => Step }[] = [
  { name: "INSERT", changes: false, step: added },
  { name: "ON CONFLICT that adds", changes: false, step: upserted },
  { name: "ON CONFLICT that changes", changes: true, step: upserted },
  { name: "UPDATE", changes: true, step: changed },
];
const refused = { errno: "23514" };
/** What a transaction gets that would have to trust an older view of the data. */
const OLDER_VIEW = ["25000", "40001", "23503"];
const errno = (error: unknown) => (error && typeof error === "object" && "errno" in error ? String(error.errno) : String(error));
const outcome = (run: Promise<unknown>) => run.then(() => "done", errno);
const nothingBroken = async (note?: string) => expect(await brokenRules(), note).toEqual([]);

databaseSuite()("the rules for the keys, grants and mandates of service accounts", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    database = await useMigratedDatabase("service_account_rules");
    person = await addPerson();
    otherPerson = await addPerson();
  }, 60_000);
  afterAll(async () => {
    await database?.drop();
  });

  test.each(pairs)("%s and the account %s in one statement, in both orders", async (reference, kind) => {
    const { add, refusedAt } = REFERENCES[reference]!;
    for (const level of LEVELS)
      for (const { name, changes, step } of MAKING)
        for (const accountFirst of [true, false]) {
          const note = `${level}, ${name}, account first: ${accountFirst}`;
          const id = changes ? await create(before(kind)) : crypto.randomUUID();
          const statement = accountFirst ? inOneStatement(id, step(kind), add()) : inOneStatement(id, add(), step(kind));
          const result = await outcome(at(level, statement));
          if (refusedAt.includes(kind))
            expect(["23514", ...(changes && level !== "READ COMMITTED" ? ["25000"] : [])], note).toContain(result);
          // An account that has grants already does not become one of a person, and the key of an app comes to no other account.
          else if (!changes) expect(result, note).toBe("done");
          await nothingBroken(note);
        }
  });

  test.each(pairs)("%s that another account had, and the new account %s in one statement", async (reference, kind) => {
    const { refusedAt } = REFERENCES[reference]!;
    const [table, column] = reference.includes("key")
      ? ["auth.service_account_credentials", "service_account_id"]
      : reference.startsWith("a mandate")
        ? ["auth.mandates", "subject_service_account_id"]
        : ["auth.access", "service_account_id"];
    for (const level of LEVELS)
      for (const upsert of [true, false])
        for (const accountFirst of [true, false]) {
          const holder = await create(reference === "the key of an app" ? APP : "of the organization");
          await sql.unsafe(REFERENCES[reference]!.add()(the(holder)));
          const row = idOf(await sql.unsafe(`SELECT id FROM ${table} WHERE ${column} = '${holder}'`));
          const rest = (
            await sql.unsafe<{ name: string }[]>(
              `SELECT attname AS name FROM pg_attribute WHERE attrelid = '${table}'::regclass AND attnum > 0 AND NOT attisdropped
              AND attname NOT IN ('id', '${column}')`,
            )
          )
            .map((entry) => `held.${entry.name}`)
            .join(", ");
          const move: Step = (source) =>
            upsert
              ? `INSERT INTO ${table} (id, ${column}, ${rest.replaceAll("held.", "")})
                  SELECT held.id, source.id, ${rest} FROM ${table} held, ${source} WHERE held.id = '${row}'
                  ON CONFLICT (id) DO UPDATE SET ${column} = EXCLUDED.${column} RETURNING ${column} AS id`
              : `UPDATE ${table} held SET ${column} = source.id FROM ${source} WHERE held.id = '${row}' RETURNING held.${column} AS id`;
          const id = crypto.randomUUID();
          const statement = accountFirst ? inOneStatement(id, added(kind), move) : inOneStatement(id, move, added(kind));
          const note = `${level}, upsert: ${upsert}, account first: ${accountFirst}`;
          expect(await outcome(at(level, statement)), note).toBe(refusedAt.includes(kind) ? "23514" : "done");
          await nothingBroken(note);
        }
  });

  test("a grant that becomes Manage, and one that loses its basis", async () => {
    for (const kind of [MANAGED, APP]) {
      const account = await create(kind);
      await sql.unsafe(grant("write")(the(account)));
      await expect(
        sql`UPDATE auth.access SET permission = 'admin' WHERE service_account_id = ${account}::uuid`.execute(),
      ).rejects.toMatchObject(refused);
      await expect(
        sql`INSERT INTO auth.access (id, service_account_id, permission)
          SELECT id, service_account_id, 'admin' FROM auth.access WHERE service_account_id = ${account}::uuid
          ON CONFLICT (id) DO UPDATE SET permission = EXCLUDED.permission`.execute(),
      ).rejects.toMatchObject(refused);
    }
    const own = await create(OWN);
    const { granted } = await withBasis(own);
    await expect(sql`UPDATE auth.access SET basis_id = NULL WHERE id = ${granted}::uuid`.execute()).rejects.toMatchObject(refused);
    await expect(sql`UPDATE auth.access SET permission = 'admin' WHERE id = ${granted}::uuid`.execute()).rejects.toMatchObject(refused);
    await sql`UPDATE auth.access SET permission = 'read' WHERE id = ${granted}::uuid`;
    await nothingBroken();
  });

  test("what is allowed today goes on working for the account of an app, its key and its grant", async () => {
    const account = await create(APP);
    await sql.unsafe(appKey(the(account)));
    const keyId = idOf(await sql`SELECT id FROM auth.service_account_credentials WHERE service_account_id = ${account}::uuid`);
    const granted = await sql.begin(async (tx) => {
      await tx`ALTER TABLE auth.access DISABLE TRIGGER USER`.simple();
      const rows = await tx<{ id: string }[]>`INSERT INTO auth.access (service_account_id, permission)
        VALUES (${account}::uuid, 'admin') RETURNING id`;
      await tx`ALTER TABLE auth.access ENABLE TRIGGER USER`.simple();
      return idOf(rows);
    });
    const ofAccount = (set: string) => `UPDATE auth.service_accounts SET ${set} WHERE id = '${account}' RETURNING id`;
    const ofKey = (set: string) => `UPDATE auth.service_account_credentials SET ${set} WHERE id = '${keyId}' RETURNING id`;
    for (const [index, level] of LEVELS.entries())
      for (const statement of [
        ofAccount("name = name || ' new'"),
        ofAccount("status = 'disabled'"),
        ofAccount("status = 'active'"),
        ofAccount("kind = kind, app_id = app_id, resource_type = resource_type, resource_id = resource_id"),
        ofAccount("managed_by_app = managed_by_app, owned_by_type = owned_by_type, owned_by_id = owned_by_id"),
        ofKey("expires_at = '2100-01-01Z'"),
        ofKey("last_used_at = '2030-01-01Z'"),
        ofKey("status = 'revoked', revoked_at = '2030-01-01Z'"),
        // Another key each time: an account has the same one only once.
        appKey(the(account)).replace("A".repeat(43), `${"BCD".charAt(index).repeat(42)}A`),
        `UPDATE auth.access SET created_at = created_at WHERE id = '${granted}' RETURNING id`,
      ])
        expect(await at(level, statement), `${level}: ${statement}`).toHaveLength(1);
    await sql`UPDATE auth.access SET permission = 'write' WHERE id = ${granted}::uuid`;
    await nothingBroken();
    expect(await sql`DELETE FROM auth.access WHERE id = ${granted}::uuid RETURNING id`).toHaveLength(1);
  });

  /** A grant to `account` that rests on a share of the person, written as `createAccess()` does. */
  const withBasis = async (account: string, db: SQL = sql) => {
    const basis = idOf(await db`INSERT INTO auth.access (user_id, permission) VALUES (${person}::uuid, 'admin') RETURNING id`);
    return { basis, granted: idOf(await db.unsafe(grantWithBasis(account, basis))) };
  };
  const grantWithBasis = (account: string, basis: string) => `WITH named AS MATERIALIZED (
      SELECT set_config('cloud.access_basis_rows', '{${basis}}', true) AS rows)
    INSERT INTO auth.access (service_account_id, permission, basis_id) SELECT '${account}', 'write', '${basis}' FROM named
      WHERE named.rows IS NOT NULL RETURNING id`;

  test.each([...LEVELS])("a new account and its grant with a basis in one transaction (%s)", async (level) => {
    const id = crypto.randomUUID();
    await sql.begin(`ISOLATION LEVEL ${level}`, async (db) => {
      await db.unsafe(added(OWN)(the(id)));
      await withBasis(id, db);
    });
    expect(await sql`SELECT 1 FROM auth.access WHERE service_account_id = ${id}::uuid AND basis_id IS NOT NULL`).toHaveLength(1);
    await nothingBroken();
  });

  /** A transaction in which the test decides what comes next. */
  const session = async (level: Level) => {
    const ready = Promise.withResolvers<{ db: SQL; pid: number }>();
    const end = Promise.withResolvers<void>();
    let failed: string | null = null;
    const done = sql
      .begin(`ISOLATION LEVEL ${level}`, async (db) => {
        ready.resolve({ db, pid: (await db<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid });
        await end.promise;
        if (failed) throw new Error("Rolled back");
      })
      .then(
        () => "done",
        (error) => failed ?? errno(error),
      );
    const { db, pid } = await ready.promise;
    let running: Promise<void> = Promise.resolve();
    return {
      /** Starts a statement, and returns as soon as it is done or waits for the other transaction. */
      async run(statement: string) {
        let settled = false;
        running = running
          .then(async () => {
            if (!failed) await db.unsafe(statement).execute();
          })
          .catch((error: unknown) => {
            failed ??= errno(error);
          })
          .finally(() => {
            settled = true;
          });
        const deadline = Date.now() + 10_000;
        while (!settled && !(await sql`SELECT 1 WHERE cardinality(pg_blocking_pids(${pid})) > 0`).length) {
          if (Date.now() > deadline) throw new Error("The statement neither ends nor waits");
          await Bun.sleep(1);
        }
      },
      waits: () => Promise.race([running.then(() => false), Bun.sleep(1).then(() => true)]),
      async finish() {
        await running;
        end.resolve();
        return done;
      },
    };
  };
  type Session = Awaited<ReturnType<typeof session>>;
  /** Ends both. One that waits can only go on when the other one has ended. */
  const finishBoth = async (first: Session, second: Session) => {
    if (await first.waits()) {
      const later = await second.finish();
      return [await first.finish(), later];
    }
    return [await first.finish(), await second.finish()];
  };

  const gone = (id: string) => `DELETE FROM auth.service_accounts WHERE id = '${id}'`;
  /** What the other transaction can do with the account at the same time. */
  const ACCOUNT_WRITES: Record<string, { exists: boolean; statements: (id: string, kind: Kind) => string[] }> = {
    "adds it": { exists: false, statements: (id, kind) => [added(kind)(the(id))] },
    "changes it": { exists: true, statements: (id, kind) => [changed(kind)(the(id))] },
    "deletes it and adds it again": { exists: true, statements: (id, kind) => [gone(id), added(kind)(the(id))] },
    "deletes it and adds it again in one statement": {
      exists: true,
      statements: (id, kind) => [`WITH gone AS (${gone(id)} RETURNING id) ${added(kind)("gone AS source")}`],
    },
  };
  const races = pairs.filter(([reference, kind]) => REFERENCES[reference]!.refusedAt.includes(kind));

  test.each(races)("%s and an account that becomes one %s at the same time: never both", async (reference, kind) => {
    for (const [write, { exists, statements }] of Object.entries(ACCOUNT_WRITES))
      for (const level of LEVELS)
        for (const accountFirst of [true, false]) {
          const id = exists ? await create(before(kind)) : crypto.randomUUID();
          const [account, other] = [await session("READ COMMITTED"), await session(level)];
          // Its view of the data begins before the account changes.
          await other.run("SELECT count(*) FROM auth.service_accounts");
          const writeAccount = async () => {
            for (const statement of statements(id, kind)) await account.run(statement);
          };
          const refer = () => other.run(REFERENCES[reference]!.add()(the(id)));
          for (const act of accountFirst ? [writeAccount, refer] : [refer, writeAccount]) await act();
          const results = await finishBoth(account, other);
          const note = `${write}, ${level}, account first: ${accountFirst}: ${results}`;
          // Nothing here goes through: the account may not become one of a personal agent, and its old kind gets no such key.
          const bothRefused = kind === AGENT && write === "changes it" && reference === "the key of an app";
          if (!bothRefused) expect(results, note).toContain("done");
          for (const result of results) expect(["done", "23514", "40P01", ...OLDER_VIEW], note).toContain(result);
          await nothingBroken(note);
        }
  });

  test.each(races)("%s and the account %s that another transaction adds before the statement ends", async (reference, kind) => {
    for (const level of LEVELS) {
      const [id, lock] = [crypto.randomUUID(), ++count];
      const [account, other] = [await session("READ COMMITTED"), await session(level)];
      await account.run(`SELECT pg_advisory_xact_lock(${lock})`);
      // The row is written, then the statement waits. The account comes before the foreign key is checked.
      await other.run(`WITH brought AS (${REFERENCES[reference]!.add()(the(id))}) SELECT pg_advisory_xact_lock(${lock}) FROM brought`);
      await account.run(added(kind)(the(id)));
      const results = [await account.finish(), await other.finish()];
      expect(results, level).toEqual(["done", level === "READ COMMITTED" ? "23514" : expect.stringMatching(/^23514$|^23503$/)]);
      await nothingBroken(level);
    }
  });

  test("an account that changes in a transaction with an older view of the data", async () => {
    for (const [reference, kind] of races.filter(([, kind]) => kind !== AGENT))
      for (const level of ["REPEATABLE READ", "SERIALIZABLE"] as const) {
        const id = await create(before(kind));
        const account = await session(level);
        await account.run("SELECT count(*) FROM auth.service_accounts");
        const came = await outcome(sql.unsafe(REFERENCES[reference]!.add()(the(id))).execute());
        await account.run(changed(kind)(the(id)));
        // Every other account refuses the key of an app at once, so nothing stands against the change of the account.
        if (came === "done") expect(OLDER_VIEW, `${reference}, ${kind}, ${level}`).toContain(await account.finish());
        else await account.finish();
        await nothingBroken(`${reference}, ${kind}, ${level}`);
      }
  });

  test("the level of a grant to an account with all rights of its person changes while one of the two is deleted", async () => {
    for (const level of LEVELS)
      for (const personGoes of [true, false]) {
        const owner = await addPerson();
        const id = idOf(await sql.unsafe(added(PERSONAL)(the(crypto.randomUUID())).replaceAll(person, owner)));
        await sql.unsafe(grant("write")(the(id)));
        const [change, deletion] = [await session(level), await session("READ COMMITTED")];
        // The change has the grant and the deletion has the account, before either of them goes on.
        await change.run(`SELECT id FROM auth.access WHERE service_account_id = '${id}' FOR NO KEY UPDATE`);
        await deletion.run(personGoes ? `DELETE FROM auth.users WHERE id = '${owner}'` : gone(id));
        expect(await deletion.waits()).toBe(true);
        await change.run(`UPDATE auth.access SET permission = 'read' WHERE service_account_id = '${id}'`);
        expect([await change.finish(), await deletion.finish()], `${level}, person: ${personGoes}`).toEqual(["done", "done"]);
        expect(await sql`SELECT 1 FROM auth.access WHERE service_account_id = ${id}::uuid`).toHaveLength(0);
      }
  });

  /** Two transactions of random statements at the same two accounts, in a random order. The seed names the case. */
  const randomPair = async (seed: number) => {
    let state = seed;
    const random = (below: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((state / 2_147_483_648) * below);
    };
    const pick = <T>(list: readonly T[]): T => list[random(list.length)]!;
    const ids = [await create(pick(kinds)), await create(pick(kinds)), crypto.randomUUID()];
    for (const id of ids.slice(0, 2)) if (random(2)) await outcome(sql.unsafe(REFERENCES[pick(references)]!.add()(the(id))).execute());
    const basis = idOf(await sql`INSERT INTO auth.access (user_id, permission) VALUES (${person}::uuid, 'admin') RETURNING id`);
    const statement = (): string => {
      const [id, kind, reference] = [pick(ids), pick(kinds), REFERENCES[pick(references)]!.add()] as const;
      return pick([
        () => reference(the(id)),
        () => reference(the(id)),
        () => grantWithBasis(id, basis),
        () => added(kind)(the(id)),
        () => upserted(kind)(the(id)),
        () => changed(kind)(the(id)),
        () => gone(id),
        () => `WITH gone AS (${gone(id)} RETURNING id) ${added(kind)("gone AS source")}`,
        () => inOneStatement(id, reference, added(kind)),
        () => inOneStatement(id, reference, upserted(kind)),
        () => inOneStatement(id, changed(kind), reference),
        () => `UPDATE auth.access SET permission = '${pick(["read", "admin"])}' WHERE service_account_id = '${id}'`,
        () => `UPDATE auth.access SET service_account_id = '${id}', basis_id = NULL WHERE service_account_id = '${pick(ids)}'`,
        () => `UPDATE auth.service_account_credentials SET service_account_id = '${id}' WHERE service_account_id = '${pick(ids)}'`,
        () => `UPDATE auth.service_account_credentials SET scopes = ${pick(["NULL", "'{read}'"])} WHERE service_account_id = '${id}'`,
        () => `UPDATE auth.mandates SET subject_service_account_id = '${id}' WHERE subject_service_account_id = '${pick(ids)}'`,
      ])();
    };
    const levels = [pick(LEVELS), pick(LEVELS)] as const;
    const sessions = [await session(levels[0]), await session(levels[1])] as const;
    const log: string[] = [];
    for (let turn = 0; turn < 6; turn++) {
      const which = random(2) as 0 | 1;
      // One that waits goes on only when the other one ends.
      if (await sessions[which].waits()) continue;
      const next = statement();
      log.push(`${which} (${levels[which]}): ${next}`);
      await sessions[which].run(next);
    }
    const results = await finishBoth(...sessions);
    await nothingBroken(`seed ${seed}: ${results}\n${log.join("\n")}`);
    return results;
  };
  test("random pairs of transactions never leave a row that breaks a rule", async () => {
    const results: string[] = [];
    for (let seed = 1; seed <= RANDOM_PAIRS; seed++) results.push(...(await randomPair(seed)));
    // Enough of them went through that the rules had something to say.
    expect(results.filter((result) => result === "done").length).toBeGreaterThan(RANDOM_PAIRS / 4);
    expect(results.filter((result) => result === "23514").length).toBeGreaterThan(RANDOM_PAIRS / 10);
  }, 300_000);

  /**
   * Every trigger that decides about keys, grants and mandates, with what one statement tries against it: something that
   * refers to an account, and the account that must not have it. A new trigger fails the test below until its case is here,
   * or until {@link NO_RULE} says why it needs none.
   */
  const CASES: Record<string, { reference: string; kind: Kind; changes?: true }[]> = {
    "auth.service_account_credentials.service_account_credential_owner": [
      { reference: "a key without scopes", kind: CODE },
      { reference: "the key of an app", kind: "of the organization" },
    ],
    "auth.service_account_credentials.service_account_credential_without_kind": [{ reference: "the key of an app", kind: OWN }],
    "auth.service_account_credentials.service_account_credential_fits_account": [
      { reference: "a key with scopes", kind: CODE },
      { reference: "the key of an app", kind: "of an object" },
    ],
    "auth.service_account_credentials.service_account_credential_unmanaged": [{ reference: "a key without scopes", kind: MANAGED }],
    "auth.service_account_credentials.own_account_key_without_scopes": [{ reference: "a key with scopes", kind: OWN }],
    "auth.access.access_basis": [{ reference: "Edit without a basis", kind: OWN }],
    "auth.access.own_account_grant_with_basis": [
      { reference: "Edit without a basis", kind: OWN },
      { reference: "Manage", kind: OWN },
    ],
    "auth.access.managed_account_permission": [{ reference: "Manage", kind: MANAGED }],
    "auth.access.personal_agent_account_refused": [{ reference: "Edit without a basis", kind: AGENT }],
    "auth.mandates.agent_mandate_only": [{ reference: "a mandate", kind: AGENT }],
    "auth.mandates.own_account_without_mandate": [{ reference: "a mandate", kind: OWN }],
    "auth.mandates.owner_mandate_active": [{ reference: "a mandate that another person created", kind: PERSONAL }],
    "auth.service_accounts.access_basis_transition": [{ reference: "Edit without a basis", kind: OWN, changes: true }],
    "auth.service_accounts.managed_account_transition": [
      { reference: "a key without scopes", kind: MANAGED, changes: true },
      { reference: "Manage", kind: MANAGED, changes: true },
    ],
    "auth.service_accounts.own_account_transition": [
      { reference: "a key with scopes", kind: OWN, changes: true },
      { reference: "a mandate", kind: OWN, changes: true },
    ],
    "auth.service_accounts.service_account_credential_transition": [{ reference: "a key without scopes", kind: CODE, changes: true }],
    "auth.service_accounts.service_account_fits_credentials": [{ reference: "a key without scopes", kind: CODE, changes: true }],
    "auth.service_accounts.service_account_without_kind_transition": [{ reference: "the key of an app", kind: OWN, changes: true }],
  };
  /** The other triggers of these tables. They decide nothing about what refers to an account. */
  const TELLS = "tells live connections of a change";
  const NO_RULE: Record<string, string> = {
    "auth.access.agent_access_level": "says which levels a grant to use an agent can have, whoever has it",
    "auth.access.agent_manager_comes": "lets two changes at the managers of an agent meet, and refuses none",
    "auth.access.agent_manager_leaves": "asks the rule about the last manager of an agent, whoever the entry names",
    "auth.access.ai_live_agent_entry_changed": TELLS,
    "auth.access.rail_access_cache": "empties the cache of the rail",
    "auth.access.room_access_changed": TELLS,
    "auth.access.room_own_access_changed": TELLS,
    "auth.mandates.agent_mandate_kept": "says who writes the mandate of an agent, not which account has it",
    "auth.mandates.ai_retired_routine_mandate": "refuses a kind of work that ended, whatever account it names",
    "auth.mandates.owner_mandate_policy": "says who changes the policy of a mandate, not which account has it",
    "auth.service_account_credentials.room_credential_changed": TELLS,
    "auth.service_accounts.agent_account_kept": "keeps the owner, the access and the agent of the account of an agent",
    "auth.service_accounts.owner_mandates_with_account": "pauses the mandates of an account that changes, and refuses none",
    "auth.service_accounts.personal_agent_account_kept": "keeps the person, the access and the agent of the account of a personal agent",
    "auth.service_accounts.room_access_changed": TELLS,
    "auth.service_accounts.room_own_account_deadline": TELLS,
    "auth.service_accounts.service_account_facts": "says who owns an account and who looks after it",
    "auth.service_accounts.service_account_id_kept": "keeps the ID of an account",
    "auth.service_accounts.service_account_name_kept": "keeps the name of a deleted account",
    "auth.service_accounts.service_account_object_ended": "refuses an account at an object that has ended",
  };

  /** The entry stands at an agent before it names the account, so its cases have a test of their own. */
  const AT_AGENT = ["auth.access.agent_access_recipient", "auth.service_accounts.agent_access_recipient"];
  test("Use at a shared agent moves only to an account that can have it there, in one statement with the account", async () => {
    const refusedAt: Kind[] = [OWN, PERSONAL, AGENT];
    for (const privateChats of [false, true])
      for (const [kind, changes] of [...kinds.map((kind) => [kind, false] as const), [PERSONAL, true] as const])
        for (const level of changes ? (["READ COMMITTED"] as const) : LEVELS)
          for (const accountFirst of [true, false]) {
            const entry = await sql.begin(async (tx) => {
              const shortId = `rules-${++count}`;
              const account = idOf(
                await tx`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id, owned_by_type, owned_by_id,
                    account_access, managed_by_app, managed_for_type, managed_for_id)
                  VALUES ('Example', 'resource_bound', 'core', 'agent', ${shortId}, 'core.agent', ${shortId}, 'own', 'core', 'core.agent',
                    ${shortId}) RETURNING id`,
              );
              const agent = idOf(
                await tx`INSERT INTO ai.agents (short_id, private_chats, account_id, name)
                  VALUES (${shortId}, ${privateChats}, ${account}::uuid, 'Example') RETURNING id`,
              );
              const access = idOf(await tx`INSERT INTO auth.access (user_id, permission) VALUES (${person}::uuid, 'read') RETURNING id`);
              await tx`INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES (${agent}::uuid, ${access}::uuid, 'rules')`;
              return access;
            });
            const move: Step = (source) =>
              `UPDATE auth.access held SET user_id = NULL, service_account_id = source.id FROM ${source}
                WHERE held.id = '${entry}' RETURNING held.service_account_id AS id`;
            const [id, step] = changes ? [await create(before(kind)), changed(kind)] : [crypto.randomUUID(), added(kind)];
            const statement = accountFirst ? inOneStatement(id, step, move) : inOneStatement(id, move, step);
            const note = `private chats: ${privateChats}, ${kind}, changes: ${changes}, ${level}, account first: ${accountFirst}`;
            const refusedHere = privateChats || refusedAt.includes(kind);
            expect(await outcome(at(level, statement)), note).toBe(refusedHere ? "23514" : "done");
          }
    await nothingBroken();
  }, 90_000);

  test("every trigger with a rule for keys, grants and mandates has its case, and one statement does not get around it", async () => {
    const triggers = await sql<{ name: string }[]>`
      SELECT tgrelid::regclass::text || '.' || tgname AS name FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN (
        'auth.service_accounts'::regclass, 'auth.service_account_credentials'::regclass, 'auth.access'::regclass, 'auth.mandates'::regclass)`;
    expect(triggers.map(({ name }) => name).toSorted()).toEqual([...Object.keys(CASES), ...AT_AGENT, ...Object.keys(NO_RULE)].toSorted());
    for (const [trigger, cases] of Object.entries(CASES))
      for (const { reference, kind, changes } of cases)
        for (const accountFirst of [true, false]) {
          const id = changes ? await create(before(kind)) : crypto.randomUUID();
          const [step, add] = [(changes ? changed : added)(kind), REFERENCES[reference]!.add()];
          const statement = accountFirst ? inOneStatement(id, step, add) : inOneStatement(id, add, step);
          await expect(sql.unsafe(statement).execute(), `${trigger}, account first: ${accountFirst}`).rejects.toMatchObject(refused);
        }
    await nothingBroken();
  });
});
