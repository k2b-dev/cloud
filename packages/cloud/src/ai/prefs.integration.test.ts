import { beforeAll, expect, test } from "bun:test";
import { databaseSuite } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { memoryOwnerForStoring } from "./agents/chat-memory-owner";
import { migrateCloudAi } from "./migrate";
import { AI_ABOUT_LIMITS, aiUserPrefs } from "./prefs";
import { createAiShortId } from "./short-id";
import { composeAiSystemPrompt } from "./system-prompt";

const insertUser = async () => {
  const suffix = crypto.randomUUID();
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
    VALUES (${`ai-prefs-${suffix}`}, 'local', 'user', 'AI Prefs Test', ${`ai-prefs-${suffix}@example.test`}, 'AI', 'Prefs')
    RETURNING id
  `;
  return row!.id;
};

// user delete cascades ai.user_prefs
const cleanupUser = async (userId: string) => {
  await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
};

const storedLearning = async (userId: string) => {
  const [row] = await sql<{ memory_learning_enabled: boolean | null }[]>`
    SELECT memory_learning_enabled FROM ai.user_prefs WHERE user_id = ${userId}::uuid
  `;
  return row?.memory_learning_enabled;
};

const learningChosenAt = async (userId: string) => {
  const [row] = await sql<{ chosen_at: string | null }[]>`
    SELECT memory_learning_chosen_at::text AS chosen_at FROM ai.user_prefs WHERE user_id = ${userId}::uuid
  `;
  return row?.chosen_at ?? null;
};

/** A completed private-chat turn with one workflow receipt, written the way an earlier release left it. */
const insertLegacyTurn = async (userId: string) => {
  const [conversation] = await sql<{ id: string }[]>`
    INSERT INTO ai.conversations (short_id, created_by_user_id, title)
    VALUES (${createAiShortId()}, ${userId}::uuid, 'Legacy learning') RETURNING id
  `;
  const [turn] = await sql<{ id: string }[]>`
    INSERT INTO ai.turns (short_id, conversation_id, status, run_config, completed_at)
    VALUES (${createAiShortId()}, ${conversation!.id}::uuid, 'completed', ${JSON.stringify({ kind: "chat", input: [] })}::jsonb, now())
    RETURNING id
  `;
  const { agentId } = await memoryOwnerForStoring({ agentId: null, userId });
  await sql`
    INSERT INTO ai.memory_workflow_evidence (agent_id, user_id, turn_id, conversation_id, capability_id, resource_type, resource_id)
    VALUES (${agentId}::uuid, ${userId}::uuid, ${turn!.id}::uuid, ${conversation!.id}::uuid, 'mail.conversation.search', 'mail.mailbox', 'BoxLegacy')
  `;
  return turn!.id;
};

const considered = async (turnId: string) => {
  const [row] = await sql<{ learned: boolean; reviewed: boolean }[]>`
    SELECT turn.memory_learned_at IS NOT NULL AS learned, evidence.reviewed_at IS NOT NULL AS reviewed
    FROM ai.turns turn JOIN ai.memory_workflow_evidence evidence ON evidence.turn_id = turn.id
    WHERE turn.id = ${turnId}::uuid
  `;
  return row;
};

databaseSuite()("aiUserPrefs (integration)", () => {
  beforeAll(async () => {
    await migrateCloudAi();
  });

  test("Über dich is stored per person: each field changes only when sent, and the answer style can be cleared", async () => {
    const userId = await insertUser();
    try {
      expect((await aiUserPrefs.get(userId)).about).toEqual({ name: "", role: "", answerStyle: null });
      await aiUserPrefs.update(userId, { about: { name: "  Mira ", role: "Ich leite die Werkstatt Solberg.", answerStyle: "short" } });
      expect((await aiUserPrefs.get(userId)).about).toEqual({
        name: "Mira",
        role: "Ich leite die Werkstatt Solberg.",
        answerStyle: "short",
      });
      // Another preference, or one field alone, leaves the rest as it is.
      await aiUserPrefs.update(userId, { memoryEnabled: false });
      await aiUserPrefs.update(userId, { about: { role: "Küchen und Treppen nach Maß" } });
      expect((await aiUserPrefs.get(userId)).about).toEqual({ name: "Mira", role: "Küchen und Treppen nach Maß", answerStyle: "short" });
      await aiUserPrefs.update(userId, { about: { answerStyle: null } });
      expect((await aiUserPrefs.get(userId)).about.answerStyle).toBeNull();
      // Longer text than its bound is cut, never stored whole.
      await aiUserPrefs.update(userId, { about: { name: "N".repeat(200) } });
      expect((await aiUserPrefs.get(userId)).about.name).toHaveLength(AI_ABOUT_LIMITS.name);
    } finally {
      await cleanupUser(userId);
    }
  });

  test("Über dich belongs to its person alone: one person's fields never reach another's settings or prompt", async () => {
    const mira = await insertUser();
    const jonas = await insertUser();
    try {
      await aiUserPrefs.update(mira, { about: { name: "Mira", role: "Werkstatt Solberg", answerStyle: "detailed" } });
      expect((await aiUserPrefs.get(jonas)).about).toEqual({ name: "", role: "", answerStyle: null });
      // The prompt reads the stored fields of the person whose turn it is.
      const miraPrompt = composeAiSystemPrompt({ globalInstructions: "", about: (await aiUserPrefs.get(mira)).about });
      expect(miraPrompt).toContain("# About the person");
      expect(miraPrompt).toContain("Address the person as: Mira");
      expect(miraPrompt).toContain("What the person does: Werkstatt Solberg");
      expect(miraPrompt).toContain("Answer in detail");
      expect(composeAiSystemPrompt({ globalInstructions: "", about: (await aiUserPrefs.get(jonas)).about })).not.toContain(
        "# About the person",
      );
    } finally {
      await cleanupUser(mira);
      await cleanupUser(jonas);
    }
  });
  test("get returns defaults for users without a row", async () => {
    const userId = await insertUser();
    try {
      const prefs = await aiUserPrefs.get(userId);
      expect(prefs.memoryEnabled).toBe(true);
      expect(prefs.memoryLearningEnabled).toBe(true);
    } finally {
      await cleanupUser(userId);
    }
  });

  test("a row written for another preference leaves learning on the default", async () => {
    const userId = await insertUser();
    try {
      expect((await aiUserPrefs.update(userId, { selection: { id: "model-a" } })).memoryLearningEnabled).toBe(true);
      expect((await aiUserPrefs.update(userId, { memoryEnabled: false })).memoryLearningEnabled).toBe(true);
      expect(await storedLearning(userId)).toBeNull();
      expect(await learningChosenAt(userId)).toBeNull();
    } finally {
      await cleanupUser(userId);
    }
  });

  test("an explicit choice is stored, kept across other updates, and can be toggled", async () => {
    const userId = await insertUser();
    try {
      expect((await aiUserPrefs.update(userId, { memoryLearningEnabled: false })).memoryLearningEnabled).toBe(false);
      const chosenAt = await learningChosenAt(userId);
      expect(chosenAt).not.toBeNull();
      await aiUserPrefs.update(userId, { selection: { id: "model-a" } });
      await aiUserPrefs.update(userId, { memoryEnabled: true });
      expect((await aiUserPrefs.get(userId)).memoryLearningEnabled).toBe(false);
      expect(await storedLearning(userId)).toBe(false);
      // Other preferences never count as a learning choice.
      expect(await learningChosenAt(userId)).toBe(chosenAt);

      expect((await aiUserPrefs.update(userId, { memoryLearningEnabled: true })).memoryLearningEnabled).toBe(true);
      expect((await aiUserPrefs.update(userId, { memoryLearningEnabled: false })).memoryLearningEnabled).toBe(false);
      expect(await storedLearning(userId)).toBe(false);
    } finally {
      await cleanupUser(userId);
    }
  });

  test("model choices round-trip as objects, survive other edits, and clear explicitly", async () => {
    const userId = await insertUser();
    try {
      expect((await aiUserPrefs.update(userId, { selection: { class: "thorough" } })).selection).toEqual({ class: "thorough" });
      expect((await aiUserPrefs.update(userId, { memoryEnabled: false })).selection).toEqual({ class: "thorough" });
      expect((await aiUserPrefs.get(userId)).selection).toEqual({ class: "thorough" });
      expect((await aiUserPrefs.update(userId, { selection: { id: "model-a:deep" } })).selection).toEqual({ id: "model-a:deep" });
      expect((await aiUserPrefs.update(userId, { selection: null })).selection).toBeNull();
      expect((await aiUserPrefs.get(userId)).selection).toBeNull();
    } finally {
      await cleanupUser(userId);
    }
  });

  test("migration keeps earlier stored values and does not reach back to earlier chats", async () => {
    // Recreate the earlier shape: NOT NULL with DEFAULT FALSE and no record of
    // explicit choices. NOT NULL can only be restored while no row has made use
    // of the new NULL state.
    await sql`ALTER TABLE ai.user_prefs DROP COLUMN memory_learning_chosen_at`.simple();
    await sql`ALTER TABLE ai.user_prefs ALTER COLUMN memory_learning_enabled SET DEFAULT FALSE`.simple();
    await sql`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM ai.user_prefs WHERE memory_learning_enabled IS NULL) THEN
          ALTER TABLE ai.user_prefs ALTER COLUMN memory_learning_enabled SET NOT NULL;
        END IF;
      END $$
    `.simple();
    const legacyDefault = await insertUser();
    const legacyOn = await insertUser();
    const legacyNoRow = await insertUser();
    const afterMigration = await insertUser();
    try {
      await sql`INSERT INTO ai.user_prefs (user_id, model_choice) VALUES (${legacyDefault}::uuid, '{"id":"model-a"}'::jsonb)`;
      await sql`INSERT INTO ai.user_prefs (user_id, memory_learning_enabled) VALUES (${legacyOn}::uuid, TRUE)`;
      const defaultTurn = await insertLegacyTurn(legacyDefault);
      const onTurn = await insertLegacyTurn(legacyOn);
      const noRowTurn = await insertLegacyTurn(legacyNoRow);

      await migrateCloudAi();

      const [column] = await sql<{ is_nullable: string; column_default: string | null }[]>`
        SELECT is_nullable, column_default
        FROM information_schema.columns
        WHERE table_schema = 'ai' AND table_name = 'user_prefs' AND column_name = 'memory_learning_enabled'
      `;
      expect(column).toEqual({ is_nullable: "YES", column_default: null });
      // A stored FALSE may be an explicit "off"; it is never overridden.
      expect((await aiUserPrefs.get(legacyDefault)).memoryLearningEnabled).toBe(false);
      expect((await aiUserPrefs.get(legacyOn)).memoryLearningEnabled).toBe(true);
      expect((await aiUserPrefs.get(legacyNoRow)).memoryLearningEnabled).toBe(true);
      expect(await learningChosenAt(legacyDefault)).toBeNull();
      // Chats from before the upgrade finished while learning was off for everyone
      // without an explicit "on", so they are never learned from.
      expect(await considered(defaultTurn)).toEqual({ learned: true, reviewed: true });
      expect(await considered(noRowTurn)).toEqual({ learned: true, reviewed: true });
      expect(await considered(onTurn)).toEqual({ learned: false, reviewed: false });

      // The backfill runs once; later starts leave new turns alone.
      const laterTurn = await insertLegacyTurn(legacyNoRow);
      await migrateCloudAi();
      expect(await considered(laterTurn)).toEqual({ learned: false, reviewed: false });

      await sql`INSERT INTO ai.user_prefs (user_id, model_choice) VALUES (${afterMigration}::uuid, '{"id":"model-a"}'::jsonb)`;
      expect(await storedLearning(afterMigration)).toBeNull();
      expect((await aiUserPrefs.get(afterMigration)).memoryLearningEnabled).toBe(true);
    } finally {
      await Promise.all([legacyDefault, legacyOn, legacyNoRow, afterMigration].map(cleanupUser));
    }
  });

  test("update upserts partial patches", async () => {
    const userId = await insertUser();
    try {
      const first = await aiUserPrefs.update(userId, { memoryEnabled: true });
      expect(first.memoryEnabled).toBe(true);

      const second = await aiUserPrefs.update(userId, { memoryEnabled: false });
      expect(second.memoryEnabled).toBe(false);
      const third = await aiUserPrefs.update(userId, { memoryLearningEnabled: true });
      expect(third.memoryEnabled).toBe(false);
      expect(third.memoryLearningEnabled).toBe(true);
    } finally {
      await cleanupUser(userId);
    }
  });
});
