import { foldEffect, foldedRanges, forceParsing, unfoldEffect } from "@codemirror/language";
import { EditorView } from "@codemirror/view";

const lineBox = (view: EditorView, from: number) => {
  const line = view.state.doc.lineAt(Math.min(from, view.state.doc.length));
  const top = view.coordsAtPos(line.from, 1)?.top;
  const bottom = view.coordsAtPos(line.to, -1)?.bottom;
  if (top !== undefined && bottom !== undefined) return { top, height: Math.max(1, bottom - top) };
  // A large rewrap can leave the line outside the range the editor draws;
  // its height map still places it, with estimated heights.
  const block = view.lineBlockAt(line.from);
  return { top: view.documentTop + block.top, height: Math.max(1, block.height) };
};

/**
 * A browser scrolls by whole pixels, so the text stays up to half a pixel away from its place. The next correction counts
 * from that place and not from where the text stands: otherwise the rest of every change adds up.
 */
const rests = new WeakMap<EditorView, { scrollTop: number; rest: number }>();
/** How far below its place the text stands since the last correction; nothing once the person has scrolled. */
const restOf = (view: EditorView, scroller: HTMLElement) => {
  const kept = rests.get(view);
  return kept?.scrollTop === scroller.scrollTop ? kept.rest : 0;
};
/** Scrolls the text up to its place, `delta` pixels, as far as whole pixels go. Says whether it scrolled. */
const correct = (view: EditorView, scroller: HTMLElement, delta: number) => {
  const before = scroller.scrollTop;
  // Half a pixel stays: rounded up, it would move the text by one pixel with every call.
  if (Math.abs(delta) > 0.5) scroller.scrollTop += Math.round(delta);
  const { scrollTop } = scroller;
  const rest = delta - (scrollTop - before);
  // More than a pixel is left only where the note ends, and there the text has a new place.
  rests.set(view, { scrollTop, rest: Math.abs(rest) < 1 ? rest : 0 });
  return scrollTop !== before;
};

/**
 * Showing or hiding a side region rewraps every line of the note. Call this before the change and the returned function
 * right after it, before the next paint: the text at the top of the scroll
 * port stays there, and the selection and focus are untouched. If the text
 * changed in between, `moved` says where a position of before is now.
 */
export const keepReadingPosition = (
  view: EditorView,
  scroller: HTMLElement,
  /** A view switch keeps a visible selection where it is: the edge line may be a grid that changes height. */
  options: { selection?: boolean } = {},
): ((moved?: (from: number) => number) => void) => {
  // The editor learns about scrolling from scroll events, which arrive with
  // the next frame and are ignored until it knows it is visible. Until it
  // measures, the port's top edge may show only a placeholder gap to it, with
  // no line to anchor on. The layout read below runs the requested measure
  // first, so the anchor is the text that is actually there.
  view.requestMeasure();
  const portTop = scroller.getBoundingClientRect().top;
  const edge = view.posAtCoords({ x: view.contentDOM.getBoundingClientRect().left + 1, y: portTop + 1 }, false);
  const selected = options.selection ? view.state.doc.lineAt(view.state.selection.main.head).from : undefined;
  const selectedBox = selected === undefined ? undefined : lineBox(view, selected);
  const visible =
    selectedBox && selectedBox.top >= portTop - 1 && selectedBox.top + selectedBox.height <= scroller.getBoundingClientRect().bottom;
  const from = visible ? selected! : view.state.doc.lineAt(edge).from;
  const before = visible ? selectedBox : lineBox(view, from);
  // Nothing above the port's top edge can move while the note starts below it.
  const moves = view.documentTop < portTop;
  // The first visual line stays at the same offset when a paragraph rewraps.
  // Scaling even this small distance by the paragraph height loses whole pixels
  // on a round trip in WebKit. Scale only the part below that first line.
  const above = portTop - before.top + restOf(view, scroller);
  const first = Math.min(before.height, view.defaultLineHeight);
  const inText = Math.min(above, before.height);
  const within = inText > first ? (inText - first) / (before.height - first) : 0;
  // A row is higher than its text: an edge in the space below the text stays as far below it.
  const offset = Math.min(above, first) + above - inText;
  return (moved = (from) => from) => {
    // The editor takes in the new width now instead of a frame late. A
    // focused one, also one that just got focus from the navigation, scrolls
    // by itself while it measures, to keep the top of the line at the edge in
    // place; correcting before that would count the rewrap twice. The layout
    // read below runs this measure, and the correction only adds the rest.
    //
    // A correction onto lines the editor had not drawn lands on estimated
    // heights. The next measure draws them, so the loop corrects again until
    // the line holds still; three passes settle even a switch between a
    // phone's column and a large screen's.
    for (let pass = 0; pass < 3; pass++) {
      view.requestMeasure();
      if (!moves) return;
      const after = lineBox(view, moved(from));
      const delta = after.top + offset + within * Math.max(0, after.height - first) - scroller.getBoundingClientRect().top;
      if (!correct(view, scroller, delta)) return;
    }
  };
};

