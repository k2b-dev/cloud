/**
 * Inline `#tag` extraction + index management.
 *
 * Tags live in the markdown body — `#topic`, `#project/notebooks`, etc.
 * They're indexed into `notebooks.note_tags` on every note save so
 * notebook-wide aggregations (tag-overview, autocomplete, search) stay
 * O(log N) instead of full content_md scans.
 *
 * Disambiguation from markdown headings: `# Title` (with space after `#`)
 * is a heading; `#tag` (no space, must start with a letter) is a tag.
 */
import { sql } from "@k2b/cloud";
import { escapeLikePattern } from "@k2b/cloud/services";
import { noteBody } from "@k2b/editor/markdown/lib/property-block";
import { normalizeTag } from "@k2b/editor/markdown/lib/tags";
import { allNoteTags } from "../lib/note-properties";
import type { ReferenceProperty } from "./property-references";

/**
 * Replace the index rows for one note. Single transaction — a partial
 * apply would leave the index in an inconsistent state and is worse than
 * leaving the previous (slightly stale) state intact.
 */
export const reindexTags = async (
  params: {
    noteId: string;
    notebookId: string;
    contentMd: string | null;
    /** The notebook's properties of the kind tags: what stands in them counts like a tag in the text. */
    properties?: readonly ReferenceProperty[];
  },
  transaction?: typeof sql,
): Promise<void> => {
  const tags = allNoteTags(params.contentMd, params.properties ?? []);
  const persist = async (tx: typeof sql) => {
    await tx`DELETE FROM notebooks.note_tags WHERE note_id = ${params.noteId}`;
    if (tags.length === 0) return;
    const rows = tags.map((tag) => [params.noteId, params.notebookId, tag] as const);
    await tx`
      INSERT INTO notebooks.note_tags ${tx(rows.map(([note_id, notebook_id, tag]) => ({ note_id, notebook_id, tag })))}
      ON CONFLICT DO NOTHING
    `;
  };
  if (transaction) await persist(transaction);
  else await sql.begin(persist);
};

export type TagSummary = {
  tag: string;
  count: number;
};

/** All tags in a notebook with their note-count. Drives the tag-overview
 *  page and the `/tag` slash-command picker. */
export const listForNotebook = async (params: {
  notebookId: string;
  pagination?: { limit: number; offset: number };
}): Promise<TagSummary[]> => {
  const limit = params.pagination?.limit ?? null;
  const offset = params.pagination?.offset ?? 0;
  const rows = await sql<{ tag: string; count: number }[]>`
    SELECT tag, COUNT(*)::int AS count
    FROM notebooks.note_tags
    WHERE notebook_id = ${params.notebookId}
    GROUP BY tag
    ORDER BY count DESC, tag ASC
    LIMIT ${limit}
    OFFSET ${offset}
  `;
  return rows;
};

export type TaggedNote = {
  id: string;
  shortId: string;
  title: string;
  preview: string | null;
  updatedAt: string;
};

/** Limit on preview length — keeps the SSR payload small and matches
 *  the visual line-clamp on the cards. */
const PREVIEW_CHARS = 240;

/** Strip frontmatter + heading markers + code fences from a markdown
 *  body so the preview reads like prose. KISS — full markdown→text
 *  parsing would be overkill for a 240-char snippet. */
export const buildPreview = (md: string | null): string | null => {
  if (!md) return null;
  let stripped = noteBody(md);
  // Drop YAML/TOML frontmatter at the head of the doc
  stripped = stripped.replace(/^---[\s\S]*?\n---\n/, "");
  // Strip fenced code blocks entirely (they read poorly out of context)
  stripped = stripped.replace(/```[\s\S]*?```/g, "");
  // Drop heading markers but keep the heading text (gives context)
  stripped = stripped.replace(/^#{1,6}\s+/gm, "");
  // Collapse whitespace
  stripped = stripped.replace(/\s+/g, " ").trim();
  if (stripped.length === 0) return null;
  return stripped.length > PREVIEW_CHARS ? `${stripped.slice(0, PREVIEW_CHARS - 1)}…` : stripped;
};

/** Notes within a notebook that reference a given tag. Notebook-level
 *  access gating happens at the page handler — all notes in a readable
 *  notebook are visible.
 *
 *  Optional `search` does a case-insensitive substring match against the
 *  title and the (already-stored) markdown body; results are paginated. */
export const listNotesForTag = async (params: {
  notebookId: string;
  tag: string;
  search?: string;
  pagination?: { limit: number; offset: number };
}): Promise<{ items: TaggedNote[]; total: number }> => {
  const q = params.search?.trim().toLowerCase();
  const pattern = q && q.length > 0 ? `%${escapeLikePattern(q)}%` : null;
  const limit = params.pagination?.limit ?? 50;
  const offset = params.pagination?.offset ?? 0;

  const rows = await sql<{ id: string; short_id: string; title: string; content_md: string | null; updated_at: Date | string }[]>`
    SELECT n.id, n.short_id, n.title, n.content_md, n.updated_at
    FROM notebooks.note_tags t
    JOIN notebooks.notes n ON n.id = t.note_id
    WHERE t.notebook_id = ${params.notebookId}
      AND t.tag = ${normalizeTag(params.tag)}
      AND (
        ${pattern}::text IS NULL
        OR LOWER(n.title) LIKE ${pattern}
        OR LOWER(n.content_md) LIKE ${pattern}
      )
    ORDER BY n.updated_at DESC, n.id DESC
    LIMIT ${limit}
    OFFSET ${offset}
  `;

  const [countRow] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int AS count
    FROM notebooks.note_tags t
    JOIN notebooks.notes n ON n.id = t.note_id
    WHERE t.notebook_id = ${params.notebookId}
      AND t.tag = ${normalizeTag(params.tag)}
      AND (
        ${pattern}::text IS NULL
        OR LOWER(n.title) LIKE ${pattern}
        OR LOWER(n.content_md) LIKE ${pattern}
      )
  `;

  return {
    items: rows.map((r) => ({
      id: r.id,
      shortId: r.short_id,
      title: r.title,
      preview: buildPreview(r.content_md),
      updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : r.updated_at,
    })),
    total: countRow?.count ?? 0,
  };
};

/** Total distinct tags in a notebook — gates the sidebar "Tags" link. */
export const count = async (params: { notebookId: string }): Promise<number> => {
  const [row] = await sql<{ count: number }[]>`
    SELECT COUNT(DISTINCT tag)::int AS count
    FROM notebooks.note_tags
    WHERE notebook_id = ${params.notebookId}
  `;
  return row?.count ?? 0;
};
