import { i18n } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { Prose, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, type JSX, onCleanup, Show } from "solid-js";
import { Dynamic } from "solid-js/web";

/**
 * A Markdown field that reads formatted and loads the editor only to edit (`@k2b/editor/field`). Its first picture,
 * also the server's, is the Markdown as formatted text (`Prose`) in a frame as tall as the editor will be, with the
 * formatting bar as the editor draws it: a live field, not a switched-off one. The text is the field (a textbox for
 * assistive technology): its focus (Tab) or a click in it starts editing in the same place, the click at the words
 * clicked. While the editor's code loads, the Markdown stands in a plain textarea of the same height and type, a
 * controlled field of its own (typing, composition, `maxLength` and the host's value work as in any textarea), so no key
 * is lost, and the editor takes its place with its text and selection once the code is there and no composition runs.
 * A load that fails says so in the bar with a retry; the textarea stays. This entry imports only `@k2b/ui/v2` and
 * `@k2b/stdlib`: the editor comes with the first edit. Styles: `@k2b/editor/field.css`.
 */

export const markdownFieldMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      loading: "Loading editor …",
      failed: "Not loaded",
      retry: "Try again",
      empty: "Nothing here yet.",
    },
    de: {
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
  /** Grow from rows to this many lines, then scroll inside. */
  maxRows?: number;
  /** Borderless prose with a hairline while writing. Grows without a limit and has no toolbar. */
  quiet?: boolean;
  /** One floating submit control in place of the formatting bar and actions. Uses onSubmit. */
  send?: { label: string; busy?: boolean; disabled?: boolean };
  /** Leaving the writing surface, including Escape in a quiet field. */
  onBlur?: () => void;
  /** Characters at most; 100 000 by default. Typing beyond it is refused; a longer text can still be shortened. */
  maxLength?: number;
  /**
   * Shows the text only (a read-only textbox, out of the Tab order): editing does not start, and an open editor takes no
   * more input.
   */
  disabled?: boolean;
  /**
   * Ctrl or Cmd with Enter while the text is written, also in the textarea while the editor loads, such as "send" for a
   * comment. Enter alone still starts a new line.
   */
  onSubmit?: () => void;
  /** A compact composer with actions below the text in place of the formatting bar. Insert at the current selection. */
  actions?: (insert: (text: string) => void) => JSX.Element;
};

/** What the editor module offers; loaded on the first edit. */
type EditorModule = typeof import("./field-editor");
let loaded: EditorModule | undefined;
/** The editor's code, loaded once for every field on the page. */
const loadEditor = () => import("./field-editor").then((module) => (loaded = module));

/**
 * Where a click in the text read stands in the Markdown: only where the clicked text node's words stand exactly once in
 * the Markdown is the place sure, and the caret goes there; otherwise (words that recur, or that the Markdown writes
 * otherwise) it goes to the end of the text rather than guess.
 */
const sourceIndexAt = (event: MouseEvent, read: HTMLElement, markdown: string): number => {
  const position =
    typeof document.caretPositionFromPoint === "function" ? document.caretPositionFromPoint(event.clientX, event.clientY) : null;
  const range = position
    ? null
    : typeof document.caretRangeFromPoint === "function"
      ? document.caretRangeFromPoint(event.clientX, event.clientY)
      : null;
  const node = position?.offsetNode ?? range?.startContainer;
  const offset = position?.offset ?? range?.startOffset ?? 0;
  if (!(node instanceof Text) || !read.contains(node) || !node.data.trim()) return markdown.length;
  const index = markdown.indexOf(node.data);
  if (index < 0 || markdown.indexOf(node.data, index + 1) >= 0) return markdown.length;
  return index + Math.min(offset, node.data.length);
};

