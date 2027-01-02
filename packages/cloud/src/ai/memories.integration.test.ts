import { afterAll, beforeAll, expect, test } from "bun:test";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { defaultAgentId, memoryOwnerOf } from "./agents/agents.test-fixture";
import type { AiMemoryOwner } from "./agents/chat-memory-owner";
import { aiMemories, formatAiMemories, isAiMemoryBm25CapabilityError } from "./memories";
import { AI_SHORT_ID_PATTERN, createAiShortId } from "./short-id";

/** A person with their default agent. */
const insertOwner = async (): Promise<AiMemoryOwner> => {
  const suffix = crypto.randomUUID();
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
    VALUES (${`ai-memory-${suffix}`}, 'local', 'user', 'AI Memory Test', ${`ai-memory-${suffix}@example.test`}, 'AI', 'Memory')
    RETURNING id
  `;
  return memoryOwnerOf(row!.id);
};

const insertConversation = async ({ userId }: AiMemoryOwner, title: string): Promise<string> => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO ai.conversations (short_id, agent_id, title)
    VALUES (${createAiShortId()}, ${await defaultAgentId(userId)}::uuid, ${title})
    RETURNING id
  `;
  return row!.id;
};

const insertRecentMemories = async (owner: AiMemoryOwner): Promise<void> => {
  for (let index = 0; index < 21; index += 1) {
    await aiMemories.create({ ...owner, kind: "fact", content: `Ordinary durable fact ${index}.` });
  }
};

