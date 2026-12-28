import { sql, storage } from "@k2b/cloud";
import { coreSettings, logger, type ObjectStoreFile } from "@k2b/cloud/services";
import { withNetworkDeadline } from "@k2b/cloud/services/network-transport";

const log = logger("files:contents");

/** A batch is deleted at the same time. It is small, because everything in it counts as tried before the first deletion. */
const DELETION_BATCH = 8;
const DELETION_BATCHES_PER_RUN = 125;
const RETRY_MINUTES = [1, 5, 30, 120, 720];

/**
 * How long object storage may take for one request that brings a piece of a content, or an answer to a question or a
 * deletion. Well below the 240 seconds a request may take (`patiently`), so the person gets a message. It says nothing about
 * how long a person may take for what they get.
 */
export const ANSWER_MS = 30_000;
/**
 * How much of a content one request brings, and how many of these pieces come while the reader takes the one before. A
 * download asks for no more than that ahead of its reader, because it holds it in memory. With one piece ahead, a fast
 * reader waits for object storage; more than three were no faster.
 */
export const PIECE_BYTES = 1024 ** 2;
export const PIECES_AHEAD = 3;
export const noAnswer = () => new DOMException("Object storage did not answer in time.", "TimeoutError");

type StoreOf<Operation extends keyof ObjectStoreFile> = { file(key: string): Pick<ObjectStoreFile, Operation>; answerMs?: number };
/**
 * Where contents are: this application's private area of the object storage. Tests put a broken one in its place, and wait
 * less for it (`answerMs`).
 */
export type ContentStore = StoreOf<"write" | "stat" | "stream" | "delete">;
export const contentStore: ContentStore = storage;
export const contentKey = (contentId: string) => `contents/${contentId}`;

/**
 * Writes down that a content is about to arrive, before its first byte does. If the process ends anywhere after that,
 * the content is deleted a day later. Storing the version takes the note back in the same transaction (`claimContent`).
 * An upload may take longer than a day. Then a deletion finds nothing yet and removes the note, so every upload that ends
 * without a version writes a new one (`upload`). That day also covers a request that object storage finishes late.
 */
export const announceContent = async (contentId: string): Promise<void> => {
  await sql`INSERT INTO files.content_deletions (content_id, due_at) VALUES (${contentId}::uuid, now() + interval '1 day')`;
};

/**
 * The part of a statement that takes the note back, with one row when the content is safe to use. There is none when a
 * deletion has begun, however it ended: `beginDeletions` commits the attempt before object storage hears of it.
 */
export const claimContent = (contentId: string) =>
  sql`DELETE FROM files.content_deletions WHERE content_id = ${contentId}::uuid AND attempts = 0 RETURNING content_id`;

/**
 * Gives every content that lost a version since the last run its date. The operator's delay counts from the moment the
 * version went, so a database restored from a backup of that age still finds its contents. The setting is never less than
 * a day, so a download that began before the version went still gets the rest. Later changes of it leave the date as it is.
 */
const setDates = async (): Promise<void> => {
  const days = await coreSettings.get<number>("storage.deleted_object_retention_days");
  await sql`UPDATE files.content_deletions SET due_at = queued_at + make_interval(days => ${days}::int) WHERE due_at IS NULL`;
};

type Note = { id: string; content_id: string };
const idsOf = (notes: Note[]) =>
  sql.array(
    notes.map((note) => note.id),
    "text",
  );
const removeNotes = (db: typeof sql, notes: Note[]) => db`DELETE FROM files.content_deletions WHERE id = ANY(${idsOf(notes)}::bigint[])`;

/**
 * Takes the next notes that are due. Those whose content a version uses, or a later note keeps longer, are removed. The
 * others get their attempt and the date of the next one. When this is committed, `claimContent` no longer takes them, so
 * no version can come to use a content that is about to go, also when the run dies before it can say how it ended.
 *
 * A copy that adds a version to a content at the same moment holds the version it copies until it is stored
 * (`copyEntry`). So the one statement below, which sees one state, always finds the old version, the new one, or both.
 */
const beginDeletions = () =>
  sql.begin(async (tx) => {
    const rows = await tx<Note[]>`
      SELECT id::text, content_id FROM files.content_deletions WHERE due_at <= now()
      ORDER BY due_at, id LIMIT ${DELETION_BATCH} FOR UPDATE SKIP LOCKED`;
    if (rows.length === 0) return { taken: 0, kept: 0, begun: [] };
    const ids = [...new Set(rows.map((row) => row.content_id))];
    const used = new Set(
      (
        await tx<{ content_id: string }[]>`
          SELECT content_id FROM files.versions WHERE content_id = ANY(${sql.array(ids, "uuid")}::uuid[])
          UNION
          SELECT content_id FROM files.content_deletions
          WHERE content_id = ANY(${sql.array(ids, "uuid")}::uuid[]) AND (due_at IS NULL OR due_at > now())`
      ).map((row) => row.content_id),
    );
    const begun = rows.filter((row) => !used.has(row.content_id));
    await removeNotes(
      tx,
      rows.filter((row) => used.has(row.content_id)),
    );
    await tx`
      UPDATE files.content_deletions SET attempts = attempts + 1, last_error = NULL, due_at = now() + make_interval(
        mins => (${sql.array(RETRY_MINUTES.map(String), "text")}::int[])[LEAST(attempts + 1, ${RETRY_MINUTES.length}::int)])
      WHERE id = ANY(${idsOf(begun)}::bigint[])`;
    return { taken: rows.length, kept: used.size, begun };
  });

/**
 * Deletes the contents that are due, that no version uses, and that no later row keeps longer, in bounded batches. Each
 * version that goes adds its own row and with it a later date: a backup from before the last one went needs the content
 * for the full delay after that. A deletion that fails, or whose end nobody wrote down, is tried again, each time later.
 * No transaction is open while object storage works.
 */
export const sweepContents = async (
  input: { signal: AbortSignal; heartbeat?: () => Promise<unknown> },
  contents: StoreOf<"delete"> = contentStore,
) => {
  let deleted = 0;
  let kept = 0;
  let failed = 0;
  if (!input.signal.aborted) await setDates();
  // After an abort, the contents that were not begun stay queued as they were and are due again in the next run.
  for (let batch = 0; batch < DELETION_BATCHES_PER_RUN && !input.signal.aborted; batch++) {
    await input.heartbeat?.();
    const { taken, kept: used, begun } = await beginDeletions();
    kept += used;
    const gone: Note[] = [];
    const errors: { notes: Note[]; error: string }[] = [];
    await Promise.all(
      [...Map.groupBy(begun, (note) => note.content_id)].map(async ([id, notes]) => {
        try {
          await withNetworkDeadline(contents.answerMs ?? ANSWER_MS, undefined, noAnswer(), (signal) =>
            contents.file(contentKey(id)).delete({ signal }),
          );
          gone.push(...notes);
          deleted++;
        } catch (error) {
          errors.push({ notes, error: error instanceof Error ? error.name : "delete_failed" });
          failed++;
        }
      }),
    );
    await removeNotes(sql, gone);
    for (const { notes, error } of errors)
      await sql`UPDATE files.content_deletions SET last_error = ${error} WHERE id = ANY(${idsOf(notes)}::bigint[])`;
    if (taken < DELETION_BATCH) break;
  }
  if (failed > 0) log.error("Deleting contents from object storage failed; a later run tries them again", { failed });
  return { deleted, kept, failed };
};
