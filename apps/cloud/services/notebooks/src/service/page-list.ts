import { sql } from "@k2b/cloud";
import { escapeLikePattern, toPgTextArray, toPgUuidArray } from "@k2b/cloud/services";
import type { SQL } from "bun";
import { historyNames } from "./history-names";
import { buildPreview } from "./tags";

/**
 * The notebook's pages as one list a person filters: all of them, their favorites, the ones with a tag, and a search in
 * titles and text. It replaces the tag page (`/tags/:tag`). At most two reads per page, including tags
 * and the total, beside those that name the editors. Favorites and tags start from their own indexed rows.
 */

export type PageListSort = "updated" | "created" | "title" | "attachments" | "editor";

/** A person who changed a page lately: the one who changed it last first. */
export type PageEditor = { kind: "user" | "service_account"; id: string; name: string; avatarHash: string | null };

/** The page's last changes that name its editors: enough for a stack of faces, bounded per page. */
const EDITOR_EVENTS = 50;
/** At most this many editors per page; the stack shows a few and counts the rest. */
const EDITORS = 8;

export type PageListEntry = {
  shortId: string;
  title: string;
  preview: string | null;
  tags: string[];
  attachmentCount: number;
  createdAt: string;
  updatedAt: string;
  lockedAt: string | null;
  /** The page's symbol (lib/note-appearance.ts), or none. */
  icon?: string | null;
  /** The page it stands under in the tree (its public ID), or null at the top: its menu moves it from there. */
  parentId: string | null;
  /** Whether pages stand under it: its menu warns that deleting it deletes them too. */
  hasChildren: boolean;
  /** Who changed the page lately, the last one first (from its last changes, not its whole history). */
  editors: PageEditor[];
};

type StoredEditor = Pick<PageEditor, "kind" | "id">;
const parseEditors = (value: unknown): StoredEditor[] => {
  const list = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry: { kind?: unknown; id?: unknown }) =>
    (entry.kind === "user" || entry.kind === "service_account") && typeof entry.id === "string" ? [{ kind: entry.kind, id: entry.id }] : [],
  );
};

const byLastEditor = (notebookId: string) => sql`
  FROM notebooks.activity_events a
  WHERE a.notebook_id=${notebookId} AND a.note_id IS NOT NULL AND a.actor_kind <> 'system'
    AND a.action IN ('note.created','note.edited','note.restored')`;

