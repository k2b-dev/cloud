import type { SQL } from "bun";
import { z } from "zod";
import { sql } from "../runtime/clients";
import type { RequestAuthority } from "../server/middleware/auth";
import { inspectAiAudio } from "./audio-format";
import { assertAiConversationStorage } from "./conversation-storage";
import { AiSaveConversationDraftInputSchema } from "./http";
import { AiMessageDraftError, draftPerson, lockDraftPerson, saveMessageDraft } from "./message-drafts";
import { withAiShortIdForDb } from "./short-id";
import type { AiResolvedAudioModel } from "./transcription";

export const AiDictationStartSchema = z.object({
  operationId: z.uuid(),
  language: z
    .string()
    .regex(/^[a-z]{2}$/)
    .optional(),
});
export const AiDictationListSchema = z.object({ after: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(50).default(20) });
export type AiDictationStatus = "queued" | "running" | "succeeded" | "failed" | "canceled";
export type AiDictationDisposition = "pending" | "applied" | "discarded";
export type AiDictation = {
  id: string;
  operationId: string;
  status: AiDictationStatus;
  disposition: AiDictationDisposition;
  errorCode: string | null;
  createdAt: string;
};
type DictationRow = {
  id: string;
  short_id: string;
  operation_id: string;
  status: AiDictationStatus;
  disposition: AiDictationDisposition;
  error_code: string | null;
  created_at: Date;
};
/** The sound of a recording that the person can listen to. Its name is made up from the ID. */
export type AiRecording = { id: string; name: string; mediaType: string; size: number; recordedAt: string };
type RecordingRow = { short_id: string; source_path: string; media_type: string; size: number; created_at: Date };

const publicDictation = (row: DictationRow): AiDictation => ({
  id: row.short_id,
  operationId: row.operation_id,
  status: row.status,
  disposition: row.disposition,
  errorCode: row.error_code,
  createdAt: row.created_at.toISOString(),
});
const publicRecording = (row: RecordingRow): AiRecording => ({
  id: row.short_id,
  name: row.source_path.slice(row.source_path.lastIndexOf("/") + 1),
  mediaType: row.media_type,
  size: Number(row.size),
  recordedAt: row.created_at.toISOString(),
});
export class AiDictationConflict extends Error {}

/** Who asks about a recording, and in which chat. Only the person who spoke gets an answer, as for the text in the input. */
type Asking = { authority: RequestAuthority | null; conversationId: string };

/**
 * For everybody who writes a recording: the chat, then the person, then the draft and the recording. So neither the removal
 * of the chat nor that of the person can wait for a recording whose writer waits for them.
 */
const lockOwner = async (tx: SQL, { authority, conversationId }: Asking): Promise<string> => {
  const [chat] = await tx`SELECT id FROM ai.conversations WHERE id = ${conversationId}::uuid AND archived_at IS NULL FOR UPDATE`;
  if (!chat) throw new AiMessageDraftError("not_found");
  return lockDraftPerson(authority, conversationId, tx);
};

// Every query names its columns: an open connection would fail once on a `SELECT *` from before a new column.
const columns = () => sql`id, short_id, operation_id, status, disposition, error_code, created_at`;
/** A recording whose sound the person still has. One from before `keeps_sound` has it among the files of the chat. */
const hasSound = () => sql`keeps_sound AND source_bytes IS NOT NULL`;
/** What is left of the sound when nothing makes a text from it any more. */
const remainingSound = () => sql`CASE WHEN keeps_sound THEN source_bytes END`;

