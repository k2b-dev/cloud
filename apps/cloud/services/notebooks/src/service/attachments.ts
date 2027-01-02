/**
 * Attachments service — file blobs stored in Postgres bytea, FK-bound to a
 * notebook (cascades on notebook delete).
 *
 * Markdown encodes attachment references as `attach://<shortId>` (6-char
 * readable ID). Resolution to the real download URL happens at render
 * time (see `renderNotebookBook`) and inside CodeMirror image/file
 * widgets (client-side). The scheme is `attach://` (not `attachment://`
 * or `file://`) — the latter clashes with RFC 8089 filesystem URIs that
 * some markdown sanitizers / mail clients block.
 *
 * All primitives here are permission-blind. The API/page layer is
 * responsible for `notebook.permission.get(...)` checks before calling.
 */

import { sql } from "@k2b/cloud";
import { escapeLikePattern, toPgTextArray, toPgUuidArray } from "@k2b/cloud/services";
import { stripImageMetadata } from "@k2b/cloud/services/image-metadata";
import { crypto, fileIcons } from "@k2b/stdlib";
import type { TransactionSQL } from "bun";
import type { AttachmentUsage } from "../lib/attachment-usage";
import { type ImageSize, readImageSize } from "../lib/image-size";
import type { NoteLook } from "../lib/note-appearance";
import { generateUniqueShortId, MAX_ATTEMPTS, SHORT_ID_LEN } from "../lib/short-id";
import { inTrash, liveAttachment, liveNotes } from "./live-notes";

export type AttachmentKind = "image" | "file";

export type Attachment = {
  id: string;
  shortId: string;
  notebookId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  kind: AttachmentKind;
  createdBy: string | null;
  createdAt: string;
};

export type AttachmentContent = Attachment & { content: Uint8Array };

type DbRow = {
  id: string;
  short_id: string;
  notebook_id: string;
  filename: string;
  mime_type: string;
  size_bytes: string | number; // BIGINT may serialize as string
  kind: AttachmentKind;
  created_by: string | null;
  created_at: string;
};

const mapRow = (r: DbRow): Attachment => ({
  id: r.id,
  shortId: r.short_id,
  notebookId: r.notebook_id,
  filename: r.filename,
  mimeType: r.mime_type,
  sizeBytes: Number(r.size_bytes),
  kind: r.kind,
  createdBy: r.created_by,
  createdAt: r.created_at,
});

/** Map a MIME type / filename to our binary `kind`. Image-vs-everything-else. */
export const detectKind = (filename: string, mimeType: string): AttachmentKind =>
  fileIcons.getFileCategory({ name: filename, type: "file", mimeType }) === "image" ? "image" : "file";

// =============================================================================
// CRUD
// =============================================================================

export const upload = async (params: {
  notebookId: string;
  filename: string;
  mimeType: string;
  content: Uint8Array;
  userId: string | null;
}): Promise<Attachment> => {
  const kind = detectKind(params.filename, params.mimeType);
  const content = kind === "image" ? stripImageMetadata(params.content) : params.content;
  const shortId = await generateUniqueShortId("attachment");
  const [row] = await sql<DbRow[]>`
    INSERT INTO notebooks.attachments
      (short_id, notebook_id, filename, mime_type, size_bytes, kind, content, created_by)
    VALUES
      (${shortId}, ${params.notebookId}, ${params.filename}, ${params.mimeType},
       ${content.byteLength}, ${kind}, ${content}, ${params.userId}::uuid)
    RETURNING id, short_id, notebook_id, filename, mime_type, size_bytes, kind, created_by, created_at
  `;
  return mapRow(row!);
};

export const get = async (params: { id: string }): Promise<Attachment | null> => {
  const [row] = await sql<DbRow[]>`
    SELECT id, short_id, notebook_id, filename, mime_type, size_bytes, kind, created_by, created_at
    FROM notebooks.attachments WHERE id = ${params.id}
  `;
  return row ? mapRow(row) : null;
};

/** `trash` also finds a file that only notes in the trash or templates use: for people who may read those notes. */
type PublicAttachment = { shortId: string; trash?: boolean };

/** Resolve the public attachment identity to its internal UUID-backed model. */
export const getByShortId = async (params: PublicAttachment): Promise<Attachment | null> => {
  const [row] = await sql<DbRow[]>`
    SELECT id, short_id, notebook_id, filename, mime_type, size_bytes, kind, created_by, created_at
    FROM notebooks.attachments a WHERE short_id = ${params.shortId} AND (${params.trash === true} OR ${liveAttachment()})
  `;
  return row ? mapRow(row) : null;
};

