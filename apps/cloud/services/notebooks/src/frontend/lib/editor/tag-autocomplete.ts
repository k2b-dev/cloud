/**
 * The list of tags behind a typed "#". It opens with the "#", follows every letter and closes with the tag: a space, a
 * sign that belongs to no tag, and a heading (`# `) end it. It stays closed in code and in links.
 *
 * The tags come from the notebook (`/api/notebooks/:id/tags`) and from the text itself, so a tag written a moment ago is
 * offered before the notebook knows it. The notebook is asked ahead and at most every 45 s; until an answer is there, the
 * last one counts.
 */
import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
  pickedCompletion,
  startCompletion,
} from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tagsHiddenAt, tagsIn } from "@k2b/editor/markdown/lib/note-tags";
import { isTagName, isTagStart, normalizeTag, tagMayStart } from "@k2b/editor/markdown/lib/tags";
import { apiClient } from "@/api/client";
import { tagRowClass } from "../../../lib/tag-label";
import { notebookWorkspaceMessages } from "../../[id]/messages";
import { createNotebookFetchCache } from "./_lib/notebook-fetch-cache";

type TagSummary = { tag: string; count: number };
type CachedTags = { tags: TagSummary[] };

const EMPTY_CACHED: CachedTags = { tags: [] };
/** Marks the choices that are drawn as tags. */
const TAG_OPTION = "tag";
/** More choices than anybody reads; another letter finds the rest. */
const SHOWN = 50;

const tagCache = createNotebookFetchCache<CachedTags>(
  async (notebookId) => {
    const res = await apiClient[":id"].tags.$get({ param: { id: notebookId } });
    if (!res.ok) throw new Error("Tag list unavailable");
    const tags = await res.json();
    if (!Array.isArray(tags) || !tags.every((entry) => typeof entry?.tag === "string")) throw new Error("Invalid tag list");
    return { tags };
  },
  { fallback: EMPTY_CACHED },
);

/** The inline picker and typed completions share the same request and expiry. */
export const notebookTagNames = async (notebookId: string) => {
  const result = await tagCache.fetch(notebookId);
  return result === EMPTY_CACHED ? null : result.tags.map(({ tag }) => tag);
};

/** The "#" before the caret and what stands between them, where that is or can become a tag. */
const startedTag = (state: EditorState, pos: number): { from: number; typed: string } | null => {
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const at = before.lastIndexOf("#");
  if (at < 0 || !tagMayStart(line.text, at)) return null;
  const typed = before.slice(at + 1);
  if (!isTagStart(typed)) return null;
  return tagsHiddenAt((from, to) => state.sliceDoc(from, to), syntaxTree(state), line.from + at) ? null : { from: line.from + at, typed };
};

/** The tags of the text with their number, without the one that is being written. */
const ownTags = (state: EditorState, writtenAt: number): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const { name, from } of tagsIn(state.doc.toString(), syntaxTree(state)))
    if (from !== writtenAt) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
};

const take =
  (name: string): Completion["apply"] =>
  (view, completion, from, to) => {
    const next = view.state.sliceDoc(to, to + 1);
    // One space parts the tag from what comes next, and the caret stands behind it. A sign such as "." follows at once.
    const space = next === "" || next === "\n" || /[\p{L}\p{N}#]/u.test(next);
    const insert = space ? `${name} ` : name;
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length + (next === " " ? 1 : 0) },
      annotations: pickedCompletion.of(completion),
      userEvent: "input.complete",
    });
  };

/** The same name first, then those that begin with the typed letters, a new one, and those that hold them. */
const choices = (tags: readonly TagSummary[], typed: string, locale: string): Completion[] => {
  const { t } = notebookWorkspaceMessages.resolve([locale]);
  const asked = normalizeTag(typed);
  const option = (label: string, detail: string): Completion => ({ label, type: TAG_OPTION, detail, apply: take(label) });
  const known = ({ tag, count }: TagSummary) => option(tag, t.noteCount({ count }));
  const begin = tags.filter(({ tag }) => tag.startsWith(asked) && tag !== asked);
  const same = tags.filter(({ tag }) => tag === asked);
  const hold = asked ? tags.filter(({ tag }) => tag.includes(asked, 1) && !tag.startsWith(asked)) : [];
  return [
    ...same.map(known),
    ...begin.slice(0, SHOWN).map(known),
    ...(!same.length && isTagName(asked) ? [option(asked, t.newTag)] : []),
    ...hold.slice(0, SHOWN).map(known),
  ];
};

export const buildTagCompletionSource = (notebookId: string, locale = "en"): CompletionSource => {
  // Most notes have the answer before the first "#" is typed.
  void tagCache.fetch(notebookId);

  const resultFor = (state: EditorState, pos: number, tags: readonly TagSummary[]): CompletionResult | null => {
    const started = startedTag(state, pos);
    if (!started) return null;
    const options = choices(tags, started.typed, locale);
    if (!options.length) return null;
    return {
      from: started.from + 1,
      to: pos,
      options,
      // The order above is the order shown.
      filter: false,
      // In the same step as the letter, so Enter right behind it takes what the letter asks for.
      update: (_current, _from, to, context) => resultFor(context.state, to, tags),
    };
  };

  return (context: CompletionContext) => {
    const started = startedTag(context.state, context.pos);
    if (!started) return null;
    const own = ownTags(context.state, started.from);
    const merged = (known: readonly TagSummary[]) => {
      const counts = new Map(known.map(({ tag, count }) => [tag, count]));
      for (const name of own.keys()) if (!counts.has(name)) counts.set(name, 1);
      return Array.from(counts, ([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, locale));
    };
    const last = tagCache.getLast(notebookId);
    const fresh = tagCache.fetch(notebookId);
    if (last) return resultFor(context.state, context.pos, merged(last.tags));
    return fresh.then(({ tags }) => resultFor(context.state, context.pos, merged(tags)));
  };
};

/** Opens the list with the "#" itself: after other signs the editor waits a moment before it asks. */
const atOnce = EditorView.updateListener.of((update) => {
  if (!update.transactions.some((tr) => tr.isUserEvent("input.type"))) return;
  const { state, view } = update;
  const caret = state.selection.main;
  if (!caret.empty || state.readOnly || startedTag(state, caret.head)?.typed !== "") return;
  queueMicrotask(() => {
    if (view.hasFocus && view.state.doc === state.doc && view.state.selection.eq(state.selection)) startCompletion(view);
  });
});

/** What the list needs beside its source: it opens at once, and its choices look like the tags they write. */
export const tagList: Extension = [
  atOnce,
  autocompletion({ optionClass: ({ type, label }) => (type === TAG_OPTION ? tagRowClass(label) : "") }),
];
