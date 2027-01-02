import type { Input, Message } from "@k2b/nessi";
import type { Context } from "hono";
import { z } from "zod";
import { BLOCK_LIMITS } from "../blocks/schema";
import { CapabilityAppIdSchema, CloudResourceRefSchema } from "../contracts/capabilities";
import { type AuthContext, err, fail, respond } from "../server";
import { AiModelRequestSchema } from "../shared/ai-models";
import { aiAttachmentMarker } from "./attachments";
import { CODE_RUNTIME_TOOL_NAMES } from "./browser-code-contracts";
import { AiChatGone } from "./chat-asker";
import { hasAiChoiceProvenance } from "./choices";
import { AiCurrentViewSchema } from "./current-view";
import { hasAiFormProvenance } from "./forms";
import { AI_DRAFT_QUOTE_MAX_ITEMS, AI_TURN_ATTACHMENT_MAX_ITEMS } from "./limits";
import { AI_LOCAL_TOOL_NAMES, AiLocalClientSchema, AiLocalContextSchema } from "./local-tool-contracts";
import { AiQuotaError } from "./quotas";
import { AiQuoteDraftSchema, aiNeutralizeQuoteMarkers } from "./quote-markers";
import { AiResourceMarkerSchema } from "./resource-markers";
import { AI_SHORT_ID_PATTERN } from "./short-id";
import { AI_SKILL_NAME_MAX_CHARS, AI_SKILL_NAME_PATTERN } from "./skill-format";
import { AI_MESSAGE_FEEDBACK_REASONS, type AiClientToolId, type AiDraftContentPart, type AiUserContentPart } from "./types";
import { isAiSettingsError } from "./validate";

/**
 * Why `content` breaks the bounds of one message, or null: at most 20000 characters of text, quoted passages included,
 * at most the attachment limit, and at most ten quotes. Drafts, edited queued messages and retries share it.
 */
export const aiDraftContentProblem = (content: readonly AiDraftContentPart[]): string | null => {
  const text = content.reduce((length, part) => length + (part.type === "text" || part.type === "quote" ? part.text.length : 0), 0);
  if (text > 20_000) return "A message holds at most 20000 characters, quotes included.";
  if (content.filter((part) => part.type !== "text" && part.type !== "quote").length > AI_TURN_ATTACHMENT_MAX_ITEMS)
    return `A message can attach at most ${AI_TURN_ATTACHMENT_MAX_ITEMS} items.`;
  if (content.filter((part) => part.type === "quote").length > AI_DRAFT_QUOTE_MAX_ITEMS)
    return `A message can quote at most ${AI_DRAFT_QUOTE_MAX_ITEMS} passages.`;
  return null;
};

/** Lower case, because the database compares the ID in a draft as text. */
export const AiDraftUploadIdSchema = z.uuid().toLowerCase();

export const AiDraftContentPartSchema = z.discriminatedUnion("type", [
  // Typed text never passes for a quote Cloud checked.
  z.strictObject({ type: z.literal("text"), text: z.string().max(20_000).transform(aiNeutralizeQuoteMarkers) }),
  AiResourceMarkerSchema.extend({ type: z.literal("resource"), inline: z.boolean().optional() }).strict(),
  z
    .object({
      type: z.literal("file"),
      path: z.string().trim().min(1).max(500),
      mediaType: z.string().trim().min(1).max(120),
      size: z.number().int().min(0),
      version: z.number().int().min(1),
      inline: z.boolean().optional(),
    })
    .strict(),
  z.strictObject({
    type: z.literal("upload"),
    id: AiDraftUploadIdSchema,
    name: z.string().min(1).max(200),
    mediaType: z.string().trim().min(1).max(120),
    size: z.number().int().min(0),
  }),
  AiQuoteDraftSchema.extend({ type: z.literal("quote") }).strict(),
]);

export const AiConversationDraftInputSchema = z
  .object({
    content: z.array(AiDraftContentPartSchema).max(AI_TURN_ATTACHMENT_MAX_ITEMS * 2 + 1 + AI_DRAFT_QUOTE_MAX_ITEMS),
  })
  .strict()
  .superRefine((value, context) => {
    const problem = aiDraftContentProblem(value.content);
    if (problem) context.addIssue({ code: "custom", path: ["content"], message: problem });
  });

