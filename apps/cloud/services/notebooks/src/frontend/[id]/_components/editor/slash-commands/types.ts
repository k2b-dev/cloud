import type { EditorView } from "@codemirror/view";
import type { SlashCommandName } from "./messages";

/** Per-editor context made available to every slash command at runtime. */
export type SlashCommandContext = {
  notebookId: string;
  notebookName: string;
  locale?: string;
  /** Opens the same size picker as the toolbar. */
  openTablePicker: () => void;
  /** Whether the caret stands in a cell of a table. Only entries that stay in the line work there. */
  inCell?: () => boolean;
  /** Makes the text of the focused cell a link; `false` outside a cell. */
  linkInCell?: () => boolean;
};

export type SlashCommandGroup = "basics" | "links" | "overviews" | "callouts" | "technical" | "dates" | "more";

/**
 * One entry of the menu after "/" and of the plus in the bar. Its words stand in `messages.ts` under the same `name`.
 *
 * `run` is invoked AFTER the typed `/<name>` text has been removed from the
 * document, so commands can treat the line as empty (or as whatever it was
 * before the user started typing the slash invocation).
 */
export type SlashCommand = {
  /** Match key: what the user types after `/`. */
  name: SlashCommandName;
  /** Tabler-icons class without the leading `ti `, e.g. `ti-h-1`. */
  icon: string;
  /** The heading it stands under. Entries of one group stand together. */
  group: SlashCommandGroup;
  /** Further words that find it, lowercase and without spaces, in English and German for every reader. */
  aliases?: string[];
  /**
   * What may follow the name without a space, such as `2x4` in `/table2x4`; `run` receives the match, and `undefined`
   * for the bare name. Without it, nothing may follow the name.
   */
  params?: RegExp;
  /** The keys that do the same, as a CodeMirror key spec. Places only show it; the keymap binds it. */
  shortcut?: string;
  /** Its output stays in the line (`true`), or it starts on a line of its own (default) and is off in a table's cell. */
  inline?: boolean;
  /** What the command does. May be async (e.g. opens a picker dialog). */
  run: (view: EditorView, ctx: SlashCommandContext, params?: RegExpMatchArray) => void | Promise<void>;
};

/** An entry with a second step: the languages of a code block. */
export type SlashCommandStep = Omit<SlashCommand, "run" | "params" | "shortcut" | "inline"> & { languages: true };
