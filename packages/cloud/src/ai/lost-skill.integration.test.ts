import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { SQL } from "bun";
import { databaseSuite, testInfra } from "../../../../scripts/fixtures/test-infra";
import * as registry from "../_internal/registry";
import type { User } from "../contracts";
import type { AppRegistryEntry } from "../contracts/registry";
import { sql } from "../runtime/clients";
import { reconcileAppSkills } from "./app-skill-store";
import { skill as appSkill, appSkillManifestHash, registerAppSkills } from "./app-skills";
import { aiChatMessages } from "./chat/messages";
import { AiTurnExecutor } from "./executor";
import { drainQueuedMessages, enqueueChatMessage } from "./message-queue";
import { migrateCloudAi } from "./migrate";
import { aiModelAccess } from "./model-access";
import { createAiProvider } from "./provider";
import { userResourceContext } from "./resource-context.test-fixture";
import { aiResourceMarker } from "./resource-markers";
import { selectedAiSkillNames } from "./skill-tool";
import { type AiSkill, AiSkillAccessUnknownError, aiSkills } from "./skills";
import { aiConversations } from "./store";
import * as stream from "./stream";
import type { AiChatTurnRunConfig, AiModelProfile } from "./types";
import type { validateAiTurnRequest } from "./validate";

/**
 * A message that selected a Skill the person lost (#7450), against the real database and a model server of its own.
 * "Lost" ends the answer at the first attempt and without a request to the model. Everything that only looks like it,
 * such as a broken database connection or an app that is restarting, must still be tried again.
 */

const MODEL_ID = "mock-lost-skill";
let server: ReturnType<typeof Bun.serve> | undefined;
/** Every request to the model, as text. */
let requests: string[] = [];
let answers: object[][] = [];

const say = (text: string) => [
  { choices: [{ delta: { role: "assistant", content: text } }] },
  { choices: [{ delta: {}, finish_reason: "stop" }] },
];
const call = (id: string, name: string, args: unknown, text = "") => [
  { choices: [{ delta: { role: "assistant", content: text } }] },
  { choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] },
  { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
];
const question = {
  title: "Choose",
  questions: [
    {
      type: "single",
      id: "choice",
      label: "Which one?",
      options: [
        { value: "A", label: "A" },
        { value: "B", label: "B" },
      ],
    },
  ],
};

const validateTurn: typeof validateAiTurnRequest = async () => {
  const profile: AiModelProfile = {
    id: MODEL_ID,
    modelId: MODEL_ID,
    providerId: MODEL_ID,
    label: "Mock",
    variantLabel: "Standard",
    description: "",
    icon: { kind: "provider" },
    showInPicker: true,
    provider: "openai-compatible",
    model: "mock",
    enabled: true,
    capabilities: ["tools"],
    dataBoundary: "private",
    baseURL: `http://localhost:${server?.port}/v1`,
  };
  return {
    settings: {
      assignments: [{ slot: "balanced", variantId: MODEL_ID, revision: 1, updatedAt: "2026-10-16T00:00:00.000Z", updatedBy: null }],
      ok: true,
      enabled: true,
      globalInstructions: "",
      localClientInstructions: "",
      compactionInstructions: "",
      maxToolResultChars: 2_000,
      firecrawlConfigured: false,
      profiles: [profile],
    },
    resolved: { model: { id: profile.id }, profile, provider: createAiProvider(profile, "test") },
  };
};

