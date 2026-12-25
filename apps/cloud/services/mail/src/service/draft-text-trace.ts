import type { sql } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import { applySharedTextEvent, type SharedTextSyncEvent, type SharedTextUpdateSource } from "@k2b/cloud/shared-text";
import * as Y from "yjs";
import { z } from "zod";
import { DRAFT_BODY } from "../lib/draft-document";
import { onDraftDocumentCommit, replayDraftDocument } from "./draft-document-log";

/** The log that a draft's saves already write to; `logs.retention_days` decides how long its entries stay. */
const log = logger("mail:draft-snapshots");
/** Enough for a save after the longest pause between two saves; each change that emptied the text stays beyond it. */
const MAX_CHANGES = 40;
const READ_TIMEOUT_MS = 5_000;

type Person = { kind: string; id: string | null };
/** Successive updates from one place. Lengths only: neither text nor anything computed from it may enter this. */
export type DraftTextChange = {
  /** `server`: no browser sent it. `unknown`: a tab from before browsers named their source. */
  source: SharedTextUpdateSource | "server" | "unknown";
  /** Whether the person who started the draft made the change, or someone else. */
  by: "author" | "other" | "system";
  actorId: string | null;
  /** The tab's connection to the live document; it changes with every reconnect. */
  connectionId: string | null;
  firstAt: string;
  lastAt: string;
  updates: number;
  inserted: number;
  deleted: number;
  before: number;
  after: number;
  /** The text held something before this one update and nothing after it. */
  emptied: boolean;
};
type RetainedEvent = { cursor: string; publishedAt: Date; data: SharedTextSyncEvent };

const connection = z.uuid();
/** Table actions, revisions and API writes are published by the server; only a live connection has a UUID of its own. */
const fromBrowser = (event: SharedTextSyncEvent) => !event.actionId && connection.safeParse(event.originPeerId).success;
const authorship = (author: Person, actor: Person | undefined): DraftTextChange["by"] =>
  !actor?.id ? "system" : actor.kind === author.kind && actor.id === author.id ? "author" : "other";

/** What each retained update did to the length of the text since the stored state. */
export const readDraftTextChanges = async (input: {
  draftId: string;
  state: Uint8Array;
  generation: string;
  author: Person;
  events: AsyncIterable<RetainedEvent>;
}): Promise<DraftTextChange[]> => {
  const doc = new Y.Doc();
  const changes: DraftTextChange[] = [];
  try {
    Y.applyUpdate(doc, input.state);
    const text = doc.getText(DRAFT_BODY);
    const isBlank = () => text.toString().trim() === "";
    let blank = isBlank();
    let inserted = 0;
    let deleted = 0;
    text.observe((event) => {
      for (const part of event.delta) {
        inserted += typeof part.insert === "string" ? part.insert.length : 0;
        deleted += part.delete ?? 0;
      }
    });
    for await (const event of input.events) {
      inserted = 0;
      deleted = 0;
      const before = text.length;
      if (!applySharedTextEvent(doc, event, input.draftId, input.generation) || inserted + deleted === 0) continue;
      const { actor } = event.data;
      const wasBlank = blank;
      // Only a deletion can empty a text, so typing in a long one never reads it whole.
      if (wasBlank || deleted > 0) blank = isBlank();
      const at = event.publishedAt.toISOString();
      const change: DraftTextChange = {
        source: event.data.source ?? (fromBrowser(event.data) ? "unknown" : "server"),
        by: authorship(input.author, actor),
        actorId: actor?.id ?? null,
        connectionId: fromBrowser(event.data) ? event.data.originPeerId : null,
        firstAt: at,
        lastAt: at,
        updates: 1,
        inserted,
        deleted,
        before,
        after: text.length,
        emptied: !wasBlank && blank,
      };
      const last = changes.at(-1);
      const together =
        last &&
        !last.emptied &&
        !change.emptied &&
        last.source === change.source &&
        last.actorId === change.actorId &&
        last.connectionId === change.connectionId;
      if (!together) changes.push(change);
      else
        Object.assign(last, {
          lastAt: at,
          updates: last.updates + 1,
          inserted: last.inserted + inserted,
          deleted: last.deleted + deleted,
          after: change.after,
        });
    }
    return changes;
  } finally {
    doc.destroy();
  }
};

