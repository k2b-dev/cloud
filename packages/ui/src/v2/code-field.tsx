import { isComposingKey } from "@k2b/stdlib/browser";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  Index,
  type JSX,
  on,
  onCleanup,
  onMount,
  children as resolveChildren,
  Show,
} from "solid-js";
import { isServer } from "solid-js/web";
import { showPopover } from "../internal/top-layer";
import { type PlaceRect, placeBelow } from "./behavior/place";
import { useField } from "./controls";
import { custom, Icon } from "./marks";
import { safeProps } from "./safe-props";

/** Where the caret stands, as a person reads it: the line and the character in it, both from 1. */
export type CodeFieldCaret = { line: number; column: number };

/** A popup at a place in the text, such as the suggestions of a completion. */
export type CodeFieldPopup = {
  /** The place in the text (a string offset, as `onInput`'s caret): the popup stands under its line, at its column. */
  at: number;
  /** What it holds: its choices (`CodeField.Option`), whose keys the app handles in `onKeyDown`. */
  content: JSX.Element;
  /** The `id` of the option the keys point at; assistive technology hears it while the focus stays in the field. */
  active?: string;
  /**
   * A line under the choices, in the small type: where they come from and the keys that take one, such as "Felder von
   * rechnungen · ↵ einsetzen · Esc schließen". It describes the list and, while the popup is open, the text field
   * (beside its own descriptions), where the focus stays.
   */
  foot?: JSX.Element;
};

/** What a `ref` of a `CodeField` can do. */
export type CodeFieldHandle = {
  /** Puts the focus into the field. */
  focus: () => void;
  /** Selects from `start` to `end` (string offsets); without `end` the caret stands at `start`. */
  setSelection: (start: number, end?: number) => void;
  /**
   * Puts `text` in place of `from` to `to` (string offsets) as if it were typed, such as a chosen completion: the caret
   * stands after it, `onInput` follows, and the browser's undo takes it back. A "\r\n" in it counts as "\n". On a field
   * that is read only it does nothing.
   */
  replace: (from: number, to: number, text: string) => void;
};

/** What `onInput` says beside the text. */
export type CodeFieldInput = {
  /**
   * An input method (IME) is still composing a character: the text shows it, but it may still change. Wait with work
   * such as suggestions until a call without it, which comes once the character is done.
   */
  composing: boolean;
};

export type CodeFieldProps = {
  /**
   * The text. The server sends it as the field's text; the app keeps it and sets it back from `onInput`. Line ends
   * count as "\n": a "\r\n" or "\r" becomes one, and every offset (`onInput`, `setSelection`, `popup.at`) is one in
   * that text. A new value that comes while an input method composes waits until the character is done.
   */
  value: string;
  /**
   * Called on every change with the text and the caret's place in it (a string offset), and once more without
   * `composing` when an input method has finished a character.
   */
  onInput?: (value: string, caret: number, input: CodeFieldInput) => void;
  /** The field's name for assistive technology, where no `Field` names it. */
  label?: string;
  /** The text can be read, selected and copied, not changed. */
  readOnly?: boolean;
  /**
   * Draws one line of the text, such as its words in the colours of their kind; it is called once for every line, with
   * its text and its index from 0, and draws exactly that text, in spans. A mark under a word (a mistake) is the
   * span's own: the line leaves it room below. Without it the text stands plain.
   */
  line?: (text: string, index: number) => JSX.Element;
  /** The line (from 1, as `onCaret` counts) whose number stands in the colour of an error, such as a failed query's. */
  markedLine?: number;
  /**
   * The field is the area it stands in, without its own frame: no edge, corners or card, from one side of its place to
   * the other, such as a console whose page is the editor. The place draws the lines around it. The caret shows the
   * focus; a wrong field has a line of 1 px inside, in the colour of an error.
   */
  plain?: boolean;
  /** The lines the field shows at least: 3 by default. */
  rows?: number;
  /** The lines it grows to with its text before it scrolls: 18 by default. */
  maxRows?: number;
  /** Called when the caret moves, with its line and character (an emoji is one character), for "Zeile 3, Zeichen 14". */
  onCaret?: (caret: CodeFieldCaret) => void;
  /**
   * Sees every key first, also while a popup is open: `preventDefault` keeps the key from the field (↑ ↓ Enter Tab
   * Escape for the popup, ⌘ or Ctrl + Enter to run). A key that composes a character (IME) never comes here.
   */
  onKeyDown?: (event: KeyboardEvent) => void;
  /** What Tab types where `onKeyDown` does not take it: two spaces by default. After Escape, Tab leaves the field. */
  tabInserts?: string;
  /** A popup under a place in the text, such as a completion's suggestions; the focus stays in the field. */
  popup?: CodeFieldPopup;
  /** The `id` of a text that describes the field, such as the error of a query shown beside it. */
  describedBy?: string;
  /**
   * A row at the foot of the field, inside its frame under a line, in the small type of the interface: such as "Nur
   * lesen" and where the caret stands. Its parts stand in a row; of several, the last stands at the end.
   */
  foot?: JSX.Element;
  /** The field's `focus`, `setSelection` and `replace`. */
  ref?: CodeFieldHandle | ((handle: CodeFieldHandle) => void);
};

