import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
  pickedCompletion,
} from "@codemirror/autocomplete";
import type { Extension } from "@codemirror/state";
import { ViewPlugin } from "@codemirror/view";
import { inCode, isStep, matchSlash, type SlashAction, type SlashEntry, slashAt } from "./slash-match";
import { slashPopup } from "./slash-popup";
import { caretIntoTableCell, tableCellCompletions } from "./table-cells";

export type { SlashAction, SlashEntry, SlashStep } from "./slash-match";

export type SlashMenuOptions = {
  /** The entries in their order; those of one `group` stand under its heading. */
  actions: SlashEntry[];
  /**
   * Completion sources for what is typed without a `/`, such as links or tags. CodeMirror shows one completion popup
   * per editor, so every source the host wants lives in this list; a source that throws only drops its own options.
   */
  sources?: { name: string; source: CompletionSource }[];
};

/**
 * CodeMirror adds the popup behind the text. The text is then no longer the last child, and any rule in the page such as
 * `x:last-child > :last-child` makes the browser style the whole note again as the popup opens and closes. A last
 * element that is always there keeps the text as it is.
 */
const lastChild = ViewPlugin.define((view) => {
  const end = view.dom.ownerDocument.createElement("div");
  end.hidden = true;
  view.dom.append(end);
  return { destroy: () => end.remove() };
});

const completion = (action: SlashAction, parsedParams?: RegExpMatchArray): Completion & { completionIcon: string } => ({
  label: `/${action.name}`,
  displayLabel: action.label,
  detail: action.description,
  completionIcon: action.icon,
  apply: (view, picked, from, to) => {
    // A block action typed after text starts on a fresh line; the newline replaces the typed `/name`.
    const line = view.state.doc.lineAt(from);
    const midLine = line.text.slice(0, from - line.from).trim().length > 0;
    view.dispatch({
      changes: { from, to, insert: midLine && !action.inline ? "\n" : "" },
      annotations: pickedCompletion.of(picked),
      userEvent: "input.complete",
    });
    // Run after autocomplete updated: an action that opens a dialog inside the same update re-enters CodeMirror.
    queueMicrotask(() => void action.run(view, parsedParams));
  },
});

/** The slash actions as a completion source, for hosts that compose their own autocompletion instead of `slashMenu`. */
export const slashCompletionSource =
  (actions: SlashAction[]) =>
  (context: CompletionContext): CompletionResult | null => {
    const found = slashAt(context.state, context.pos);
    if (!found || inCode(context.state, context.pos)) return null;
    const options = matchSlash(actions, found.typed, context.state).flatMap(({ entry, params }) =>
      isStep(entry) ? [] : [completion(entry, params)],
    );
    return { from: found.from, to: context.pos, filter: false, options };
  };

/** Default icons for completions of other sources without one. */
const typeIcons: Record<string, string> = {
  method: "ti-math-function",
  function: "ti-math-function",
  property: "ti-circle-dot",
  namespace: "ti-category",
  class: "ti-cube",
  keyword: "ti-braces",
  constant: "ti-pennant",
  variable: "ti-variable",
};
const iconOf = (option: Completion) =>
  (option as Completion & { completionIcon?: string }).completionIcon ?? (option.type ? typeIcons[option.type] : undefined) ?? "ti-command";

const iconRenderer = {
  position: 20,
  render: (option: Completion): Node => {
    const icon = document.createElement("i");
    icon.className = `ti ${iconOf(option)} cm-slash-icon`;
    icon.setAttribute("aria-hidden", "true");
    return icon;
  },
};
const detailRenderer = {
  position: 70,
  render: (option: Completion): Node => {
    const detail = document.createElement("span");
    if (!option.detail) return detail;
    detail.className = "cm-completion-detail";
    detail.textContent = option.detail;
    return detail;
  },
};

/** A source that throws returns nothing instead of ending the whole popup, and the error stays visible in the console. */
const safe =
  (name: string, source: CompletionSource): CompletionSource =>
  (context) => {
    try {
      const result = source(context);
      if (result instanceof Promise)
        return result.catch((error: unknown) => {
          console.error(`[autocomplete:${name}]`, error);
          return null;
        });
      return result;
    } catch (error) {
      console.error(`[autocomplete:${name}]`, error);
      return null;
    }
  };

/**
 * The slash menu as a CodeMirror extension: `/` at the line start or after a space opens the entries, typing filters
 * them by exact name first and then fuzzily, and ↑↓ ⏎ ⎋ walk, pick and close. It also owns the editor's one completion
 * popup for everything else a person types; pass its sources through `sources`.
 */
export const slashMenu = (options: SlashMenuOptions): Extension => [
  lastChild,
  slashPopup(options.actions),
  // The popups also serve the table grid's own cells, which write to the same document.
  caretIntoTableCell,
  tableCellCompletions,
  autocompletion({
    override: (options.sources ?? []).map((entry) => safe(entry.name, entry.source)),
    activateOnTyping: true,
    // Navigation and confirmation should work on the first frame of an explicit menu.
    interactionDelay: 0,
    selectOnOpen: true,
    closeOnBlur: true,
    icons: false,
    addToOptions: [iconRenderer, detailRenderer],
  }),
];
