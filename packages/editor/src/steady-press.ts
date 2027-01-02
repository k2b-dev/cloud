import { EditorSelection, type Extension, Prec } from "@codemirror/state";
import { EditorView, type PluginValue, ViewPlugin, type ViewUpdate } from "@codemirror/view";

type Point = { x: number; y: number };
/** What stands below the pointer, and where it is drawn. */
type Below = Point & { pos: number };

/** After the text moved, a pointer that went less than this many pixels has not gone on. */
const GOES_ON = 5;
/** CodeMirror's own distance from which a press inside a selection is a drag. */
const DRAGS_SELECTION = 10;

const apart = (a: Point, b: Point) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const pointOf = (event: MouseEvent): Point => ({ x: event.clientX, y: event.clientY });

/** How far the text and everything around it is scrolled: what a scroll moves has not moved by itself. */
const scrolled = (view: EditorView): Point => {
  let x = 0;
  let y = 0;
  for (let element: Element | null = view.contentDOM; element; element = element.parentElement) {
    x += element.scrollLeft;
    y += element.scrollTop;
  }
  return { x, y };
};

const inText = (view: EditorView, point: Point): Below => {
  const pos = view.posAtCoords(point, false);
  const drawn = view.coordsAtPos(pos);
  return { pos, x: drawn?.left ?? 0, y: drawn?.top ?? 0 };
};

/** In the input field of a table the browser selects, and the table moves the caret along with the text of the cell. */
const inCell = (view: EditorView): Below => {
  const { focusNode, focusOffset = 0 } = view.contentDOM.ownerDocument.getSelection() ?? {};
  if (!focusNode) return { pos: 0, x: 0, y: 0 };
  const caret = view.contentDOM.ownerDocument.createRange();
  caret.setStart(focusNode, focusOffset);
  const drawn = caret.getClientRects()[0] ?? (focusNode instanceof Element ? focusNode : focusNode.parentElement)?.getBoundingClientRect();
  return { pos: 0, x: drawn?.left ?? 0, y: drawn?.top ?? 0 };
};

/** One press of the mouse button in the text or in a cell, from the button going down until it is up again. */
class Press {
  private readonly win: Window;
  private readonly start: Point;
  /** The pressed place in the text. */
  private place: number;
  /** Where the pointer was last seen, and what stood below it then. */
  private pointer: Point;
  private below: Below = { pos: 0, x: 0, y: 0 };
  private scroll: Point = { x: 0, y: 0 };
  /** Where the pointer stood when the text moved below it, until it goes on from there. */
  private stood: Point | null = null;
  private textMoved = false;
  private dragged = false;
  private atRelease: EditorSelection | null = null;
  /** In a cell: what waits until the browser has done its part of the event. */
  private waiting: (() => void) | undefined;

  constructor(
    readonly view: EditorView,
    event: MouseEvent,
    private readonly look: typeof inText,
    private readonly ended: () => void,
  ) {
    this.win = view.contentDOM.ownerDocument.defaultView ?? window;
    this.start = this.pointer = pointOf(event);
    if (look === inCell) this.afterBrowser();
    else this.see(this.start);
    this.place = this.below.pos;
    const { win } = this;
    win.addEventListener("mousemove", this.move, true);
    win.addEventListener("mousemove", this.selected);
    win.addEventListener("scroll", this.scrolls, true);
    win.addEventListener("mouseup", this.release, true);
    win.addEventListener("mouseup", this.released);
  }

  end() {
    const { win } = this;
    win.removeEventListener("mousemove", this.move, true);
    win.removeEventListener("mousemove", this.selected);
    win.removeEventListener("scroll", this.scrolls, true);
    win.removeEventListener("mouseup", this.release, true);
    win.removeEventListener("mouseup", this.released);
    this.waiting = undefined;
    this.ended();
  }

  /** A change of the document. The page still shows the text as it was before it. */
  update({ changes }: ViewUpdate) {
    this.catchUp();
    this.place = changes.mapPos(this.place);
    this.below.pos = changes.mapPos(this.below.pos);
  }

  private see(pointer: Point) {
    this.pointer = pointer;
    this.below = this.look(this.view, pointer);
    this.scroll = scrolled(this.view);
  }

  /** The browser selects after an event, also after a cancelled one. `keep` then puts back what it should not change. */
  private afterBrowser(keep?: "selection" | "start") {
    const { pointer } = this;
    const selection = keep && this.view.contentDOM.ownerDocument.getSelection();
    const { anchorNode, anchorOffset = 0, focusNode, focusOffset = 0 } = selection || {};
    this.waiting = () => {
      const [end, offset] = keep === "selection" ? [focusNode, focusOffset] : [selection?.focusNode, selection?.focusOffset];
      if (selection && anchorNode?.isConnected && end?.isConnected) selection.setBaseAndExtent(anchorNode, anchorOffset, end, offset ?? 0);
      this.see(pointer);
    };
    setTimeout(() => this.catchUp());
  }

