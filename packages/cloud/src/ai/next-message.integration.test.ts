import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import type { Provider } from "@k2b/nessi";
import { AI_NOTIFICATIONS } from "../../../../apps/cloud/services/core/src/ai-notifications";
import { databaseSuite } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { buildEnrichmentTranscript } from "./enrich";
import { AiTurnExecutor } from "./executor";
import { migrateCloudAi } from "./migrate";
import { aiModelAccess } from "./model-access";
import { aiModelFixture, aiSettingsFixture } from "./model-fixture";
import * as nextMessageStore from "./next-message-store";
import { dismissAiNextMessage, saveAiNextMessage } from "./next-message-store";
import { aiUserPrefs } from "./prefs";
import type { AiWireEvent } from "./protocol";
import { publicAiStoredMessages } from "./public-projection";
import { userResourceContext } from "./resource-context.test-fixture";
import * as settings from "./settings";
import { createAiShortId } from "./short-id";
import { aiConversations } from "./store";
import * as stream from "./stream";
import { loadAiStreamState } from "./stream";
import { assistantVisibleTextFromMessage } from "./timeline";

const frozen = "2026-11-07T09:00:00.000Z";
const suggestion = "Ja, entwirf die Antwort an Jana";
databaseSuite()("next message storage and projections", () => {
  const users: string[] = [];
  const chats: string[] = [];
  beforeAll(async () => {
    await migrateCloudAi();
  });
  afterAll(async () => {
    for (const id of chats) await sql`DELETE FROM ai.conversations WHERE id = ${id}::uuid`;
    for (const id of users) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });
  const person = async () => {
    const uid = `next-message-${crypto.randomUUID()}`;
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
      VALUES (${uid}, 'local', 'user', 'Jana Fixture', ${`${uid}@example.test`}, 'Jana', 'Fixture') RETURNING id`;
    users.push(row!.id);
    return row!.id;
  };
  const fixture = async () => {
    const userId = await person();
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: userId } });
    chats.push(conversation.id);
    const turnId = crypto.randomUUID();
    const messageId = createAiShortId();
    const runConfig = { kind: "chat", signedInSession: true, actor: userResourceContext({ type: "user", userId }).actor };
    await sql`INSERT INTO ai.turns (id, short_id, conversation_id, status, run_config, created_at)
      VALUES (${turnId}::uuid, ${createAiShortId()}, ${conversation.id}::uuid, 'running', ${JSON.stringify(runConfig)}::text::jsonb, ${frozen}::timestamptz)`;
    await sql`INSERT INTO ai.messages (short_id, conversation_id, seq, kind, role, message, search_text, loop_id, created_at)
      VALUES (${messageId}, ${conversation.id}::uuid, 1, 'message', 'assistant',
      ${JSON.stringify({ role: "assistant", content: [{ type: "text", text: "Soll ich Jana antworten?" }], stopReason: "stop" })}::text::jsonb,
      'Soll ich Jana antworten?', ${turnId}, ${frozen}::timestamptz)`;
    const input = { conversationId: conversation.id, turnId, userId, text: suggestion };
    const complete = () => sql`UPDATE ai.turns SET status = 'completed', completed_at = ${frozen}::timestamptz WHERE id = ${turnId}::uuid`;
    const read = async (viewer: string | null = userId) =>
      publicAiStoredMessages(await aiConversations.listMessages({ conversationId: conversation.id }), conversation, viewer, {
        locale: "de",
      });
    return { userId, conversation, turnId, messageId, input, complete, read };
  };

  test("migration adds the suggestion JSON to both history tables", async () => {
    const rows = await sql<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'ai' AND table_name IN ('messages', 'task_messages')
        AND column_name = 'suggested_next_message' ORDER BY table_name`;
    expect(rows).toEqual([
      { table_name: "messages", column_name: "suggested_next_message" },
      { table_name: "task_messages", column_name: "suggested_next_message" },
    ]);
  });

  test.each(["ok", "save failure", "hosted", "fallback", "denied", "disabled", "opt-out", "no suggestion"])(
    "finishes before a separate Light inference (%s)",
    async (scenario) => {
      const userId = await person();
      await aiUserPrefs.update(userId, { suggestNextMessage: scenario !== "disabled", memoryEnabled: false, memoryLearningEnabled: false });
      const conversation = await aiConversations.createConversation({ asker: { storedPersonId: userId } });
      chats.push(conversation.id);
      const { turn } = await aiConversations.submitChatTurn({
        conversationId: conversation.id,
        modelId: "chat",
        runConfig: {
          kind: "chat",
          input: "Was hat Jana gefragt?",
          signedInSession: true,
          actor: userResourceContext({ type: "user", userId }).actor,
          toolSource: { kind: "default" },
        },
        userMessage: { role: "user", content: [{ type: "text", text: "Was hat Jana gefragt?" }] },
      });
      const claim = await aiConversations.claimTurn({
        conversationId: conversation.id,
        turnId: turn.id,
        leaseOwner: "suggestion-save-test",
        leaseMs: 30_000,
        from: "queue",
        maxAttempts: 1,
        runBudgetMs: 60_000,
      });
      expect(claim).not.toBeNull();
      const provider: Provider = {
        name: "frozen",
        family: "openai-compatible",
        model: "fixture",
        capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: true },
        stream: async function* (request) {
          expect(request.tools?.some((tool) => tool.name === "suggest_next_message") ?? false).toBe(false);
          yield { type: "block_end", blockId: "answer", index: 0, block: { type: "text", text: "Soll ich Jana antworten?" } };
          yield { type: "usage", usage: { input: 10, output: 10, total: 20 }, finishReason: "stop" };
        },
      };
      const generated: string[] = [];
      const modelAccess = spyOn(aiModelAccess, "assertAllowed").mockImplementation(async (id) => {
        if (scenario === "denied" && id === "light") throw new Error("No access");
      });
      const resolve = spyOn(settings, "resolveAiModel").mockResolvedValue({
        model: { id: "light", class: scenario === "fallback" ? "balanced" : "fast" },
        profile: aiModelFixture({ id: "light", modelId: "light", dataBoundary: scenario === "hosted" ? "hosted" : "private" }),
        provider: {
          ...provider,
          model: "light",
          stream: async function* (request) {
            generated.push(JSON.stringify(request.messages));
            expect(events.at(-1)?.type).toBe("turn_finished");
            if (scenario === "opt-out") await aiUserPrefs.update(userId, { suggestNextMessage: false });
            yield {
              type: "block_end",
              blockId: "result",
              index: 0,
              block: { type: "text", text: JSON.stringify({ text: scenario === "no suggestion" ? null : suggestion }) },
            };
            yield { type: "usage", usage: { input: 10, output: 10, total: 20 }, finishReason: "stop" };
          },
        },
      });
      const notify = spyOn(stream, "publishAiSuggestionSaved").mockResolvedValue();
      const save = spyOn(nextMessageStore, "saveAiNextMessage");
      if (scenario === "save failure") save.mockRejectedValue(new Error("Frozen storage failure"));
      const events: AiWireEvent[] = [];
      const publish = spyOn(stream, "publishAiWireEvent").mockImplementation(async (event) => {
        events.push(event);
      });
      try {
        await new AiTurnExecutor({
          leaseOwner: "suggestion-save-test",
          heartbeatMs: 5_000,
          enqueueContinuation: async () => {},
          validateTurn: async () => ({
            settings: aiSettingsFixture(),
            resolved: { model: { id: "chat" }, profile: aiModelFixture(), provider },
          }),
        }).run({ conversationId: conversation.id, turnId: turn.id, claim: claim!, signal: new AbortController().signal });
        const runs = ["ok", "save failure", "opt-out", "no suggestion"].includes(scenario);
        expect(generated).toHaveLength(runs ? 1 : 0);
        if (runs) {
          expect(generated[0]).toContain("Was hat Jana gefragt?");
          expect(generated[0]).toContain("Soll ich Jana antworten?");
          expect(resolve.mock.calls.at(-1)?.[1]).toEqual({ class: "fast" });
        }
        expect(save).toHaveBeenCalledTimes(runs && scenario !== "no suggestion" ? 1 : 0);
        expect(notify).toHaveBeenCalledTimes(scenario === "ok" ? 1 : 0);
        const [stored] = await sql<{ actor_kind: string; actor_id: string; config_type: string }[]>`
        SELECT run_config->'actor'->>'kind' AS actor_kind, run_config->'actor'->'user'->>'id' AS actor_id,
          jsonb_typeof(run_config) AS config_type FROM ai.turns WHERE id = ${turn.id}::uuid`;
        expect(stored).toEqual({ actor_kind: "user", actor_id: userId, config_type: "object" });
        const messages = await publicAiStoredMessages(
          await aiConversations.listMessages({ conversationId: conversation.id }),
          conversation,
          userId,
          { locale: "de" },
        );
        const answer = messages.find((message) => message.message.role === "assistant");
        expect(answer?.suggestedNextMessage).toEqual(scenario !== "ok" ? undefined : { text: suggestion, dismissedAt: null });
        expect(events).toContainEqual(expect.objectContaining({ type: "turn_finished", status: "completed" }));
        expect((await aiConversations.getTurn({ conversationId: conversation.id, turnId: turn.id }))?.status).toBe("completed");
      } finally {
        resolve.mockRestore();
        notify.mockRestore();
        modelAccess.mockRestore();
        save.mockRestore();
        publish.mockRestore();
      }
    },
  );

  test("stores only the first suggestion and projects it to its trigger person on reload", async () => {
    const f = await fixture();
    const [turn] = await sql<{ actor_kind: string; actor_id: string; config_type: string }[]>`
      SELECT run_config->'actor'->>'kind' AS actor_kind, run_config->'actor'->'user'->>'id' AS actor_id,
        jsonb_typeof(run_config) AS config_type FROM ai.turns WHERE id = ${f.turnId}::uuid`;
    expect(turn).toEqual({ actor_kind: "user", actor_id: f.userId, config_type: "object" });
    expect(await saveAiNextMessage(f.input)).toBe(false);
    await f.complete();
    expect(await saveAiNextMessage(f.input)).toBe(true);
    const [stored] = await sql<{ metadata_type: string; text: string }[]>`
      SELECT jsonb_typeof(suggested_next_message) AS metadata_type, suggested_next_message->>'text' AS text
      FROM ai.messages WHERE short_id = ${f.messageId}`;
    expect(stored).toEqual({ metadata_type: "object", text: suggestion });
    expect(await saveAiNextMessage({ ...f.input, text: "Second suggestion must not replace the first" })).toBe(false);
    expect((await f.read())[0]?.suggestedNextMessage).toEqual({ text: suggestion, dismissedAt: null });
    expect((await f.read(await person()))[0]?.suggestedNextMessage).toBeUndefined();
    expect((await f.read(null))[0]?.suggestedNextMessage).toBeUndefined();
    expect((await loadAiStreamState(f.conversation, f.userId, { locale: "de" })).messages[0]?.suggestedNextMessage?.text).toBe(suggestion);
    expect((await loadAiStreamState(f.conversation, undefined, { locale: "de" })).messages[0]?.suggestedNextMessage).toBeUndefined();
  });

  test("a suggestion stored as a placeholder or shorter than six characters never reaches the composer", async () => {
    for (const text of ["null", "ok"]) {
      const f = await fixture();
      // Saved before the rules held: the read applies them again.
      await f.complete();
      await saveAiNextMessage({ ...f.input, text });
      expect((await f.read())[0]?.suggestedNextMessage).toBeUndefined();
      expect((await loadAiStreamState(f.conversation, f.userId, { locale: "de" })).messages[0]?.suggestedNextMessage).toBeUndefined();
    }
  });

  test("dismiss is personal, idempotent and survives a reload", async () => {
    const f = await fixture();
    await f.complete();
    await saveAiNextMessage(f.input);
    const input = { conversationId: f.conversation.id, messageShortId: f.messageId, userId: f.userId };
    expect(await dismissAiNextMessage({ ...input, userId: await person() })).toBe(false);
    expect(await dismissAiNextMessage(input)).toBe(true);
    const dismissedAt = (await f.read())[0]?.suggestedNextMessage?.dismissedAt;
    expect(Number.isFinite(Date.parse(dismissedAt ?? ""))).toBe(true);
    expect(await dismissAiNextMessage(input)).toBe(true);
    expect((await f.read())[0]?.suggestedNextMessage?.dismissedAt).toBe(dismissedAt);
  });

  test.each(["failed", "aborted", "waiting_for_action"])("never projects a %s turn", async (status) => {
    const f = await fixture();
    await f.complete();
    await saveAiNextMessage(f.input);
    await sql`UPDATE ai.turns SET status = ${status} WHERE id = ${f.turnId}::uuid`;
    expect((await f.read())[0]?.suggestedNextMessage).toBeUndefined();
  });

  test.each(["stop", "redirect", "approval", "question", "queue"])("does not store after %s", async (kind) => {
    const f = await fixture();
    if (kind === "stop") await sql`UPDATE ai.turns SET cancel_requested_at = ${frozen}::timestamptz WHERE id = ${f.turnId}::uuid`;
    if (kind === "redirect")
      await sql`INSERT INTO ai.turn_steers (conversation_id, turn_id, seq, client_request_id, text, status)
      VALUES (${f.conversation.id}::uuid, ${f.turnId}::uuid, 1, 'fixture', 'Andere Aufgabe', 'consumed')`;
    if (kind === "approval" || kind === "question")
      await sql`INSERT INTO ai.pending_actions (turn_id, conversation_id, call_id, kind, tool_name, args, approval_scope, status)
      VALUES (${f.turnId}::uuid, ${f.conversation.id}::uuid, 'fixture', ${kind === "approval" ? "approval" : "client_tool"},
      ${kind === "approval" ? "send" : "survey"}, '{}'::jsonb, 'fixture', 'pending')`;
    if (kind === "queue")
      await sql`INSERT INTO ai.queued_messages (id, conversation_id, content, submission)
      VALUES (${crypto.randomUUID()}::uuid, ${f.conversation.id}::uuid, '[]'::jsonb, '{}'::jsonb)`;
    await f.complete();
    await saveAiNextMessage(f.input);
    expect((await f.read())[0]?.suggestedNextMessage).toBeUndefined();
    const [row] = await sql`SELECT suggested_next_message FROM ai.messages WHERE short_id = ${f.messageId}`;
    expect(row?.suggested_next_message).toBeNull();
  });

  test("a newer message invalidates the previous answer's suggestion", async () => {
    const f = await fixture();
    await f.complete();
    await saveAiNextMessage(f.input);
    await sql`INSERT INTO ai.messages (short_id, conversation_id, seq, kind, role, message, search_text)
      VALUES (${createAiShortId()}, ${f.conversation.id}::uuid, 2, 'message', 'user', '{"role":"user","content":[{"type":"text","text":"Andere Frage"}]}'::jsonb, 'Andere Frage')`;
    expect((await f.read())[0]?.suggestedNextMessage).toBeUndefined();
  });

  test("preference defaults on and explicit off survives unrelated saves", async () => {
    const userId = await person();
    expect((await aiUserPrefs.get(userId)).suggestNextMessage).toBe(true);
    expect((await aiUserPrefs.update(userId, { suggestNextMessage: false })).suggestNextMessage).toBe(false);
    expect((await aiUserPrefs.update(userId, { memoryEnabled: false })).suggestNextMessage).toBe(false);
    expect((await aiUserPrefs.update(userId, { suggestNextMessage: true })).suggestNextMessage).toBe(true);
  });

  test("answer text export excludes the private composer field", async () => {
    const f = await fixture();
    await f.complete();
    await saveAiNextMessage(f.input);
    const [answer] = await f.read();
    expect(answer?.suggestedNextMessage?.text).toBe(suggestion);
    expect(assistantVisibleTextFromMessage(answer!.message)).toBe("Soll ich Jana antworten?");
    expect(JSON.stringify(await aiConversations.listContextMessages({ conversationId: f.conversation.id }))).not.toContain(suggestion);
  });
  test("title enrichment never reads suggestions", async () => {
    const f = await fixture();
    await f.complete();
    await saveAiNextMessage(f.input);
    expect(buildEnrichmentTranscript(await f.read())).toBe("assistant: Soll ich Jana antworten?");
  });
  test("message search never indexes suggestions", async () => {
    const f = await fixture();
    await f.complete();
    await saveAiNextMessage(f.input);
    expect((await aiConversations.searchConversationMessages({ conversationId: f.conversation.id, query: "entwirf" })).messages).toEqual(
      [],
    );
    expect(
      (await aiConversations.searchConversationMessages({ conversationId: f.conversation.id, query: "antworten" })).messages,
    ).toHaveLength(1);
  });
  test("completion notifications accept only a chat id and use fixed text", async () => {
    const f = await fixture();
    await f.complete();
    await saveAiNextMessage(f.input);
    const data = AI_NOTIFICATIONS.turnCompleted.data.parse({
      conversationId: f.conversation.shortId,
      suggestedNextMessage: (await f.read())[0]?.suggestedNextMessage,
    });
    expect(data).toEqual({ conversationId: f.conversation.shortId });
    expect(JSON.stringify(await AI_NOTIFICATIONS.turnCompleted.render(data, { locale: "de" }))).not.toContain(suggestion);
  });
});
