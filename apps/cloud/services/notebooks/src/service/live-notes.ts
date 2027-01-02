import { sql } from "@k2b/cloud";
import { TRASH_DAYS } from "../lib/trash";

/**
 * The notes of every notebook without those in the trash. Every reader of notes starts here: write
 * `FROM ${liveNotes()} n` where you would write `FROM notebooks.notes n`. PostgreSQL merges the subquery into the
 * statement, so its indexes, joins and row locks work as on the table. `live-notes.guard.test.ts` names the few places
 * that read the table itself, and why.
 */
export const liveNotes = () => sql`(SELECT * FROM notebooks.notes WHERE trashed_at IS NULL)`;

/** The database's clock decides, so two servers agree on what has expired. Tests pass a fixed time. */
export const clock = (now?: Date) => (now ? sql`${now}::timestamptz` : sql`now()`);
export const expiry = (now?: Date) => sql`(${clock(now)} - ${TRASH_DAYS} * interval '1 day')`;
/** A note (alias `n`) in the trash and not expired: an expired note is gone for people, also before the next purge. */
export const inTrash = (now?: Date) => sql`n.trashed_at > ${expiry(now)}`;

const usedByNotes = (trashed: boolean) => {
  const state = trashed ? sql`user_note.trashed_at IS NOT NULL` : sql`user_note.trashed_at IS NULL`;
  return sql`(EXISTS (
      SELECT 1 FROM notebooks.note_attachments used JOIN notebooks.notes user_note ON user_note.id = used.note_id
      WHERE used.attachment_id = a.id AND ${state}
    ) OR EXISTS (
      SELECT 1 FROM notebooks.notes user_note
      WHERE user_note.notebook_id = a.notebook_id AND user_note.cover_kind = 'image' AND user_note.cover_value = a.short_id AND ${state}
    ))`;
};

/**
 * Whether a file (alias `a`) is outside the trash. A file goes to the trash with the last note that shows it, in its
 * text or as its cover. A file that no note ever used stays in the list.
 */
export const liveAttachment = () => sql`(NOT ${usedByNotes(true)} OR ${usedByNotes(false)})`;
