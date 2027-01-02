// What the start of Core still does with chats from before agents (#7686). It asks them for their person, who stands at the
// chat itself until the changeover. A new database never had this column, and the same start must work there too.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { approvalArgsDigest, approvalReviewDigest, approvals } from "../services/approvals";
import { settleBackgroundIndexBuilds } from "../services/concurrent-index";
import { prepareAgents } from "./agents/agents.test-fixture";
import { addChat } from "./agents/chat-access.test-fixture";
import { hasChatsFromBefore } from "./agents/chats-migrate";
import { toChatsFromBefore } from "./agents/former-chats.test-fixture";
import { migrateCloudAi } from "./migrate";
import { createAiShortId } from "./short-id";
import { aiConversations } from "./store";

databaseSuite()("the start of Core with chats from before agents", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  beforeAll(async () => {
    database = await useMigratedDatabase("former_chats");
  });
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await database?.drop();
  }, 60_000);

  const addFormerChat = async (userId: string) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO ai.conversations (short_id, title, created_by_user_id)
      VALUES (${createAiShortId()}, 'Former chat', ${userId}::uuid) RETURNING id`;
    return row!.id;
  };
  const addTurn = async (chat: string, status: string) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status, deadline, completed_at)
      VALUES (${createAiShortId()}, ${chat}::uuid, ${status}, now() + interval '1 hour', ${status === "completed" ? new Date() : null})
      RETURNING id`;
    return row!.id;
  };

  // The new form comes first, because the way back to the former one holds for the whole database.
  describe.each(["new", "former"] as const)("in a %s database", (form) => {
    const former = form === "former";
    const add = (userId: string) => (former ? addFormerChat(userId) : addChat({ userId }));
    beforeAll(async () => {
      if (former) await toChatsFromBefore();
      expect(await hasChatsFromBefore(sql)).toBe(former);
    });

    test("a waiting message without an author belongs to the person of its chat", async () => {
      const [anna, ben] = [await agents.addPerson("Anna"), await agents.addPerson("Ben")];
      const chat = await add(anna);
      const message = async (submission: object, origin: object | null) => {
        const [row] = await sql<{ id: string }[]>`INSERT INTO ai.queued_messages (id, conversation_id, submission, content, origin)
          VALUES (${crypto.randomUUID()}::uuid, ${chat}::uuid, ${JSON.stringify(submission)}::text::jsonb, '[]'::jsonb,
            ${origin && JSON.stringify(origin)}::text::jsonb) RETURNING id`;
        return row!.id;
      };
      const person = (id: string) => ({ kind: "person", id });
      const automation = { kind: "automation", id: crypto.randomUUID() };
      const ids = {
        nobody: await message({}, null),
        "the run names Ben": await message({ runConfig: { actor: { kind: "user", user: { id: ben } } } }, null),
        "an automation": await message({}, automation),
        "the run names an automation": await message(
          { runConfig: { writerOrigin: automation, actor: { kind: "user", user: { id: ben } } } },
          null,
        ),
      };
      await migrateCloudAi();
      const stored = async (id: string) =>
        (await sql`SELECT origin, author_user_id, automation_source FROM ai.queued_messages WHERE id = ${id}::uuid`.values())[0];
      const unknown = [null, null, null];
      const automated = [automation, null, `automation:${automation.id}`];
      expect(await stored(ids.nobody)).toEqual(former ? [person(anna), anna, null] : unknown);
      expect(await stored(ids["the run names Ben"])).toEqual(former ? [person(ben), ben, null] : unknown);
      expect(await stored(ids["an automation"])).toEqual(automated);
      expect(await stored(ids["the run names an automation"])).toEqual(former ? automated : unknown);
    });

    test("nothing from before learning was on by default is learned afterward", async () => {
      const [anna, ben] = [await agents.addPerson("Anna"), await agents.addPerson("Ben")];
      await sql`INSERT INTO ai.user_prefs (user_id, memory_learning_enabled) VALUES (${ben}::uuid, true)`;
      const turns = [await addTurn(await add(anna), "completed"), await addTurn(await add(ben), "completed")];
      const learned = async () =>
        Promise.all(
          turns.map(async (id) => (await sql`SELECT memory_learned_at IS NOT NULL FROM ai.turns WHERE id = ${id}::uuid`.values())[0]![0]),
        );
      await sql`ALTER TABLE ai.user_prefs DROP COLUMN memory_learning_chosen_at`.simple();
      expect(await learned()).toEqual([false, false]);
      // Ben had chosen it. In a new database there is nothing from before, so nothing is marked.
      await migrateCloudAi();
      expect(await learned()).toEqual([former, false]);
    });

    test("a question that waits gets its request, with the digests and the time that it had", async () => {
      const anna = await agents.addPerson("Anna");
      const conversationId = await add(anna);
      const turnId = await addTurn(conversationId, "waiting_for_action");
      const args = { z: "last", a: { second: 2, first: 1 } };
      const review = { message: "Write this item?" };
      const question = { conversationId, turnId, callId: "former" };
      await aiConversations.savePendingTurnAction({
        ...question,
        kind: "custom_approval",
        status: "pending",
        name: "demo.item.write",
        args,
        review,
        message: "Write item?",
        approvalScope: "one",
        allowAlways: false,
        allowChat: true,
        resolvedEvent: null,
      });
      const requestId = async () => (await aiConversations.getPendingTurnAction(question))?.approvalId;
      await migrateCloudAi();
      const id = await requestId();
      if (!former) return expect(id).toBeUndefined();
      const request = await approvals.get(id!);
      expect(request).toMatchObject({
        appId: "demo",
        action: "item.write",
        assurance: "standard",
        requesterRef: `${turnId}/former`,
        requesterTitle: "Former chat",
        subjectId: anna,
        approverUserId: anna,
        argsDigest: approvalArgsDigest(args),
        reviewDigest: approvalReviewDigest(review),
      });
      const [turn] = await sql<{ deadline: Date }[]>`SELECT deadline FROM ai.turns WHERE id = ${turnId}::uuid`;
      expect(request!.expiresAt).toEqual(turn!.deadline);
      await migrateCloudAi();
      expect(await requestId()).toBe(id);
      await aiConversations.clearPendingTurnActions({ conversationId, turnId });
      expect(await approvals.get(id!)).toMatchObject({ status: "cancelled" });
    });

    test("the former text in the input stays until the changeover takes it", async () => {
      const columns = () =>
        sql`SELECT attname FROM pg_attribute WHERE attrelid = 'ai.conversations'::regclass AND attname LIKE 'draft_%' AND NOT attisdropped
          ORDER BY 1`.values();
      await migrateCloudAi();
      expect(await columns()).toEqual(former ? [["draft_content"], ["draft_revision"], ["draft_updated_at"]] : []);
    });
  });
});
