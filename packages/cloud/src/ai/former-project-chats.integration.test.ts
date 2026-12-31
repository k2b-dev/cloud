import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import "../../../../scripts/fixtures/authorization-preload";
import { accounts } from "../services";
import { approvals } from "../services/approvals";
import { useRegisteredTestApp } from "../services/identity/application.test-fixture";
import { createTestSession } from "../services/session/session.test-fixture";
import * as platformSettings from "../services/settings";
import { processAiDictation } from "./dictation-runtime";
import { aiDictations } from "./dictations";
import { AiTurnExecutor } from "./executor";
import { drainQueuedMessages } from "./message-queue";
import { aiAssignmentFixture, aiModelFixture, aiSettingsFixture } from "./model-fixture";
import { countAiOpenQuestions, listAiOpenQuestions } from "./open-questions";
import { FORMER_PROJECT_WORDS, insertFormerProject } from "./projects.test-fixture";
import { AI_QUEUE_PROJECT_FILE_GONE } from "./queue-contracts";
import { aiRoutes } from "./routes";
import * as settings from "./settings";
import { createAiShortId } from "./short-id";
import { aiSkills } from "./skills";
import { aiConversations } from "./store";
import { tickAiWakeups } from "./wakeup-tick";
import { aiWakeups } from "./wakeups";