type Entry = { draftId: string; generation: string; revision: number; before: number; after: number; changes: DraftTextChange[] };
const write = ({ changes, ...entry }: Entry) => {
  const latest = changes.slice(-MAX_CHANGES);
  const emptied = changes.filter((change) => change.emptied);
  const kept = [...emptied.filter((change) => !latest.includes(change)).slice(-MAX_CHANGES), ...latest];
  log.info(emptied.length > 0 ? "Draft text emptied" : "Draft text changed", {
    ...entry,
    changes: kept,
    ...(kept.length < changes.length ? { omitted: changes.length - kept.length } : {}),
  });
};

/**
 * Call inside the transaction that saves a shared draft, while its coverage lock still keeps the updates from being
 * pruned. The entry names where each change of the text since the last save came from; a failure never fails the save.
 */
export const traceDraftText = async (
  db: typeof sql,
  draft: {
    draftId: string;
    /** The draft as it was stored before this save. */
    state: Uint8Array;
    cursor: string | null;
    docSeq: string | number | null;
    generation: string;
    author: Person;
  },
  saved: { cursor: string; revision: number },
): Promise<void> => {
  const { draftId, generation } = draft;
  try {
    const changes = await readDraftTextChanges({
      ...draft,
      events: replayDraftDocument({
        draftId,
        after: draft.cursor,
        docSeq: draft.docSeq,
        historyComplete: true,
        until: saved.cursor,
        signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      }),
    });
    const [first] = changes;
    const last = changes.at(-1);
    if (!first || !last) return;
    const entry = { draftId, generation, revision: saved.revision, before: first.before, after: last.after, changes };
    onDraftDocumentCommit(db, () => write(entry));
  } catch (error) {
    // The name only: a message may quote what could not be read.
    log.warn("Draft text changes could not be read", {
      draftId,
      revision: saved.revision,
      reason: error instanceof Error ? error.name : "unknown",
    });
  }
};

type StoredText = { body: string; revision: string | number; generation: string; author: Person; editor: Person };
const storedText = async (db: typeof sql, draftId: string): Promise<StoredText | null> => {
  const [row] = await db<
    {
      body: string;
      revision: string | number;
      generation: string;
      author_kind: string;
      author_id: string | null;
      last_editor_kind: string;
      last_editor_id: string | null;
    }[]
  >`SELECT body_markdown AS body, revision, doc_generation::text AS generation, author_kind, author_id, last_editor_kind, last_editor_id
    FROM mail.drafts WHERE id = ${draftId}::uuid`;
  return row
    ? {
        ...row,
        author: { kind: row.author_kind, id: row.author_id },
        editor: { kind: row.last_editor_kind, id: row.last_editor_id },
      }
    : null;
};

/** A replacement, such as a changed copy at the mail provider, writes the whole text anew without a retained update. */
export const traceDraftTextReplacement = async (db: typeof sql, draftId: string) => {
  const old = await storedText(db, draftId);
  return async () => {
    const next = await storedText(db, draftId);
    if (!old || !next || old.body === next.body) return;
    const at = new Date().toISOString();
    const change: DraftTextChange = {
      source: "server",
      by: authorship(next.author, next.editor),
      actorId: next.editor.id,
      connectionId: null,
      firstAt: at,
      lastAt: at,
      updates: 1,
      inserted: next.body.length,
      deleted: old.body.length,
      before: old.body.length,
      after: next.body.length,
      emptied: old.body.trim() !== "" && next.body.trim() === "",
    };
    const entry = {
      draftId,
      generation: next.generation,
      revision: Number(next.revision),
      before: change.before,
      after: change.after,
      changes: [change],
    };
    onDraftDocumentCommit(db, () => write(entry));
  };
};
