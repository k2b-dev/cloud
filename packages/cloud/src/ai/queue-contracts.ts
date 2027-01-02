import { z } from "zod";
import type { AiDraftContentPart } from "./types";

/**
 * Personal-chat contract: bound waiting follow-ups to 20 per chat and reject
 * overload without dropping accepted entries. Automation capacity is separate.
 */
export const AI_MESSAGE_QUEUE_LIMIT = 20;

/** The message holds a file of a former Project. It keeps its text, and Cloud starts it only after the person edited it. */
export const AI_QUEUE_PROJECT_FILE_GONE = "project_file_gone";

/**
 * Why a message was not sent when its turn came: the person may not use Cloud now, or the account or the API key of the
 * program that sent it has ended. The message keeps its text and its files. Sending it again as the same sender helps only
 * if this changed, for example when the account was unlocked. So the chat offers the person to take the message back into
 * the field and send it with their own sign-in, or to remove it.
 */
export type AiSenderRefusal = "sender_blocked" | "sender_account_ended" | "sender_key_ended";

/** Server-authored display metadata. href is projected for the current viewer. */
// Schema construction has no effects; browser consumers that only need types or the queue limit can omit it.
export const AiMessageOriginSchema = /* @__PURE__ */ (() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("person"), id: z.string(), name: z.string() }).strict(),
    z
      .object({
        kind: z.literal("automation"),
        id: z.string(),
        name: z.string(),
        href: z.string().optional(),
        /** false: Cloud could not name the automation for this viewer; `name` is then only the word "Automation". */
        named: z.literal(false).optional(),
      })
      .strict(),
    z.object({ kind: z.literal("wakeup"), id: z.string(), name: z.string(), scheduledAt: z.iso.datetime() }).strict(),
    z.object({ kind: z.literal("chat"), id: z.string(), name: z.string(), href: z.string().optional() }).strict(),
  ]))();
export type AiMessageOrigin = z.infer<typeof AiMessageOriginSchema>;

/** Durable provenance supplied by the platform, without display snapshots or links. */
export type AiStoredMessageOrigin =
  | { kind: "person"; id: string }
  | { kind: "automation"; id: string; runId?: string; resource?: { type: string; id: string } }
  | { kind: "wakeup"; id: string; scheduledAt: string }
  | { kind: "chat"; id: string; turnId: string };

export const AiQueuedMessageSchema = /* @__PURE__ */ (() =>
  z.object({
    /** Stable entry ID and submission idempotency key; retries never allocate another ID. */
    id: z.uuid(),
    text: z.string(),
    origin: AiMessageOriginSchema,
    state: z.enum(["pending", "sending", "failed"]),
    createdAt: z.iso.datetime(),
    authorIsViewer: z.boolean(),
    /**
     * Whether the viewer may edit the entry, which takes it back into their draft: what they wrote, and what a program with
     * their key, their alarm or their own agent in another chat wrote for them. Never what Code wrote.
     */
    mayEdit: z.boolean(),
    /** Whether the viewer may send the entry now or try it again, in the session that asks: the app sends only what was queued in the app. */
    maySend: z.boolean(),
    /** Whether the viewer may remove the entry: the person whose message it is, and whoever manages the agent. */
    mayRemove: z.boolean(),
    /** Why Cloud could not start or send the entry, as a stable code (e.g. `dispatch_failed`, `project_file_gone` or an `AiSenderRefusal`); null while nothing failed. */
    error: z.string().nullable(),
    /** Cloud could not start the entry and tries again by itself; `state` then still reads `failed`. */
    retrying: z.boolean(),
  }))();
export type AiQueuedMessage = z.infer<typeof AiQueuedMessageSchema> & { content: AiDraftContentPart[] };

/** Result of POST /conversations/:id/queue/:entryId/send-now. Reconcile uncertain HTTP outcomes by entry ID. */
export type AiSendQueuedMessageResult = {
  id: string;
  state: "sending" | "submitted" | "failed";
  turnId: string | null;
  /** Only with state failed: why it was not sent (e.g. interruption_unconfirmed, cancelled); null when Send now was never requested. */
  error?: string | null;
};

/**
 * Queue changes use the existing /api/ai/live user channel: ai.invalidated,
 * conversation-detail + conversation-list. Reload the authorized queue snapshot
 * after this event; never poll. No origin or per-viewer fields travel in fanout.
 */
export type AiQueueLiveEvent = import("./live-events").AiInvalidation;
