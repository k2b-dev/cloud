import { sql } from "@k2b/cloud";
import { escapeLikePattern, logger, toPgTextArray } from "@k2b/cloud/services";
import { readProperties } from "@k2b/editor/markdown/lib/property-block";
import { drawnInEditor } from "../lib/drawn-parts";
import { linkSentence, linkSentenceOf, SENTENCE_REACH } from "../lib/link-sentence";
import { propertyLinks } from "../lib/note-properties";
import { buildNotebookVisibleAccessCondition, mayReadAcrossNotebooks } from "./access";
import type { ReferenceProperty } from "./property-references";
import { PROPERTY_BLOCK_SQL } from "./search";

const log = logger("notebooks:links");

// ==========================
// Types
// ==========================

export type NoteLink = {
  sourceNoteId: string;
  targetNoteId: string;
};

export type Backlink = {
  noteId: string;
  title: string;
  notebookId: string;
  notebookName: string;
  updatedAt: string;
  /** In a page of backlinks: how many of them come from this notebook, also those on other pages. */
  notebookTotal?: number;
  /** The note's symbol (lib/note-appearance.ts), or none. */
  icon?: string | null;
  /** In a page of backlinks: the words around the first link, or null where the line says no more than the link. */
  sentence?: string | null;
};

export type NoteRelation = {
  direction: "incoming" | "outgoing";
  noteId: string;
  title: string;
  notebookId: string;
  notebookName: string;
  updatedAt: string;
  icon: string | null;
};

// Graph view payload — nodes + edges scoped to a single notebook. The shape
// is intentionally tight (only what the visualisation needs) so we can stream
// hundreds of notes without ballooning the SSR/JSON payload.
export type GraphNode = {
  id: string;
  title: string;
  /** Number of incoming links from inside this notebook — drives node size
   *  in the visualisation (more linked = bigger). */
  inDegree: number;
  /** Parent note's public id, or null at the top level. */
  parentId: string | null;
  /** Manual order within the parent level. */
  position: number;
  /** Last change as an ISO timestamp. */
  updatedAt: string;
  /** The note's symbol (lib/note-appearance.ts), or none. */
  icon?: string | null;
};

export type GraphEdge = {
  source: string;
  target: string;
};

export type NoteGraph = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /**
   * Present when the notebook is too large to draw whole: the graph then holds the pages around one page, and `total`
   * is the number of pages in the notebook.
   */
  scope?: { around: string; total: number };
};

/** A notebook up to this size draws whole; a larger one draws the pages around one page. */
export const GRAPH_WHOLE_NOTES = 500;
/** The most pages the graph around one page holds, their places in the tree included. */
export const GRAPH_AROUND_NOTES = 400;

// ==========================
// Index maintenance
// ==========================

/**
 * Replace the outgoing links for a single source note.
 *
 * Body refs come in as `note://<shortId>` — we resolve those short-ids
 * to canonical UUIDs against `notebooks.notes` and persist UUIDs in
 * `note_links` (which has UUID FKs both directions). Stale or
 * cross-notebook short-ids that don't resolve are silently dropped.
 * The links are those the text draws: one in code or in a comment is an example, and leads nowhere.
 * Self-links are filtered both in JS and in the SQL `<>` guard.
 */
export const reindexLinks = async (
  sourceNoteId: string,
  contentMd: string | null,
  db: typeof sql = sql,
  /** The notebook's properties of the kind link: a note in one of them is linked once, also when the text links it too. */
  properties: readonly ReferenceProperty[] = [],
): Promise<void> => {
  const targetShortIds = [
    ...new Set([...drawnInEditor(contentMd).links.keys(), ...propertyLinks(readProperties(contentMd ?? ""), properties)]),
  ];

  await db`
    DELETE FROM notebooks.note_links
    WHERE source_note_id = ${sourceNoteId}::uuid
  `;

  if (targetShortIds.length === 0) return;

  const arr = toPgTextArray(targetShortIds);
  await db`
    INSERT INTO notebooks.note_links (source_note_id, target_note_id)
    SELECT ${sourceNoteId}::uuid, n.id
    FROM notebooks.notes n
    WHERE n.short_id = ANY(${arr}::text[])
      AND n.id <> ${sourceNoteId}::uuid
    ON CONFLICT DO NOTHING
  `;
};