const insertUser = async (): Promise<User> => {
  const uid = `lost-skill-${crypto.randomUUID()}`;
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, mail)
    VALUES (${uid}, 'local', 'user', 'Lost Skill', ${`${uid}@example.test`}) RETURNING id`;
  if (!row) throw new Error("Missing fixture user");
  return {
    id: row.id,
    uid,
    roles: ["user"],
    provider: "local",
    profile: "user",
    givenname: "Lost",
    sn: "Skill",
    displayName: "Lost Skill",
    mail: `${uid}@example.test`,
    avatarHash: null,
    ipa: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
  };
};

databaseSuite()("a selected Skill the person lost", () => {
  let owner: User;
  let person: User;
  let conversationId = "";
  const skillIds: string[] = [];

  const shareSkill = async (title: string) => {
    const skill = await aiSkills.create({
      subject: userResourceContext({ type: "user", userId: owner.id }),
      name: `lost-${crypto.randomUUID()}`,
      description: `Secret purpose of ${title}`,
      instructions: `Rules of ${title}.`,
    });
    skillIds.push(skill.id);
    const grant = () =>
      aiSkills.admin.grantAccess(skill.id, { principal: { type: "user", userId: person.id }, permission: "read" }).then((access) => {
        if (!access) throw new Error("Missing Skill grant");
        return access.id;
      });
    let accessId = await grant();
    return {
      skill,
      title,
      revoke: async () => expect(await aiSkills.admin.revokeAccess(skill.id, accessId)).toBe(true),
      share: async () => {
        accessId = await grant();
      },
    };
  };
  type Shared = { skill: AiSkill; title?: string };

  const submission = (text: string, skills: readonly Shared[] = []) => {
    const parts = [
      text,
      ...skills.map(({ skill, title }) =>
        aiResourceMarker({ ref: { type: "core.ai.skill", id: skill.shortId }, ...(title ? { title } : {}) }),
      ),
    ].map((value) => ({ type: "text" as const, text: value }));
    const runConfig: AiChatTurnRunConfig = {
      kind: "chat",
      input: parts,
      selectedSkillIds: skills.map(({ skill }) => skill.shortId),
      actor: { kind: "user", user: person },
      locale: "de",
      toolSource: { kind: "default", appTools: false },
    };
    return { conversationId, modelId: MODEL_ID, runConfig, userMessage: { role: "user" as const, content: parts } };
  };
  const submit = async (text: string, skills: readonly Shared[] = [], retry?: { truncateFromSeq: number; retrySourceTurnId: string }) =>
    (await aiConversations.submitChatTurn({ ...submission(text, skills), ...retry })).turn.id;

  const run = async (turnId: string, from: "queue" | "waiting" = "queue") => {
    const leaseOwner = `lost-skill-${crypto.randomUUID()}`;
    const claim = await aiConversations.claimTurn({
      conversationId,
      turnId,
      leaseOwner,
      leaseMs: 30_000,
      from,
      maxAttempts: 5,
      runBudgetMs: 60_000,
    });
    if (!claim) throw new Error("Expected a claim");
    await new AiTurnExecutor({
      leaseOwner,
      heartbeatMs: 5_000,
      validateTurn,
      enqueueContinuation: async () => {},
      providerRetryDelaysMs: [1, 1],
    }).run({ conversationId, turnId, claim, signal: new AbortController().signal });
    return claim;
  };
  const stored = async (turnId: string) => {
    const [row] = await sql<{ status: string; attempt: number; error: string | null }[]>`
      SELECT status, attempt, error FROM ai.turns WHERE id = ${turnId}::uuid`;
    if (!row) throw new Error("Missing turn");
    return row;
  };
  const turnMessages = (turnId: string) => aiConversations.listTurnMessages({ conversationId, loopId: turnId });
  const errorOf = async (turnId: string) => (await turnMessages(turnId)).at(-1)?.meta?.turnError;
  /** The sweep gives no ended turn back to a worker, so the first attempt was the last one. */
  const expectEnded = async (turnId: string, skills: string[] | undefined) => {
    const turn = await stored(turnId);
    expect(turn.status).toBe("failed");
    const error = await errorOf(turnId);
    expect(error).toEqual({ code: "skill_unavailable", ...(skills ? { skills } : {}) });
    if (!error) throw new Error("Missing turn error");
    expect(turn.error).toContain(aiChatMessages("de").turnErrorReason(error));
    expect(turn.error).not.toContain("Secret purpose");
    await sql`UPDATE ai.turns SET lease_expires_at = now() - interval '1 second' WHERE id = ${turnId}::uuid`;
    const swept = await aiConversations.sweepTurns({});
    expect(swept.requeued.map((job) => job.turnId)).not.toContain(turnId);
    expect((await stored(turnId)).status).toBe("failed");
  };
  const expectNextMessageWorks = async () => {
    answers = [say("Here is the next answer.")];
    const before = requests.length;
    const next = await submit("And now without the Skill");
    await run(next);
    expect((await stored(next)).status).toBe("completed");
    expect(requests.length).toBe(before + 1);
  };

  let spies: { mockRestore: () => void }[] = [];
  beforeAll(async () => {
    await migrateCloudAi();
    server = Bun.serve({
      port: 0,
      async fetch(request) {
        requests.push(await request.text());
        const chunks = [...(answers.shift() ?? say("Done")), "[DONE]"];
        return new Response(chunks.map((chunk) => `data: ${typeof chunk === "string" ? chunk : JSON.stringify(chunk)}\n\n`).join(""), {
          headers: { "Content-Type": "text/event-stream" },
        });
      },
    });
    owner = await insertUser();
    person = await insertUser();
    spies = [
      spyOn(aiModelAccess, "assertAllowed").mockResolvedValue(),
      spyOn(stream, "subscribeAiTurnInterrupts").mockResolvedValue(async () => {}),
    ];
  });
  beforeEach(async () => {
    requests = [];
    answers = [];
    conversationId = (await aiConversations.createConversation({ asker: { storedPersonId: person.id } })).id;
  });
  afterAll(async () => {
    for (const spy of spies) spy.mockRestore();
    server?.stop(true);
    if (!testInfra.database || !owner || !person) return;
    await sql`DELETE FROM ai.conversations WHERE agent_id IN (SELECT id FROM ai.agents WHERE owner_user_id = ${person.id}::uuid)`;
    for (const id of skillIds) await aiSkills.admin.delete(id);
    await sql`DELETE FROM auth.users WHERE id IN (${owner.id}::uuid, ${person.id}::uuid)`;
  });

  test("lost while the message waits in the queue", async () => {
    const shared = await shareSkill("Quarterly report");
    answers = [say("First answer.")];
    const first = await submit("Hello");
    const queued = submission("Write the report", [shared]);
    await enqueueChatMessage(crypto.randomUUID(), queued, [{ type: "text", text: "Write the report" }]);
    await run(first);
    expect(requests).toHaveLength(1);
    await shared.revoke();
    const jobs: { turnId: string }[] = [];
    await drainQueuedMessages(async (job) => jobs.push(job), conversationId);
    const [job] = jobs;
    if (!job) throw new Error("Missing queued turn");

    const claim = await run(job.turnId);

    expect(claim.turn.attempt).toBe(1);
    expect(requests).toHaveLength(1);
    await expectEnded(job.turnId, ["Quarterly report"]);
    expect(JSON.stringify(await turnMessages(job.turnId))).toContain("Write the report");
    await expectNextMessageWorks();
  });

  test("lost while the answer waits for a reply from the person", async () => {
    const shared = await shareSkill("Quarterly report");
    answers = [call("load", "load_tools", { names: ["survey"] }), call("ask", "survey", question, "I read last year's report.")];
    const turnId = await submit("Write the report", [shared]);
    await run(turnId);
    expect((await stored(turnId)).status).toBe("waiting_for_action");
    expect(requests).toHaveLength(2);
    expect(requests[0]).toContain("Rules of Quarterly report.");
    await shared.revoke();
    const result = { submitted: true, answers: { choice: "A" } };
    const asked = (await aiConversations.listPendingActionRecords({ conversationId, turnId })).find(({ status }) => status === "pending");
    if (!asked) throw new Error("Missing question");
    const event = { type: "tool_result" as const, callId: asked.callId, result };
    const reply = { signedInSession: true, conversationId, turnId, callId: asked.callId, event };
    expect(await aiConversations.resolvePendingTurnAction(reply)).not.toBeNull();

    await run(turnId, "waiting");

    expect(requests).toHaveLength(2);
    await expectEnded(turnId, ["Quarterly report"]);
    // What the answer had written so far is still there, with the person's message.
    const kept = JSON.stringify(await turnMessages(turnId));
    expect(kept).toContain("Write the report");
    expect(kept).toContain("I read last year's report.");
    const replies = (await turnMessages(turnId)).flatMap(({ message }) =>
      message.role === "tool_result" && message.name === "survey" ? [message.result] : [],
    );
    expect(replies).toEqual([result]);
    await expectNextMessageWorks();
  });

  test("lost before the person tries the message again, and working again once the Skill is back", async () => {
    const shared = await shareSkill("Quarterly report");
    answers = [say("The report.")];
    const first = await submit("Write the report", [shared]);
    await run(first);
    expect((await stored(first)).status).toBe("completed");
    await shared.revoke();
    const retryOf = async (turnId: string) => {
      const message = (await turnMessages(turnId)).find((entry) => entry.message.role === "user");
      if (!message) throw new Error("Missing user message");
      return submit("Write the report", [shared], { truncateFromSeq: message.seq, retrySourceTurnId: turnId });
    };

    const refused = await retryOf(first);
    await run(refused);
    expect(requests).toHaveLength(1);
    await expectEnded(refused, ["Quarterly report"]);

    // Access that comes back between "Retry" and the answer counts: the worker asks when it starts.
    answers = [say("The report again.")];
    const again = await retryOf(refused);
    await shared.share();
    await run(again);
    expect((await stored(again)).status).toBe("completed");
    expect(requests).toHaveLength(2);
    expect(requests[1]).toContain("Rules of Quarterly report.");
  });

  test("names every lost Skill, and none when the message shows one of them without a name", async () => {
    const [kept, report, letters] = [await shareSkill("Kept"), await shareSkill("Quarterly report"), await shareSkill("Letters")];
    await report.revoke();
    const one = await submit("Write it", [kept, report, letters]);
    await run(one);
    await expectEnded(one, ["Quarterly report"]);
    expect(await aiSkills.admin.delete(letters.skill.id)).toBe(true);
    const two = await submit("Write it", [kept, report, letters]);
    await run(two);
    await expectEnded(two, ["Quarterly report", "Letters"]);
    const unnamed = await submit("Write it", [kept, report, { skill: letters.skill }]);
    await run(unnamed);
    await expectEnded(unnamed, undefined);
    expect(requests).toHaveLength(0);
  });

  test("a broken database connection is no lost access: the next attempt answers", async () => {
    const shared = await shareSkill("Quarterly report");
    const lost = await shareSkill("Letters");
    await lost.revoke();
    const blocker = new SQL(process.env.DATABASE_URL ?? "", { max: 1 });
    /** Ends the connection that reads this Skill, while it reads it. */
    const breakReading = async (skillId: string, attempt: () => Promise<unknown>) =>
      blocker.begin(async (tx) => {
        await tx`SELECT 1 FROM ai.skills WHERE id = ${skillId}::uuid FOR UPDATE`;
        const [own] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        const outcome = attempt().then(
          () => "ended",
          (error: unknown) => error,
        );
        for (let cut = false; !cut; ) {
          const [reader] = await sql<{ cut: boolean }[]>`SELECT pg_terminate_backend(pid) AS cut FROM pg_stat_activity
            WHERE ${own?.pid ?? 0} = ANY(pg_blocking_pids(pid))`;
          cut = reader?.cut ?? false;
        }
        return outcome;
      });
    try {
      const turnId = await submit("Write the report", [shared]);
      expect(await breakReading(shared.skill.id, () => run(turnId))).toBeInstanceOf(Error);
      expect(await stored(turnId)).toMatchObject({ status: "running", error: null });
      expect(requests).toHaveLength(0);
      await sql`UPDATE ai.turns SET lease_expires_at = now() - interval '1 second' WHERE id = ${turnId}::uuid`;
      answers = [say("The report.")];
      await run(turnId);
      expect(await stored(turnId)).toMatchObject({ status: "completed", attempt: 2 });

      // Of two Skills, the one that is certainly gone ends the turn, although the other could not be read.
      const both = await submit("Write it", [shared, lost]);
      expect(await breakReading(shared.skill.id, () => run(both))).toBe("ended");
      await expectEnded(both, ["Letters"]);
    } finally {
      await blocker.close();
    }
  });

  test("a reply that Cloud accepts while the turn is ending stays in the chat", async () => {
    answers = [call("load", "load_tools", { names: ["survey"] }), call("ask", "survey", question)];
    const turnId = await submit("Write the report");
    await run(turnId);
    const asked = (await aiConversations.listPendingActionRecords({ conversationId, turnId })).find(({ status }) => status === "pending");
    if (!asked) throw new Error("Missing question");
    const result = { submitted: true, answers: { choice: "A" } };
    const event = { type: "tool_result", callId: asked.callId, result };
    const writer = new SQL(process.env.DATABASE_URL ?? "", { max: 1 });
    try {
      // The reply holds the turn first, as in resolvePendingTurnAction; the end waits for it and then finds the reply.
      const ending = await writer.begin(async (tx) => {
        await tx`SELECT id FROM ai.turns WHERE id = ${turnId}::uuid FOR UPDATE`;
        const [own] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        const end = aiConversations.completeTurn({ conversationId, turnId, status: "failed", error: "x", turnError: { code: "failed" } });
        for (let waits = false; !waits; ) {
          const [waiting] = await sql`SELECT 1 FROM pg_stat_activity WHERE ${own?.pid ?? 0} = ANY(pg_blocking_pids(pid))`;
          waits = waiting !== undefined;
        }
        await tx`UPDATE ai.pending_actions SET status = 'resolved', resolved_event = ${JSON.stringify(event)}::text::jsonb, resolved_at = now()
          WHERE turn_id = ${turnId}::uuid AND call_id = ${asked.callId} AND status = 'pending'`;
        return { end };
      });
      expect(await ending.end).toBe("completed");
    } finally {
      await writer.close();
    }
    const replies = (await turnMessages(turnId)).flatMap(({ message }) =>
      message.role === "tool_result" && message.name === "survey" ? [message.result] : [],
    );
    expect(replies).toEqual([result]);
    expect(await errorOf(turnId)).toEqual({ code: "failed" });
  });

  /** One Skill of an app that the registry and Core's table know; `setApps` changes what the registry answers. */
  const withAppSkill = async (
    check: (app: {
      entry: AppRegistryEntry;
      shared: Shared;
      setApps: (apps: AppRegistryEntry[] | Error) => void;
      load: (turnId: string) => ReturnType<typeof aiSkills.loadForTurn>;
    }) => Promise<void>,
  ) => {
    const definition = appSkill({
      markdown: `---\nname: stock-${crypto.randomUUID()}\ndescription: Count stock.\n---\n\nCount.\n`,
      references: {},
    });
    const manifestHash = appSkillManifestHash([definition]);
    const entry: AppRegistryEntry = {
      id: `stock-${crypto.randomUUID()}`,
      name: "Stock",
      description: "Counts stock",
      icon: "ti ti-box",
      baseUrl: "http://stock:3000",
      routes: [],
      skills: { manifestHash },
    };
    let live: AppRegistryEntry[] | Error = [entry];
    const apps = spyOn(registry, "listApps").mockImplementation(async () => {
      if (live instanceof Error) throw live;
      return [...live];
    });
    try {
      await registerAppSkills(entry.id, [definition], manifestHash);
      await reconcileAppSkills([entry]);
      const subject = userResourceContext({ type: "user", userId: person.id });
      const skill = await aiSkills.getByName(definition.name, subject);
      if (!skill) throw new Error("Missing app Skill");
      skillIds.push(skill.id);
      await check({
        entry,
        shared: { skill, title: "Stock" },
        setApps: (next) => {
          live = next;
        },
        load: (turnId) => aiSkills.loadForTurn(turnId, { id: skill.shortId }, subject),
      });
    } finally {
      apps.mockRestore();
      await sql`DELETE FROM ai.app_skills WHERE app_id = ${entry.id}`;
      await sql`DELETE FROM ai.app_skill_catalogs WHERE app_id = ${entry.id}`;
    }
  };

  test.each([
    ["the app is away", () => []],
    ["the registry does not answer", () => new Error("registry unavailable")],
    ["the app is back, but Core has not stored that yet", (entry: AppRegistryEntry) => [entry]],
  ] as const)("five minutes after an app left, %s: the message is tried again and gets its answer", async (_, registryAnswer) =>
    withAppSkill(async ({ entry, shared, setApps }) => {
      const turnId = await submit("Count", [shared]);
      setApps([]);
      await reconcileAppSkills([]);
      // Longer than an entry in the registry lives: after an update, the worker can start before the app.
      await sql`UPDATE ai.app_skills SET updated_at = now() - interval '5 minutes' WHERE app_id = ${entry.id}`;
      const answer = registryAnswer(entry);
      setApps(answer instanceof Error ? answer : [...answer]);

      await expect(run(turnId)).rejects.toThrow(AiSkillAccessUnknownError);
      expect(await stored(turnId)).toMatchObject({ status: "running", error: null });
      expect(requests).toHaveLength(0);

      setApps([entry]);
      await reconcileAppSkills([entry]);
      await sql`UPDATE ai.turns SET lease_expires_at = now() - interval '1 second' WHERE id = ${turnId}::uuid`;
      answers = [say("Counted.")];
      await run(turnId);
      expect(await stored(turnId)).toMatchObject({ status: "completed", attempt: 2 });
      expect(requests).toHaveLength(1);
    }),
  );

  test("a Skill of an app is gone when the app is there and refuses the person", async () =>
    withAppSkill(async ({ entry, shared, setApps, load }) => {
      const turnId = await submit("Count", [shared]);
      expect((await load(turnId))?.name).toBe(shared.skill.name);
      // Right after the app left, Core's table still shows it as available: no answer about access either.
      setApps([]);
      await expect(load(turnId)).rejects.toThrow(AiSkillAccessUnknownError);

      const closed: AppRegistryEntry = { ...entry, access: { kind: "roles", roles: ["admin"] } };
      setApps([closed]);
      await reconcileAppSkills([closed]);
      const claim = await run(turnId);
      expect(claim.turn.attempt).toBe(1);
      await expectEnded(turnId, ["Stock"]);
      expect(requests).toHaveLength(0);
    }));

  test("reads the shown names from the message alone", () => {
    const ref = (id: string) => ({ type: "core.ai.skill", id });
    expect([
      ...selectedAiSkillNames([{ type: "text", text: aiResourceMarker({ ref: ref("Sk2345"), title: "Letters" }) }, "Hello"]),
    ]).toEqual([["Sk2345", "Letters"]]);
    expect(selectedAiSkillNames(aiResourceMarker({ ref: ref("Sk2345") })).size).toBe(0);
  });
});
