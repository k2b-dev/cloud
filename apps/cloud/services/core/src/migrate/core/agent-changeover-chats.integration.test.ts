// The chats of today become threads of the Gustav of their person (#7686).

import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { migrateCloudAi } from "@k2b/cloud/ai";
import { serviceAccounts } from "@k2b/cloud/services";
import type { SQL } from "bun";
import { prepareAgents } from "../../../../../../../scripts/fixtures/agents";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import {
  addOldChat,
  asBeforeAgents,
  everythingOfChats,
  fillManyOldChats,
  fillOldChat,
  oldRows,
  ownersOf,
  tablesWithout,
  toOldChats,
} from "../../../test/old-chats.test-fixture";
import { AGENT_CHANGEOVER_STEPS, migrate } from "./agent-changeover";
import { chatsStep } from "./agent-changeover-chats";
import { defaultAgentsStep } from "./agent-changeover-default-agents";
import { memoriesStep } from "./agent-changeover-memories";
import { messageDraftsStep } from "./agent-changeover-message-drafts";

const text = (value: string) => [{ type: "text", text: value }];

databaseSuite()("the conversion makes every chat a thread of an agent", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  beforeAll(async () => {
    database = await useMigratedDatabase("agent_changeover_chats");
  }, 60_000);
  beforeEach(async () => {
    await sql`DELETE FROM ai.conversations`;
    await agents.cleanUp();
    // What a call of a model cost stays when its chat and its person are gone.
    await sql`DELETE FROM ai.structured_runs`;
    await sql`DELETE FROM ai.agent_changeover`;
    await toOldChats();
  });
  afterAll(() => database?.drop());

  /** The whole conversion, or the given steps of it, with the lines that it writes for the operator. */
  const convert = async (steps = AGENT_CHANGEOVER_STEPS) => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await migrate(sql, steps);
      return log.mock.calls.map(([line]) => String(line));
    } finally {
      log.mockRestore();
    }
  };
  const mark = () => sql`SELECT 1 FROM ai.agent_changeover`;
  const removePerson = (person: string) => sql`DELETE FROM auth.users WHERE id = ${person}::uuid`;
  const mainChats = async () =>
    [
      ...(await sql<
        { person: string; title: string; messages: number; archived: boolean }[]
      >`SELECT agent.owner_user_id AS person, chat.title,
        (SELECT count(*)::int FROM ai.messages WHERE conversation_id = chat.id) AS messages, chat.archived_at IS NOT NULL AS archived
      FROM ai.conversations chat JOIN ai.agents agent ON agent.id = chat.agent_id WHERE chat.is_main`),
    ].map((chat) => ({ ...chat }));

  /** Every kind of chat that a release could leave behind, apart from those without a person. Each one has a person of its own. */
  const kinds: Record<string, (person: string) => Promise<string>> = {
    "without a message": (person) => addOldChat({ person }),
    "without a title": (person) => addOldChat({ person, title: "" }),
    "with a very long title in many alphabets": (person) => addOldChat({ person, title: "Größe \u{1F600} قماش ".repeat(400) }),
    "at a place whose app is gone": (person) => addOldChat({ person, place: { type: "gone.thing", id: "t1", title: "Gone" } }),
    archived: (person) => addOldChat({ person, archived: true }),
    "archived, beside an open one at the same place": async (person) => {
      const place = { type: "notebooks.notebook", id: "same", title: "Linen" };
      await addOldChat({ person, place, archived: true });
      await addOldChat({ person, place, archived: true });
      return addOldChat({ person, place });
    },
    "with an archived copy": async (person) => {
      const chat = await addOldChat({ person });
      const copy = await addOldChat({ person, title: "Example (copy)", archived: true });
      for (const id of [chat, copy]) {
        await oldRows.message(id);
        await oldRows.file(id);
      }
      return copy;
    },
    "whose response was running when Cloud stopped": async (person) => {
      const chat = await addOldChat({ person });
      await oldRows.message(chat);
      await oldRows.turn(chat, person, "running");
      return chat;
    },
    "that is archived while its response was running": async (person) => {
      const chat = await addOldChat({ person, archived: true });
      await oldRows.turn(chat, person, "running");
      return chat;
    },
    "whose response waits for an answer": async (person) => {
      const chat = await addOldChat({ person });
      await oldRows.openQuestion(chat, await oldRows.turn(chat, person, "waiting_for_action"));
      return chat;
    },
    "with a file and no message": async (person) => {
      const chat = await addOldChat({ person });
      await oldRows.file(chat);
      return chat;
    },
    "with a waiting message and its file": async (person) => {
      const chat = await addOldChat({ person });
      await oldRows.waitingMessage(chat, person);
      return chat;
    },
    "with a text in its input": (person) => addOldChat({ person, draft: { content: text("Not sent yet"), revision: 3 } }),
    "of a locked person": async (person) => {
      await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${person}::uuid`;
      return addOldChat({ person });
    },
    "of a person whose account has expired": async (person) => {
      await sql`UPDATE auth.users SET account_expires = '2000-01-01T00:00:00Z' WHERE id = ${person}::uuid`;
      return addOldChat({ person });
    },
    "with a row in every table": async (person) => {
      const chat = await addOldChat({ person });
      await fillOldChat(chat, person, await addOldChat({ person, title: "Other" }));
      return chat;
    },
  };

  test("every kind of chat stays with its person and keeps everything", async () => {
    const people: Record<string, string> = {};
    const chats: Record<string, string> = {};
    for (const [kind, add] of Object.entries(kinds)) {
      people[kind] = await agents.addPerson(kind);
      chats[kind] = await add(people[kind]);
    }
    // A table that hangs on a chat and is missing here would not be looked at below.
    expect(await tablesWithout(chats["with a row in every table"]!)).toEqual([]);
    const before = await everythingOfChats();
    expect(before["ai.conversations"]).toHaveLength(Object.keys(kinds).length + 4);

    const lines = await convert();
    expect(lines.at(-1)).toBe(`  ✓ agents: chats, threads ${before["ai.conversations"]!.length}, removed with their person 0`);
    expect(await everythingOfChats()).toEqual(before);
    const owners = await ownersOf(Object.values(chats));
    for (const [kind, chat] of Object.entries(chats)) expect(owners[chat], kind).toEqual({ person: people[kind]!, agent: "Gustav" });
    // Everybody has one main chat, and nothing of the old ones is in it.
    const main = await mainChats();
    expect(main.map((chat) => chat.person).sort()).toEqual(Object.values(people).sort());
    for (const chat of main) expect(chat).toMatchObject({ messages: 0, archived: false });
  });

  test("two people at the same place, and one who chose another agent as default, each keep their own", async () => {
    const [anna, ben] = [await agents.addPerson("Anna"), await agents.addPerson("Ben")];
    const place = { type: "notebooks.notebook", id: "shared", title: "Shared" };
    const [ofAnna, ofBen] = [await addOldChat({ person: anna, place }), await addOldChat({ person: ben, place })];
    await agents.addPersonal(ben, { name: "Helper" });
    await convert();
    expect(await ownersOf([ofAnna, ofBen])).toEqual({
      [ofAnna]: { person: anna, agent: "Gustav" },
      [ofBen]: { person: ben, agent: "Helper" },
    });
  });

  test("a chat whose person was removed goes away with everything that hangs on it, and nothing else does", async () => {
    const [anna, david] = [await agents.addPerson("Anna"), await agents.addPerson("David")];
    const kept = await addOldChat({ person: anna });
    await fillOldChat(kept, anna, await addOldChat({ person: anna }));
    const before = await everythingOfChats();

    const gone = await addOldChat({ person: david });
    await fillOldChat(gone, david, await addOldChat({ person: david }));
    await addOldChat({ person: david, archived: true, draft: { content: text("Of nobody"), revision: 2 } });
    await removePerson(david);
    const orphaned = await everythingOfChats();
    for (const table of ["ai.messages", "ai.turns", "ai.files", "ai.turn_files", "ai.queued_message_files"])
      expect(orphaned[table]!.length, table).toBeGreaterThan(before[table]!.length);
    // Ben learned something in it. The entry and the run stay his, without the chat.
    const ben = await agents.addPerson("Ben");
    await asBeforeAgents(async () => {
      await sql`INSERT INTO ai.memories (short_id, user_id, kind, content, source_conversation_id)
        VALUES ('of-ben', ${ben}::uuid, 'fact', 'Likes wool', ${gone}::uuid)`;
      await sql`INSERT INTO ai.memory_learning_runs (short_id, user_id, conversation_id, conversation_title)
        VALUES ('of-ben', ${ben}::uuid, ${gone}::uuid, 'Example')`;
    });

    const lines = await convert();
    expect(lines.at(-1)).toBe("  ✓ agents: chats, threads 2, removed with their person 3");
    expect(
      await sql`SELECT entry.source_conversation_id, run.conversation_id, agent.name, entry.agent_id = run.agent_id AS same
        FROM ai.memories entry JOIN ai.memory_learning_runs run USING (user_id) JOIN ai.agents agent ON agent.id = entry.agent_id
        WHERE entry.user_id = ${ben}::uuid AND agent.owner_user_id = ${ben}::uuid`.values(),
    ).toEqual([[null, null, "Gustav", true]]);
    await sql`DELETE FROM ai.memories WHERE user_id = ${ben}::uuid`;
    await sql`DELETE FROM ai.memory_learning_runs WHERE user_id = ${ben}::uuid`;
    // Only what the call of a model cost stays for the numbers of the operator, as always when a chat is deleted.
    expect(await sql`DELETE FROM ai.structured_runs WHERE conversation_id IS NULL AND user_id IS NULL RETURNING id`).toHaveLength(1);
    expect(await everythingOfChats()).toEqual(before);
  });

  test("the history of the former routines stops nothing and stays as it is, also that of a chat that goes away", async () => {
    const [anna, david] = [await agents.addPerson("Anna"), await agents.addPerson("David")];
    // As the last release with routines left it. The next start of Core makes the history read-only and cuts it off from the chats.
    await sql`DROP TRIGGER ai_routine_archive_read_only ON ai.task_messages;
      DROP TRIGGER ai_retired_routine_turn ON ai.turns;
      ALTER TABLE ai.task_messages ADD FOREIGN KEY (conversation_id) REFERENCES ai.conversations(id) ON DELETE CASCADE;
      CREATE TABLE ai.chat_tasks (id UUID PRIMARY KEY, conversation_id UUID REFERENCES ai.conversations(id) ON DELETE CASCADE,
        sponsor_user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE, mandate_id UUID REFERENCES auth.mandates(id) ON DELETE SET NULL);
      CREATE TABLE ai.chat_task_occurrences (id UUID PRIMARY KEY, task_id UUID REFERENCES ai.chat_tasks(id) ON DELETE CASCADE,
        turn_id UUID REFERENCES ai.turns(id) ON DELETE SET NULL)`.simple();
    try {
      for (const person of [anna, david]) {
        const chat = await addOldChat({ person });
        for (const turn of [await oldRows.turn(chat, person), await oldRows.turn(chat, person, "running")]) {
          const task = crypto.randomUUID();
          await sql`UPDATE ai.turns SET run_config = run_config || '{"background":{"taskId":"Task01"}}' WHERE id = ${turn}::uuid`;
          await sql`INSERT INTO ai.chat_tasks VALUES (${task}::uuid, ${chat}::uuid, ${person}::uuid, NULL)`;
          await sql`INSERT INTO ai.chat_task_occurrences VALUES (gen_random_uuid(), ${task}::uuid, ${turn}::uuid)`;
          await sql`INSERT INTO ai.task_messages (id, short_id, conversation_id, seq, role, message, loop_id)
            VALUES (gen_random_uuid(), ${task}, ${chat}::uuid, 1, 'assistant', '{"role":"assistant","content":[]}', ${turn})`;
        }
      }
      await migrateCloudAi();
      await removePerson(david);
      const history = async () => {
        const rows = await everythingOfChats();
        return ["ai.chat_tasks", "ai.chat_task_occurrences", "ai.task_messages"].map((table) => rows[table]);
      };
      const before = await history();
      expect(before.map((rows) => rows?.length)).toEqual([4, 4, 4]);
      expect((await convert()).at(-1)).toBe("  ✓ agents: chats, threads 1, removed with their person 1");
      expect(await history()).toEqual(before);
      await expect(sql`DELETE FROM ai.task_messages`.execute()).rejects.toThrow("read-only");
    } finally {
      await sql`DROP TABLE ai.chat_task_occurrences, ai.chat_tasks;
        ALTER TABLE ai.task_messages DISABLE TRIGGER ai_routine_archive_read_only;
        DELETE FROM ai.task_messages;
        ALTER TABLE ai.task_messages ENABLE TRIGGER ai_routine_archive_read_only`.simple();
    }
  });

  test("the step for what was learned has to run before it", async () => {
    const [ben, david] = [await agents.addPerson("Ben"), await agents.addPerson("David")];
    const gone = await addOldChat({ person: david });
    await removePerson(david);
    await asBeforeAgents(
      () => sql`INSERT INTO ai.memories (short_id, user_id, kind, content, source_conversation_id)
        VALUES ('of-ben', ${ben}::uuid, 'fact', 'Likes wool', ${gone}::uuid)`,
    );
    await expect(convert([defaultAgentsStep, messageDraftsStep, chatsStep, memoriesStep])).rejects.toThrow(
      /failed in the step "chats".*ai_memories_agent_check/,
    );
    expect(AGENT_CHANGEOVER_STEPS).toEqual([defaultAgentsStep, messageDraftsStep, memoriesStep, chatsStep]);
    expect((await convert()).at(-1)).toContain("removed with their person 1");
  });

  test("chats of service accounts stop it before anything changes, and it runs once they are deleted", async () => {
    const anna = await agents.addPerson("Anna");
    const chat = await addOldChat({ person: anna });
    await fillOldChat(chat, anna, await addOldChat({ person: anna }));
    const program = await serviceAccounts.createStandalone({ name: "Secret program" });
    if (!program.ok) throw new Error(program.error.message);
    for (const archived of [false, true]) await addOldChat({ account: program.data.id, archived, title: "Secret title" });
    const before = await everythingOfChats();

    const failure = await convert().then(
      () => "converted",
      (error: Error) => error.message,
    );
    expect(failure).toContain("chats of service accounts: 2.");
    expect(failure).toContain("nothing of it was saved");
    expect(failure).not.toContain("Secret");
    expect(failure).not.toContain(program.data.id);
    expect(await everythingOfChats()).toEqual(before);
    expect(await sql`SELECT 1 FROM ai.agents`).toHaveLength(0);
    expect(await mark()).toHaveLength(0);

    await sql`DELETE FROM ai.conversations WHERE created_by_service_account_id IS NOT NULL`;
    expect((await convert()).at(-1)).toContain("threads 2, removed with their person 0");
    await serviceAccounts.delete({ id: program.data.id });
  });

  test("an installation that never knew chats of service accounts is converted too", async () => {
    const anna = await agents.addPerson("Anna");
    const chat = await addOldChat({ person: anna });
    await sql`ALTER TABLE ai.conversations DROP COLUMN created_by_service_account_id`.simple();
    await convert();
    expect(await ownersOf([chat])).toEqual({ [chat]: { person: anna, agent: "Gustav" } });
  });

  test("a text that has no draft stops it, and the old columns end with everything that used them", async () => {
    const anna = await agents.addPerson("Anna");
    await addOldChat({ person: anna, draft: { content: text("Still here"), revision: 1 } });
    await expect(convert([defaultAgentsStep, memoriesStep, chatsStep])).rejects.toThrow("have not become a draft: 1");
    expect(await sql`SELECT draft_content->0->>'text' FROM ai.conversations`.values()).toEqual([["Still here"]]);
    await convert();
    expect(await sql`SELECT content->0->>'text' FROM ai.message_drafts WHERE user_id = ${anna}::uuid`.values()).toEqual([["Still here"]]);
    expect(
      await sql`SELECT attname FROM pg_attribute WHERE attrelid = 'ai.conversations'::regclass AND NOT attisdropped
        AND (attname LIKE 'created_by%' OR attname LIKE 'draft_%')`,
    ).toHaveLength(0);
  });

  test("a request that created a chat before is still known, also when the chat is gone, and one of a service account is not", async () => {
    const [anna, ben] = [await agents.addPerson("Anna"), await agents.addPerson("Ben")];
    const program = await serviceAccounts.createStandalone({ name: "Example program" });
    if (!program.ok) throw new Error(program.error.message);
    const [chat, deleted, only] = [
      await addOldChat({ person: anna }),
      await addOldChat({ person: anna }),
      await addOldChat({ person: ben }),
    ];
    const add = (owner: { person?: string; account?: string }, hash: string, id: string | null) => sql`INSERT INTO ai.conversation_creations
      (owner_user_id, owner_service_account_id, request_id, input_hash, conversation_id)
      VALUES (${owner.person ?? null}::uuid, ${owner.account ?? null}::uuid, gen_random_uuid(), ${hash}, ${id}::uuid)`;
    await add({ person: anna }, "open", chat);
    await add({ person: anna }, "deleted", deleted);
    await add({ person: ben }, "the only one, deleted", only);
    await add({ account: program.data.id }, "of a service account", null);
    await sql`DELETE FROM ai.conversations WHERE id IN (${deleted}::uuid, ${only}::uuid)`;
    const [line] = await convert();
    // Ben has no chat and no other old data, so the number of agents is the one that the operator saw before.
    expect(line).toBe("  ✓ agents: default agents, created 1");
    expect(
      await sql`SELECT input_hash, conversation_id::text, owner_user_id::text FROM ai.conversation_creations ORDER BY 1`.values(),
    ).toEqual([
      ["deleted", null, anna],
      ["open", chat, anna],
      ["the only one, deleted", null, ben],
    ]);
    await serviceAccounts.delete({ id: program.data.id });
  });

  test("it stops with a number when a chat would reach somebody else or get lost", async () => {
    const [anna, clara] = [await agents.addPerson("Anna"), await agents.addPerson("Clara")];
    const chat = await addOldChat({ person: anna, title: "Secret title" });
    await addOldChat({ person: clara });
    const before = await everythingOfChats();
    /** A fault in the step or in the database that hands the chat to the agent of somebody else, or deletes it. */
    const faults: Record<string, string> = {
      "reaches Clara": "NEW.agent_id := (SELECT id FROM ai.agents WHERE owner_user_id = TG_ARGV[1]::uuid); RETURN NEW;",
      "is lost": "DELETE FROM ai.conversations WHERE id = OLD.id; RETURN NULL;",
    };
    for (const [what, fault] of Object.entries(faults)) {
      await sql
        .unsafe(`CREATE FUNCTION public.fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
          IF OLD.id <> TG_ARGV[0]::uuid THEN RETURN NEW; END IF; ${fault} END $$;
          CREATE TRIGGER a_fault BEFORE UPDATE OF agent_id ON ai.conversations FOR EACH ROW EXECUTE FUNCTION public.fault('${chat}', '${clara}')`)
        .simple();
      const failure = await convert().then(
        () => "converted",
        (error: Error) => error.message,
      );
      await sql`DROP FUNCTION public.fault() CASCADE`.simple();
      expect(failure, what).toEndWith("chats that would not belong to the same person any more: 1");
      expect(await everythingOfChats(), what).toEqual(before);
      expect(await mark(), what).toHaveLength(0);
    }
    await convert();
    expect(await ownersOf([chat])).toEqual({ [chat]: { person: anna, agent: "Gustav" } });
  });

  test("an error or a lost connection after any step leaves everything as it was, and the next start converts", async () => {
    const [anna, david] = [await agents.addPerson("Anna"), await agents.addPerson("David")];
    for (const person of [anna, david])
      await fillOldChat(await addOldChat({ person, draft: { content: text("Kept"), revision: 1 } }), person, await addOldChat({ person }));
    await removePerson(david);
    const stored = async () => ({
      rows: await everythingOfChats(),
      former: await sql`SELECT created_by_user_id::text, draft_content::text FROM ai.conversations ORDER BY id`.values(),
      // What the conversion adds besides: agents with their accounts, drafts, and its mark.
      added: await sql`SELECT (SELECT count(*)::int FROM ai.agents), (SELECT count(*)::int FROM auth.service_accounts),
        (SELECT count(*)::int FROM ai.message_drafts), (SELECT count(*)::int FROM ai.agent_changeover)`.values(),
      tables: await sql`SELECT attrelid::regclass::text, attname, attnotnull FROM pg_attribute
        WHERE attrelid IN ('ai.conversations'::regclass, 'ai.conversation_creations'::regclass) AND attnum > 0 AND NOT attisdropped
        ORDER BY 1, 2`.values(),
      rules: await sql`SELECT tgname, tgenabled::text FROM pg_trigger WHERE tgrelid = 'ai.conversations'::regclass ORDER BY 1`.values(),
    });
    const before = await stored();
    const ends: Record<string, (tx: SQL) => Promise<unknown>> = {
      "an error": () => Promise.reject(new Error("no space left")),
      "a lost connection": (tx) => tx`SELECT pg_terminate_backend(pg_backend_pid())`,
    };
    const reached: string[] = [];
    for (const [position, { name }] of AGENT_CHANGEOVER_STEPS.entries())
      for (const [what, end] of Object.entries(ends)) {
        const last = {
          name: "last",
          run: async (tx: SQL) => {
            const [found] = await tx<{ agents: number; chats: number }[]>`SELECT (SELECT count(*)::int FROM ai.agents) AS agents,
              (SELECT count(*)::int FROM ai.conversations WHERE NOT is_main) AS chats`;
            reached.push(`${name}: ${found?.agents} agent, ${found?.chats} chats`);
            await end(tx);
          },
        };
        await expect(convert([...AGENT_CHANGEOVER_STEPS.slice(0, position + 1), last])).rejects.toThrow('failed in the step "last"');
        expect(await stored(), `${what} after ${name}`).toEqual(before);
      }
    // Each time the steps before had done their work in the transaction. Only the last one deletes, here the two chats of David.
    expect([...new Set(reached)]).toEqual([
      "default agents: 1 agent, 4 chats",
      "message drafts: 1 agent, 4 chats",
      "memories: 1 agent, 4 chats",
      "chats: 1 agent, 2 chats",
    ]);
    expect(reached).toHaveLength(8);
    expect((await convert()).at(-1)).toContain("threads 2, removed with their person 2");
  });

  test("a second start changes nothing, and nobody hears of the conversion", async () => {
    const [anna, david] = [await agents.addPerson("Anna"), await agents.addPerson("David")];
    for (const person of [anna, david]) await fillOldChat(await addOldChat({ person }), person, await addOldChat({ person }));
    await removePerson(david);
    const news = async () => (await sql`SELECT 1 FROM events.outbox WHERE payload::text LIKE '%"ai.%'`).length;
    const before = await news();
    await convert();
    expect(await news()).toBe(before);
    const rows = () => sql`SELECT chat.*, chat.xmin::text FROM ai.conversations chat ORDER BY id`.values();
    const converted = await rows();
    expect(converted.length).toBe(3);
    expect(await convert()).toEqual([]);
    expect(await rows()).toEqual(converted);
    // From now on people hear of a change again.
    await sql`UPDATE ai.conversations SET title = 'New' WHERE NOT is_main`;
    expect(await news()).toBeGreaterThan(before);
  });

  test("it does not read whole tables for every chat that goes away", async () => {
    const size = await fillManyOldChats({ people: 40, chats: 400 });
    try {
      const read = async (tx: SQL) =>
        new Map(
          (
            await tx<{ name: string; rows: number; read: number }[]>`SELECT relid::regclass::text AS name, reltuples::float8 AS rows,
              seq_tup_read::float8 AS read FROM pg_stat_xact_user_tables JOIN pg_class ON pg_class.oid = relid`
          ).map((table) => [table.name, table]),
        );
      let before = new Map<string, { read: number }>();
      let times: [table: string, times: number][] = [];
      const measured = [
        {
          name: "before",
          run: async (tx: SQL) => {
            before = await read(tx);
          },
        },
        chatsStep,
        {
          name: "after",
          run: async (tx: SQL) => {
            // PostgreSQL rightly reads a small table instead of its index.
            const large = [...(await read(tx)).values()].filter(({ rows }) => rows >= 1000);
            times = large.map((table) => [table.name, Math.round((table.read - (before.get(table.name)?.read ?? 0)) / table.rows)]);
          },
        },
      ];
      const lines = await convert(AGENT_CHANGEOVER_STEPS.flatMap((step) => (step === chatsStep ? measured : [step])));
      expect(lines.at(-2)).toBe(`  ✓ agents: chats, threads ${size.kept}, removed with their person ${size.withoutPerson}`);
      expect(size.withoutPerson).toBe(20);
      expect(times.map(([table]) => table)).toContain("ai.structured_runs");
      // Their 200 messages and 100 responses would lead to a hundred and more.
      expect(times.filter(([, count]) => count > 10)).toEqual([]);
    } finally {
      await sql`DELETE FROM auth.users WHERE uid LIKE 'many-%'`;
    }
  });

  test("an older Core that starts by mistake ends at its first index of the chats and changes nothing", async () => {
    const anna = await agents.addPerson("Anna");
    await fillOldChat(await addOldChat({ person: anna }), anna, await addOldChat({ person: anna }));
    await convert();
    const columns = () =>
      sql`SELECT attname, atttypid::regtype::text, attnotnull FROM pg_attribute
      WHERE attrelid = 'ai.conversations'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`.values();
    const before = { chats: await everythingOfChats(), columns: await columns() };

    // It builds an index only if none has its name. With this name, it would go on and work on chats that it does not know.
    const index = "idx_ai_conversations_active_place";
    expect(await sql`SELECT to_regclass(${`ai.${index}`}) AS index`.values()).toEqual([[null]]);
    // The statement of cloud-v0.101.0 to cloud-v0.103.0.
    const older = sql.unsafe(`CREATE UNIQUE INDEX IF NOT EXISTS ${index} ON ai.conversations
      (created_by_user_id, place_type, place_id) WHERE archived_at IS NULL AND place_type IS NOT NULL`);
    await expect(older.execute()).rejects.toMatchObject({ errno: "42703" });

    expect({ chats: await everythingOfChats(), columns: await columns() }).toEqual(before);
    expect(await convert()).toEqual([]);
  });
});