/**
 * Best-effort wrapper used by save paths. An indexing failure must never
 * roll back the underlying save — we log and move on; the next save (or a
 * backfill) will reconcile.
 */
export const reindexLinksSafe = async (sourceNoteId: string, contentMd: string | null): Promise<void> => {
  try {
    await reindexLinks(sourceNoteId, contentMd);
  } catch (error) {
    log.warn("Failed to reindex note links", {
      sourceNoteId,
      error,
    });
  }
};

// ==========================
// Backlinks query
// ==========================

type BacklinkRow = {
  note_id: string;
  note_short_id: string;
  title: string;
  notebook_id: string;
  notebook_short_id: string;
  notebook_name: string;
  updated_at: Date;
  icon: string | null;
};

/**
 * One page of the notes that link to `noteId`, grouped by notebook (the note's own notebook first, then the others by
 * name) and newest change first in each, filtered by access on the *source* notebook so a backlink only appears if the
 * requester can read where it's coming from, with the total of all such notes and each row's `notebookTotal`. `query`
 * keeps the notes whose title contains it, in any case. One bounded statement: the page (at most `limit`, from
 * `offset`) and the totals come together, so a note linked from thousands of notes costs the same as one linked from a
 * few (#4417). Only a page past the end asks for the total again. The search needs no index of its own: it filters
 * only the sources of this one note, which `idx_note_links_target` finds, read by their primary keys. The order
 * follows `updated_at`, so a source edited while someone pages through the list moves to the top of its group: a
 * later page can then repeat a backlink (callers drop it by id) or skip one until the list is read again. For this
 * list that is acceptable; it needs no snapshot. The words around the link come from the page's rows alone, after the
 * access filter, so no words of a note its reader cannot open ever leave the database.
 *
 * `bypassAccess: true` skips the access filter — used for global admins so the backlinks panel reflects the full link
 * graph for them.
 */
