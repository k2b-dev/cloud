import { sql } from "../runtime/clients";

import type { RequestActor } from "../server";
import { type AiModelRequest, AiModelRequestSchema } from "../shared/ai-models";
import type { AgentLabel } from "./agents/contracts";

/**
 * Learning from private chats applies to everyone who has not chosen.
 * A stored `NULL` means "never chose"; only an explicit save stores a boolean.
 */
export const AI_MEMORY_LEARNING_DEFAULT_ENABLED = true;

/** How the person wants Gustav to answer; null leaves it to Gustav. */
export const AI_ANSWER_STYLES = ["short", "balanced", "detailed"] as const;
export type AiAnswerStyle = (typeof AI_ANSWER_STYLES)[number];
/** Bounds of what the person writes about themselves. */
export const AI_ABOUT_LIMITS = { name: 80, role: 500 } as const;
/** What the person tells Gustav about themselves ("Über dich"); Gustav reads it in every chat. */
export type AiAboutYou = { name: string; role: string; answerStyle: AiAnswerStyle | null };

export type AiUserPrefs = {
  userId: string;
  memoryEnabled: boolean;
  suggestNextMessage: boolean;
  /** Effective setting: the user's explicit choice, otherwise the default. */
  memoryLearningEnabled: boolean;
  /** Class or explicit variant choice, preselected for new chats. */
  selection: AiModelRequest | null;
  about: AiAboutYou;
  updatedAt: string;
};

/** The settings as `/api/ai/prefs` gives them, with the default agent, or `null` while the person has none. */
export type AiUserPrefsView = AiUserPrefs & { agent: AgentLabel | null };

type PrefsRow = {
  user_id: string;
  memory_enabled: boolean;
  suggest_next_message: boolean;
  memory_learning_enabled: boolean | null;
  model_choice: unknown;
  about_name: string | null;
  about_role: string | null;
  answer_style: string | null;
  updated_at: string | Date;
};

const toPrefs = (row: PrefsRow): AiUserPrefs => ({
  userId: row.user_id,
  memoryEnabled: row.memory_enabled,
  suggestNextMessage: row.suggest_next_message,
  memoryLearningEnabled: row.memory_learning_enabled ?? AI_MEMORY_LEARNING_DEFAULT_ENABLED,
  selection: row.model_choice ? AiModelRequestSchema.parse(row.model_choice) : null,
  about: {
    name: row.about_name ?? "",
    role: row.about_role ?? "",
    answerStyle: (AI_ANSWER_STYLES as readonly string[]).includes(row.answer_style ?? "") ? (row.answer_style as AiAnswerStyle) : null,
  },
  updatedAt: new Date(row.updated_at).toISOString(),
});

const emptyPrefs = (userId: string): AiUserPrefs => ({
  userId,
  memoryEnabled: true,
  suggestNextMessage: true,
  memoryLearningEnabled: AI_MEMORY_LEARNING_DEFAULT_ENABLED,
  selection: null,
  about: { name: "", role: "", answerStyle: null },
  updatedAt: new Date(0).toISOString(),
});

/** The user a chat turn runs for — direct users and delegated service-account users. */
export const aiActorUser = (actor: RequestActor | undefined) => {
  if (!actor) return undefined;
  if (actor.kind === "user") return actor.user;
  return actor.delegatedUser ?? undefined;
};

/** The user whose preferences and personal memories apply to a turn. */
export const aiPrefsUserId = (actor: RequestActor | undefined): string | null => aiActorUser(actor)?.id ?? null;

export const aiUserPrefs = {
  async get(userId: string): Promise<AiUserPrefs> {
    const rows = (await sql`SELECT * FROM ai.user_prefs WHERE user_id = ${userId}`) as PrefsRow[];
    return rows[0] ? toPrefs(rows[0]) : emptyPrefs(userId);
  },

  async update(
    userId: string,
    patch: {
      suggestNextMessage?: boolean;
      memoryEnabled?: boolean;
      memoryLearningEnabled?: boolean;
      selection?: AiModelRequest | null;
      about?: Partial<AiAboutYou>;
    },
  ): Promise<AiUserPrefs> {
    const memoryEnabled = patch.memoryEnabled ?? null;
    const suggestNextMessage = patch.suggestNextMessage ?? null;
    const memoryLearningEnabled = patch.memoryLearningEnabled ?? null;
    // Records when the person last saved the learning switch, so a stored "off"
    // from an earlier release stays distinguishable from a choice made since.
    const learningChosen = memoryLearningEnabled !== null;
    const choiceChanged = Object.hasOwn(patch, "selection");
    const modelChoice = patch.selection ? JSON.stringify(AiModelRequestSchema.parse(patch.selection)) : null;
    // Each "Über dich" field changes only when it is sent; the answer style can be set back to none (null).
    const aboutName = patch.about?.name === undefined ? null : patch.about.name.trim().slice(0, AI_ABOUT_LIMITS.name);
    const aboutRole = patch.about?.role === undefined ? null : patch.about.role.trim().slice(0, AI_ABOUT_LIMITS.role);
    const styleChanged = patch.about !== undefined && Object.hasOwn(patch.about, "answerStyle");
    const answerStyle = patch.about?.answerStyle ?? null;
    const rows = (await sql`
      INSERT INTO ai.user_prefs (
        user_id, memory_enabled, memory_learning_enabled, memory_learning_chosen_at, model_choice, suggest_next_message,
        about_name, about_role, answer_style, updated_at
      )
      VALUES (
        ${userId}, ${memoryEnabled ?? true}, ${memoryLearningEnabled},
        CASE WHEN ${learningChosen}::boolean THEN now() END, ${modelChoice}::text::jsonb, ${suggestNextMessage ?? true},
        ${aboutName ?? ""}, ${aboutRole ?? ""}, ${answerStyle}, now()
      )
      ON CONFLICT (user_id) DO UPDATE SET
        suggest_next_message = COALESCE(${suggestNextMessage}, ai.user_prefs.suggest_next_message),
        memory_enabled = COALESCE(${memoryEnabled}, ai.user_prefs.memory_enabled),
        memory_learning_enabled = COALESCE(${memoryLearningEnabled}, ai.user_prefs.memory_learning_enabled),
        memory_learning_chosen_at = CASE WHEN ${learningChosen}::boolean THEN now() ELSE ai.user_prefs.memory_learning_chosen_at END,
        model_choice = CASE WHEN ${choiceChanged} THEN ${modelChoice}::text::jsonb ELSE ai.user_prefs.model_choice END,
        about_name = COALESCE(${aboutName}, ai.user_prefs.about_name),
        about_role = COALESCE(${aboutRole}, ai.user_prefs.about_role),
        answer_style = CASE WHEN ${styleChanged} THEN ${answerStyle} ELSE ai.user_prefs.answer_style END,
        updated_at = now()
      RETURNING *
    `) as PrefsRow[];
    return toPrefs(rows[0]!);
  },
};
