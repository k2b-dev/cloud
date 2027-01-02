import { afterAll, beforeAll, expect, test } from "bun:test";
import { Hono } from "hono";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { createAdminAiUsageRoutes } from "../api/admin-ai-usage";
import type { UserRequestActor } from "../contracts/shared";
import { sql } from "../runtime/clients";
import type { AuthContext } from "../server";
import { accounts } from "../services/accounts";
import { prepareAgents } from "./agents/agents.test-fixture";
import { addChat } from "./agents/chat-access.test-fixture";
import { exportChatTasks } from "./chat-task-export";
import { beginAiCall, finishAiCall } from "./inference-calls";
import { createAiShortId } from "./short-id";
import { aiConversations } from "./store";
import { createArchivedTaskExportFixture } from "./testing";
import type { AiModelProfile } from "./types";

const MODEL: AiModelProfile = {
  id: "example-private-chats",
  modelId: "example-private-chats",
  providerId: "example-private-chats",
  variantLabel: "Standard",
  description: "",
  icon: { kind: "provider" },
  showInPicker: true,
  label: "Example",
  provider: "openai",
  model: "provider/example",
  enabled: true,
  dataBoundary: "hosted",
  capabilities: [],
  pricing: { inputPerMillion: 1, outputPerMillion: 1 },
};

databaseSuite()("the administration of AI and private chats", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  const agents = prepareAgents();
  beforeAll(async () => {
    database = await useMigratedDatabase("private_chats_administration");
  });
  afterAll(async () => {
    await agents.cleanUp();
    await database?.drop();
  });

  test("Ada administers AI and manages the agent: of Ben's private chat she gets what he sent with his rating, and nothing else", async () => {
    const [ada, ben] = [await agents.addPerson("Ada"), await agents.addPerson("Ben")];
    await sql`UPDATE auth.users SET admin = true WHERE id = ${ada}::uuid`;
    const user = await accounts.users.get({ id: ada });
    if (!user) throw new Error("Ada is missing");
    const actor: UserRequestActor = { kind: "user", user };
    const support = await agents.addPrivateChats({
      grants: [
        { principal: { type: "user", userId: ada }, level: "admin" },
        { principal: { type: "user", userId: ben }, level: "read" },
      ],
    });

    /** Ben rates an answer in this chat, and a background run for it fails. Every text that Ben did not send says `word`. */
    const useChat = async (chatId: string, word: string, rating: string) => {
      await sql`UPDATE ai.conversations SET title = ${`Title ${word}`} WHERE id = ${chatId}::uuid`;
      const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status, model_profile_id, run_config)
        VALUES (${createAiShortId()}, ${chatId}::uuid, 'completed', ${MODEL.id}, '{"kind":"chat"}') RETURNING id`;
      const message = { role: "assistant", content: [{ type: "text", text: `Answer ${word}` }] };
      await sql`INSERT INTO ai.messages (short_id, conversation_id, seq, kind, role, message, loop_id, feedback_rating, feedback_reasons,
          feedback_comment, feedback_updated_at)
        VALUES (${createAiShortId()}, ${chatId}::uuid, 1, 'message', 'assistant', ${JSON.stringify(message)}::text::jsonb, ${turn!.id}, -1, ARRAY['incorrect'],
          ${rating}, now())`;
      const context = { task: "example", userId: ben, conversationId: chatId, turnId: turn!.id };
      const answer = await beginAiCall(MODEL, { ...context, requestId: crypto.randomUUID(), kind: "chat" }, 1, 1);
      await finishAiCall(answer.id, { input: 1, output: 1 }, "ok");
      const run = await beginAiCall(MODEL, { ...context, requestId: crypto.randomUUID(), kind: "background" }, 1, 1);
      await finishAiCall(run.id, undefined, "failed", { error: `Not valid: ${word}` });
      await aiConversations.recordEnrichmentRun({
        conversationId: chatId,
        status: "failed",
        trigger: "scheduled",
        error: `Not valid: ${word}`,
      });
      return run.id;
    };
    const secret = await addChat({ agentId: support.id, privateTo: ben });
    const ordinary = await addChat({ userId: ben });
    const secretRun = await useChat(secret, "SECRET", "Ben's own words about the private chat");
    const ordinaryRun = await useChat(ordinary, "ORDINARY", "Ben's own words about the other chat");
    await createArchivedTaskExportFixture(sql, { conversationId: secret, ownerUserId: ben, shortId: "ExTask" });

    const app = new Hono<AuthContext>().route(
      "/",
      createAdminAiUsageRoutes(async (c, next) => {
        c.set("actor", actor);
        await next();
      }),
    );
    const read = async (path: string) => {
      const response = await app.request(path);
      expect({ path, status: response.status }).toEqual({ path, status: 200 });
      return response.text();
    };
    const query = `range=24h&modelId=${MODEL.id}`;
    const answers: Record<string, string> = {
      report: await read(`/report?${query}`),
      feedback: await read(`/report/feedback?${query}`),
      runs: await read(`/report/runs?${query}`),
      "the failed run": await read(`/runs/background/${secretRun}`),
      "the failed run of the other chat": await read(`/runs/background/${ordinaryRun}`),
      "background jobs": JSON.stringify(await aiConversations.getEnrichmentOverview()),
      "exported tasks": JSON.stringify(await exportChatTasks(actor, { all: true })),
    };
    for (const [name, text] of Object.entries(answers)) expect({ name, secret: text.includes("SECRET") }).toEqual({ name, secret: false });

    // What Ben sent himself stays, and the failure stays countable.
    const { items } = JSON.parse(answers.feedback!) as { items: { conversationId: string }[] };
    expect(items).toHaveLength(2);
    expect(items.find((item) => item.conversationId === secret)).toMatchObject({
      conversationTitle: null,
      reasons: ["incorrect"],
      comment: "Ben's own words about the private chat",
    });
    expect(JSON.parse(answers["the failed run"]!)).toMatchObject({ status: "failed", errorCode: "ai_provider_call_failed", error: null });
    const overview = await aiConversations.getEnrichmentOverview();
    expect(overview.recentRuns.find((run) => run.conversationId === secret)).toMatchObject({
      status: "failed",
      conversationTitle: null,
      error: null,
    });
    expect((await exportChatTasks(actor, { all: true })).items[0]?.targetChat.title).toBe("");

    // Nothing of the rating leads to the chat.
    const [{ short_id }] = await sql<[{ short_id: string }]>`SELECT short_id FROM ai.conversations WHERE id = ${secret}::uuid`;
    for (const link of [short_id, "/app/assistant"]) expect(answers.feedback).not.toContain(link);

    // Every other chat is shown as before.
    expect(items.find((item) => item.conversationId === ordinary)).toMatchObject({ conversationTitle: "Title ORDINARY" });
    expect(JSON.parse(answers["the failed run of the other chat"]!)).toMatchObject({ error: "Not valid: ORDINARY" });
    expect(overview.recentRuns.find((run) => run.conversationId === ordinary)).toMatchObject({
      conversationTitle: "Title ORDINARY",
      error: "Not valid: ORDINARY",
    });
  });
});
