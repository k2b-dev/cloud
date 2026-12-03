import { i18n } from "@k2b/stdlib";
import { Prose, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import { Dynamic } from "solid-js/web";

/**
 * A Markdown field that reads formatted and loads the editor only to edit (`@k2b/editor/field`). Its first picture,
 * also the server's, is the Markdown as formatted text (`Prose`) in a frame as tall as the editor will be; the formatting
 * bar stands there already, dimmed, with the field's edit button. That button (Tab, then Enter, Space or any typed key)
 * or a click in the text starts editing in the same place: while the editor's code loads, the Markdown stands in a plain
 * textarea of the same height and type, a controlled field of its own (typing, composition, `maxLength` and the host's
 * value work as in any textarea), and the editor takes its place with its text and selection once the code is there and
 * no composition runs. A load that fails says so in the bar with a retry; the textarea stays. This entry imports only
 * `@k2b/ui/v2` and `@k2b/stdlib`: the editor comes with the first edit. Styles: `@k2b/editor/field.css`.
 */

export const markdownFieldMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      edit: "Click to edit",
      editLabel: ({ label }: { label: string }) => `Edit ${label}`,
      loading: "Loading editor …",
      failed: "Not loaded",
      retry: "Try again",
      empty: "Nothing here yet.",
    },
    de: {
      edit: "Zum Bearbeiten klicken",
      editLabel: ({ label }: { label: string }) => `${label} bearbeiten`,
      loading: "Editor wird geladen …",
      failed: "Nicht geladen",
      retry: "Erneut versuchen",
      empty: "Noch nichts eingetragen.",
    },
  },
});

export type MarkdownFieldProps = {
  /** The field's name for assistive technology, such as "Anweisungen". */
  label: string;
  /** The Markdown the field shows and edits. A new value from the host (such as after "Discard") reaches it in every state. */
  value: string;
  /** Each change, also those made while the editor loads. */
  onChange: (value: string) => void;
  /** What an empty editor says. */
  placeholder?: string;
  /** Visible lines of text; the frame keeps this height in every state, longer text scrolls inside. 8 by default. */
  rows?: number;
  /** Characters at most; 100 000 by default. Typing beyond it is refused; a longer text can still be shortened. */
  maxLength?: number;
  /** Shows the text only: editing does not start, and an open editor takes no more input. */
  disabled?: boolean;
};

/** What the editor module offers; loaded on the first edit. */
type EditorModule = typeof import("./field-editor");
let loaded: EditorModule | undefined;
/** The editor's code, loaded once for every field on the page. */
const loadEditor = () => import("./field-editor").then((module) => (loaded = module));

/** Where each block of the Markdown ends, in the order Prose draws them (blocks are apart by an empty line). */
const blockEnds = (markdown: string) => {
  const ends: number[] = [];
  const pattern = /\n[ \t]*\n\s*/g;
  for (let match = pattern.exec(markdown); match; match = pattern.exec(markdown)) ends.push(match.index);
  ends.push(markdown.trimEnd().length);
  return ends;
};

/**
 * Where a click in the text read stands in the Markdown: the words of the text node under the pointer, found in the
 * Markdown with the same count of equal text nodes before them, with link destinations and reference definitions taken
 * out of the search. Where that cannot be sure (a destination in parentheses, a reference definition over more lines),
 * or the words are not found, the caret goes to the end of the block clicked rather than guess.
 */
