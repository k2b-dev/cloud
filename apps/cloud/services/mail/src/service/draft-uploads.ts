import type { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { serviceAccounts } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import {
  type CreateDraftAttachmentUpload,
  createDraftAttachmentUploadSchema,
  type DraftAttachmentUpload,
  MAX_DRAFT_ATTACHMENT_BYTES,
  type MailDraft,
} from "../contracts";
import { withShortIdDb } from "../lib/short-id";
import { requireDraftAccess } from "./access";
import { actorRefFromRequest, type MailRequestContext } from "./auth";
import { DRAFT_OBJECT_PART_BYTES, type MailObject, mailObject, mailWriteBucket, publishMailObject, reserveObject } from "./blob-objects";
import { sha256Text } from "./canonical";
import { humanDraftEditor, requireDraftContentWrite } from "./draft-adoption";
import { withDraftDocumentCommit } from "./draft-document-log";
import { recordDraftDocumentRevision } from "./draft-document-revision";
import { requireDraftLeaseAvailable } from "./draft-leases";
import { MAX_DRAFT_ATTACHMENTS } from "./draft-provider-mime";
import { queueDraftProjectionInTransaction } from "./draft-provider-projection";
import { type DraftPart, finishDraftObject, partHash, writeDraftPart } from "./draft-upload-objects";
import { draftAttachmentCapacity, getDraft, sanitizeContentType, sanitizeFilename, wakeDraftProjection } from "./drafts";
import { mailLimitFailure } from "./limit-errors";

export const DRAFT_UPLOAD_CHUNK_BYTES = 1024 * 1024;
export const MAX_DRAFT_UPLOAD_PART_BYTES = DRAFT_OBJECT_PART_BYTES;
const DRAFT_UPLOAD_TTL_HOURS = 24;
const CANCELLED_UPLOAD_RETENTION_DAYS = 7;

type UploadActor = { kind: "user" | "service_account"; id: string };

type DbUpload = {
  id: string;
  draft_id: string;
  blob_id: string | null;
  filename: string;
  content_type: string;
  byte_length: string | number;
  received_bytes: string | number;
  next_position: number;
  part_bytes: number;
  object_id: string | null;
  object_bucket: string | null;
  parts: DraftPart[];
  pending_hash: string | null;
  state: DraftAttachmentUpload["state"];
  attachment_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

const uploadColumns = () => sql`
  upload.id,
  upload.draft_id,
  upload.blob_id,
  upload.filename,
  upload.content_type,
  upload.byte_length,
  upload.received_bytes,
  upload.next_position, upload.object_id,upload.object_bucket,upload.part_bytes,upload.parts,upload.pending_hash,
  upload.state,
  upload.attachment_id,
  upload.created_at,
  upload.updated_at
`;

const toIso = (value: Date | string): string => (value instanceof Date ? value : new Date(value)).toISOString();

const mapUploads = (rows: DbUpload[]): DraftAttachmentUpload[] =>
  rows.map((row) => ({
    id: row.id,
    draftId: row.draft_id,
    filename: row.filename,
    contentType: row.content_type,
    byteLength: Number(row.byte_length),
    receivedBytes: Number(row.received_bytes),
    chunkSize: row.part_bytes,
    state: row.state,
    attachmentId: row.attachment_id,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  }));

const mapUpload = (row: DbUpload): DraftAttachmentUpload => mapUploads([row])[0]!;

/**
 * Who began an upload. Only the import Action asks for it: there, a person and the programs with all their rights go on with
 * each other's upload, and nobody else. Over the routes of a draft, everybody who may edit the draft goes on by the upload's ID.
 */
const uploadActor = (context: MailRequestContext): UploadActor | null => {
  const actor = actorRefFromRequest(context);
  if (actor.kind === "user") return { kind: actor.kind, id: actor.userId };
  if (actor.kind === "service_account") return { kind: actor.kind, id: actor.serviceAccountId };
  return null;
};

const conflict = (message: string): Result<never> => fail({ code: "CONFLICT", message, status: 409 });

const validateSize = (value: number): Result<void> => {
  if (!Number.isSafeInteger(value) || value < 0) return fail(err.badInput("Attachment byte length is invalid"));
  if (value > MAX_DRAFT_ATTACHMENT_BYTES) return fail(mailLimitFailure("draftAttachmentSize", MAX_DRAFT_ATTACHMENT_BYTES));
  return ok();
};

export const createDraftAttachmentUpload = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  input: CreateDraftAttachmentUpload;
  capability?: { uploadId: string; expectedRevision: number };
}): Promise<Result<DraftAttachmentUpload>> => {
  const parsed = createDraftAttachmentUploadSchema.safeParse(params.input);
  if (!parsed.success) return fail(err.badInput(parsed.error.issues[0]?.message ?? "Invalid attachment upload"));
  const size = validateSize(parsed.data.byteLength);
  if (!size.ok) return size;
  const actor = uploadActor(params.context);
  if (!actor) return fail(err.forbidden("Draft upload actor is invalid"));
  if (params.capability) {
    const existing = await capabilityAttachmentUpload({ ...params, uploadId: params.capability.uploadId });
    if (existing.ok) {
      const { upload, expectedRevision } = existing.data;
      if (
        expectedRevision !== params.capability.expectedRevision ||
        upload.filename !== sanitizeFilename(parsed.data.filename) ||
        upload.contentType !== sanitizeContentType(parsed.data.contentType) ||
        upload.byteLength !== parsed.data.byteLength
      )
        return conflict("Attachment upload key was used with different input");
      return ok(upload);
    }
    if (existing.error.status !== 404) return existing;
  }
  const lease = await requireDraftLeaseAvailable({ context: params.context, mailboxId: params.mailboxId, draftId: params.draftId });
  if (!lease.ok) return lease;
  try {
    return await sql.begin(async (tx) => {
      const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write", tx);
      if (!allowed.ok) return allowed;
      const draftId = params.draftId;
      const [draft] = await tx<{ id: string; state: string; revision: number }[]>`
        SELECT id, state, revision FROM mail.drafts
        WHERE id = ${draftId}::uuid AND mailbox_id = ${params.mailboxId}::uuid AND origin = 'user'
        FOR UPDATE
      `;
      if (!draft) return fail(err.notFound("Draft"));
      const writable = await requireDraftContentWrite({ db: tx, context: params.context, mailboxId: params.mailboxId, draftId });
      if (!writable.ok) return writable;
      if (params.capability) {
        const [existing] = await tx<(DbUpload & { capability_revision: number; creator_kind: string; creator_id: string })[]>`
          SELECT ${uploadColumns()}, upload.capability_revision, upload.creator_kind, upload.creator_id
          FROM mail.draft_attachment_uploads upload WHERE upload.id = ${params.capability.uploadId}::uuid
        `;
        if (existing) {
          if (
            existing.draft_id !== draftId ||
            !serviceAccounts.isOwnActor(await serviceAccounts.ownActors(actor, tx), existing.creator_kind, existing.creator_id) ||
            Number(existing.capability_revision) !== params.capability.expectedRevision ||
            existing.filename !== sanitizeFilename(parsed.data.filename) ||
            existing.content_type !== sanitizeContentType(parsed.data.contentType) ||
            Number(existing.byte_length) !== parsed.data.byteLength
          )
            return conflict("Attachment upload key was used with different input");
          return ok(mapUpload(existing));
        }
        if (Number(draft.revision) !== params.capability.expectedRevision) return conflict("Draft changed before attachment upload");
        const [totals] = await tx<{ count: string; bytes: string }[]>`
          SELECT count(*) AS count, COALESCE(sum(byte_length), 0) AS bytes
          FROM mail.draft_attachments WHERE draft_id = ${draftId}::uuid AND removed_at IS NULL
        `;
        const capacity = draftAttachmentCapacity({
          count: Number(totals?.count ?? 0) + 1,
          bytes: Number(totals?.bytes ?? 0) + parsed.data.byteLength,
        });
        if (!capacity.ok) return capacity;
      }
      if (draft.state !== "draft") return fail(err.badInput("Draft can no longer accept attachments"));

      const bucket = mailWriteBucket();
      const object = bucket ? await reserveObject(tx, bucket) : null;
      const temporaryHash = sha256Text(`pending-upload:${crypto.randomUUID()}`);
      const [blob] = await tx<{ id: string }[]>`
        INSERT INTO mail.message_part_blobs (content_hash, byte_length, chunk_size, chunk_count, complete,database_copy)
        VALUES (${temporaryHash}, 0, ${DRAFT_UPLOAD_CHUNK_BYTES}, 0, false,${!object})
        RETURNING id
      `;
      if (!blob) return fail(err.internal("Attachment upload allocation failed"));
      const [upload] = await tx<DbUpload[]>`
        INSERT INTO mail.draft_attachment_uploads AS upload (
          id, capability_revision, draft_id, blob_id, filename, content_type, byte_length, state, creator_kind, creator_id,object_id,object_bucket,part_bytes
        ) VALUES (
          ${params.capability?.uploadId ?? crypto.randomUUID()}::uuid,
          ${params.capability?.expectedRevision ?? null},
          ${draftId}::uuid,
          ${blob.id}::uuid,
          ${sanitizeFilename(parsed.data.filename)},
          ${sanitizeContentType(parsed.data.contentType)},
          ${parsed.data.byteLength},
          ${parsed.data.byteLength === 0 ? "uploaded" : "uploading"},
          ${actor.kind},
          ${actor.id}::uuid,
          ${object?.id ?? null}::uuid,${object?.bucket ?? null},${object ? DRAFT_OBJECT_PART_BYTES : DRAFT_UPLOAD_CHUNK_BYTES}
        )
        RETURNING ${uploadColumns()}
      `;
      return upload ? ok(mapUpload(upload)) : fail(err.internal("Attachment upload insert returned no row"));
    });
  } catch {
    return fail(err.internal("Failed to create attachment upload"));
  }
};

