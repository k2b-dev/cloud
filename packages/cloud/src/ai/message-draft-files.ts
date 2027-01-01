import type { SQL } from "bun";
import { sql } from "../runtime/clients";
import { stripImageMetadata } from "../services/image-metadata";
import { assertAiConversationStorage, freeAiFilePaths, missingAiConversationStorage } from "./conversation-storage";
import { aiDraftUploads, aiUploadPath } from "./draft-content";
import { isAiImage } from "./file-media-type";
import type { AiFileStat } from "./files-store";
import type { AiDraftContentPart, AiDraftUpload } from "./types";

/**
 * How long a file stays that no draft names any more, unless the chat needs the room. Another device can still hold a text
 * that names it, such as a phone that was offline.
 */
export const AI_DRAFT_FILE_RETENTION_DAYS = 7;
const PRUNE_BATCH = 200;

/** Files that a text names are gone. `names` says which; the text itself is fine. */
export class AiDraftFilesMissing extends Error {
  constructor(readonly names: string[]) {
    super(`Files of the draft no longer exist: ${names.join(", ")}`);
  }
}
/** The ID stands for another file already. */
export class AiDraftFileTaken extends Error {}

/** Whose draft in which chat. The functions here ask nobody for a right: every caller got `userId` from `draftPerson()`. */
type Owner = { conversationId: string; userId: string };
type FileRow = { id: string; name: string; media_type: string; size: number | string };
const toUpload = (row: FileRow): AiDraftUpload => ({ id: row.id, name: row.name, mediaType: row.media_type, size: Number(row.size) });
const sameFile = (left: AiDraftUpload, right: AiDraftUpload) =>
  left.id === right.id && left.name === right.name && left.mediaType === right.mediaType && left.size === right.size;
const idsOf = (uploads: readonly AiDraftUpload[]) => sql(uploads.map((upload) => upload.id));
/** Whether the stored draft names the file `file`, an alias of this table. */
const namedByDraft = () => sql`EXISTS (SELECT 1 FROM ai.message_drafts draft
  WHERE draft.conversation_id = file.conversation_id AND draft.user_id = file.user_id
    AND draft.content @> jsonb_build_array(jsonb_build_object('type', 'upload', 'id', file.id::text)))`;

/**
 * Deletes files that the person removed from their stored draft, the oldest first and only as many as free `bytes`. If all
 * of them are not enough, they stay. A file that no draft has named yet stays too: its page is about to save it.
 */
const makeRoom = async (tx: SQL, owner: Owner, bytes: number): Promise<void> => {
  await tx`WITH removed AS (
      SELECT id, sum(size) OVER (ORDER BY last_named_at, created_at, id) - size AS freed_before, sum(size) OVER () AS freed_by_all
      FROM ai.message_draft_files file WHERE conversation_id = ${owner.conversationId}::uuid AND user_id = ${owner.userId}::uuid
        AND last_named_at IS NOT NULL AND NOT ${namedByDraft()})
    DELETE FROM ai.message_draft_files file USING removed
      WHERE file.conversation_id = ${owner.conversationId}::uuid AND file.user_id = ${owner.userId}::uuid AND file.id = removed.id
        AND removed.freed_before < ${bytes} AND removed.freed_by_all >= ${bytes}`;
};

/** Stores an upload. The same ID again gives the first result, so a lost answer costs nothing. The caller locked the chat and the person. */
export const addDraftFile = async (
  tx: SQL,
  owner: Owner,
  file: { id: string; name: string; mediaType: string; bytes: Uint8Array },
): Promise<AiDraftUpload> => {
  const bytes = isAiImage(file.name, file.mediaType) ? stripImageMetadata(file.bytes) : file.bytes;
  const upload = { id: file.id, name: file.name, mediaType: file.mediaType, size: bytes.byteLength };
  const [known] = await listDraftFiles(owner, tx, [upload]);
  if (known) {
    if (!sameFile(known, upload)) throw new AiDraftFileTaken("This ID stands for another file.");
    return known;
  }
  const missing = await missingAiConversationStorage(tx, owner.conversationId, upload.size);
  if (missing > 0) {
    await makeRoom(tx, owner, missing);
    await assertAiConversationStorage(tx, owner.conversationId, upload.size);
  }
  // The page puts this answer into the draft, so it says what the database stored.
  const [stored] = await tx<FileRow[]>`INSERT INTO ai.message_draft_files (conversation_id, user_id, id, name, media_type, size, bytes)
    VALUES (${owner.conversationId}::uuid, ${owner.userId}::uuid, ${upload.id}::uuid, ${upload.name}, ${upload.mediaType}, ${upload.size}, ${bytes})
    RETURNING id, name, media_type, size`;
  return toUpload(stored!);
};

