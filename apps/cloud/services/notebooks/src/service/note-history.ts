import type { CapabilityCaller } from "@k2b/cloud/capabilities/server";
import { type Authorized, authorizedId } from "@k2b/cloud/server";
import { headHeadings, type LastChange, versionHeadHtml, withNoteHead } from "../frontend/[id]/_components/head/note-head";
import type { renderNotebookBook } from "../lib/book-renderer";
import type { HistoryTarget } from "../lib/history-address";
import { extractHeadingLines, hasOwnContents, isTitled, outlineSections } from "../lib/note-insights";
import type { PresentationMode } from "../lib/presentation-mode";
import { type VersionChanges, versionChanges } from "../lib/version-changes";
import type { NotebookPermissions } from "../permissions";
import * as activity from "./activity";
import { bookLookHtml, drawBookVersions } from "./book";
import * as notes from "./notes";
import { extractTags } from "./tags";
import { lastTyped } from "./yjs-sync";

/** Versions in one page of the list. */
const PAGE = 20;
/** Versions one request draws: the one that is shown and its neighbors. */
export const HISTORY_DRAWN_MAX = 8;
/** What the key of a state begins with that no version holds yet. */
const LIVE = "now";

export type HistoryPerson = notes.NoteVersion["contributors"][number];

/** One line of the history: a saved version, or the note as it is now while its newest words are in no version yet. */
export type HistoryRow = {
  /** The version's id; for the unsaved state one that changes with its words. */
  key: string;
  /** Null for the unsaved state: there is nothing to restore. */
  versionId: string | null;
  /** The key the same words have while no version holds them. */
  state: string;
  /** When the version was saved; for the unsaved state, when its last word was typed. */
  at: string;
  /** The note reads like this now. */
  current: boolean;
  people: HistoryPerson[];
  /** Null for the oldest version, which has none to compare it with. */
  changes: VersionChanges | null;
  /** The oldest version is the note's first one; false when earlier ones are gone. */
  first: boolean;
};

export type HistoryPage = {
  rows: HistoryRow[];
  /** The person may restore a version and make a note of it; a locked note is not restored. */
  write: boolean;
  locked: boolean;
  /** Where the next page begins; null at the end. */
  next: string | null;
  /** The row for the address; `gone` says that it is only the nearest one. */
  shown: { key: string; gone: boolean } | null;
};

/** A version as Book draws it, for the browser to set beside another one. */
export type DrawnVersion = { key: string; html: string };

const liveKey = (text: string) => `${LIVE}-${Bun.hash(text).toString(36)}`;
/** The first version is saved with the note's first words, or a little later by who typed them. */
const FIRST_WITHIN_MS = 10 * 60 * 1000;

/** The note as it reads now, with who typed last and when. The note's own times tell only when it was saved or moved. */
const readCurrent = async (note: notes.Note) => {
  const current = await notes.getCurrentWithContent({ id: note.id });
  if (!current) return null;
  const typed = await lastTyped(note.id);
  const { lastEditedBy: by } = await activity.noteAuthors({ noteId: note.id, typedBy: typed?.by });
  return { text: current.contentMd ?? "", at: typed?.at ?? current.yjsSnapshotAt ?? current.updatedAt, by };
};

type VersionText = Pick<notes.NoteVersionText, "id" | "createdAt" | "contributors" | "contentMd">;

/** The rows of saved versions, newest first; `older` is the version before the last of them. */
export const savedRows = (versions: readonly VersionText[], older: VersionText | undefined, noteCreatedAt: string): HistoryRow[] =>
  versions.map((version, index) => {
    const before = versions[index + 1] ?? older;
    return {
      key: version.id,
      versionId: version.id,
      state: liveKey(version.contentMd),
      at: version.createdAt,
      current: false,
      people: version.contributors,
      changes: before ? versionChanges(before.contentMd, version.contentMd) : null,
      first: !before && Date.parse(version.createdAt) - Date.parse(noteCreatedAt) < FIRST_WITHIN_MS,
    };
  });

/** Marks the newest version as the current one, or puts the note as it is now above it. */
export const addCurrent = (
  rows: HistoryRow[],
  newestText: string | undefined,
  current: { text: string; at: string; by: activity.NoteAuthors["lastEditedBy"] },
): void => {
  const { text, at, by } = current;
  if (rows[0] && newestText === text) {
    rows[0].current = true;
    return;
  }
  const state = liveKey(text);
  rows.unshift({
    key: state,
    versionId: null,
    state,
    at,
    current: true,
    people: by?.id && by.kind !== "system" ? [{ kind: by.kind, id: by.id, displayName: by.displayName, avatarHash: by.avatarHash }] : [],
    changes: newestText === undefined ? null : versionChanges(newestText, text),
    first: newestText === undefined,
  });
};

/**
 * One page of a note's history, newest first. The first page tells what the note reads like now and reaches down to the
 * version that the address names, so a link to an old one opens on it. The caller has checked that the person may read.
 */
export const readHistoryPage = async (params: {
  note: notes.Note;
  write: boolean;
  target?: HistoryTarget;
  after?: string;
}): Promise<HistoryPage | null> => {
  const { note, write, target, after } = params;
  const at = target?.kind === "at" ? Date.parse(target.at) : null;
  // One version more than the page holds: the last row is compared with it.
  const versions = await notes.listVersionTexts({ noteId: note.id, after, limit: PAGE + 1 });
  let end = PAGE;
  while (at !== null && versions.length > end && Date.parse(versions[end - 1]!.createdAt) > at) {
    versions.push(...(await notes.listVersionTexts({ noteId: note.id, after: versions.at(-1)!.cursor, limit: PAGE })));
    end += PAGE;
  }
  const shown = versions.slice(0, end);
  const more = versions.length > end;
  const rows = savedRows(shown, versions[end], note.createdAt);
  if (!after) {
    // Read after the versions: the note may only be newer than they are.
    const current = await readCurrent(note);
    if (!current) return null;
    addCurrent(rows, shown[0]?.contentMd, current);
  }
  return {
    rows,
    write,
    locked: !!note.lockedAt,
    next: more ? shown.at(-1)!.cursor : null,
    shown: target && rows.length > 0 ? rowFor(rows, target) : null,
  };
};