/** The editor's formatting bar, group by group (field-editor.tsx), drawn the same before it comes. */
const FORMATS = [
  ["bold", "italic", "code", "link"],
  ["h-1", "h-2", "h-3"],
  ["list", "list-numbers", "quote"],
] as const;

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
  // How far the text was scrolled, read or in the textarea: the editor starts there.
  let scrollTop = 0;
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
      scrollTop = source.scrollTop;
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
  /**
   * Loads the editor's code ahead, when the pointer (or a touch) or the focus comes to the field: the textarea is then
   * seldom seen.
   */
  const preload = () => {
    if (!loaded && !disabled() && state() === "read") loadEditor().catch(() => {});
  };
  /**
   * Starts editing with the caret at `at` (the end of the text without it) and the focus: the editor at once when its
   * code is here, else the textarea in its place until it is.
   */
  const start = (at?: number) => {
    if (disabled() || state() === "loading" || state() === "edit") return;
    if (state() === "read") {
      const caret = Math.min(at ?? props.value.length, props.value.length);
      if (loaded) {
        selection = { anchor: caret, head: caret };
        focused = true;
        scrollTop = read?.scrollTop ?? 0;
        codeHere = true;
        return setState("edit");
      }
      // the textarea stands where the text was read, scrolled as it was
      const scrolled = read?.scrollTop ?? 0;
      setState("loading");
      if (source) {
        source.focus({ preventScroll: true });
        source.setSelectionRange(caret, caret);
        source.scrollTop = scrolled;
      }
    }
    if (loaded) {
      codeHere = true;
      swap();
    } else void load();
  };
  // A pointer pressed on the text: its click starts editing at the words clicked, not the focus it gives first.
  let pointing = false;
  let editorInsert: ((text: string) => void) | undefined;
  const insert = (text: string) => {
    if (!alive || disabled() || composing || !text) return;
    if (editorInsert) return editorInsert(text);
    const value = props.value;
    const from = source?.selectionStart ?? value.length;
    const to = source?.selectionEnd ?? from;
    const next = value.slice(0, from) + text + value.slice(to);
    if (next.length > Math.max(limit(), value.length)) {
      if (source) source.focus();
      else start();
      return;
    }
    props.onChange(next);
    const caret = from + text.length;
    if (source) {
      source.focus();
      source.setSelectionRange(caret, caret);
    } else start(caret);
  };
  const rows = () => props.rows ?? (props.quiet ? 1 : 8);
  const toolbar = () => !props.actions && !props.quiet && !props.send;
  const sending = createMemo(() => props.send);
  const canSend = createMemo(() => !!props.onSubmit && !disabled() && !sending()?.disabled && !sending()?.busy && !!props.value.trim());
  const submit = () => {
    if (!sending() || canSend()) props.onSubmit?.();
  };
  const retry = () => (
    <span class="k2-mdfield-note">
      <span class="k2-mdfield-failed" role="alert">
        <i class="ti ti-alert-circle" aria-hidden="true" />
        {t().failed}
      </span>
      <button
        type="button"
        class="k2-mdfield-retry"
        onClick={() => {
          source?.focus();
          void load();
        }}
      >
        {t().retry}
      </button>
    </span>
  );
  const content = () => (
    <Show when={props.value.trim()} fallback={<p class="k2-mdfield-empty">{props.placeholder ?? t().empty}</p>}>
      <Prose markdown={props.value} />
    </Show>
  );
  const frame = (
    <div
      ref={(element) => {
        element.addEventListener("keydown", (event) => {
          if (!props.quiet || event.key !== "Escape" || isComposingKey(event) || event.defaultPrevented) return;
          event.stopPropagation();
          event.preventDefault();
          if (event.target instanceof HTMLElement) event.target.blur();
        });
        element.addEventListener("focusout", (event) => {
          // Replacing the temporary textarea with the editor is one continuous edit.
          if (event.target === source && state() === "edit") return;
          if (event.target === source || (event.target instanceof Element && event.target.closest(".k2-mdfield-edit"))) props.onBlur?.();
        });
        element.addEventListener("pointerenter", preload);
        element.addEventListener("pointerdown", preload);
        element.addEventListener("focusin", preload);
        onCleanup(() => {
          element.removeEventListener("pointerenter", preload);
          element.removeEventListener("pointerdown", preload);
          element.removeEventListener("focusin", preload);
        });
      }}
      class="k2-mdfield"
      data-state={state()}
      aria-busy={state() === "loading" ? "true" : undefined}
      data-send={props.send ? "" : undefined}
      data-quiet={props.quiet ? "" : undefined}
      data-grow={props.quiet || props.maxRows !== undefined ? "" : undefined}
      style={{ "--k2-mdfield-rows": String(rows()), "--k2-mdfield-max": String(Math.max(rows(), props.maxRows ?? rows())) }}
    >
      <Show
        when={state() === "edit" && loaded}
        fallback={
          <>
            <Show when={toolbar() || (props.actions && !props.send && !props.quiet && state() === "failed")}>
              <div class="k2-mdfield-bar">
                <Show when={toolbar()}>
                  <span class="k2-mdfield-formats" aria-hidden="true">
                    {FORMATS.map((group) => (
                      <span class="k2-mdfield-group">
                        {group.map((icon) => (
                          <i class={`ti ti-${icon}`} />
                        ))}
                      </span>
                    ))}
                  </span>
                </Show>
                <Show when={state() !== "read"}>
                  <Show
                    when={state() === "failed"}
                    fallback={
                      <span class="k2-mdfield-note">
                        <span class="k2-mdfield-spin" aria-hidden="true" />
                        <span role="status">{t().loading}</span>
                      </span>
                    }
                  >
                    {retry()}
                  </Show>
                </Show>
              </div>
            </Show>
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
                rows={1}
                aria-label={props.label}
                value={props.value}
                maxLength={limit()}
                readOnly={disabled()}
                placeholder={props.placeholder}
                spellcheck={false}
                onInput={(event) => props.onChange(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (!props.onSubmit || event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || isComposingKey(event)) return;
                  event.preventDefault();
                  submit();
                }}
              />
            </Show>
            {/* The text to read is the field: a textbox for assistive technology, with its words and structure. Its
                focus (Tab) starts editing with the caret at the end; a click in it, also on a link, at the words
                clicked. A field that cannot be edited is a read-only textbox out of the Tab order and keeps its links. */}
            <Show when={state() === "read"}>
              <div
                class="k2-mdfield-read"
                role="textbox"
                tabIndex={disabled() ? undefined : 0}
                aria-multiline="true"
                aria-label={props.label}
                aria-readonly={disabled() ? "true" : undefined}
                aria-placeholder={disabled() || props.value.trim() ? undefined : props.placeholder}
                ref={(element) => {
                  read = element;
                  const press = () => {
                    pointing = true;
                    // the click comes after the release; a press that ends elsewhere starts nothing
                    window.addEventListener("pointerup", () => setTimeout(() => (pointing = false)), { once: true });
                  };
                  const focus = () => {
                    if (!pointing) start();
                  };
                  const click = (event: MouseEvent) => {
                    if (disabled()) return;
                    if (event.target instanceof Element && event.target.closest("a")) event.preventDefault();
                    start(sourceIndexAt(event, element, props.value));
                  };
                  element.addEventListener("pointerdown", press);
                  element.addEventListener("focus", focus);
                  element.addEventListener("click", click);
                  onCleanup(() => {
                    element.removeEventListener("pointerdown", press);
                    element.removeEventListener("focus", focus);
                    element.removeEventListener("click", click);
                  });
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
          toolbar={toolbar()}
          onSubmit={props.onSubmit ? submit : undefined}
          locale={locale()}
          onInsertReady={
            props.actions
              ? (fn) => {
                  editorInsert = fn;
                }
              : undefined
          }
          selection={selection}
          focus={focused}
          scrollTop={scrollTop}
        />
      </Show>
      <Show when={!props.send && props.actions}>{(actions) => <div class="k2-mdfield-actions">{actions()(insert)}</div>}</Show>
      <Show when={sending()}>
        {(send) => (
          <button
            type="button"
            class="k2-mdfield-send"
            aria-label={send().label}
            aria-busy={send().busy || undefined}
            disabled={!canSend()}
            onClick={submit}
          >
            <Show when={send().busy} fallback={<i class="ti ti-arrow-up" aria-hidden="true" />}>
              <span class="k2-mdfield-spin" aria-hidden="true" />
            </Show>
          </button>
        )}
      </Show>
    </div>
  );
  return (
    <>
      {frame}
      <Show when={(props.send || props.quiet) && state() === "failed"}>{retry()}</Show>
    </>
  );
}