/** Every line is this high, in the field, its numbers and its drawing alike. */
const LINE = 21;
/** The room a popup keeps from the window's edges, as every v2 popover does. */
const EDGE = 8;

let graphemes: Intl.Segmenter | undefined;
/** The characters of a text as a person counts them: an emoji of several code points is one. */
const characters = (text: string) => {
  if (typeof Intl === "undefined" || !("Segmenter" in Intl)) return [...text].length;
  graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let count = 0;
  for (const _ of graphemes.segment(text)) count++;
  return count;
};

/** The text with every line end as "\n", as a text field holds it. */
const lineFeeds = (text: string) => text.replace(/\r\n?/g, "\n");

/** The line and character of a string offset, both from 1. */
export const caretOf = (text: string, offset: number): CodeFieldCaret => {
  const before = text.slice(0, Math.max(0, Math.min(offset, text.length)));
  const start = before.lastIndexOf("\n") + 1;
  let line = 1;
  for (let at = before.indexOf("\n"); at >= 0; at = before.indexOf("\n", at + 1)) line++;
  return { line, column: characters(before.slice(start)) + 1 };
};

/**
 * A field of code or a formula: a text of several lines in the mono type, each line 21 px high and numbered at its
 * start, drawn by the app (`line`) over a real text field that holds the caret, the selection and the keys. From
 * 1024 px the lines do not wrap and the field scrolls sideways; on the phone they wrap, the field and its drawing alike,
 * and a number stands at the top of its wrapped line. It shows `rows` lines at least and grows to `maxRows`, then
 * scrolls, numbers and drawing together. A popup (`popup`) stands under a place in the text, with a foot under its
 * choices; a row at the field's foot (`foot`) stands inside its frame. `line` draws its words with `CodeField.Token`.
 */
export const CodeField = /* @__PURE__ */ Object.assign((incoming: CodeFieldProps) => <CodeFieldFrame {...incoming} />, {
  /**
   * A word of a line in the colour of its kind, and a mistake's wavy line under it (`mistake`), such as the place a
   * query failed. Only the colour changes: every letter keeps its width, so it stays over the text field's own.
   */
  Token: (props: CodeTokenProps) => (
    <span class="k2-codefield-token" data-kind={props.kind} data-mistake={props.mistake ? "" : undefined}>
      {props.children}
    </span>
  ),
  /**
   * One choice in the popup (`popup.content`), such as a word to complete. `active` marks the choice the keys stand on;
   * name its `id` in `popup.active` too, so a screen reader follows it. A click chooses it, the focus stays in the
   * field.
   */
  Option: (props: CodeOptionProps) => (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the keys stay in the field (aria-activedescendant); the app walks the options in onKeyDown
    <div
      class="k2-mi"
      role="option"
      id={props.id}
      aria-selected={props.active ? "true" : "false"}
      data-highlighted={props.active ? "" : undefined}
      onClick={() => props.onChoose?.()}
    >
      <Show when={props.icon}>
        {(name) => (
          <span class="k2-mi-lead">
            <Icon name={name()} />
          </span>
        )}
      </Show>
      <span class="k2-mi-label">{props.label}</span>
      <Show when={props.detail}>{(detail) => <span class="k2-mi-meta">{detail()}</span>}</Show>
    </div>
  ),
});