export const listDraftFiles = async (
  owner: Owner,
  db: SQL = sql,
  only?: readonly Pick<AiDraftUpload, "id">[],
): Promise<AiDraftUpload[]> => {
  if (only && !only.length) return [];
  const rows = await db<FileRow[]>`SELECT id, name, media_type, size FROM ai.message_draft_files
    WHERE conversation_id = ${owner.conversationId}::uuid AND user_id = ${owner.userId}::uuid
      ${only ? sql`AND id IN ${sql(only.map((file) => file.id))}` : sql``}
    ORDER BY created_at, id`;
  return rows.map(toUpload);
};

export const readDraftFile = async (owner: Owner, id: string, db: SQL = sql): Promise<(AiDraftUpload & { bytes: Uint8Array }) | null> => {
  const [row] = await db<(FileRow & { bytes: Uint8Array })[]>`SELECT id, name, media_type, size, bytes FROM ai.message_draft_files
    WHERE conversation_id = ${owner.conversationId}::uuid AND user_id = ${owner.userId}::uuid AND id = ${id}::uuid`;
  return row ? { ...toUpload(row), bytes: row.bytes } : null;
};

/** Deletes a file at once, unless the stored draft names it. */
export const deleteDraftFile = async (tx: SQL, owner: Owner, id: string): Promise<"deleted" | "in_use" | "not_found"> => {
  if (!(await listDraftFiles(owner, tx, [{ id }])).length) return "not_found";
  const deleted = await tx`DELETE FROM ai.message_draft_files file WHERE conversation_id = ${owner.conversationId}::uuid
    AND user_id = ${owner.userId}::uuid AND id = ${id}::uuid AND NOT ${namedByDraft()} RETURNING id`;
  return deleted.length ? "deleted" : "in_use";
};

/**
 * Checks the files that `after` names newly, and notes the moment for each file that a draft begins or stops to name. The
 * note also keeps the cleanup away from a file that is named at the same moment.
 */
export const nameDraftFiles = async (
  tx: SQL,
  owner: Owner,
  before: readonly AiDraftContentPart[],
  after: readonly AiDraftContentPart[],
): Promise<void> => {
  const [old, next] = [aiDraftUploads(before), aiDraftUploads(after)];
  const added = next.filter((file) => !old.some((other) => sameFile(other, file)));
  const changed = [...added, ...old.filter((file) => !next.some((other) => other.id === file.id))];
  if (!changed.length) return;
  const rows = await tx<FileRow[]>`UPDATE ai.message_draft_files SET last_named_at = now()
    WHERE conversation_id = ${owner.conversationId}::uuid AND user_id = ${owner.userId}::uuid AND id IN ${idsOf(changed)}
    RETURNING id, name, media_type, size`;
  const stored = rows.map(toUpload);
  const missing = added.filter((file) => !stored.some((other) => sameFile(other, file)));
  if (missing.length) throw new AiDraftFilesMissing(missing.map((file) => file.name));
};

/**
 * The files leave the draft for a message that this transaction stores. One that the stored draft still names stays there
 * as well: a message that the person sends beside their draft may name the same file. It is stored twice then and counts twice.
 */
const releaseDraftFiles = async (tx: SQL, owner: Owner, uploads: readonly AiDraftUpload[]) => {
  const released = await tx`DELETE FROM ai.message_draft_files file WHERE conversation_id = ${owner.conversationId}::uuid
    AND user_id = ${owner.userId}::uuid AND id IN ${idsOf(uploads)} AND NOT ${namedByDraft()} RETURNING id`;
  if (released.length < uploads.length) await assertAiConversationStorage(tx, owner.conversationId, 0);
};

/** Where the bytes of a message lie before it starts: with the draft, or with the message that waits. */
type Source = { userId: string } | { messageId: string };

/**
 * Puts the files of a message into its chat, each under its name or the next free number. The answer is by the path that
 * the message names until now, `aiUploadPath()`. The caller locked the chat, so nobody can take a name in between. The
 * storage limit counted these files already, and nothing can refuse them here for their size.
 */
