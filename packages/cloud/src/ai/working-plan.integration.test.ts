import { afterAll, beforeAll, expect, test } from "bun:test";
import { migrate as migrateAudit } from "../../../../apps/cloud/services/core/src/migrate/core/audit";
import { migrate as migrateAuth } from "../../../../apps/cloud/services/core/src/migrate/core/auth";
import { migrate as migrateEvents } from "../../../../apps/cloud/services/core/src/migrate/core/events";
import { databaseSuite, useFreshDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { migrateCloudAgents } from "./agents/agents-migrate";
import { migrateCloudAi } from "./migrate";
import { aiConversations } from "./store";
import type { AiTodoPlan } from "./todo-contracts";

databaseSuite()("working plan and execution budget in disposable Postgres", () => {
  const userId = crypto.randomUUID();
  let fresh: Awaited<ReturnType<typeof useFreshDatabase>>;
  afterAll(async () => {
    await sql.close();
    await fresh?.drop();
  });
  beforeAll(async () => {
    fresh = await useFreshDatabase("working_plan");
    await migrateAuth();
    await migrateAudit();
    await sql`CREATE SCHEMA settings`;
    await sql`CREATE TABLE settings.entries(key text PRIMARY KEY,value text)`;
    await migrateEvents();
    await migrateCloudAi();
    await migrateCloudAgents();
    await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES(${userId},'plan-fixture','local','user')`;
  });
  test("plan survives compaction and fork, rolls back on retry, ignores failed updates", async () => {
    const chat = await aiConversations.createConversation({ asker: { storedPersonId: userId } });
    const store = aiConversations.createSessionStore({ conversationId: chat.id, modelId: "fixture" });
    const plan: AiTodoPlan = { todos: [{ id: "check", content: "Check the data", status: "pending" }] };
    await store.append({ role: "tool_result", callId: "one", name: "todo_write", result: plan });
    const checkpoint = (await aiConversations.listMessages({ conversationId: chat.id })).at(-1)!;
    await aiConversations.compactMessages({
      conversationId: chat.id,
      checkpointSeq: checkpoint.seq,
      summary: { role: "assistant", content: [{ type: "text", text: "A short handoff" }], stopReason: "stop" },
    });
    const fork = await aiConversations.forkConversation({
      sourceConversationId: chat.id,
      asker: { storedPersonId: userId },
      throughSeq: checkpoint.seq,
    });
    expect((await aiConversations.getConversationUnchecked({ conversationId: fork.id }))?.todoPlan?.todos).toEqual(plan.todos);
    expect(JSON.stringify(await aiConversations.listContextMessages({ conversationId: fork.id }))).toContain("Check the data");
    expect(await aiConversations.getConversation({ conversationId: chat.id, asker: { storedPersonId: crypto.randomUUID() } })).toBeNull();
    await store.append({ role: "tool_result", callId: "bad", name: "todo_write", result: { todos: [] }, isError: true });
    expect((await aiConversations.getConversationUnchecked({ conversationId: chat.id }))?.todoPlan?.todos).toEqual(plan.todos);
    await store.append({ role: "tool_result", callId: "clear", name: "todo_write", result: { todos: [] } });
    expect((await aiConversations.getConversationUnchecked({ conversationId: chat.id }))?.todoPlan?.todos).toEqual([]);
    const last = (await aiConversations.listMessages({ conversationId: chat.id })).at(-1)!;
    await aiConversations.truncateMessagesFrom({ conversationId: chat.id, fromSeq: last.seq });
    expect((await aiConversations.getConversationUnchecked({ conversationId: chat.id }))?.todoPlan?.todos).toEqual(plan.todos);
  });
  test("zero budget has no deadline, lease reclaim keeps the original budget", async () => {
    for (const budget of [0, 30 * 60_000]) {
      const chat = await aiConversations.createConversation({ asker: { storedPersonId: userId } });
      const { turn } = await aiConversations.submitChatTurn({
        conversationId: chat.id,
        modelId: "fixture",
        runConfig: { kind: "chat", input: "work", toolSource: { kind: "none" } },
        userMessage: { role: "user", content: [{ type: "text", text: "work" }] },
      });
      const claim = await aiConversations.claimTurn({
        conversationId: chat.id,
        turnId: turn.id,
        from: "queue",
        leaseOwner: "fixture",
        leaseMs: 45000,
        maxAttempts: 5,
        runBudgetMs: budget,
      });
      expect(claim?.turn.runBudgetMs).toBe(budget);
      expect(claim?.turn.deadline === null).toBe(budget === 0);
      await sql`UPDATE ai.turns SET lease_expires_at=now()-interval '1 second' WHERE id=${turn.id}`;
      const resumed = await aiConversations.claimTurn({
        conversationId: chat.id,
        turnId: turn.id,
        from: "queue",
        leaseOwner: "fixture-2",
        leaseMs: 45000,
        maxAttempts: 5,
        runBudgetMs: 60000,
      });
      expect(resumed?.turn.runBudgetMs).toBe(budget);
      expect(resumed?.turn.deadline).toBe(claim?.turn.deadline);
    }
  });
});
