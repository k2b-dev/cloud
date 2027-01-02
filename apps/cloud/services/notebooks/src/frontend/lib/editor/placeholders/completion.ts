import { autocompletion, type Completion, type CompletionSource, pickedCompletion } from "@codemirror/autocomplete";
import { withIcon } from "@k2b/editor/markdown";
import {
  PLACEHOLDER_NAMES,
  type Placeholder,
  type PlaceholderContext,
  placeholderSource,
  placeholderText,
} from "../../../../lib/placeholders";
import { isCode } from "./labels";
import { PROPOSED_DAYS, placeholderIcon, placeholderLabel } from "./words";

/** `{{`, the letters of a name, and for a date its days: `{{da`, `{{datum + 7`. */
const TYPED = /\{\{[ \t]*(\p{L}*)[ \t]*(?:([+\-−])[ \t]*(\d{0,4}))?$/u;

/** Marks the placeholders in the editor's one list, where their values stand at the right edge (`note-template.port.css`). */
export const placeholderOptions = autocompletion({ optionClass: ({ type }) => (type === "placeholder" ? "nb-placeholder-option" : "") });

/** What the list offers for the typed letters: a placeholder whose name, here or in English, begins with them. */
export const placeholderChoices = (typed: string, sign: string | undefined, digits: string | undefined, locale: string): Placeholder[] => {
  const wanted = typed.toLocaleLowerCase(locale);
  const days = (sign && sign !== "+" ? -1 : 1) * (digits ? Number(digits) : PROPOSED_DAYS);
  const all: Placeholder[] = PLACEHOLDER_NAMES.flatMap((name): Placeholder[] =>
    name === "date" ? [...(sign ? [] : [{ name, days: 0 }]), { name, days }] : sign ? [] : [{ name, days: 0 }],
  );
  return all.filter(
    (placeholder) =>
      placeholder.name.startsWith(wanted) || placeholderLabel(placeholder, locale).toLocaleLowerCase(locale).startsWith(wanted),
  );
};

/** `{{` opens the placeholders of a template at the caret, each with what it says today. Code stays text. */
export const placeholderCompletionSource =
  (locale: string, context: () => PlaceholderContext): CompletionSource =>
  (completion) => {
    const typed = completion.matchBefore(TYPED);
    const parts = typed && TYPED.exec(typed.text);
    if (!parts || completion.state.readOnly || isCode(completion.state, completion.pos, -1)) return null;
    const now = context();
    const options = placeholderChoices(parts[1]!, parts[2], parts[3], locale).map(
      (placeholder): Completion =>
        withIcon(
          {
            type: "placeholder",
            label: placeholderLabel(placeholder, locale),
            detail: placeholderText(placeholder, now),
            apply: (view, picked, from, to) => {
              const insert = placeholderSource(placeholder);
              // The editor closes brackets by itself, so one or both may stand behind the caret already.
              const closed = /^\}{0,2}/.exec(view.state.sliceDoc(to, to + 2))![0].length;
              view.dispatch({
                changes: { from, to: to + closed, insert },
                selection: { anchor: from + insert.length },
                annotations: pickedCompletion.of(picked),
                userEvent: "input.complete",
              });
            },
          },
          `ti-${placeholderIcon(placeholder)}`,
        ),
    );
    return options.length > 0 ? { from: typed.from, to: completion.pos, filter: false, options } : null;
  };