  private catchUp() {
    const { waiting } = this;
    this.waiting = undefined;
    waiting?.();
  }

  /** Whether what was below the pointer, now `by` further, still stands there. */
  private stays(by: Point) {
    const now = this.look(this.view, { x: this.pointer.x + by.x, y: this.pointer.y + by.y });
    return now.pos === this.below.pos && apart(now, { x: this.below.x + by.x, y: this.below.y + by.y }) < 1;
  }

  private notice() {
    this.catchUp();
    if (this.stays({ x: 0, y: 0 })) return;
    const scroll = scrolled(this.view);
    if (this.stays({ x: this.scroll.x - scroll.x, y: this.scroll.y - scroll.y })) return;
    this.textMoved = true;
    this.stood = this.pointer;
  }

  private readonly move = (event: MouseEvent) => {
    if (event.buttons === 0) return this.end();
    this.notice();
    const pointer = pointOf(event);
    const holds = this.stood !== null && apart(pointer, this.stood) < GOES_ON;
    if (holds) {
      // CodeMirror would select from the pressed place to whatever the pointer stands on now.
      event.stopPropagation();
    } else {
      this.stood = null;
      this.dragged ||= apart(pointer, this.start) >= DRAGS_SELECTION;
    }
    if (this.look === inCell) {
      this.pointer = pointer;
      // Chromium goes on from the start it chose itself, which is not where the pressed place is now.
      this.afterBrowser(holds ? "selection" : this.textMoved ? "start" : undefined);
    } else if (holds) this.see(pointer);
  };

  /** After CodeMirror selected, so what its selection moves is not taken for a move of the text. */
  private readonly selected = (event: MouseEvent) => {
    if (this.look === inText) this.see(pointOf(event));
  };

  private readonly scrolls = () => {
    this.notice();
    this.see(this.pointer);
  };

  private readonly release = () => {
    this.notice();
    this.atRelease = this.view.state.selection;
  };

  /**
   * When the press began inside a selection, CodeMirror places the caret only now, and reads its end from where the
   * press was in the window. If the text moved since, that is a selection up to there.
   */
  private readonly released = ({ shiftKey, ctrlKey, metaKey }: MouseEvent) => {
    const { view, atRelease } = this;
    this.end();
    if (this.look !== inText || !this.textMoved || !atRelease || view.state.selection.eq(atRelease)) return;
    const place = Math.min(this.place, view.state.doc.length);
    const selection = this.dragged || shiftKey || ctrlKey || metaKey ? atRelease : EditorSelection.cursor(place);
    view.dispatch({ selection, userEvent: "select.pointer" });
  };
}

class SteadyPress implements PluginValue {
  private press: Press | undefined;

  constructor(private readonly view: EditorView) {
    view.contentDOM.addEventListener("mousedown", this.inTable);
  }

  begin(event: MouseEvent, view = this.view, look = inText) {
    this.press?.end();
    this.press = new Press(view, event, look, () => {
      this.press = undefined;
    });
  }

  /** CodeMirror leaves a press in a drawn table to the table: to its cell, or to the small editor of its source. */
  private readonly inTable = (event: MouseEvent) => {
    const { target } = event;
    if (event.button !== 0 || !(target instanceof Element)) return;
    const editor = target.closest<HTMLElement>(".cm-editor");
    const view = editor && EditorView.findFromDOM(editor);
    if (view && view !== this.view) this.begin(event, view);
    // The table itself takes a press on a cell; only in its open input field, and in the line above it, the browser selects.
    else if (target.closest(".k2b-ste-field, .k2b-ste-line-input") || (target.closest(".k2b-ste-cell") && !event.defaultPrevented))
      this.begin(event, this.view, inCell);
  };

  update(update: ViewUpdate) {
    if (update.docChanged && this.press?.view === this.view) this.press.update(update);
  }

  destroy() {
    this.view.contentDOM.removeEventListener("mousedown", this.inTable);
    this.press?.end();
  }
}

const plugin = ViewPlugin.fromClass(SteadyPress);

/**
 * Keeps a click a click when the text moves below the pressed mouse button, such as when another person adds a line
 * above. CodeMirror keeps the pressed place in the text but reads the other end of the selection from the pointer, so
 * the next pixel would select everything in between, and the next letter would replace it. While the pointer stays
 * within a few pixels of where the text moved, the selection therefore stays as it is; after that CodeMirror selects
 * as always. CodeMirror still makes every selection itself.
 */
export const steadyPress: Extension = [
  plugin,
  // Asked first, because the first extension that answers with a selection of its own ends the question.
  Prec.highest(
    EditorView.mouseSelectionStyle.of((view, event) => {
      if (event.button === 0) view.plugin(plugin)?.begin(event);
      return null;
    }),
  ),
];