export const listBacklinks = async (params: {
  noteId: string;
  userId: string | null;
  serviceAccountId?: string | null;
  boundNotebookId?: string | null;
  bypassAccess?: boolean;
  /** Part of a title: only the sources whose title contains it. */
  query?: string;
  limit: number;
  offset?: number;
}): Promise<{ items: Backlink[]; total: number }> => {
  const { noteId, userId, bypassAccess = false } = params;
  if (!(await mayReadAcrossNotebooks(params))) return { items: [], total: 0 };
  const principalMatch = buildNotebookVisibleAccessCondition({ userId, serviceAccountId: params.serviceAccountId });
  const boundNotebookId = params.boundNotebookId ?? null;
  const offset = params.offset ?? 0;
  const query = params.query?.trim() ?? "";
  const titleMatch = query ? sql`AND src.title ILIKE ${`%${escapeLikePattern(query)}%`}` : sql``;
  const readable = bypassAccess
    ? sql``
    : sql`
        AND EXISTS (
          SELECT 1
          FROM notebooks.notebook_access na
          JOIN auth.access a ON a.id = na.access_id
          WHERE na.notebook_id = src.notebook_id
            AND ${principalMatch}
            AND (${boundNotebookId}::text IS NULL OR src.notebook_id::text = ${boundNotebookId})
        )`;
  const sources = sql`
    SELECT DISTINCT src.id, src.short_id, src.title, src.icon, src.notebook_id, src.updated_at
    FROM notebooks.note_links nl
    JOIN notebooks.notes src ON src.id = nl.source_note_id
    WHERE nl.target_note_id = ${noteId}::uuid ${titleMatch} ${readable}
  `;
  const rows = await sql<
    (BacklinkRow & {
      total: number;
      notebook_total: number;
      target_short_id: string | null;
      excerpt: string | null;
      repeated: string | null;
    })[]
  >`
    SELECT
      linked.id AS note_id,
      linked.short_id AS note_short_id,
      linked.title,
      linked.notebook_id,
      linked.notebook_short_id,
      linked.notebook_name,
      linked.updated_at,
      linked.icon,
      linked.total,
      linked.notebook_total,
      linked.target_short_id,
      substring(
        body.text
        FROM GREATEST(1, strpos(body.text, 'note://' || linked.target_short_id) - ${SENTENCE_REACH}::int)
        FOR ${2 * SENTENCE_REACH}::int
      ) AS excerpt,
      -- a source that names the note more than once may do so in code first
      CASE WHEN length(body.text) - length(replace(body.text, 'note://' || linked.target_short_id, ''))
        > length('note://' || linked.target_short_id) THEN body.text END AS repeated
    FROM (
      SELECT
        sources.*,
        nb.short_id AS notebook_short_id,
        nb.name AS notebook_name,
        target.short_id AS target_short_id,
        sources.notebook_id IS NOT DISTINCT FROM target.notebook_id AS own,
        COUNT(*) OVER ()::int AS total,
        COUNT(*) OVER (PARTITION BY sources.notebook_id)::int AS notebook_total
      FROM (${sources}) sources
      JOIN notebooks.notebooks nb ON nb.id = sources.notebook_id
      LEFT JOIN notebooks.notes target ON target.id = ${noteId}::uuid
      ORDER BY own DESC, nb.name, sources.notebook_id, sources.updated_at DESC, sources.id
      LIMIT ${params.limit} OFFSET ${offset}
    ) linked
    JOIN notebooks.notes source ON source.id = linked.id
    -- a link in a property has no words around it
    CROSS JOIN LATERAL (
      SELECT CASE WHEN starts_with(source.content_md, '@_properties') THEN regexp_replace(source.content_md, ${PROPERTY_BLOCK_SQL}, '')
        ELSE source.content_md END AS text
    ) body
    ORDER BY linked.own DESC, linked.notebook_name, linked.notebook_id, linked.updated_at DESC, linked.id
  `;
  const total =
    rows[0]?.total ??
    (offset > 0 ? ((await sql<{ total: number }[]>`SELECT COUNT(*)::int AS total FROM (${sources}) sources`)[0]?.total ?? 0) : 0);

  const items: Backlink[] = [];
  for (const r of rows) {
    // A long note takes some time to read, and a page has up to a hundred: the server answers others in between.
    await new Promise<void>((resolve) => setImmediate(resolve));
    items.push({
      noteId: r.note_short_id,
      title: r.title,
      notebookId: r.notebook_short_id,
      notebookName: r.notebook_name,
      updatedAt: r.updated_at.toISOString(),
      icon: r.icon,
      sentence:
        r.target_short_id && (r.repeated ? linkSentenceOf(r.repeated, r.target_short_id) : linkSentence(r.excerpt, r.target_short_id)),
      notebookTotal: r.notebook_total,
    });
  }
  return { total, items };
};

/**
 * The notes a text links to, by the short IDs it names: newest change first and at most `limit`, without the note itself.
 * They come from the text and not from `note_links`, which follows a save a little later. Filtered by access on the
 * *target* notebook like `listBacklinks`, so a link never reveals a title its reader cannot open. `bypassAccess: true`
 * lists every target, for global admins.
 */
export const listOutgoingLinks = async (params: {
  noteId: string;
  shortIds: readonly string[];
  userId: string | null;
  serviceAccountId?: string | null;
  boundNotebookId?: string | null;
  bypassAccess?: boolean;
  limit: number;
}): Promise<Backlink[]> => {
  if (params.shortIds.length === 0 || !(await mayReadAcrossNotebooks(params))) return [];
  const principalMatch = buildNotebookVisibleAccessCondition({ userId: params.userId, serviceAccountId: params.serviceAccountId });
  const boundNotebookId = params.boundNotebookId ?? null;
  const readable = params.bypassAccess
    ? sql``
    : sql`
        AND (${boundNotebookId}::uuid IS NULL OR target.notebook_id = ${boundNotebookId}::uuid)
        AND EXISTS (
          SELECT 1
          FROM notebooks.notebook_access na
          JOIN auth.access a ON a.id = na.access_id
          WHERE na.notebook_id = target.notebook_id
            AND ${principalMatch}
        )`;
  const rows = await sql<BacklinkRow[]>`
    SELECT
      target.id AS note_id,
      target.short_id AS note_short_id,
      target.title,
      target.icon,
      target.notebook_id,
      nb.short_id AS notebook_short_id,
      nb.name AS notebook_name,
      target.updated_at
    FROM notebooks.notes target
    JOIN notebooks.notebooks nb ON nb.id = target.notebook_id
    WHERE target.short_id = ANY(${toPgTextArray([...params.shortIds])}::text[])
      AND target.id <> ${params.noteId}::uuid ${readable}
    ORDER BY target.updated_at DESC, target.id
    LIMIT ${params.limit}
  `;
  return rows.map((row) => ({
    noteId: row.note_short_id,
    title: row.title,
    notebookId: row.notebook_short_id,
    notebookName: row.notebook_name,
    updatedAt: row.updated_at.toISOString(),
    icon: row.icon,
  }));
};