/** The line at a scroll port's top edge, from 1, and how many pixels below the top of its first row the edge falls. */
export type ReadingPosition = { line: number; into: number };
/** Where a note is read. Its top is a place of its own: what stands above the first line may change its height. */
export type ReadingPlace = "top" | ReadingPosition;

/** The place that the note's early view shows; its rows name the editor's lines. */
export const previewReadingPosition = (preview: HTMLElement): ReadingPlace => {
  const scroller = preview.querySelector<HTMLElement>(".k2b-scroll-area");
  if (!scroller || scroller.scrollTop < 1) return "top";
  const portTop = scroller.getBoundingClientRect().top;
  const rows = [...preview.querySelectorAll<HTMLElement>("[data-line]")];
  const edge = rows.find((row) => row.getBoundingClientRect().bottom > portTop) ?? rows.at(-1);
  if (!edge) return "top";
  // The quiet line under the title and other drawings beside a line belong to it in the editor, too.
  const first = rows.find((row) => row.dataset.line === edge.dataset.line) ?? edge;
  return { line: Number(edge.dataset.line), into: portTop - first.getBoundingClientRect().top };
};

/** The place that the editor shows. */
export const editorReadingPosition = (view: EditorView, scroller: HTMLElement): ReadingPlace => {
  if (scroller.scrollTop < 1) return "top";
  const portTop = scroller.getBoundingClientRect().top;
  const lineOf = (row: Element) => view.state.doc.lineAt(view.posAtDOM(row)).number;
  let first = [...view.contentDOM.children].find((row) => row.getBoundingClientRect().bottom > portTop);
  if (!first) return "top";
  const line = lineOf(first);
  // The contents under the title belong to its line, as in the early view.
  for (let above = first.previousElementSibling; above && lineOf(above) === line; above = above.previousElementSibling) first = above;
  return { line, into: portTop - first.getBoundingClientRect().top };
};

/** Parsing the screen takes a few milliseconds; a slow phone gets more time before it shows the text unformatted. */
const FIRST_SCREEN_PARSE_MS = 250;

/**
 * Draws the screen the editor opens with as it stays, before the next paint. By itself the editor shows its first frames
 * by estimate: fewer lines than fit, tables without the room for their handles, and on a slow device Markdown that is
 * not parsed yet.
 */
export const drawFirstScreen = (view: EditorView) => {
  // Parsed lines have other heights than their source, so more of them may fit: the second pass draws those.
  for (let pass = 0; pass < 2; pass++) {
    view.requestMeasure();
    // Reading a block runs the measure now.
    view.lineBlockAtHeight(0);
    forceParsing(view, view.viewport.to, FIRST_SCREEN_PARSE_MS);
  }
  view.requestMeasure();
  view.lineBlockAtHeight(0);
};

/**
 * Runs `act` while the row at `pos` is drawn, however far from the screen it stands: the editor draws only what is near
 * it. A section that the person has folded around it is folded again. All of it happens before the next paint, and the person reads on where they were, also when `act` changes that row.
 */