export const AiInitialConversationDraftInputSchema = z
  .object({
    content: z
      .array(z.union([AiDraftContentPartSchema.options[0], AiDraftContentPartSchema.options[1]]))
      .max(AI_TURN_ATTACHMENT_MAX_ITEMS * 2 + 1),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.content.filter((part) => part.type === "resource").length > AI_TURN_ATTACHMENT_MAX_ITEMS) {
      context.addIssue({ code: "custom", path: ["content"], message: `A draft can attach at most ${AI_TURN_ATTACHMENT_MAX_ITEMS} items` });
    }
  });

export const AiCapabilityRefSchema = z.object({
  appId: z.string().trim().min(1).max(100),
  kind: z.enum(["query", "action"]),
  id: z.string().trim().min(1).max(200),
});

export const AiToolPreloadSchema = z.union([
  z.object({ name: z.string().trim().min(1).max(200) }).strict(),
  AiCapabilityRefSchema.strict(),
]);

export const AiCreateConversationInputSchema = z
  .object({
    /** The agent to which the chat belongs. Without it, this is the default agent of the person. */
    agentId: z.string().regex(AI_SHORT_ID_PATTERN).optional(),
    place: CloudResourceRefSchema.optional(),
    requestId: z.uuid().optional(),
    title: z.string().trim().min(1).max(120).optional(),
    draft: AiInitialConversationDraftInputSchema.optional(),
    preloadTools: z.array(AiToolPreloadSchema).max(8).optional(),
    allowedTools: z.array(z.string().min(1).max(200)).max(64).optional(),
    skills: z
      .array(z.string().trim().min(1).max(AI_SKILL_NAME_MAX_CHARS).regex(AI_SKILL_NAME_PATTERN))
      .max(AI_TURN_ATTACHMENT_MAX_ITEMS)
      .optional(),
    launchedByAppId: CapabilityAppIdSchema.optional(),
  })
  .superRefine((input, ctx) => {
    if (!input.place) return;
    if (input.agentId !== undefined)
      ctx.addIssue({ code: "custom", path: ["agentId"], message: "A place chat belongs to the default agent of the person." });
    for (const key of ["title", "preloadTools", "allowedTools", "skills", "launchedByAppId"] as const) {
      if (input[key] !== undefined)
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: "Place chats use the normal Assistant catalog and the place's title. Configure the chat after creation.",
        });
    }
  });

export const AiMessageFeedbackInputSchema = z
  .object({
    rating: z.enum(["up", "down"]),
    reasons: z.array(z.enum(AI_MESSAGE_FEEDBACK_REASONS)).max(AI_MESSAGE_FEEDBACK_REASONS.length).default([]),
    comment: z.string().trim().max(1000).nullish(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.rating === "up" && (value.reasons.length > 0 || value.comment)) {
      context.addIssue({ code: "custom", path: ["reasons"], message: "Positive feedback cannot include problem details." });
    }
    if (value.rating === "down" && value.reasons.length === 0 && !value.comment) {
      context.addIssue({ code: "custom", path: ["reasons"], message: "Choose a reason or describe the problem." });
    }
  });

export const AiSaveConversationDraftInputSchema = AiConversationDraftInputSchema.extend({
  expectedRevision: z.number().int().min(0),
});

export type AiDraftContentPartInput = z.infer<typeof AiDraftContentPartSchema> & AiDraftContentPart;

export const AiUserContentPartSchema = z.union([
  // Typed text never passes for a quote Cloud checked.
  z.string().trim().min(1).max(20000).transform(aiNeutralizeQuoteMarkers),
  z
    .object({
      type: z.literal("text"),
      text: z.string().trim().min(1).max(20000).transform(aiNeutralizeQuoteMarkers),
    })
    .strict(),
  // Attachment already uploaded to the conversation file store.
  z
    .object({
      type: z.literal("attachment"),
      path: z.string().trim().min(1).max(500),
      mediaType: z.string().trim().max(120).default("application/octet-stream"),
      size: z.number().int().min(0).default(0),
    })
    .strict(),
]);

export type AiTurnContentPart = z.infer<typeof AiUserContentPartSchema>;

export const AiClientToolIdSchema = z.enum(["local_bash", ...AI_LOCAL_TOOL_NAMES, ...CODE_RUNTIME_TOOL_NAMES] satisfies [
  AiClientToolId,
  ...AiClientToolId[],
]);

// Names use aiCapabilityToolName's provider grammar and 64-character limit. The 64-item cap matches allowedTools, with headroom
// for retired and not-yet-known names; 64 names × 64 ASCII characters bounds advertised name text to 4 KiB.
const AI_CLIENT_TOOL_MAX_ITEMS = 64;
const AiClientToolIdsSchema = z
  .array(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/))
  .max(AI_CLIENT_TOOL_MAX_ITEMS)
  .refine((ids) => new Set(ids).size === ids.length, "Client tool IDs must be unique")
  .transform((ids) => ids.filter((id): id is AiClientToolId => AiClientToolIdSchema.safeParse(id).success));

