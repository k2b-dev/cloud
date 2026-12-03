import { i18n } from "@k2b/stdlib";
import { Prose, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import { Dynamic } from "solid-js/web";

/**
 * A Markdown field that reads formatted and loads the editor only to edit (`@k2b/editor/field`). Its first picture,
 * also the server's, is the Markdown as formatted text (`Prose`) in a frame as tall as the editor will be; the formatting
 * bar stands there already, dimmed, with the field's edit button. That button (Tab, then Enter, Space or any typed key)
 * or a click in the text loads the editor's code and puts the editor in the same place: the frame keeps its height and
 * the bar says "loading" meanwhile. What the person types then is the field's change at once (the host hears it, so a
 * form counts it), and the editor starts with it, the caret where it was. A load that fails says so in the bar with a
 * retry; the text stays as it is. This entry imports only `@k2b/ui/v2` and `@k2b/stdlib`: the editor comes with the
 * first edit. Styles: `@k2b/editor/field.css`.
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
  /** The Markdown the field shows and edits. A new value from the host (such as after "Discard") reaches an open editor. */
  value: string;
  /** Each change, also those typed while the editor loads. */
  onChange: (value: string) => void;
  /** What an empty editor says. */
  placeholder?: string;
  /** Visible lines of text; the frame keeps this height in every state, longer text scrolls inside. 8 by default. */
  rows?: number;
  /** Characters at most; 100 000 by default. Typing beyond it is refused; a longer text can still be shortened. */
  maxLength?: number;
  /** Shows the text only: the editor does not load, and an open editor takes no more input. */
  disabled?: boolean;
};

/** What the editor module offers; loaded on the first edit. */
type EditorModule = typeof import("./field-editor");
let loaded: EditorModule | undefined;
/** The editor's code, loaded once for every field on the page. */
const loadEditor = () => import("./field-editor").then((module) => (loaded = module));

/**
 * Where a click in the text read stands in the Markdown: the words of the text node under the pointer, found in the
 * Markdown with the same count of equal text nodes before them. Link and image destinations and reference definitions
 * are not visible text, so the search skips them: a click on a link's words never lands in its address.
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
    if (index < 0) return;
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
  let root: HTMLDivElement | undefined;
  let trigger: HTMLButtonElement | undefined;
  // While the editor loads, the field edits on its own: the text so far and the caret in it. The editor takes both.
  let text = "";
  let caret = 0;
  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  /** Puts `insert` at the caret (after deleting `back` characters before it) and tells the host. */
  const edit = (insert: string, back = 0) => {
    const from = Math.max(0, caret - back);
    const next = text.slice(0, from) + insert + text.slice(caret);
    // the editor's own rule: only growth beyond the limit is refused
    if (next.length > limit() && next.length > text.length) return;
    text = next;
    caret = from + insert.length;
    props.onChange(text);
  };
  const begin = (at: number) => {
    text = props.value;
    caret = Math.min(at, text.length);
  };
  const load = async () => {
    if (loaded) return setState("edit");
    // the focus waits in the frame (the button or the retry leave), so what the person types meanwhile reaches the
    // field; a focus that went elsewhere stays there
    const active = document.activeElement;
    if (!active || active === document.body || root?.contains(active)) root?.focus();
    setState("loading");
    try {
      await loadEditor();
      if (alive) setState("edit");
    } catch {
      if (alive) setState("failed");
    }
  };
  const start = (at?: number) => {
    if (disabled() || state() === "loading" || state() === "edit") return;
    if (state() === "read") begin(at ?? props.value.length);
    void load();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (disabled() || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    const current = state();
    if (current === "read") {
      // Enter and Space press the edit button; a typed letter starts and is the first edit
      if (event.target !== trigger || event.key.length !== 1 || event.key === " ") return;
      event.preventDefault();
      start();
      edit(event.key);
    } else if (current === "loading") {
      const insert = event.key === "Enter" ? "\n" : event.key.length === 1 ? event.key : undefined;
      if (insert === undefined && event.key !== "Backspace") return;
      event.preventDefault();
      if (insert === undefined) {
        const surrogate = caret > 1 && /[\uDC00-\uDFFF]/.test(text[caret - 1] ?? "");
        edit("", surrogate ? 2 : 1);
      } else edit(insert);
    }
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
        root = element;
        element.addEventListener("keydown", onKeyDown);
        onCleanup(() => element.removeEventListener("keydown", onKeyDown));
      }}
      class="k2-mdfield"
      data-state={state()}
      tabindex={-1}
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
              <Show when={!disabled()}>
                <span class="k2-mdfield-note">
                  <Show
                    when={state() === "failed"}
                    fallback={
                      <Show
                        when={state() === "loading"}
                        fallback={
                          <button
                            ref={trigger}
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
                    <button type="button" class="k2-mdfield-retry" onClick={() => start()}>
                      {t().retry}
                    </button>
                  </Show>
                </span>
              </Show>
            </div>
            {/* The text to read, as text for everyone; a click in it starts editing at the words clicked (the bar's
                button does the same from the keyboard). */}
            <div
              class="k2-mdfield-read"
              ref={(element) => {
                const click = (event: MouseEvent) => {
                  if (disabled() || state() !== "read") return start();
                  start(sourceIndexAt(event, element, props.value));
                };
                element.addEventListener("click", click);
                onCleanup(() => element.removeEventListener("click", click));
              }}
            >
              {content()}
            </div>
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
          caret={caret}
          takesFocus={() => {
            const active = document.activeElement;
            return !active || active === document.body || !!root?.contains(active);
          }}
        />
      </Show>
    </div>
  );
}