export const drawnAt = <T>(view: EditorView, scroller: HTMLElement, pos: number, act: () => T): T => {
  const back = keepReadingPosition(view, scroller);
  const { scrollTop } = scroller;
  const before = view.state.doc;
  const { length } = before;
  const folds: { from: number; to: number }[] = [];
  foldedRanges(view.state).between(pos, pos, (from, to) => {
    if (from < pos) folds.push({ from, to });
  });
  if (folds.length) view.dispatch({ effects: folds.map((fold) => unfoldEffect.of(fold)) });
  // The rows on the way have estimated heights, so the first scroll may miss.
  for (let pass = 0; pass < 3; pass++) {
    const { top } = view.lineBlockAt(pos);
    scroller.scrollTop += view.documentTop + top - scroller.getBoundingClientRect().top;
    drawFirstScreen(view);
    if (view.viewport.from <= pos && pos <= view.viewport.to) break;
  }
  try {
    return act();
  } finally {
    const { doc } = view.state;
    const longer = doc.length - length;
    if (folds.length) view.dispatch({ effects: folds.map(({ from, to }) => foldEffect.of({ from, to: to + longer })) });
    scroller.scrollTop = scrollTop;
    drawFirstScreen(view);
    const place = () => back((from) => (from > pos ? from + longer : from));
    place();
    drawFirstScreen(view);
    if (doc !== before) keepWhileSettling(view, scroller, place);
  }
};

/** How long the rows above may still settle after the editor came, such as a heading that gets its fold arrow. */
const SETTLING_MS = 3000;

/**
 * A change draws blocks such as the contents anew a little later. `place` runs with each, until the person does something.
 * A scroll bar sends no press in every browser, so a page that stands elsewhere has been scrolled, too.
 */
const keepWhileSettling = (view: EditorView, scroller: HTMLElement, place: () => void) => {
  const { doc } = view.state;
  const over = new AbortController();
  let placed = scroller.scrollTop;
  const settling = new ResizeObserver(() => {
    if (!view.dom.isConnected || view.state.doc !== doc || scroller.scrollTop !== placed) return over.abort();
    place();
    placed = scroller.scrollTop;
  });
  over.signal.addEventListener("abort", () => settling.disconnect());
  for (const type of ["wheel", "touchstart", "pointerdown", "keydown"])
    window.addEventListener(type, () => over.abort(), { capture: true, passive: true, signal: over.signal });
  settling.observe(view.contentDOM);
  setTimeout(() => over.abort(), SETTLING_MS);
};

/**
 * Scrolls the editor to a place, before the next paint: the line sits at the port's top edge as it did in the preview. It
 * stays there while the rows above get their last height, until the person scrolls or writes: the editor itself makes
 * up only for more than a pixel.
 */
export const scrollToReadingPosition = (view: EditorView, scroller: HTMLElement, position: ReadingPlace) => {
  if (position === "top") {
    scroller.scrollTop = 0;
    return drawFirstScreen(view);
  }
  const { doc } = view.state;
  const from = doc.line(Math.min(position.line, doc.lines)).from;
  view.dispatch({ effects: EditorView.scrollIntoView(from, { y: "start" }) });
  drawFirstScreen(view);
  const place = () => {
    // The scroll draws lines the editor knew only by an estimated height, so each pass measures again.
    for (let pass = 0; pass < 3; pass++) {
      view.requestMeasure();
      // Reading a position runs the measure now, so the line has its real height and place.
      view.coordsAtPos(from);
      // The row itself, as the preview measured it: a table stands some pixels above the place in the editor's height map.
      const row = [...view.contentDOM.children].find((row) => doc.lineAt(view.posAtDOM(row)).from === from);
      const lineTop = row?.getBoundingClientRect().top ?? view.documentTop + view.lineBlockAt(from).top;
      const delta = lineTop + position.into - scroller.getBoundingClientRect().top;
      if (!correct(view, scroller, delta)) break;
    }
    return scroller.scrollTop;
  };
  let placed = place();
  const settling = new ResizeObserver(() => {
    if (!view.dom.isConnected || view.state.doc !== doc || scroller.scrollTop !== placed) settling.disconnect();
    else placed = place();
  });
  settling.observe(view.contentDOM);
  setTimeout(() => settling.disconnect(), SETTLING_MS);
};
