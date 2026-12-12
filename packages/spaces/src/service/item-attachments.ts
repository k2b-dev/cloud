import { sql } from "@k2b/cloud";
import { type Authorized, authorizedId, createPermissionContext, type RequestAuthority } from "@k2b/cloud/server";
import { stripImageMetadata } from "@k2b/cloud/services/image-metadata";
import {
  attachmentMediaType,
  MAX_TASK_ATTACHMENT_SIZE_BYTES,
  MAX_TASK_ATTACHMENTS,
  type MutationResult,
  type SpaceItemAttachment,
} from "@/contracts";
import { withShortId } from "../lib/short-id";
import { spaceRule } from "../permissions";
import { record, type SpaceActivityIdentity } from "./activity";
import { publishSpaceChange, spacesLive } from "./live";

const INLINE_IMAGE_TYPES = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]);

type AttachmentRow = {
  short_id: string;
  item_id: string;
  filename: string;
  mime_type: string;
  size_bytes: string | number;
  kind: "image" | "file";
  created_at: Date;
};

export type StoredSpaceItemAttachment = SpaceItemAttachment & { itemId: string };

const mapAttachment = (row: AttachmentRow): SpaceItemAttachment => ({
  id: row.short_id,
  filename: row.filename,
  mimeType: row.mime_type,
  sizeBytes: Number(row.size_bytes),
  kind: row.kind,
  createdAt: row.created_at.toISOString(),
});

export const list = async (params: { itemId: string }): Promise<SpaceItemAttachment[]> => {
  const rows = await sql<AttachmentRow[]>`
    SELECT short_id, item_id, filename, mime_type, size_bytes, kind, created_at
    FROM spaces.item_attachments
    WHERE item_id = ${params.itemId}::uuid
    ORDER BY created_at, id
  `;
  return rows.map(mapAttachment);
};

export const upload = async (params: {
  itemId: string;
  spaceId: string;
  filename: string;
  mimeType: string;
  content: Uint8Array;
  userId: string | null;
  actor?: SpaceActivityIdentity;
}): Promise<MutationResult<SpaceItemAttachment>> => {
  const filename = params.filename.trim();
  const mimeType = attachmentMediaType(filename, params.mimeType);
  if (!filename || filename.length > 255 || mimeType.length > 255) {
    return { ok: false, error: "Attachment metadata is invalid", status: 400 };
  }
  if (params.content.byteLength > MAX_TASK_ATTACHMENT_SIZE_BYTES) {
    return { ok: false, error: "File exceeds 10 MB limit", status: 400 };
  }

  const kind = INLINE_IMAGE_TYPES.has(mimeType) ? "image" : "file";
  const content = kind === "image" ? stripImageMetadata(params.content) : params.content;
  const result = await withShortId("attachment", (shortId) =>
    sql.begin(async (tx): Promise<MutationResult<AttachmentRow>> => {
      const [item] = await tx<{ id: string; space_id: string; starts_at: Date | null; ends_at: Date | null }[]>`
        SELECT id, space_id, starts_at, ends_at
        FROM spaces.items
        WHERE id = ${params.itemId}::uuid
        FOR UPDATE
      `;
      if (!item || item.space_id !== params.spaceId) return { ok: false, error: "Task not found", status: 404 };
      if (item.starts_at || item.ends_at) return { ok: false, error: "Attachments are only available for tasks", status: 400 };

      const [count] = await tx<{ count: number }[]>`
        SELECT COUNT(*)::int AS count
        FROM spaces.item_attachments
        WHERE item_id = ${params.itemId}::uuid
      `;
      if ((count?.count ?? 0) >= MAX_TASK_ATTACHMENTS) {
        return { ok: false, error: `A task can have at most ${MAX_TASK_ATTACHMENTS} attachments`, status: 409 };
      }

      const [created] = await tx<AttachmentRow[]>`
        INSERT INTO spaces.item_attachments
          (short_id, item_id, filename, mime_type, size_bytes, kind, content, created_by)
        VALUES
          (${shortId}, ${params.itemId}::uuid, ${filename}, ${mimeType}, ${content.byteLength},
           ${kind}, ${content}, ${params.userId}::uuid)
        RETURNING short_id, item_id, filename, mime_type, size_bytes, kind, created_at
      `;
      await record(
        {
          spaceId: params.spaceId,
          itemId: params.itemId,
          actor: params.actor ?? (params.userId ? { kind: "user", id: params.userId } : { kind: "system", id: null }),
          action: "attachment.added",
          metadata: { filename },
        },
        tx,
      );
      await publishSpaceChange(tx, { type: "item.updated", spaceId: params.spaceId, itemId: params.itemId });
      return { ok: true, data: created! };
    }),
  );

  if (!result.ok) return result;
  spacesLive.wake();
  return { ok: true, data: mapAttachment(result.data) };
};