/**
 * List a bounded page of readable notes connected to one note. Access is
 * checked on the related note's notebook so links never reveal hidden titles.
 */
export const listNoteRelations = async (params: {
  noteId: string;
  userId: string | null;
  serviceAccountId?: string | null;
  boundNotebookId?: string | null;
  direction: "incoming" | "outgoing" | "all";
  pagination: { limit: number; offset: number };
}): Promise<NoteRelation[]> => {
  if (!(await mayReadAcrossNotebooks(params))) return [];
  const principalMatch = buildNotebookVisibleAccessCondition({
    userId: params.userId,
    serviceAccountId: params.serviceAccountId,
  });
  const boundNotebookId = params.boundNotebookId ?? null;
  const rows = await sql<
    {
      direction: "incoming" | "outgoing";
      note_id: string;
      note_short_id: string;
      title: string;
      notebook_id: string;
      notebook_short_id: string;
      notebook_name: string;
      updated_at: Date;
      icon: string | null;
    }[]
  >`
    WITH related AS (
      SELECT
        'incoming'::text AS direction,
        src.id AS note_id,
        src.short_id AS note_short_id,
        src.title,
        src.icon,
        src.notebook_id,
        src.updated_at
      FROM notebooks.note_links nl
      JOIN notebooks.notes src ON src.id = nl.source_note_id
      WHERE nl.target_note_id = ${params.noteId}::uuid
        AND ${params.direction !== "outgoing"}

      UNION ALL

      SELECT
        'outgoing'::text AS direction,
        target.id AS note_id,
        target.short_id AS note_short_id,
        target.title,
        target.icon,
        target.notebook_id,
        target.updated_at
      FROM notebooks.note_links nl
      JOIN notebooks.notes target ON target.id = nl.target_note_id
      WHERE nl.source_note_id = ${params.noteId}::uuid
        AND ${params.direction !== "incoming"}
    )
    SELECT
      related.direction,
      related.note_id,
      related.note_short_id,
      related.title,
      related.icon,
      related.notebook_id,
      nb.short_id AS notebook_short_id,
      nb.name AS notebook_name,
      related.updated_at
    FROM related
    JOIN notebooks.notebooks nb ON nb.id = related.notebook_id
    WHERE (${boundNotebookId}::uuid IS NULL OR related.notebook_id = ${boundNotebookId}::uuid)
      AND EXISTS (
        SELECT 1
        FROM notebooks.notebook_access na
        JOIN auth.access a ON a.id = na.access_id
        WHERE na.notebook_id = related.notebook_id
          AND ${principalMatch}
      )
    ORDER BY related.direction ASC, related.updated_at DESC, related.note_id ASC
    LIMIT ${params.pagination.limit}
    OFFSET ${params.pagination.offset}
  `;
  return rows.map((row) => ({
    direction: row.direction,
    noteId: row.note_short_id,
    title: row.title,
    notebookId: row.notebook_short_id,
    notebookName: row.notebook_name,
    updatedAt: row.updated_at.toISOString(),
    icon: row.icon,
  }));
};

// ==========================
// Graph view
// ==========================

type GraphNoteRow = {
  id: string;
  short_id: string;
  title: string;
  parent_short_id: string | null;
  position: number;
  updated_at: Date;
  icon: string | null;
};
type GraphLinkRow = { source_note_id: string; target_note_id: string };

/**
 * The links between these pages as edges, with the pages' short IDs already at hand. Joining `notes` twice in SQL only
 * to read them lets a stale row estimate loop over all pages for every page (#2388).
 */
