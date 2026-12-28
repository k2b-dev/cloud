import { Annotation, Transaction } from "@codemirror/state";
import { type BlockInfo, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { pageMoves } from "./lib/page-moves";

/**
 * The note page's arrangement: CodeMirror grows inside the page's scroll area
 * and insets the text by 1rem, also on a phone. The reading column centers in
 * the rest.
 */
const noteScrollerTheme = EditorView.theme({
  // WebKit can position completions absolutely. On a short note the menu
  // extends below the editor, inside the page scroll area.
  "&.cm-editor": { overflow: "visible" },
  ".cm-scroller": { width: "100%", minHeight: "100%", padding: "1rem" },
  // The page scrolls, not CodeMirror. Clipping sideways makes the scroller no
  // scroll container, so CodeMirror cannot shift the text sideways to follow
  // a caret behind spaces that hang past the column (see `richFontCSS`).
  "&.cm-editor .cm-scroller": { overflowX: "clip", overflowY: "visible" },
});

/**
 * CodeMirror builds the lines it scrolled to in several DOM steps and locks the
 * content's height only for the last one. A layout between the earlier steps
 * sees a note shorter than its height map, and the page scroller clamps its
 * position to that height. WebKit runs such a layout when a widget parses an
 * SVG `viewBox` or path (the notice icon does) while the page has a size
 * container, which every app area is. This holds the height for the whole DOM
 * update. WebKit's layout during the update uses the content's style from
 * before it, so the lock is resolved at once; releasing it with the update
 * keeps CodeMirror's own measuring and scroll correction as they were.
 */
const lockHeightWhileRendering = ViewPlugin.fromClass(
  class {
    constructor(private readonly view: EditorView) {}

    // Plugins update right before CodeMirror's DOM update, with the height it knows from its height map.
    // CSS pixels, as in CodeMirror's own lock.
    update({ view }: ViewUpdate) {
      const content = view.contentDOM;
      content.style.minHeight = `${view.contentHeight / view.scaleY}px`;
      void getComputedStyle(content).minHeight;
      // An update that draws nothing ends without `docViewUpdate`.
      queueMicrotask(() => this.release());
    }

    docViewUpdate() {
      this.release();
    }

    destroy() {
      this.release();
    }

    private release() {
      this.view.contentDOM.style.removeProperty("min-height");
    }
  },
);

/** The nearest ancestor that scrolls vertically: the page's scroll area. */
const scrollParent = (element: HTMLElement) => {
  for (let parent = element.parentElement; parent; parent = parent.parentElement)
    if (/^(auto|scroll|overlay)$/.test(getComputedStyle(parent).overflowY)) return parent;
  return null;
};

/** Marks a change that nobody typed and that the page draws by itself, such as the contents under the title. */
export const drawnByPage = Annotation.define<true>();

/** The person goes to a place, such as the one an undo has changed. */
const goesThere = ({ selection, scrollIntoView }: Transaction) => selection !== undefined || scrollIntoView;

/** What `EditorView.scrollIntoView` says, which CodeMirror has no name for. */
const SCROLL_TARGET = Object.getPrototypeOf(EditorView.scrollIntoView(0).value);

/** The page has to scroll to another place, such as a heading. Typing and moving the caret only follow the caret. */
const jumps = (transaction: Transaction) =>
  transaction.effects.some(({ value }) => value instanceof Object && Object.getPrototypeOf(value) === SCROLL_TARGET) ||
  (transaction.scrollIntoView && !["input", "delete", "select", "move"].some((event) => transaction.isUserEvent(event)));

/** The page's own changes and what other people write; what this person does names its event. */
const comesByItself = (transaction: Transaction) =>
  transaction.annotation(drawnByPage) === true ||
  (transaction.docChanged && transaction.annotation(Transaction.userEvent) === undefined && !goesThere(transaction));

/**
 * The row that stays: the one with the caret while the person writes in view, else the first one they see. With the scroll
 * position it was read at, and how far above the top edge it begins.
 */
type Row = { from: number; above: number; scrollTop: number };

/**
 * The line block at the scroller's top edge and how far into it the edge falls, in its heights, with the column and
 * scroller widths it was read at.
 */
type ReadingAnchor = { width: number; port: number; row: Row | null } & ({ from: number; within: number } | { from: null });

/**
 * A sidebar, panel or window resize changes the column width on every frame and rewraps lines above the page's top
 * edge. CodeMirror keeps the text in place in a page scroller only while it has focus, which the drag took away, and
 * only from the frame after the browser painted the rewrap. Either way the note jumps on every rewrap. This measures
 * the editor in the frame the scroller resizes, before the paint, and keeps the line at the top edge where it was.
 *
 * What the page draws by itself above the text and what others write there moves it in the same way. CodeMirror makes up
 * for that with the focus only, and not when a second change comes before it has measured the first. So one row stays
 * then, too (`Row`), but never against a move of the person.
 */
const holdReadingPosition = ViewPlugin.fromClass(
  class {
    private scroller: HTMLElement | null = null;
    private anchor: ReadingAnchor | null = null;
    /** The row to put back once the update that is running has drawn. */
    private held: Row | null = null;
    private readonly resize = new ResizeObserver(() => this.hold());
    private readonly capture = { key: this, read: () => this.readAnchor() };
    private readonly onScroll = () => this.view.requestMeasure(this.capture);

    constructor(private readonly view: EditorView) {}

    update({ view, docChanged, heightChanged, selectionSet, focusChanged, changes, transactions }: ViewUpdate) {
      if (this.anchor?.from != null && docChanged) this.anchor.from = changes.mapPos(this.anchor.from);
      // Lines written right above the row push it down.
      for (const row of [this.anchor?.row, this.held]) if (row && docChanged) row.from = changes.mapPos(row.from, 1);
      if (transactions.some(jumps)) {
        // The place from before is over at once, also for what is drawn before the page has scrolled.
        this.held = null;
        if (this.anchor) this.anchor.row = null;
        queueMicrotask(() => this.arrive());
      } else if (transactions.some(goesThere)) this.held = null;
      else if (!this.held && transactions.some(comesByItself)) this.holdRow();
      // An edit or a block that changed its height moves the text without a scroll: read the place again.
      if (this.scroller && (docChanged || heightChanged || selectionSet || focusChanged)) view.requestMeasure(this.capture);
      if (this.scroller || !view.dom.isConnected) return;
      this.scroller = scrollParent(view.dom);
      if (!this.scroller) return;
      this.resize.observe(this.scroller);
      this.scroller.addEventListener("scroll", this.onScroll, { passive: true });
      pageMoves(this.scroller);
      view.requestMeasure(this.capture);
    }

    destroy() {
      this.resize.disconnect();
      this.scroller?.removeEventListener("scroll", this.onScroll);
    }

    /**
     * Records where the reader is. A resized scroller keeps the old place for its resize callback; a column that
     * changed inside an unchanged scroller, such as when comments take room beside it, is not this plugin's to hold.
     */
    private readAnchor() {
      const width = this.view.contentDOM.getBoundingClientRect().width;
      const port = this.scroller!.clientWidth;
      const { anchor } = this;
      if (!anchor || Math.abs(anchor.width - width) < 0.5 || anchor.port === port) this.anchor = this.measureAnchor(width);
    }

    private measureAnchor(width: number): ReadingAnchor {
      const { view } = this;
      const scroller = this.scroller!;
      const port = scroller.clientWidth;
      const edge = scroller.getBoundingClientRect().top - view.documentTop;
      const rowAt = ({ from, top }: BlockInfo): Row => ({ from, above: edge - top, scrollTop: scroller.scrollTop });
      const written = view.hasFocus ? view.lineBlockAt(view.state.selection.main.head) : null;
      const caret = written && written.bottom > edge && written.top < edge + scroller.clientHeight ? rowAt(written) : null;
      // Nothing above the top edge can move while the note starts below it.
      if (edge <= 0) return { width, port, from: null, row: caret };
      const block = view.lineBlockAtHeight(edge);
      // What is left of a block below its last row is no row to see: the next one is the first.
      const last = block.bottom - edge < view.defaultLineHeight && block.to < view.state.doc.length;
      const row = caret ?? rowAt(last ? view.lineBlockAt(block.to + 1) : block);
      return { width, port, from: block.from, within: (edge - block.top) / Math.max(1, block.height), row };
    }

    /** Finishes a jump before the paint, so that whatever is drawn next finds the row that it led to. */
    private arrive() {
      const { view, scroller } = this;
      if (!scroller || !view.dom.isConnected) return;
      view.requestMeasure();
      // Any layout read runs the requested measure first, and with it the scroll.
      view.lineBlockAtHeight(0);
      pageMoves(scroller).placed();
      this.readHere();
    }

    /** The place where the page stands now is the one to keep, whatever was read or held before. */
    readHere() {
      this.held = null;
      if (this.scroller) this.anchor = this.measureAnchor(this.view.contentDOM.getBoundingClientRect().width);
    }

    /** Runs before the update draws: the row stands where it was read, unless the page has moved since. */
    private holdRow() {
      const { scroller } = this;
      const row = this.anchor?.row;
      if (!scroller || !row || pageMoves(scroller).moving() || Math.abs(scroller.scrollTop - row.scrollTop) > 1) return;
      this.held = { ...row };
      queueMicrotask(() => this.putBack());
    }

    /** Before the paint. The browser or CodeMirror may have moved the page already; this adds only the rest. */
    private putBack() {
      const { view, scroller, held } = this;
      this.held = null;
      if (!held || !scroller || !view.dom.isConnected) return;
      for (let pass = 0; pass < 3; pass++) {
        view.requestMeasure();
        // Any layout read runs the requested measure first; the block is then at its new place.
        view.lineBlockAtHeight(0);
        const { top } = view.lineBlockAt(Math.min(held.from, view.state.doc.length));
        const delta = Math.round(view.documentTop + top + held.above - scroller.getBoundingClientRect().top);
        if (delta === 0) break;
        scroller.scrollTop += delta;
      }
      pageMoves(scroller).placed();
      this.readHere();
    }

    private hold() {
      const { view, scroller, anchor } = this;
      if (!scroller || !view.dom.isConnected) return;
      const width = view.contentDOM.getBoundingClientRect().width;
      if (anchor?.from != null && Math.abs(anchor.width - width) >= 0.5) {
        // Reading the layout runs the requested measure now. A focused editor corrects part of the rewrap itself;
        // this adds only the rest. A correction onto lines it had not drawn lands on estimated heights; the next pass
        // draws them, and three passes settle.
        for (let pass = 0; pass < 3; pass++) {
          view.requestMeasure();
          // Any layout read runs the requested measure first; the block is then at its new place.
          view.lineBlockAtHeight(0);
          const block = view.lineBlockAt(Math.min(anchor.from, view.state.doc.length));
          const edge = scroller.getBoundingClientRect().top - view.documentTop;
          // WebKit drops a fraction of a pixel from the scroll offset.
          const delta = Math.round(block.top + anchor.within * block.height - edge);
          if (delta === 0) break;
          scroller.scrollTop += delta;
        }
      }
      this.anchor = this.measureAnchor(width);
    }
  },
);

/**
 * Call this after code that scrolled the page for a moment and brought it back itself: a place on the way is none where the
 * person reads.
 */
export const keepPlaceFromHere = (view: EditorView): void => view.plugin(holdReadingPosition)?.readHere();

/** The page scrolls the note; CodeMirror only renders it. */
export const noteScroller = [noteScrollerTheme, lockHeightWhileRendering, holdReadingPosition];