/** The row an address means, or the nearest version in time: a time never leads to words that no version holds. */
export const rowFor = (rows: readonly HistoryRow[], target: HistoryTarget): { key: string; gone: boolean } => {
  if (target.kind !== "at") return { key: rows[0]!.key, gone: target.kind === "unknown" };
  const asked = Date.parse(target.at);
  const distance = (row: HistoryRow) => Math.abs(Date.parse(row.at) - asked);
  const saved = rows.filter(({ versionId }) => versionId !== null);
  const nearest = (saved.length > 0 ? saved : rows).reduce((best, row) => (distance(row) < distance(best) ? row : best));
  return { key: nearest.key, gone: distance(nearest) > 0 };
};

type VersionState = { text: string; at: string; by: LastChange["by"]; current: boolean };

/** Book's page of one version: the note's symbol and cover of today, the version's text, and what stands under its title. */
export const versionHtml = (
  state: VersionState,
  document: ReturnType<typeof renderNotebookBook>,
  options: {
    look: Pick<notes.Note, "icon" | "cover">;
    notebookShortId: string;
    mode: PresentationMode;
    now: string;
    timeZone: string;
    locale: string;
  },
): string => {
  const { look, notebookShortId, mode, now, timeZone, locale } = options;
  const lines = extractHeadingLines(state.text);
  const places = new Map(document.headings.map(({ id, line }) => [line, id]));
  const items = outlineSections(state.text, lines, document.parts.tasks).flatMap((item, at) => {
    const anchor = places.get(lines[at]!.line);
    return anchor === undefined ? [] : { ...item, anchor };
  });
  const head = versionHeadHtml(
    {
      change: { by: state.by, at: state.at },
      current: state.current,
      tags: extractTags(state.text),
      headings: headHeadings(items, null),
      ownContents: hasOwnContents(state.text),
    },
    { now, timeZone, locale, notebookId: notebookShortId, presentationMode: mode },
  );
  // The note lies below its history with the same headings; an id belongs to one place of a page.
  const html = document.html.replace(/<(h[1-6]|div class="md-block-handle") id="/g, '<$1 data-place="');
  return withNoteHead(bookLookHtml(look, notebookShortId) + html, head, isTitled(state.text));
};

export type HistoryDrawing = {
  note: notes.Note;
  notebookShortId: string;
  userId: string;
  locale: string;
  timeZone: string;
  now: string;
  /** The view the note is open in, which the links of a version keep. */
  mode: PresentationMode;
  bypassAccess?: boolean;
  geoCaller?: CapabilityCaller;
};

/**
 * Draws versions of a note for this reader, as Book draws the note itself, each with the line under its title. The note
 * keeps the symbol and the cover of today. A version that is gone is left out; `now` is the note's text at this moment.
 */
export const drawHistory = async (
  proof: Authorized<NotebookPermissions["rule"], "read">,
  rule: NotebookPermissions["rule"],
  { note, mode, timeZone, now, ...params }: HistoryDrawing & { keys: readonly string[] },
): Promise<DrawnVersion[]> => {
  if (note.notebookId !== authorizedId(proof, rule, "read")) return [];
  const keys = params.keys.slice(0, HISTORY_DRAWN_MAX);
  const [saved, newest, current] = await Promise.all([
    notes.listVersionTexts({ noteId: note.id, versionIds: keys, limit: HISTORY_DRAWN_MAX }),
    notes.listVersionTexts({ noteId: note.id, limit: 1 }),
    readCurrent(note),
  ]);
  if (!current) return [];
  const states: (VersionState & { key: string })[] = saved.map((version) => ({
    key: version.id,
    text: version.contentMd,
    at: version.createdAt,
    by: version.contributors[0] ?? null,
    current: version.id === newest[0]?.id && version.contentMd === current.text,
  }));
  if (keys.some((key) => key.startsWith(LIVE))) states.push({ key: liveKey(current.text), ...current, current: true });
  const documents = await drawBookVersions(proof, rule, {
    ...params,
    noteId: note.id,
    noteShortId: note.shortId,
    linkMode: mode,
    texts: states.map(({ text }) => text),
  });
  return states.map((state, index) => ({
    key: state.key,
    html: versionHtml(state, documents[index]!, {
      look: note,
      notebookShortId: params.notebookShortId,
      mode,
      now,
      timeZone,
      locale: params.locale,
    }),
  }));
};

/** What the page needs to open the history at one of its versions. */
export type HistoryView = HistoryPage & { drawn: DrawnVersion | null };

/** The first page of the history with the version that the address names, drawn. */
export const loadHistoryView = async (
  proof: Authorized<NotebookPermissions["rule"], "read">,
  rule: NotebookPermissions["rule"],
  params: HistoryDrawing & { target: HistoryTarget; write: boolean },
): Promise<HistoryView | null> => {
  const page = await readHistoryPage(params);
  if (!page?.shown) return page && { ...page, drawn: null };
  const [drawn = null] = await drawHistory(proof, rule, { ...params, keys: [page.shown.key] });
  return { ...page, drawn };
};
