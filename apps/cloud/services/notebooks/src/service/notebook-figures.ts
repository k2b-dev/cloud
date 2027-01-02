import { sql } from "@k2b/cloud";
import { liveAttachment } from "./live-notes";

/**
 * The key figures of one notebook's attachments for the head of the attachments page, in one bounded statement: the
 * days are a fixed window, never the whole history. Call only after the caller has authorized access to the notebook.
 */

/** The window of the per-day series, in days (today included). */
export const FIGURE_DAYS = 30;

export type AttachmentFigures = {
  /** Uploads per day, oldest first; the last one is today in the given time zone. */
  days: number[];
  /** All attachments of the notebook and their bytes together. */
  count: number;
  bytes: number;
  /** Uploads in the window. */
  added: number;
};

export const attachmentFigures = async (params: { notebookId: string; timeZone: string; now: Date }): Promise<AttachmentFigures> => {
  const [row] = await sql<{ days: ArrayLike<number>; count: number; bytes: string | number | null; added: number }[]>`
    WITH window_days AS (
      SELECT ((${params.now}::timestamptz AT TIME ZONE ${params.timeZone})::date - ${FIGURE_DAYS - 1}::int) AS first_day
    ), since AS (
      SELECT (first_day::timestamp AT TIME ZONE ${params.timeZone}) AS at, first_day FROM window_days
    ), files AS (
      SELECT a.size_bytes, (a.created_at AT TIME ZONE ${params.timeZone})::date AS day, a.created_at >= since.at AND a.created_at <= ${params.now}::timestamptz AS recent
      FROM notebooks.attachments a, since
      WHERE a.notebook_id = ${params.notebookId}::uuid AND ${liveAttachment()}
    )
    SELECT
      ARRAY(
        SELECT COUNT(files.day)::int
        FROM since CROSS JOIN generate_series(0, ${FIGURE_DAYS - 1}::int) AS offset_days
        LEFT JOIN files ON files.recent AND files.day = since.first_day + offset_days
        GROUP BY offset_days
        ORDER BY offset_days
      ) AS days,
      (SELECT COUNT(*)::int FROM files) AS count,
      (SELECT COALESCE(SUM(files.size_bytes), 0) FROM files) AS bytes,
      (SELECT COUNT(*)::int FROM files WHERE files.recent) AS added
  `;
  if (!row) throw new Error("Attachment figures returned no row");
  return { days: Array.from(row.days, Number), count: row.count, bytes: Number(row.bytes ?? 0), added: row.added };
};