export const placeUploads = async (
  tx: SQL,
  input: { conversationId: string; uploads: readonly AiDraftUpload[]; from: Source },
): Promise<Map<string, AiFileStat>> => {
  const { conversationId, uploads, from } = input;
  const placed = new Map<string, AiFileStat>();
  const missing: string[] = [];
  const paths = await freeAiFilePaths(
    tx,
    conversationId,
    uploads.map((upload) => `/${upload.name}`),
  );
  for (const [index, upload] of uploads.entries()) {
    const source =
      "messageId" in from
        ? sql`ai.queued_message_files WHERE message_id = ${from.messageId}::uuid AND path = ${aiUploadPath(upload)}`
        : sql`ai.message_draft_files WHERE conversation_id = ${conversationId}::uuid AND user_id = ${from.userId}::uuid
            AND id = ${upload.id}::uuid AND name = ${upload.name}`;
    const [row] = await tx<{ path: string; updated_at: Date | string; version: number | string }[]>`
      INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin, updated_at)
      SELECT ${conversationId}::uuid, ${paths[index]!}, bytes, media_type, size, 'user', now() FROM ${source}
        AND media_type = ${upload.mediaType} AND size = ${upload.size}
      RETURNING path, updated_at, version`;
    if (!row) missing.push(upload.name);
    else
      placed.set(aiUploadPath(upload), {
        path: row.path,
        size: upload.size,
        mediaType: upload.mediaType,
        origin: "user",
        updatedAt: new Date(row.updated_at).toISOString(),
        version: Number(row.version),
      });
  }
  if (missing.length) throw new AiDraftFilesMissing(missing);
  if ("userId" in from) await releaseDraftFiles(tx, { conversationId, userId: from.userId }, uploads);
  return placed;
};

/** A message that waits carries its files itself, under a path that holds the ID: two of them may have the same name. */
export const queueUploads = async (tx: SQL, owner: Owner, messageId: string, uploads: readonly AiDraftUpload[]): Promise<void> => {
  const missing: string[] = [];
  for (const upload of uploads) {
    const moved = await tx`INSERT INTO ai.queued_message_files (message_id, path, bytes, media_type, size, origin, updated_at, version)
      SELECT ${messageId}::uuid, ${aiUploadPath(upload)}, bytes, media_type, size, 'user', now(), 1 FROM ai.message_draft_files
      WHERE conversation_id = ${owner.conversationId}::uuid AND user_id = ${owner.userId}::uuid AND id = ${upload.id}::uuid
        AND name = ${upload.name} AND media_type = ${upload.mediaType} AND size = ${upload.size} RETURNING path`;
    if (!moved.length) missing.push(upload.name);
  }
  if (missing.length) throw new AiDraftFilesMissing(missing);
  await releaseDraftFiles(tx, owner, uploads);
};

/**
 * The way back from the queue. The caller retires the message right after it, and its files with it. A copy that still lies
 * with the draft begins its time again, so that the cleanup does not take it in this moment.
 */
export const unqueueUploads = async (tx: SQL, owner: Owner, messageId: string, uploads: readonly AiDraftUpload[]): Promise<void> => {
  for (const upload of uploads)
    await tx`INSERT INTO ai.message_draft_files (conversation_id, user_id, id, name, media_type, size, bytes, last_named_at)
      SELECT ${owner.conversationId}::uuid, ${owner.userId}::uuid, ${upload.id}::uuid, ${upload.name}, media_type, size, bytes, now()
      FROM ai.queued_message_files WHERE message_id = ${messageId}::uuid AND path = ${aiUploadPath(upload)}
      ON CONFLICT (conversation_id, user_id, id) DO UPDATE SET last_named_at = now()`;
};

/** The files of a draft that goes along into a copy of its chat. They keep their IDs, which belong to one chat. */
export const copyDraftFiles = async (tx: SQL, from: Owner, conversationId: string, content: readonly AiDraftContentPart[]) => {
  const uploads = aiDraftUploads(content);
  if (uploads.length)
    await tx`INSERT INTO ai.message_draft_files (conversation_id, user_id, id, name, media_type, size, bytes, last_named_at)
      SELECT ${conversationId}::uuid, user_id, id, name, media_type, size, bytes, now() FROM ai.message_draft_files
      WHERE conversation_id = ${from.conversationId}::uuid AND user_id = ${from.userId}::uuid AND id IN ${idsOf(uploads)}`;
};

/** Deletes files that no draft has named for `AI_DRAFT_FILE_RETENTION_DAYS`. It waits for nobody: what is locked is in use. */
export const pruneDraftFiles = async (): Promise<number> => {
  const rows = await sql`WITH unused AS MATERIALIZED (
      SELECT conversation_id, user_id, id FROM ai.message_draft_files file
      WHERE COALESCE(last_named_at, created_at) < now() - ${AI_DRAFT_FILE_RETENTION_DAYS} * interval '1 day' AND NOT ${namedByDraft()}
      ORDER BY COALESCE(last_named_at, created_at) LIMIT ${PRUNE_BATCH} FOR UPDATE OF file SKIP LOCKED)
    DELETE FROM ai.message_draft_files file USING unused
      WHERE file.conversation_id = unused.conversation_id AND file.user_id = unused.user_id AND file.id = unused.id RETURNING file.id`;
  return rows.length;
};