export const aiDictations = {
  async start(
    input: Asking & {
      operationId: string;
      bytes: Uint8Array;
      language?: string;
      resolveModel: () => Promise<AiResolvedAudioModel>;
    },
  ): Promise<AiDictation> {
    AiDictationStartSchema.parse(input);
    const { conversationId, operationId } = input;
    const format = inspectAiAudio(input.bytes);
    const hash = new Bun.CryptoHasher("sha256")
      .update(input.bytes)
      .update(JSON.stringify({ language: input.language ?? null }))
      .digest("hex");
    return sql.begin(async (tx) => {
      const userId = await lockOwner(tx, input);
      const [canceled] = await tx`SELECT operation_id FROM ai.dictation_cancellations
        WHERE conversation_id = ${conversationId} AND user_id = ${userId} AND operation_id = ${operationId}`;
      if (canceled) throw new AiDictationConflict("This recording operation was discarded.");
      const [previous] = await tx<(DictationRow & { request_hash: string })[]>`SELECT ${columns()}, request_hash FROM ai.dictations
        WHERE conversation_id = ${conversationId} AND user_id = ${userId} AND operation_id = ${operationId}`;
      if (previous) {
        if (previous.request_hash !== hash)
          throw new AiDictationConflict("This recording operation already has different audio or options.");
        return publicDictation(previous);
      }
      const [pending] = await tx`SELECT id FROM ai.dictations
        WHERE conversation_id = ${conversationId} AND user_id = ${userId} AND disposition = 'pending' LIMIT 1`;
      if (pending) throw new AiDictationConflict("Finish or discard the pending dictation before starting another.");
      const model = await input.resolveModel();
      await assertAiConversationStorage(tx, conversationId, input.bytes.byteLength);
      return withAiShortIdForDb(tx, "ai_dictations_short_id_key", async (db, shortId) => {
        const [created] = await db<DictationRow[]>`
          INSERT INTO ai.dictations (short_id, conversation_id, user_id, operation_id, request_hash, source_path, source_bytes, keeps_sound,
            media_type, model_profile_id, language)
          VALUES (${shortId}, ${conversationId}, ${userId}, ${operationId}, ${hash}, ${`/dictation-${shortId}.${format.extension}`},
            ${input.bytes}, true, ${format.mediaType}, ${model.profile.id}, ${input.language ?? null}) RETURNING ${columns()}`;
        return publicDictation(created!);
      });
    });
  },
  /** The recordings whose text waits to be inserted or discarded. */
  async list(input: Asking & { after?: string; limit?: number }) {
    const userId = await draftPerson(input.authority, input.conversationId, sql);
    const limit = Math.min(50, Math.max(1, input.limit ?? 20));
    // Cursor is opaque to the UI but validated as a UUID at the API boundary.
    const rows = await sql<DictationRow[]>`
      SELECT ${columns()} FROM ai.dictations
      WHERE conversation_id = ${input.conversationId} AND user_id = ${userId}
        AND disposition = 'pending' AND (${input.after ?? null}::uuid IS NULL OR id > ${input.after ?? null}::uuid)
      ORDER BY id LIMIT ${limit + 1}
    `;
    return { items: rows.slice(0, limit).map(publicDictation), nextCursor: rows.length > limit ? rows[limit - 1]!.id : null };
  },
  /** Whether a text is still made from a recording of this person. */
  async working(input: Asking): Promise<boolean> {
    const userId = await draftPerson(input.authority, input.conversationId, sql);
    const rows = await sql`SELECT 1 FROM ai.dictations WHERE conversation_id = ${input.conversationId} AND user_id = ${userId}
      AND disposition = 'pending' AND status IN ('queued', 'running') LIMIT 1`;
    return rows.length > 0;
  },
  async get(input: Asking & { id: string }) {
    const userId = await draftPerson(input.authority, input.conversationId, sql);
    const [row] = await sql<(DictationRow & { result: string | null })[]>`SELECT ${columns()}, result FROM ai.dictations
      WHERE conversation_id = ${input.conversationId} AND user_id = ${userId} AND short_id = ${input.id}`;
    return row ? { ...publicDictation(row), text: row.result } : null;
  },
  async discard(input: Asking & { id: string }) {
    return sql.begin(async (tx) => {
      const userId = await lockOwner(tx, input);
      await tx`UPDATE ai.dictations SET disposition = 'discarded', status = CASE WHEN status IN ('queued', 'running') THEN 'canceled' ELSE status END,
        source_bytes = ${remainingSound()}, lease_token = NULL, lease_until = NULL, updated_at = now()
        WHERE conversation_id = ${input.conversationId} AND user_id = ${userId} AND short_id = ${input.id} AND disposition = 'pending'`;
    });
  },
  async discardOperation(input: Asking & { operationId: string }) {
    z.uuid().parse(input.operationId);
    return sql.begin(async (tx) => {
      // Same lock as start/apply: the marker also fences a start that has not arrived yet.
      const userId = await lockOwner(tx, input);
      const [row] = await tx<{ disposition: AiDictationDisposition }[]>`SELECT disposition FROM ai.dictations
        WHERE conversation_id = ${input.conversationId} AND user_id = ${userId} AND operation_id = ${input.operationId}`;
      if (row?.disposition === "applied") return { disposition: "applied" as const };
      await tx`INSERT INTO ai.dictation_cancellations (conversation_id, user_id, operation_id)
        VALUES (${input.conversationId}, ${userId}, ${input.operationId}) ON CONFLICT DO NOTHING`;
      await tx`UPDATE ai.dictations SET disposition = 'discarded', status = 'canceled',
        source_bytes = ${remainingSound()}, lease_token = NULL, lease_until = NULL, updated_at = now()
        WHERE conversation_id = ${input.conversationId} AND user_id = ${userId} AND operation_id = ${input.operationId}
          AND disposition = 'pending'`;
      return { disposition: "discarded" as const };
    });
  },
  async retry(input: Asking & { id: string }) {
    return sql.begin(async (tx) => {
      const userId = await lockOwner(tx, input);
      await tx`UPDATE ai.dictations SET status = 'queued', attempts = 0, error_code = NULL, next_attempt_at = now(), updated_at = now()
        WHERE conversation_id = ${input.conversationId} AND user_id = ${userId} AND short_id = ${input.id}
          AND status = 'failed' AND disposition = 'pending' AND source_bytes IS NOT NULL`;
    });
  },
  async apply(input: Asking & { id: string } & z.infer<typeof AiSaveConversationDraftInputSchema>) {
    const { authority, conversationId, expectedRevision } = input;
    AiSaveConversationDraftInputSchema.parse({ expectedRevision, content: input.content });
    return sql.begin(async (tx) => {
      const userId = await lockOwner(tx, input);
      // Nobody changes a finished recording without the lock of the chat, so its row is locked only after the draft.
      const [row] = await tx<{ id: string; status: AiDictationStatus; disposition: AiDictationDisposition; result: string | null }[]>`
        SELECT id, status, disposition, result FROM ai.dictations
        WHERE conversation_id = ${conversationId} AND user_id = ${userId} AND short_id = ${input.id}`;
      if (!row) throw new Error("Dictation is unavailable.");
      if (row.disposition !== "pending") return { disposition: row.disposition, draft: null };
      if (row.status !== "succeeded" || row.result === null) throw new AiDictationConflict("Dictation is not ready.");
      const text = [...input.content.filter((part) => part.type === "text").map((part) => part.text), row.result]
        .filter(Boolean)
        .join("\n\n");
      const content = [...(text ? [{ type: "text" as const, text }] : []), ...input.content.filter((part) => part.type !== "text")];
      AiSaveConversationDraftInputSchema.parse({ expectedRevision, content });
      const draft = await saveMessageDraft(tx, { authority, conversationId, expectedRevision, content });
      await tx`UPDATE ai.dictations SET disposition = 'applied', updated_at = now() WHERE id = ${row.id}`;
      return { disposition: "applied" as const, draft };
    });
  },
};