export const getContent = async (params: { id: string }): Promise<AttachmentContent | null> => {
  const [row] = await sql<(DbRow & { content: Uint8Array })[]>`
    SELECT id, short_id, notebook_id, filename, mime_type, size_bytes, kind, created_by, created_at, content
    FROM notebooks.attachments WHERE id = ${params.id}
  `;
  return row ? { ...mapRow(row), content: row.content } : null;
};

/** Load bytes only from the notebook the caller was admitted to. */
export const getContentInNotebook = async (params: { id: string; notebookId: string }): Promise<AttachmentContent | null> => {
  const [row] = await sql<(DbRow & { content: Uint8Array })[]>`
    SELECT id, short_id, notebook_id, filename, mime_type, size_bytes, kind, created_by, created_at, content
    FROM notebooks.attachments WHERE id = ${params.id} AND notebook_id = ${params.notebookId}
  `;
  return row ? { ...mapRow(row), content: row.content } : null;
};

/** Load attachment content by its public short ID. */
export const getContentByShortId = async (params: PublicAttachment): Promise<AttachmentContent | null> => {
  const [row] = await sql<(DbRow & { content: Uint8Array })[]>`
    SELECT id, short_id, notebook_id, filename, mime_type, size_bytes, kind, created_by, created_at, content
    FROM notebooks.attachments a WHERE short_id = ${params.shortId} AND (${params.trash === true} OR ${liveAttachment()})
  `;
  return row ? { ...mapRow(row), content: row.content } : null;
};

export const list = async (params: { notebookId: string }): Promise<Attachment[]> => {
  const rows = await sql<DbRow[]>`
    SELECT id, short_id, notebook_id, filename, mime_type, size_bytes, kind, created_by, created_at
    FROM notebooks.attachments a
    WHERE notebook_id = ${params.notebookId} AND ${liveAttachment()}
    ORDER BY created_at DESC
  `;
  return rows.map(mapRow);
};

/** Hydrate metadata for a specific set of ids, when only `attach://` ids referenced in the current note matter. */
export const listByIds = async (params: { ids: string[] }): Promise<Attachment[]> => {
  if (params.ids.length === 0) return [];
  const idArray = toPgUuidArray(params.ids);
  const rows = await sql<DbRow[]>`
    SELECT id, short_id, notebook_id, filename, mime_type, size_bytes, kind, created_by, created_at
    FROM notebooks.attachments
    WHERE id = ANY(${idArray}::uuid[])
  `;
  return rows.map(mapRow);
};

/** Hydrate metadata by short-id — used by the read-mode renderer when
 *  it has just extracted `attach://<shortId>` refs from a markdown body
 *  and needs filenames for the file-pill rendering. Single batched
 *  query, served from the unique `short_id` index. `trash` also finds
 *  files that only notes in the trash or templates use, for the text of
 *  such a note. */
export const listByShortIds = async (params: { shortIds: string[]; notebookId?: string; trash?: boolean }): Promise<Attachment[]> => {
  if (params.shortIds.length === 0) return [];
  const arr = toPgTextArray(params.shortIds);
  const rows = await sql<DbRow[]>`
    SELECT id, short_id, notebook_id, filename, mime_type, size_bytes, kind, created_by, created_at
    FROM notebooks.attachments a
    WHERE short_id = ANY(${arr}::text[])
      AND (${params.notebookId ?? null}::uuid IS NULL OR notebook_id = ${params.notebookId ?? null}::uuid)
      AND (${params.trash === true} OR ${liveAttachment()})
  `;
  return rows.map(mapRow);
};

/** As far into a file as its size is looked for: a photo's profiles and previews stand before it. */
const IMAGE_HEAD_BYTES = 64 * 1024;

/** The sizes of images of one notebook, by short ID, read from the start of each file in one query. */
export const imageSizes = async (params: { shortIds: string[]; notebookId: string }): Promise<Map<string, ImageSize>> => {
  if (params.shortIds.length === 0) return new Map();
  const rows = await sql<{ short_id: string; head: Uint8Array }[]>`
    SELECT short_id, substring(content FROM 1 FOR ${IMAGE_HEAD_BYTES}) AS head
    FROM notebooks.attachments
    WHERE short_id = ANY(${toPgTextArray(params.shortIds)}::text[])
      AND notebook_id = ${params.notebookId}::uuid
      AND kind = 'image'
  `;
  return new Map(
    rows.flatMap((row) => {
      const size = readImageSize(row.head);
      return size ? [[row.short_id, size] as const] : [];
    }),
  );
};

export const remove = async (params: { id: string }): Promise<void> => {
  await sql`DELETE FROM notebooks.attachments WHERE id = ${params.id}`;
};

