import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { type AuthContext, auth, getEffectivePermission } from "@k2b/cloud/server";
import { oauthTokens, serviceAccountCredentials, serviceAccounts, toPgTextArray } from "@k2b/cloud/services";
import { type InvocationAuthority, resolveInvocationAuthority } from "@k2b/cloud/services/identity";
import { mandates } from "@k2b/cloud/services/mandates";
import type { SQL } from "bun";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { useTestAppRegistry } from "../../../../../../../scripts/fixtures/app-registry";
import { meterSql } from "../../../../../../../scripts/fixtures/sql-meter";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { withoutFacts } from "../../../test/service-account-release.test-fixture";
import { migrate as migrateCode } from "./code";
import { migrate } from "./service-account-facts";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 8, minute));
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const person = id(1);
const gone = id(2);
const ISSUER = "http://cloud.test";

/** One account of every kind and every odd shape, as an installation from before has them. */
const account = {
  delegated: id(10),
  object: id(11),
  secondAtObject: id(12),
  oldName: id(13),
  oddType: id(14),
  appFirst: id(20),
  appSecond: id(21),
  appElsewhere: id(22),
  appOnlyElsewhere: id(23),
  standalone: id(30),
  agent: id(31),
  disabled: id(32),
  codeOfObject: id(40),
  codeOfApp: id(41),
  codeGone: id(42),
  codeOddName: id(43),
};

type Facts = { owner: string | null; access: string; managed: string | null };
const own = (owner: string | null, managed: string | null = null): Facts => ({ owner, access: "own", managed });
const expected: Record<keyof typeof account, Facts> = {
  delegated: { owner: `person ${person}`, access: "owner", managed: null },
  object: own("mail.mailbox/m_1"),
  secondAtObject: own("mail.mailbox/m_1"),
  oldName: own("mail.mailbox/3f0c"),
  oddType: own("legacy.Old Thing:v1/a b"),
  appFirst: own("cloud.app/inventory", "inventory"),
  appSecond: own("cloud.app/inventory"),
  appElsewhere: own("cloud.app/inventory"),
  appOnlyElsewhere: own("cloud.app/lonely"),
  standalone: own(null),
  agent: own(null),
  disabled: own(null),
  codeOfObject: own("grids.base/b_1", "core for core.code/c_object"),
  codeOfApp: own("cloud.app/inventory", "core for core.code/c_ofapp"),
  codeGone: own("grids.base/b_gone"),
  codeOddName: own(null),
};

const factsSql =
  () => sql`CASE WHEN owned_by_user_id IS NOT NULL THEN 'person ' || owned_by_user_id WHEN owned_by_type IS NOT NULL THEN owned_by_type || '/' || owned_by_id END AS owner,
  account_access AS access, managed_by_app || COALESCE(' for ' || managed_for_type || '/' || managed_for_id, '') AS managed`;