export const AiTurnInputSchema = z
  .object({
    message: z.string().trim().max(20000).optional(),
    content: z
      .array(AiUserContentPartSchema)
      .min(1)
      .max(AI_TURN_ATTACHMENT_MAX_ITEMS * 2 + 1)
      .optional(),
    model: AiModelRequestSchema.optional(),
    clientToolIds: AiClientToolIdsSchema.optional(),
  })
  .strict()
  .refine((input) => Boolean(input.message?.trim() || input.content?.length), {
    message: "Message or content is required.",
    path: ["message"],
  })
  .refine(
    (input) =>
      (input.content?.filter((part) => typeof part !== "string" && part.type === "attachment").length ?? 0) <= AI_TURN_ATTACHMENT_MAX_ITEMS,
    {
      message: `A turn can attach at most ${AI_TURN_ATTACHMENT_MAX_ITEMS} files`,
      path: ["content"],
    },
  );

export type AiTurnInput = z.infer<typeof AiTurnInputSchema>;

/**
 * One message, from every sender: the browser, the phone, `cld` and scripts. `key` makes a second attempt safe. Either
 * `draftRevision` sends the text in the input that the person has seen in this version, or `content` brings the text along.
 */
export const AiSendMessageInputSchema = z
  .object({
    key: z.uuid(),
    draftRevision: z.number().int().min(1).optional(),
    content: AiConversationDraftInputSchema.shape.content.min(1).optional(),
    /** Join the queue of the chat instead of starting a turn at once. */
    queue: z.literal(true).optional(),
    currentView: AiCurrentViewSchema.optional(),
    model: AiModelRequestSchema.optional(),
    clientToolIds: AiClientToolIdsSchema.optional(),
    /** Set by a local client such as cld; the web never sends it. */
    client: AiLocalClientSchema.optional(),
    /** AGENTS.md files and local Skills a local client found; only valid together with client. */
    localContext: AiLocalContextSchema.optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if ((input.draftRevision === undefined) === (input.content === undefined))
      context.addIssue({ code: "custom", path: ["content"], message: "Send either draftRevision or content." });
    const problem = input.content && aiDraftContentProblem(input.content);
    if (problem) context.addIssue({ code: "custom", path: ["content"], message: problem });
  })
  .refine((input) => !input.currentView || !input.client, { message: "Page references belong to the web panel.", path: ["currentView"] })
  .refine((input) => !input.localContext || Boolean(input.client), {
    message: "Local context requires a local client.",
    path: ["localContext"],
  });

export const AiSteerInputSchema = z.strictObject({
  // Steered words are the person's own, like a sent message: a typed quote marker never passes for a checked quote.
  message: z.string().trim().min(1).max(20000).transform(aiNeutralizeQuoteMarkers),
  clientRequestId: z.string().trim().min(1).max(120),
});

export const AiCompactionInputSchema = z
  .object({
    model: AiModelRequestSchema.optional(),
  })
  .strict();

export type AiCompactionInput = z.infer<typeof AiCompactionInputSchema>;

export const AiMessageRetryModeSchema = z.enum(["retry", "details", "concise"]);
export type AiMessageRetryMode = z.infer<typeof AiMessageRetryModeSchema>;

export const AiMessageRetryInputSchema = z
  .object({
    mode: AiMessageRetryModeSchema.default("retry"),
    // The newest message that the person saw. If the chat has gone on since, Cloud deletes nothing and refuses the retry.
    newestMessageId: z.string().min(1).max(120).optional(),
    content: z
      .array(AiUserContentPartSchema)
      .min(1)
      .max(AI_TURN_ATTACHMENT_MAX_ITEMS * 2 + 1)
      .optional(),
    model: AiModelRequestSchema.optional(),
    clientToolIds: AiClientToolIdsSchema.optional(),
    client: AiLocalClientSchema.optional(),
    localContext: AiLocalContextSchema.omit({ selectedSkills: true }).optional(),
  })
  .strict()
  .refine((input) => !input.localContext || Boolean(input.client), {
    message: "Local context requires a local client.",
    path: ["localContext"],
  })
  .refine(
    (input) =>
      (input.content?.filter((part) => typeof part !== "string" && part.type === "attachment").length ?? 0) <= AI_TURN_ATTACHMENT_MAX_ITEMS,
    {
      message: `A retry can attach at most ${AI_TURN_ATTACHMENT_MAX_ITEMS} files`,
      path: ["content"],
    },
  );

