import { afterAll, beforeAll, expect, test } from "bun:test";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { defaultAgentId, memoryOwnerOf } from "./agents/agents.test-fixture";
import type { AiMemoryOwner } from "./agents/chat-memory-owner";
import { createPersonalAgent, makeDefaultAgent } from "./agents/personal-agents";
import {
  listAiPendingWorkflowPatterns,
  listAiTurnWorkflowEvidence,
  markAiWorkflowPatternReviewed,
  recordAiMemoryWorkflowEvidence,
} from "./memory-workflow-evidence";
import { createAiShortId } from "./short-id";
import { aiConversations } from "./store";

const insertOwner = async (suffix: string): Promise<AiMemoryOwner> => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
    VALUES (${`workflow-evidence-${suffix}`}, 'local', 'user', 'Workflow Evidence', ${`workflow-${suffix}@example.test`}, 'Workflow', 'Evidence')
    RETURNING id
  `;
  return memoryOwnerOf(row!.id);
};

const insertCompletedTurn = async ({ userId }: AiMemoryOwner): Promise<{ conversationId: string; turnId: string }> => {
  const [conversation] = await sql<{ id: string }[]>`
    INSERT INTO ai.conversations (short_id, agent_id, title)
    VALUES (${createAiShortId()}, ${await defaultAgentId(userId)}::uuid, 'Workflow evidence')
    RETURNING id
  `;
  const [turn] = await sql<{ id: string }[]>`
    INSERT INTO ai.turns (short_id, conversation_id, status, run_config, completed_at)
    VALUES (${createAiShortId()}, ${conversation!.id}::uuid, 'completed', ${JSON.stringify({ kind: "chat", input: [] })}::jsonb, now())
    RETURNING id
  `;
  return { conversationId: conversation!.id, turnId: turn!.id };
};

databaseSuite()("AI workflow evidence (integration)", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  beforeAll(async () => {
    database = await useMigratedDatabase("ai_workflow_evidence");
  });
  afterAll(() => database?.drop());
  test("counts idempotent successful receipts per user and reviews a three-turn pattern", async () => {
    const suffix = crypto.randomUUID();
    const firstUser = await insertOwner(`${suffix}-first`);
    const secondUser = await insertOwner(`${suffix}-second`);
    try {
      await sql`
        INSERT INTO ai.user_prefs (user_id, memory_learning_enabled)
        VALUES (${firstUser.userId}::uuid, TRUE), (${secondUser.userId}::uuid, TRUE)
        ON CONFLICT (user_id) DO UPDATE SET memory_learning_enabled = TRUE
      `;
      const turns = await Promise.all(Array.from({ length: 3 }, () => insertCompletedTurn(firstUser)));
      for (const turn of turns) {
        const receipt = {
          ...turn,
          capabilityId: "mail.conversation.search",
          resources: [{ ref: { type: "mail.mailbox", id: "Box123" }, title: "Accounting" }],
        };
        await recordAiMemoryWorkflowEvidence(receipt);
        await recordAiMemoryWorkflowEvidence(receipt);
      }

      expect(await listAiTurnWorkflowEvidence(secondUser, turns[0]!.turnId)).toEqual([]);
      expect(await listAiTurnWorkflowEvidence(firstUser, turns[0]!.turnId)).toHaveLength(1);
      const pattern = (await listAiPendingWorkflowPatterns(10)).find(
        (item) => item.userId === firstUser.userId && item.resourceRef.id === "Box123",
      );
      expect(pattern).toMatchObject({
        ...firstUser,
        capabilityId: "mail.conversation.search",
        resourceRef: { type: "mail.mailbox", id: "Box123" },
        resourceTitle: "Accounting",
        observationCount: 3,
      });
      expect(pattern?.turnIds).toHaveLength(3);
      await markAiWorkflowPatternReviewed(pattern!);
      expect((await listAiPendingWorkflowPatterns(10)).some((item) => item.userId === firstUser.userId)).toBe(false);
    } finally {
      await sql`DELETE FROM auth.users WHERE id IN (${firstUser.userId}::uuid, ${secondUser.userId}::uuid)`;
    }
  });

  test("a receipt that comes again changes the title, and its chat keeps its agent when the person chooses another default", async () => {
    const owner = await insertOwner(crypto.randomUUID());
    try {
      const turn = await insertCompletedTurn(owner);
      const record = (title: string) =>
        recordAiMemoryWorkflowEvidence({
          ...turn,
          capabilityId: "mail.conversation.search",
          resources: [{ ref: { type: "mail.mailbox", id: "BoxTitle" }, title }],
        });
      const stored = () =>
        sql`SELECT agent_id, resource_title FROM ai.memory_workflow_evidence WHERE turn_id = ${turn.turnId}::uuid`.values();
      await record("Accounting");
      await record("Invoices");
      expect(await stored()).toEqual([[owner.agentId, "Invoices"]]);
      const second = await createPersonalAgent({ userId: owner.userId, name: "Helper" });
      if (!second.ok) throw new Error(second.error.message);
      expect(await makeDefaultAgent({ userId: owner.userId, shortId: second.data.shortId })).toMatchObject({ ok: true });
      await record("Late");
      expect(await stored()).toEqual([[owner.agentId, "Late"]]);
    } finally {
      await sql`DELETE FROM ai.conversations WHERE agent_id IN (SELECT id FROM ai.agents WHERE owner_user_id = ${owner.userId}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id = ${owner.userId}::uuid`;
    }
  });

  test("archived receipts do not count or become examples, even when still unreviewed", async () => {
    const owner = await insertOwner(crypto.randomUUID());
    const { userId } = owner;
    try {
      const turns = [];
      for (let index = 0; index < 4; index += 1) {
        const turn = await insertCompletedTurn(owner);
        turns.push(turn);
        await recordAiMemoryWorkflowEvidence({
          ...turn,
          capabilityId: "mail.conversation.search",
          resources: [{ ref: { type: "mail.mailbox", id: "BoxArchived" }, title: "Accounting" }],
        });
      }
      const archived = turns[3]!;
      // Simulate old pending evidence left behind by archive before this fix.
      await sql`UPDATE ai.conversations SET archived_at = now() WHERE id = ${archived.conversationId}::uuid`;
      await sql`UPDATE ai.memory_workflow_evidence SET observed_at = now() + interval '1 second' WHERE turn_id = ${archived.turnId}::uuid`;
      expect(await listAiTurnWorkflowEvidence(owner, archived.turnId)).toEqual([]);
      const pattern = (await listAiPendingWorkflowPatterns(20)).find((item) => item.userId === userId);
      expect(pattern?.observationCount).toBe(3);
      expect(pattern?.turnIds).toHaveLength(3);
      expect(pattern?.turnIds).not.toContain(archived.turnId);
      await sql`DELETE FROM ai.conversations WHERE id = ${turns[0]!.conversationId}::uuid`;
      expect(await listAiTurnWorkflowEvidence(owner, turns[0]!.turnId)).toEqual([]);
      expect((await listAiPendingWorkflowPatterns(20)).some((item) => item.userId === userId)).toBe(false);
    } finally {
      await sql`DELETE FROM ai.conversations WHERE agent_id IN (SELECT id FROM ai.agents WHERE owner_user_id = ${userId}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test("does not record late workflow receipts from archived or deleted chats", async () => {
    const owner = await insertOwner(crypto.randomUUID());
    const { userId } = owner;
    try {
      const turn = await insertCompletedTurn(owner);
      expect(await aiConversations.archiveConversation({ conversationId: turn.conversationId, asker: { storedPersonId: userId } })).toEqual(
        {
          discardedQueuedMessages: 0,
        },
      );
      const receipt = {
        ...turn,
        capabilityId: "mail.conversation.search",
        resources: [{ ref: { type: "mail.mailbox", id: "BoxLate" } }],
      };
      await recordAiMemoryWorkflowEvidence(receipt);
      const [count] = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM ai.memory_workflow_evidence WHERE user_id = ${userId}::uuid
      `;
      expect(count?.count).toBe(0);
      await sql`DELETE FROM ai.conversations WHERE id = ${turn.conversationId}::uuid`;
      await expect(recordAiMemoryWorkflowEvidence(receipt)).resolves.toBeUndefined();
    } finally {
      await sql`DELETE FROM ai.conversations WHERE agent_id IN (SELECT id FROM ai.agents WHERE owner_user_id = ${userId}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });
});
