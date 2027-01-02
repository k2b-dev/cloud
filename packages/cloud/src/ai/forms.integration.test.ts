import { beforeAll, expect, spyOn, test } from "bun:test";
import type { Provider } from "@k2b/nessi";
import { inLockOrder } from "../../../../scripts/fixtures/lock-order";
import { databaseSuite } from "../../../../scripts/fixtures/test-infra";
import "../../../../scripts/fixtures/authorization-preload";
import { ok } from "@k2b/stdlib";
import { z } from "zod";
import { compileCapabilities } from "../_internal/capabilities";
import { reviewFixture } from "../_internal/capability-review.test-fixture";
import { capabilityChatAsksText } from "../_internal/capability-sentences";
import * as registry from "../_internal/registry";
import { type BoundBlockView, BoundBlockViewSchema } from "../blocks/schema";
import { defineCapabilities } from "../contracts/capabilities";
import type { CapabilityActionPolicy, CapabilityAskReason } from "../contracts/capability-calls";
import { sql } from "../runtime/clients";
import { accounts } from "../services/accounts";
import { approvals } from "../services/approvals";
import { useRegisteredTestApp } from "../services/identity/application.test-fixture";
import { prepareAgents } from "./agents/agents.test-fixture";
import { addChat, inBrowser } from "./agents/chat-access.test-fixture";
import { AI_WEBSITE_APPROVAL_TOOL, rememberAiToolApproval } from "./approvals";
import { buildAiCapabilityHistoryCatalog } from "./capabilities";
import * as execution from "./capability-execution";
import { AiTurnExecutor } from "./executor";
import { authorizeWebRead } from "./firecrawl-tools";
import { formApp, formCatalog, formResult } from "./forms.test-fixture";
import { migrateCloudAi } from "./migrate";
import { aiModelAccess } from "./model-access";
import { aiModelFixture, aiSettingsFixture } from "./model-fixture";
import { publicAiStoredMessages } from "./public-projection";
import { aiConversations } from "./store";
import type { AiChatAsker } from "./types";

