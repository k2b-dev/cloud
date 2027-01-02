// An application with a database role of its own, after an update. The role has every right on what the release before
// left, and on new tables only what the update notes grant. With that it does what each application does.

import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { SQL } from "bun";
import { migrate as migrateAuth } from "../../../apps/cloud/services/core/src/migrate/core/auth";
import { migrate as migrateRoomAccess } from "../../../apps/cloud/services/core/src/migrate/core/room-access-events";
import { migrate as changeOver } from "../../../apps/cloud/services/core/src/migrate/core/service-account-changeover";
import { toReleaseSchema } from "../../../apps/cloud/services/core/test/service-account-release.test-fixture";
import { bindPlatformClients, createSql, redis, sql } from "../../../packages/cloud/src/runtime/clients";
import * as connectionState from "../../../packages/cloud/src/runtime/connections";
import { createAccess, deleteAccess, getEffectivePermission, resolveHistoryActors, updateAccess } from "../../../packages/cloud/src/server";
import { audit, serviceAccountCredentials, serviceAccounts } from "../../../packages/cloud/src/services";
import {
  currentMandateAuthority,
  type InvocationPrincipalClaims,
  resolveInvocationAuthority,
} from "../../../packages/cloud/src/services/identity/invocation-actor";
import { endMissingAccounts } from "../../../packages/cloud/src/services/service-account-end";
import { accountsWithoutObject, takeOverServiceAccounts, takeovers } from "../../../packages/cloud/src/services/service-account-takeover";
import { loadCurrentUser } from "../../../packages/cloud/src/services/session/user";
import { historyActorLabel } from "../../../packages/cloud/src/shared";
import { databaseSuite, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";
import { createTables, LIBRARY, library, shelvesBefore } from "./service-account-takeover.test-fixture";

const notes = new URL("../../../apps/cloud/docs/docs/en/operations/deployment-upgrades.md", import.meta.url);
/**
 * Tables of the update that only Core and its command use. A new table belongs here or into the update notes.
 * toReleaseSchema() fails as long as a new table counts as one of the release.
 */
const ONLY_CORE: string[] = [];

databaseSuite()("an application with a database role of its own", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let application: SQL;
  let added: string[];
  let grants: string[];
  // Roles belong to the whole server, so each run has its own.
  const role = `application_${crypto.randomUUID().slice(0, 8)}`;
  const object = { appId: "inventory", resourceType: "item", resourceId: "item-1" };
  let person: string;
  /** An account at the object that no key opens. The changeover disables it. */
  let unused: string;
  /** An object whose key monitoring or a source used until the update. */
  const watched = { ...object, resourceId: "item-2" };
  /** Accounts that the library gave its shelves: with a program and a key, and at a shelf that is gone. */
  const libraryAccounts = { shelf: "", gone: "" };
  const oldKey = { prefix: "a".repeat(24), secret: "0123456789abcdef" };

  const tables = async () =>
    (
      await sql<{ name: string }[]>`SELECT schemaname || '.' || tablename AS name FROM pg_tables
        WHERE schemaname !~ '^pg_' AND schemaname <> 'information_schema' ORDER BY 1`
    ).map(({ name }) => name);
  const asApplication = async <T>(work: () => Promise<T>): Promise<T> => {
    const restore = bindPlatformClients({ sql: application, redis });
    try {
      return await work();
    } finally {
      restore();
    }
  };
  const refused = async (work: () => Promise<unknown>) => {
    try {
      await asApplication(work);
      return null;
    } catch (error) {
      return error instanceof SQL.PostgresError ? error.errno : error;
    }
  };
  const valueOf = <T>(result: { ok: true; data: T } | { ok: false; error: unknown }): T => {
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    return result.data;
  };

  beforeAll(async () => {
    database = await useMigratedDatabase("application_role");
    await toReleaseSchema();
    const [owner] = await sql<{ id: string }[]>`
      INSERT INTO auth.users(uid, provider, profile, display_name) VALUES ('ada', 'local', 'user', 'Ada') RETURNING id`;
    person = owner!.id;
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts(name, kind, app_id, resource_type, resource_id)
      VALUES ('Old import', 'resource_bound', ${object.appId}, ${object.resourceType}, ${object.resourceId}) RETURNING id`;
    unused = account!.id;
    await sql`WITH account AS (
        INSERT INTO auth.service_accounts(name, kind, app_id, resource_type, resource_id)
        VALUES ('Old monitoring', 'resource_bound', ${watched.appId}, ${watched.resourceType}, ${watched.resourceId}) RETURNING id)
      INSERT INTO auth.service_account_credentials(service_account_id, name, kind, token_prefix, secret_hash, scopes)
      SELECT id, 'Monitoring', 'api_token', ${oldKey.prefix}, ${`sha256:${createHash("sha256").update(oldKey.secret).digest("hex")}`}, '{read}'
      FROM account`;

    await createTables();
    await sql`INSERT INTO library_shelves (id, old_id) VALUES ('shelf-1', 'old-1')`;
    for (const [name, oldId] of [
      ["shelf", "old-1"],
      ["gone", "old-2"],
    ] as const) {
      const [row] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name, kind, app_id, resource_type, resource_id)
        VALUES ('Shelf keys', 'resource_bound', ${LIBRARY}, 'bookcase', ${oldId}) RETURNING id`;
      libraryAccounts[name] = row!.id;
      await sql`INSERT INTO auth.service_account_credentials(service_account_id, name, kind, token_prefix, secret_hash, scopes)
        VALUES (${row!.id}::uuid, 'Import', 'api_token', ${createHash("md5").update(oldId).digest("hex").slice(0, 24)}, 'sha256:x', '{read}')`;
    }
    await sql`WITH granted AS (INSERT INTO auth.access(service_account_id, permission) VALUES (${libraryAccounts.shelf}::uuid, 'write') RETURNING id)
      INSERT INTO library_access(shelf_id, access_id) SELECT 'shelf-1', id FROM granted`;
    await sql`INSERT INTO oauth.clients(name, redirect_uris, service_account_id) VALUES ('Program', '{}', ${libraryAccounts.shelf}::uuid)`;

    await sql.unsafe(`CREATE ROLE ${role} NOLOGIN`).simple();
    for (const { name } of await sql<{ name: string }[]>`
      SELECT nspname AS name FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'`)
      await sql
        .unsafe(
          `GRANT USAGE ON SCHEMA "${name}" TO ${role};
          GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${name}" TO ${role};
          GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "${name}" TO ${role}`,
        )
        .simple();

    const before = new Set(await tables());
    await migrateAuth();
    await migrateRoomAccess();
    await changeOver();
    added = (await tables()).filter((name) => !before.has(name)).sort();

    const text = await Bun.file(notes).text();
    const named = [...text.matchAll(/^```sql\n(GRANT .*?)^```$/gms)].map(([, block]) => block!);
    expect(named).toHaveLength(1);
    grants = named[0]!
      .trim()
      .split("\n")
      .map((line) => line.replace("application_role", role));
    // Also what several queries at a time and a transaction inside need, so not one connection with SET ROLE.
    application = createSql({ max: 4, connection: { role } });
  });
  afterAll(async () => {
    if (!database) return;
    await application?.close({ timeout: 0 });
    await sql.unsafe(`DROP OWNED BY ${role}; DROP ROLE ${role}`).simple();
    await database.drop();
  });

  test("the update notes name every new table that is not only for Core", async () => {
    const [session] = await application<{ name: string }[]>`SELECT current_user AS name`;
    expect(session).toEqual({ name: role });
    expect(added).toContain("auth.changeover_disabled_accounts");
    const granted = grants.flatMap((grant) => / ON (\w+\.\w+) TO /.exec(grant)?.[1] ?? []);
    expect([...granted.filter((name) => added.includes(name)), ...ONLY_CORE].sort()).toEqual(added);
  });

  test("without the grants the account of an object can neither be found nor created", async () => {
    expect(await refused(() => serviceAccounts.getByResource(object))).toBe("42501");
    expect(await refused(() => serviceAccounts.getOrCreateResourceBound({ ...object, name: "Import" }))).toBe("42501");
  });

  test("with exactly the grants from the update notes it does all its work", async () => {
    for (const grant of grants) await sql.unsafe(grant).simple();
    const action = "test.application-role";

    await asApplication(async () => {
      const actor = await loadCurrentUser({ userId: person });
      if (!actor) throw new Error("The person is missing");
      // The account that the changeover disabled does not count, so the object gets a new one.
      expect(await serviceAccounts.getByResource(object)).toBeNull();
      const { id } = valueOf(await serviceAccounts.getOrCreateResourceBound({ ...object, name: "Import", createdBy: person }));
      expect(id).not.toBe(unused);
      expect(await serviceAccounts.getByResource(object)).toMatchObject({ id, status: "active" });

      const access = valueOf(await createAccess({ principal: { type: "service_account", serviceAccountId: id }, permission: "read" }));
      valueOf(await updateAccess({ id: access.id, permission: "write" }));

      const key = valueOf(await serviceAccountCredentials.createResourceApiToken({ serviceAccountId: id, actor, name: "Import" }));
      expect(await serviceAccountCredentials.authenticateApiToken(key.token)).toMatchObject({ serviceAccount: { id } });
      await audit.record({ action, outcome: "allowed", target: { type: "item", id: object.resourceId, label: null } });

      valueOf(await serviceAccountCredentials.revoke({ credentialId: key.credential.id, actor }));
      expect(await serviceAccountCredentials.authenticateApiToken(key.token)).toBeNull();
      valueOf(await deleteAccess({ id: access.id }));
      valueOf(await serviceAccounts.delete({ id }));

      const [named] = await resolveHistoryActors([{ account: { kind: "service_account", id } }], { locale: "en" });
      expect(historyActorLabel(named!, "en")).toBe("Import");
      expect((await audit.list({ filter: { action, search: object.resourceId } })).items).toHaveLength(1);
    });
  });

  test("a new key at an object works right after the update, while the old one waits", async () => {
    const old = `cld_${oldKey.prefix}_${oldKey.secret}`;
    const [stored] = await sql<{ status: string; key: string }[]>`SELECT account.status, credential.status AS key
      FROM auth.service_accounts account JOIN auth.service_account_credentials credential ON credential.service_account_id = account.id
      WHERE credential.token_prefix = ${oldKey.prefix}`;
    expect(stored).toEqual({ status: "waiting", key: "active" });
    await asApplication(async () => {
      expect(await serviceAccountCredentials.authenticateApiToken(old)).toBeNull();
      expect(await serviceAccounts.getByResource(watched)).toBeNull();
      const { id } = valueOf(await serviceAccounts.getOrCreateResourceBound({ ...watched, name: "Monitoring", createdBy: person }));
      const actor = await loadCurrentUser({ userId: person });
      const key = valueOf(
        await serviceAccountCredentials.createResourceApiToken({ serviceAccountId: id, actor: actor!, name: "New", scopes: ["read"] }),
      );
      expect(await serviceAccountCredentials.authenticateApiToken(key.token)).toMatchObject({ serviceAccount: { id } });
      expect(await serviceAccountCredentials.authenticateApiToken(old)).toBeNull();
    });
  });

  test("it takes over the accounts of its objects with exactly the grants that the notes name for this", async () => {
    const own = connectionState.connections();
    const spy = spyOn(connectionState, "connections").mockReturnValue({ ...own, appId: LIBRARY });
    try {
      const takeOver = () => {
        // Each one is a start of its own.
        takeovers.length = 0;
        return takeOverServiceAccounts(library, "shelf", shelvesBefore);
      };
      // Nothing else that such an application does needs these tables.
      await sql
        .unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA oauth FROM ${role}; REVOKE ALL ON SCHEMA oauth FROM ${role};
        REVOKE ALL ON auth.service_account_changeover, auth.app_access FROM ${role}`)
        .simple();
      const needed = grants.filter((grant) => /oauth|service_account_changeover|app_access/.test(grant));
      expect(needed).toHaveLength(4);
      for (const grant of needed) {
        // Its message says what the application was doing.
        expect(await refused(takeOver)).toMatchObject({
          message: expect.stringMatching(
            /^(The service accounts of library\.bookcase|Service account [0-9a-f-]{36} at library\.bookcase\/old-1) could not be taken over: permission denied .*\(42501\)$/,
          ),
        });
        await sql.unsafe(grant).simple();
      }
      // It has them from the release before.
      for (const [table, rights] of [
        ["auth.service_accounts", ["SELECT", "INSERT", "UPDATE"]],
        ["auth.service_account_credentials", ["SELECT", "UPDATE"]],
        ["auth.access", ["SELECT", "INSERT", "UPDATE", "DELETE"]],
      ] as const)
        for (const right of rights) {
          await sql.unsafe(`REVOKE ${right} ON ${table} FROM ${role}`).simple();
          expect({ right, error: await refused(takeOver) }).toMatchObject({
            right,
            error: { message: expect.stringContaining(`permission denied for table ${table.replace("auth.", "")}`) },
          });
          await sql.unsafe(`GRANT ${right} ON ${table} TO ${role}`).simple();
        }
      // Only the deletion after the start needs these.
      await sql.unsafe(`REVOKE DELETE ON auth.service_accounts, auth.service_account_groups FROM ${role}`).simple();
      expect(await refused(takeOver)).toBeNull();
      await sql.unsafe(`GRANT DELETE ON auth.service_accounts, auth.service_account_groups TO ${role}`).simple();
    } finally {
      spy.mockRestore();
    }
    const accounts = await sql<{ name: string; permission: string; program: boolean }[]>`
      SELECT a.name, x.permission, EXISTS (SELECT 1 FROM oauth.clients o WHERE o.service_account_id = a.id) AS program
      FROM auth.service_accounts a JOIN auth.access x ON x.service_account_id = a.id
      WHERE a.owned_by_type = 'library.shelf' AND a.owned_by_id = 'shelf-1' AND a.status = 'active' ORDER BY a.name`;
    expect([...accounts]).toEqual([
      { name: "API key", permission: "write", program: true },
      { name: "Import", permission: "read", program: false },
    ]);
    expect(await serviceAccounts.get({ id: libraryAccounts.gone })).toMatchObject({ status: "waiting" });
  });

  test("without a grant the accounts of missing objects stay and the log names the table, and with it they end", async () => {
    const [named] = grants.filter((grant) => grant.includes("auth.service_account_groups"));
    let left = accountsWithoutObject();
    const pass = async () => {
      left = await endMissingAccounts(left, () => false);
    };
    expect(left.map((task) => task.accounts.map(({ id }) => id))).toEqual([[libraryAccounts.gone]]);
    for (const [table, missing, grant] of [
      ["auth.service_accounts", "DELETE", `GRANT DELETE ON auth.service_accounts TO ${role}`],
      ["auth.service_account_groups", "ALL", named!],
    ] as const) {
      await sql.unsafe(`REVOKE ${missing} ON ${table} FROM ${role}`).simple();
      const warned: unknown[][] = [];
      const warn = spyOn(console, "warn").mockImplementation((...line: unknown[]) => void warned.push(line));
      try {
        // It does not throw: whoever runs it goes on.
        await asApplication(pass);
      } finally {
        warn.mockRestore();
      }
      expect(warned.map((line) => line.slice(1))).toEqual([
        [
          expect.stringContaining(`could be ended: permission denied for table ${table.replace("auth.", "")} (42501)`),
          { type: "library.shelf", left: 1 },
        ],
      ]);
      expect(await serviceAccounts.get({ id: libraryAccounts.gone })).toMatchObject({ status: "waiting" });
      await sql.unsafe(grant).simple();
    }
    // The job only locks this table, so every right to change it is enough.
    const lock = () => sql.begin((tx) => tx`LOCK TABLE auth.service_account_groups IN ROW EXCLUSIVE MODE NOWAIT`);
    for (const [right, answer] of [
      ["SELECT", "42501"],
      ["INSERT", null],
      ["UPDATE", null],
      ["DELETE", null],
    ] as const) {
      await sql
        .unsafe(`REVOKE ALL ON auth.service_account_groups FROM ${role}; GRANT ${right} ON auth.service_account_groups TO ${role}`)
        .simple();
      expect({ right, answer: await refused(lock) }).toEqual({ right, answer });
    }
    await asApplication(pass);
    // The other rights that the role had on them, for the tests below.
    await sql.unsafe(`GRANT ALL ON auth.service_account_groups TO ${role}`).simple();
    expect(left).toEqual([]);
    expect(await serviceAccounts.get({ id: libraryAccounts.gone })).toBeNull();
    const [actor] = await resolveHistoryActors([{ account: { kind: "service_account", id: libraryAccounts.gone } }], { locale: "en" });
    expect(historyActorLabel(actor!, "en")).toBe("Import");
  });

  test("it adds an account of a person with rights of its own to an object, reads its level and removes it again", async () => {
    await asApplication(async () => {
      const { id } = valueOf(await serviceAccounts.createOwnOfPerson({ name: "Backup", userId: person, createdBy: person }));
      const manages = valueOf(await createAccess({ principal: { type: "user", userId: person }, permission: "admin" }));
      const asked = { resourceAccess: { own: [manages.id], inherited: null }, requestedBy: { type: "user" as const, userId: person } };
      const added = valueOf(
        await createAccess({ principal: { type: "service_account", serviceAccountId: id }, permission: "write", ...asked }),
      );
      const level = () =>
        getEffectivePermission({
          accessIds: [manages.id, added.id],
          subject: { type: "service_account", serviceAccountId: id },
        });
      expect(await level()).toBe("write");
      // The person manages the object no more, which the open connections of the account hear from the database.
      valueOf(await updateAccess({ id: manages.id, permission: "read" }));
      expect(await level()).toBe("none");
      valueOf(await updateAccess({ id: manages.id, permission: "admin" }));
      expect(await level()).toBe("write");
      valueOf(await deleteAccess({ id: added.id }));
      expect(await level()).toBe("none");
      valueOf(await deleteAccess({ id: manages.id }));
      valueOf(await serviceAccounts.delete({ id }));
      const [named] = await resolveHistoryActors([{ account: { kind: "service_account", id } }], { locale: "en" });
      expect(historyActorLabel(named!, "en")).toBe("Ada via Backup");
    });
  });

  test("without the right to read mandates it refuses only an account with all rights of its person under one, and its log names the command", async () => {
    const [robot, key] = [
      valueOf(await serviceAccounts.createStandalone({ name: "Example robot" })),
      valueOf(await serviceAccounts.createUserDelegated({ name: "Example key", delegatedUserId: person })),
    ];
    const call = { act: { sub: "app:core" }, scopes: [], jti: crypto.randomUUID(), exp: 4_102_444_800 };
    const ofAccount = (id: string, userId?: string) => ({
      ...call,
      sub: id,
      principal_type: "service_account" as const,
      access_subject_type: userId ? ("user" as const) : ("service_account" as const),
      access_subject_id: userId ?? id,
    });
    const underMandate = async (id: string, userId?: string): Promise<InvocationPrincipalClaims> => {
      const [mandate] = await sql<{ mandate_id: string; mandate_revision: number; workload_type: string; workload_id: string }[]>`
        INSERT INTO auth.mandates (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
        VALUES ('service_account', ${id}::uuid, 'inventory', 'inventory.job', ${id}, '{"version": 1}'::jsonb, ${person}::uuid)
        RETURNING id AS mandate_id, revision::int AS mandate_revision, workload_type, workload_id`;
      return { ...ofAccount(id, userId), ...mandate!, credential_kind: "mandate" };
    };
    const ofKey = await underMandate(key.id, person);
    const ofRobot = await underMandate(robot.id);
    const [ofPerson] = await sql<{ mandate_id: string; mandate_revision: number }[]>`
      INSERT INTO auth.mandates (subject_kind, subject_user_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
      VALUES ('user', ${person}::uuid, 'inventory', 'inventory.job', ${person}, '{"version": 1}'::jsonb, ${person}::uuid)
      RETURNING id AS mandate_id, revision::int AS mandate_revision`;
    /** Who acts, and whose access counts, for a link that somebody made under each of the three mandates. */
    const linked = () =>
      asApplication(async () => {
        const found: (string[] | null)[] = [];
        for (const [type, id, { mandate_id, mandate_revision }] of [
          ["user", person, ofPerson!],
          ["service_account", robot.id, ofRobot],
          ["service_account", key.id, ofKey],
        ] as const) {
          const subject = { type, id };
          const authority = await currentMandateAuthority({ subject, mandateId: mandate_id!, mandateRevision: mandate_revision! });
          found.push(authority && [authority.sub, authority.access_subject_id]);
        }
        return found;
      });
    const calls: Record<string, InvocationPrincipalClaims> = {
      "a person": {
        ...call,
        sub: person,
        principal_type: "user",
        access_subject_type: "user",
        access_subject_id: person,
        credential_kind: "session",
      },
      "an account with access of its own": { ...ofAccount(robot.id), credential_kind: "api_key", credential_id: crypto.randomUUID() },
      "the same under a mandate": ofRobot,
      "an account with all rights of its person": {
        ...ofAccount(key.id, person),
        credential_kind: "api_key",
        credential_id: crypto.randomUUID(),
      },
      "that under a mandate": ofKey,
    };
    const refusedCalls = () =>
      asApplication(async () => {
        const names: string[] = [];
        for (const [name, claims] of Object.entries(calls)) if (!(await resolveInvocationAuthority(claims))) names.push(name);
        return names;
      });
    const warnings = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await sql.unsafe(`REVOKE ALL ON auth.mandates FROM ${role}`).simple();
      expect(await refusedCalls()).toEqual(["that under a mandate"]);
      expect(await refusedCalls()).toEqual(["that under a mandate"]);
      expect(await linked()).toEqual([null, null, null]);
      // One line, and its command is enough, at once.
      const [line, ...more] = warnings.mock.calls
        .map((logged) => logged.join(" "))
        .filter((logged) => logged.includes("may not read mandates"));
      expect(more).toEqual([]);
      const command = /GRANT .*?;/.exec(line!)![0].replace("application_role", role);
      expect(grants).toContain(command);
      await sql.unsafe(command).simple();
      expect(await refusedCalls()).toEqual([]);
      expect(await linked()).toEqual([
        [person, person],
        [robot.id, robot.id],
        [key.id, person],
      ]);
      // A link for somebody else than the mandate names.
      const { mandate_id, mandate_revision } = ofKey;
      for (const subject of [
        { type: "service_account" as const, id: robot.id },
        { type: "user" as const, id: person },
      ])
        expect(await currentMandateAuthority({ subject, mandateId: mandate_id!, mandateRevision: mandate_revision! })).toBeNull();
    } finally {
      warnings.mockRestore();
      // The rights that the role had on it, for the tests below.
      await sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON auth.mandates TO ${role}`).simple();
    }

    /** Runs when the account has been read and the mandate not yet. */
    const between = async (run: () => Promise<unknown>) => {
      let reads = 0;
      const query = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
        if (++reads === 2) await run();
        return sql(strings, ...values);
      }) as unknown as typeof sql;
      const authority = await resolveInvocationAuthority(ofKey, query);
      expect(reads).toBeGreaterThan(1);
      return authority;
    };
    expect(await between(async () => {})).not.toBeNull();
    // Every other error of the database stays one.
    await expect(between(() => sql`SELECT 1 / 0`)).rejects.toThrow("division by zero");
    expect(
      await between(() => sql`UPDATE auth.mandates SET state = 'paused', revision = revision + 1 WHERE id = ${ofKey.mandate_id!}::uuid`),
    ).toBeNull();
    expect((await linked())[2]).toBeNull();
  });

  test("an application that enables accounts itself needs the one grant more that the notes name", async () => {
    const enable = () => serviceAccounts.setStatus({ id: unused, status: "active" });
    expect(await refused(enable)).toBe("42501");
    const [more] = /GRANT UPDATE \(.*?;/s.exec(await Bun.file(notes).text()) ?? [];
    await sql.unsafe(more!.replace("application_role", role)).simple();
    expect(valueOf(await asApplication(enable))).toBe("waiting");
  });
});
