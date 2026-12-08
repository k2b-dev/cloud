import { sql } from "@k2b/cloud";
import { escapeLikePattern } from "@k2b/cloud/services";
import { buildPreview } from "./tags";

/**
 * The notebook's pages as one list a person filters: all of them, their favorites, the ones with a tag, and a search in
 * titles and text. It replaces the tag page (`/tags/:tag`). Two statements per page, as the tag page had: the page of
 * rows (with each page's tags and its latest editors from its last changes) and its count. Favorites and tags start from
 * their own indexed rows, so a filter costs its matches.
 */

export type PageListSort = "updated" | "created" | "title";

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

const parseEditors = (value: unknown): PageEditor[] => {
  const list = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry: { kind?: unknown; id?: unknown; name?: unknown; avatarHash?: unknown }) =>
    (entry.kind === "user" || entry.kind === "service_account") && typeof entry.id === "string" && typeof entry.name === "string"
      ? [{ kind: entry.kind, id: entry.id, name: entry.name, avatarHash: typeof entry.avatarHash === "string" ? entry.avatarHash : null }]
      : [],
  );
};

const ORDER: Record<PageListSort, string> = {
  updated: "n.updated_at DESC, n.title, n.short_id",
  created: "n.created_at DESC, n.title, n.short_id",
  title: "lower(n.title), n.short_id",
};

export const listPages = async (params: {
  notebookId: string;
  userId: string;
  /** `true`: only the person's favorites; `false`: none of them; absent: all. */
  favorite: boolean | undefined;
  tag: string | null;
  search: string | null;
  sort: PageListSort;
  offset: number;
  limit: number;
}): Promise<{ items: PageListEntry[]; total: number }> => {
  const query = params.search?.trim().toLowerCase();
  const pattern = query ? `%${escapeLikePattern(query)}%` : null;
  const source =
    params.favorite === true
      ? sql`notebooks.note_favorites f JOIN notebooks.notes n ON n.id = f.note_id
        WHERE f.user_id = ${params.userId}::uuid AND f.notebook_id = ${params.notebookId}::uuid`
      : sql`notebooks.notes n WHERE n.notebook_id = ${params.notebookId}::uuid`;
  const condition = sql`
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
  const order = sql.unsafe(ORDER[params.sort]);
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
      editors: unknown;
    }[]
  >`
    WITH page AS MATERIALIZED (
      SELECT n.id, n.short_id, n.parent_id, n.title, n.content_md, n.created_at, n.updated_at, n.locked_at, n.icon
      FROM ${source} ${condition}
      ORDER BY ${order}
      LIMIT ${params.limit} OFFSET ${params.offset}
    )
    SELECT n.short_id, n.title, n.content_md, n.created_at, n.updated_at, n.locked_at, n.icon,
      parent.short_id AS parent_short_id,
      EXISTS(SELECT 1 FROM notebooks.notes child WHERE child.parent_id = n.id) AS has_children,
      ARRAY(SELECT nt.tag FROM notebooks.note_tags nt WHERE nt.note_id = n.id ORDER BY nt.tag) AS tags,
      (
        SELECT COALESCE(json_agg(json_build_object(
          'kind', editor.actor_kind, 'id', editor.actor_id, 'name', editor.name, 'avatarHash', editor.avatar_hash
        ) ORDER BY editor.changed_at DESC), '[]'::json)
        FROM (
          SELECT recent.actor_kind, recent.actor_id, MAX(recent.last_occurred_at) AS changed_at,
            COALESCE(NULLIF(actor_user.display_name, ''), actor_user.uid, actor_service.name) AS name,
            actor_user.avatar_hash
          FROM (
            SELECT a.actor_kind, a.actor_id, a.last_occurred_at
            FROM notebooks.activity_events a
            WHERE a.note_id = n.id AND a.actor_kind <> 'system'
              AND a.action IN ('note.created', 'note.edited', 'note.restored')
            ORDER BY a.last_occurred_at DESC, a.id DESC
            LIMIT ${EDITOR_EVENTS}
          ) recent
          LEFT JOIN auth.users actor_user ON recent.actor_kind = 'user' AND actor_user.id = recent.actor_id
          LEFT JOIN auth.service_accounts actor_service
            ON recent.actor_kind = 'service_account' AND actor_service.id = recent.actor_id
          GROUP BY recent.actor_kind, recent.actor_id, actor_user.display_name, actor_user.uid, actor_service.name, actor_user.avatar_hash
          ORDER BY changed_at DESC
          LIMIT ${EDITORS}
        ) editor
        WHERE editor.name IS NOT NULL
      ) AS editors
    FROM page n
    LEFT JOIN notebooks.notes parent ON parent.id = n.parent_id
    ORDER BY ${order}
  `;
  const [count] = await sql<{ count: number }[]>`SELECT COUNT(*)::int AS count FROM ${source} ${condition}`;
  return {
    total: count?.count ?? 0,
    items: rows.map((row) => ({
      shortId: row.short_id,
      title: row.title,
      preview: buildPreview(row.content_md),
      tags: row.tags,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      lockedAt: row.locked_at?.toISOString() ?? null,
      icon: row.icon,
      parentId: row.parent_short_id,
      hasChildren: row.has_children,
      editors: parseEditors(row.editors),
    })),
  };
};