export type CodeOptionProps = {
  /** The choice's id, unique on the page: `popup.active` names it while the keys stand on it. */
  id: string;
  /** What the choice puts into the text, or names. */
  label: string;
  /** An icon before it for what kind of thing it is, such as a table or a field's type. */
  icon?: string;
  /** A short word at the end of the row, such as the choice's kind. */
  detail?: string;
  /** Whether the keys stand on this choice. */
  active?: boolean;
  /** Called when the choice is clicked. */
  onChoose?: () => void;
};

export type CodeTokenProps = {
  /**
   * What the word is: its colour. `table` is the name of a table the code reads, or of another thing it names as a
   * whole (a sheet in a formula). Without it the word stands in the text's colour (a mistake alone).
   */
  kind?: "keyword" | "function" | "string" | "number" | "comment" | "operator" | "table";
  /** A wavy line in the colour of an error under the word. */
  mistake?: boolean;
  /** The word's text, exactly as it stands in the line. */
  children: string;
};

const CodeFieldFrame = (incoming: CodeFieldProps) => {
  const props = safeProps(incoming);
  // made once and read from here: a `Show` that read the prop again would make it again, and a hydrating browser
  // would look for nodes the server never sent
  const foot = resolveChildren(() => props.foot);
  // the popup as the app made it, read once per change: each read of the prop makes its choices and its foot again
  const popup = createMemo(() => props.popup);
  const field = useField();
  const popupId = createUniqueId();
  // the app's value with its line ends as the text field keeps them, the one text every offset counts in
  const value = createMemo(() => lineFeeds(props.value));
  // what the field shows: the app's value, and between a key and the app's answer the text that was typed
  const [text, setText] = createSignal(value());
  const lines = createMemo(() => text().split("\n"));
  let area: HTMLTextAreaElement | undefined;
  let scroller: HTMLDivElement | undefined;
  let grid: HTMLDivElement | undefined;

  // While an input method composes a character, the field's text is the browser's: a value the app sets then waits.
  let composing = false;
  // A composition has ended, and its last input may still come (WebKit sends it after the end, Chromium before): the
  // timer finishes it if none comes.
  let ending = 0;
  let waiting = false;
  // what the app heard last, so it hears each change once
  let told = "";
  // A value the app sets (it differs from what was typed) goes into the field; the selection stays where it fits.
  const take = (next: string) => {
    if (composing || ending) {
      waiting = true;
      return;
    }
    setText(next);
    if (!area || area.value === next) return;
    // the next change is the app's to hear again, also when it brings back a text it heard before
    told = "";
    const { selectionStart, selectionEnd, selectionDirection } = area;
    area.value = next;
    area.setSelectionRange(Math.min(selectionStart, next.length), Math.min(selectionEnd, next.length), selectionDirection);
  };
  createEffect(on(value, take, { defer: true }));

  // Every change goes to the app once; the end of a composed character goes once more, without `composing`.
  const tell = () => {
    if (!area) return;
    const now = area.value;
    setText(now);
    const key = `${composing}:${area.selectionEnd}:${now}`;
    if (key !== told) {
      told = key;
      props.onInput?.(now, area.selectionEnd, { composing });
    }
    caretMoved();
  };
  // The finished character goes to the app once, then a value it set meanwhile comes in (unless its answer replaced it).
  const finish = () => {
    clearTimeout(ending);
    ending = 0;
    tell();
    if (waiting) {
      waiting = false;
      take(value());
    }
  };
  const input = () => {
    if (ending) finish();
    else tell();
  };
  onCleanup(() => {
    if (ending) clearTimeout(ending);
  });

  /** The place of the caret's end (where the selection grows or the caret stands). */
  const caretAt = () => (area ? (area.selectionDirection === "backward" ? area.selectionStart : area.selectionEnd) : 0);

  /**
   * The box of a string offset in the window, as high as its line: measured in a copy of its line's plain text laid
   * into the line's own cell, so it wraps as the line does.
   */
  const caretBox = (offset: number): PlaceRect | undefined => {
    const value = text();
    const at = Math.max(0, Math.min(offset, value.length));
    const start = value.lastIndexOf("\n", at - 1) + 1;
    const end = value.indexOf("\n", at);
    const index = caretOf(value, at).line - 1;
    const cell = grid?.querySelectorAll<HTMLElement>(":scope > .k2-codefield-text")[index];
    if (!cell) return undefined;
    const copy = document.createElement("span");
    copy.className = "k2-codefield-measure";
    const mark = document.createElement("span");
    copy.append(value.slice(start, at), mark, value.slice(at, end < 0 ? value.length : end));
    cell.append(copy);
    const top = cell.getBoundingClientRect().top;
    const box = mark.getBoundingClientRect();
    copy.remove();
    return { x: box.left, y: top + Math.floor((box.top - top + 1) / LINE) * LINE, width: 0, height: LINE };
  };

  // The caret's line and character go to the app once per frame, and the field scrolls to keep the caret in view.
  let said = "";
  let frame = 0;
  const caretMoved = () => {
    if (frame || isServer) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!area) return;
      const caret = caretOf(area.value, caretAt());
      const key = `${caret.line}:${caret.column}`;
      if (key !== said) {
        said = key;
        props.onCaret?.(caret);
      }
      if (document.activeElement === area) reveal();
    });
  };
  // (only the browser asks for a frame; the server ends its render with a cleanup too)
  onCleanup(() => {
    if (frame) cancelAnimationFrame(frame);
  });
  const reveal = () => {
    const box = caretBox(caretAt());
    if (!box || !scroller) return;
    const view = scroller.getBoundingClientRect();
    const top = box.y - view.top;
    if (top < 0) scroller.scrollTop += top;
    else if (top + LINE > scroller.clientHeight) scroller.scrollTop += top + LINE - scroller.clientHeight;
    // sideways the numbers stand over the start of the lines, so the caret keeps clear of them
    const numbers = grid?.querySelector<HTMLElement>(":scope > .k2-codefield-num")?.offsetWidth ?? 0;
    const left = box.x - view.left;
    if (left < numbers) scroller.scrollLeft -= numbers - left + LINE;
    else if (left > scroller.clientWidth - LINE) scroller.scrollLeft += left - scroller.clientWidth + LINE;
  };
  onMount(() => {
    const moved = () => {
      if (document.activeElement === area) caretMoved();
    };
    document.addEventListener("selectionchange", moved);
    onCleanup(() => document.removeEventListener("selectionchange", moved));
  });

  /** Types `inserted` over the selection, as a key would: the browser's undo takes it back. */
  const type = (typed: string) => {
    if (!area) return;
    // the field holds "\n" alone, so the caret after the text counts in the same text
    const inserted = lineFeeds(typed);
    if (document.execCommand("insertText", false, inserted)) return;
    area.setRangeText(inserted, area.selectionStart, area.selectionEnd, "end");
    area.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: inserted }));
  };
  // Tab types, so the Tab key alone never leaves the field; after Escape it does (a keyboard is never caught).
  let escaped = false;
  const keyDown = (event: KeyboardEvent) => {
    if (isComposingKey(event)) return;
    props.onKeyDown?.(event);
    if (event.defaultPrevented) return;
    const plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
    if (event.key === "Tab" && plain && !escaped && !props.readOnly) {
      event.preventDefault();
      type(props.tabInserts ?? "  ");
    }
    escaped = event.key === "Escape";
  };

  const handle: CodeFieldHandle = {
    focus: () => area?.focus(),
    setSelection: (start, end = start) => {
      area?.setSelectionRange(start, end);
      caretMoved();
    },
    replace: (from, to, inserted) => {
      // a field that is read only changes for no one, and its focus and selection stay
      if (!area || props.readOnly) return;
      // the browser types only into the field that has the focus
      if (document.activeElement !== area) area.focus({ preventScroll: true });
      area.setSelectionRange(from, to);
      type(inserted);
    },
  };
  const ref = props.ref;
  if (typeof ref === "function") ref(handle);

  // the popup's foot describes the field too: the focus stays in the text field, so that is where it is heard
  const described = () =>
    [field?.described, props.describedBy, popup()?.foot ? `${popupId}-foot` : undefined].filter(Boolean).join(" ") || undefined;
  const rows = () => Math.max(1, props.rows ?? 3);
  return (
    <div
      class="k2-codefield"
      data-k2-part="CodeField"
      data-invalid={field?.invalid ? "" : undefined}
      data-readonly={props.readOnly ? "" : undefined}
      data-plain={props.plain ? "" : undefined}
      // code reads from left to right, also on a page that reads from the right
      dir="ltr"
      style={custom({
        "--k2-codefield-rows": String(rows()),
        "--k2-codefield-max": String(Math.max(rows(), props.maxRows ?? 18)),
        "--k2-codefield-digits": String(Math.max(2, String(lines().length).length)),
      })}
    >
      <div ref={scroller} class="k2-codefield-scroll">
        <div ref={grid} class="k2-codefield-grid">
          {/* the numbers and the drawing are the field's picture; assistive technology reads the text field */}
          <Index each={lines()}>
            {(text, index) => (
              <>
                <span class="k2-codefield-num" data-marked={props.markedLine === index + 1 ? "" : undefined} aria-hidden="true">
                  {index + 1}
                </span>
                <span class="k2-codefield-text" aria-hidden="true">
                  {props.line ? props.line(text(), index) : text()}
                </span>
              </>
            )}
          </Index>
          {/* The textarea's value is its text: the server sends it there (HTML drops one newline at its start, so one
              goes before the value). In the browser the field keeps its value itself while a person types. */}
          <textarea
            ref={(element) => {
              area = element;
              if (!isServer && element.value !== value()) element.value = value();
            }}
            class="k2-codefield-input"
            id={field?.control}
            name={field?.name}
            required={field?.required || undefined}
            aria-label={field?.label ? undefined : props.label}
            aria-describedby={described()}
            aria-invalid={field?.invalid ? "true" : undefined}
            aria-multiline="true"
            aria-controls={popup() ? popupId : undefined}
            aria-autocomplete={popup() ? "list" : undefined}
            aria-activedescendant={popup()?.active}
            readOnly={props.readOnly}
            rows={1}
            spellcheck={false}
            autocapitalize="off"
            autocomplete="off"
            autocorrect="off"
            translate="no"
            onInput={input}
            onCompositionStart={() => {
              if (ending) finish();
              composing = true;
            }}
            onCompositionEnd={() => {
              composing = false;
              // its last input finishes it where one follows; otherwise the end of this task does
              ending = window.setTimeout(finish, 0);
            }}
            // On the element itself: Solid's own listener stands on the document, where a dialog around the field has
            // taken the Escape already that closes the popup.
            on:keydown={keyDown}
            onFocus={caretMoved}
            // the field is as large as its text and never scrolls itself: the box around it scrolls the picture too
            onScroll={(event) => {
              event.currentTarget.scrollTop = 0;
              event.currentTarget.scrollLeft = 0;
            }}
          >
            {isServer ? `\n${value()}` : undefined}
          </textarea>
        </div>
      </div>
      <Show when={foot()}>
        <div class="k2-codefield-foot">{foot()}</div>
      </Show>
      <Show when={popup()}>{(open) => <CodePopup id={popupId} popup={open()} at={() => caretBox(open().at)} text={text} />}</Show>
    </div>
  );
};