const readGraphLinks = (links: GraphLinkRow[], notes: Array<Pick<GraphNoteRow, "id" | "short_id">>) => {
  const shortIds = new Map(notes.map((note) => [note.id, note.short_id]));
  const inDegree = new Map<string, number>();
  const edges: Array<{ source: string; target: string }> = [];
  for (const link of links) {
    const source = shortIds.get(link.source_note_id);
    const target = shortIds.get(link.target_note_id);
    if (source === undefined || target === undefined) continue;
    edges.push({ source, target });
    inDegree.set(link.target_note_id, (inDegree.get(link.target_note_id) ?? 0) + 1);
  }
  edges.sort((left, right) => left.source.localeCompare(right.source) || left.target.localeCompare(right.target));
  return { edges, inDegree };
};

/**
 * Build the per-notebook link graph: every note in the notebook becomes a
 * node, every `note_links` row whose source AND target are both inside the
 * notebook becomes an edge.
 * Nodes include the parent's public id, manual position, and last change as ISO.
 *
 * Edges that point outside the notebook (cross-notebook links) are
 * intentionally dropped from the graph payload — the visualisation is
 * scoped to one notebook at a time. Cross-notebook visualisation is a
 * separate (larger) feature.
 *
 * `inDegree` counts only *internal* incoming links so node size in the
 * graph reflects connectedness within the same notebook.
 *
 * Access control is performed at the route layer (the caller already
 * passed `checkNotebookAccess`); this function trusts that gate and does
 * not re-filter.
 */
export const buildNotebookGraph = async (params: { notebookId: string }): Promise<NoteGraph> => {
  const { notebookId } = params;

  const noteRows = await sql<GraphNoteRow[]>`
    SELECT n.id, n.short_id, n.title, p.short_id AS parent_short_id, n.position, n.updated_at, n.icon
    FROM notebooks.notes n
    LEFT JOIN notebooks.notes p ON p.id = n.parent_id AND p.notebook_id = n.notebook_id
    WHERE n.notebook_id = ${notebookId}::uuid
    ORDER BY n.created_at ASC, n.short_id ASC
  `;

  const linkRows = await sql<GraphLinkRow[]>`
    SELECT nl.source_note_id, nl.target_note_id
    FROM notebooks.note_links nl
    JOIN notebooks.notes src ON src.id = nl.source_note_id
    WHERE src.notebook_id = ${notebookId}::uuid
  `;
  const { edges, inDegree } = readGraphLinks(linkRows, noteRows);

  return {
    nodes: noteRows.map((n) => ({
      id: n.short_id,
      title: n.title,
      inDegree: inDegree.get(n.id) ?? 0,
      parentId: n.parent_short_id,
      position: n.position,
      updatedAt: n.updated_at.toISOString(),
      icon: n.icon,
    })),
    edges,
  };
};

/** Pages linked with these pages, in either direction, inside the notebook, other than `except`. Bounded by `limit`. */
const linkedWith = async (notebookId: string, ids: string[], except: Iterable<string>, limit: number): Promise<string[]> => {
  if (ids.length === 0 || limit <= 0) return [];
  const rows = await sql<{ id: string }[]>`
    SELECT DISTINCT other.id
    FROM (
      SELECT target_note_id AS id FROM notebooks.note_links WHERE source_note_id = ANY(${sql.array(ids, "UUID")})
      UNION ALL
      SELECT source_note_id AS id FROM notebooks.note_links WHERE target_note_id = ANY(${sql.array(ids, "UUID")})
    ) linked
    JOIN notebooks.notes other ON other.id = linked.id AND other.notebook_id = ${notebookId}::uuid
    WHERE other.id <> ALL(${sql.array([...except], "UUID")})
    ORDER BY other.id
    LIMIT ${limit}
  `;
  return rows.map((row) => row.id);
};

/**
 * The graph around one page of a large notebook: the page, the pages linked with it and with those, its own
 * sub-pages, and the places of all of them in the tree, so areas and depths read as in the whole graph. A page joins
 * only with its whole way up, and the ways up count toward the bound, so no tree shape makes the graph larger. Every
 * query starts from these pages, so the cost does not grow with the notebook.
 */
