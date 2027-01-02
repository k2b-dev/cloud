import { z } from "zod";

export const AI_INVALIDATION_DOMAINS = [
  "conversation-list",
  "conversation-detail",
  "conversation-sources",
  "conversation-files",
  /** A Cloud administrator decided a Code version the user submitted: its card in the chat reads its state again. */
  "code-versions",
] as const;

export const AiInvalidationDomainSchema = z.enum(AI_INVALIDATION_DOMAINS);
export type AiInvalidationDomain = z.infer<typeof AiInvalidationDomainSchema>;

export const AiResourceIdSchema = z.string().regex(/^[0-9A-Za-z]{6}$/);

/** The data of one AI live update on the `user` channel of `/api/ai/live`: which views of the user's AI data changed. */
export const AiInvalidationSchema = z
  .object({
    type: z.literal("ai.invalidated"),
    changeId: z.uuid(),
    conversationId: AiResourceIdSchema.nullable(),
    domains: z.array(AiInvalidationDomainSchema).min(1),
    /** Code-scoped hint only; the covering read still authorizes every version. Absent on old events and resync. */
    codeId: z
      .string()
      .regex(/^c_[a-z0-9]{4,16}$/)
      .optional(),
    at: z.string().datetime(),
  })
  .strict();

export type AiInvalidation = z.infer<typeof AiInvalidationSchema>;

/**
 * The data of one update on the `draft` channel of `/api/ai/live`: the person's text in the input of this chat has a new
 * version. It carries no text; the open page reads it when it needs it.
 */
export const AiDraftChangedSchema = z.strictObject({
  type: z.literal("ai.draft_changed"),
  conversationId: AiResourceIdSchema,
  revision: z.number().int().nonnegative(),
});

export type AiDraftChanged = z.infer<typeof AiDraftChangedSchema>;

/**
 * The data of the other update on that channel: a recording of the person in this chat is new, is a text now, was inserted,
 * discarded or deleted. The open page reads the recordings of the chat again.
 */
export const AiRecordingsChangedSchema = z.strictObject({
  type: z.literal("ai.recordings_changed"),
  conversationId: AiResourceIdSchema,
});

export type AiRecordingsChanged = z.infer<typeof AiRecordingsChangedSchema>;
