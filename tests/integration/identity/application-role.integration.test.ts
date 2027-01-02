// An application with a database role of its own, after an update. The role has every right on what the release before
// left, and on new tables only what the update notes grant. With that it does what each application does.

import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { SQL } from "bun";
import { z } from "zod";
import { addPageReader, prepareAssistantPage } from "../../../apps/cloud/services/assistant/src/frontend/page.test-fixture";
import { loadAssistantSidebarSnapshot } from "../../../apps/cloud/services/assistant/src/sidebar";
import { migrate as changeOverToAgents } from "../../../apps/cloud/services/core/src/migrate/core/agent-changeover";
import { migrate as migrateAppEvents } from "../../../apps/cloud/services/core/src/migrate/core/app-events";
import { migrate as migrateAuth } from "../../../apps/cloud/services/core/src/migrate/core/auth";
import { migrate as migrateEvents } from "../../../apps/cloud/services/core/src/migrate/core/events";
import { migrate as migrateRoomAccess } from "../../../apps/cloud/services/core/src/migrate/core/room-access-events";
import { migrate as changeOver } from "../../../apps/cloud/services/core/src/migrate/core/service-account-changeover";
import { toReleaseSchema } from "../../../apps/cloud/services/core/test/service-account-release.test-fixture";
import { mandateOf, prepareAgents } from "../../../packages/cloud/src/ai/agents/agents.test-fixture";
import { migrateCloudAgents } from "../../../packages/cloud/src/ai/agents/agents-migrate";
import { addChat } from "../../../packages/cloud/src/ai/agents/chat-access.test-fixture";
import { chatMemoryOwner } from "../../../packages/cloud/src/ai/agents/chat-memory-owner";
import { prepareJobs } from "../../../packages/cloud/src/ai/agents/jobs.test-fixture";
import { ensureDefaultAgent } from "../../../packages/cloud/src/ai/agents/personal-agents";
import { migrateRecordings } from "../../../packages/cloud/src/ai/dictations-migrate";
import { migrateAiGateways } from "../../../packages/cloud/src/ai/gateway-migrate";
import { beginAiCall, finishAiCall } from "../../../packages/cloud/src/ai/inference-calls";
import { aiMemories } from "../../../packages/cloud/src/ai/memories";
import { createCloudAiMemoryTool } from "../../../packages/cloud/src/ai/memory-tool";
import { recordAiMemoryWorkflowEvidence } from "../../../packages/cloud/src/ai/memory-workflow-evidence";
import { migrateMessageDraftFiles } from "../../../packages/cloud/src/ai/message-draft-files-migrate";
import { migrateMessageDrafts } from "../../../packages/cloud/src/ai/message-drafts-migrate";
import { aiSettingsFixture } from "../../../packages/cloud/src/ai/model-fixture";
import { countAiOpenQuestions } from "../../../packages/cloud/src/ai/open-questions";
import { migrateAiQuotas } from "../../../packages/cloud/src/ai/quotas-migrate";
import { createAiShortId } from "../../../packages/cloud/src/ai/short-id";
import { aiConversations } from "../../../packages/cloud/src/ai/store";
import { type AiUsageAttribution, recordAiStructuredRun } from "../../../packages/cloud/src/ai/structured-runs";
import { aiWakeups } from "../../../packages/cloud/src/ai/wakeups";
import { defineCapabilities } from "../../../packages/cloud/src/contracts/capabilities";
import { appEventFromOutbox, appEventOutbox } from "../../../packages/cloud/src/events/app-event-delivery";
import { appEvents, bindAppEvents } from "../../../packages/cloud/src/events/app-events";
import { bindPlatformClients, createSql, redis, sql } from "../../../packages/cloud/src/runtime/clients";
import * as connectionState from "../../../packages/cloud/src/runtime/connections";
import { setRequestAccount, withRequestSql } from "../../../packages/cloud/src/runtime/request-sql";
import { createAccess, deleteAccess, getEffectivePermission, resolveHistoryActors, updateAccess } from "../../../packages/cloud/src/server";
import { audit, serviceAccountCredentials, serviceAccounts } from "../../../packages/cloud/src/services";
import { deletePerson } from "../../../packages/cloud/src/services/account-lifecycle/delete-person";
import {
  currentMandateAuthority,
  type InvocationPrincipalClaims,
  resolveInvocationAuthority,
} from "../../../packages/cloud/src/services/identity/invocation-actor";
import { resolveResourceReaders } from "../../../packages/cloud/src/services/identity/resource-readers";
import { endMissingAccounts } from "../../../packages/cloud/src/services/service-account-end";
import { accountsWithoutObject, takeOverServiceAccounts, takeovers } from "../../../packages/cloud/src/services/service-account-takeover";
import { loadCurrentUser } from "../../../packages/cloud/src/services/session/user";
import { historyActorLabel } from "../../../packages/cloud/src/shared";
import { databaseSuite, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";
import { createTables, LIBRARY, library, shelvesBefore } from "./service-account-takeover.test-fixture";

const notes = new URL("../../../apps/cloud/docs/docs/en/operations/deployment-upgrades.md", import.meta.url);
const AGENT_TABLES = ["ai.agent_access", "ai.agent_changeover", "ai.agent_jobs", "ai.agent_places", "ai.agent_rules"];
/** The text in the input of a chat, and the keys of what was sent. A page asks Core for the text. */
const MESSAGE_TABLES = ["ai.message_drafts", "ai.message_sends"];
/** What learning cost each person in a month. Learning runs in Core. */
const LEARNING_TABLE = "ai.memory_learning_bookings";
/** Which accounts of a person may use their AI models. Core serves the models to programs, and the list of the accounts. */
const GATEWAY_TABLES = ["ai.gateway_access", "ai.gateways"];
/**
 * Tables of the update that only Core and its command use. A new table belongs here or into the update notes.
 * toReleaseSchema() fails as long as a new table counts as one of the release.
 */
const ONLY_CORE = [...AGENT_TABLES.filter((name) => name !== "ai.agent_access"), ...MESSAGE_TABLES, LEARNING_TABLE, ...GATEWAY_TABLES];
/** Functions that run with the rights of Core and that every role may call, with the reason. Every other one is for Core alone. */
const OPEN_TO_EVERY_ROLE = {
  "ai.entry_manages_agent(uuid)": "The condition of a trigger runs with the rights of whoever writes",
  "auth.lock_chats_before_end(uuid,uuid)": "An application that removes a person calls it with its own role",
};
const changed = z.strictObject({ by: z.string().max(40) });
const events = defineCapabilities({
  protocolVersion: 2,
  types: { item: { title: "Item", description: "An item." } },
  events: {
    changed: {
      version: 1,
      title: "Changed",
      description: "An item changed.",
      subject: "item",
      schema: changed,
    },
  },
});
bindAppEvents("inventory", events);

databaseSuite()("an application with a database role of its own", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let application: SQL;
  let added: string[];
  let grants: string[];
  /** What only the role of the Assistant needs. */
  let assistantGrants: string[];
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
  /** What an application does when it asks a model itself, for the person and the chat that it names. */
  const askModel = async (attribution: AiUsageAttribution) => {
    const task = `role-${crypto.randomUUID()}`;
    const [profile] = aiSettingsFixture().profiles;
    const call = await beginAiCall(profile!, { requestId: crypto.randomUUID(), kind: "chat", task, ...attribution });
    await finishAiCall(call.id, undefined, "ok");
    await recordAiStructuredRun({ task, status: "ok", durationMs: 1, attribution });
    const [stored] = await sql<{ call: string | null; run: string | null }[]>`SELECT c.user_id AS call, r.user_id AS run
      FROM ai.inference_calls c JOIN ai.structured_runs r ON r.task = c.task WHERE c.task = ${task} AND c.finished_at IS NOT NULL`;
    return stored;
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
    // A table from before that an application reads at more places now. So the role gets only what the update notes grant.
    await sql.unsafe(`REVOKE ALL ON auth.mandates FROM ${role}`).simple();

    const before = new Set(await tables());
    await migrateAuth();
    await migrateRoomAccess();
    // Before the agents, as in Core: their migration still builds indexes on the chats when it returns.
    await migrateMessageDrafts(sql);
    await migrateMessageDraftFiles(sql);
    await migrateRecordings(sql);
    await migrateAiGateways();
    await migrateAiQuotas();
    await migrateCloudAgents();
    await changeOver();
    await changeOverToAgents();
    await migrateEvents();
    await migrateAppEvents();
    added = (await tables()).filter((name) => !before.has(name)).sort();

    const text = await Bun.file(notes).text();
    const named = [...text.matchAll(/^```sql\n(GRANT .*?)^```$/gms)].map(([, block]) => block!);
    expect(named).toHaveLength(2);
    [grants, assistantGrants] = ["application_role", "assistant_role"].map((name, block) =>
      named[block]!.trim()
        .split("\n")
        .map((line) => {
          expect(line).toEndWith(` TO ${name};`);
          return line.replace(name, role);
        }),
    ) as [string[], string[]];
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
    const granted = [...grants, ...assistantGrants].flatMap((grant) => / ON (\w+\.\w+) TO /.exec(grant)?.[1] ?? []);
    expect([...granted.filter((name) => added.includes(name)), ...ONLY_CORE].sort()).toEqual(added);
  });

  test("no function with the rights of Core is open to every role, except the ones that are named here", async () => {
    const open = await sql<{ name: string }[]>`SELECT p.oid::regprocedure::text AS name
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.prosecdef AND has_function_privilege('public', p.oid, 'EXECUTE')
        AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
      ORDER BY 1`;
    // An exception that is gone or closed has to leave the list, too.
    expect(open.map(({ name }) => name)).toEqual(Object.keys(OPEN_TO_EVERY_ROLE));
  });

  test("without the grants the account of an object can neither be found nor created", async () => {
    expect(await refused(() => serviceAccounts.getByResource(object))).toBe("42501");
    expect(await refused(() => serviceAccounts.getOrCreateResourceBound({ ...object, name: "Import" }))).toBe("42501");
  });

  test("its events go on without a grant, and from the grant on Cloud keeps the service account of an event", async () => {
    const accountId = valueOf(await serviceAccounts.createStandalone({ name: "Robot" })).id;
    const publish = (by: string, requestId?: string) =>
      sql.begin((tx) => appEvents(events).publish(tx, "changed", { subject: "item-1", data: { by }, requestId }));
    const publishAs = async (kind: "person" | "service_account", id: string) => {
      const request = new Request("http://inventory.test/", { headers: { "x-request-id": "req-1" } });
      await withRequestSql(request, async () => {
        setRequestAccount({ kind, id, personId: null, signInName: null, names: [] });
        await publish(kind, request.headers.get("x-request-id")!);
        return new Response(null, { status: 204 });
      });
    };
    /** Publishes one event of each kind, and then delivers what waits. */
    const publishAndDeliver = async () => {
      const sent: unknown[] = [];
      await asApplication(async () => {
        await publish("nobody");
        await publishAs("person", person);
        await publishAs("service_account", accountId);
        const outbox = appEventOutbox("inventory", async (row) => {
          const { data, cause, serviceAccountId } = appEventFromOutbox(row);
          sent.push([changed.parse(data).by, cause?.requestId, serviceAccountId]);
        });
        await outbox.reconcile();
      });
      return sent;
    };
    const waiting = () => sql`SELECT payload->'data'->>'by' FROM events.outbox WHERE kind = 'event' ORDER BY seq`.values();
    const accounts = () => sql`SELECT service_account_id FROM events.outbox_accounts`.values();
    const withoutAccount = [
      ["nobody", undefined, undefined],
      ["person", "req-1", undefined],
      ["service_account", "req-1", undefined],
    ];
    /** What the release before writes and deletes, in its own words. */
    const byEarlierRelease = async (id: string) => {
      const payload = { v: 1, data: { by: "earlier" }, cause: { requestId: "req-1" } };
      await application`SELECT events.enqueue(${id}::uuid, 'inventory', 'event', 'k', ${JSON.stringify(payload)}::text::jsonb)`;
      return () => application`DELETE FROM events.outbox WHERE id = ANY(${application.array([id], "uuid")})`;
    };

    const warnings = spyOn(console, "warn").mockImplementation(() => undefined);
    const told = () =>
      warnings.mock.calls.map((line) => Bun.inspect(line)).filter((line) => line.includes("no service account for app events"));
    try {
      expect(await publishAndDeliver()).toEqual(withoutAccount);
      expect(await publishAndDeliver()).toEqual(withoutAccount);
      expect(await waiting()).toEqual([]);
      // One line, and it names the table and the way out.
      expect(told()).toEqual([expect.stringMatching(/events\.outbox_accounts.*#grant-access-to-separate-database-roles/)]);

      const id = crypto.randomUUID();
      const remove = await byEarlierRelease(id);
      // A newer application beside it has the right already. The one of the release before still deletes the event.
      await sql`INSERT INTO events.outbox_accounts VALUES (${id}::uuid, ${accountId}::uuid)`;
      await remove();
      expect([await waiting(), await accounts()]).toEqual([[], []]);
      // The rights of the owner work only in the triggers. Nobody else can use them.
      expect(await refused(() => application`SELECT 1 FROM events.outbox_accounts`)).toBe("42501");
      expect(await sql`SELECT has_function_privilege(${role}, 'events.forget_outbox_account()', 'EXECUTE')`.values()).toEqual([[false]]);

      const needed = grants.filter((grant) => grant.includes("events.outbox_accounts"));
      expect(needed).toHaveLength(1);
      await sql.unsafe(needed[0]!).simple();
      expect(await publishAndDeliver()).toEqual([...withoutAccount.slice(0, 2), ["service_account", "req-1", accountId]]);
      await (await byEarlierRelease(crypto.randomUUID()))();
      expect([await waiting(), await accounts()]).toEqual([[], []]);
      expect(told()).toHaveLength(1);
    } finally {
      warnings.mockRestore();
    }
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

  test("it asks a model itself without a right on the agents", async () => {
    expect(await asApplication(() => askModel({}))).toEqual({ call: null, run: null });
    expect(await asApplication(() => askModel({ userId: person }))).toEqual({ call: person, run: person });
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

  test("without that right only agents count as stopped, and with exactly the columns that the notes name they work", async () => {
    const agents = prepareAgents();
    const [needed, ...more] = grants.filter((grant) => grant.includes("auth.mandates"));
    expect(more).toEqual([]);
    const columns = /^GRANT SELECT \((.+)\) ON auth\.mandates TO /.exec(needed!)![1]!.split(", ");
    const warnings = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const userId = await agents.addPerson();
      const robot = valueOf(await serviceAccounts.createStandalone({ name: "Example robot beside agents" }));
      const [personal, shared] = [await agents.addPersonal(userId), await agents.addTeam()];
      const person = { type: "user", userId } as const;
      const ofAccount = (serviceAccountId: string) => ({ type: "service_account", serviceAccountId }) as const;
      const everybody = [person, ofAccount(robot.id), ofAccount(personal.accountId), ofAccount(shared.accountId)];
      const callOf = async (accountId: string, ofPerson?: string): Promise<InvocationPrincipalClaims> => ({
        ...(await mandateOf(accountId))!,
        sub: accountId,
        principal_type: "service_account",
        access_subject_type: ofPerson ? "user" : "service_account",
        access_subject_id: ofPerson ?? accountId,
        act: { sub: "app:core" },
        credential_kind: "mandate",
        scopes: [],
        jti: crypto.randomUUID(),
        exp: 4_102_444_800,
      });
      const calls = [await callOf(personal.accountId, userId), await callOf(shared.accountId)];
      const answers = () =>
        asApplication(async () => ({
          sees: (await resolveResourceReaders(everybody)).map(({ principal }) => principal),
          // At most "read" and "write" for a shared agent, so the application knows that it is one.
          calls: await Promise.all(
            calls.map(async (claims) => {
              const authority = await resolveInvocationAuthority(claims);
              return authority?.actor.kind === "service_account" ? authority.actor.scopes : null;
            }),
          ),
        }));
      const stopped = { sees: everybody.slice(0, 2), calls: [null, null] };
      const working = { sees: everybody, calls: [[], ["read", "write"]] };

      await sql.unsafe(`REVOKE ALL ON auth.mandates FROM ${role}`).simple();
      expect(await answers()).toEqual(stopped);
      await sql.unsafe(needed!).simple();
      expect(await answers()).toEqual(working);

      // No column is there for nothing, and no other one is open.
      for (const column of columns) {
        await sql.unsafe(`REVOKE SELECT (${column}) ON auth.mandates FROM ${role}`).simple();
        const { sees, calls: taken } = await answers();
        expect(sees.slice(0, 2), column).toEqual(stopped.sees);
        expect(sees.length === 2 || taken.includes(null), column).toBe(true);
        await sql.unsafe(needed!).simple();
      }
      for (const statement of [
        "SELECT policy FROM auth.mandates",
        "UPDATE auth.mandates SET state = 'paused'",
        "DELETE FROM auth.mandates",
      ])
        expect(await refused(() => application.unsafe(statement).simple()), statement).toBe("42501");
    } finally {
      warnings.mockRestore();
      await agents.cleanUp();
    }
  });

  test("it can neither read nor write agents, and the rules at a grant of an agent hold for it, too", async () => {
    const agents = prepareAgents();
    try {
      const user = { type: "user", userId: await agents.addPerson() } as const;
      const team = await agents.addTeam({ grants: [{ principal: user, level: "read" }], rules: { "mail.send": "never" } });
      const [grant] = await sql<{ id: string }[]>`SELECT access_id AS id FROM ai.agent_access WHERE agent_id = ${team.id}::uuid`;
      const writes = [
        "INSERT INTO ai.agent_rules (agent_id, capability, level) SELECT gen_random_uuid(), 'mail.send', 'auto'",
        "UPDATE ai.agent_rules SET level = 'auto'",
        "UPDATE ai.agents SET is_default = false",
        "DELETE FROM ai.agent_access",
        "INSERT INTO ai.agent_places (agent_id, type, id, title, level) SELECT gen_random_uuid(), 'mail.mailbox', '1', 'Example', 'read'",
        "DELETE FROM ai.agent_changeover",
        "UPDATE ai.agent_jobs SET state = 'running'",
        "DELETE FROM ai.agent_jobs",
      ];
      for (const statement of [...writes, ...[...AGENT_TABLES, "ai.agents"].map((name) => `SELECT 1 FROM ${name}`)])
        expect(await refused(() => application.unsafe(statement).simple()), statement).toBe("42501");
      // The role may write any grant, and has no right to look for agents. The rule asks for it.
      const level = (permission: "admin" | "write" | "read") => refused(() => updateAccess({ id: grant!.id, permission }));
      expect(await level("write")).toBe("23514");
      expect(await level("admin")).toBeNull();
      // Now this person is the last one who manages the agent, and only their removal from Cloud changes that.
      expect(await level("read")).toBe("23514");
      expect(await refused(() => application`DELETE FROM auth.access WHERE id = ${grant!.id}::uuid`)).toBe("23514");
      expect(await refused(() => sql.begin((tx) => deletePerson(tx, user.userId)))).toBeNull();
      expect(await sql`SELECT 1 FROM ai.agent_access WHERE agent_id = ${team.id}::uuid`).toHaveLength(0);
      expect(
        await refused(() => application`UPDATE auth.service_accounts SET managed_for_id = 'other' WHERE id = ${team.accountId}::uuid`),
      ).toBe("23514");
    } finally {
      await agents.cleanUp();
    }
  });

  test("it sees no AI gateway, and the entry there goes with the grant, the account and the person that it deletes", async () => {
    const people = prepareAgents();
    try {
      const userId = await people.addPerson();
      await sql`INSERT INTO ai.gateways (user_id) VALUES (${userId}::uuid)`;
      const add = async (name: string) => {
        const serviceAccountId = valueOf(await serviceAccounts.createStandalone({ name })).id;
        const { id } = valueOf(await createAccess({ principal: { type: "service_account", serviceAccountId }, permission: "read" }));
        await sql`INSERT INTO ai.gateway_access (access_id, user_id) VALUES (${id}::uuid, ${userId}::uuid)`;
        return { id, serviceAccountId };
      };
      const [grant, account, last] = [await add("Reports"), await add("Invoices"), await add("Archive")];
      const left = async () => (await sql<{ id: string }[]>`SELECT access_id AS id FROM ai.gateway_access`).map(({ id }) => id).sort();
      for (const name of GATEWAY_TABLES)
        for (const statement of [`SELECT 1 FROM ${name}`, `DELETE FROM ${name}`])
          expect(await refused(() => application.unsafe(statement).simple()), statement).toBe("42501");
      expect(await left()).toEqual([grant.id, account.id, last.id].sort());
      await asApplication(async () => valueOf(await deleteAccess({ id: grant.id })));
      expect(await left()).toEqual([account.id, last.id].sort());
      await asApplication(async () => valueOf(await serviceAccounts.delete({ id: account.serviceAccountId })));
      expect(await left()).toEqual([last.id]);
      expect(await refused(() => sql.begin((tx) => deletePerson(tx, userId)))).toBeNull();
      expect(await left()).toEqual([]);
      expect(await sql`SELECT 1 FROM ai.gateways`).toHaveLength(0);
    } finally {
      await people.cleanUp();
    }
  });

  test("it writes messages and turns and deletes a chat with a job, and needs no right on the jobs for that", async () => {
    const jobs = prepareJobs();
    try {
      const job = await jobs.add({ state: "running" });
      const other = await jobs.add();
      await asApplication(async () => {
        await jobs.addMessage(job);
        const turn = await jobs.addTurn(job);
        await sql`UPDATE ai.turns SET status = 'completed', completed_at = now() WHERE id = ${turn}::uuid`;
        // The database looks for the job with its own rights, also when it refuses the job of another chat.
        const foreign = async () => jobs.addTurn({ ...job, id: other.id });
        expect(await refused(foreign)).toBe("23503");
        await sql`DELETE FROM ai.conversations WHERE id = ${job.conversationId}::uuid`;
      });
      expect(await sql<{ id: string }[]>`SELECT id FROM ai.agent_jobs`).toEqual([{ id: other.id }]);
    } finally {
      await jobs.cleanUp();
    }
  });

  test("it reads no draft and no recording of a person, and both go with a chat that it deletes", async () => {
    const chat = await addChat({ userId: person });
    await sql`INSERT INTO ai.message_drafts (conversation_id, user_id, content, revision, updated_at)
      VALUES (${chat}::uuid, ${person}::uuid, '[{"type":"text","text":"First"}]'::jsonb, 1, now())`;
    for (const table of MESSAGE_TABLES)
      for (const statement of [`SELECT 1 FROM ${table}`, `DELETE FROM ${table}`])
        expect(await refused(() => application.unsafe(statement).simple()), statement).toBe("42501");
    await asApplication(() => sql`DELETE FROM ai.conversations WHERE id = ${chat}::uuid`);
    expect(await sql`SELECT 1 FROM ai.message_drafts WHERE conversation_id = ${chat}::uuid`).toHaveLength(0);
  });

  test("the page of the Assistant gives a person an agent with exactly the grants from the update notes, and only then", async () => {
    // A page that fails does not wait for its question to Core, which may still be on its way. So somebody else opens the page then.
    const [before, reader] = [await addPageReader("before"), await addPageReader("reader")];
    const core = sql;
    const page = prepareAssistantPage();
    const warnings = spyOn(console, "warn").mockImplementation(() => undefined);
    const told = () => warnings.mock.calls.map((line) => Bun.inspect(line)).filter((line) => line.includes("the agent of a person"));
    const asked: string[] = [];
    const transport = spyOn(globalThis, "fetch").mockImplementation((async (input: Request) => {
      expect(new URL(input.url).pathname).toBe("/api/ai/agents/default");
      const userId = input.headers.get("cookie")!.replace("session_token=", "");
      asked.push(userId);
      // Core has a role of its own.
      return Response.json({}, { status: (await ensureDefaultAgent({ userId }, { db: core })).ok ? 200 : 500 });
    }) as unknown as typeof fetch);
    const paths = ["/pwa/assistant", "/app/assistant", "/app/assistant/panel"];
    const open = (who: typeof reader) =>
      asApplication(async () => {
        const statuses: number[] = [];
        for (const path of paths) {
          const response = await page.request(who, `https://cloud.example.test${path}`);
          await response.text();
          statuses.push(response.status);
        }
        return statuses;
      });
    try {
      // The list of chats asks who may read each one, and without the grants nobody knows. The start page shows no list then.
      expect(await open(before)).toEqual([200, 500, 500]);
      expect(asked).toEqual([]);
      // One line, and it names the cause.
      expect(told()).toEqual([expect.stringContaining("permission denied for table agents")]);

      for (const grant of assistantGrants) await sql.unsafe(grant).simple();
      expect(await open(reader)).toEqual([200, 200, 200]);
      expect(asked.filter((userId) => userId === reader.id)).toHaveLength(1);
      expect(told()).toHaveLength(1);
      expect(await sql`SELECT name FROM ai.agents WHERE owner_user_id = ${reader.id}::uuid AND is_default`.values()).toEqual([["Gustav"]]);
      // Without the right to read mandates the agents count as stopped. So each page asks Core, and opens as before.
      await sql.unsafe(`REVOKE ALL ON auth.mandates FROM ${role}`).simple();
      expect(await open(reader)).toEqual([200, 200, 200]);
      expect(asked.filter((userId) => userId === reader.id)).toHaveLength(4);
      await sql.unsafe(grants.find((grant) => grant.includes("auth.mandates"))!).simple();
      expect(await open(reader)).toEqual([200, 200, 200]);
      expect(asked.filter((userId) => userId === reader.id)).toHaveLength(4);
      expect(told()).toHaveLength(1);
      // It reads only whether there is one, and nothing that a person writes into an agent.
      for (const column of ["name", "instructions"])
        expect(await refused(() => application.unsafe(`SELECT ${column} FROM ai.agents`).simple()), column).toBe("42501");
    } finally {
      transport.mockRestore();
      warnings.mockRestore();
      page.restore();
      await sql`DELETE FROM auth.users WHERE id IN ${sql([before.id, reader.id])}`;
    }
  });

  test("the Assistant does its own work in chats with exactly the grants from the update notes", async () => {
    const reader = await addPageReader("chat-reader");
    const [source, target] = [await addChat({ userId: reader.id }), await addChat({ userId: reader.id })];
    const [asked] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status)
      VALUES (${createAiShortId()}, ${source}::uuid, 'completed') RETURNING id`;
    await sql`INSERT INTO ai.messages (short_id, conversation_id, seq, role, message, loop_id)
      VALUES (${createAiShortId()}, ${source}::uuid, 1, 'user', '{"role":"user","content":[{"type":"text","text":"Example question"}]}'::jsonb, ${asked!.id})`;
    // The first chat has sent a message to the second one, where it still waits.
    const message = crypto.randomUUID();
    await sql`INSERT INTO ai.queued_messages (id, conversation_id, submission, content, origin)
      VALUES (${message}::uuid, ${target}::uuid, '{}'::jsonb, '[]'::jsonb, '{"kind":"chat"}'::jsonb)`;
    await sql`INSERT INTO ai.chat_send_receipts (id, account_id, operation, key_hash, input_hash, conversation_id, chat_id, origin, turn_trigger,
        queued_message_id, source_conversation_id, source_turn_id)
      VALUES (${message}::uuid, ${reader.id}::uuid, 'ai.chat.send', 'key', 'input', ${target}::uuid, 'target', '{"kind":"chat"}'::jsonb, '{}'::jsonb,
        ${message}::uuid, ${source}::uuid, ${asked!.id}::uuid)`;
    const { shortId } = (await aiConversations.getConversationUnchecked({ conversationId: source }))!;

    const identity = {
      actor: { kind: "user", user: reader },
      accessSubject: { type: "user", userId: reader.id },
      credentialKind: "session",
      scopes: [],
    } satisfies Parameters<typeof loadAssistantSidebarSnapshot>[0];

    const memoryTool = createCloudAiMemoryTool("Example answer");
    if (memoryTool.location !== "server") throw new Error("The memory tool runs on the server");
    const page = prepareAssistantPage();
    const warnings = spyOn(console, "warn").mockImplementation(() => undefined);
    const core = spyOn(globalThis, "fetch").mockImplementation((async () => Response.json({}, { status: 503 })) as unknown as typeof fetch);
    const opened = async (path: string) => {
      const response = await page.request(reader, `https://cloud.example.test${path}`);
      const body = await response.text();
      return { status: response.status, chat: body.includes("Example question") };
    };
    const remember = async (input: Parameters<typeof memoryTool.run>[0]) =>
      (await memoryTool.run(input, { conversationId: source } as never)).memories?.map((memory) => memory.content);
    const work: Record<string, [run: () => Promise<unknown>, answer: unknown]> = {
      // The first chat gets a line about the message that was never answered.
      "archives a chat": [
        async () => {
          await aiConversations.archiveConversation({ conversationId: target, asker: { storedPersonId: reader.id } });
          return (await sql`SELECT 1 FROM ai.messages WHERE conversation_id = ${source}::uuid AND meta ? 'chatDone'`).length;
        },
        1,
      ],
      // The page on the phone reads the same or less.
      "opens a chat": [() => opened(`/app/assistant?conversation=${shortId}`), { status: 200, chat: true }],
      "loads the sidebar": [
        async () => (await loadAssistantSidebarSnapshot(identity, { locale: "en", timeZone: "UTC", caller: {} })).conversations.length,
        1,
      ],
      "counts open questions": [() => countAiOpenQuestions({ storedPersonId: reader.id }), 0],
      "lists reminders": [async () => (await aiWakeups.list(shortId, identity, "en")).items, []],
      "asks a model for a person in a chat": [
        () => askModel({ userId: reader.id, conversationId: source }),
        { call: reader.id, run: reader.id },
      ],
      "asks a model in a chat": [() => askModel({ conversationId: source }), { call: reader.id, run: reader.id }],
      "remembers something": [() => remember({ action: "add", kind: "fact", content: "Example answer" }), ["Example answer"]],
      "corrects it": [
        async () => {
          const [memory] = await aiMemories.listFromConversation(source);
          return remember({ action: "update", id: memory!.shortId, priority: "pinned" });
        },
        ["Example answer"],
      ],
      "finds what it remembers": [() => remember({ action: "search", query: "answer" }), ["Example answer"]],
      "puts it into a turn": [
        async () => {
          const owner = (await chatMemoryOwner(source))!;
          return (await aiMemories.selectHot({ ...owner, agentId: owner.agentId! }, "")).memories.length;
        },
        1,
      ],
      "shows what a chat has learned": [async () => (await aiMemories.listFromConversation(source)).length, 1],
      "notes which mailbox a chat used": [
        async () => {
          const use = { conversationId: source, turnId: asked!.id, capabilityId: "mail.conversation.search" };
          await recordAiMemoryWorkflowEvidence({ ...use, resources: [{ ref: { type: "mail.mailbox", id: "Box1" } }] });
          return (await sql`SELECT 1 FROM ai.memory_workflow_evidence WHERE user_id = ${reader.id}::uuid AND agent_id IS NOT NULL`).length;
        },
        1,
      ],
    };
    try {
      for (const grant of assistantGrants) await sql.unsafe(grant).simple();
      const answers: Record<string, unknown> = {};
      for (const [name, [run]] of Object.entries(work))
        answers[name] = await asApplication(run).catch((error: unknown) => (error instanceof SQL.PostgresError ? error.errno : error));
      expect(answers).toEqual(Object.fromEntries(Object.entries(work).map(([name, [, answer]]) => [name, answer])));

      // It reads who may use a chat, and neither what people write into an agent nor anything else about it.
      for (const statement of [
        "SELECT name FROM ai.agents",
        "SELECT instructions FROM ai.agents",
        "SELECT short_id FROM ai.agent_access",
        "SELECT 1 FROM ai.agent_rules",
        "UPDATE ai.agents SET private_chats = false",
        "DELETE FROM ai.agents",
        "INSERT INTO ai.agent_access (agent_id, access_id) SELECT gen_random_uuid(), gen_random_uuid()",
        "DELETE FROM ai.agent_access",
      ])
        expect(await refused(() => application.unsafe(statement).simple()), statement).toBe("42501");
    } finally {
      core.mockRestore();
      warnings.mockRestore();
      page.restore();
      await sql`DELETE FROM auth.users WHERE id = ${reader.id}::uuid`;
    }
  });

  test("an application that enables accounts itself needs the one grant more that the notes name", async () => {
    const enable = () => serviceAccounts.setStatus({ id: unused, status: "active" });
    expect(await refused(enable)).toBe("42501");
    const [more] = /GRANT UPDATE \(.*?;/s.exec(await Bun.file(notes).text()) ?? [];
    await sql.unsafe(more!.replace("application_role", role)).simple();
    expect(valueOf(await asApplication(enable))).toBe("waiting");
  });
});