export const listDraftAttachmentUploads = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
}): Promise<Result<DraftAttachmentUpload[]>> => {
  const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "read");
  if (!allowed.ok) return allowed;
  const draftId = params.draftId;
  const rows = await sql<DbUpload[]>`
    SELECT ${uploadColumns()}
    FROM mail.draft_attachment_uploads upload
    JOIN mail.drafts draft ON draft.id = upload.draft_id
    WHERE upload.draft_id = ${draftId}::uuid
      AND draft.mailbox_id = ${params.mailboxId}::uuid
      AND draft.origin = 'user'
      AND upload.state IN ('uploading', 'uploaded', 'attached')
    ORDER BY upload.created_at, upload.id
  `;
  return ok(mapUploads(rows));
};

/**
 * Uploads the draft still has open: they block sending until they finish or are cancelled. A draft holds
 * at most MAX_DRAFT_ATTACHMENTS attachments, so no more of them can ever be finished.
 */
export const listUnfinishedDraftAttachmentUploads = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
}): Promise<Result<DraftAttachmentUpload[]>> => {
  const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "read");
  if (!allowed.ok) return allowed;
  const rows = await sql<DbUpload[]>`
    SELECT ${uploadColumns()}
    FROM mail.draft_attachment_uploads upload
    JOIN mail.drafts draft ON draft.id = upload.draft_id
    WHERE upload.draft_id = ${params.draftId}::uuid
      AND draft.mailbox_id = ${params.mailboxId}::uuid
      AND draft.origin = 'user'
      AND upload.state IN ('uploading', 'uploaded')
    ORDER BY upload.created_at, upload.id
    LIMIT ${MAX_DRAFT_ATTACHMENTS}
  `;
  return ok(mapUploads(rows));
};