export type AiMessageRetryInput = z.infer<typeof AiMessageRetryInputSchema>;

export const AiMessageForkInputSchema = z.strictObject({
  title: z.string().trim().min(1).max(120).optional(),
});

export type AiMessageForkInput = z.infer<typeof AiMessageForkInputSchema>;

/** Map one wire input part to a nessi content part (attachments become VFS marker text). */
const toModelContentPart = (part: AiTurnContentPart): AiUserContentPart => {
  if (typeof part === "string") return { type: "text", text: part };
  if (part.type === "attachment") return { type: "text", text: aiAttachmentMarker(part) };
  return part;
};

export const aiTurnInputToContent = (input: AiTurnInput): string | AiUserContentPart[] => {
  const message = input.message?.trim() ?? "";
  if (!input.content?.length) return message;

  // Attachment markers don't count as prose — a message plus attachments-only
  // content still needs the message prepended as its text part.
  const hasTextPart = input.content.some((part) => {
    if (typeof part === "string") return part.trim().length > 0;
    return part.type === "text" && part.text.trim().length > 0;
  });
  const content = input.content.map(toModelContentPart);
  return message && !hasTextPart ? [{ type: "text", text: message }, ...content] : content;
};

/** Normalize turn input into a nessi Input (loop prompt) and its persisted user Message. */
export const aiInputToUserMessage = (content: string | AiUserContentPart[]): { input: Input; message: Message } => {
  if (typeof content === "string") {
    return { input: content, message: { role: "user", content: [{ type: "text", text: content }] } };
  }
  const parts = content.map((part) => (typeof part === "string" ? { type: "text" as const, text: part } : part));
  return { input: parts, message: { role: "user", content: parts } };
};

export const AiReplayQuerySchema = z.object({
  after: z.string().trim().min(1).optional(),
});

export const AiApiErrorSchema = z.object({
  message: z.string(),
  code: z.string().optional(),
  errors: z.record(z.string(), z.string()).optional(),
});

const conflict = (message: string) => ({ code: "CONFLICT" as const, message, status: 409 as const });

export const toAiErrorResponse = (c: Context<AuthContext>, error: unknown) => {
  if (error instanceof AiChatGone) return respond(c, fail(err.notFound("Conversation")));
  if (error instanceof AiQuotaError) return c.json({ ok: false, error: error.message, message: error.message, code: error.code }, 429);
  if (isAiSettingsError(error)) {
    return c.json(
      { ok: false, code: error.aiError.code, message: error.aiError.message, error: error.aiError.message },
      error.aiError.code === "model_policy_mismatch" ? 400 : 409,
    );
  }
  const message = error instanceof Error ? error.message : "AI request failed";
  if (message.includes("idx_ai_turns_one_active"))
    return respond(c, fail({ ...err.conflict("Running turn already exists"), code: "turn_running" }));
  return respond(c, fail(err.internal(message)));
};

export const toAiActionFailureResponse = (
  c: Context<AuthContext>,
  result: { ok: false; status: 400 | 403 | 404 | 409; message: string },
) => {
  const failure =
    result.status === 400
      ? err.badInput(result.message)
      : result.status === 403
        ? err.forbidden(result.message)
        : result.status === 404
          ? // err.notFound appends " not found" to its subject — the runtime message is already complete.
            { code: "NOT_FOUND" as const, message: result.message, status: 404 as const }
          : conflict(result.message);
  return respond(c, fail(failure));
};

export const AiChoiceInputSchema = z.strictObject({
  turnId: z.string().regex(AI_SHORT_ID_PATTERN),
  toolCallId: z.string().min(1).max(500),
  blockId: z.string().min(1).max(80),
  // The view's option count and mode are authoritative, checked under the conversation lock.
  ids: z.array(z.string()).max(BLOCK_LIMITS.rows),
});

export const AiFormInputSchema = z.strictObject({
  turnId: z.string().regex(AI_SHORT_ID_PATTERN),
  toolCallId: z.string().min(1).max(500),
  blockId: z.string().min(1).max(80),
  // Semantic types, required values and all field limits come from the issued form under the admission lock.
  values: z.unknown(),
});

export const AiClientToolResultSchema = z.unknown().refine((value) => !hasAiChoiceProvenance(value) && !hasAiFormProvenance(value), {
  message: "Choice and form provenance is server-owned.",
});