databaseSuite()("aiMemories (integration)", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  beforeAll(async () => {
    database = await useMigratedDatabase("ai_memories");
  });
  afterAll(() => database?.drop());
  test("owns, searches, updates, pins, and soft-deletes atomic memories", async () => {
    const firstUser = await insertOwner();
    const secondUser = await insertOwner();
    try {
      const fact = await aiMemories.create({ ...firstUser, kind: "fact", content: "Studies computer science at Uni Ulm." });
      const preference = await aiMemories.create({
        ...firstUser,
        kind: "preference",
        content: "  Prefers   concise German answers. ",
      });
      await aiMemories.create({ ...secondUser, kind: "fact", content: "Studies chemistry." });

      expect(fact.shortId).toMatch(AI_SHORT_ID_PATTERN);
      expect(preference.shortId).toMatch(AI_SHORT_ID_PATTERN);
      expect((await aiMemories.list({ ...firstUser })).map((memory) => memory.id)).toEqual([preference.id, fact.id]);
      expect((await aiMemories.list({ ...firstUser, query: "German" })).map((memory) => memory.id)).toEqual([preference.id]);
      expect(await aiMemories.get(secondUser, fact.id)).toBeNull();
      expect((await aiMemories.list({ ...firstUser, limit: 1, offset: 1 })).map((row) => row.id)).toEqual([fact.id]);
      expect(await aiMemories.list({ ...firstUser, query: "German", limit: 1, offset: 1 })).toEqual([]);
      for (const offset of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        await expect(aiMemories.list({ ...firstUser, offset })).rejects.toThrow("Memory offset must be a nonnegative integer.");
        await expect(aiMemories.list({ ...firstUser, query: "German", offset })).rejects.toThrow(
          "Memory offset must be a nonnegative integer.",
        );
      }

      const updated = await aiMemories.update(firstUser, fact.id, { content: "Studies software engineering.", priority: "pinned" });
      expect(updated?.content).toBe("Studies software engineering.");
      expect(updated?.priority).toBe("pinned");

      expect(await aiMemories.delete(secondUser, fact.id)).toBe(false);
      expect(await aiMemories.delete(firstUser, fact.id)).toBe(true);
      expect(await aiMemories.get(firstUser, fact.id)).toBeNull();
      expect(await aiMemories.wasDeleted(firstUser, "Studies software engineering.")).toBe(true);
    } finally {
      await sql`DELETE FROM auth.users WHERE id IN (${firstUser.userId}::uuid, ${secondUser.userId}::uuid)`;
    }
  });

  test("hot selection keeps all small sets and obeys the prompt budget", async () => {
    const owner = await insertOwner();
    try {
      for (let index = 0; index < 4; index += 1) {
        await aiMemories.create({ ...owner, kind: "fact", content: `Durable memory ${index}.` });
      }
      const hot = await aiMemories.selectHot(owner, "unrelated request");
      expect(hot.memories).toHaveLength(4);
      expect(hot.text).toContain("Durable memory 0.");
      expect(formatAiMemories(hot.memories, 40).included.length).toBeLessThan(4);
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${owner.userId}::uuid`;
    }
  });

  test("large sets keep pinned memories and select lexical matches", async () => {
    const owner = await insertOwner();
    try {
      const pinned = await aiMemories.create({
        ...owner,
        kind: "preference",
        content: "Always answer concisely.",
        priority: "pinned",
      });
      const relevant = await aiMemories.create({ ...owner, kind: "fact", content: "The preferred deployment color is cobalt." });
      await sql`UPDATE ai.memories SET updated_at = now() - interval '30 days' WHERE user_id = ${owner.userId}::uuid`;
      await insertRecentMemories(owner);

      const hot = await aiMemories.selectHot(owner, "Which deployment color do I prefer?");
      expect(hot.memories[0]?.id).toBe(pinned.id);
      expect(hot.memories.some((memory) => memory.id === relevant.id)).toBe(true);
      expect(hot.memories.length).toBeLessThanOrEqual(20);
      expect(hot.truncated).toBe(true);
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${owner.userId}::uuid`;
    }
  });

  test("long messages select old matches without selecting stop-word overlap", async () => {
    const owner = await insertOwner();
    try {
      const relevant = await aiMemories.create({ ...owner, kind: "fact", content: "The preferred deployment color is cobalt." });
      const stopWords = await aiMemories.create({ ...owner, kind: "fact", content: "It is what it is." });
      await sql`UPDATE ai.memories SET updated_at = now() - interval '30 days' WHERE user_id = ${owner.userId}::uuid`;
      await insertRecentMemories(owner);

      const message = `I was thinking about cobalt while walking through the park this morning, but most of what
        I want to discuss today is about something else entirely. There were birds near the pond and people
        sitting under trees with their lunches. It is what it is, and I do not know whether the weather will
        stay warm for the rest of the week. We could take a train somewhere quieter on Saturday or simply
        walk along the river after breakfast. Please consider how we might arrange the afternoon so that
        everyone has enough time to relax before returning home. There is no need to make a detailed schedule
        yet because we have not decided who will join us or where we would like to go.`;
      const hot = await aiMemories.selectHot(owner, message);
      expect(hot.memories[0]?.id).toBe(relevant.id);
      expect(hot.memories.some((memory) => memory.id === stopWords.id)).toBe(false);
      expect(hot.memories).toHaveLength(20);
      expect(hot.truncated).toBe(true);
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${owner.userId}::uuid`;
    }
  });

  test("a keyword at the end of a long message still selects its memory", async () => {
    const owner = await insertOwner();
    try {
      const relevant = await aiMemories.create({ ...owner, kind: "fact", content: "The preferred deployment color is cobalt." });
      for (let index = 0; index < 25; index += 1) {
        await aiMemories.create({ ...owner, kind: "fact", content: `The user mentioned the park and the river walk ${index}.` });
      }
      await sql`UPDATE ai.memories SET updated_at = now() - interval '30 days' WHERE user_id = ${owner.userId}::uuid`;
      await insertRecentMemories(owner);

      const message = `Yesterday I visited the park beside the river for a pleasant walk with friends after breakfast.
        We watched birds gather near the pond while children played beneath tall trees and families shared lunches.
        Later we discussed possible weekend trips through quiet villages, nearby forests, coastal paths, mountain trails,
        historic gardens, busy markets, small museums, comfortable cafes, local libraries, and outdoor concerts.
        Everyone suggested different activities, including cycling, swimming, painting, photography, cooking, reading,
        gardening, climbing, dancing, sailing, hiking, fishing, knitting, drawing, and learning unfamiliar musical instruments.
        We agreed to leave plenty of room for rest before returning home. Which cobalt shade did I pick?`;
      const hot = await aiMemories.selectHot(owner, message);
      expect(hot.memories[0]?.id).toBe(relevant.id);
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${owner.userId}::uuid`;
    }
  });

  test("very long messages consider both ends and ignore the middle", async () => {
    const owner = await insertOwner();
    try {
      const first = await aiMemories.create({ ...owner, kind: "fact", content: "Cobalt." });
      const middle = await aiMemories.create({ ...owner, kind: "fact", content: "Amber." });
      const last = await aiMemories.create({ ...owner, kind: "fact", content: "Saffron." });
      await sql`UPDATE ai.memories SET updated_at = now() - interval '30 days' WHERE user_id = ${owner.userId}::uuid`;
      await insertRecentMemories(owner);

      const message = `cobalt ${" ".repeat(5_993)}amber${" ".repeat(6_000)} saffron`;
      const hot = await aiMemories.selectHot(owner, message);
      expect(hot.memories.slice(0, 2).map((memory) => memory.id)).toEqual(expect.arrayContaining([first.id, last.id]));
      expect(hot.memories.some((memory) => memory.id === middle.id)).toBe(false);
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${owner.userId}::uuid`;
    }
  });

  test("a repeated word does not outrank two distinct matching words", async () => {
    const owner = await insertOwner();
    try {
      const repeated = await aiMemories.create({ ...owner, kind: "fact", content: "Cobalt cobalt cobalt." });
      const distinct = await aiMemories.create({ ...owner, kind: "fact", content: "Cobalt saffron." });
      await sql`UPDATE ai.memories SET updated_at = now() - interval '30 days' WHERE user_id = ${owner.userId}::uuid`;
      await insertRecentMemories(owner);

      const hot = await aiMemories.selectHot(owner, "Compare cobalt and saffron");
      expect(hot.memories.slice(0, 2).map((memory) => memory.id)).toEqual([distinct.id, repeated.id]);
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${owner.userId}::uuid`;
    }
  });

  for (const { content, message } of [
    { content: "My manager is anna@example.com.", message: "Write to anna@example.com" },
    { content: "The NAS is at 10.0.0.5.", message: "ping 10.0.0.5" },
    { content: "Settings live in config.ts.", message: "open config.ts" },
    { content: "Production runs v2.3.", message: "upgrade to v2.3" },
    { content: "मुझे हिन्दी पसंद है", message: "पसंद" },
  ]) {
    test(`addresses, versions, and file names match as whole tokens: ${message}`, async () => {
      const owner = await insertOwner();
      try {
        const relevant = await aiMemories.create({ ...owner, kind: "fact", content });
        const emailLookalike = message.includes("anna@example.com")
          ? await aiMemories.create({ ...owner, kind: "fact", content: "Anna likes example code." })
          : null;
        await sql`UPDATE ai.memories SET updated_at = now() - interval '30 days' WHERE user_id = ${owner.userId}::uuid`;
        await insertRecentMemories(owner);

        const hot = await aiMemories.selectHot(owner, message);
        expect(hot.memories[0]?.id).toBe(relevant.id);
        if (emailLookalike) {
          expect(hot.memories.some((memory) => memory.id === emailLookalike.id)).toBe(false);
        }
      } finally {
        await sql`DELETE FROM auth.users WHERE id = ${owner.userId}::uuid`;
      }
    });
  }

  test("more matching terms rank first after pinned memories", async () => {
    const owner = await insertOwner();
    try {
      const pinned = await aiMemories.create({ ...owner, kind: "preference", content: "Keep answers concise.", priority: "pinned" });
      const oneTerm = await aiMemories.create({ ...owner, kind: "fact", content: "Cobalt." });
      const twoTerms = await aiMemories.create({ ...owner, kind: "fact", content: "Cobalt saffron." });
      await sql`UPDATE ai.memories SET updated_at = now() - interval '30 days' WHERE user_id = ${owner.userId}::uuid`;
      await insertRecentMemories(owner);

      const hot = await aiMemories.selectHot(owner, "Could you compare cobalt and saffron for tomorrow's presentation?");
      expect(hot.memories.slice(0, 3).map((memory) => memory.id)).toEqual([pinned.id, twoTerms.id, oneTerm.id]);
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${owner.userId}::uuid`;
    }
  });

  for (const { language, content, message } of [
    { language: "English", content: "The preferred deployment color is cobalt.", message: "How should I arrange my deployments?" },
    {
      language: "German",
      content: "Die bevorzugte Farbe für Präsentationen ist Kobaltblau.",
      message: "Welche Farben nutze ich für meine Folien?",
    },
  ]) {
    test(`${language} word stems select old memories`, async () => {
      const owner = await insertOwner();
      try {
        const relevant = await aiMemories.create({ ...owner, kind: "fact", content });
        await sql`UPDATE ai.memories SET updated_at = now() - interval '30 days' WHERE user_id = ${owner.userId}::uuid`;
        await insertRecentMemories(owner);

        const hot = await aiMemories.selectHot(owner, message);
        expect(hot.memories[0]?.id).toBe(relevant.id);
      } finally {
        await sql`DELETE FROM auth.users WHERE id = ${owner.userId}::uuid`;
      }
    });
  }

  test("query syntax and punctuation cannot interfere with relevance", async () => {
    const owner = await insertOwner();
    try {
      const relevant = await aiMemories.create({ ...owner, kind: "fact", content: "The preferred deployment color is cobalt." });
      await sql`UPDATE ai.memories SET updated_at = now() - interval '30 days' WHERE user_id = ${owner.userId}::uuid`;
      await insertRecentMemories(owner);

      const hot = await aiMemories.selectHot(owner, String.raw`' '' \ | & ! ( ) :* <-> -word "quoted" OR AND NOT 😀 ½ COBALT`);
      expect(hot.memories[0]?.id).toBe(relevant.id);
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${owner.userId}::uuid`;
    }
  });

  for (const { label, message } of [
    { label: "stop words", message: "the and it is what und die ist für" },
    { label: "punctuation", message: String.raw`' '' \ | & ! ( ) :* <-> 😀 ½` },
    { label: "an empty message", message: "" },
  ]) {
    test(`${label} fall back to pinned and recent memories`, async () => {
      const owner = await insertOwner();
      try {
        const pinned = await aiMemories.create({ ...owner, kind: "preference", content: "Keep answers concise.", priority: "pinned" });
        const old = await aiMemories.create({ ...owner, kind: "fact", content: "It is what it is." });
        await sql`UPDATE ai.memories SET updated_at = now() - interval '30 days' WHERE user_id = ${owner.userId}::uuid`;
        await insertRecentMemories(owner);
        const expected = await aiMemories.list({ ...owner, limit: 20 });

        const hot = await aiMemories.selectHot(owner, message);
        expect(hot.memories.map((memory) => memory.id)).toEqual(expected.map((memory) => memory.id));
        expect(hot.memories[0]?.id).toBe(pinned.id);
        expect(hot.memories.some((memory) => memory.id === old.id)).toBe(false);
        expect(hot.truncated).toBe(true);
      } finally {
        await sql`DELETE FROM auth.users WHERE id = ${owner.userId}::uuid`;
      }
    });
  }

  test("supersedes duplicate corrections without crossing user ownership", async () => {
    const firstUser = await insertOwner();
    const secondUser = await insertOwner();
    try {
      const stale = await aiMemories.create({ ...firstUser, kind: "preference", content: "Prefers long answers." });
      const current = await aiMemories.create({ ...firstUser, kind: "preference", content: "Prefers concise answers." });

      expect(await aiMemories.supersede(secondUser, stale.id, current.id)).toBe(false);
      expect(await aiMemories.supersede(firstUser, stale.id, current.id)).toBe(true);
      expect(await aiMemories.get(firstUser, stale.id)).toBeNull();
      expect((await aiMemories.list({ ...firstUser })).map((memory) => memory.id)).toEqual([current.id]);
    } finally {
      await sql`DELETE FROM auth.users WHERE id IN (${firstUser.userId}::uuid, ${secondUser.userId}::uuid)`;
    }
  });

  test("applies background merge, retire, and workflow changes without touching protected or cross-user data", async () => {
    const firstUser = await insertOwner();
    const secondUser = await insertOwner();
    const firstConversation = await insertConversation(firstUser, "First user source");
    const secondConversation = await insertConversation(secondUser, "Second user source");
    try {
      const first = await aiMemories.create({
        ...firstUser,
        kind: "preference",
        content: "Prefers short answers.",
        source: "background",
        sourceConversationId: firstConversation,
      });
      const second = await aiMemories.create({
        ...firstUser,
        kind: "preference",
        content: "Prefers answers without long introductions.",
        source: "background",
        sourceConversationId: firstConversation,
      });
      const pinned = await aiMemories.create({
        ...firstUser,
        kind: "fact",
        content: "Name is Valentin.",
        priority: "pinned",
        source: "user",
      });

      expect(
        await aiMemories.applyBackgroundProposal({
          ...firstUser,
          sourceConversationId: secondConversation,
          proposal: {
            action: "merge",
            kind: "preference",
            content: "Prefers short answers without long introductions.",
            memoryIds: [first.shortId, second.shortId],
            resourceRef: null,
          },
        }),
      ).toEqual([]);

      const merged = await aiMemories.applyBackgroundProposal({
        ...firstUser,
        sourceConversationId: firstConversation,
        proposal: {
          action: "merge",
          kind: "preference",
          content: "Prefers short answers without long introductions.",
          memoryIds: [first.shortId, second.shortId],
          resourceRef: null,
        },
      });
      expect(merged).toMatchObject([{ action: "merged", kind: "preference" }]);

      expect(
        await aiMemories.applyBackgroundProposal({
          ...firstUser,
          sourceConversationId: firstConversation,
          proposal: { action: "retire", kind: "fact", content: "", memoryIds: [pinned.shortId], resourceRef: null },
        }),
      ).toEqual([]);
      expect(await aiMemories.get(firstUser, pinned.id)).not.toBeNull();

      const workflow = await aiMemories.applyBackgroundProposal({
        ...firstUser,
        sourceConversationId: firstConversation,
        proposal: {
          action: "add",
          kind: "workflow",
          content: "Uses Accounting for invoice-related mail.",
          memoryIds: [],
          resourceRef: { type: "mail.mailbox", id: "Box123" },
        },
      });
      expect(workflow).toMatchObject([{ action: "added", kind: "workflow" }]);
      const savedWorkflow = (await aiMemories.list({ ...firstUser })).find((memory) => memory.kind === "workflow");
      expect(savedWorkflow?.resourceRef).toEqual({ type: "mail.mailbox", id: "Box123" });
      expect(formatAiMemories(savedWorkflow ? [savedWorkflow] : []).text).toContain("mail.mailbox:Box123");

      const activeMerged = (await aiMemories.list({ ...firstUser })).find(
        (memory) => memory.content === "Prefers short answers without long introductions.",
      );
      expect(activeMerged).toBeDefined();
      const retired = await aiMemories.applyBackgroundProposal({
        ...firstUser,
        sourceConversationId: firstConversation,
        proposal: {
          action: "retire",
          kind: "preference",
          content: "",
          memoryIds: [activeMerged!.shortId],
          resourceRef: null,
        },
      });
      expect(retired).toMatchObject([{ action: "retired", kind: "preference" }]);
      expect(await aiMemories.get(firstUser, activeMerged!.id)).toBeNull();
    } finally {
      await sql`DELETE FROM auth.users WHERE id IN (${firstUser.userId}::uuid, ${secondUser.userId}::uuid)`;
    }
  });

  test("learning never brings back a deleted text, neither as a new entry nor in place of others", async () => {
    const owner = await insertOwner();
    try {
      const sourceConversationId = await insertConversation(owner, "Deleted entry");
      const learned = { ...owner, kind: "fact" as const, source: "background" as const, sourceConversationId };
      const deleted = await aiMemories.create({ ...learned, content: "Keeps bees." });
      expect(await aiMemories.delete(owner, deleted.id)).toBe(true);
      const first = await aiMemories.create({ ...learned, content: "Has a garden." });
      const second = await aiMemories.create({ ...learned, content: "Likes honey." });
      const propose = (action: "add" | "replace" | "merge", memoryIds: string[], content = "KEEPS  bees.") =>
        aiMemories.applyBackgroundProposal({
          ...owner,
          sourceConversationId,
          proposal: { action, kind: "fact", content, memoryIds, resourceRef: null },
        });
      const texts = async () => (await aiMemories.list(owner)).map((memory) => memory.content).toSorted();

      expect(await propose("add", [])).toEqual([]);
      expect(await propose("replace", [first.shortId])).toEqual([]);
      expect(await propose("merge", [first.shortId, second.shortId])).toEqual([]);
      expect(await texts()).toEqual(["Has a garden.", "Likes honey."]);

      // Other texts still go through, and a text that the person wrote again is there to merge into.
      expect(await propose("replace", [first.shortId], "Has a large garden.")).toMatchObject([{ action: "updated" }]);
      await aiMemories.create({ ...owner, kind: "fact", content: "Keeps bees." });
      expect(await propose("replace", [second.shortId])).toMatchObject([{ action: "merged", content: "Keeps bees." }]);
      expect(await texts()).toEqual(["Has a large garden.", "Keeps bees."]);
    } finally {
      await sql`DELETE FROM ai.conversations WHERE agent_id IN (SELECT id FROM ai.agents WHERE owner_user_id = ${owner.userId}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id = ${owner.userId}::uuid`;
    }
  });

  test("background proposals do not write from an archived source chat", async () => {
    const owner = await insertOwner();
    try {
      const conversationId = await insertConversation(owner, "Archived source");
      const memory = await aiMemories.create({
        ...owner,
        kind: "preference",
        content: "Prefers short answers.",
        source: "background",
        sourceConversationId: conversationId,
      });
      await sql`UPDATE ai.conversations SET archived_at = now() WHERE id = ${conversationId}::uuid`;

      expect(
        await aiMemories.applyBackgroundProposal({
          ...owner,
          sourceConversationId: conversationId,
          proposal: { action: "add", kind: "preference", content: "Prefers German answers.", memoryIds: [], resourceRef: null },
        }),
      ).toEqual([]);
      expect(
        await aiMemories.applyBackgroundProposal({
          ...owner,
          sourceConversationId: conversationId,
          proposal: { action: "retire", kind: "preference", content: "", memoryIds: [memory.shortId], resourceRef: null },
        }),
      ).toEqual([]);
      expect((await aiMemories.list(owner)).map((item) => item.id)).toEqual([memory.id]);
    } finally {
      await sql`DELETE FROM ai.conversations WHERE agent_id IN (SELECT id FROM ai.agents WHERE owner_user_id = ${owner.userId}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id = ${owner.userId}::uuid`;
    }
  });

  test("only known BM25 capability failures may downgrade search", () => {
    expect(isAiMemoryBm25CapabilityError({ code: "42883" })).toBe(true);
    expect(isAiMemoryBm25CapabilityError({ code: "57014" })).toBe(false);
    expect(isAiMemoryBm25CapabilityError(new Error("connection failed"))).toBe(false);
  });
});