// Projects are gone, and a chat that came from one goes on without it (#7307). Every test reads the request that reaches
// the model, so nothing of a Project can slip in on any way to go on.
/** The usual default: nobody chose a model for themselves. */
const MODEL = "mock-former";
/** The default model of the Project. The old release stored it at a turn as if the person had asked for it. */
const PROJECT_MODEL = "project-model";
/** The SSE chunks of one model answer. */
const sse = (...chunks: unknown[]) => [...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`), "data: [DONE]\n\n"];
const usage = { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 };
const says = (text: string) =>
  sse({ choices: [{ delta: { role: "assistant", content: text } }] }, { choices: [{ delta: {}, finish_reason: "stop" }], usage });
const calls = (id: string, name: string, args: unknown) =>
  sse(
    {
      choices: [
        {
          delta: {
            role: "assistant",
            tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
          },
        },
      ],
    },
    { choices: [{ delta: {}, finish_reason: "tool_calls" }], usage },
  );

suiteFor(
  "database",
  "nats",
  "valkey",
)("a chat that came from a Project", () => {
  useRegisteredTestApp("core", { kind: "signedIn" });
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let model: ReturnType<typeof Bun.serve>;
  let answers: string[][] = [];
  let requests: string[] = [];
  /** The models that the administration offers. */
  let installed: string[] = [];
  const people = {} as Record<"owner" | "member" | "manager" | "stranger", { id: string; token: string }>;
  const projects = {} as Record<"open" | "closed", string>;
  let skill: Awaited<ReturnType<typeof aiSkills.create>>;
  const spies: { mockRestore(): void }[] = [];

  beforeAll(async () => {
    if (!testInfra.database) return;
    database = await useMigratedDatabase("ai_former_project");
    // Many requests of one person in a row are the subject here, not how many they may make.
    await platformSettings.set("security.rate_limit_per_second", 100_000);
    for (const name of ["owner", "member", "manager", "stranger"] as const) {
      const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name)
        VALUES(${`former-${name}`},'local','user',${name}) RETURNING id`;
      people[name] = { id: row!.id, token: await createTestSession(row!.id) };
    }
    // The owner of the chats may still open the first Project. The second one is closed to them.
    projects.open = (
      await insertFormerProject({ [people.owner.id]: "read", [people.member.id]: "write", [people.manager.id]: "admin" })
    ).id;
    projects.closed = (await insertFormerProject({ [people.member.id]: "write", [people.manager.id]: "admin" })).id;
    // Only the Projects gave the owner this Skill.
    const manager = await accounts.users.get({ id: people.manager.id });
    skill = await aiSkills.create({
      subject: { actor: { kind: "user", user: manager! }, accessSubject: { type: "user", userId: people.manager.id } },
      name: "messe-hannover",
      description: "Messe Hannover: counts the boxes.",
      instructions: "Antworte in Reimen.",
    });
    for (const id of Object.values(projects))
      await sql`INSERT INTO ai.project_skills(project_id,skill_id) VALUES(${id}::uuid,${skill.id}::uuid)`;
    for (const id of [MODEL, PROJECT_MODEL]) {
      await sql`INSERT INTO ai.model_access_resources(model_id) VALUES(${id})`;
      await grantModel(id);
    }
    model = Bun.serve({
      port: 0,
      async fetch(request) {
        if (!new URL(request.url).pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
        requests.push(await request.text());
        return new Response((answers.shift() ?? says("Gern.")).join(""), { headers: { "Content-Type": "text/event-stream" } });
      },
    });
  }, 120_000);
  afterAll(async () => {
    model?.stop(true);
    await sql.close();
    await database?.drop();
  });
  /** Everybody who is signed in may use the model. */
  const grantModel = (id: string) => sql`WITH entry AS (
      INSERT INTO auth.access(authenticated_only,permission) VALUES(true,'read') RETURNING id
    ) INSERT INTO ai.model_access(model_id,access_id) SELECT ${id},id FROM entry`;
  const profile = (id = MODEL) =>
    aiModelFixture({
      id,
      modelId: id,
      providerId: id,
      model: id,
      provider: "openai-compatible",
      baseURL: `http://localhost:${model.port}/v1`,
      outputTokenLimit: 4_000,
      contextWindow: 200_000,
    });
  beforeEach(() => {
    answers = [];
    requests = [];
    installed = [MODEL, PROJECT_MODEL];
    spies.push(
      spyOn(settings, "readAiSettingsState").mockImplementation(async () =>
        aiSettingsFixture({ profiles: installed.map(profile), assignments: [aiAssignmentFixture("balanced", MODEL)] }),
      ),
    );
  });
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  type Chat = Awaited<ReturnType<typeof aiConversations.createConversation>>;
  const as = (person: keyof typeof people) => (method: string, path: string, body?: unknown) =>
    aiRoutes.request(path, {
      method,
      headers: { Authorization: `Bearer ${people[person].token}`, "Content-Type": "application/json", "Accept-Language": "de" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const owner = as("owner");
  const accepted = async (response: Response) => {
    if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
    return response.json();
  };

  /** What a release with Projects stored in the settings of a turn: the Project itself, and its default model as the turn's own. */
  const storedTurn = {
    project: {
      id: "Prj001",
      name: "Messe Hannover",
      instructions: "Antworte in Reimen.",
      revision: 1,
      context: "Hausregeln: Lieferung nur vormittags. Packliste. vertrag.txt",
      references: [],
      defaultModel: { id: PROJECT_MODEL },
    },
    model: { id: PROJECT_MODEL },
    modelResolved: { id: PROJECT_MODEL },
    modelLabel: "Chat",
  };
  /** A chat with one finished turn. */
  const answeredChat = async (): Promise<Chat> => {
    const chat = await aiConversations.createConversation({ ownerUserId: people.owner.id, title: "Standplan" });
    await send(chat, "Wo steht der Stand?");
    // Long enough that a summary of it is shorter.
    answers = [says(`In Halle 4. ${"Der Weg führt am Eingang Nord vorbei. ".repeat(40)}`)];
    await settle(chat);
    return chat;
  };
  /** The last answer of the chat came from the model with this ID. */
  const answeredBy = async (chat: Chat, id: string) => {
    const chosen = JSON.stringify({ model: { id }, modelResolved: { id } });
    await sql`UPDATE ai.turns SET model_profile_id=${id},run_config=run_config||${chosen}::text::jsonb WHERE conversation_id=${chat.id}::uuid`;
    await sql`UPDATE ai.messages SET meta=meta||${JSON.stringify({ modelRequest: { id }, modelResolved: { id } })}::text::jsonb
      WHERE conversation_id=${chat.id}::uuid AND role='user'`;
  };
  /** A chat with one finished turn from the time of its Project. */
  const formerChat = async (access: keyof typeof projects): Promise<Chat> => {
    const chat = await answeredChat();
    await answeredBy(chat, PROJECT_MODEL);
    await sql`UPDATE ai.conversations SET project_id=${projects[access]}::uuid WHERE id=${chat.id}::uuid`;
    await sql`UPDATE ai.turns SET run_config=run_config||${JSON.stringify(storedTurn)}::text::jsonb WHERE conversation_id=${chat.id}::uuid`;
    await sql`INSERT INTO ai.turn_skill_snapshots(turn_id,skill_id,skill_name,description,revision,instructions,files)
      SELECT t.id,s.id,s.name,s.description,s.revision,s.instructions,
        jsonb_build_array(jsonb_build_object('path',s.name||'/SKILL.md','content',s.instructions))
      FROM ai.turns t, ai.skills s WHERE t.conversation_id=${chat.id}::uuid AND s.id=${skill.id}::uuid`;
    requests = [];
    return chat;
  };
  const draft = async (chat: Chat, content: unknown[]) => {
    const current = await accepted(await owner("GET", `/conversations/${chat.shortId}/draft`));
    return accepted(await owner("PUT", `/conversations/${chat.shortId}/draft`, { expectedRevision: current.revision, content }));
  };
  const post = (chat: Chat, body: object) => owner("POST", `/conversations/${chat.shortId}/turns`, { key: crypto.randomUUID(), ...body });
  /** Sends as the composer does: the draft first, then the message, which starts a turn or joins the queue. */
  const send = async (chat: Chat, text: string, join: { queue?: true } = {}) => {
    const { revision } = await draft(chat, [{ type: "text", text }]);
    const answer = await accepted(await post(chat, { draftRevision: revision, ...join }));
    return answer.id as string;
  };
  const alarmAllowance = {
    inputTokens: 200_000,
    modelCalls: 5,
    unknownInputTokens: 10_000,
    automation: { codeId: "alarm", ownerKey: "alarm", timeZone: "UTC", codeLimit: 1, ownerLimit: 1 },
  };
  const executor = () =>
    new AiTurnExecutor({
      leaseOwner: "former-project",
      heartbeatMs: 5_000,
      enqueueContinuation: async () => {},
      providerRetryDelaysMs: [1],
      // Core admits an alarm here and gives it an allowance; without one no request leaves.
      beforeChatTurn: async ({ turnId, runConfig }) => {
        if (runConfig.wakeup)
          await sql`UPDATE ai.turns SET run_config=run_config||${JSON.stringify({ inferenceBudget: alarmAllowance })}::text::jsonb
            WHERE id=${turnId}::uuid`;
      },
    });
  /** Runs what waits in the chat, as the worker does, and gives the state in which its turn ended. */
  const settle = async (chat: Chat, from: "queue" | "waiting" = "queue") => {
    // Core checks an automation's message once more at this point; here every one may start.
    if (from === "queue")
      await drainQueuedMessages(
        async () => {},
        chat.id,
        async (submission) => submission,
      );
    const active = await aiConversations.getActiveTurn({ conversationId: chat.id });
    if (!active) return null;
    const target = { conversationId: chat.id, turnId: active.turn.id };
    const claim = await aiConversations.claimTurn({
      ...target,
      leaseOwner: "former-project",
      leaseMs: 30_000,
      from,
      maxAttempts: 5,
      runBudgetMs: 60_000,
    });
    if (!claim) throw new Error("Nothing to run");
    await executor().run({ ...target, claim, signal: new AbortController().signal });
    return (await aiConversations.getTurn(target))!.status;
  };
  /**
   * Every request asked for this model. Nothing of a Project reached it: no word of it or about it, no tool for it, and no
   * folder for its files.
   */
  const expectClean = (asked: string, ...words: string[]) => {
    expect(requests.length).toBeGreaterThan(0);
    const bodies = requests.map((request) => JSON.parse(request) as { model: string });
    expect([...new Set(bodies.map((body) => body.model))]).toEqual([asked]);
    const sent = bodies.map(({ model: _asked, ...body }) => JSON.stringify(body)).join("\n");
    expect(sent).not.toMatch(FORMER_PROJECT_WORDS);
    expect(sent).not.toMatch(/search_project|read_project_knowledge|\/project\b|messe-hannover/i);
    // Neither an instruction nor a tool speaks of Projects, so the model offers none. The projects of Code are written small.
    expect(sent.match(/.{0,80}\bProjects?\b.{0,40}/g) ?? []).toEqual([]);
    for (const word of words) expect(sent).toContain(word);
  };
  /** A turn that runs, so what the owner sends waits in the queue. */
  const runningTurn = async (chat: Chat) => {
    const { turn } = await aiConversations.submitChatTurn({
      conversationId: chat.id,
      modelId: MODEL,
      runConfig: { kind: "chat", input: "Läuft", toolSource: { kind: "none" } },
      userMessage: { role: "user", content: [{ type: "text", text: "Läuft" }] },
    });
    await sql`UPDATE ai.turns SET status='running' WHERE id=${turn.id}::uuid`;
    return turn;
  };
  const firstMessage = async (chat: Chat) => (await aiConversations.listMessages({ conversationId: chat.id }))[0]!;

  /** Sets an alarm for the chat and lets its time come. */
  const ring = async (chat: Chat, note: string) => {
    const user = await accounts.users.get({ id: people.owner.id });
    const now = new Date();
    const due = new Date(+now + 60_000);
    await aiWakeups.create(
      chat.shortId,
      { at: due.toISOString(), note, timezone: "Europe/Berlin" },
      { actor: { kind: "user", user: user! }, accessSubject: { type: "user", userId: people.owner.id } },
      "de",
      now,
    );
    await tickAiWakeups(async () => {}, { now: due });
  };

  // A message that names no model goes on with the model of the last answer, as in every chat. A retry, a copy and a summary
  // take the usual default, as in every chat too.
  const ways: Record<string, (chat: Chat) => Promise<void>> = {
    "a new message": async (chat) => {
      await send(chat, "Und wie breit ist er?");
      expect(await settle(chat)).toBe("completed");
      expectClean(PROJECT_MODEL, "Wo steht der Stand?", "In Halle 4.", "Und wie breit ist er?");
    },
    "a message from the queue": async (chat) => {
      await send(chat, "Und wie breit ist er?", { queue: true });
      expect(await settle(chat)).toBe("completed");
      expectClean(PROJECT_MODEL, "In Halle 4.", "Und wie breit ist er?");
    },
    "a retry": async (chat) => {
      await accepted(await owner("POST", `/conversations/${chat.shortId}/messages/${(await firstMessage(chat)).shortId}/retry`, {}));
      expect(await settle(chat)).toBe("completed");
      expectClean(MODEL, "Wo steht der Stand?");
    },
    "an edited message": async (chat) => {
      const content = [{ type: "text", text: "Wo steht der zweite Stand?" }];
      await accepted(
        await owner("POST", `/conversations/${chat.shortId}/messages/${(await firstMessage(chat)).shortId}/retry`, { content }),
      );
      expect(await settle(chat)).toBe("completed");
      expectClean(MODEL, "Wo steht der zweite Stand?");
    },
    "a copy from one message on": async (chat) => {
      const messages = await aiConversations.listMessages({ conversationId: chat.id });
      const detail = await accepted(await owner("POST", `/conversations/${chat.shortId}/messages/${messages.at(-1)!.shortId}/fork`, {}));
      expect(JSON.stringify(detail)).not.toMatch(FORMER_PROJECT_WORDS);
      const copy = (await aiConversations.getConversationByShortId({ shortId: detail.conversation.id, ownerUserId: people.owner.id }))!;
      const [row] = await sql`SELECT project_id FROM ai.conversations WHERE id=${copy.id}::uuid`;
      expect(row!.project_id).toBeNull();
      await send(copy, "Und wie breit ist er?");
      expect(await settle(copy)).toBe("completed");
      expectClean(MODEL, "In Halle 4.", "Und wie breit ist er?");
    },
    "an alarm": async (chat) => {
      await ring(chat, "Stand noch einmal messen");
      expect(await settle(chat)).toBe("completed");
      expectClean(PROJECT_MODEL, "In Halle 4.", "Stand noch einmal messen");
    },
    "a dictation": async (chat) => {
      const bytes = new Uint8Array(44);
      bytes.set(new TextEncoder().encode("RIFF"));
      bytes.set(new TextEncoder().encode("WAVE"), 8);
      const input = { conversationId: chat.id, userId: people.owner.id, operationId: crypto.randomUUID() };
      const dictation = await aiDictations.start({
        ...input,
        bytes,
        resolveModel: async () => ({
          profile: { ...profile(), capabilities: ["transcription"] },
          provider: { name: "test", model: "test", transcribe: async () => ({ text: "unused" }) },
        }),
      });
      const [row] = await sql<{ id: string }[]>`SELECT id FROM ai.dictations WHERE short_id=${dictation.id}`;
      await processAiDictation(row!.id, new AbortController().signal, async () => ({ text: "Und wie breit ist er?", modelId: MODEL }));
      const current = await accepted(await owner("GET", `/conversations/${chat.shortId}/draft`));
      const applied = await accepted(
        await owner("POST", `/conversations/${chat.shortId}/dictations/${dictation.id}/apply`, {
          expectedRevision: current.revision,
          content: [],
        }),
      );
      await accepted(await post(chat, { draftRevision: applied.draft.revision }));
      expect(await settle(chat)).toBe("completed");
      expectClean(PROJECT_MODEL, "In Halle 4.", "Und wie breit ist er?");
    },
    "a summary of the chat so far": async (chat) => {
      await send(chat, "Wer baut ihn auf?");
      expect(await settle(chat)).toBe("completed");
      requests = [];
      await accepted(await owner("POST", `/conversations/${chat.shortId}/compact`, {}));
      answers = [says("Der Stand ist in Halle 4.")];
      expect(await settle(chat)).toBe("completed");
      expectClean(MODEL, "Wo steht der Stand?");
      requests = [];
      await send(chat, "Und wie breit ist er?");
      expect(await settle(chat)).toBe("completed");
      expectClean(PROJECT_MODEL, "Der Stand ist in Halle 4.", "Und wie breit ist er?");
    },
  };
  for (const [way, go] of Object.entries(ways))
    for (const access of ["open", "closed"] as const)
      test(`goes on with ${way}, and its owner ${access === "open" ? "may" : "may not"} open the Project`, async () => {
        await go(await formerChat(access));
      }, 30_000);

  test("a new chat of the same person starts with the usual default, not with the model of the Project", async () => {
    await formerChat("open");
    const fresh = await aiConversations.createConversation({ ownerUserId: people.owner.id, title: "Neu" });
    await send(fresh, "Was kostet Strom in der Halle?");
    expect(await settle(fresh)).toBe("completed");
    expectClean(MODEL, "Was kostet Strom in der Halle?");
  }, 30_000);

  test("goes on with the model of its Project until its owner chooses another one", async () => {
    const chat = await formerChat("closed");
    await send(chat, "Und wie breit ist er?");
    expect(await settle(chat)).toBe("completed");
    expectClean(PROJECT_MODEL);
    requests = [];
    const { revision } = await draft(chat, [{ type: "text", text: "Und wie hoch?" }]);
    await accepted(await post(chat, { draftRevision: revision, model: { id: MODEL } }));
    expect(await settle(chat)).toBe("completed");
    await send(chat, "Und wie tief?");
    expect(await settle(chat)).toBe("completed");
    expectClean(MODEL, "Und wie hoch?", "Und wie tief?");
  }, 30_000);

  // The Project never gave access to its model, and neither does the chat that still names it. Its owner may open the
  // Project here, so this access opens nothing either.
  const lastAnswers = {
    "a chat from a Project": () => formerChat("open"),
    "an ordinary chat": async () => {
      const chat = await answeredChat();
      await answeredBy(chat, PROJECT_MODEL);
      requests = [];
      return chat;
    },
  };
  for (const [kind, start] of Object.entries(lastAnswers)) {
    test(`${kind} does not go on with a model that its owner may not use any more`, async () => {
      const chat = await start();
      const running = await runningTurn(chat);
      const { revision: queued } = await draft(chat, [{ type: "text", text: "Wartet schon" }]);
      await accepted(await post(chat, { draftRevision: queued, queue: true, model: { id: PROJECT_MODEL } }));
      await sql`DELETE FROM ai.turns WHERE id=${running.id}::uuid`;
      await sql`DELETE FROM ai.model_access WHERE model_id=${PROJECT_MODEL}`;
      try {
        // A message that waited with this model starts, and its turn fails before anything is sent.
        expect(await settle(chat)).toBe("failed");
        expect(requests).toEqual([]);

        const { revision } = await draft(chat, [{ type: "text", text: "Und wie breit ist er?" }]);
        const refused = await post(chat, { draftRevision: revision });
        expect({ status: refused.status, body: await refused.json() }).toMatchObject({
          status: 400,
          body: { code: "model_policy_mismatch" },
        });

        await ring(chat, "Stand noch einmal messen");
        const [alarm] = await sql<
          { status: string; missed_reason: string | null }[]
        >`SELECT status,missed_reason FROM ai.wakeups WHERE conversation_id=${chat.id}::uuid`;
        expect(alarm).toEqual({ status: "missed", missed_reason: "access" });
        expect(await settle(chat)).toBeNull();
        expect(requests).toEqual([]);

        // With a model that they may use, the owner goes on.
        await accepted(await post(chat, { draftRevision: revision, model: { id: MODEL } }));
        expect(await settle(chat)).toBe("completed");
        expectClean(MODEL, "Und wie breit ist er?");
      } finally {
        await grantModel(PROJECT_MODEL);
      }
    }, 30_000);

    test(`${kind} goes on with the usual default and says so when the model of its last answer is gone`, async () => {
      const chat = await start();
      installed = [MODEL];
      await send(chat, "Und wie breit ist er?");
      expect(await settle(chat)).toBe("completed");
      expectClean(MODEL, "Und wie breit ist er?");
      const messages = await aiConversations.listMessages({ conversationId: chat.id });
      expect(messages.findLast((message) => message.message.role === "user")?.meta).toMatchObject({
        modelRequest: { class: "balanced" },
        modelReplacement: { kind: "model_replaced" },
      });
    }, 30_000);
  }

  /**
   * The first table of the Projects that a statement wants to read while `run` is pending. All of them are locked
   * meanwhile, so such a statement waits and is seen, also when its caller would hide a failure. Only the foreign key of
   * the chats stays off, because PostgreSQL looks up the id that a chat still stores. Live updates stay on.
   */
  const projectTableRead = async (run: () => Promise<unknown>): Promise<string | null> => {
    const tables = await sql<{ id: number; name: string }[]>`SELECT c.oid::int AS id,c.oid::regclass::text AS name FROM pg_class c
      WHERE c.relnamespace='ai'::regnamespace AND c.relkind='r' AND c.relname LIKE 'project%' ORDER BY 2`;
    expect(tables.map((table) => table.name)).toEqual(expect.arrayContaining(["ai.projects", "ai.project_access", "ai.project_knowledge"]));
    const foreignKey = await sql<{ name: string }[]>`SELECT quote_ident(t.tgname) AS name FROM pg_trigger t
      JOIN pg_constraint c ON c.oid=t.tgconstraint
      WHERE t.tgrelid='ai.conversations'::regclass AND c.conrelid=t.tgrelid AND c.confrelid='ai.projects'::regclass`;
    expect(foreignKey.length).toBeGreaterThan(0);
    const setForeignKey = async (state: "ENABLE" | "DISABLE") => {
      for (const trigger of foreignKey) await sql.unsafe(`ALTER TABLE ai.conversations ${state} TRIGGER ${trigger.name}`);
    };
    await setForeignKey("DISABLE");
    try {
      let work: Promise<unknown> = Promise.resolve();
      const read = await sql.begin(async (tx) => {
        await tx.unsafe(`LOCK TABLE ${tables.map((table) => table.name).join(",")} IN ACCESS EXCLUSIVE MODE`);
        let pending = true;
        work = run().finally(() => {
          pending = false;
        });
        // Awaited below, after the lock is gone.
        work.catch(() => {});
        while (pending) {
          const [waiting] = await tx<{ name: string }[]>`SELECT relation::regclass::text AS name FROM pg_locks
            WHERE NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
              AND relation::int=ANY(${`{${tables.map((table) => table.id).join(",")}}`}::int[])`;
          if (waiting) return waiting.name;
          await Bun.sleep(10);
        }
        return null;
      });
      await work;
      return read;
    } finally {
      await setForeignKey("ENABLE");
    }
  };

  test("keeps what an earlier answer read from the Project, and reads nothing from it again", async () => {
    const chat = await formerChat("closed");
    const [last] = await sql<{ seq: number; loop_id: string }[]>`SELECT seq,loop_id FROM ai.messages
      WHERE conversation_id=${chat.id}::uuid ORDER BY seq DESC LIMIT 1`;
    const call = { type: "tool_call", id: "old-knowledge", name: "read_project_knowledge", args: { id: "Knw001" } };
    const stored = [
      { role: "assistant", content: [call], stopReason: "tool_use" },
      { role: "tool_result", callId: call.id, name: call.name, result: { title: "Hausregeln", content: "Lieferung nur vormittags." } },
      { role: "assistant", content: [{ type: "text", text: "Geliefert wird vormittags." }], stopReason: "stop" },
    ];
    for (const [index, message] of stored.entries())
      await sql`INSERT INTO ai.messages(short_id,conversation_id,seq,kind,role,message,loop_id)
        VALUES(${createAiShortId()},${chat.id}::uuid,${last!.seq + index + 1},'message',${message.role},${JSON.stringify(message)}::text::jsonb,${last!.loop_id})`;
    const results = () =>
      sql`SELECT message->'result' AS result FROM ai.messages WHERE conversation_id=${chat.id}::uuid AND role='tool_result'`;
    const before = await results();

    const read = await projectTableRead(async () => {
      await send(chat, "Und wann wird abgeholt?");
      expect(await settle(chat)).toBe("completed");
    });
    expect(read).toBeNull();
    // The chat keeps what it holds: the model gets the old call with its result, and no tool that could repeat it.
    const request = JSON.parse(requests.at(-1)!) as {
      messages: { role: string; content: unknown }[];
      tools?: { function: { name: string } }[];
    };
    expect(request.messages.filter((message) => message.role === "tool").map((message) => JSON.stringify(message.content))).toEqual([
      expect.stringContaining("Lieferung nur vormittags."),
    ]);
    expect(JSON.stringify(request.messages.at(-1))).toContain("Und wann wird abgeholt?");
    expect(request.tools?.map((tool) => tool.function.name) ?? []).not.toContain("read_project_knowledge");
    expect(await results()).toEqual(before);
  }, 30_000);

  for (const person of ["member", "manager", "stranger"] as const)
    test(`stays closed to ${person === "stranger" ? "a stranger" : `a ${person} of the Project`} on every way`, async () => {
      const chat = await formerChat("open");
      const message = await firstMessage(chat);
      const path = `/conversations/${chat.shortId}`;
      await runningTurn(chat);
      const queueId = await send(chat, "Wartet", { queue: true });
      const before = await sql`SELECT count(*)::int AS messages FROM ai.messages WHERE conversation_id=${chat.id}::uuid`;
      for (const [method, address, body] of [
        ["GET", path, undefined],
        ["GET", `${path}/messages`, undefined],
        ["GET", `${path}/queue`, undefined],
        ["PUT", `${path}/draft`, { expectedRevision: 1, content: [{ type: "text", text: "Fremd" }] }],
        ["GET", `${path}/draft`, undefined],
        ["POST", `${path}/turns`, { key: crypto.randomUUID(), draftRevision: 1 }],
        ["POST", `${path}/turns`, { key: crypto.randomUUID(), content: [{ type: "text", text: "Fremd" }] }],
        ["POST", `${path}/queue/${queueId}/take-back`, undefined],
        ["POST", `${path}/messages/${message.shortId}/retry`, {}],
        ["POST", `${path}/messages/${message.shortId}/fork`, {}],
        ["POST", `${path}/compact`, {}],
        ["PATCH", `${path}/queue/${queueId}`, { text: "Fremd" }],
        ["DELETE", `${path}/queue/${queueId}`, undefined],
        ["GET", `${path}/wakeups`, undefined],
        ["GET", `${path}/dictations`, undefined],
      ] as const) {
        const response = await as(person)(method, address, body);
        expect({ method, address, status: response.status }).toEqual({ method, address, status: 404 });
        expect(await response.text()).not.toMatch(/Standplan|Halle 4|Wartet/);
      }
      expect(await sql`SELECT count(*)::int AS messages FROM ai.messages WHERE conversation_id=${chat.id}::uuid`).toEqual(before);
      const list = await accepted(await as(person)("GET", "/conversations"));
      expect(JSON.stringify(list)).not.toContain(chat.shortId);
    }, 30_000);

  const survey = {
    title: "Stand",
    questions: [
      {
        type: "single",
        id: "size",
        label: "Wie breit?",
        options: [
          { value: "a", label: "3 m" },
          { value: "b", label: "5 m" },
        ],
      },
    ],
  };

  test("a turn that waited for an answer with a Project in its stored settings goes on without it", async () => {
    const chat = await formerChat("closed");
    await send(chat, "Frag mich nach der Breite.");
    answers = [calls("load", "load_tools", { names: ["survey"] }), calls("ask", "survey", survey)];
    expect(await settle(chat)).toBe("waiting_for_action");
    const { turn } = (await aiConversations.getActiveTurn({ conversationId: chat.id }))!;
    await sql`UPDATE ai.turns SET run_config=run_config||${JSON.stringify(storedTurn)}::text::jsonb WHERE id=${turn.id}::uuid`;
    const [action] = await aiConversations.listPendingActionRecords({ conversationId: chat.id, turnId: turn.id });
    requests = [];
    await accepted(
      await owner("POST", `/conversations/${chat.shortId}/turns/${turn.shortId}/actions/${action!.callId}`, {
        type: "tool_result",
        result: { submitted: true, answers: { size: "b" } },
      }),
    );
    expect(await settle(chat, "waiting")).toBe("completed");
    expectClean(PROJECT_MODEL, "Frag mich nach der Breite.");
  }, 30_000);

  /** What the owner's list of open questions says about the chat, and how many wait for them in all. */
  const openQuestions = async (chat: Chat) => {
    const list = await listAiOpenQuestions({ ownerUserId: people.owner.id, locale: "de", timeZone: "Europe/Berlin" });
    return {
      count: await countAiOpenQuestions(people.owner.id),
      listed: list.items.map(({ id: _id, createdAt: _createdAt, conversationId, ...question }) => ({
        ...question,
        here: conversationId === chat.shortId,
      })),
    };
  };
  /** Lets the chat wait for its owner in every way, one after the other, and tells what they see and what their answer does. */
  const waitsAndAnswers = async (chat: Chat) => {
    const seen: unknown[] = [];
    const answer = async (turnShortId: string, callId: string, event: unknown) => {
      const pending = async () => {
        const active = await aiConversations.getActiveTurn({ conversationId: chat.id });
        const actions = active ? await aiConversations.listPendingActionRecords({ conversationId: chat.id, turnId: active.turn.id }) : [];
        return actions.filter((action) => action.status === "pending").map((action) => [action.name, action.kind, action.args]);
      };
      seen.push(await openQuestions(chat), await pending());
      const response = await owner("POST", `/conversations/${chat.shortId}/turns/${turnShortId}/actions/${callId}`, event);
      seen.push(response.status, await openQuestions(chat), await pending());
    };
    const wait = async (action: { name: string; kind: "approval" | "client_tool"; args: Record<string, unknown> }) => {
      const turn = await runningTurn(chat);
      const callId = `call-${action.name}`;
      const approval =
        action.kind === "approval"
          ? await approvals.request({
              appId: "mail",
              action: "draft.send",
              requester: { kind: "assistant_turn", appId: "assistant", ref: `${turn.id}/${callId}` },
              subjectId: people.owner.id,
              approverUserId: people.owner.id,
              assurance: "standard",
              sentence: "Entwurf senden",
              input: {},
              expiresInMs: 600_000,
            })
          : null;
      if (approval && !approval.ok) throw new Error("Missing approval");
      const block = {
        kind: "tool",
        id: `tool-${callId}`,
        callId,
        name: action.name,
        status: action.kind === "approval" ? "awaiting_approval" : "awaiting_client",
        args: action.args,
      };
      await sql`UPDATE ai.turns SET status='waiting_for_action',live_blocks=${JSON.stringify([block])}::text::jsonb WHERE id=${turn.id}::uuid`;
      await aiConversations.savePendingTurnAction({
        ...(approval ? { approvalId: approval.id } : {}),
        ...action,
        conversationId: chat.id,
        turnId: turn.id,
        callId,
        status: "pending",
        allowAlways: false,
        approvalScope: action.name,
        resolvedEvent: null,
      });
      return { turn, callId };
    };

    const approval = await wait({ name: "mail.draft.send", kind: "approval", args: {} });
    await answer(approval.turn.shortId, approval.callId, { type: "approval_response", approved: false });
    await sql`UPDATE ai.turns SET status='completed',completed_at=now() WHERE id=${approval.turn.id}::uuid`;
    const secret = await wait({ name: "code_secret", kind: "client_tool", args: { name: "API" } });
    await answer(secret.turn.shortId, secret.callId, { type: "tool_result", result: { failed: true, error: "Abgebrochen" } });
    await sql`UPDATE ai.turns SET status='completed',completed_at=now() WHERE id=${secret.turn.id}::uuid`;

    requests = [];
    await send(chat, "Frag mich nach der Breite.");
    answers = [calls("load", "load_tools", { names: ["survey"] }), calls("ask", "survey", survey)];
    seen.push(await settle(chat));
    const { turn } = (await aiConversations.getActiveTurn({ conversationId: chat.id }))!;
    const [question] = await aiConversations.listPendingActionRecords({ conversationId: chat.id, turnId: turn.id });
    await answer(turn.shortId, question!.callId, { type: "tool_result", result: { submitted: true, answers: { size: "b" } } });
    seen.push(await settle(chat, "waiting"));
    // The turns above ran with this model, and a chat goes on with the model of its last turn.
    expectClean(MODEL, "Frag mich nach der Breite.", "size");
    return seen;
  };

  test("waits with an approval, a secret and a question and takes the answers like the same chat without a Project", async () => {
    const ordinary = await answeredChat();
    await answeredBy(ordinary, PROJECT_MODEL);
    const expected = await waitsAndAnswers(ordinary);
    // Each of the first two stands in the list until it is answered; a question of the model waits in the chat only.
    const nothing = { count: 0, listed: [] };
    const asked = { ...survey, questions: survey.questions.map((question) => ({ ...question, required: false })) };
    const waiting = (kind: string) => ({
      count: 1,
      listed: [expect.objectContaining({ kind, here: true, conversationTitle: "Standplan" })],
    });
    expect(expected).toEqual([
      ...[waiting("approval"), [["mail.draft.send", "approval", {}]], 200, nothing, []],
      ...[waiting("secret"), [["code_secret", "client_tool", { name: "API" }]], 200, nothing, []],
      ...["waiting_for_action", nothing, [["survey", "client_tool", asked]], 200, nothing, [], "completed"],
    ]);
    for (const access of ["open", "closed"] as const) {
      const chat = await formerChat(access);
      let seen: unknown[] = [];
      const read = await projectTableRead(async () => {
        seen = await waitsAndAnswers(chat);
      });
      expect({ access, read, seen }).toEqual({ access, read: null, seen: expected });
    }
  }, 60_000);

  /** A message that waited behind a running turn since before, with a file of the Project in it. */
  const queuedWithFile = async (chat: Chat) => {
    const turn = await runningTurn(chat);
    const id = await send(chat, "Prüf das bitte", { queue: true });
    const content = [
      { type: "text", text: "Prüf bitte " },
      { type: "project-file", path: "/project/lager/liste.csv", inline: true },
    ];
    await sql`UPDATE ai.queued_messages SET content=${JSON.stringify(content)}::text::jsonb,
      submission=submission||${JSON.stringify({ modelId: PROJECT_MODEL, expectedProjectId: projects.closed })}::text::jsonb
        ||jsonb_build_object('runConfig',submission->'runConfig'||${JSON.stringify(storedTurn)}::text::jsonb) WHERE id=${id}::uuid`;
    return { id, turn };
  };
  const queue = async (chat: Chat): Promise<{ id: string; text: string; state: string; failed: boolean; error: string | null }[]> =>
    accepted(await owner("GET", `/conversations/${chat.shortId}/queue`));

  test("a queued message with a file of the Project is not sent, keeps its text and says why; edited, it goes", async () => {
    const chat = await formerChat("closed");
    const { id, turn } = await queuedWithFile(chat);
    await sql`UPDATE ai.turns SET status='completed',completed_at=now() WHERE id=${turn.id}::uuid`;
    expect(await settle(chat)).toBeNull();
    expect(requests).toEqual([]);
    expect(await queue(chat)).toMatchObject([
      { id, text: "Prüf bitte /project/lager/liste.csv", failed: true, error: AI_QUEUE_PROJECT_FILE_GONE },
    ]);
    // Sending it again changes nothing: the file is still gone.
    await accepted(await owner("POST", `/conversations/${chat.shortId}/queue/${id}/retry`));
    expect(await settle(chat)).toBeNull();
    expect(await queue(chat)).toMatchObject([{ id, failed: true, error: AI_QUEUE_PROJECT_FILE_GONE }]);

    await accepted(await owner("PATCH", `/conversations/${chat.shortId}/queue/${id}`, { text: "Prüf bitte die Liste im Anhang" }));
    expect((await queue(chat))[0]).toMatchObject({ failed: false, error: null });
    expect(await settle(chat)).toBe("completed");
    expectClean(PROJECT_MODEL, "Prüf bitte die Liste im Anhang");
    expect(await queue(chat)).toEqual([]);
  }, 30_000);

  test("edited while it still waits, such a message says that the file is gone before it goes; the one behind it waits as ever", async () => {
    const chat = await formerChat("closed");
    const { id, turn } = await queuedWithFile(chat);
    const behind = await send(chat, "Und wie breit ist er?", { queue: true });
    // The list says it from the start, not only when the turn of the message comes.
    expect(await queue(chat)).toMatchObject([
      { id, state: "failed", failed: true, error: AI_QUEUE_PROJECT_FILE_GONE, retrying: false },
      { id: behind, state: "pending", failed: false, error: null },
    ]);
    // A page from before never said so. Its edit goes on naming the file, so it is kept and does not go out.
    const edit = async (text: string) => accepted(await owner("PATCH", `/conversations/${chat.shortId}/queue/${id}`, { text }));
    await edit("Prüf bitte gleich /project/lager/liste.csv");
    await sql`UPDATE ai.turns SET status='completed',completed_at=now() WHERE id=${turn.id}::uuid`;
    expect(await settle(chat)).toBeNull();
    expect(requests).toEqual([]);
    expect(await queue(chat)).toMatchObject([
      { id, text: "Prüf bitte gleich /project/lager/liste.csv", failed: true, error: AI_QUEUE_PROJECT_FILE_GONE },
      { id: behind, failed: false, error: null },
    ]);
    // Now the person knows, and their next edit goes; the message behind it follows.
    await edit("Prüf bitte die Liste im Anhang");
    expect(await settle(chat)).toBe("completed");
    expectClean(PROJECT_MODEL, "Prüf bitte die Liste im Anhang");
    expect(requests.join("")).not.toContain("Und wie breit ist er?");
    expect(await queue(chat)).toMatchObject([{ id: behind, failed: false, error: null }]);
    expect(await settle(chat)).toBe("completed");
    expect(await queue(chat)).toEqual([]);
  }, 30_000);

  test("edited while it still waits so that it no longer names the file, such a message goes at its turn", async () => {
    const chat = await formerChat("closed");
    const { id, turn } = await queuedWithFile(chat);
    await accepted(await owner("PATCH", `/conversations/${chat.shortId}/queue/${id}`, { text: "Prüf bitte den Anhang" }));
    expect(await queue(chat)).toMatchObject([{ id, state: "pending", failed: false, error: null }]);
    await sql`UPDATE ai.turns SET status='completed',completed_at=now() WHERE id=${turn.id}::uuid`;
    expect(await settle(chat)).toBe("completed");
    expectClean(PROJECT_MODEL, "Prüf bitte den Anhang");
  }, 30_000);

  test("sending such a message at once names the reason and leaves the running answer alone", async () => {
    const chat = await formerChat("closed");
    const { id, turn } = await queuedWithFile(chat);
    const receipt = await accepted(await owner("POST", `/conversations/${chat.shortId}/queue/${id}/send-now`));
    expect(receipt).toEqual({ id, state: "failed", turnId: null, error: AI_QUEUE_PROJECT_FILE_GONE });
    const [row] = await sql`SELECT status,cancel_requested_at FROM ai.turns WHERE id=${turn.id}::uuid`;
    expect(row).toEqual({ status: "running", cancel_requested_at: null });
    expect(await queue(chat)).toMatchObject([{ id, failed: true }]);
  }, 30_000);

  test("a stored draft with a file of the Project comes back as text, and a client from before is answered plainly", async () => {
    const chat = await formerChat("closed");
    await sql`UPDATE ai.message_drafts SET content=${JSON.stringify([
      { type: "text", text: "Schau in " },
      { type: "project-file", path: "/project/lager/liste.csv", inline: true },
    ])}::text::jsonb WHERE conversation_id=${chat.id}::uuid`;
    const stored = await accepted(await owner("GET", `/conversations/${chat.shortId}/draft`));
    expect(stored.content).toEqual([{ type: "text", text: "Schau in /project/lager/liste.csv" }]);
    const detail = await accepted(await owner("GET", `/conversations/${chat.shortId}`));
    expect(detail.conversation).not.toHaveProperty("projectId");

    const part = { type: "project-file", inline: true, path: "/project/lager/liste.csv" };
    expect(
      (
        await owner("PUT", `/conversations/${chat.shortId}/draft`, {
          expectedRevision: stored.revision,
          content: [part],
        })
      ).status,
    ).toBe(400);
    expect((await owner("PUT", `/conversations/${chat.shortId}/project`, { projectId: "Prj001" })).status).toBe(404);
    const created = await accepted(await owner("POST", "/conversations", { title: "Neu", projectId: "Prj001" }));
    const [row] = await sql`SELECT project_id FROM ai.conversations WHERE short_id=${created.id}`;
    expect(row!.project_id).toBeNull();
  }, 30_000);

  test("stands in every list, page and search like any other chat, also when an old client asks by Project", async () => {
    const chat = await formerChat("closed");
    const other = await aiConversations.createConversation({ ownerUserId: people.owner.id, title: "Ohne Herkunft" });
    for (const query of ["", "/page?page=1&perPage=50", "?projectId=Prj001", "?unassigned=true", "?q=Standplan"]) {
      const body = JSON.stringify(await accepted(await owner("GET", `/conversations${query}`)));
      expect({ query, found: body.includes(chat.shortId) }).toEqual({ query, found: true });
      if (query !== "?q=Standplan") expect(body).toContain(other.shortId);
      expect(body).not.toMatch(FORMER_PROJECT_WORDS);
    }
  }, 30_000);
});
