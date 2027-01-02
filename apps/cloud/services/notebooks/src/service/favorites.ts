import { sql } from "@k2b/cloud";
import type { MutationResult } from "@k2b/cloud/contracts";
import { liveNotes } from "./live-notes";
import { noteFavoriteChanged, workspaceTransaction } from "./workspace-events";

export type FavoriteNoteId = {
  noteId: string;
  createdAt: string;
};

export const listIds = async (params: { notebookId: string; userId: string; shortIds?: string[] }): Promise<FavoriteNoteId[]> => {
  if (params.shortIds?.length === 0) return [];
  const rows = await sql<{ note_id: string; created_at: Date }[]>`
    SELECT n.short_id AS note_id, f.created_at
    FROM notebooks.note_favorites f
    JOIN ${liveNotes()} n ON n.id = f.note_id
    WHERE f.notebook_id = ${params.notebookId}::uuid
      AND f.user_id = ${params.userId}::uuid
    ${params.shortIds ? sql`AND n.short_id = ANY(${sql.array(params.shortIds, "TEXT")})` : sql``}
    ORDER BY f.created_at DESC
  `;
  return rows.map((row) => ({ noteId: row.note_id, createdAt: row.created_at.toISOString() }));
};

export const isFavorite = async (params: { noteId: string; userId: string }): Promise<boolean> => {
  const [row] = await sql<{ exists: boolean }[]>`
    SELECT EXISTS (
      SELECT 1
      FROM notebooks.note_favorites f
      JOIN ${liveNotes()} n ON n.id = f.note_id
      WHERE f.note_id = ${params.noteId}::uuid
        AND f.user_id = ${params.userId}::uuid
    ) AS exists
  `;
  return row?.exists ?? false;
};

export const setFavorite = async (params: {
  notebookId: string;
  noteId: string;
  userId: string;
  favorite: boolean;
}): Promise<MutationResult<{ favorite: boolean }>> => {
  await workspaceTransaction(async (tx) => {
    if (params.favorite) {
      await tx`
      INSERT INTO notebooks.note_favorites (user_id, notebook_id, note_id)
      VALUES (${params.userId}::uuid, ${params.notebookId}::uuid, ${params.noteId}::uuid)
      ON CONFLICT (user_id, note_id) DO NOTHING
    `;
    } else {
      await tx`
      DELETE FROM notebooks.note_favorites
      WHERE user_id = ${params.userId}::uuid
        AND note_id = ${params.noteId}::uuid
    `;
    }

    await noteFavoriteChanged(params, tx);
  });
  return { ok: true, data: { favorite: params.favorite } };
};