/** Cheap COUNT — used by the sidebar to gate the "Attachments" link. */
export const count = async (params: { notebookId: string }): Promise<number> => {
  const [row] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int AS count FROM notebooks.attachments a WHERE notebook_id = ${params.notebookId} AND ${liveAttachment()}
  `;
  return row?.count ?? 0;
};

export type AttachmentFilter = "image" | "pdf" | "sheet";
export type ListedAttachment = Attachment & { source: { id: string; title: string } | null };

/** A file may occur in several notes. Show one matching source, newest first, without multiplying files or counts. */
export const searchPaginated = async (params: {
  notebookId: string;
  search?: string;
  type?: AttachmentFilter;
  pagination: { limit: number; offset: number };
}): Promise<{ items: ListedAttachment[]; total: number }> => {
  const q = params.search?.trim().toLowerCase();
  const pattern = q ? `%${escapeLikePattern(q)}%` : null;
  const references = sql`FROM notebooks.note_attachments ref
    JOIN ${liveNotes()} n ON n.id = ref.note_id AND n.notebook_id = ref.notebook_id
    WHERE ref.attachment_id = a.id AND ref.notebook_id = a.notebook_id`;
  const matches = sql`WHERE a.notebook_id = ${params.notebookId} AND ${liveAttachment()}
    ${
      params.type === "image"
        ? sql`AND a.kind = 'image'`
        : params.type === "pdf"
          ? sql`AND (a.mime_type = 'application/pdf' OR lower(a.filename) LIKE '%.pdf')`
          : params.type === "sheet"
            ? sql`AND lower(a.filename) ~ '[.](csv|tsv|xls|xlsx|ods)$'`
            : sql``
    }
    ${pattern ? sql`AND (lower(a.filename) LIKE ${pattern} OR EXISTS (SELECT 1 ${references} AND lower(n.title) LIKE ${pattern}))` : sql``}`;

  const rows = await sql<(DbRow & { source_id: string | null; source_title: string | null })[]>`
    WITH page AS MATERIALIZED (
      SELECT a.id, a.short_id, a.notebook_id, a.filename, a.mime_type, a.size_bytes, a.kind, a.created_by, a.created_at
      FROM notebooks.attachments a ${matches}
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT ${params.pagination.limit} OFFSET ${params.pagination.offset}
    )
    SELECT a.*, source.short_id AS source_id, source.title AS source_title
    FROM page a LEFT JOIN LATERAL (
      SELECT n.short_id, n.title ${references}
      ORDER BY ${pattern ? sql`(lower(n.title) LIKE ${pattern}) DESC,` : sql``} n.updated_at DESC, n.short_id LIMIT 1
    ) source ON true
    ORDER BY a.created_at DESC, a.id DESC
  `;
  const [countRow] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int AS count FROM notebooks.attachments a ${matches}
  `;
  return {
    items: rows.map((row) => ({ ...mapRow(row), source: row.source_id ? { id: row.source_id, title: row.source_title ?? "" } : null })),
    total: countRow?.count ?? 0,
  };
};

// =============================================================================
// Markdown helpers (used by editor / read-mode renderer)
// =============================================================================

const ATTACHMENT_REF_REGEX = /attach:\/\/([0-9a-zA-Z]{6})/g;

/** Extract every unique attachment short-id referenced from a markdown body.
 *  Returns the short-id form — callers resolve to UUIDs via the `attachments`
 *  table when they need to query (e.g. `reindexAttachmentRefs`). */
export const extractIds = (md: string | null): string[] => {
  if (!md) return [];
  const ids = new Set<string>();
  for (const match of md.matchAll(ATTACHMENT_REF_REGEX)) ids.add(match[1]!);
  return Array.from(ids);
};

/** Several new IDs for attachments with one query: a template may show a hundred pictures. */
const newAttachmentIds = async (count: number): Promise<string[]> => {
  const ids = new Set<string>();
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    while (ids.size < count) ids.add(crypto.common.readableId(SHORT_ID_LEN));
    const taken = await sql<{ short_id: string }[]>`
      SELECT short_id FROM notebooks.attachments WHERE short_id = ANY(${toPgTextArray([...ids])}::text[])`;
    if (taken.length === 0) return [...ids];
    for (const row of taken) ids.delete(row.short_id);
  }
  throw new Error(`Failed to generate ${count} unique attachment IDs after ${MAX_ATTEMPTS} attempts`);
};

/** The copies a note needs of its files: old public IDs to new ones, and the text and look that name the new ones. */
export type FileCopies = { ids: ReadonlyMap<string, string>; contentMd: string; look: NoteLook };