type PageListParams = {
  notebookId: string;
  userId: string;
  /** `true`: only the person's favorites; `false`: none of them; absent: all. */
  favorite: boolean | undefined;
  tag: string | null;
  search: string | null;
  sort: PageListSort;
  direction?: "asc" | "desc";
  offset: number;
  limit: number;
  /** The language of the reader, for the names of the editors. */
  locale?: string;
};
const readPage = async (params: PageListParams) => {
  const names = historyNames(params.locale);
  // Sorted by the names that the list shows, so they are resolved before the page is chosen.
  const sorted =
    params.sort === "editor"
      ? await sql<StoredEditor[]>`SELECT DISTINCT a.actor_kind AS kind, a.actor_id AS id ${byLastEditor(params.notebookId)}`
      : [];
  await names.load(sorted);
  const known = sorted.filter((editor) => names.of(editor).known);
  const query = params.search?.trim().toLowerCase();
  const pattern = query ? `%${escapeLikePattern(query)}%` : null;
  const source =
    params.favorite === true ? sql`notebooks.note_favorites f JOIN notebooks.notes n ON n.id = f.note_id` : sql`notebooks.notes n`;
  const condition = sql`WHERE n.notebook_id = ${params.notebookId}::uuid
    ${params.favorite === true ? sql`AND f.user_id = ${params.userId}::uuid AND f.notebook_id = n.notebook_id` : sql``}
    ${
      params.tag
        ? sql`AND EXISTS (SELECT 1 FROM notebooks.note_tags t WHERE t.note_id = n.id AND t.tag = ${params.tag.toLowerCase()})`
        : sql``
    }
    ${
      params.favorite === false
        ? sql`AND NOT EXISTS (SELECT 1 FROM notebooks.note_favorites nf WHERE nf.note_id = n.id AND nf.user_id = ${params.userId}::uuid)`
        : sql``
    }
    ${pattern ? sql`AND (LOWER(n.title) LIKE ${pattern} OR LOWER(n.content_md) LIKE ${pattern})` : sql``}
  `;
  // Only the requested sort key is computed before LIMIT. Markdown and the contributor list stay on the page.
  const files = sql`(SELECT count(*)::int FROM notebooks.note_attachments ref WHERE ref.note_id = n.id AND ref.notebook_id = ${params.notebookId})`;
  // Group a notebook's references or changes once when sorting across the entire notebook.
  // Looking them up per candidate would also probe the index for every note without an attachment or an edit.
  const sorting =
    params.sort === "attachments"
      ? sql`
    LEFT JOIN (SELECT note_id, count(*)::int AS file_count FROM notebooks.note_attachments
      WHERE notebook_id=${params.notebookId} GROUP BY note_id) files ON files.note_id=n.id`
      : params.sort === "editor"
        ? sql`
    LEFT JOIN (
      SELECT last.note_id, lower(named.name) AS editor_name
      FROM (SELECT DISTINCT ON (a.note_id) a.note_id, a.actor_id ${byLastEditor(params.notebookId)}
        ORDER BY a.note_id, a.last_occurred_at DESC, a.id DESC) last
      JOIN unnest(${toPgUuidArray(known.map(({ id }) => id))}::uuid[], ${toPgTextArray(known.map((editor) => names.of(editor).name))}::text[])
        AS named(id, name) ON named.id = last.actor_id
    ) latest ON latest.note_id=n.id`
        : sql``;
  const sortKey = {
    updated: sql`n.updated_at`,
    created: sql`n.created_at`,
    title: sql`lower(n.title)`,
    attachments: sql`COALESCE(files.file_count,0)`,
    editor: sql`latest.editor_name`,
  }[params.sort];
  const direction = params.direction ?? (params.sort === "title" || params.sort === "editor" ? "asc" : "desc");
  // Only the editor can be absent. Match the timestamp indexes' native null order for the first page.
  const order = sql`sort_key ${direction === "asc" ? sql`ASC` : sql`DESC`} ${params.sort === "editor" ? sql`NULLS LAST` : sql``}, n.title, n.short_id`;
  const rows = await sql<
    {
      short_id: string;
      title: string;
      content_md: string | null;
      created_at: Date;
      updated_at: Date;
      locked_at: Date | null;
      icon: string | null;
      parent_short_id: string | null;
      has_children: boolean;
      tags: string[];
      attachment_count: number;
      editors: unknown;
    }[]
  >`
    WITH page AS MATERIALIZED (
      SELECT n.id, ${sortKey} AS sort_key
      FROM ${source} ${sorting} ${condition}
      ORDER BY ${order}
      LIMIT ${params.limit} OFFSET ${params.offset}
    )
    SELECT n.short_id, n.title, n.content_md, n.created_at, n.updated_at, n.locked_at, n.icon,
      parent.short_id AS parent_short_id,
      EXISTS(SELECT 1 FROM notebooks.notes child WHERE child.parent_id = n.id) AS has_children,
      ${params.sort === "attachments" ? sql`page.sort_key` : files} AS attachment_count,
      ARRAY(SELECT nt.tag FROM notebooks.note_tags nt WHERE nt.note_id = n.id ORDER BY nt.tag) AS tags,
      (
        SELECT COALESCE(json_agg(json_build_object('kind', editor.actor_kind, 'id', editor.actor_id) ORDER BY editor.changed_at DESC), '[]'::json)
        FROM (
          SELECT recent.actor_kind, recent.actor_id, MAX(recent.last_occurred_at) AS changed_at
          FROM (
            SELECT a.actor_kind, a.actor_id, a.last_occurred_at
            FROM notebooks.activity_events a
            WHERE a.note_id = n.id AND a.actor_kind <> 'system'
              AND a.action IN ('note.created', 'note.edited', 'note.restored')
            ORDER BY a.last_occurred_at DESC, a.id DESC
            LIMIT ${EDITOR_EVENTS}
          ) recent
          GROUP BY recent.actor_kind, recent.actor_id
        ) editor
      ) AS editors
    FROM page JOIN notebooks.notes n ON n.id=page.id
    LEFT JOIN notebooks.notes parent ON parent.id = n.parent_id
    ORDER BY ${order}
  `;
  const editors = rows.map((row) => parseEditors(row.editors));
  await names.load(editors.flat());
  const countRows = async () => {
    // A short first or non-empty last page gives the total without a second read.
    if (rows.length < params.limit && (rows.length > 0 || !params.offset)) return params.offset + rows.length;
    const readCount = (db: SQL) => db<{ count: number }[]>`SELECT COUNT(*)::int AS count FROM ${source} ${condition}`;
    // A generic plan assumes every substring is rare, even one in every page. Let PostgreSQL choose a
    // sequential scan or the trigram indexes for this term. The setting must not outlive the count.
    const [count] = pattern
      ? await sql.begin(async (tx) => {
          await tx`SET LOCAL plan_cache_mode = force_custom_plan`;
          return readCount(tx);
        })
      : await readCount(sql);
    return count?.count ?? 0;
  };
  return {
    countRows,
    items: rows.map((row, index) => ({
      shortId: row.short_id,
      title: row.title,
      preview: buildPreview(row.content_md),
      tags: row.tags,
      attachmentCount: row.attachment_count,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      lockedAt: row.locked_at?.toISOString() ?? null,
      icon: row.icon,
      parentId: row.parent_short_id,
      hasChildren: row.has_children,
      editors: editors[index]!.flatMap((editor) => {
        const { name, avatarHash, known } = names.of(editor);
        return known ? [{ ...editor, name, avatarHash }] : [];
      }).slice(0, EDITORS),
    })),
  };
};

export const listPages = async (params: PageListParams): Promise<{ items: PageListEntry[]; total: number }> => {
  const { items, countRows } = await readPage(params);
  return { items, total: await countRows() };
};

/** Scrolling needs one lookahead row, never another count of the full search result. */
export const nextPages = async (params: PageListParams) => {
  const { items } = await readPage({ ...params, limit: params.limit + 1 });
  return { items: items.slice(0, params.limit), hasMore: items.length > params.limit };
};
