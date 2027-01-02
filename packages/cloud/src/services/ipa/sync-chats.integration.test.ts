import { afterAll, afterEach, beforeEach, expect, type Mock, spyOn, test } from "bun:test";
import type { SQL } from "bun";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { prepareAgents } from "../../ai/agents/agents.test-fixture";
import { chatAccess } from "../../ai/agents/chat-access";
import { addChat, inBrowser } from "../../ai/agents/chat-access.test-fixture";
import { createJob } from "../../ai/agents/jobs";
import { ensureDefaultAgent } from "../../ai/agents/personal-agents";
import { addDraftFile } from "../../ai/message-draft-files";
import { AiMessageDraftError, lockDraftPerson, saveMessageDraft } from "../../ai/message-drafts";
import { enqueueChatMessage } from "../../ai/message-queue";
import { createSql, sql } from "../../runtime/clients";
import * as connectionState from "../../runtime/connections";
import type { RequestAuthority } from "../../server/middleware/auth";
import { freeipa } from "../../server/services";
import { accountLifecycle } from "../account-lifecycle";
import { setAccountAdmin } from "../accounts/admins";
import { remove as removeLocal } from "../providers/local/users";
import * as settings from "../settings";
import { preserveTestSettings } from "../settings/settings.test-fixture";
import { addManager, addMember, removeManager, removeMember } from "./groups";
import { syncFromIpa, syncUser } from "./sync";
import { deleteUser, setExpiry } from "./users";

// A full sync reconciles every FreeIPA account in the database, so this suite owns its database.
if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("ipa_sync_chats");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");

const config = {
  "freeipa.enable": true,
  "freeipa.url": "ipa.example.test",
  "freeipa.service_user": "example",
  "freeipa.service_password": "fictional",
  "freeipa.admin_groups": ["admins"],
  "freeipa.groups.base_sync": ["cloud"],
  "freeipa.groups.base_ipa_realm": ["people"],
  "freeipa.user_match_mode": "ignore",
  "freeipa.account_transition_policy": "delete",
  "freeipa.sync_guard.max_user_changes": 100,
  "freeipa.sync_guard.max_user_change_percent": 100,
  "freeipa.sync_guard.max_group_deletion_percent": 100,
};

const ipaSession = "fictional-session";

type Person = { id: string; uid: string; entry: string; authority: RequestAuthority };
type Writer = { person: Person; chat: string; agentId: string; words?: string };