export const getByShortId = async (params: { shortId: string }): Promise<StoredSpaceItemAttachment | null> => {
  const [row] = await sql<AttachmentRow[]>`
    SELECT short_id, item_id, filename, mime_type, size_bytes, kind, created_at
    FROM spaces.item_attachments
    WHERE short_id = ${params.shortId}
  `;
  return row ? { ...mapAttachment(row), itemId: row.item_id } : null;
};

/**
 * Content leaves the database in slices of this size, read while the client keeps reading. A client that stops early,
 * as a video tile does once it has its first frame, costs one or two slices instead of the whole attachment, and an
 * answer holds no more than this in memory.
 */
const CONTENT_SLICE_BYTES = 256 * 1024;

const readSlice = async (
  proof: Authorized<typeof spaceRule, "read">,
  itemId: string,
  shortId: string,
  start: number,
  length: number,
): Promise<Uint8Array<ArrayBuffer> | null> => {
  const [row] = await sql<{ content: Uint8Array }[]>`
    SELECT substring(content FROM ${start + 1}::int FOR ${length}::int) AS content
    FROM spaces.item_attachments a JOIN spaces.items i ON i.id = a.item_id
    WHERE a.short_id = ${shortId} AND a.item_id = ${itemId}::uuid AND i.space_id = ${authorizedId(proof, spaceRule, "read")}::uuid
  `;
  return row ? new Uint8Array(row.content) : null;
};

/**
 * Streams the content from `start` to `endExclusive` in slices; null when the attachment does not exist. An
 * attachment deleted while it streams ends the stream with an error, so the client sees a broken answer instead of a
 * short one.
 */
export const streamContent = async ({
  proof,
  authority,
  itemId,
  shortId,
  start,
  endExclusive,
}: {
  proof: Authorized<typeof spaceRule, "read">;
  authority: RequestAuthority;
  itemId: string;
  shortId: string;
  start: number;
  endExclusive: number;
}): Promise<ReadableStream<Uint8Array<ArrayBuffer>> | null> => {
  const spaceId = authorizedId(proof, spaceRule, "read");
  const slice = (access: Authorized<typeof spaceRule, "read">, offset: number) =>
    readSlice(access, itemId, shortId, offset, Math.min(CONTENT_SLICE_BYTES, endExclusive - offset));
  const first = await slice(proof, start);
  if (!first) return null;
  let offset = start + first.byteLength;
  return new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      start(controller) {
        if (first.byteLength > 0) controller.enqueue(first);
        if (offset >= endExclusive) controller.close();
      },
      async pull(controller) {
        // A slow reader may resume after its access was revoked.
        const current = await createPermissionContext(authority).require(spaceRule, spaceId, "read");
        if (!current.ok) return controller.error(new Error("Access denied"));
        const next = await slice(current.data, offset);
        if (!next?.byteLength) return controller.error(new Error("The attachment was deleted while it was read"));
        offset += next.byteLength;
        controller.enqueue(next);
        if (offset >= endExclusive) controller.close();
      },
    },
    // Read the next slice only once the client has taken the last one.
    { highWaterMark: 0 },
  );
};

export const remove = async (params: {
  shortId: string;
  itemId: string;
  spaceId: string;
  actor?: SpaceActivityIdentity;
}): Promise<MutationResult<void>> => {
  const deleted = await sql.begin(async (tx) => {
    const result = await tx<{ filename: string }[]>`
      DELETE FROM spaces.item_attachments
      WHERE short_id = ${params.shortId}
        AND item_id = ${params.itemId}::uuid
      RETURNING filename
    `;
    if (result[0])
      await record(
        {
          spaceId: params.spaceId,
          itemId: params.itemId,
          actor: params.actor ?? { kind: "system", id: null },
          action: "attachment.deleted",
          metadata: { filename: result[0].filename },
        },
        tx,
      );
    if (result.length > 0) await publishSpaceChange(tx, { type: "item.updated", spaceId: params.spaceId, itemId: params.itemId });
    return result.length > 0;
  });
  if (!deleted) return { ok: false, error: "Attachment not found", status: 404 };
  spacesLive.wake();
  return { ok: true, data: undefined };
};