const sourceIndexAt = (event: MouseEvent, read: HTMLElement, markdown: string): number | undefined => {
  const position =
    typeof document.caretPositionFromPoint === "function" ? document.caretPositionFromPoint(event.clientX, event.clientY) : null;
  const range = position
    ? null
    : typeof document.caretRangeFromPoint === "function"
      ? document.caretRangeFromPoint(event.clientX, event.clientY)
      : null;
  const node = position?.offsetNode ?? range?.startContainer;
  const offset = position?.offset ?? range?.startOffset ?? 0;
  if (!(node instanceof Text) || !read.contains(node) || !node.data.trim()) return;
  const prose = read.querySelector(".k2-prose");
  const block = prose ? [...prose.children].findIndex((child) => child.contains(node)) : -1;
  const blockEnd = () => (block < 0 ? undefined : blockEnds(markdown)[block]);
  const destinations = [...markdown.matchAll(/\]\(([^)\n]*)\)?/g)].map((match) => match[1] ?? "");
  const unsure =
    destinations.some((destination) => destination.includes("(")) ||
    /^\s{0,3}\[[^\]]+\]:[ \t]*$/m.test(markdown) ||
    /^\s{0,3}\[[^\]]+\]:.*\n[ \t]+["'(]/m.test(markdown);
  if (unsure) return blockEnd();
  let nth = 0;
  const walker = document.createTreeWalker(read, NodeFilter.SHOW_TEXT);
  for (let other = walker.nextNode(); other && other !== node; other = walker.nextNode()) if (other.textContent === node.data) nth++;
  const hidden = (text: string) => "\0".repeat(text.length);
  const visible = markdown
    .replace(/(\]\()([^)]*)(\))/g, (_all, open: string, destination: string, close: string) => open + hidden(destination) + close)
    .replace(/^(\s{0,3}\[[^\]]+\]:)(.*)$/gm, (_all, label: string, rest: string) => label + hidden(rest));
  let index = -1;
  for (let found = 0; found <= nth; found++) {
    index = visible.indexOf(node.data, index + 1);
    if (index < 0) return blockEnd();
  }
  return index + Math.min(offset, node.data.length);
};

const FORMATS = ["bold", "italic", "code", "link", "h-1", "h-2", "h-3", "list", "list-numbers", "quote"] as const;