export const getDraftAttachmentUpload = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  uploadId: string;
}): Promise<Result<DraftAttachmentUpload>> => {
  const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "read");
  if (!allowed.ok) return allowed;
  const draftId = params.draftId;
  const [upload] = await sql<DbUpload[]>`
    SELECT ${uploadColumns()}
    FROM mail.draft_attachment_uploads upload
    JOIN mail.drafts draft ON draft.id = upload.draft_id
    WHERE upload.id = ${params.uploadId}::uuid
      AND upload.draft_id = ${draftId}::uuid
      AND draft.mailbox_id = ${params.mailboxId}::uuid
      AND draft.origin = 'user'
  `;
  return upload ? ok(mapUpload(upload)) : fail(err.notFound("Draft attachment upload"));
};

export const appendDraftAttachmentUpload = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  uploadId: string;
  offset: number;
  bytes: Uint8Array;
}): Promise<Result<DraftAttachmentUpload>> => {
  if (!Number.isSafeInteger(params.offset) || params.offset < 0) return fail(err.badInput("Attachment upload offset is invalid"));
  if (params.bytes.byteLength < 1 || params.bytes.byteLength > MAX_DRAFT_UPLOAD_PART_BYTES) {
    return fail(err.badInput("Invalid attachment upload part size"));
  }
  type Pending = { object: MailObject; partNumber: number; hash: string; multipart: boolean };
  const step = (written?: { object: MailObject; part: DraftPart }): Promise<Result<DraftAttachmentUpload> | Pending> =>
    sql.begin(async (tx): Promise<Result<DraftAttachmentUpload> | Pending> => {
      const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write", tx);
      if (!allowed.ok) return allowed;
      const draftId = params.draftId;
      const [upload] = await tx<(DbUpload & { draft_state: string })[]>`
        SELECT ${uploadColumns()}, draft.state AS draft_state
        FROM mail.draft_attachment_uploads upload
        JOIN mail.drafts draft ON draft.id = upload.draft_id
        WHERE upload.id = ${params.uploadId}::uuid
          AND upload.draft_id = ${draftId}::uuid
          AND draft.mailbox_id = ${params.mailboxId}::uuid
          AND draft.origin = 'user'
        FOR UPDATE OF upload, draft
      `;
      if (!upload) return fail(err.notFound("Draft attachment upload"));
      if (upload.draft_state !== "draft") return fail(err.badInput("Draft can no longer accept attachments"));
      const received = Number(upload.received_bytes);
      const expected = Number(upload.byte_length);
      const object = mailObject(upload);
      if (
        object &&
        params.offset < received &&
        params.offset % upload.part_bytes === 0 &&
        (upload.state === "uploading" || upload.state === "uploaded")
      ) {
        const previous = upload.parts[params.offset / upload.part_bytes];
        if (previous && previous.size === params.bytes.byteLength && previous.hash === partHash(params.bytes)) return ok(mapUpload(upload));
        return conflict("A different attachment part was already accepted");
      }
      if (upload.state !== "uploading") return conflict("Attachment upload is not accepting more chunks");
      if (!upload.blob_id) return fail(err.internal("Attachment upload has no writable blob"));
      if (params.bytes.byteLength > upload.part_bytes) return fail(err.badInput("Attachment part exceeds this session's chunk size"));
      if (params.offset !== received) return conflict(`Attachment upload expects offset ${received}`);
      if (received + params.bytes.byteLength > expected) return fail(err.badInput("Attachment chunk exceeds the declared byte length"));
      if (received + params.bytes.byteLength < expected && params.bytes.byteLength !== upload.part_bytes) {
        return fail(err.badInput(`Non-final attachment chunks must contain exactly ${upload.part_bytes} bytes`));
      }
      if (object) {
        const hash = written?.part.hash ?? partHash(params.bytes);
        if (upload.pending_hash && upload.pending_hash !== hash) return conflict("Retry the same attachment part or cancel the upload");
        if (!written) {
          await tx`UPDATE mail.draft_attachment_uploads SET pending_hash=${hash} WHERE id=${upload.id}::uuid`;
          return { object, hash, partNumber: upload.next_position + 1, multipart: expected > upload.part_bytes };
        }
        if (written.object.id !== object.id || written.part.partNumber !== upload.next_position + 1 || upload.pending_hash !== hash)
          return conflict("Attachment upload changed");
        await tx`UPDATE mail.object_cleanup SET due_at=now()+interval '24 hours' WHERE object_id=${object.id}::uuid AND attempts=0`;
      } else
        await tx`
        INSERT INTO mail.message_part_chunks (blob_id, position, bytes)
        VALUES (${upload.blob_id}::uuid, ${upload.next_position}, ${Buffer.from(params.bytes)})
      `;
      const nextReceived = received + params.bytes.byteLength;
      const [updated] = await tx<DbUpload[]>`
        UPDATE mail.draft_attachment_uploads upload
        SET
          received_bytes = ${nextReceived},pending_hash=NULL,parts=parts || ${written ? [written.part] : []}::jsonb,
          next_position = next_position + 1,
          state = CASE WHEN ${nextReceived} = byte_length THEN 'uploaded' ELSE 'uploading' END
        WHERE upload.id = ${params.uploadId}::uuid
        RETURNING ${uploadColumns()}
      `;
      if (!object)
        await tx`
        UPDATE mail.message_part_blobs
        SET byte_length = ${nextReceived}, chunk_count = ${upload.next_position + 1}
        WHERE id = ${upload.blob_id}::uuid AND complete = false
      `;
      return updated ? ok(mapUpload(updated)) : fail(err.internal("Attachment upload update returned no row"));
    });
  try {
    const prepared = await step();
    if ("ok" in prepared) return prepared;
    const part = await writeDraftPart(prepared.object, { ...prepared, bytes: params.bytes }, params.context.signal);
    params.context.signal?.throwIfAborted();
    const recorded = await step({ object: prepared.object, part });
    if ("ok" in recorded) return recorded;
    throw new Error("Uncommitted draft part");
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "23505") return conflict("Attachment upload chunk was already accepted");
    return fail(err.internal("Failed to append attachment upload"));
  }
};

