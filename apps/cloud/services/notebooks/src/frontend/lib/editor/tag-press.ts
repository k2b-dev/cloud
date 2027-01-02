/**
 * A press on a tag or on the button for one more. One listener on the editor answers all of them, wherever the tag is
 * drawn: in the text, in a notice, in a cell or in the list of a query. No drawn tag carries a handler that could get lost
 * as it is drawn anew.
 */
import { isolateHistory } from "@codemirror/commands";
import type { EditorSelection, Extension } from "@codemirror/state";
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { hashWordAt, hashWords, normalizeTag } from "@k2b/editor/markdown/lib/tags";
import { tablesIn } from "@k2b/ui/text-editor";
import { createSignal } from "solid-js";
import { repeatsPress } from "../../[id]/_components/editor/early-input";
import { navigateToNotebookNote } from "../soft-navigation";
import { openTagMenu } from "../tag-menu";
import { cellIn, tagButtonName } from "./tag-inline";
import { pickTag } from "./tag-picker";

/** A pointer that moved further than this between press and click selected text. */
const CLICK_SLOP_PX = 4;
/** The tags under the title are links to their notes, no part of the text. */
const PRESSED = ".cm-tag, .cm-tag-add, a.nb-tag:not(.nb-head *)";

/** The part of the source that a tag may take a space from: its line, or the text of its cell or notice. */
type Bounds = { from: number; to: number };

/** Where the source of a drawn block with tags begins now; none for a tag of the text itself. */
const blockStart = (view: EditorView, element: HTMLElement): number | undefined => {
  if (element.dataset.from !== undefined) return Number(element.dataset.from) - Number(element.dataset.offset);
  const wrap = element.closest<HTMLElement>(".k2b-ste-table");
  const cell = element.closest<HTMLElement>("[data-r][data-c]");
  if (!wrap || !cell) return undefined;
  const start = view.posAtDOM(wrap);
  const table = tablesIn(view.state).find(({ from }) => from === start);
  return table && cellIn(table, Number(cell.dataset.r), Number(cell.dataset.c))?.from;
};

/** Where the pressed element stands in the note, and the part of the source around it. */
const placeOf = (view: EditorView, element: HTMLElement): { at: number; bounds: Bounds } | null => {
  if (element.dataset.offset === undefined) {
    const at = view.posAtDOM(element);
    return { at, bounds: view.state.doc.lineAt(at) };
  }
  const start = blockStart(view, element);
  if (start === undefined) return null;
  return { at: start + Number(element.dataset.offset), bounds: { from: start, to: start + Number(element.dataset.length) } };
};

/** The tag of this name that begins at `at`, if it still stands there. */
const tagAt = (view: EditorView, at: number, name: string) => {
  if (at < 0 || at > view.state.doc.length) return null;
  const line = view.state.doc.lineAt(at);
  const word = hashWordAt(line.text, at - line.from);
  return word?.name === name ? { from: at, to: line.from + word.to } : null;
};

/** Takes the tag and the one space that parted it from its neighbours. */
const removeTag = (view: EditorView, at: number, name: string, bounds: Bounds) => {
  const tag = tagAt(view, at, name);
  if (!tag || view.state.readOnly) return;
  const { doc } = view.state;
  const { from, to } = tag;
  const right = to < bounds.to && doc.sliceString(to, to + 1) === " ";
  const left = !right && from > bounds.from && doc.sliceString(from - 1, from) === " " && doc.sliceString(bounds.from, from).trim() !== "";
  view.dispatch({
    changes: { from: from - Number(left), to: to + Number(right) },
    annotations: isolateHistory.of("full"),
    userEvent: "delete",
  });
  view.focus();
};

class TagPresses {
  private press: { x: number; y: number; selection: EditorSelection } | null = null;
  private touch = false;
  private listening = new AbortController();
  /** The tag whose menu is open. It moves with the text, and the menu goes with the tag. */
  private open: { at: number; name: string; bounds: Bounds; close: () => void } | null = null;
  private writable = createSignal(false);

  constructor(
    readonly view: EditorView,
    private notebookId: string,
    private locale: string,
  ) {
    this.writable[1](!view.state.readOnly);
    const capture = { capture: true, signal: this.listening.signal };
    view.dom.addEventListener(
      "pointerdown",
      (event) => {
        this.touch = event.pointerType === "touch";
      },
      capture,
    );
    view.dom.addEventListener("mousedown", this.down, capture);
    view.dom.addEventListener("click", this.click, capture);
    view.dom.addEventListener("keydown", this.key, capture);
  }

  private pressed(event: Event): HTMLElement | null {
    const element = event.target instanceof Element ? event.target.closest<HTMLElement>(PRESSED) : null;
    return element && !element.closest(".cm-tooltip") ? element : null;
  }