/** A Markdown field that loads its editor with the first edit; see the module comment. */
export function MarkdownField(props: MarkdownFieldProps) {
  const locale = useLocale();
  const t = () => markdownFieldMessages.resolve([locale()]).t;
  // read in the field's own scope: the handlers below run outside any owner
  const disabled = createMemo(() => !!props.disabled);
  const limit = createMemo(() => props.maxLength ?? 100_000);
  const [state, setState] = createSignal<"read" | "loading" | "edit" | "failed">("read");
  let source: HTMLTextAreaElement | undefined;
  let read: HTMLDivElement | undefined;
  // The textarea's text selection and focus when the editor takes its place.
  let selection = { anchor: 0, head: 0 };
  let focused = false;
  let composing = false;
  let codeHere = false;
  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  /** The editor takes the textarea's place: once its code is here and no composition runs. */
  const swap = () => {
    if (!alive || !codeHere || composing || state() === "edit") return;
    if (source) {
      selection = { anchor: source.selectionStart, head: source.selectionEnd };
      focused = document.activeElement === source;
    }
    setState("edit");
  };
  const load = async () => {
    setState("loading");
    try {
      await loadEditor();
      codeHere = true;
      swap();
    } catch {
      if (alive) setState("failed");
    }
  };
  /** Loads the editor's code ahead, when the pointer or the focus comes to the field: the textarea is then seldom seen. */
  const preload = () => {
    if (!loaded && !disabled() && state() === "read") loadEditor().catch(() => {});
  };
  /**
   * Starts editing with the caret at `at` and the focus: the editor at once when its code is here, else the textarea
   * in its place until it is. `typed` is the key that started editing, its first input.
   */
  const start = (at?: number, typed?: string) => {
    if (disabled() || state() === "loading" || state() === "edit") return;
    if (state() === "read") {
      const caret = Math.min(at ?? props.value.length, props.value.length);
      const fits = !!typed && props.value.length + typed.length <= limit();
      if (loaded) {
        if (fits) props.onChange(props.value.slice(0, caret) + typed + props.value.slice(caret));
        const end = caret + (fits ? typed!.length : 0);
        selection = { anchor: end, head: end };
        focused = true;
        codeHere = true;
        return setState("edit");
      }
      // the textarea stands where the text was read, scrolled as it was
      const scrolled = read?.scrollTop ?? 0;
      setState("loading");
      if (source) {
        source.focus({ preventScroll: true });
        source.setSelectionRange(caret, caret);
        if (fits) {
          source.setRangeText(typed!, caret, caret, "end");
          props.onChange(source.value);
        }
        source.scrollTop = scrolled;
      }
    }
    if (loaded) {
      codeHere = true;
      swap();
    } else void load();
  };
  const onTriggerKey = (event: KeyboardEvent) => {
    // Enter and Space press the button; a typed letter starts and is the first edit
    if (disabled() || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    if (event.key.length !== 1 || event.key === " ") return;
    event.preventDefault();
    start(undefined, event.key);
  };
  const rows = () => props.rows ?? 8;
  const content = () => (
    <Show when={props.value.trim()} fallback={<p class="k2-mdfield-empty">{props.placeholder ?? t().empty}</p>}>
      <Prose markdown={props.value} />
    </Show>
  );
  return (
    <div
      ref={(element) => {
        element.addEventListener("pointerenter", preload);
        element.addEventListener("focusin", preload);
        onCleanup(() => {
          element.removeEventListener("pointerenter", preload);
          element.removeEventListener("focusin", preload);
        });
      }}
      class="k2-mdfield"
      data-state={state()}
      aria-busy={state() === "loading" ? "true" : undefined}
      style={{ "--k2-mdfield-rows": String(rows()) }}
    >
      <Show
        when={state() === "edit" && loaded}
        fallback={
          <>
            <div class="k2-mdfield-bar">
              <span class="k2-mdfield-formats" aria-hidden="true">
                {FORMATS.map((icon) => (
                  <i class={`ti ti-${icon}`} />
                ))}
              </span>
              <Show when={!disabled() || state() !== "read"}>
                <span class="k2-mdfield-note">
                  <Show
                    when={state() === "failed"}
                    fallback={
                      <Show
                        when={state() === "loading"}
                        fallback={
                          <button
                            ref={(element) => {
                              element.addEventListener("keydown", onTriggerKey);
                              onCleanup(() => element.removeEventListener("keydown", onTriggerKey));
                            }}
                            type="button"
                            class="k2-mdfield-start"
                            aria-label={t().editLabel({ label: props.label })}
                            onClick={() => start()}
                          >
                            {t().edit}
                          </button>
                        }
                      >
                        <span class="k2-mdfield-spin" aria-hidden="true" />
                        <span role="status">{t().loading}</span>
                      </Show>
                    }
                  >
                    <span class="k2-mdfield-failed" role="alert">
                      <i class="ti ti-alert-circle" aria-hidden="true" />
                      {t().failed}
                    </span>
                    <button
                      type="button"
                      class="k2-mdfield-retry"
                      onClick={() => {
                        // the retry leaves the bar: the focus goes on in the text
                        source?.focus();
                        void load();
                      }}
                    >
                      {t().retry}
                    </button>
                  </Show>
                </span>
              </Show>
            </div>
            {/* While the editor loads (or could not), the Markdown is a plain field of its own, in the same place. */}
            <Show when={state() !== "read"}>
              <textarea
                ref={(element) => {
                  source = element;
                  const begin = () => {
                    composing = true;
                  };
                  const end = () => {
                    composing = false;
                    queueMicrotask(swap);
                  };
                  element.addEventListener("compositionstart", begin);
                  element.addEventListener("compositionend", end);
                  onCleanup(() => {
                    element.removeEventListener("compositionstart", begin);
                    element.removeEventListener("compositionend", end);
                  });
                }}
                class="k2-mdfield-source"
                aria-label={props.label}
                value={props.value}
                maxLength={limit()}
                readOnly={disabled()}
                placeholder={props.placeholder}
                spellcheck={false}
                onInput={(event) => props.onChange(event.currentTarget.value)}
              />
            </Show>
            {/* The text to read, as text for everyone; a click in it, also on a link, starts editing at the words
                clicked (the bar's button does the same from the keyboard). A field that cannot be edited keeps its
                links. */}
            <Show when={state() === "read"}>
              <div
                class="k2-mdfield-read"
                ref={(element) => {
                  read = element;
                  const click = (event: MouseEvent) => {
                    if (disabled()) return;
                    if (event.target instanceof Element && event.target.closest("a")) event.preventDefault();
                    start(sourceIndexAt(event, element, props.value));
                  };
                  element.addEventListener("click", click);
                  onCleanup(() => element.removeEventListener("click", click));
                }}
              >
                {content()}
              </div>
            </Show>
          </>
        }
      >
        <Dynamic
          component={loaded!.FieldEditor}
          label={props.label}
          value={props.value}
          onChange={props.onChange}
          placeholder={props.placeholder}
          maxLength={limit()}
          readOnly={disabled()}
          locale={locale()}
          selection={selection}
          focus={focused}
        />
      </Show>
    </div>
  );
}