const suite = databaseSuite();
/** `personal`: the person writes in the Assistant chat from a signed-in session. `addOther` prepares another chat than their own. */
const fixture = async (action = false, fixedInput = true, personal = false, addOther?: (userId: string) => Promise<string>) => {
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, given_name, sn)
    VALUES (${`form-${crypto.randomUUID()}`}, 'local', 'user', 'Form Person', 'Form', 'Person') RETURNING id`;
  const user = await accounts.users.get({ id: row!.id });
  if (!user) throw new Error("Missing fixture user");
  const conversation = addOther
    ? await aiConversations.getConversationUnchecked({ conversationId: await addOther(user.id) })
    : await aiConversations.createConversation({ asker: { storedPersonId: user.id } });
  if (!conversation) throw new Error("Missing fixture chat");
  const config = {
    kind: "chat" as const,
    input: "Edit",
    locale: "de",
    actor: { kind: "user" as const, user, sessionKind: "app" as const },
    toolSource: { kind: "default" as const, appTools: true },
    toolApprovalContext: { actorUserId: user.id },
    ...(personal
      ? { assistantChat: true as const, signedInSession: true as const, turnTrigger: { kind: "person" as const, id: user.id } }
      : {}),
  };
  const createSource = async (view?: BoundBlockView) => {
    const source = await aiConversations.submitChatTurn({
      conversationId: conversation.id,
      modelId: "mock",
      runConfig: config,
      userMessage: { role: "user", content: [{ type: "text", text: "Edit" }] },
    });
    const session = aiConversations.createSessionStore({
      conversationId: conversation.id,
      turnId: source.turn.id,
      toolPresentations: new Map([
        [
          "art__query__edit",
          { kind: "capability", appId: "art", appName: "Art", appIcon: "ti ti-box", title: "Edit", capabilityKind: "query" },
        ],
      ]),
    });
    await session.append({ role: "assistant", content: [{ type: "tool_call", id: "source-call", name: "art__query__edit", args: {} }] });
    await session.append({
      role: "tool_result",
      callId: "source-call",
      name: "art__query__edit",
      result: { ...formResult(action ? { action: "art.action.save" } : undefined, fixedInput), ...(view ? { view } : {}) },
    });
    await sql`UPDATE ai.turns SET status = 'completed', completed_at = '2026-12-01T12:00:00Z' WHERE id = ${source.turn.id}::uuid`;
    return source;
  };
  const source = await createSource();
  const submit = (
    values: unknown = { title: "New", count: 0.3, ...(!fixedInput ? { revision: 3 } : {}) },
    catalog = formCatalog,
    asker: AiChatAsker = { storedPersonId: user.id },
  ) =>
    aiConversations.submitChatTurn({
      conversationId: conversation.id,
      asker,
      modelId: "mock",
      runConfig: config,
      userMessage: { role: "user", content: [{ type: "text", text: "Untrusted client text" }] },
      form: { turnId: source.turn.id, toolCallId: "source-call", blockId: "item", values, catalog },
    });
  const cleanup = async () => {
    await sql`DELETE FROM ai.conversations WHERE id = ${conversation.id}::uuid`;
    await sql`DELETE FROM auth.users WHERE id = ${user.id}::uuid`;
  };
  return { user, conversation, config, source, createSource, submit, cleanup };
};

suite("form admission transaction", () => {
  useRegisteredTestApp("art", { kind: "signedIn" });
  useRegisteredTestApp("core", { kind: "signedIn" });
  beforeAll(migrateCloudAi);
  test("whoever loses the chat while their form waits for it sends nothing", async () => {
    const f = await fixture();
    try {
      const lost = inLockOrder(
        async (holder) => {
          await holder`SELECT id FROM ai.conversations WHERE id = ${f.conversation.id}::uuid FOR UPDATE`;
          await holder`UPDATE auth.users SET status = 'locked' WHERE id = ${f.user.id}::uuid`;
        },
        [() => f.submit()],
      );
      // The route answers this with "expired", and a chat that does not exist as well.
      await expect(lost).rejects.toThrow("form_closed");
      const turns = await sql<{ id: string }[]>`SELECT id FROM ai.turns WHERE conversation_id = ${f.conversation.id}::uuid`;
      expect(turns.map((turn) => turn.id)).toEqual([f.source.turn.id]);
    } finally {
      await f.cleanup();
    }
  });
  test.each([false, true])(
    "one concurrent submission wins and commits its real %s continuation, values and PWA actor together",
    async (action) => {
      const f = await fixture(action);
      try {
        // Input history includes compacted results; paging or compaction cannot revoke the server's issued identity.
        await sql`UPDATE ai.messages SET compacted_at = '2026-12-01T12:01:00Z' WHERE conversation_id = ${f.conversation.id}::uuid`;
        const attempts = await Promise.allSettled([f.submit(), f.submit()]);
        expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
        expect(attempts.filter((attempt) => attempt.status === "rejected")).toHaveLength(1);
        const won = attempts.find((attempt) => attempt.status === "fulfilled");
        if (won?.status !== "fulfilled") throw new Error("No admitted form");
        const run = await aiConversations.getTurnRunConfig({ conversationId: f.conversation.id, turnId: won.value.turn.id });
        if (!run || run.kind === "compact") throw new Error("Missing form run");
        expect(run.formCall?.name).toBe(action ? "art.save" : "art.inspect");
        expect(run.actor).toMatchObject({ kind: "user", sessionKind: "app", user: { id: f.user.id } });
        const messages = await aiConversations.listTurnMessages({ conversationId: f.conversation.id, loopId: won.value.turn.id });
        expect(messages).toHaveLength(2);
        expect(messages[0]?.message).toEqual({
          role: "user",
          content: [{ type: "text", text: 'Eingegeben in Art · Edit item\nTitle: "New"\nCount: 0.3' }],
        });
        expect(messages[0]?.meta?.form).toMatchObject({ appId: "art", blockId: "item", values: { title: "New", count: 0.3 } });
        expect(messages[1]?.message).toMatchObject({
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: run.formCall?.callId,
              name: action ? "art__action__save" : "art__query__inspect",
              args: { revision: 3, title: "New", count: 0.3 },
            },
          ],
        });
        expect(messages[1]?.meta?.toolPresentations?.[run.formCall!.callId]).toMatchObject({
          appId: "art",
          capabilityKind: action ? "action" : "query",
        });
        const projected = await publicAiStoredMessages(
          await aiConversations.listMessages({ conversationId: f.conversation.id }),
          f.conversation,
          f.user.id,
          { locale: "de" },
        );
        expect(projected.find((message) => message.message.role === "tool_result")?.meta?.resultForm).toMatchObject({
          state: "answered",
          values: { title: "New", count: 0.3 },
        });
        expect(projected.find((message) => message.meta?.form)?.meta?.form?.turnId).toBe(f.source.turn.shortId);
        await sql`UPDATE ai.turns SET status = 'completed' WHERE id = ${won.value.turn.id}::uuid`;
        await expect(f.submit()).rejects.toThrow("form_closed");
      } finally {
        await f.cleanup();
      }
    },
  );
  test("a retry that removes a form's answer never opens the form again", async () => {
    const f = await fixture(true);
    const say = (text: string, truncateFromSeq?: number) =>
      aiConversations.submitChatTurn({
        conversationId: f.conversation.id,
        modelId: "mock",
        runConfig: f.config,
        userMessage: { role: "user", content: [{ type: "text", text }] },
        ...(truncateFromSeq ? { truncateFromSeq } : {}),
      });
    const finish = () => sql`UPDATE ai.turns SET status = 'completed' WHERE conversation_id = ${f.conversation.id}::uuid`;
    const projected = async () => {
      const page = await aiConversations.listMessagesPage({ conversationId: f.conversation.id, limit: 100 });
      return publicAiStoredMessages(page.messages, f.conversation, f.user.id, { locale: "de" });
    };
    try {
      const between = await say("What does the revision mean?");
      await finish();
      await f.submit();
      await finish();
      // "Answer again" on the message before the answer removes the answer and everything after it.
      await say("What does the revision mean?", between.message.seq);
      await finish();
      expect((await aiConversations.listMessages({ conversationId: f.conversation.id })).some((message) => message.meta?.form)).toBe(false);
      const source = (await projected()).find((message) => message.message.role === "tool_result");
      expect(source?.meta?.resultForm).toMatchObject({ state: "answered", values: { title: "New", count: 0.3 } });
      expect(source?.meta).not.toHaveProperty("formAnswer");
      await expect(f.submit()).rejects.toThrow("form_closed");
      const turns = await sql<{ call: string | null }[]>`SELECT run_config->'formCall'->>'callId' AS call FROM ai.turns
        WHERE conversation_id = ${f.conversation.id}::uuid AND run_config ? 'formCall'`;
      expect(turns).toHaveLength(1);
    } finally {
      await f.cleanup();
    }
  });
  test("invalid input, removed capability and busy conversations admit no turn or answer", async () => {
    const f = await fixture();
    try {
      await expect(f.submit({ title: "", count: 1 })).rejects.toThrow("form_invalid");
      await expect(f.submit({ title: "New", count: 1 }, [])).rejects.toThrow("form_unavailable");
      await sql`UPDATE ai.turns SET status = 'running' WHERE id = ${f.source.turn.id}::uuid`;
      await expect(f.submit()).rejects.toThrow("form_busy");
      const turns = await sql<{ id: string }[]>`SELECT id FROM ai.turns WHERE conversation_id = ${f.conversation.id}::uuid`;
      expect(turns).toHaveLength(1);
      expect((await aiConversations.listChoiceMessages({ conversationId: f.conversation.id })).some((message) => message.meta?.form)).toBe(
        false,
      );
    } finally {
      await f.cleanup();
    }
  });
  test.each([
    // Deleting and sending always ask once more, also when every value was a visible field and a remembered rule exists.
    { fixedInput: true, policy: { ask: "sends" }, reviewed: "sends", asks: true },
    { fixedInput: false, policy: { ask: "sends" }, reviewed: "sends", asks: true },
    { fixedInput: false, policy: { ask: "deletes" }, reviewed: undefined, asks: true },
    { fixedInput: false, policy: { ask: "cannot_undo" }, reviewed: "cannot_undo", asks: true },
    // The live review of a normally silent Action asks too; without one the submission is the decision.
    { fixedInput: false, policy: { silent: "shared" }, reviewed: "involves_people", asks: true },
    { fixedInput: false, policy: { silent: "shared" }, reviewed: undefined, asks: false },
    // A value the form did not show, or a review without a scope to remember, needs the person's decision as well.
    { fixedInput: true, policy: { silent: "shared" }, reviewed: undefined, asks: true },
    { fixedInput: false, policy: { silent: "shared" }, reviewed: undefined, scope: null, asks: true },
    // An Action that runs at once in the person's own chat still asks about a value the form did not show.
    { fixedInput: true, policy: { silent: "shared", chat: "automatic" }, personal: true, asks: true },
    { fixedInput: false, policy: { silent: "shared", chat: "automatic" }, personal: true, asks: false },
    // The rule the person remembered for this chat covers it.
    { fixedInput: true, policy: { silent: "shared", chat: "automatic" }, personal: true, remembered: true, asks: false },
  ] satisfies {
    fixedInput: boolean;
    policy: CapabilityActionPolicy;
    reviewed?: CapabilityAskReason;
    scope?: null;
    personal?: true;
    remembered?: true;
    asks: boolean;
  }[])(
    "the actual executor decides about the form's own call from its policy and live review: %j",
    async ({ fixedInput, policy, reviewed, scope = "art:all", personal, remembered, asks }) => {
      const f = await fixture(true, fixedInput, personal);
      const silent = "silent" in policy;
      const current = {
        ...formApp,
        manifest: {
          ...formApp.manifest,
          policies: { save: policy },
          actions: formApp.manifest.actions.map((action) => ({
            ...action,
            destructive: !silent,
            ...(silent ? { approval: "rememberable" as const } : {}),
          })),
        },
      };
      // A rule the person made for this scope covers a silent Action; every other asking call ignores it.
      for (const conversationId of remembered || (asks && !(silent && fixedInput)) ? [null, f.conversation.id] : [])
        await rememberAiToolApproval({ actorUserId: f.user.id }, { toolName: "art.save", approvalScope: "art:all", conversationId });
      const registrySpy = spyOn(registry, "listCapabilities").mockResolvedValue([current]);
      const { ask: _, ...proposal } = reviewFixture();
      const review = spyOn(execution, "reviewAiCapability").mockResolvedValue({
        ...proposal,
        ...(scope ? { scope } : {}),
        ...(reviewed ? { ask: reviewed } : {}),
      });
      const execute = spyOn(execution, "executeAiCapability").mockResolvedValue({ data: {} });
      const access = spyOn(aiModelAccess, "assertAllowed").mockResolvedValue();
      let modelCalls = 0;
      const profile = aiModelFixture({ id: "mock", modelId: "mock" });
      const settings = aiSettingsFixture({ profiles: [profile] });
      if (!settings.ok) throw new Error("Missing settings");
      const provider: Provider = {
        name: "forms",
        family: "openai-compatible",
        model: "mock",
        contextWindow: 32_000,
        capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: false },
        stream: async function* () {
          modelCalls++;
          yield { type: "block_end", blockId: "answer", index: 0, block: { type: "text", text: "Done" } };
          yield { type: "usage", usage: { input: 1, output: 1, total: 2 }, finishReason: "stop" };
        },
      };
      try {
        const admitted = await f.submit();
        const target = { conversationId: f.conversation.id, turnId: admitted.turn.id };
        const claim = await aiConversations.claimTurn({
          ...target,
          leaseOwner: "form-executor",
          leaseMs: 30_000,
          from: "queue",
          maxAttempts: 3,
          runBudgetMs: 60_000,
        });
        if (!claim) throw new Error("Expected form claim");
        await new AiTurnExecutor({
          leaseOwner: "form-executor",
          heartbeatMs: 5_000,
          enqueueContinuation: async () => {},
          validateTurn: async () => ({ settings, resolved: { model: { id: "mock" }, profile, provider } }),
        }).run({ ...target, claim, signal: new AbortController().signal });
        expect((await aiConversations.getTurn(target))?.status).toBe(asks ? "waiting_for_action" : "completed");
        if (asks) {
          const active = await aiConversations.getActiveTurn({ conversationId: f.conversation.id });
          expect(active?.liveBlocks?.find((block) => block.kind === "tool")?.status).toBe("awaiting_approval");
          expect((await aiConversations.listPendingActionRecords(target))[0]).toMatchObject({ kind: "custom_approval", status: "pending" });
        } else expect(await aiConversations.listPendingActionRecords(target)).toEqual([]);
        expect(review).toHaveBeenCalled();
        expect(execute).toHaveBeenCalledTimes(asks ? 0 : 1);
        expect(modelCalls).toBe(asks ? 0 : 1);
      } finally {
        registrySpy.mockRestore();
        review.mockRestore();
        execute.mockRestore();
        access.mockRestore();
        await f.cleanup();
      }
    },
  );
  test("a day and a moment entered in the chat are stored and sent to the app in one form each", async () => {
    const f = await fixture();
    try {
      const source = await f.createSource(
        BoundBlockViewSchema.parse({
          version: 1,
          blocks: [
            {
              kind: "Form",
              id: "item",
              title: "Lend an item",
              submit: "Lend",
              then: { query: "art.query.inspect" },
              fields: [
                { kind: "date", name: "day", label: "Day", required: true, min: "2027-02-01" },
                { kind: "datetime", name: "back", label: "Back" },
              ],
            },
          ],
        }),
      );
      const submit = (values: unknown) =>
        aiConversations.submitChatTurn({
          conversationId: f.conversation.id,
          asker: { storedPersonId: f.user.id },
          modelId: "mock",
          runConfig: { ...f.config, timeZone: "Europe/Berlin" },
          userMessage: { role: "user", content: [{ type: "text", text: "Untrusted client text" }] },
          form: { turnId: source.turn.id, toolCallId: "source-call", blockId: "item", values, catalog: formCatalog },
        });
      await expect(submit({ day: "2027-02-30", back: "2027-02-10T09:00" })).rejects.toThrow();
      const turn = await submit({ day: "2027-02-10", back: "2027-02-12T18:30:00+01:00" });
      const messages = await aiConversations.listTurnMessages({ conversationId: f.conversation.id, loopId: turn.turn.id });
      const values = { day: "2027-02-10", back: "2027-02-12T17:30:00.000Z" };
      expect(messages[0]?.meta?.form).toMatchObject({ values });
      // the person reads the day and the time as entered; the zone is there for the model
      expect(messages[0]?.message).toMatchObject({
        content: [
          { text: "Eingegeben in Art · Lend an item\nDay: 10. Februar 2027\nBack: 12. Februar 2027, 18:30 (Europe/Berlin, GMT+1)" },
        ],
      });
      expect(messages[1]?.message).toMatchObject({ content: [{ type: "tool_call", name: "art__query__inspect", args: values }] });
    } finally {
      await f.cleanup();
    }
  });
  test("only a newer form of the same app closes this one, and a page reads its inputs from its first message on", async () => {
    const f = await fixture();
    try {
      const newer = await f.createSource();
      const all = await aiConversations.listChoiceMessages({ conversationId: f.conversation.id });
      const page = await aiConversations.listChoiceMessages({ conversationId: f.conversation.id, fromSeq: newer.message.seq });
      expect(all.map((message) => message.loopId)).toEqual([f.source.turn.id, f.source.turn.id, newer.turn.id, newer.turn.id]);
      expect(page.map((message) => message.loopId)).toEqual([newer.turn.id, newer.turn.id]);
      await expect(f.submit()).rejects.toThrow("form_closed");
      await sql`UPDATE ai.messages SET meta = jsonb_set(meta, '{toolPresentations,source-call,appId}', '"other"')
        WHERE loop_id = ${newer.turn.id} AND role = 'assistant'`;
      expect((await f.submit()).message.meta?.form).toMatchObject({ appId: "art", turnId: f.source.turn.id });
    } finally {
      await f.cleanup();
    }
  });
  test("data that only looks like a form never hides the newer form that closes this one", async () => {
    const f = await fixture();
    try {
      const newer = await f.createSource();
      const rows = [
        { kind: "Form", title: "Registration", then: "2027" },
        { kind: "Section", title: "Office", children: [{ kind: "Form", title: "Application", then: "2028" }] },
      ];
      const table = { kind: "Table", title: "Years", columns: [{ key: "title", label: "Title" }], rows };
      await f.createSource(
        BoundBlockViewSchema.parse({ version: 1, blocks: [table, { kind: "Section", title: "All", children: [table] }] }),
      );
      await expect(f.submit()).rejects.toThrow("form_closed");
      // The newer form closes this one from the top of its view as well as from a section.
      await sql`UPDATE ai.messages SET message = jsonb_set(message, '{result,view,blocks}', message#>'{result,view,blocks,0,children}')
        WHERE loop_id = ${newer.turn.id} AND role = 'tool_result'`;
      await expect(f.submit()).rejects.toThrow("form_closed");
      await sql`DELETE FROM ai.messages WHERE loop_id = ${newer.turn.id}`;
      expect((await f.submit()).message.meta?.form).toMatchObject({ appId: "art", turnId: f.source.turn.id });
    } finally {
      await f.cleanup();
    }
  });
  test("newer forms and archiving close old submissions under the same lock", async () => {
    const f = await fixture();
    try {
      await f.createSource();
      await expect(f.submit()).rejects.toThrow("form_closed");
      expect(
        await aiConversations.archiveConversation({ conversationId: f.conversation.id, asker: { storedPersonId: f.user.id } }),
      ).not.toBe(false);
      await expect(f.submit()).rejects.toThrow("form_closed");
    } finally {
      await f.cleanup();
    }
  });
  test("an open form never blocks an ordinary message, and another actor cannot submit it", async () => {
    const f = await fixture();
    try {
      await expect(
        aiConversations.submitChatTurn({
          conversationId: f.conversation.id,
          asker: { storedPersonId: "11111111-1111-4111-8111-111111111111" },
          modelId: "mock",
          runConfig: { ...f.config, actor: { ...f.config.actor, user: { ...f.user, id: "11111111-1111-4111-8111-111111111111" } } },
          userMessage: { role: "user", content: [{ type: "text", text: "Fake" }] },
          form: {
            turnId: f.source.turn.id,
            toolCallId: "source-call",
            blockId: "item",
            values: { title: "New", count: 1 },
            catalog: formCatalog,
          },
        }),
      ).rejects.toThrow("form_closed");
      const ordinary = await aiConversations.submitChatTurn({
        conversationId: f.conversation.id,
        modelId: "mock",
        runConfig: f.config,
        userMessage: { role: "user", content: [{ type: "text", text: "Ignore the form" }] },
      });
      expect(ordinary.message.meta?.form).toBeUndefined();
      expect(ordinary.turn.status).toBe("queued");
    } finally {
      await f.cleanup();
    }
  });
});

/** What lets something run without its card in a chat of one person. In the chat of a team nothing does (#7857 will decide). */
const WITHOUT_A_CARD = {
  "the app lets it run in a chat": { policy: { silent: "shared", chat: "automatic" } },
  "the person allowed it for good": { policy: { silent: "shared" }, remembered: "always" },
  "the person allowed it in this chat": { policy: { silent: "shared" }, remembered: "chat" },
  "the person submitted a form": { policy: { silent: "shared" }, form: true },
  "the app never asks": { approval: "none" },
} as const satisfies Record<string, { policy?: CapabilityActionPolicy; approval?: "none"; remembered?: "always" | "chat"; form?: true }>;
type WithoutACard = (typeof WITHOUT_A_CARD)[keyof typeof WITHOUT_A_CARD];
const KINDS = ["a chat of their own agent", "their private chat", "the chat of a team"] as const;

suite("what may run without a card, in each kind of chat", () => {
  useRegisteredTestApp("art", { kind: "signedIn" });
  useRegisteredTestApp("core", { kind: "signedIn" });
  beforeAll(migrateCloudAi);

  const prepare = async (kind: (typeof KINDS)[number], form: boolean) => {
    const agents = prepareAgents();
    const f = await fixture(form, false, true, async (userId) => {
      const grants = [{ principal: { type: "user" as const, userId }, level: "read" as const }];
      if (kind === "their private chat") return addChat({ agentId: (await agents.addPrivateChats({ grants })).id, privateTo: userId });
      if (kind === "the chat of a team") return addChat({ agentId: (await agents.addTeam({ grants })).id });
      return addChat({ userId });
    });
    return {
      ...f,
      cleanup: async () => {
        await f.cleanup();
        await agents.cleanUp();
      },
    };
  };
  const say = (f: Awaited<ReturnType<typeof fixture>>) =>
    aiConversations.submitChatTurn({
      conversationId: f.conversation.id,
      modelId: "mock",
      runConfig: f.config,
      userMessage: { role: "user", content: [{ type: "text", text: "Save it" }] },
    });

  /** Runs a turn in which the model calls the Action once, unless a form already did, and then answers. */
  const turnRunner = (f: Awaited<ReturnType<typeof fixture>>, call: { name: string; args: Record<string, unknown> } | null) => {
    const profile = aiModelFixture({ id: "mock", modelId: "mock" });
    const settings = aiSettingsFixture({ profiles: [profile] });
    if (!settings.ok) throw new Error("Missing settings");
    let next = call;
    const provider: Provider = {
      name: "cards",
      family: "openai-compatible",
      model: "mock",
      contextWindow: 32_000,
      capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: false },
      stream: async function* () {
        if (next) {
          const block = { type: "tool_call" as const, id: "save", ...next };
          next = null;
          yield { type: "block_end", blockId: "save", index: 0, block };
          yield { type: "usage", usage: { input: 1, output: 1, total: 2 }, finishReason: "tool_use" };
          return;
        }
        yield { type: "block_end", blockId: "answer", index: 0, block: { type: "text", text: "Done" } };
        yield { type: "usage", usage: { input: 1, output: 1, total: 2 }, finishReason: "stop" };
      },
    };
    return async (turnId: string, from: "queue" | "waiting") => {
      const target = { conversationId: f.conversation.id, turnId };
      const claim = await aiConversations.claimTurn({
        ...target,
        leaseOwner: "card-executor",
        leaseMs: 30_000,
        from,
        maxAttempts: 3,
        runBudgetMs: 60_000,
      });
      if (!claim) throw new Error("Expected a claimed turn");
      await new AiTurnExecutor({
        leaseOwner: "card-executor",
        heartbeatMs: 5_000,
        enqueueContinuation: async () => {},
        validateTurn: async () => ({ settings, resolved: { model: { id: "mock" }, profile, provider } }),
      }).run({ ...target, claim, signal: new AbortController().signal });
      return (await aiConversations.getTurn(target))?.status;
    };
  };

  test.each(Object.entries(WITHOUT_A_CARD).flatMap(([reason, way]) => KINDS.map((kind) => [reason, kind, way as WithoutACard] as const)))(
    "an Action where %s, in %s",
    async (_reason, kind, way) => {
      const asks = kind === "the chat of a team";
      const form = "form" in way;
      const f = await prepare(kind, form);
      const policies: Record<string, CapabilityActionPolicy> = "policy" in way ? { save: way.policy } : {};
      const current = {
        ...formApp,
        manifest: {
          ...formApp.manifest,
          policies,
          actions: formApp.manifest.actions.map((action) => ({
            ...action,
            destructive: false,
            ...("approval" in way ? { approval: way.approval, review: undefined } : { approval: "rememberable" as const }),
          })),
        },
      };
      if ("remembered" in way)
        await rememberAiToolApproval(
          { actorUserId: f.user.id },
          { toolName: "art.save", approvalScope: "art:all", conversationId: way.remembered === "chat" ? f.conversation.id : null },
        );
      const { ask: _, ...proposal } = reviewFixture();
      const spies = [
        spyOn(registry, "listCapabilities").mockResolvedValue([current]),
        spyOn(execution, "reviewAiCapability").mockResolvedValue("approval" in way ? null : { ...proposal, scope: "art:all" }),
        spyOn(aiModelAccess, "assertAllowed").mockResolvedValue(),
      ];
      const execute = spyOn(execution, "executeAiCapability").mockResolvedValue({ data: {} });
      const run = turnRunner(f, form ? null : { name: "art__action__save", args: { title: "New", count: 1, revision: 3 } });
      try {
        await aiConversations.loadTools({ conversationId: f.conversation.id, names: ["art.save"] });
        const { turn } = form ? await f.submit(undefined, undefined, await inBrowser(f.user.id)) : await say(f);
        const target = { conversationId: f.conversation.id, turnId: turn.id };
        expect(await run(turn.id, "queue")).toBe(asks ? "waiting_for_action" : "completed");
        expect(execute).toHaveBeenCalledTimes(asks ? 0 : 1);
        const pending = await aiConversations.listPendingActionRecords(target);
        expect(pending.map(({ kind }) => kind)).toEqual(asks ? ["custom_approval"] : []);
        if (!asks) return;
        const [card] = pending;
        if (!card?.approvalId) throw new Error("Expected a card");
        // The card never offers to ask less often, and once the person allows it, the Action runs exactly once.
        expect(await aiConversations.listPendingTurnActions(target)).toMatchObject([{ allowAlways: false, allowChat: false }]);
        // The app that never asks is not the one that asks here, and the card says so.
        const [approval] = await sql<{ sentence: string }[]>`SELECT sentence FROM approvals.requests WHERE id = ${card.approvalId}::uuid`;
        expect(approval?.sentence.split("\n").includes(capabilityChatAsksText("de"))).toBe("approval" in way);
        expect(await approvals.decide(card.approvalId, { approved: true }, { userId: f.user.id, via: "web_session" })).toMatchObject({
          ok: true,
        });
        await aiConversations.resolvePendingTurnAction({
          ...target,
          signedInSession: true,
          callId: card.callId,
          event: { type: "approval_response", callId: card.callId, approved: true },
        });
        expect(await run(turn.id, "waiting")).toBe("completed");
        expect(execute).toHaveBeenCalledTimes(1);
      } finally {
        execute.mockRestore();
        for (const spy of spies) spy.mockRestore();
        await f.cleanup();
      }
    },
  );

  test.each([
    { action: "code.label.set", kind: "the chat of a team", cards: 1 },
    { action: "code.secret.set", kind: "the chat of a team", cards: 0 },
    { action: "code.secret.set", kind: "a chat of their own agent", cards: 0 },
  ] as const)("a value that the model passes to $action, in $kind, is in $cards cards", async ({ action, kind, cards }) => {
    const f = await prepare(kind, false);
    const value = `example-${crypto.randomUUID()}`;
    const core = {
      ...formApp,
      appId: "core",
      appName: "Core",
      manifest: compileCapabilities(
        "core",
        defineCapabilities({
          protocolVersion: 2,
          actions: {
            [action]: {
              title: "Set a value",
              description: "Set a value",
              input: z.strictObject({ value: z.string().describe("Value") }),
              data: z.object({}),
              openWorld: false,
              destructive: false,
              approval: "none",
              idempotency: "required",
              run: async () => ok({ data: {} }),
            },
          },
        }),
      ).manifest,
    };
    const spies = [
      spyOn(registry, "listCapabilities").mockResolvedValue([core]),
      spyOn(aiModelAccess, "assertAllowed").mockResolvedValue(),
    ];
    const execute = spyOn(execution, "executeAiCapability").mockResolvedValue({ data: {} });
    try {
      await aiConversations.loadTools({ conversationId: f.conversation.id, names: [`core.${action}`] });
      const [called] = buildAiCapabilityHistoryCatalog([core]).filter((entry) => entry.name === `core.${action}`);
      if (!called) throw new Error("The catalog of the history misses the Action");
      const { turn } = await say(f);
      const status = await turnRunner(f, { name: called.providerName, args: { value } })(turn.id, "queue");
      expect(status).toBe(cards ? "waiting_for_action" : "completed");
      expect(execute).not.toHaveBeenCalled();
      const [stored] = await sql<{ calls: number; cards: number; approvals: number }[]>`SELECT
        (SELECT count(*)::int FROM ai.messages WHERE loop_id = ${turn.id} AND role = 'assistant' AND message::text LIKE ${`%${value}%`}) AS calls,
        (SELECT count(*)::int FROM ai.pending_actions AS card WHERE turn_id = ${turn.id}::uuid AND card::text LIKE ${`%${value}%`}) AS cards,
        (SELECT count(*)::int FROM approvals.requests AS request
          WHERE requester_ref LIKE ${`${turn.id}/%`} AND request::text LIKE ${`%${value}%`}) AS approvals`;
      // The model did pass it.
      expect(stored).toEqual({ calls: 1, cards, approvals: cards });
    } finally {
      execute.mockRestore();
      for (const spy of spies) spy.mockRestore();
      await f.cleanup();
    }
  });

  test.each([...KINDS])("a website that the person allowed in this chat, in %s", async (kind) => {
    const f = await prepare(kind, false);
    try {
      const { turn } = await say(f);
      await rememberAiToolApproval(
        { actorUserId: f.user.id },
        { toolName: AI_WEBSITE_APPROVAL_TOOL, approvalScope: "https://example.com", conversationId: f.conversation.id },
      );
      let asked = 0;
      const read = await authorizeWebRead("page", "https://example.com/plan", {
        actor: f.config.actor,
        conversationId: f.conversation.id,
        turnId: turn.id,
        requestApproval: async () => ++asked > 0,
      });
      const asks = kind === "the chat of a team";
      expect({ asked, withoutCard: read }).toEqual({ asked: asks ? 1 : 0, withoutCard: !asks });
    } finally {
      await f.cleanup();
    }
  });
});