suiteFor(
  "database",
  "valkey",
  "nats",
)("the full FreeIPA sync and people who write", () => {
  preserveTestSettings(Object.keys(config));
  const agents = prepareAgents();
  /** What the directory knows. A person who is missing here leaves with the next sync. */
  let directory: { uid: string; entry: string; locked?: boolean; guest?: boolean }[] = [];
  /** Further groups of the directory, with the usernames of their members. */
  let teams: Record<string, string[]> = {};
  let managers: Record<string, string[]> = {};
  let spies: { mockRestore(): void }[] = [];
  let core: Mock<typeof connectionState.connections>;

  const list = (result: unknown) => ({ id: 0, error: null, result: { truncated: false, result } });
  const record = ({ uid, entry, locked = false }: (typeof directory)[number]) => ({
    uid: [uid],
    givenname: ["Example"],
    sn: ["Person"],
    mail: [`${entry}@example.test`],
    nsaccountlock: locked,
    ipauniqueid: [entry],
  });

  beforeEach(async () => {
    directory = [];
    teams = {};
    managers = {};
    for (const [key, value] of Object.entries(config)) await settings.set(key, value);
    core = spyOn(connectionState, "connections").mockReturnValue({ ...connectionState.connections(), appId: "core" });
    spies = [
      spyOn(freeipa.session, "getServiceSession").mockResolvedValue("fictional-session"),
      spyOn(freeipa.client, "call").mockImplementation(async ({ method, args }) => {
        const uids = directory.map((user) => user.uid);
        if (method === "user_find") return list(directory.map(record));
        if (method === "group_find")
          return list(
            Object.entries({ cloud: uids, people: directory.filter(({ guest }) => !guest).map(({ uid }) => uid), ...teams }).map(
              ([cn, members]) => ({ cn: [cn], ipauniqueid: [`group-${cn}`], member_user: members, membermanager_user: managers[cn] ?? [] }),
            ),
          );
        if (method === "user_show")
          return { id: 0, error: null, result: { result: record(directory.find(({ uid }) => uid === args?.[0])!) } };
        if (/^group_(add|remove)_member/.test(method)) return { id: 0, error: null, result: { result: {} } };
        if (method === "user_mod") return { id: 0, error: null, result: { result: {} } };
        if (method === "user_del") return { id: 0, error: null, result: { result: { failed: [] }, value: args?.[0] } };
        throw new Error(`Unexpected FreeIPA call ${method}`);
      }),
    ];
  });
  afterEach(async () => {
    core.mockRestore();
    for (const spy of spies) spy.mockRestore();
    await sql`DELETE FROM ai.conversations`;
    await sql`DELETE FROM auth.users`;
    await agents.cleanUp();
    await sql`DELETE FROM auth.groups WHERE provider = 'ipa'`;
  });

  /** An account as an earlier sync left it. */
  const addPerson = async (uid: string, { inDirectory = true } = {}): Promise<Person> => {
    const entry = `entry-${uid}`;
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, given_name, sn, display_name, mail)
      VALUES (${uid}, 'ipa', 'user', 'Example', 'Person', ${uid}, ${`${entry}@example.test`}) RETURNING id`;
    await sql`INSERT INTO auth.user_ipa_data (user_id, ipa_entry_id) VALUES (${row!.id}::uuid, ${`ipauniqueid:${entry}`})`;
    if (inDirectory) directory.push({ uid, entry });
    return { id: row!.id, uid, entry, authority: await inBrowser(row!.id) };
  };
  /** A chat with an agent that all of them may use. `holder` has a draft in it, so whoever removes them needs the chat. */
  const chatOf = async (holder: Person, others: Person[]) => {
    const agent = await agents.addTeam({
      grants: [holder, ...others].map(({ id }) => ({ principal: { type: "user" as const, userId: id }, level: "read" as const })),
    });
    const chat = await addChat({ agentId: agent.id });
    await sql`INSERT INTO ai.message_drafts (conversation_id, user_id, content, revision) VALUES (${chat}::uuid, ${holder.id}::uuid, '[]'::jsonb, 0)`;
    return { agentId: agent.id, chat };
  };
  /** A chat with an agent of this person, so it goes with them. */
  const ownChatOf = async (person: Person) => {
    const agent = await agents.addPersonal(person.id);
    return { agentId: agent.id, chat: await addChat({ agentId: agent.id }) };
  };

  /**
   * Stores a message of this person. It names no actor to the real function of the queue, because `write()` has asked for the
   * person already. And it creates the job itself, which the queue will do. The job is what needs the person.
   */
  const sendMessage = async (tx: SQL, { person, chat, agentId, words = "Example request" }: Writer): Promise<string> => {
    const text = [{ type: "text" as const, text: words }];
    await enqueueChatMessage(
      crypto.randomUUID(),
      {
        conversationId: chat,
        modelId: "fixture",
        userMessage: { role: "user", content: text },
        runConfig: {
          kind: "chat",
          input: words,
          writerOrigin: { kind: "person", id: person.id },
          toolSource: { kind: "none" },
        },
      },
      text,
      tx,
    );
    await createJob(tx as Parameters<typeof createJob>[0], {
      agentId,
      conversationId: chat,
      source: "message",
      sourceId: null,
      key: crypto.randomUUID(),
      givenBy: { kind: "person", id: person.id },
      ceiling: null,
      content: text,
      files: [],
    });
    return "stored";
  };
  const writes: Record<string, (tx: SQL, writer: Writer) => Promise<string>> = {
    "a message": sendMessage,
    // A message can give its person their first agent.
    "a message of somebody without an agent": async (tx, writer) => {
      const stored = await sendMessage(tx, writer);
      const agent = await ensureDefaultAgent({ userId: writer.person.id }, { db: tx });
      return agent.ok ? stored : agent.error.message;
    },
    "a draft": async (tx, { person, chat }) => {
      await saveMessageDraft(tx, {
        authority: person.authority,
        conversationId: chat,
        expectedRevision: 0,
        content: [{ type: "text", text: "Example draft" }],
      });
      return "stored";
    },
    "a file for a draft": async (tx, { person, chat }) => {
      const userId = await lockDraftPerson(person.authority, chat, tx);
      const bytes = new TextEncoder().encode("Example");
      await addDraftFile(
        tx,
        { conversationId: chat, userId },
        { id: crypto.randomUUID(), name: "example.txt", mediaType: "text/plain", bytes },
      );
      return "stored";
    },
  };
  /** Everything that somebody writes holds the chat first and then asks whether they may write in it. */
  const write = (
    what: string,
    writer: Writer,
    { begun, between, db = sql }: { begun?: (pid: number) => void; between?: (tx: SQL) => Promise<unknown>; db?: SQL },
  ) =>
    db
      .begin(async (tx) => {
        const [self] = await tx<{ pid: number }[]>`SELECT pg_backend_pid()::int AS pid`;
        begun?.(self!.pid);
        const [chat] = await tx`SELECT id FROM ai.conversations WHERE id = ${writer.chat}::uuid FOR UPDATE`;
        if (!chat || (await chatAccess(writer.person.authority, writer.chat, { db: tx })).level === "none") return "no chat";
        await between?.(tx);
        return writes[what]!(tx, writer);
      })
      .catch((error: { errno?: string; message: string }) => {
        // What the queue will have to say when the one who writes is removed just now.
        if (error.errno === "23514" && error.message.startsWith("A job is given by a person")) return "no chat";
        if (error instanceof AiMessageDraftError && error.reason === "not_found") return "no chat";
        return `${error.errno}: ${error.message}`;
      });
  const sync = () =>
    syncFromIpa().then(
      () => "ok",
      (error: { errno?: string; message: string }) => `${error.errno}: ${error.message}`,
    );

  const until = async (what: string, condition: () => Promise<boolean>) => {
    const deadline = performance.now() + 10_000;
    while (!(await condition())) {
      if (performance.now() >= deadline) throw new Error(`It did not come this far: ${what}`);
      await Bun.sleep(5);
    }
  };
  const waits = async (pid: number) =>
    (await sql<{ waits: boolean }[]>`SELECT cardinality(pg_blocking_pids(${pid}::int)) > 0 AS waits`)[0]!.waits;
  const waitsFor = async (pid: number) =>
    (await sql`SELECT 1 FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`).length > 0;
  const pidOf = async (tx: SQL) => (await tx<{ pid: number }[]>`SELECT pg_backend_pid()::int AS pid`)[0]!.pid;

  /** The writer has the chat. Then the sync comes until it waits for the writer, and now the writer needs the person. */
  const writerFirst = async (what: string, writer: Writer, run = sync) => {
    let synced: Promise<string> | undefined;
    const written = await write(what, writer, {
      between: async (tx) => {
        synced = run();
        const pid = await pidOf(tx);
        await until("the sync waits for the writer", () => waitsFor(pid));
      },
    });
    return { written, synced: await synced };
  };
  /** The sync comes as far as the account `at`, which somebody else holds. Then the writer comes until they wait or are done. */
  const syncFirst = async (what: string, writer: Writer, at: Person) => {
    const running: Promise<string>[] = [];
    let waited = false;
    await sql.begin(async (holder) => {
      await holder`SELECT 1 FROM auth.users WHERE id = ${at.id}::uuid FOR SHARE`;
      const held = await pidOf(holder);
      running.push(sync());
      await until("the sync waits at this account", () => waitsFor(held));
      const begun = Promise.withResolvers<number>();
      let over = false;
      running.push(write(what, writer, { begun: begun.resolve }).finally(() => (over = true)));
      const pid = await begun.promise;
      await until("the writer waits for the sync, or is over", async () => over || (await waits(pid)));
      waited = !over;
    });
    const [synced, written] = await Promise.all(running);
    return { written, synced, waited };
  };

  /** The next answer began, so the queue has room again. */
  const takeFromQueue = (tx: SQL, chat: string) =>
    tx`UPDATE ai.queued_messages SET status = 'submitted' WHERE conversation_id = ${chat}::uuid AND status = 'pending'`;
  const chatExists = async (chat: string) => (await sql`SELECT 1 FROM ai.conversations WHERE id = ${chat}::uuid`).length > 0;
  const exists = async (person: Person) => (await sql`SELECT 1 FROM auth.users WHERE id = ${person.id}::uuid`).length > 0;
  const uidOf = async (person: Person) => (await sql<{ uid: string }[]>`SELECT uid FROM auth.users WHERE id = ${person.id}::uuid`)[0]?.uid;
  const jobsIn = async (chat: string) => (await sql`SELECT 1 FROM ai.agent_jobs WHERE conversation_id = ${chat}::uuid`).length;
  const messagesIn = async (chat: string) => (await sql`SELECT 1 FROM ai.queued_messages WHERE conversation_id = ${chat}::uuid`).length;

  for (const what of Object.keys(writes))
    for (const first of ["the writer", "the sync"] as const) {
      for (const renamed of [false, true])
        test(`somebody who stays${renamed ? " and gets a new username" : ""} writes ${what} in the chat of somebody who leaves, ${first} first`, async () => {
          const [anna, last, ben] = [await addPerson("anna"), await addPerson("last"), await addPerson("ben", { inDirectory: false })];
          const writer = { person: anna, ...(await chatOf(ben, [anna])) };
          if (renamed) directory[0]!.uid = "anna-new";
          const answers = first === "the writer" ? await writerFirst(what, writer) : await syncFirst(what, writer, last);
          // The chat stays with its agent. Who comes after the sync waits for it, because the chat loses a draft.
          expect(answers).toEqual(
            first === "the writer" ? { written: "stored", synced: "ok" } : { written: "stored", synced: "ok", waited: true },
          );
          expect([await uidOf(anna), await exists(ben)]).toEqual([renamed ? "anna-new" : "anna", false]);
          if (what.startsWith("a message")) expect([await messagesIn(writer.chat), await jobsIn(writer.chat)]).toEqual([1, 1]);
        });

      test(`somebody who leaves writes ${what} in the chat of somebody else who leaves, ${first} first`, async () => {
        await addPerson("stays");
        const gone = { inDirectory: false };
        const [anna, last, ben] = [await addPerson("a-anna", gone), await addPerson("b-last", gone), await addPerson("c-ben", gone)];
        const writer = { person: anna, ...(await chatOf(ben, [anna])) };
        const answers = first === "the writer" ? await writerFirst(what, writer) : await syncFirst(what, writer, last);
        // While the sync waits for somebody, it holds nobody else, so the writer is in time in both orders.
        expect(answers).toMatchObject({ written: "stored", synced: "ok" });
        expect([await exists(anna), await exists(last), await exists(ben)]).toEqual([false, false, false]);
      });
    }

  // Nobody but the person themselves writes in such a chat. It ends with them while the message arrives.
  for (const what of Object.keys(writes))
    for (const first of ["the writer", "the sync"] as const)
      test(`somebody who leaves writes ${what} in the chat with their own agent, ${first} first`, async () => {
        const [last, anna] = [await addPerson("last"), await addPerson("anna", { inDirectory: false })];
        const writer = { person: anna, ...(await ownChatOf(anna)) };
        // The sync has everybody who leaves, with their chats, before it comes to somebody who stays.
        const answers = first === "the writer" ? await writerFirst(what, writer) : await syncFirst(what, writer, last);
        expect(answers).toEqual(
          first === "the writer" ? { written: "stored", synced: "ok" } : { written: "no chat", synced: "ok", waited: true },
        );
        expect([await exists(anna), await chatExists(writer.chat), await exists(last)]).toEqual([false, false, true]);
      });

  for (const what of Object.keys(writes))
    for (const renamed of [false, true])
      test(`somebody who stays${renamed ? " and gets a new username" : ""} writes ${what} during the sync, in the chat of somebody who stays`, async () => {
        const [anna, last, ben] = [await addPerson("anna"), await addPerson("last"), await addPerson("ben")];
        const writer = { person: anna, ...(await chatOf(ben, [anna])) };
        if (renamed) directory[0]!.uid = "anna-new";
        // A first agent changes what belongs to the account, so it waits for every other change of it.
        const waited = renamed || what === "a message of somebody without an agent";
        // The sync has changed the account of Anna and is still at work.
        expect(await syncFirst(what, writer, last)).toEqual({ written: "stored", synced: "ok", waited });
        expect(await uidOf(anna)).toBe(renamed ? "anna-new" : "anna");
        if (what.startsWith("a message")) expect([await messagesIn(writer.chat), await jobsIn(writer.chat)]).toEqual([1, 1]);
      });

  for (const what of Object.keys(writes))
    test(`somebody who leaves with the sync writes ${what} too late`, async () => {
      const [last, anna, ben] = [
        await addPerson("last"),
        await addPerson("anna", { inDirectory: false }),
        await addPerson("ben", { inDirectory: false }),
      ];
      const writer = { person: anna, ...(await chatOf(ben, [anna])) };
      // The sync has everybody who leaves before it comes to somebody who stays.
      expect(await syncFirst(what, writer, last)).toEqual({ written: "no chat", synced: "ok", waited: true });
      expect([await exists(anna), await exists(ben), await exists(last)]).toEqual([false, false, true]);
    });

  test("two people get a new username while somebody writes who needs both", async () => {
    const [anna, ben] = [await addPerson("anna"), await addPerson("ben")];
    for (const entry of directory) entry.uid = `${entry.uid}-new`;
    for (const [one, other] of [
      [anna, ben],
      [ben, anna],
    ] as const) {
      const writer = { person: one, ...(await chatOf(other, [one])) };
      let synced: Promise<string> | undefined;
      const written = await sql
        .begin(async (tx) => {
          // A message in the chat of somebody else, who gets their first agent with it.
          await sendMessage(tx, writer);
          synced = sync();
          const pid = await pidOf(tx);
          await until("the sync waits for the writer", () => waitsFor(pid));
          return (await ensureDefaultAgent({ userId: other.id }, { db: tx })).ok ? "stored" : "no agent";
        })
        .catch((error: { errno?: string; message: string }) => `${error.errno}: ${error.message}`);
      expect({ written, synced: await synced }).toEqual({ written: "stored", synced: "ok" });
      for (const entry of directory) entry.uid = `${entry.uid}-again`;
    }
    expect([await uidOf(anna), await uidOf(ben)]).toEqual(["anna-new-again", "ben-new-again"]);
  });

  test.each(Object.keys(writes))(
    "somebody with a local account writes %s in their own chat while an administrator removes them",
    async (what) => {
      const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, given_name, sn, display_name, mail)
      VALUES ('local-anna', 'local', 'user', 'Example', 'Person', 'local-anna', 'local-anna@example.test') RETURNING id`;
      const anna = { id: row!.id, uid: "local-anna", entry: "", authority: await inBrowser(row!.id) };
      const writer = { person: anna, ...(await ownChatOf(anna)) };
      // The removal has the account when it comes to the chat, and the writer still needs the account.
      const remove = async () => {
        const removed = await removeLocal({ id: anna.id, actor: { userId: anna.id, uid: anna.uid } });
        return removed.ok ? "ok" : removed.error;
      };
      expect(await writerFirst(what, writer, remove)).toEqual({ written: "stored", synced: "ok" });
      expect([await exists(anna), await chatExists(writer.chat)]).toEqual([false, false]);
    },
  );

  test("somebody who still stands in the directory is removed while the sync removes somebody with a draft in their chat", async () => {
    // The sync read the directory before this account expired.
    const [anna, last, ben] = [await addPerson("anna"), await addPerson("last"), await addPerson("ben", { inDirectory: false })];
    await chatOf(ben, [anna]);
    const own = await agents.addPersonal(anna.id);
    await addChat({ agentId: own.id });
    await sql`UPDATE auth.users SET account_expires = now() - interval '1 day', account_expires_observed_at = now() WHERE id = ${anna.id}::uuid`;
    const running: Promise<unknown>[] = [];
    await sql.begin(async (holder) => {
      await holder`SELECT 1 FROM auth.users WHERE id = ${last.id}::uuid FOR SHARE`;
      const held = await pidOf(holder);
      directory.reverse();
      running.push(sync());
      await until("the sync waits at this account", () => waitsFor(held));
      let removed = false;
      running.push(accountLifecycle.demoteExpiredIpaUsers().finally(() => (removed = true)));
      await until("the removal waits for the sync, or is over", async () => {
        const waiting =
          await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`;
        return removed || waiting.length === 2;
      });
    });
    expect(await Promise.all(running)).toMatchObject(["ok", { failed: 0 }]);
    expect([await exists(anna), await exists(last), await exists(ben)]).toEqual([false, true, false]);
  });

  /** The sync comes as far as the account `at` and has those before it. Then the other changes come, one after another, until all of them wait. */
  const besideSync = async (at: Person, ...changes: (() => Promise<unknown>)[]) => {
    const running: Promise<unknown>[] = [];
    await sql.begin(async (holder) => {
      await holder`SELECT 1 FROM auth.users WHERE id = ${at.id}::uuid FOR SHARE`;
      const held = await pidOf(holder);
      running.push(sync());
      await until("the sync waits at the next account", () => waitsFor(held));
      for (const change of changes) {
        running.push(change());
        await until("the other change waits for the sync", async () => {
          const waiting =
            await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`;
          return waiting.length >= running.length;
        });
      }
    });
    return Promise.all(running);
  };

  /** What else can change the account of Anna, with the real functions. */
  const changes: Record<
    string,
    { change: (anna: Person) => Promise<unknown>; answer: unknown; after: Record<string, unknown> | undefined }
  > = {
    "a sign-in": { change: ({ uid }) => syncUser(uid), answer: { status: "synced" }, after: { status: "active" } },
    "a new role": { change: ({ id }) => setAccountAdmin({ id, admin: true }), answer: { ok: true }, after: { is_admin: true } },
    "a new end date": {
      change: ({ id }) => setExpiry({ ipaSession: "fictional-session", id, expiryDate: "2100-01-01" }),
      answer: { ok: true },
      after: { expires: "2100-01-01" },
    },
    "a lock": {
      change: ({ uid }) => {
        directory[0]!.locked = true;
        return syncUser(uid);
      },
      answer: { status: "locked" },
      after: { status: "locked" },
    },
    "a removal": {
      change: ({ id }) => deleteUser({ ipaSession: "fictional-session", id, actor: { userId: id, uid: "example" } }),
      answer: { ok: true },
      after: undefined,
    },
  };
  test.each(Object.keys(changes))("%s of somebody whom the sync has waits for the sync", async (what) => {
    const [anna, last] = [await addPerson("anna"), await addPerson("last")];
    await sql`UPDATE settings.migrations SET applied_at = now() - interval '1 day' WHERE name = 'account-admin-fields-v1'`;
    const { change, answer, after } = changes[what]!;
    expect(await besideSync(last, () => change(anna))).toMatchObject(["ok", answer]);
    const [account] = await sql`SELECT status, is_admin, (account_expires AT TIME ZONE 'UTC')::date::text AS expires
      FROM auth.users WHERE id = ${anna.id}::uuid`;
    if (after) expect(account).toMatchObject(after);
    else expect(account).toBeUndefined();
  });

  test.each([
    ["gets another group", "team", (team: string, _crew: string, person: string) => addMember({ ipaSession, id: team, user: person })],
    ["has a group that joins another group", "crew", (team: string, crew: string) => addMember({ ipaSession, id: team, group: crew })],
  ] as const)("the profile comes from the finished sync when somebody %s meanwhile", async (_what, memberOf, change) => {
    const [anna, last] = [await addPerson("anna"), await addPerson("last")];
    teams = { team: [], crew: [anna.uid] };
    expect(await sync()).toBe("ok");
    const groupId = async (name: string) => (await sql<{ id: string }[]>`SELECT id FROM auth.groups WHERE name = ${name}`)[0]!.id;
    const [team, crew] = [await groupId("team"), await groupId("crew")];
    directory[0]!.guest = true;
    const changed = await besideSync(last, () => change(team, crew, anna.id));
    expect(changed).toMatchObject(["ok", { ok: true }]);
    expect((await sql`SELECT profile FROM auth.users WHERE id = ${anna.id}::uuid`)[0]).toEqual({ profile: "guest" });
    const groups = await sql<{ name: string }[]>`SELECT name FROM auth.user_groups_v2 JOIN auth.groups ON id = group_id
      WHERE user_id = ${anna.id}::uuid`;
    expect(groups.map(({ name }) => name)).toContain(memberOf);
  });

  /** What somebody is in a group, with the real functions. */
  const roles = {
    "a member": { add: addMember, remove: removeMember, table: () => sql`auth.user_groups_v2` },
    "a manager": { add: addManager, remove: removeManager, table: () => sql`auth.group_manager_users_v2` },
  };
  for (const [role, { add, remove, table }] of Object.entries(roles)) {
    /** The directory goes on with the state `before`, as it was when the sync read it. */
    const begin = async (before: boolean) => {
      const [anna, last] = [await addPerson("anna"), await addPerson("last")];
      const known = before ? [anna.uid] : [];
      teams = { team: role === "a member" ? known : [] };
      managers = { team: role === "a manager" ? known : [] };
      expect(await sync()).toBe("ok");
      const [team] = await sql<{ id: string }[]>`SELECT id FROM auth.groups WHERE name = 'team'`;
      const isOne = async () =>
        (await sql`SELECT 1 FROM ${table()} WHERE user_id = ${anna.id}::uuid AND group_id = ${team!.id}::uuid`).length > 0;
      expect(await isOne()).toBe(before);
      return { last, isOne, change: { ipaSession, id: team!.id, user: anna.id } };
    };

    test(`somebody who becomes ${role} of a group during the sync is one afterwards`, async () => {
      const { last, isOne, change } = await begin(false);
      expect(await besideSync(last, () => add(change))).toMatchObject(["ok", { ok: true }]);
      expect(await isOne()).toBe(true);
    });
    test(`somebody who is removed as ${role} of a group during the sync is none afterwards`, async () => {
      const { last, isOne, change } = await begin(true);
      expect(await besideSync(last, () => remove(change))).toMatchObject(["ok", { ok: true }]);
      expect(await isOne()).toBe(false);
    });
    test(`somebody who is added and then removed as ${role} of a group during the sync is none afterwards`, async () => {
      const { last, isOne, change } = await begin(false);
      const answers = await besideSync(
        last,
        () => add(change),
        () => remove(change),
      );
      expect(answers).toMatchObject(["ok", { ok: true }, { ok: true }]);
      expect(await isOne()).toBe(false);
    });
    test.each([
      ["added", add],
      ["removed", remove],
    ] as const)(`somebody who leaves with the sync cannot be %s as ${role} of a group`, async (_what, write) => {
      const { last, change } = await begin(true);
      directory = directory.filter(({ uid }) => uid !== "anna");
      expect(await besideSync(last, () => write(change))).toEqual(["ok", { ok: false, error: "IPA user not found", status: 404 }]);
    });
  }

  test("ten people write while a sync renames, locks, adds and removes, and the sync does what it does without them", async () => {
    const clean = async () => {
      directory = [];
      await sql`DELETE FROM ai.conversations`;
      await sql`DELETE FROM auth.users`;
      await sql`DELETE FROM auth.groups WHERE provider = 'ipa'`;
    };
    const round = async (writing: boolean) => {
      await clean();
      const people: Person[] = [];
      for (let index = 0; index < 20; index++) people.push(await addPerson(`person-${String(index).padStart(2, "0")}`));
      expect(await sync()).toBe("ok");
      const writers = people.slice(0, 10);
      // Two of those who write and two others: each pair leaves, gets a new username or is locked.
      const leaving = [people[2]!, people[7]!, people[11]!, people[16]!];
      for (const index of [3, 8, 12, 17]) directory[index]!.uid = `${directory[index]!.uid}-new`;
      for (const index of [4, 9, 13, 18]) directory[index]!.locked = true;
      directory = directory.filter(({ entry }) => !leaving.some((person) => person.entry === entry));
      directory.push({ uid: "person-20", entry: "entry-person-20" });
      const chats: { starter: Person; agentId: string; chat: string }[] = [];
      for (const index of [0, 2, 7, 3, 8, 11, 12]) chats.push({ starter: people[index]!, ...(await chatOf(people[index]!, writers)) });

      const connections = createSql({ max: writers.length });
      let over = false;
      let started = 0;
      const everybodyWrites = Promise.withResolvers<void>();
      const answers: { chat: string; words: string; answer: string }[] = [];
      const writes = (writing ? writers : []).map(async (person, index) => {
        for (let turn = 0; turn < 3 || !over; turn++) {
          const { chat, agentId } = chats[(index + turn) % chats.length]!;
          const words = `Request ${turn} of ${person.uid}`;
          answers.push({
            chat,
            words,
            answer: await write(
              "a message",
              { person, chat, agentId, words },
              { db: connections, between: (tx) => takeFromQueue(tx, chat) },
            ),
          });
          if (turn === 0 && ++started === writers.length) everybodyWrites.resolve();
        }
      });
      if (writing) await everybodyWrites.promise;
      const synced = await sync().finally(() => (over = true));
      await Promise.all(writes);
      await connections.close();

      // No message is lost and none is stored twice. Every chat stays with its agent.
      expect(answers.filter(({ answer }) => answer !== "stored" && answer !== "no chat")).toEqual([]);
      for (const { chat, starter } of chats) {
        const accepted = answers.filter((entry) => entry.chat === chat && entry.answer === "stored").map(({ words }) => words);
        const messages = await sql<{ words: string }[]>`SELECT content->0->>'text' AS words FROM ai.queued_messages
          WHERE conversation_id = ${chat}::uuid`;
        const stored = messages.map(({ words }) => words);
        expect({ stored: stored.sort(), jobs: await jobsIn(chat), starter: await exists(starter) }).toEqual({
          stored: accepted.sort(),
          jobs: accepted.length,
          starter: !leaving.includes(starter),
        });
      }
      const accounts = await sql`SELECT account.uid, account.provider, account.source, account.profile, account.status, account.mail,
          account.is_admin, data.ipa_entry_id AS entry,
          ARRAY(SELECT member_of.name FROM auth.user_groups_v2 member JOIN auth.groups member_of ON member_of.id = member.group_id
            WHERE member.user_id = account.id ORDER BY member_of.name) AS groups
        FROM auth.users account LEFT JOIN auth.user_ipa_data data ON data.user_id = account.id ORDER BY account.uid`;
      const [report] = await sql<{ numbers: Record<string, unknown> }[]>`SELECT metadata
          - ARRAY['groupSnapshotAt', 'durationMs', 'snapshotFetchDurationMs', 'transactionDurationMs', 'leaseHeartbeats'] AS numbers
        FROM logging.entries WHERE source = 'auth:ipa:sync' AND message = 'Sync complete' ORDER BY id DESC LIMIT 1`;
      return { synced, accounts: [...accounts], report: report!.numbers };
    };
    const quiet = await round(false);
    expect(quiet.synced).toBe("ok");
    expect(quiet.report).toMatchObject({ renamedUsers: 4, newlyLockedUsers: 4, staleUsersDemoted: 4, insertedUsersByUid: 1 });
    for (let turn = 0; turn < 3; turn++) expect(await round(true)).toEqual(quiet);
  }, 60_000);
});