/** What the person recorded in a chat and can still listen to, also after the text was sent or discarded. */
export const aiRecordings = {
  /** Newest first. */
  async list(input: Asking): Promise<AiRecording[]> {
    const userId = await draftPerson(input.authority, input.conversationId, sql);
    const rows = await sql<RecordingRow[]>`
      SELECT short_id, source_path, media_type, octet_length(source_bytes) AS size, created_at FROM ai.dictations
      WHERE conversation_id = ${input.conversationId} AND user_id = ${userId} AND ${hasSound()}
      ORDER BY created_at DESC, id DESC`;
    return rows.map(publicRecording);
  },
  async read(input: Asking & { id: string }): Promise<(AiRecording & { bytes: Uint8Array<ArrayBuffer> }) | null> {
    const userId = await draftPerson(input.authority, input.conversationId, sql);
    const [row] = await sql<(RecordingRow & { bytes: Uint8Array })[]>`
      SELECT short_id, source_path, media_type, octet_length(source_bytes) AS size, created_at, source_bytes AS bytes FROM ai.dictations
      WHERE conversation_id = ${input.conversationId} AND user_id = ${userId} AND short_id = ${input.id} AND ${hasSound()}`;
    return row ? { ...publicRecording(row), bytes: new Uint8Array(row.bytes) } : null;
  },
  /** Deletes the sound. A text that is still made from it, or can be tried again, keeps the bytes until it is there. */
  async remove(input: Asking & { id: string }): Promise<boolean> {
    return sql.begin(async (tx) => {
      const userId = await lockOwner(tx, input);
      const removed = await tx`UPDATE ai.dictations SET keeps_sound = false, updated_at = now(),
          source_bytes = CASE WHEN disposition = 'pending' AND status IN ('queued', 'running', 'failed') THEN source_bytes END
        WHERE conversation_id = ${input.conversationId} AND user_id = ${userId} AND short_id = ${input.id} AND ${hasSound()}
        RETURNING id`;
      return removed.length > 0;
    });
  },
};
