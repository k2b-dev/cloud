import { CompletionContext } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { fuzzy } from "@k2b/stdlib";
import type { EditorAction } from "./editor-state";
import { isInsideFencedCode } from "./markdown/editor-scope";

/** One entry of the slash menu: an editor action reached by typing `/` and its name. */
export type SlashAction = Omit<EditorAction, "run"> & {
  /** What a person types after `/`: lowercase, no spaces. */
  name: string;
  /** One line after the label. */
  description?: string;
  /** Further names that match exactly, such as `img` for an image action. */
  aliases?: string[];
  /** The heading this entry stands under while nothing is typed after `/`. Entries of one group stand together. */
  group?: string;
  /**
   * A suffix after the name, such as `2x4` in `/table2x4`. Without it, only the bare name matches exactly; with it,
   * `run` receives the match for a typed suffix and `undefined` for the bare name.
   */
  params?: RegExp;
  /** `true` inserts at the caret; otherwise an action typed mid-line starts on a new line. */
  inline?: boolean;
  /** Runs after the typed `/name` left the document. */
  run: (view: EditorView, params?: RegExpMatchArray) => void | Promise<void>;
};

/**
 * An entry that opens a second step instead of doing something, such as the languages of a code block. The names of its
 * `items` match from the first step too, so `/python` needs no second step.
 */
export type SlashStep = Omit<SlashAction, "run" | "params" | "inline"> & {
  items: SlashAction[];
  /** What the button at the head of the second step does, in the person's language, such as "Back". */
  backLabel: string;
};

export type SlashEntry = SlashAction | SlashStep;

export const isStep = (entry: SlashEntry): entry is SlashStep => "items" in entry;

/** What the menu shows as one row: an entry, and what was typed after its name where it takes that. */
export type SlashRow = { entry: SlashEntry; params?: RegExpMatchArray };

/** `/name` after the line start or a space; group 1 is the space, group 2 the typed name and suffix. */
const trigger = /(^|\s)\/([\p{L}\p{N}_]*)$/u;
/** Nobody types a longer name. Only this much of a long line is read for each key. */
const LONGEST = 80;
/** stdlib's fuzzy scores run up to about 100; below this, accidental subsequence matches crowd the list. */
const minimumScore = 25;

/** The `/` and what is typed after it in front of `pos`. */
export const slashAt = (state: EditorState, pos: number): { from: number; typed: string } | null => {
  const start = Math.max(state.doc.lineAt(pos).from, pos - LONGEST);
  const match = trigger.exec(state.sliceDoc(start, pos));
  return match && { from: start + match.index + (match[1] ?? "").length, typed: match[2] ?? "" };
};

/** Whether `pos` stands in code, where a `/` is only a character. */
export const inCode = (state: EditorState, pos: number): boolean => {
  if (isInsideFencedCode(new CompletionContext(state, pos, false))) return true;
  for (let node = syntaxTree(state).resolveInner(pos, -1); ; ) {
    if (node.name === "InlineCode") return true;
    if (!node.parent) return false;
    node = node.parent;
  }
};

const matchExact = (entry: SlashEntry, typed: string): { params?: RegExpMatchArray } | null => {
  const lower = typed.toLowerCase();
  const names = [entry.name, ...(entry.aliases ?? [])];
  if (names.some((name) => name.toLowerCase() === lower)) return { params: undefined };
  if (isStep(entry) || !entry.params) return null;
  for (const name of names) {
    if (!lower.startsWith(name.toLowerCase())) continue;
    const suffix = typed.slice(name.length);
    const match = suffix ? entry.params.exec(suffix) : null;
    if (match) return { params: match };
  }
  return null;
};

const haystacks = new WeakMap<SlashEntry, string>();
const haystack = (entry: SlashEntry) => {
  const known = haystacks.get(entry);
  if (known !== undefined) return known;
  const words = [entry.name, entry.label, ...(entry.aliases ?? [])].join(" ");
  haystacks.set(entry, words);
  return words;
};

/**
 * The rows for what is typed after `/`: every entry in its order for nothing, else the exact names and parameters first
 * and then the fuzzy matches by score. What a step holds is found from the first step too.
 */
export const matchSlash = (entries: readonly SlashEntry[], typed: string, state: EditorState): SlashRow[] => {
  const enabled = (entry: SlashEntry) => entry.isEnabled?.(state) !== false;
  const shown = entries.filter(enabled);
  if (!typed) return shown.map((entry) => ({ entry }));
  const all = shown.flatMap((entry) => (isStep(entry) ? [entry, ...entry.items.filter(enabled)] : [entry]));
  const rows: SlashRow[] = [];
  const exact = new Set<SlashEntry>();
  for (const entry of all) {
    const found = matchExact(entry, typed);
    if (!found) continue;
    rows.push({ entry, params: found.params });
    exact.add(entry);
  }
  for (const hit of fuzzy.filter(
    typed,
    all.filter((entry) => !exact.has(entry)),
    { key: haystack },
  ))
    if (hit.score >= minimumScore) rows.push({ entry: hit.item });
  return rows;
};