export const buildNotebookGraphAround = async (params: { notebookId: string; noteId: string; total: number }): Promise<NoteGraph> => {
  const { notebookId } = params;
  const first = await linkedWith(notebookId, [params.noteId], [params.noteId], GRAPH_AROUND_NOTES);
  const children = await sql<{ id: string }[]>`
    SELECT id FROM notebooks.notes
    WHERE notebook_id = ${notebookId}::uuid AND parent_id = ${params.noteId}::uuid
    ORDER BY position, title, short_id
    LIMIT ${GRAPH_AROUND_NOTES}
  `;
  const nearer = new Set([params.noteId, ...first, ...children.map((row) => row.id)]);
  const second = await linkedWith(notebookId, first, nearer, GRAPH_AROUND_NOTES);
  const candidates = [...nearer, ...second];
  // Each candidate's way up. UNION ends the walk even if a broken tree loops.
  const ways = await sql<{ start: string; id: string }[]>`
    WITH RECURSIVE up(start, id) AS (
      SELECT id, parent_id FROM notebooks.notes WHERE id = ANY(${sql.array(candidates, "UUID")}) AND parent_id IS NOT NULL
      UNION
      SELECT up.start, n.parent_id FROM notebooks.notes n JOIN up ON n.id = up.id WHERE n.parent_id IS NOT NULL
    )
    SELECT start, id FROM up
  `;
  const wayUp = new Map<string, string[]>();
  for (const row of ways) wayUp.set(row.start, [...(wayUp.get(row.start) ?? []), row.id]);
  // Nearest first; the open page and its way up always belong.
  const included = new Set<string>();
  for (const id of candidates) {
    const missing = [id, ...(wayUp.get(id) ?? [])].filter((entry) => !included.has(entry));
    if (id !== params.noteId && included.size + missing.length > GRAPH_AROUND_NOTES) continue;
    for (const entry of missing) included.add(entry);
  }
  const idArray = sql.array([...included], "UUID");
  const [noteRows, linkRows, inRows] = await Promise.all([
    sql<GraphNoteRow[]>`
      SELECT n.id, n.short_id, n.title, p.short_id AS parent_short_id, n.position, n.updated_at, n.icon
      FROM notebooks.notes n
      LEFT JOIN notebooks.notes p ON p.id = n.parent_id AND p.notebook_id = n.notebook_id
      WHERE n.id = ANY(${idArray}) AND n.notebook_id = ${notebookId}::uuid
      ORDER BY n.created_at ASC, n.short_id ASC
    `,
    sql<GraphLinkRow[]>`
      SELECT source_note_id, target_note_id
      FROM notebooks.note_links
      WHERE source_note_id = ANY(${idArray}) AND target_note_id = ANY(${idArray})
    `,
    // A page keeps the size its links in the whole notebook give it.
    sql<{ id: string; count: number }[]>`
      SELECT nl.target_note_id AS id, COUNT(*)::int AS count
      FROM notebooks.note_links nl
      JOIN notebooks.notes src ON src.id = nl.source_note_id AND src.notebook_id = ${notebookId}::uuid
      WHERE nl.target_note_id = ANY(${idArray})
      GROUP BY nl.target_note_id
    `,
  ]);
  const inDegree = new Map(inRows.map((row) => [row.id, row.count]));
  const around = noteRows.find((row) => row.id === params.noteId)?.short_id ?? "";
  return {
    nodes: noteRows.map((n) => ({
      id: n.short_id,
      title: n.title,
      inDegree: inDegree.get(n.id) ?? 0,
      parentId: n.parent_short_id,
      position: n.position,
      updatedAt: n.updated_at.toISOString(),
      icon: n.icon,
    })),
    edges: readGraphLinks(linkRows, noteRows).edges,
    scope: { around, total: params.total },
  };
};

/** The graph the Links page draws: the whole notebook while it is small, otherwise the pages around one page. */
export const buildNotebookGraphView = async (params: { notebookId: string; noteId: string | null }): Promise<NoteGraph> => {
  const [count] = await sql<{ total: number }[]>`
    SELECT COUNT(*)::int AS total FROM notebooks.notes WHERE notebook_id = ${params.notebookId}::uuid
  `;
  const total = count?.total ?? 0;
  if (total <= GRAPH_WHOLE_NOTES) return buildNotebookGraph(params);
  const noteId =
    params.noteId ??
    (
      await sql<{ id: string }[]>`
        SELECT id FROM notebooks.notes WHERE notebook_id = ${params.notebookId}::uuid AND parent_id IS NULL
        ORDER BY position, title, short_id LIMIT 1
      `
    )[0]?.id;
  return noteId ? buildNotebookGraphAround({ notebookId: params.notebookId, noteId, total }) : { nodes: [], edges: [] };
};