  private down = (event: MouseEvent) => {
    this.press = null;
    const element = this.pressed(event);
    if (!element || event.button !== 0) return;
    // A mouse press on a tag of the text goes on to the editor, so a drag from there selects. Elsewhere, and for a finger,
    // no caret is set: a cell stays closed.
    if (!this.touch && element.matches(".cm-tag") && element.dataset.offset === undefined) {
      this.press = { x: event.clientX, y: event.clientY, selection: this.view.state.selection };
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  private click = (event: MouseEvent) => {
    const element = this.pressed(event);
    const start = this.press;
    this.press = null;
    if (!element || event.button !== 0) return;
    // The link of a tag in a query opens in a new tab as any link.
    if (element.matches("a") && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
    event.preventDefault();
    event.stopPropagation();
    if (start && event.detail > 0) {
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > CLICK_SLOP_PX) return;
      if (start.selection.main.to <= this.view.state.doc.length) this.view.dispatch({ selection: start.selection });
    }
    this.act(element);
  };

  /** The keys of a button belong to the button, not to the text around it. */
  private key = (event: KeyboardEvent) => {
    if (this.pressed(event) && ["Enter", " "].includes(event.key)) event.stopPropagation();
  };

  private act(element: HTMLElement) {
    if (element.matches(".cm-tag-add")) {
      if (this.view.state.readOnly) return;
      const place = placeOf(this.view, element);
      if (place) pickTag(this.view, element, place.at, (element.dataset.group ?? "").split(" "), this.notebookId);
      return;
    }
    const name = element.dataset.tag ?? normalizeTag(element.textContent ?? "");
    const place = element.matches(".cm-tag") ? placeOf(this.view, element) : null;
    this.show(element, name, place);
  }

  private show(anchor: Parameters<typeof openTagMenu>[0]["anchor"], name: string, place: { at: number; bounds: Bounds } | null) {
    const { view } = this;
    this.open?.close();
    const before = view.dom.ownerDocument.activeElement;
    const repeated = repeatsPress();
    const own = place && tagAt(view, place.at, name) ? { ...place, name, close: () => {} } : null;
    const close = openTagMenu({
      notebookId: this.notebookId,
      tag: name,
      anchor,
      page: view.dom,
      follow: (href) => void navigateToNotebookNote(href),
      remove: own ? { allowed: this.writable[0], run: () => removeTag(view, own.at, name, own.bounds) } : undefined,
      // A cell or the text that had the focus gets it back; for a reader it is the tag, or what stands there now.
      returnFocus: () =>
        before instanceof HTMLElement && before.isConnected && before !== document.body
          ? before
          : anchor instanceof HTMLElement && anchor.isConnected && !repeated
            ? anchor
            : undefined,
      onClose: () => {
        if (this.open === own) this.open = null;
      },
    });
    if (own) {
      own.close = close;
      this.open = own;
    }
  }

  /**
   * Opens the menu of a tag by its place in the source: the `nth` with this name for assistive technology in the line at
   * `from`. For a press from before the editor stood there, whose tag may show its source by now.
   */
  openAt(from: number, label: string, nth: number): boolean {
    const { view } = this;
    const line = view.state.doc.lineAt(Math.min(from, view.state.doc.length));
    const word = hashWords(line.text).filter(({ name, starts }) => starts && tagButtonName(name, this.locale) === label)[nth];
    if (!word) return false;
    const at = line.from + word.from;
    const spot = this.spotOf(at);
    if (!spot) return false;
    this.show(spot.anchor, word.name, { at, bounds: spot.bounds });
    return true;
  }

  /** The cell that holds this position, or the position itself. */
  private spotOf(at: number) {
    const { view } = this;
    const table = tablesIn(view.state).find(({ from, to }) => from <= at && at <= to);
    if (table) {
      const wrap = [...view.contentDOM.querySelectorAll<HTMLElement>(".k2b-ste-table")].find((wrap) => view.posAtDOM(wrap) === table.from);
      for (const cell of wrap?.querySelectorAll<HTMLElement>(".k2b-ste-cell[data-r][data-c]") ?? []) {
        const source = cellIn(table, Number(cell.dataset.r), Number(cell.dataset.c));
        if (source && source.from <= at && at <= source.to) return { anchor: cell, bounds: { from: source.from, to: source.to } };
      }
    }
    const box = view.coordsAtPos(at);
    return (
      box && {
        anchor: { getBoundingClientRect: () => view.coordsAtPos(Math.min(at, view.state.doc.length)) ?? box },
        bounds: view.state.doc.lineAt(at),
      }
    );
  }

  update(update: ViewUpdate) {
    if (update.startState.readOnly !== update.state.readOnly) this.writable[1](!update.state.readOnly);
    const { open } = this;
    if (!open || !update.docChanged) return;
    open.at = update.changes.mapPos(open.at, 1);
    open.bounds = { from: update.changes.mapPos(open.bounds.from, -1), to: update.changes.mapPos(open.bounds.to, 1) };
    // Somebody took the tag away or wrote it anew, so its menu stands for nothing any more.
    if (!tagAt(update.view, open.at, open.name)) queueMicrotask(open.close);
  }

  destroy() {
    this.listening.abort();
    this.open?.close();
  }
}

const plugins = new WeakMap<EditorView, TagPresses>();

export const tagPresses = (notebookId: string, locale: string): Extension =>
  ViewPlugin.define((view) => {
    const presses = new TagPresses(view, notebookId, locale);
    plugins.set(view, presses);
    return {
      update: (update) => presses.update(update),
      destroy: () => {
        if (plugins.get(view) === presses) plugins.delete(view);
        presses.destroy();
      },
    };
  });

/** See `TagPresses.openAt`. */
export const openTagAt = (view: EditorView, from: number, label: string, nth: number): boolean =>
  plugins.get(view)?.openAt(from, label, nth) ?? false;
