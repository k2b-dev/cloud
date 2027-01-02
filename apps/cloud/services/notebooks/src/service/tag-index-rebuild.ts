/**
 * Builds `note_tags` anew once after the rule for tags changed.
 *
 * A checkpointed pump walks all notes in the background, one short transaction
 * per note. It survives restarts: another start goes on where the last one
 * broke off, and a completed run is not repeated. Until a note has its turn it
 * keeps the rows it has, and every save writes the new ones. The text of a note
 * is only read.
 */
import { lazySync, sql } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import type { PumpConfig, Worker } from "@k2b/sync";
import { allNoteTags } from "../lib/note-properties";
import { referenceProperties } from "./property-references";
import { reindexTags } from "./tags";

const log = logger("notebooks:tag-index");

/** Names the rule the index follows. A new rule for tags needs a new name here. */
export const TAG_INDEX_RULE = "tags-2";

const YEAR_MS = 365 * 86_400_000;

type Item = { key: string };

const sameTags = (stored: readonly string[], found: readonly string[]) =>
  stored.length === found.length && found.every((tag) => stored.includes(tag));

/** Brings the rows of one note in line with its text. Says whether it had to write. */
export const rebuildNoteTags = (noteId: string): Promise<boolean> =>
  sql.begin(async (tx) => {
    // A save takes the same row first, so neither overwrites the other's tags.
    const [note] = await tx<{ notebook_id: string; content_md: string | null }[]>`
      SELECT notebook_id, content_md FROM notebooks.notes WHERE id = ${noteId}::uuid FOR UPDATE
    `;
    if (!note) return false;
    const properties = await referenceProperties(note.notebook_id, note.content_md, tx);
    const stored = await tx<{ tag: string }[]>`SELECT tag FROM notebooks.note_tags WHERE note_id = ${noteId}::uuid`;
    if (
      sameTags(
        stored.map((row) => row.tag),
        allNoteTags(note.content_md, properties),
      )
    )
      return false;
    await reindexTags({ noteId, notebookId: note.notebook_id, contentMd: note.content_md, properties }, tx);
    return true;
  });

export const tagIndexPumpConfig: PumpConfig<null, string, Item> = {
  id: "notebooks:tag-index",
  batchSize: 50,
  dispatchConcurrency: 1,
  retention: { terminalMs: 10 * YEAR_MS },
  pull: async ({ cursor, limit }) => {
    const notes = await sql<{ id: string }[]>`
      SELECT id FROM notebooks.notes WHERE ${cursor ? sql`id > ${cursor}::uuid` : sql`true`}
      ORDER BY id LIMIT ${limit}
    `;
    return { items: notes.map(({ id }) => ({ key: id })), nextCursor: notes.length === limit ? notes.at(-1)!.id : null };
  },
  dispatch: async ({ item }) => {
    try {
      await rebuildNoteTags(item.key);
    } catch (error) {
      log.warn("Failed to rebuild the tags of a note", { noteId: item.key, error });
      throw error;
    }
  },
};

export const tagIndexPump = lazySync((sync) => sync.pump(tagIndexPumpConfig));

let running: Promise<Worker | undefined> | undefined;

const run = async (): Promise<Worker | undefined> => {
  try {
    const state = await tagIndexPump().get({ key: TAG_INDEX_RULE });
    if (state?.status === "completed") return undefined;
    const worker = await tagIndexPump().process();
    await tagIndexPump().start({ key: TAG_INDEX_RULE, input: null });
    return worker;
  } catch (error) {
    // The regular reindex reaches the same rows, and the next start tries again.
    log.error("Failed to start the rebuild of the tag index", { error });
    return undefined;
  }
};

export const tagIndexRebuild = {
  /** Returns at once; the work happens in the background. */
  start: (): void => {
    running ??= run();
  },
  stop: async (): Promise<void> => {
    const worker = await running;
    running = undefined;
    // One run covers all notes, so it does not end by itself: break it off after the note it is at.
    await worker?.drain({ timeoutMs: 1 });
  },
};