const facts = async (accountId: string) => {
  const [row] = await sql<Facts[]>`SELECT ${factsSql()} FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
  return row ? { ...row } : null;
};

type Before = { name: string; kind: string; binding?: [app: string, type: string, id: string]; user?: string; status?: string };
/** Writes like a release that knows only the columns from before. */
const insertBefore = async (accountId: string, row: Before, createdAt: Date, db: SQL = sql) => {
  const [app, type, resource] = row.binding ?? [null, null, null];
  await db`INSERT INTO auth.service_accounts(id, name, kind, status, delegated_user_id, app_id, resource_type, resource_id, created_at)
    VALUES(${accountId}::uuid, ${row.name}, ${row.kind}, ${row.status ?? "active"}, ${row.user ?? null}::uuid, ${app}, ${type}, ${resource}, ${createdAt})`;
};
const accounts: Record<keyof typeof account, Before> = {
  delegated: { name: "Personal", kind: "user_delegated", user: person },
  object: { name: "Mail key", kind: "resource_bound", binding: ["mail", "mailbox", "m_1"] },
  secondAtObject: { name: "Mail key", kind: "resource_bound", binding: ["mail", "mailbox", "m_1"] },
  oldName: { name: "Old id", kind: "resource_bound", binding: ["mail", "mailbox", "3f0c"] },
  oddType: { name: "Odd", kind: "resource_bound", binding: ["legacy", "Old Thing:v1", "a b"] },
  // The app's own account is the oldest one, not the first one in the table.
  appSecond: { name: "By hand", kind: "resource_bound", binding: ["inventory", "cloud.app", "inventory"] },
  appFirst: { name: "Inventory", kind: "resource_bound", binding: ["inventory", "cloud.app", "inventory"] },
  appElsewhere: { name: "Elsewhere", kind: "resource_bound", binding: ["inventory", "cloud.app", "warehouse"] },
  appOnlyElsewhere: { name: "Lonely", kind: "resource_bound", binding: ["lonely", "cloud.app", "inventory"] },
  standalone: { name: "Integration", kind: "standalone" },
  agent: { name: "Agent", kind: "agent" },
  disabled: { name: "Blocked", kind: "agent", status: "disabled" },
  codeOfObject: { name: "code:grids.base:b_1", kind: "code" },
  codeOfApp: { name: "code:app:inventory", kind: "code" },
  codeGone: { name: "code:grids.base:b_gone", kind: "code" },
  codeOddName: { name: "Code without an owner", kind: "code" },
};

const VERSION = "88888888-8888-4888-8888-888888888888";
const people = async () => {
  await sql`INSERT INTO auth.users(id, uid, provider, profile, display_name, given_name, sn, mail) VALUES
    (${person}::uuid, 'example-person', 'local', 'user', 'Example Person', 'Example', 'Person', 'person@example.test'),
    (${gone}::uuid, 'example-gone', 'local', 'user', 'Gone Person', 'Gone', 'Person', 'gone@example.test')`;
};
const fill = async () => {
  await sql`DELETE FROM auth.service_accounts`;
  await people();
  const oldest: (keyof typeof account)[] = ["appElsewhere", "appFirst", "appSecond"];
  for (const [name, row] of Object.entries(accounts) as [keyof typeof account, Before][])
    await insertBefore(account[name], row, at(oldest.includes(name) ? oldest.indexOf(name) : 10));
  await sql`INSERT INTO code.codes(id, owner_kind, owner_type, owner_id, service_account_id, title)
    VALUES('c_object', 'resource', 'grids.base', 'b_1', ${account.codeOfObject}::uuid, 'Of an object')`;
  await sql`INSERT INTO code.codes(id, owner_kind, owner_app_id, service_account_id, title)
    VALUES('c_ofapp', 'app', 'inventory', ${account.codeOfApp}::uuid, 'Of an app')`;
};
const table = () => sql`SELECT xmin::text AS written, to_jsonb(account) AS row FROM auth.service_accounts account ORDER BY id`;
const schema = async () => {
  const [row] = await sql<{ schema: unknown }[]>`SELECT jsonb_build_object(
    'columns', (SELECT jsonb_agg(attname ORDER BY attname) FROM pg_attribute
      WHERE attrelid = 'auth.service_accounts'::regclass AND attnum > 0 AND NOT attisdropped),
    'constraints', (SELECT jsonb_agg(conname || pg_get_constraintdef(oid) ORDER BY conname) FROM pg_constraint WHERE conrelid = 'auth.service_accounts'::regclass),
    'indexes', (SELECT jsonb_agg(indexdef ORDER BY indexdef) FROM pg_indexes WHERE schemaname = 'auth' AND tablename = 'service_accounts'),
    'triggers', (SELECT jsonb_agg(tgname || tgenabled::text ORDER BY tgname) FROM pg_trigger WHERE tgrelid = 'auth.service_accounts'::regclass AND NOT tgisinternal)
  ) AS schema`;
  return row!.schema;
};
/** A refusal by a rule of the table, or by its trigger. Matchers do not start Bun's lazy SQL. */
const refusal = (statement: { execute(): Promise<unknown> }) =>
  statement.execute().then(
    () => "accepted",
    (error: { errno?: string; constraint?: string; message: string }) => `${error.errno} ${error.constraint ?? error.message}`,
  );

/** The check as #6928 first installed it: without a kind there was only the account with rights of its own. */
const CHECK_BEFORE = `CASE WHEN kind IS NULL THEN owned_by_user_id IS NOT NULL AND account_access IS NOT DISTINCT FROM 'own' AND num_nonnulls(
  delegated_user_id, app_id, resource_type, resource_id, owned_by_type, owned_by_id, managed_by_app, managed_for_type, managed_for_id, handle) = 0 ELSE
    owned_by_user_id IS NOT DISTINCT FROM CASE WHEN kind = 'user_delegated' THEN delegated_user_id END
    AND owned_by_type IS NOT DISTINCT FROM CASE kind
      WHEN 'resource_bound' THEN CASE WHEN 'cloud.app' IN (resource_type, app_id || '.' || resource_type) THEN 'cloud.app' ELSE app_id || '.' || resource_type END
      WHEN 'code' THEN CASE WHEN name LIKE 'code:app:_%' THEN 'cloud.app' ELSE substring(name FROM '^code:([^:]*[.][^:]*):.+$') END
    END
    AND owned_by_id IS NOT DISTINCT FROM CASE kind
      WHEN 'resource_bound' THEN CASE WHEN 'cloud.app' IN (resource_type, app_id || '.' || resource_type) THEN app_id ELSE resource_id END
      WHEN 'code' THEN CASE WHEN name LIKE 'code:app:_%' THEN substr(name, 10) ELSE substring(name FROM '^code:[^:]*[.][^:]*:(.+)$') END
    END
    AND account_access IS NOT DISTINCT FROM CASE WHEN kind = 'user_delegated' THEN 'owner' ELSE 'own' END
    AND (managed_by_app IS NULL OR COALESCE(
      ((kind = 'resource_bound' AND resource_type = 'cloud.app' AND resource_id = app_id) AND managed_by_app = app_id AND managed_for_type IS NULL)
      OR (owned_by_type <> 'cloud.app' AND managed_by_app = app_id AND managed_for_type IS NOT NULL)
      OR (kind = 'code' AND managed_by_app = 'core' AND managed_for_type = 'core.code'), false))
  END`;

/** The check that knew the account of a named thing already, but took an empty text for its name. */
const CHECK_WITHOUT_NAMES = CHECK_BEFORE.replace(
  /account_access IS NOT DISTINCT FROM 'own' AND num_nonnulls\([^)]*\) = 0 ELSE/,
  `num_nonnulls(delegated_user_id, app_id, resource_type, resource_id, owned_by_type, owned_by_id, handle) = 0
    AND ((account_access IS NOT DISTINCT FROM 'own' AND num_nonnulls(managed_by_app, managed_for_type, managed_for_id) = 0)
      OR (account_access IS NOT DISTINCT FROM 'owner' AND managed_by_app IS NOT DISTINCT FROM 'core'
        AND num_nonnulls(managed_for_type, managed_for_id) = 2)) ELSE`,
);

databaseSuite()("the facts about a service account", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  useTestAppRegistry(["core", "grids", "mail", "inventory"]);
  let beforeMigration: Awaited<ReturnType<typeof table>>;

  beforeAll(async () => {
    database = await useMigratedDatabase("service_account_facts");
    await withoutFacts();
    await fill();
    beforeMigration = await table();
  });
  afterAll(async () => {
    await database?.drop();
  });

  test("an error in the middle leaves the table as it was", async () => {
    const before = await schema();
    // Fails at the last step of the change, after every row was written.
    const breaking = new Proxy(sql, {
      get(target, property) {
        if (property !== "begin") return Reflect.get(target, property);
        return (run: (tx: SQL) => Promise<unknown>) =>
          target.begin((tx) =>
            run(
              new Proxy(tx, {
                apply(statement, self, args) {
                  if (String(args[0]).includes("service_accounts_owner_user_id_fkey")) throw new Error("stopped halfway");
                  return Reflect.apply(statement, self, args);
                },
              }),
            ),
          );
      },
    });
    await expect(migrate(breaking)).rejects.toThrow("stopped halfway");
    expect(await schema()).toEqual(before);
    expect(await table()).toEqual(beforeMigration);
  });

  test("every account from before gets its facts, keeps everything else, and wakes no live connection", async () => {
    await sql`DELETE FROM events.outbox`;
    await migrate();
    const seen: Record<string, unknown> = {};
    for (const [name, accountId] of Object.entries(account)) seen[name] = await facts(accountId);
    expect(seen).toEqual(expected);
    expect(await sql`SELECT kind FROM events.outbox`).toHaveLength(0);
    for (const [index, { row }] of (await table()).entries()) expect(row).toMatchObject(beforeMigration[index]!.row);
  });

  test("no other table has a column of these names, so a query of an older version that joins accounts keeps its meaning", async () => {
    const names = [
      "owned_by_user_id",
      "owned_by_type",
      "owned_by_id",
      "account_access",
      "managed_by_app",
      "managed_for_type",
      "managed_for_id",
    ];
    const columns = await sql<{ place: string }[]>`SELECT DISTINCT table_schema || '.' || table_name AS place
      FROM information_schema.columns WHERE column_name = ANY(${toPgTextArray(names)}::text[])`;
    expect(columns.map((column) => column.place)).toEqual(["auth.service_accounts"]);
  });

  test("a second start writes no row and changes nothing about the table", async () => {
    const [rows, shape] = [await table(), await schema()];
    await migrate();
    await migrateCode();
    expect(await table()).toEqual(rows);
    expect(await schema()).toEqual(shape);
  });

  test("every way to sign in keeps its person, its scopes, its rights and its number of statements", async () => {
    const [clock] = await sql<{ now: Date }[]>`SELECT now() AS now`;
    setSystemTime(clock!.now);
    const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
    const kid = crypto.randomUUID();
    const key = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid, alg: "RS256", use: "sig" }] });
    const verify = oauthTokens.verifyAccessToken;
    const verifier = spyOn(oauthTokens, "verifyAccessToken").mockImplementation((token, audience) =>
      verify(token, audience, { issuer: ISSUER, key }),
    );
    // The account itself may read, the person may write. So the permission shows whose rights a sign-in uses.
    const permission = async (subject: Parameters<typeof getEffectivePermission>[0]["subject"], accountId: string) => {
      const grants = await sql<{ id: string }[]>`INSERT INTO auth.access(service_account_id, user_id, permission)
        VALUES (${accountId}::uuid, NULL, 'read'), (NULL, ${person}::uuid, 'write') RETURNING id`;
      const allowed = await getEffectivePermission({ accessIds: grants.map((grant) => grant.id), subject });
      await sql`DELETE FROM auth.access WHERE id = ANY(${toPgTextArray(grants.map((grant) => grant.id))}::uuid[])`;
      return allowed;
    };
    const probe = new Hono<AuthContext>().use(auth.requireRole("authenticated")).get("/", (c) => {
      const actor = c.get("actor");
      return c.json({
        actor: actor.kind === "service_account" && actor.serviceAccount.id,
        person: actor.kind === "service_account" ? (actor.delegatedUser?.id ?? null) : null,
        subject: c.get("accessSubject"),
        scopes: actor.kind === "service_account" ? actor.scopes : null,
      });
    });
    const meter = await meterSql();
    type SignIn = { actor: string; person: string | null; subject: Parameters<typeof permission>[0]; scopes: string[] };
    const measured = async (accountId: string, run: () => Promise<SignIn | null>) => {
      let result: SignIn | null = null;
      const statements = await meter.during(async () => {
        result = await run();
      });
      const signIn = result as SignIn | null;
      if (!signIn) return `refused, ${statements.length}`;
      expect(signIn.actor).toBe(accountId);
      const as = signIn.person === null ? signIn.subject : { ...signIn.subject, person: signIn.person };
      expect(as).toMatchObject(
        signIn.person === null ? { type: "service_account", serviceAccountId: accountId } : { type: "user", userId: person, person },
      );
      const rights = await permission(signIn.subject, accountId);
      return `${signIn.person === null ? "itself" : "person"} [${signIn.scopes}] ${rights}, ${statements.length}`;
    };
    const bearer = async (token: string) => {
      const response = await probe.request("/", { headers: { authorization: `Bearer ${token}` } });
      return response.status === 200 ? ((await response.json()) as SignIn) : null;
    };
    const passedOn = async (authority: InvocationAuthority) => {
      const resolved = await resolveInvocationAuthority({
        ...authority,
        act: { sub: "app:core" },
        jti: crypto.randomUUID(),
        exp: Math.floor(Date.now() / 1_000) + 60,
      });
      if (resolved?.actor.kind !== "service_account") return null;
      const { serviceAccount, delegatedUser, scopes } = resolved.actor;
      return { actor: serviceAccount.id, person: delegatedUser?.id ?? null, subject: resolved.accessSubject, scopes };
    };

    const signIns: Record<string, Record<string, string>> = {};
    try {
      for (const name of ["delegated", "object", "appFirst", "appElsewhere", "standalone", "agent", "disabled", "codeOfObject"] as const) {
        const accountId = account[name];
        const row = accounts[name];
        const credential =
          row.kind === "code"
            ? null
            : await serviceAccountCredentials.createApiToken({ serviceAccountId: accountId, name: "Key", scopes: ["mail:read"] });
        const client = `client-${name}`;
        await sql`INSERT INTO oauth.clients(name, client_id, redirect_uris) VALUES (${client}, ${client}, ARRAY[]::text[])`;
        const now = Math.floor(Date.now() / 1_000);
        const access = await new SignJWT({
          token_use: "access",
          principal_type: "service_account",
          service_account_id: accountId,
          client_id: client,
          scope: "mail:read",
        })
          .setProtectedHeader({ alg: "RS256", kid })
          .setIssuer(ISSUER)
          .setSubject(accountId)
          .setAudience("cloud")
          .setIssuedAt(now)
          .setExpirationTime(now + 600)
          .sign(privateKey);
        const subject =
          row.kind === "user_delegated"
            ? { access_subject_type: "user" as const, access_subject_id: person, delegated_user_id: person }
            : { access_subject_type: "service_account" as const, access_subject_id: accountId };
        const principal = { sub: accountId, principal_type: "service_account" as const, ...subject };

        const code = row.kind === "code";
        // The account of an object runs its orders in the app of that object.
        const app = row.binding?.[0] ?? "grids";
        const [mandate] = await sql<{ id: string }[]>`INSERT INTO auth.mandates
          (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy)
          VALUES ('service_account', ${accountId}::uuid, ${code ? "core" : app}, ${code ? "code.version" : `${app}.workflow`},
            ${code ? VERSION : name}, ${JSON.stringify({ version: 1, apps: [app], operations: ["workflow.run"], actions: "deny" })}::text::jsonb) RETURNING id`;
        const background = async () => {
          const issued = await mandates.validateIssueAuthority({
            mandateId: mandate!.id,
            ownerAppId: code ? "core" : app,
            targetAppId: app,
            operation: "workflow.run",
            codeRun: code,
          });
          if (!issued.ok) return null;
          return passedOn({
            sub: issued.data.subject.id,
            principal_type: "service_account",
            ...(issued.data.personId === null
              ? { access_subject_type: "service_account", access_subject_id: issued.data.subject.id }
              : { access_subject_type: "user", access_subject_id: issued.data.personId, delegated_user_id: issued.data.personId }),
            credential_kind: "mandate",
            scopes: [],
            mandate_id: issued.data.mandateId,
            mandate_revision: issued.data.mandateRevision,
            workload_type: issued.data.workloadType,
            workload_id: issued.data.workloadId,
            ...(code ? { workload_run: crypto.randomUUID() } : {}),
          });
        };
        signIns[name] = {
          key: credential?.ok ? await measured(accountId, () => bearer(credential.data.token)) : "none",
          oauth: await measured(accountId, () => bearer(access)),
          passedOn: await measured(accountId, () => passedOn({ ...principal, credential_kind: "api_key", scopes: ["mail:read"] })),
          mandate: await measured(accountId, background),
        };
      }
    } finally {
      await meter.close();
      verifier.mockRestore();
      setSystemTime();
    }
    // Who acts, with which scopes, what that person or account may do, and the statements of this sign-in.
    const itself = (level: "none" | "read") => ({
      key: `itself [mail:read] ${level}, 6`,
      oauth: `itself [mail:read] ${level}, 1`,
      passedOn: `itself [mail:read] ${level}, 1`,
      mandate: `itself [] ${level}, 3`,
    });
    expect(signIns).toEqual({
      delegated: {
        key: "person [mail:read] write, 8",
        oauth: "person [mail:read] write, 2",
        passedOn: "person [mail:read] write, 2",
        // Only for an account with all rights of its person, one more statement asks whether the mandate still counts.
        mandate: "person [] write, 8",
      },
      object: itself("read"),
      // The app signs in with it, so what is shared with it does not count.
      appFirst: itself("none"),
      appElsewhere: itself("read"),
      standalone: itself("read"),
      agent: itself("read"),
      disabled: { key: "refused, 2", oauth: "refused, 1", passedOn: "refused, 1", mandate: "refused, 1" },
      // Code signs in only through the mandate of its version.
      codeOfObject: { key: "none", oauth: "refused, 1", passedOn: "refused, 1", mandate: "itself [read,write] read, 2" },
    });
  }, 30_000);

  test("every way to sign in carries the facts of the account", async () => {
    const credential = await serviceAccountCredentials.createApiToken({
      serviceAccountId: account.appFirst,
      name: "Facts",
      scopes: ["read"],
    });
    if (!credential.ok) throw new Error(credential.error.message);
    const known = {
      owner: { kind: "resource", ref: { type: "cloud.app", id: "inventory" } },
      access: "own",
      managedBy: { appId: "inventory", for: null },
    } as const;
    expect((await serviceAccountCredentials.authenticateApiToken(credential.data.token))?.serviceAccount).toMatchObject(known);
    await sql`INSERT INTO oauth.clients(name, client_id, redirect_uris) VALUES ('facts', 'facts', ARRAY[]::text[])`;
    const oauth = await oauthTokens.resolveOAuthTokenActor({ client_id: "facts", service_account_id: account.appFirst });
    expect(oauth).toMatchObject({ kind: "service_account", serviceAccount: known });
    expect(await serviceAccounts.get({ id: account.codeOfObject })).toMatchObject({
      owner: { kind: "resource", ref: { type: "grids.base", id: "b_1" } },
      access: "own",
      managedBy: { appId: "core", for: { type: "core.code", id: "c_object" } },
    });
    expect(await serviceAccounts.get({ id: account.delegated })).toMatchObject({
      owner: { kind: "person", userId: person },
      access: "owner",
      managedBy: null,
    });
    expect(await serviceAccounts.get({ id: account.agent })).toMatchObject({ owner: { kind: "organization" }, managedBy: null });
  });

  test("a writer that knows only the columns from before gets the right facts for every kind", async () => {
    const rows: [Before, Facts][] = [
      [
        { name: "New", kind: "user_delegated", user: gone },
        { owner: `person ${gone}`, access: "owner", managed: null },
      ],
      [{ name: "New", kind: "resource_bound", binding: ["mail", "mailbox", "m_2"] }, own("mail.mailbox/m_2")],
      [{ name: "New", kind: "resource_bound", binding: ["newapp", "cloud.app", "newapp"] }, own("cloud.app/newapp", "newapp")],
      [{ name: "Second", kind: "resource_bound", binding: ["newapp", "cloud.app", "newapp"] }, own("cloud.app/newapp")],
      [{ name: "New standalone", kind: "standalone" }, own(null)],
      [{ name: "New agent", kind: "agent" }, own(null)],
      [{ name: "code:mail.mailbox:m_9", kind: "code" }, own("mail.mailbox/m_9")],
      [{ name: "code:app:newapp", kind: "code" }, own("cloud.app/newapp")],
    ];
    const ids: string[] = [];
    for (const [row, want] of rows) {
      const accountId = crypto.randomUUID();
      await insertBefore(accountId, row, at(30));
      ids.push(accountId);
      expect(await facts(accountId)).toEqual(want);
    }
    // A Core from before adds the Code after its account.
    await sql`INSERT INTO code.codes(id, owner_kind, owner_app_id, service_account_id, title)
      VALUES('c_before', 'app', 'newapp', ${ids[7]!}::uuid, 'From before')`;
    expect(await facts(ids[7]!)).toEqual(own("cloud.app/newapp", "core for core.code/c_before"));
    // Its updates carry the facts along, too.
    await sql`UPDATE auth.service_accounts SET resource_id = 'm_3' WHERE id = ${ids[1]!}::uuid`;
    expect(await facts(ids[1]!)).toEqual(own("mail.mailbox/m_3"));
    await sql`UPDATE auth.service_accounts SET name = 'Renamed', status = 'disabled' WHERE id = ${ids[2]!}::uuid`;
    expect(await facts(ids[2]!)).toEqual(own("cloud.app/newapp", "newapp"));
    // A row that fits no kind is refused, not guessed.
    expect(await refusal(sql`INSERT INTO auth.service_accounts(name, kind) VALUES ('No owner in the name', 'code')`)).toStartWith("23514 ");
    // The account of a person goes with the person.
    await sql`DELETE FROM auth.users WHERE id = ${gone}::uuid`;
    expect(await facts(ids[0]!)).toBeNull();
  });

  test("the database refuses facts that do not fit together", async () => {
    const insert = (columns: string, values: string) =>
      refusal(sql.unsafe(`INSERT INTO auth.service_accounts(name, ${columns}) VALUES ('Refused', ${values})`));
    const OWNER = "23514 service_accounts_owner_check";
    const ACCESS = "23514 service_accounts_access_check";
    const MANAGED = "23514 service_accounts_managed_check";
    const FACTS = "23514 service_accounts_facts_check";
    // PostgreSQL names the first broken rule in alphabetical order, so these also show which rule holds alone.
    expect(await insert("kind, account_access", "'agent', 'owner'")).toBe(ACCESS);
    expect([OWNER, FACTS]).toContain(
      await insert(
        "kind, account_access, owned_by_user_id, owned_by_type, owned_by_id",
        `'agent', 'own', '${person}', 'mail.mailbox', 'm'`,
      ),
    );
    expect([OWNER, FACTS]).toContain(await insert("kind, account_access, owned_by_type", "'agent', 'own', 'mail.mailbox'"));
    expect([MANAGED, FACTS]).toContain(
      await insert("kind, account_access, managed_for_type, managed_for_id", "'agent', 'own', 'core.code', 'c'"),
    );
    expect([MANAGED, FACTS]).toContain(
      await insert("kind, account_access, managed_by_app, managed_for_type", "'agent', 'own', 'core', 'core.code'"),
    );
    expect(await insert("kind, account_access, managed_by_app", "'agent', 'own', 'mail'")).toBe(FACTS);
    expect(await insert("kind, account_access, owned_by_type, owned_by_id", "'agent', 'own', 'mail.mailbox', 'm'")).toBe(FACTS);
    expect(await insert("kind, account_access, owned_by_user_id", `'agent', 'own', '${person}'`)).toBe(FACTS);
    const bound = "kind, app_id, resource_type, resource_id, account_access, owned_by_type, owned_by_id";
    expect(await insert(bound, "'resource_bound', 'mail', 'mailbox', 'm', 'own', 'mail.mailbox', 'other'")).toBe(FACTS);
    expect(await insert(`${bound}, managed_by_app`, "'resource_bound', 'mail', 'mailbox', 'm', 'own', 'mail.mailbox', 'm', 'mail'")).toBe(
      FACTS,
    );
    // An app looks after an account for a thing of its own, at an object of its own.
    const managed = `${bound}, managed_by_app, managed_for_type, managed_for_id`;
    const atMailbox = "'resource_bound', 'mail', 'mailbox', 'm', 'own', 'mail.mailbox', 'm'";
    expect(await insert(managed, `${atMailbox}, 'spaces', 'spaces.rule', '1'`)).toBe(FACTS);

    const update = (accountId: string, change: string) =>
      refusal(sql.unsafe(`UPDATE auth.service_accounts SET ${change} WHERE id = '${accountId}'`));
    expect(await update(account.delegated, "account_access = 'own'")).toBe(FACTS);
    expect(await update(account.delegated, "owned_by_user_id = NULL")).toBe(ACCESS);
    expect(await update(account.agent, `account_access = 'owner', owned_by_user_id = '${person}'`)).toBe(FACTS);
    expect(await update(account.object, "owned_by_id = 'other'")).toBe(FACTS);
    expect(await update(account.object, "resource_id = 'other', owned_by_type = 'mail.folder'")).toBe(FACTS);
    expect(await update(account.appSecond, "managed_by_app = 'mail'")).toBe(FACTS);
    for (const change of ["name = 'code:grids.base:b_2'", "managed_for_id = 'c_ofapp'", "managed_by_app = NULL", "kind = 'agent'"])
      expect(await update(account.codeOfObject, change)).toStartWith("23514 ");
    for (const [name, accountId] of Object.entries(account)) expect(await facts(accountId)).toEqual(expected[name as keyof typeof account]);
  });

  test("Core keeps an account with the rights of a person for a named thing, and every other managed account of a person is refused", async () => {
    const FACTS = "23514 service_accounts_facts_check";
    const columns =
      "id, name, owned_by_user_id, account_access, managed_by_app, managed_for_type, managed_for_id, kind, delegated_user_id, app_id, resource_type, resource_id, owned_by_type, owned_by_id, handle";
    const form = { access: "'owner'", app: "'core'", type: "'example.thing'", thing: "'1'" };
    const insert = (accountId: string, change: Partial<typeof form>, rest: Record<string, string> = {}) => {
      const { access, app, type, thing } = { ...form, ...change };
      const older = ["kind", "delegated_user_id", "app_id", "resource_type", "resource_id", "owned_by_type", "owned_by_id", "handle"];
      return refusal(
        sql.unsafe(`INSERT INTO auth.service_accounts(${columns}) VALUES ('${accountId}', 'Example', '${person}', ${access}, ${app},
          ${type}, ${thing}, ${older.map((column) => rest[column] ?? "NULL").join(", ")})`),
      );
    };
    const managed = id(100);
    try {
      expect(await insert(managed, {})).toBe("accepted");
      // Whatever the thing is: the rule knows no type.
      expect(await insert(id(101), { type: "'core.code'", thing: "'c_example'" })).toBe("accepted");
      expect(await insert(id(102), {})).toBe("23505 uniq_service_accounts_managed");

      expect(await insert(id(102), { access: "'own'", thing: "'2'" })).toBe(FACTS);
      for (const app of ["'mail'", "NULL"])
        expect(["23514 service_accounts_managed_check", FACTS]).toContain(await insert(id(102), { app, thing: "'2'" }));
      expect(await insert(id(102), { type: "NULL", thing: "NULL" })).toBe(FACTS);
      expect(await insert(id(102), { app: "NULL", type: "NULL", thing: "NULL" })).toBe(FACTS);
      expect(["23514 service_accounts_managed_check", FACTS]).toContain(await insert(id(102), { thing: "NULL" }));
      for (const empty of [{ type: "''" }, { thing: "''" }, { type: "''", thing: "''" }]) expect(await insert(id(102), empty)).toBe(FACTS);
      for (const [column, value] of [
        ["kind", "'agent'"],
        ["delegated_user_id", `'${person}'`],
        ["app_id", "'core'"],
        ["resource_type", "'thing'"],
        ["resource_id", "'2'"],
        ["handle", "'example'"],
      ] as const)
        expect(await insert(id(102), { thing: "'2'" }, { [column]: value }), column).toStartWith("23514 ");

      const update = (accountId: string, change: string) =>
        refusal(sql.unsafe(`UPDATE auth.service_accounts SET ${change} WHERE id = '${accountId}'`));
      expect(await update(managed, "account_access = 'own'")).toBe(FACTS);
      expect(await update(managed, "managed_by_app = NULL, managed_for_type = NULL, managed_for_id = NULL")).toBe(FACTS);
      expect(await update(managed, "status = 'disabled'")).toBe("accepted");
      // Neither can an account by hand of the same person become one.
      await sql`INSERT INTO auth.service_accounts(id, name, owned_by_user_id, account_access)
        VALUES (${id(103)}::uuid, 'By hand', ${person}::uuid, 'own')`;
      expect(await update(id(103), "managed_by_app = 'core', managed_for_type = 'example.thing', managed_for_id = '3'")).toBe(FACTS);
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id IN (${managed}::uuid, ${id(101)}::uuid, ${id(103)}::uuid)`;
    }
  });

  test("an app names what its account exists for, too", async () => {
    const insert = (type: string, thing: string) =>
      refusal(sql`INSERT INTO auth.service_accounts (id, name, kind, app_id, resource_type, resource_id, owned_by_type, owned_by_id,
          account_access, managed_by_app, managed_for_type, managed_for_id)
        VALUES (${id(120)}::uuid, 'Rule', 'resource_bound', 'inventory', 'item', '7', 'inventory.item', '7', 'own', 'inventory', ${type}, ${thing})`);
    for (const [type, thing] of [
      ["", "rule-1"],
      ["inventory.rule", ""],
    ] as const)
      expect(await insert(type, thing)).toBe("23514 service_accounts_facts_check");
    expect(await insert("inventory.rule", "rule-1")).toBe("accepted");
    await sql`DELETE FROM auth.service_accounts WHERE id = ${id(120)}::uuid`;
  });

  test("a database with a check from before gets the new one, and the start after that changes nothing", async () => {
    const wanted = await schema();
    const install = (check: string) =>
      sql
        .unsafe(`ALTER TABLE auth.service_accounts DROP CONSTRAINT service_accounts_facts_check,
          ADD CONSTRAINT service_accounts_facts_check CHECK (${check})`)
        .simple();
    await install(CHECK_WITHOUT_NAMES);
    expect(await schema()).not.toEqual(wanted);
    await migrate();
    expect(await schema()).toEqual(wanted);
    await sql`DELETE FROM auth.service_accounts WHERE kind IS NULL`;
    await install(CHECK_BEFORE);
    expect(await schema()).not.toEqual(wanted);
    const store = () =>
      refusal(sql`INSERT INTO auth.service_accounts(id, name, owned_by_user_id, account_access, managed_by_app, managed_for_type, managed_for_id)
        VALUES (${id(110)}::uuid, 'Example agent', ${person}::uuid, 'owner', 'core', 'example.thing', '10')`);
    expect(await store()).toBe("23514 service_accounts_facts_check");

    await migrate();
    expect(await schema()).toEqual(wanted);
    expect(await store()).toBe("accepted");
    const constraint = () => sql`SELECT oid FROM pg_constraint WHERE conname = 'service_accounts_facts_check'`.values();
    const [rows, second] = [await table(), await constraint()];
    await migrate();
    expect(await table()).toEqual(rows);
    expect(await constraint()).toEqual(second);
    await sql`DELETE FROM auth.service_accounts WHERE id = ${id(110)}::uuid`;
  });

  test("one managed account per owner and purpose, a blocked one counts, and accounts by hand stay free", async () => {
    const ONE = "23505 uniq_service_accounts_managed";
    expect(await refusal(sql`UPDATE auth.service_accounts SET managed_by_app = 'inventory' WHERE id = ${account.appSecond}::uuid`)).toBe(
      ONE,
    );
    const code = (codeId: string) =>
      refusal(sql`INSERT INTO auth.service_accounts(name, kind, account_access, owned_by_type, owned_by_id, managed_by_app, managed_for_type, managed_for_id)
        VALUES ('code:grids.base:b_1', 'code', 'own', 'grids.base', 'b_1', 'core', 'core.code', ${codeId})`);
    expect(await code("c_object")).toBe(ONE);
    expect(await code("c_another")).toBe("accepted");
    for (const name of ["By hand", "By hand"]) {
      const created = await serviceAccounts.createResourceBound({ name, appId: "mail", resourceType: "mailbox", resourceId: "m_1" });
      if (!created.ok) throw new Error(created.error.message);
      expect(await facts(created.data.id)).toEqual(own("mail.mailbox/m_1"));
    }

    const binding = { name: "Inventory", appId: "inventory", resourceType: "cloud.app", resourceId: "inventory" };
    const byHand = await serviceAccounts.createResourceBound(binding);
    if (!byHand.ok) throw new Error(byHand.error.message);
    expect(await facts(byHand.data.id)).toEqual(own("cloud.app/inventory"));

    await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${account.appFirst}::uuid`;
    expect(await serviceAccounts.getOrCreateResourceBound(binding)).toMatchObject({
      ok: true,
      data: { id: account.appFirst, status: "disabled" },
    });
    await sql`UPDATE auth.service_accounts SET status = 'active' WHERE id = ${account.appFirst}::uuid`;
  });

  test("two containers of a new app that start at the same time get the same account", async () => {
    for (let round = 0; round < 10; round++) {
      const appId = `starting-${round}`;
      const start = () => serviceAccounts.getOrCreateResourceBound({ name: appId, appId, resourceType: "cloud.app", resourceId: appId });
      const started = await Promise.all(Array.from({ length: 4 }, start));
      const ids = started.map((result) => (result.ok ? result.data.id : result.error.message));
      expect(new Set(ids).size).toBe(1);
      const rows = await sql<{ id: string }[]>`SELECT id FROM auth.service_accounts WHERE app_id = ${appId}`;
      expect(rows.map((row) => row.id)).toEqual([ids[0]!]);
      expect(await facts(ids[0]!)).toEqual(own(`cloud.app/${appId}`, appId));
    }
  });

  test("without its own account an app gets a new one, and never uses one that was created by hand", async () => {
    const binding = { name: "Orphan", appId: "orphan", resourceType: "cloud.app", resourceId: "orphan" };
    const [first, byHand, byBefore] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const row: Before = { name: "Orphan", kind: "resource_bound", binding: ["orphan", "cloud.app", "orphan"] };
    await insertBefore(first, row, at(50));
    await insertBefore(byHand, row, at(51));
    await sql`DELETE FROM auth.service_accounts WHERE id = ${first}::uuid`;
    await insertBefore(byBefore, row, at(52));
    const created = await serviceAccounts.createResourceBound(binding);
    if (!created.ok) throw new Error(created.error.message);
    for (const accountId of [byHand, byBefore, created.data.id]) expect(await facts(accountId)).toEqual(own("cloud.app/orphan"));
    const managed = await serviceAccounts.getOrCreateResourceBound(binding);
    if (!managed.ok) throw new Error(managed.error.message);
    expect([byHand, byBefore, created.data.id]).not.toContain(managed.data.id);
    expect(await facts(managed.data.id)).toEqual(own("cloud.app/orphan", "orphan"));
  });

  test("the account of an app is its oldest one, also when a transaction that began earlier adds another one later", async () => {
    // An older version takes the oldest account for its own, so both versions must mean the same one.
    const slow = await sql.begin(async (tx) => {
      await tx`SELECT now()`;
      await sql`INSERT INTO auth.service_accounts(name, kind, app_id, resource_type, resource_id)
        VALUES ('First', 'resource_bound', 'slowstart', 'cloud.app', 'slowstart')`;
      const [row] = await tx<{ id: string }[]>`INSERT INTO auth.service_accounts(name, kind, app_id, resource_type, resource_id)
        VALUES ('Second', 'resource_bound', 'slowstart', 'cloud.app', 'slowstart') RETURNING id`;
      return row!.id;
    });
    const rows = await sql<{ id: string; name: string }[]>`SELECT id, name FROM auth.service_accounts
      WHERE app_id = 'slowstart' ORDER BY created_at`;
    expect(rows.map((row) => row.name)).toEqual(["First", "Second"]);
    expect(await facts(rows[0]!.id)).toEqual(own("cloud.app/slowstart", "slowstart"));
    expect(await facts(slow)).toEqual(own("cloud.app/slowstart"));
  });

  test("of two writers from before at the same app exactly one gets the account of the app", async () => {
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
    const row: Before = { name: "Old start", kind: "resource_bound", binding: ["oldstart", "cloud.app", "oldstart"] };
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let inserted = () => {};
    const ready = new Promise<void>((resolve) => {
      inserted = resolve;
    });
    const one = sql.begin(async (tx) => {
      await insertBefore(first, row, at(40), tx);
      inserted();
      await held;
    });
    await ready;
    const two = insertBefore(second, row, at(41));
    release();
    await Promise.all([one, two]);
    expect(await facts(first)).toEqual(own("cloud.app/oldstart", "oldstart"));
    expect(await facts(second)).toEqual(own("cloud.app/oldstart"));
  });
});