const hashUpload = async (blobId: string, chunkCount: number, expectedBytes: number): Promise<Result<string>> => {
  const hasher = new Bun.CryptoHasher("sha256");
  let total = 0;
  for (let start = 0; start < chunkCount; start += 8) {
    const chunks = await sql<{ position: number; bytes: Uint8Array }[]>`
      SELECT position, bytes
      FROM mail.message_part_chunks
      WHERE blob_id = ${blobId}::uuid AND position BETWEEN ${start} AND ${Math.min(start + 7, chunkCount - 1)}
      ORDER BY position
    `;
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = chunks[index];
      if (!chunk || chunk.position !== start + index) return fail(err.internal("Attachment upload is missing a chunk"));
      total += chunk.bytes.byteLength;
      hasher.update(chunk.bytes);
    }
    if (chunks.length !== Math.min(8, chunkCount - start)) return fail(err.internal("Attachment upload is missing a chunk"));
  }
  if (total !== expectedBytes) return fail(err.internal("Attachment upload byte length is inconsistent"));
  return ok(hasher.digest("hex"));
};

export const finalizeDraftAttachmentUpload = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  uploadId: string;
  expectedRevision: number;
}): Promise<Result<MailDraft>> => {
  if (!Number.isInteger(params.expectedRevision) || params.expectedRevision < 1) return fail(err.badInput("Invalid draft revision"));
  const actor = uploadActor(params.context);
  if (!actor) return fail(err.forbidden("Draft upload actor is invalid"));
  const permission = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write");
  if (!permission.ok) return permission;
  const lease = await requireDraftLeaseAvailable({ context: params.context, mailboxId: params.mailboxId, draftId: params.draftId });
  if (!lease.ok) return lease;
  const draftId = params.draftId;
  const [candidate] = await sql<(DbUpload & { mailbox_id: string })[]>`
    SELECT ${uploadColumns()}, draft.mailbox_id
    FROM mail.draft_attachment_uploads upload
    JOIN mail.drafts draft ON draft.id = upload.draft_id
    WHERE upload.id = ${params.uploadId}::uuid
      AND upload.draft_id = ${draftId}::uuid
      AND draft.origin = 'user'
  `;
  if (!candidate || candidate.mailbox_id !== params.mailboxId) return fail(err.notFound("Draft attachment upload"));
  if (candidate.state === "attached") return getDraft(params.context, params.mailboxId, params.draftId);
  if (candidate.state !== "uploaded") return conflict("Attachment upload is not complete");
  if (!candidate.blob_id) return fail(err.internal("Attachment upload has no blob to finalize"));
  try {
    const object = mailObject(candidate);
    const contentHash = object
      ? ok(await finishDraftObject(object, candidate.parts, Number(candidate.byte_length), candidate.part_bytes, params.context.signal))
      : await hashUpload(candidate.blob_id, candidate.next_position, Number(candidate.byte_length));
    if (!contentHash.ok) return contentHash;
    params.context.signal?.throwIfAborted();
    const result = await withDraftDocumentCommit(async (tx): Promise<Result<void>> => {
      const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write", tx);
      if (!allowed.ok) return allowed;
      const [upload] = await tx<
        (DbUpload & { draft_revision: string | number; draft_state: string; draft_conversation_id: string | null })[]
      >`
        SELECT ${uploadColumns()}, draft.revision AS draft_revision, draft.state AS draft_state, draft.conversation_id AS draft_conversation_id
        FROM mail.draft_attachment_uploads upload
        JOIN mail.drafts draft ON draft.id = upload.draft_id
        WHERE upload.id = ${params.uploadId}::uuid
          AND upload.draft_id = ${draftId}::uuid
          AND draft.mailbox_id = ${params.mailboxId}::uuid
          AND draft.origin = 'user'
        FOR UPDATE OF upload, draft
      `;
      if (!upload) return fail(err.notFound("Draft attachment upload"));
      if (upload.state === "attached") return ok();
      const writable = await requireDraftContentWrite({ db: tx, context: params.context, mailboxId: params.mailboxId, draftId });
      if (!writable.ok) return writable;
      if (upload.state !== "uploaded") return conflict("Attachment upload is not complete");
      if (!upload.blob_id) return fail(err.internal("Attachment upload has no blob to finalize"));
      if (upload.draft_state !== "draft") return fail(err.badInput("Draft can no longer accept attachments"));
      if (Number(upload.draft_revision) !== params.expectedRevision) return conflict("Draft changed before the upload could be attached");
      const [totals] = await tx<{ count: string | number; bytes: string | number }[]>`
        SELECT count(*) AS count, COALESCE(sum(byte_length), 0) AS bytes
        FROM mail.draft_attachments
        WHERE draft_id = ${draftId}::uuid AND removed_at IS NULL
      `;
      const capacity = draftAttachmentCapacity({
        count: Number(totals?.count ?? 0) + 1,
        bytes: Number(totals?.bytes ?? 0) + Number(upload.byte_length),
      });
      if (!capacity.ok) return capacity;

      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${contentHash.data}, 0))`;
      if (
        candidate.object_id !== upload.object_id ||
        candidate.blob_id !== upload.blob_id ||
        candidate.next_position !== upload.next_position ||
        Number(candidate.byte_length) !== Number(upload.byte_length)
      )
        return conflict("Attachment upload changed");
      let blobId = upload.blob_id;
      if (object) {
        const published = await publishMailObject(tx, object, { contentHash: contentHash.data, byteLength: Number(upload.byte_length) });
        blobId = published.id;
      } else {
        const [existing] = await tx<{ id: string; byte_length: string | number; copy_error: string | null }[]>`
          SELECT id, byte_length, copy_error FROM mail.message_part_blobs
          WHERE content_hash = ${contentHash.data} AND complete = true
          LIMIT 1
        `;
        if (existing) {
          if (Number(existing.byte_length) !== Number(upload.byte_length) || existing.copy_error === "integrity")
            return fail(err.internal("Attachment hash metadata is inconsistent"));
          blobId = existing.id;
        }
      }
      if (blobId !== upload.blob_id) {
        await tx`UPDATE mail.draft_attachment_uploads SET blob_id = ${blobId}::uuid WHERE id = ${upload.id}::uuid`;
        await tx`DELETE FROM mail.message_part_blobs WHERE id = ${upload.blob_id}::uuid AND complete = false`;
      } else {
        const finalized = await tx`
          UPDATE mail.message_part_blobs
          SET content_hash = ${contentHash.data}, complete = true, completed_at = now()
          WHERE id = ${upload.blob_id}::uuid
            AND complete = false
            AND byte_length = ${Number(upload.byte_length)}
            AND chunk_count = ${upload.next_position}
        `;
        if (finalized.count !== 1) return fail(err.internal("Attachment blob finalization failed"));
      }

      const [position] = await tx<{ position: number }[]>`
        SELECT COALESCE(MAX(position), -1)::int + 1 AS position
        FROM mail.draft_attachments
        WHERE draft_id = ${draftId}::uuid
      `;
      const attachmentRows = await withShortIdDb(
        tx,
        "draftAttachment",
        (db, shortId) => db<{ id: string }[]>`
        INSERT INTO mail.draft_attachments (short_id, draft_id, blob_id, filename, content_type, byte_length, content_hash, position)
        VALUES (
          ${shortId},
          ${draftId}::uuid,
          ${blobId}::uuid,
          ${upload.filename},
          ${upload.content_type},
          ${Number(upload.byte_length)},
          ${contentHash.data},
          ${position?.position ?? 0}
        )
        RETURNING id
      `,
      );
      const [attachment] = attachmentRows;
      if (!attachment) return fail(err.internal("Draft attachment insert returned no row"));
      const [updated] = await tx<{ revision: string | number }[]>`
        UPDATE mail.drafts
        SET
          revision = revision + 1,
          adopted_at = CASE WHEN ${humanDraftEditor(params.context)} THEN COALESCE(adopted_at, now()) ELSE adopted_at END,
          last_editor_kind = ${actor.kind},
          last_editor_id = ${actor.id}::uuid
        WHERE id = ${draftId}::uuid AND origin = 'user'
        RETURNING revision
      `;
      if (!updated) return fail(err.internal("Draft attachment update returned no row"));
      await recordDraftDocumentRevision({ db: tx, context: params.context, mailboxId: params.mailboxId, draftId });
      await tx`
        UPDATE mail.draft_attachment_uploads
        SET state = 'attached',object_id=NULL,object_bucket=NULL,parts='[]',pending_hash=NULL, attachment_id = ${attachment.id}::uuid, finalized_revision = ${Number(updated.revision)}, blob_id = ${blobId}::uuid
        WHERE id = ${upload.id}::uuid
      `;
      await tx`
        INSERT INTO mail.activity_events (
          mailbox_id, conversation_id, actor_kind, actor_id, action, outcome, target_type, target_id, metadata
        ) VALUES (
          ${params.mailboxId}::uuid,
          ${upload.draft_conversation_id}::uuid,
          ${actor.kind},
          ${actor.id}::uuid,
          'draft.attachment_added',
          'confirmed',
          'draft_attachment',
          ${attachment.id}::uuid,
          ${{
            draftId,
            uploadId: upload.id,
            filename: upload.filename,
            byteLength: Number(upload.byte_length),
            contentHash: contentHash.data,
            revision: Number(updated.revision),
          }}::jsonb
        )
      `;
      await queueDraftProjectionInTransaction({ db: tx, draftId });
      return ok();
    });
    if (!result.ok) return result;
    return wakeDraftProjection(await getDraft(params.context, params.mailboxId, params.draftId));
  } catch {
    return fail(err.internal("Failed to finalize attachment upload"));
  }
};

export const cancelDraftAttachmentUpload = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  uploadId: string;
}): Promise<Result<DraftAttachmentUpload>> => {
  try {
    return await sql.begin(async (tx) => {
      const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write", tx);
      if (!allowed.ok) return allowed;
      const draftId = params.draftId;
      const [upload] = await tx<DbUpload[]>`
        SELECT ${uploadColumns()}
        FROM mail.draft_attachment_uploads upload
        JOIN mail.drafts draft ON draft.id = upload.draft_id
        WHERE upload.id = ${params.uploadId}::uuid
          AND upload.draft_id = ${draftId}::uuid
          AND draft.mailbox_id = ${params.mailboxId}::uuid
          AND draft.origin = 'user'
        FOR UPDATE OF upload
      `;
      if (!upload) return fail(err.notFound("Draft attachment upload"));
      if (upload.state === "attached") return conflict("An attached upload cannot be cancelled");
      if (upload.state === "cancelled") return ok(mapUpload(upload));
      const blobId = upload.blob_id;
      const [cancelled] = await tx<DbUpload[]>`
        UPDATE mail.draft_attachment_uploads upload
        SET state = 'cancelled', blob_id = NULL
        WHERE upload.id = ${upload.id}::uuid
        RETURNING ${uploadColumns()}
      `;
      if (blobId) await tx`DELETE FROM mail.message_part_blobs WHERE id = ${blobId}::uuid AND complete = false`;
      return cancelled ? ok(mapUpload(cancelled)) : fail(err.internal("Attachment upload cancellation returned no row"));
    });
  } catch {
    return fail(err.internal("Failed to cancel attachment upload"));
  }
};

export const deleteAbandonedDraftAttachmentUploads = async (): Promise<number> => {
  return sql.begin(async (tx) => {
    const purged = await tx`
      DELETE FROM mail.draft_attachment_uploads
      WHERE id IN (
        SELECT id
        FROM mail.draft_attachment_uploads
        WHERE state = 'cancelled'
          AND updated_at < now() - (${CANCELLED_UPLOAD_RETENTION_DAYS}::text || ' days')::interval
        ORDER BY updated_at, id
        FOR UPDATE SKIP LOCKED
        LIMIT 500
      )
    `;
    const abandoned = await tx<{ id: string; blob_id: string | null }[]>`
      SELECT id, blob_id
      FROM mail.draft_attachment_uploads
      WHERE state IN ('uploading', 'uploaded')
        AND updated_at < now() - (${DRAFT_UPLOAD_TTL_HOURS}::text || ' hours')::interval
      FOR UPDATE SKIP LOCKED
      LIMIT 500
    `;
    if (abandoned.length === 0) return purged.count;
    const ids = abandoned.map((upload) => upload.id);
    await tx`
      UPDATE mail.draft_attachment_uploads
      SET state = 'cancelled', blob_id = NULL
      WHERE id = ANY(${sql.array(ids, "UUID")})
    `;
    const blobIds = abandoned.flatMap((upload) => (upload.blob_id ? [upload.blob_id] : []));
    if (blobIds.length === 0) return purged.count + abandoned.length;
    await tx`
      DELETE FROM mail.message_part_blobs
      WHERE id = ANY(${sql.array(blobIds, "UUID")})
        AND complete = false
    `;
    return purged.count + abandoned.length;
  });
};

const cancelUploadBestEffort = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  uploadId: string;
}): Promise<void> => {
  await cancelDraftAttachmentUpload(params).catch(() => undefined);
};

export const uploadDraftAttachmentStream = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  expectedRevision: number;
  filename: string;
  contentType: string;
  byteLength: number;
  stream: Readable;
  uploadId?: string;
  signal?: AbortSignal;
}): Promise<Result<MailDraft>> => {
  const created = params.uploadId
    ? await getDraftAttachmentUpload({ ...params, uploadId: params.uploadId })
    : await createDraftAttachmentUpload({
        context: params.context,
        mailboxId: params.mailboxId,
        draftId: params.draftId,
        input: { filename: params.filename, contentType: params.contentType, byteLength: params.byteLength },
      });
  if (!created.ok) {
    params.stream.destroy();
    return created;
  }

  let upload = created.data;
  const cancel = () =>
    cancelUploadBestEffort({
      context: params.context,
      mailboxId: params.mailboxId,
      draftId: params.draftId,
      uploadId: upload.id,
    });
  try {
    // Buffer each input byte at most once. The bridge can supply fragments much
    // smaller than an S3 part, or a single buffer spanning several parts.
    const pending = Buffer.alloc(Math.min(upload.chunkSize, upload.byteLength - upload.receivedBytes));
    let filled = 0;
    for await (const value of params.stream) {
      params.signal?.throwIfAborted();
      if (typeof value !== "string" && !(value instanceof Uint8Array)) throw new TypeError("Expected attachment bytes");
      const bytes = typeof value === "string" ? Buffer.from(value) : value;
      if (upload.receivedBytes + filled + bytes.byteLength > upload.byteLength) {
        await cancel();
        return fail(err.badInput("Attachment byte count did not match Content-Length"));
      }
      let offset = 0;
      while (offset < bytes.byteLength) {
        const target = Math.min(upload.chunkSize, upload.byteLength - upload.receivedBytes);
        const length = Math.min(target - filled, bytes.byteLength - offset);
        pending.set(bytes.subarray(offset, offset + length), filled);
        filled += length;
        offset += length;
        if (filled < target) continue;
        const appended = await appendDraftAttachmentUpload({
          context: params.context,
          mailboxId: params.mailboxId,
          draftId: params.draftId,
          uploadId: upload.id,
          offset: upload.receivedBytes,
          bytes: pending.subarray(0, filled),
        });
        if (!appended.ok) {
          await cancel();
          return fail(appended.error);
        }
        upload = appended.data;
        filled = 0;
      }
    }
    if (upload.receivedBytes !== upload.byteLength) {
      await cancel();
      return fail(err.badInput("Attachment byte count did not match Content-Length"));
    }
    params.signal?.throwIfAborted();
    const finalized = await finalizeDraftAttachmentUpload({
      context: params.context,
      mailboxId: params.mailboxId,
      draftId: params.draftId,
      uploadId: upload.id,
      expectedRevision: params.expectedRevision,
    });
    if (!finalized.ok) await cancel();
    return finalized;
  } catch {
    params.stream.destroy();
    await cancel();
    return fail(err.internal("Failed to stream draft attachment"));
  }
};

/** Capability streams use the existing durable upload row and its committed revision as their receipt. */
export const capabilityAttachmentUpload = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  uploadId: string;
}) => {
  const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write");
  if (!allowed.ok) return allowed;
  const actor = uploadActor(params.context);
  if (!actor) return fail(err.forbidden("Draft upload actor is invalid"));
  const [row] = await sql<(DbUpload & { capability_revision: string | number; finalized_revision: string | number | null })[]>`
    SELECT ${uploadColumns()}, upload.capability_revision, upload.finalized_revision
    FROM mail.draft_attachment_uploads upload JOIN mail.drafts draft ON draft.id = upload.draft_id
    WHERE upload.id = ${params.uploadId}::uuid AND upload.draft_id = ${params.draftId}::uuid
      AND draft.mailbox_id = ${params.mailboxId}::uuid AND draft.origin = 'user'
      AND (upload.creator_kind, upload.creator_id) IN ${serviceAccounts.ownActorsSql(actor)}
      AND upload.capability_revision IS NOT NULL
  `;
  return row
    ? ok({
        upload: mapUpload(row),
        expectedRevision: Number(row.capability_revision),
        finalizedRevision: row.finalized_revision === null ? null : Number(row.finalized_revision),
      })
    : fail(err.notFound("Draft attachment upload"));
};

/** Claim once without reserving a pool connection while bytes arrive. Abandoned writes are explicitly cancelled. */
export const claimCapabilityAttachmentWrite = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  draftId: string;
  uploadId: string;
}): Promise<Result<void>> => {
  const allowed = await requireDraftAccess(params.context, params.mailboxId, params.draftId, "write");
  if (!allowed.ok) return allowed;
  const actor = uploadActor(params.context);
  if (!actor) return fail(err.forbidden("Draft upload actor is invalid"));
  const [claimed] = await sql<{ id: string }[]>`
    UPDATE mail.draft_attachment_uploads upload SET capability_write_started = true
    FROM mail.drafts draft
    WHERE upload.id = ${params.uploadId}::uuid AND upload.draft_id = ${params.draftId}::uuid
      AND draft.id = upload.draft_id AND draft.mailbox_id = ${params.mailboxId}::uuid AND draft.origin = 'user'
      AND (upload.creator_kind, upload.creator_id) IN ${serviceAccounts.ownActorsSql(actor)}
      AND upload.capability_revision IS NOT NULL AND NOT upload.capability_write_started
      AND upload.state IN ('uploading', 'uploaded')
    RETURNING upload.id
  `;
  return claimed ? ok() : conflict("Attachment transfer already started; check its status or cancel it");
};