/** Plan a note's own copies of every file its text or cover shows. An address without a file here stays as it is. */
export const planCopies = async (params: { notebookId: string; contentMd: string; look: NoteLook }): Promise<FileCopies> => {
  const { look, contentMd } = params;
  const named = new Set(extractIds(contentMd));
  if (look.cover?.kind === "image") named.add(look.cover.value);
  if (named.size === 0) return { ids: new Map(), contentMd, look };
  const found = await sql<{ short_id: string }[]>`
    SELECT short_id FROM notebooks.attachments
    WHERE notebook_id = ${params.notebookId}::uuid AND short_id = ANY(${toPgTextArray([...named])}::text[])`;
  if (found.length === 0) return { ids: new Map(), contentMd, look };
  const fresh = await newAttachmentIds(found.length);
  const ids = new Map(found.map((row, index) => [row.short_id, fresh[index]!]));
  return {
    ids,
    contentMd: contentMd.replace(ATTACHMENT_REF_REGEX, (address, id: string) => (ids.has(id) ? `attach://${ids.get(id)}` : address)),
    look: look.cover?.kind === "image" ? { ...look, cover: { kind: "image", value: ids.get(look.cover.value) ?? look.cover.value } } : look,
  };
};

/** Make the planned copies in the caller's transaction. The bytes never leave the database, so many pictures stay fast. */
export const makeCopies = async (
  tx: TransactionSQL,
  params: { notebookId: string; ids: ReadonlyMap<string, string>; userId: string | null },
): Promise<void> => {
  if (params.ids.size === 0) return;
  await tx`
    INSERT INTO notebooks.attachments (short_id, notebook_id, filename, mime_type, size_bytes, kind, content, created_by)
    SELECT copy.new_id, a.notebook_id, a.filename, a.mime_type, a.size_bytes, a.kind, a.content, ${params.userId}::uuid
    FROM unnest(${toPgTextArray([...params.ids.keys()])}::text[], ${toPgTextArray([...params.ids.values()])}::text[]) AS copy(old_id, new_id)
    JOIN notebooks.attachments a ON a.short_id = copy.old_id AND a.notebook_id = ${params.notebookId}::uuid`;
};

/**
 * The notes of a notebook that use a file, in their text (from the `notebooks.note_attachments` index, which every save
 * and the periodic reindex keep in sync) or as their cover. `trash` also counts those in the trash, which lose the file
 * too when it is deleted: for people who may read those notes.
 */
export const usageCount = async (params: { notebookId: string; attachmentId: string; trash?: boolean }): Promise<AttachmentUsage> => {
  const [row] = await sql<AttachmentUsage[]>`
    SELECT COUNT(*)::int AS count, COUNT(n.trashed_at)::int AS trashed
    FROM notebooks.notes n
    WHERE n.notebook_id = ${params.notebookId}::uuid
      AND NOT n.is_template
      AND (n.trashed_at IS NULL OR (${params.trash === true} AND ${inTrash()}))
      AND (
        n.id IN (SELECT ref.note_id FROM notebooks.note_attachments ref WHERE ref.attachment_id = ${params.attachmentId}::uuid)
        OR (n.cover_kind = 'image'
          AND n.cover_value = (SELECT a.short_id FROM notebooks.attachments a WHERE a.id = ${params.attachmentId}::uuid))
      )
  `;
  return row ?? { count: 0, trashed: 0 };
};

/** Reindex which attachment ids the given note references. Mirrors
 *  `reindexLinks` / `reindexTags` shape for the unified `reindexNoteRefs`
 *  orchestrator. Drops rows that point at attachments which have been
 *  deleted in the meantime (FK CASCADE handles that, but we ANTI JOIN
 *  upfront to avoid inserting them). */
export const reindexAttachmentRefs = async (
  params: { noteId: string; notebookId: string; contentMd: string | null },
  transaction?: typeof sql,
): Promise<void> => {
  const shortIds = extractIds(params.contentMd);
  const persist = async (tx: typeof sql) => {
    await tx`DELETE FROM notebooks.note_attachments WHERE note_id = ${params.noteId}`;
    if (shortIds.length === 0) return;
    // Filter to attachments that actually exist + belong to the same
    // notebook — defensive against cross-notebook copy/paste of an
    // `attach://` URL whose blob isn't visible from here. Lookup by
    // short_id since that's the form carried in markdown bodies.
    const arr = toPgTextArray(shortIds);
    const valid = await tx<{ id: string }[]>`
      SELECT id FROM notebooks.attachments
      WHERE notebook_id = ${params.notebookId}
        AND short_id = ANY(${arr}::text[])
    `;
    if (valid.length === 0) return;
    await tx`
      INSERT INTO notebooks.note_attachments ${tx(valid.map((row) => ({ note_id: params.noteId, notebook_id: params.notebookId, attachment_id: row.id })))}
      ON CONFLICT DO NOTHING
    `;
  };
  if (transaction) await persist(transaction);
  else await sql.begin(persist);
};
