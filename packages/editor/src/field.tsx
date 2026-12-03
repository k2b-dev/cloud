import { i18n } from "@k2b/stdlib";
import { Prose, useLocale } from "@k2b/ui/v2";
import { createSignal, onCleanup, Show } from "solid-js";
import { Dynamic } from "solid-js/web";

/**
 * A Markdown field that reads formatted and loads the editor only to edit (`@k2b/editor/field`). Its first picture,
 * also the server's, is the Markdown as formatted text (`Prose`) in a frame as tall as the editor will be; the formatting
 * bar stands there already, dimmed. Focus by Tab, then Enter or any typed key, or a click, loads the editor's code and
 * puts the editor in the same place: the frame keeps its height, the bar says "loading" meanwhile, keys typed then arrive
 * in the editor, and a click places the caret at the words clicked. A load that fails says so in the bar with a retry; the
 * text stays as it is. This entry imports only `@k2b/ui/v2` and `@k2b/stdlib`: the editor comes with the first edit.
 * Styles: `@k2b/editor/field.css`.
 */

export const markdownFieldMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      edit: "Click to edit",
      editLabel: ({ label }: { label: string }) => `${label}, Markdown. Press Enter to edit.`,
      loading: "Loading editor …",
      failed: "Not loaded",
      retry: "Try again",
      empty: "Nothing here yet.",
    },
    de: {
      edit: "Zum Bearbeiten klicken",
      editLabel: ({ label }: { label: string }) => `${label}, Markdown. Enter zum Bearbeiten.`,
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
  /** The Markdown the field shows and edits. */
  value: string;
  /** Each change while editing. */
  onChange: (value: string) => void;
  /** What an empty editor says. */
  placeholder?: string;
  /** Visible lines of text; the frame keeps this height in every state, longer text scrolls inside. 8 by default. */
  rows?: number;
  /** Characters at most; 100 000 by default. */
  maxLength?: number;
  /** Shows the text only: the editor never loads. */
  disabled?: boolean;
};

/** What the editor module offers; loaded on the first edit. */
type EditorModule = typeof import("./field-editor");
let loaded: EditorModule | undefined;
/** The editor's code, loaded once for every field on the page. */
const loadEditor = () => import("./field-editor").then((module) => (loaded = module));

/**
 * The place of a click in the text read: the words of the text node under the pointer, the offset in them, and how many
 * text nodes with the same words come before it. The editor finds the same words in the Markdown and puts its caret
 * there; formatted text and its source differ in spacing, so a point on the screen would miss.
 */
export type Spot = { text: string; offset: number; nth: number };

const spotAt = (event: MouseEvent): Spot | undefined => {
  const read = event.currentTarget;
  if (!(read instanceof HTMLElement)) return;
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
  return { text: node.data, offset, nth };
};

const FORMATS = ["bold", "italic", "code", "link", "h-1", "h-2", "h-3", "list", "list-numbers", "quote"] as const;

/** A Markdown field that loads its editor with the first edit; see the module comment. */
export function MarkdownField(props: MarkdownFieldProps) {
  const locale = useLocale();
  const t = () => markdownFieldMessages.resolve([locale()]).t;
  const [state, setState] = createSignal<"read" | "loading" | "edit" | "failed">("read");
  // Keys typed and the place clicked while the editor loads: the editor takes them when it stands.
  let typed = "";
  let spot: Spot | undefined;
  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  const start = async (at?: Spot) => {
    if (props.disabled || state() === "loading" || state() === "edit") return;
    spot = at;
    if (loaded) return setState("edit");
    setState("loading");
    try {
      await loadEditor();
      if (alive) setState("edit");
    } catch {
      if (alive) setState("failed");
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (props.disabled || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      void start();
    } else if (event.key.length === 1) {
      event.preventDefault();
      typed += event.key;
      void start();
    }
  };
  const rows = () => props.rows ?? 8;
  const text = () => (
    <Show when={props.value.trim()} fallback={<p class="k2-mdfield-empty">{props.placeholder ?? t().empty}</p>}>
      <Prose markdown={props.value} />
    </Show>
  );
  return (
    <div class="k2-mdfield" data-state={state()} style={{ "--k2-mdfield-rows": String(rows()) }}>
      <Show
        when={state() === "edit" && loaded}
        fallback={
          <>
            {/* The dimmed formats and the hint are for the eye (the text's own name says Enter edits); loading and a
                failure are said to everyone. */}
            <div class="k2-mdfield-bar">
              <span class="k2-mdfield-formats" aria-hidden="true">
                {FORMATS.map((icon) => (
                  <i class={`ti ti-${icon}`} />
                ))}
              </span>
              <Show when={!props.disabled}>
                <span class="k2-mdfield-note">
                  <Show
                    when={state() === "failed"}
                    fallback={
                      <Show when={state() === "loading"} fallback={<span aria-hidden="true">{t().edit}</span>}>
                        <span class="k2-mdfield-spin" aria-hidden="true" />
                        <span role="status">{t().loading}</span>
                      </Show>
                    }
                  >
                    <span class="k2-mdfield-failed" role="alert">
                      <i class="ti ti-alert-circle" aria-hidden="true" />
                      {t().failed}
                    </span>
                    <button type="button" class="k2-mdfield-retry" onClick={() => void start()}>
                      {t().retry}
                    </button>
                  </Show>
                </span>
              </Show>
            </div>
            {/* The text to read: one focus stop that opens the editor; the text itself stays as it is. Disabled, it
                is the text alone. */}
            <Show when={!props.disabled} fallback={<div class="k2-mdfield-read">{text()}</div>}>
              <div
                class="k2-mdfield-read"
                role="button"
                tabindex={0}
                aria-label={t().editLabel({ label: props.label })}
                aria-busy={state() === "loading" ? "true" : undefined}
                onKeyDown={onKeyDown}
                onClick={(event) => void start(spotAt(event))}
              >
                {text()}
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
          maxLength={props.maxLength ?? 100_000}
          locale={locale()}
          typed={typed}
          spot={spot}
          onTaken={() => {
            typed = "";
            spot = undefined;
          }}
        />
      </Show>
    </div>
  );
}