/**
 * The popup under a place in the text: a listbox's surface in the top layer, placed and flipped as v2 popovers are. The
 * listbox holds the options alone; a foot stands under it, outside the list, and describes it.
 */
const CodePopup = (props: { id: string; popup: CodeFieldPopup; at: () => PlaceRect | undefined; text: () => string }) => {
  let element: HTMLDivElement | undefined;
  // made once and read from here: reading the slot again would make it again
  const foot = resolveChildren(() => props.popup.foot);
  onMount(() => {
    if (!element) return;
    showPopover(element);
    const placing = placeBelow(props.at, element, { gap: 4, edge: EDGE });
    createEffect(on([() => props.popup.at, props.text], () => placing.place(), { defer: true }));
    onCleanup(() => placing.stop());
  });
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the surface only keeps a press from taking the focus; its listbox is the control
    <div
      ref={element}
      popover="manual"
      class="k2-menu"
      data-listbox=""
      data-keep-focus=""
      data-k2-part="CodeField.popup"
      // a press on an option keeps the focus in the field, where the keys and the caret are
      onMouseDown={(event) => event.preventDefault()}
    >
      <div id={props.id} class="k2-codefield-options" role="listbox" aria-describedby={foot() ? `${props.id}-foot` : undefined}>
        {props.popup.content}
      </div>
      <Show when={foot()}>
        <div id={`${props.id}-foot`} class="k2-codefield-popfoot">
          {foot()}
        </div>
      </Show>
    </div>
  );
};
