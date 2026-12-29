/**
 * Brings into the editor what a person typed before they could write there: from the first click into the early view
 * (`early-input.ts`) until the note's document has been read. The clicked places move along with every change of the
 * text. Then the final text of the hidden field goes in once, through the editor's own input. It never removes or joins
 * what somebody else wrote.
 *
 * The editor begins with the text of the first view. If the note's document says anything else, no click and no selection
 * counts any more (`arrives`): what was typed gets a paragraph of its own, and no line is searched for.
 */
import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import { type ChangeDesc, ChangeSet, type EditorSelection, type Text, type Transaction } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { cellAt, tableAround, tablesOf } from "@k2b/editor";
import { renameTableColumn } from "@k2b/editor/formula-references";
import { pressMissedEditor } from "@k2b/editor/markdown";
import { literalMarkdownLines, notebookDirectiveLength } from "@k2b/editor/markdown/lib/markdown-context";
import { extractNamedBlocks } from "@k2b/editor/markdown/lib/named-blocks";
import { blockMathPattern } from "@k2b/editor/markdown/math-syntax";
import { cellDisplayMap, displayCell, escapeCell, gridLine, insertRow, rowCount, type Table } from "@k2b/ui/text-editor/model";
import {
  dropEarlyTyping,
  EARLY_INPUT,
  type EarlyCell,
  type EarlyClick,
  type EarlyPos,
  type EarlySelection,
  editorRow,
  endIn,
} from "./early-input";
import { drawnAt, keepReadingPosition } from "./reading-position";

type Range = { from: number; to: number };

/** Marks a new paragraph behind a block. */
const BEHIND = "input.behind";
/** The longest a whole note may take to parse. Without its blocks, a new paragraph goes to the end. */
const PARSE_MS = 500;

/** The place in the text of a cell of the table that begins at a line. */
const inCell = ({ state }: EditorView, lineFrom: number, { row, column, text, offset }: EarlyCell): number | null => {
  const table = tablesOf(state).find(({ from }) => state.doc.lineAt(from).from === lineFrom);
  const cell = table && gridLine(table, row)?.cells[column];
  if (!cell) return null;
  const source = cellDisplayMap(cell.text);
  // A cell with formatting shows its source once it is edited, with the caret at its end.
  return cell.from + (source.offsets.at(source.text === text ? offset : -1) ?? cell.text.length);
};

/**
 * Beside a drawn block, such as a notice: nothing can be typed into it, and letters on its lines would break it. They go
 * behind it, and only a click in the margin before it puts them in front.
 */
const besideBlock = (view: EditorView, pos: number, front = false): EarlyPos => {
  const { from, to } = view.lineBlockAt(pos);
  return { pos: front ? from : to, cell: false, apart: true };
};

/** Where the editor puts the caret for a click at a point, beside the text as well. */
const placeAt = (view: EditorView, x: number, y: number): EarlyPos => {
  const pos = view.posAtCoords({ x, y }, false);
  if (!view.lineBlockAt(pos).widget) return { pos, cell: false };
  // Beside two blocks in a row, the letter next to the point can belong to the other one.
  const { widget, from } = view.elementAtHeight(y - view.documentTop);
  return besideBlock(view, widget ? from : pos, x < view.contentDOM.firstElementChild!.getBoundingClientRect().left);
};

/** Where a point in the drawn text stands in the note. */
const posOf = (view: EditorView, node: Node, offset: number): EarlyPos => {
  const element = node instanceof Element ? node : node.parentElement;
  const cell = window.notebookEarlyInput?.cellOf(node, offset);
  const table = element?.closest(".k2b-ste-table");
  const pos = cell && table ? inCell(view, view.state.doc.lineAt(view.posAtDOM(table)).from, cell) : null;
  if (pos !== null) return { pos, cell: true };
  const row = [...view.contentDOM.children].find((row) => row.contains(node));
  const at = view.posAtDOM(node, offset);
  return row && !row.classList.contains("cm-line") ? besideBlock(view, at) : { pos: at, cell: false };
};

/**
 * Typing replaces what is selected, but never a part of a drawn block beyond one cell. There the letters go where the
 * selection began.
 */
const selectedText = ({ state }: EditorView, [anchor, head]: [EarlyPos, EarlyPos]): EarlyPos => {
  const cellFrom = ({ pos, cell }: EarlyPos) => {
    const table = cell && tableAround(state, pos);
    return table ? cellAt(table, pos)?.from : undefined;
  };
  const [first, last] = anchor.pos < head.pos ? [anchor, head] : [head, anchor];
  if (first.apart || last.apart || first.pos === last.pos || cellFrom(first) !== cellFrom(last)) return anchor;
  return { ...first, selected: { from: first.pos, to: last.pos, text: state.sliceDoc(first.pos, last.pos) } };
};

/** The text of the note that is selected on the page. */
const selectionOf = (view: EditorView): EarlyPos | null => {
  const { anchorNode, anchorOffset, focusNode, focusOffset, isCollapsed } = document.getSelection()!;
  if (isCollapsed || !view.contentDOM.contains(anchorNode) || !view.contentDOM.contains(focusNode)) return null;
  // What stands under the title is no text of the note.
  if (anchorNode!.parentElement?.closest(".nb-head")) return null;
  return selectedText(view, [posOf(view, anchorNode!, anchorOffset), posOf(view, focusNode!, focusOffset)]);
};

/** Where the editor puts the caret for a click made in the early view. The rows are the same in both. */
const clickedAt = (view: EditorView, click: EarlyClick): EarlyPos => {
  const line = view.state.doc.line(click.line);
  if (click.cell) {
    const pos = inCell(view, line.from, click.cell);
    return pos === null ? besideBlock(view, line.from) : { pos, cell: true };
  }
  if (click.block) return besideBlock(view, line.from, click.x < 0);
  const row = editorRow(view, click);
  // At a letter, the note may be narrower or wider by now. What is drawn in its line, such as a link, has no letters of it.
  const end = click.path.length ? endIn(row, click) : null;
  const drawn = end?.node.parentElement?.closest('[contenteditable="false"]');
  if (end && !(drawn && row?.contains(drawn))) return posOf(view, end.node, end.offset);
  const box = row?.getBoundingClientRect();
  return box ? placeAt(view, box.left + click.x, box.top + click.y) : { pos: line.to, cell: false };
};

/** Words at once, and every other sign alone: brackets, lists and tasks watch single signs. */
const TYPED = /[\p{L}\p{N}]+(?: [\p{L}\p{N}]+)*|[^]/gu;

const typeText = (view: EditorView, text: string) => {
  for (const [part] of text.matchAll(TYPED)) {
    const { from, to } = view.state.selection.main;
    const insert = () => view.state.update(view.state.replaceSelection(part), { userEvent: "input.type" });
    if (!view.state.facet(EditorView.inputHandler).some((handle) => handle(view, from, to, part, insert))) view.dispatch(insert());
  }
};

/** The end of the block around a place, as the parser knows it, or the place itself between two blocks. Never above the title. */
const endOfBlock = (view: EditorView, pos: number): number => {
  const { state } = view;
  const { doc } = state;
  const text = doc.toString();
  const tree = ensureSyntaxTree(state, doc.length, PARSE_MS);
  if (!tree) return doc.length;
  const literal = literalMarkdownLines(text);
  const named = extractNamedBlocks(text);
  // A formula may hold empty lines, which the parser takes for its end. It is drawn from whole lines outside of code.
  const code: Range[] = [];
  tree.iterate({ enter: ({ name, from, to }) => void (/Code/.test(name) && code.push({ from, to })) });
  const formulas = [...text.matchAll(blockMathPattern())]
    .map(({ index, 0: { length } }) => ({ from: index, to: index + length }))
    .filter(
      ({ from, to }) => doc.lineAt(from).from === from && doc.lineAt(to).to === to && !code.some((at) => at.from < to && at.to > from),
    );
  const line = doc.lineAt(pos);
  let at = Math.max(pos === line.from ? pos : line.to, doc.line(1).to);
  for (;;) {
    // The parser takes a block between `:::` for paragraphs. It begins at the next line above that is not inside a block.
    let first = doc.lineAt(at);
    while (first.number > 1 && literal.has(first.number - 1)) first = doc.line(first.number - 1);
    const block = text.slice(first.from);
    const end = first.from + block.slice(0, notebookDirectiveLength(block) ?? 0).trimEnd().length;
    if (first.from < at && at <= end) return end;
    // The line with a name belongs to the block below it.
    const name = named.find(({ handleStart, blockStart }) => handleStart < at && at <= blockStart);
    const next = Math.max(
      at,
      formulas.find(({ from, to }) => from < at && at <= to)?.to ?? at,
      tree.topNode.childBefore(at)?.to ?? at,
      name ? doc.lineAt(name.blockStart).to : at,
    );
    if (next === at) return at;
    at = next;
  }
};

/** Puts the caret into a new paragraph behind the block around a place, with an empty line on both sides. */
const ownParagraph = (view: EditorView, pos: number) => {
  const at = endOfBlock(view, pos);
  // What was typed later for the same block comes behind this.
  for (const { place } of window.notebookEarlyInput?.typing?.places ?? [])
    if ("pos" in place && place.apart && endOfBlock(view, place.pos) === at) place.pos = at;
  const text = view.state.doc.toString();
  const above = text.trim() ? "\n".repeat(2 - /\n{0,2}$/.exec(text.slice(0, at))![0].length) : "";
  const below = text.slice(at).trim() ? "\n".repeat(2 - /^\n{0,2}/.exec(text.slice(at))![0].length) : "";
  view.dispatch({
    changes: { from: at, insert: above + below },
    selection: { anchor: at + above.length },
    userEvent: above ? BEHIND : "input",
    // One step with the letters that follow.
    annotations: isolateHistory.of("before"),
  });
};

/** Enter in a cell, without the focus there. False once the caret has left the table. */
const nextCell = (view: EditorView): boolean => {
  const at = view.state.selection.main.head;
  const table = tableAround(view.state, at);
  const cell = table && cellAt(table, at);
  if (!table || !cell) return false;
  const last = rowCount(table) - 1;
  if (cell.row === last && last > 1 && gridLine(table, last)?.cells.every(({ text }) => !text)) {
    // As a list, a table ends with a second Enter.
    ownParagraph(view, table.to);
    return false;
  }
  if (cell.row === last) view.dispatch({ changes: insertRow(table, last), userEvent: "input.table.structure" });
  const line = view.state.doc.lineAt(table.from).from;
  const there = inCell(view, line, { row: cell.row + 1, column: cell.column, text: "", offset: -1 });
  if (there !== null) view.dispatch({ selection: { anchor: there } });
  return true;
};

/** Whether a change deletes the text around a place, or the whole line it stands in. */
const deletes = (changes: ChangeDesc, doc: Text, pos: number) => {
  const line = doc.lineAt(pos);
  let gone = false;
  changes.iterChangedRanges((from, to) => {
    if ((from < pos && to > pos) || (line.length > 0 && from <= line.from && to >= line.to)) gone = true;
  });
  return gone;
};

export const followEarlyTyping = (options: {
  noteId: string;
  port: () => HTMLElement | undefined;
  /** The line of a heading in the text that the first view showed, by its id or by the `#` address of a link. */
  headingLine: (heading: string) => number | null;
  /** The note's document has not been read yet, and nothing speaks against writing in it. */
  settling: () => boolean;
  writable: () => boolean;
  /** Makes one step of Undo of everything that happens until the returned function is called. */
  groupUndo: () => () => void;
}) => {
  let view: EditorView | undefined;
  /** What an input method is still composing already stands here, and changes with it. */
  let shown: Range | null = null;
  /** The caret is in a cell of a table. */
  let cell = false;
  /** The title of a column that is being typed, and the table before that. */
  let title: { at: number; column: number; was: string; start: Table } | null = null;
  /** The caret in the typed text, while the rest of it is written. */
  let caret: number | null = null;
  /** The caret stands beside a drawn block, and nothing is typed there yet. */
  let gap: number | null = null;
  /** The person's own selection, while the letters go elsewhere. */
  let kept: EditorSelection | null = null;
  /** The note has changed since the first view, so nothing that was clicked or selected there counts. */
  let uncounted = false;
  /** That was a press or a selection after the last letters, so the caret does not go back to them. */
  let since = false;
  /** What is selected in a cell of a table while the editor takes no input. The cell gets it back then (`replay`). */
  let inTable: { anchor: number; head: number } | null = null;
  /** What changed since the letters began to go in: the line that the person reads has another place in the text then. */
  let written: ChangeDesc | null = null;
  /** Ends the step of Undo that the first letters have begun. */
  let endStep: (() => void) | null = null;
  const typing = () => {
    const typing = window.notebookEarlyInput?.typing;
    return typing?.note === options.noteId ? typing : null;
  };

  /** Clicks and selections become places in the text at once, so they follow each change from then on. */
  const resolve = (view: EditorView) => {
    const early = typing();
    const port = options.port();
    if (!port || !early) return;
    const { doc } = view.state;
    /** `find` runs while the row is drawn: the person may have scrolled on since. */
    const at = (place: EarlyClick | EarlySelection["head"], find: () => EarlyPos | null): EarlyPos => {
      const line = doc.line(place.line);
      return (
        (editorRow(view, place) ? find() : drawnAt(view, port, line.from, find)) ?? { pos: line.to, cell: false, apart: true, gone: true }
      );
    };
    for (const typed of early.places) {
      const { place } = typed;
      if ("pos" in place) continue;
      early.near = () => view.dom;
      if ("heading" in place) {
        const line = place.heading.startsWith("@") ? Number(place.heading.slice(1)) : options.headingLine(place.heading);
        typed.place =
          line === null
            ? { pos: doc.length, cell: false, apart: true, gone: true }
            : { pos: doc.line(line).from, cell: false, heading: true };
      } else if ("click" in place) typed.place = at(place.click, () => clickedAt(view, place.click));
      else {
        const { anchor, head } = place.selection;
        const [one, other] = [anchor, head].map((end) =>
          at(end, () => {
            const found = endIn(editorRow(view, end), end);
            return found && posOf(view, found.node, found.offset);
          }),
        );
        typed.place = selectedText(view, [one!, other!]);
      }
    }
  };

  /** Formulas name a column by its title, so they take over the new one, as when it is typed in the finished editor. */
  const closeTitle = (view: EditorView) => {
    const table = title && tableAround(view.state, title.at);
    if (title && table)
      view.dispatch({
        changes: renameTableColumn(table, title.column, { title: title.was, start: title.start, shown: new Set() }),
        userEvent: "input.type",
      });
    title = null;
  };
  const openTitle = (view: EditorView) => {
    const at = view.state.selection.main.head;
    const table = cell ? tableAround(view.state, at) : null;
    const typed = table && cellAt(table, at);
    if (!table || typed?.row !== 0) return;
    const was = displayCell(view.state.sliceDoc(typed.from, typed.to));
    title = { at: typed.from, column: typed.column, was, start: table };
  };

  /** Goes to a place. A selection there is replaced only while it says what the person saw. */
  const goTo = (view: EditorView, { pos, cell: inside, apart, selected }: EarlyPos, letters: boolean) => {
    closeTitle(view);
    cell = inside;
    if (apart && letters) ownParagraph(view, pos);
    else {
      const same = selected && selected.to > selected.from && view.state.sliceDoc(selected.from, selected.to) === selected.text;
      view.dispatch({ selection: same ? { anchor: selected.from, head: selected.to } : { anchor: pos } });
      gap = apart ? pos : null;
    }
    openTitle(view);
  };

  /** A click does not count without letters if its line is gone, or if the caret would stand in a table beside it by now. */
  const missed = ({ state }: EditorView, { pos, apart, gone }: EarlyPos) => {
    const table = apart ? tableAround(state, pos) : null;
    return !!gone || (!!table && pos > table.from && pos < table.to);
  };
  /**
   * Nobody writes in the editor now, so no line shows its Markdown signs. The editor hears of a focus that goes only if it
   * had one, and it takes a press without it while it takes no input yet.
   */
  const left = (view: EditorView) => {
    const { state } = view;
    view.dispatch({ effects: state.facet(EditorView.focusChangeEffect).flatMap((effect) => effect(state, false) ?? []) });
  };
  /**
   * The person is in the text: in the editor itself, or in a cell of a table, which is a field of its own. While the editor
   * takes no input, a press into the text gives the focus to what scrolls it.
   */
  const inText = ({ contentDOM, scrollDOM }: EditorView) => {
    const { activeElement } = document;
    if (activeElement === contentDOM || activeElement === scrollDOM) return true;
    return contentDOM.contains(activeElement) && !!activeElement?.closest(".k2b-ste-cell");
  };
  const collapse = (view: EditorView) => {
    const { main } = view.state.selection;
    if (!main.empty) view.dispatch({ selection: { anchor: main.head } });
  };
  const unselect = (view: EditorView) => {
    document.getSelection()?.removeAllRanges();
    collapse(view);
  };
  /**
   * Takes the focus from the text, so that the next key or paste writes nowhere. The person clicks again. Any other field
   * keeps it, such as the search of the note.
   */
  const leave = (view: EditorView) => {
    const { activeElement } = document;
    const writing = inText(view) || activeElement === typing()?.field;
    if (writing && activeElement instanceof HTMLElement) activeElement.blur();
    if (writing || activeElement === document.body) unselect(view);
    else collapse(view);
    left(view);
  };

  const replace = (view: EditorView, { from, to }: Range, text: string) => {
    const insert = view.state.toText(cell ? escapeCell(text) : text);
    if (view.state.sliceDoc(from, to) !== insert.toString())
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: "input.type" });
  };

  /** As the finished editor pastes it: at once, and exactly as it was copied. A cell holds one line. */
  const paste = (view: EditorView, text: string) => {
    if (cell) return replace(view, view.state.selection.main, text.replace(/\s*\n\s*/g, " "));
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    view.contentDOM.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  };
  const typeKeys = (view: EditorView, text: string) => {
    for (const [index, line] of text.split("\n").entries()) {
      if (index && cell) {
        closeTitle(view);
        cell = nextCell(view);
        openTitle(view);
      } else if (index) runScopeHandlers(view, new KeyboardEvent("keydown", { key: "Enter" }), "editor");
      if (line && cell) replace(view, view.state.selection.main, line);
      else if (line) typeText(view, line);
    }
  };
  const type = (view: EditorView, text: string, kinds: string) => {
    for (const { 0: kind, index } of kinds.padEnd(text.length).matchAll(/v+| +/g))
      (kind[0] === "v" ? paste : typeKeys)(view, text.slice(index, index + kind.length));
  };

  const onScreen = (view: EditorView) => {
    const port = options.port()?.getBoundingClientRect();
    const caret = view.coordsAtPos(view.state.selection.main.head);
    return !!port && !!caret && caret.top >= port.top && caret.bottom <= port.bottom;
  };

  const deliver = (view: EditorView) => {
    const early = typing();
    const port = options.port();
    if (!early || !port || !options.writable()) return;
    const { field, busy, places, kinds } = early;
    const { value, selectionEnd } = field;
    // A dead key alone replaces nothing yet.
    if (busy && !value && !shown) return;
    const active = document.activeElement;
    resolve(view);
    // Any other field was chosen or any text selected since, and a cell of a table is a field of its own. The editor has
    // the focus by itself when the person let it write in this tab only.
    const ours =
      active === field || (!shown && !early.left && (view.hasFocus || active === document.body) && view.state.selection.main.empty);
    const last = places.at(-1)?.place;
    const clicked = !value && !!last && "pos" in last && missed(view, last);
    if (clicked) places.pop();
    const nowhere = clicked || since;
    endStep ??= options.groupUndo();
    const restore = keepReadingPosition(view, port);
    written = ChangeSet.empty(view.state.doc.length);
    if (!ours) kept = view.state.selection;
    let seen = !!shown && onScreen(view);
    // One after the other, because the places still ahead move with the letters written before them.
    for (let typed = places.shift(); typed; typed = places.shift()) {
      const { place, text, kinds } = typed;
      if (!("pos" in place)) continue;
      goTo(view, place, !!text || (!places.length && !!value));
      seen = onScreen(view);
      type(view, text, kinds);
    }
    if (busy) {
      shown ??= view.state.selection.main;
      const { from } = shown;
      // A line break waits for the end, when it is an Enter in the editor.
      replace(view, shown, value.replaceAll("\n", " "));
      shown = { from, to: view.state.selection.main.head };
    } else {
      if (shown) replace(view, shown, "");
      shown = null;
      const after = value.slice(selectionEnd);
      type(view, value.slice(0, selectionEnd), kinds.slice(0, selectionEnd));
      const inside = cell;
      caret = view.state.selection.main.head;
      type(view, after, kinds.slice(selectionEnd));
      closeTitle(view);
      if (after) {
        cell = inside;
        view.dispatch({ selection: { anchor: caret } });
      }
      caret = null;
    }
    if (kept) view.dispatch({ selection: kept });
    kept = null;
    if (early.left && !ours) left(view);
    const grown = written;
    written = null;
    restore((from) => grown.mapPos(from, 1));
    if (ours && seen && !onScreen(view)) view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head) });
    if (busy) return;
    const top = port.scrollTop;
    since = false;
    if (ours && nowhere) leave(view);
    else if (ours) {
      view.focus();
      // With the focus, so the others see the caret, and a table takes it into its cell.
      view.dispatch({ selection: view.state.selection });
      const { head } = view.state.selection.main;
      const table = cell ? tableAround(view.state, head) : null;
      const blanks = head - ((table && cellAt(table, head)?.to) ?? head);
      queueMicrotask(() => {
        // The text of a cell ends without the blanks after which the person goes on typing.
        if (blanks > 0) document.execCommand("insertText", false, " ".repeat(blanks));
        if (!seen) port.scrollTop = top;
      });
    }
    queueMicrotask(endStep);
    endStep = null;
    dropEarlyTyping(options.noteId);
  };

  /** A click counts here, too, while the editor stands there and takes no input yet. */
  const pressed = (event: MouseEvent) => {
    const { target } = event;
    const input = window.notebookEarlyInput;
    if (!view || !input || event.button || !(target instanceof Element)) return;
    // The room below a short note is not the editor's own. As later, a click there goes to the end.
    const missed = !view.scrollDOM.contains(target);
    if (missed && (!pressMissedEditor(event) || target.closest(".nb-look"))) return;
    const cell = input.cellAt(event);
    const row = [...view.contentDOM.children].find((row) => row.contains(target));
    return cell === null ? undefined : { view, input, cell, target, row, missed };
  };
  const placeOf = ({ view, cell, target, row, missed }: NonNullable<ReturnType<typeof pressed>>, event: MouseEvent): EarlyPos => {
    if (cell) {
      const line = view.state.doc.lineAt(view.posAtDOM(row ?? target)).from;
      return { pos: inCell(view, line, cell) ?? view.posAtDOM(target), cell: true };
    }
    if (row && !row.classList.contains("cm-line")) return besideBlock(view, view.posAtDOM(row));
    if (!missed) return placeAt(view, event.clientX, event.clientY);
    const end = view.state.doc.length;
    return view.lineBlockAt(end).widget ? besideBlock(view, end) : { pos: end, cell: false };
  };
  /**
   * The press that began while the editor took no input, from then until its button is up. Its place follows each change:
   * something else can stand under the pointer by then, because the line shows its source or another person wrote above it.
   * It has no place any more once the note's document has come and says something else.
   */
  let down: { place: EarlyPos | null; event: MouseEvent } | null = null;
  /** Counts the press once more in its own click. The next press or key comes before that at times, and then it is over. */
  let late: (() => void) | null = null;
  /**
   * The press ends, and nothing goes back to its place. In a table cell the browser went on selecting until now, also where
   * the press did not count.
   */
  const end = () => {
    const lost = down && !down.place;
    down = null;
    if (lost && view?.dom.isConnected) leave(view);
  };
  /** Only a person's own press begins or ends one here, not a press that waited and is done now (`early-input.ts`). */
  const onAnyMouseDown = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    late = null;
    end();
  };
  /** No release comes from outside the window: the pointer comes back without a button. */
  const onPointerMove = ({ pointerType, buttons }: PointerEvent) => pointerType === "mouse" && !buttons && end();
  const onMouseDown = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    gap = null;
    const at = options.settling() ? pressed(event) : undefined;
    down = at ? { place: placeOf(at, event), event } : null;
    if (!at || at.row?.classList.contains("cm-line")) return;
    // Any press ends the old selection. In a line the editor does that itself.
    unselect(at.view);
    if (at.cell || !(at.row || at.missed)) return;
    // A drawn block would open its source now, under the pointer or at the end of the note.
    event.preventDefault();
    event.stopPropagation();
  };
  /**
   * It counts once the button is up, also when the editor is ready by then. The browser may send no click if the pressed
   * text was drawn anew, by the press itself or by another person's change.
   */
  const onRelease = (event: MouseEvent) => {
    const input = window.notebookEarlyInput;
    const pressed = down;
    if (!event.isTrusted || !pressed || !view || !input) return;
    const { place } = pressed;
    // After the browser has done its part of the event.
    if (!place) return void setTimeout(() => down === pressed && end());
    down = null;
    if (!(options.settling() || options.writable())) return;
    if (options.writable() && missed(view, place)) return leave(view);
    const { dom } = view;
    const { doc } = view.state;
    const count = () => {
      input.selectWhole(event);
      // Only text within one cell can be replaced there. Any other selection from a cell ends, and the press is a click.
      if (place.cell && view && !selectionOf(view)?.selected) unselect(view);
      if (document.getSelection()?.isCollapsed === false || !view?.state.selection.main.empty) return false;
      // From here on it is one of the places that wait.
      input.write(options.noteId, place, event, () => dom);
      told();
      return true;
    };
    if (count()) return;
    // Text that was selected before is let go only by the click, which comes right after this, if the browser sends one.
    const again = () => {
      if (late !== again) return;
      late = null;
      if (dom.isConnected && view?.state.doc.eq(doc)) count();
    };
    late = again;
    setTimeout(again);
  };
  /**
   * Text selected in a cell is the editor's own selection, too, as in a line. A cell is a field of its own, of which the
   * editor hears nothing by itself.
   */
  const onSelection = () => {
    const place = view && selectionOf(view);
    inTable = null;
    if (!view || !place?.cell) return;
    inTable = { anchor: place.selected?.from ?? place.pos, head: place.selected?.to ?? place.pos };
    view.dispatch({ selection: inTable });
  };
  /** The first key counts for selected text, which it replaces, and for a press whose button is still down. */
  const onKeyDown = (event: KeyboardEvent) => {
    const input = window.notebookEarlyInput;
    if (!view || !(options.settling() || down?.place) || !input?.types(event)) return;
    const { dom } = view;
    const place = input.overwrites(event) ? selectionOf(view) : down?.place;
    if (!place) return;
    down = late = null;
    input.write(options.noteId, place, event, () => dom);
    // From now on the place holds what was selected.
    collapse(view);
  };
  /** Beside a drawn block, the first letter in the finished editor makes the paragraph, too. The click changes nothing. */
  const onFirstLetter = ({ key, ctrlKey, metaKey }: KeyboardEvent) => {
    if (gap === null || !view?.hasFocus || !options.writable() || view.compositionStarted || ctrlKey || metaKey) return;
    if (key.length > 1 && !/^(Dead|Process|Unidentified)$/.test(key)) return;
    const { main } = view.state.selection;
    if (main.empty && main.head === gap) ownParagraph(view, gap);
    gap = null;
  };
  const listening = new AbortController();
  const { signal } = listening;
  // After the key or the composition that it tells of has ended.
  const told = () => setTimeout(() => view?.dom.isConnected && deliver(view));
  window.addEventListener(EARLY_INPUT, told, { signal });
  /** Finds the clicked places at once, before a press changes the text. The letters come after the presses. */
  const replay = (current: EditorView) => {
    if (!view) {
      window.addEventListener("mousedown", onAnyMouseDown, { signal, capture: true });
      options.port()?.addEventListener("mousedown", onMouseDown, { signal, capture: true });
      // The editor ends its own selection on the document first.
      window.addEventListener("mouseup", onRelease, { signal });
      window.addEventListener("click", () => late?.(), { signal });
      window.addEventListener("pointermove", onPointerMove, { signal });
      // The browser takes the pointer for a scroll, its menu or a drag, or the person goes to another window.
      for (const type of ["pointercancel", "contextmenu", "dragstart", "blur"]) window.addEventListener(type, end, { signal });
      document.addEventListener("selectionchange", () => options.settling() && onSelection(), { signal });
      window.addEventListener("keydown", onKeyDown, { signal, capture: true });
      window.addEventListener("keydown", onFirstLetter, { signal, capture: true });
    }
    view = current;
    const inside = inText(view);
    // The editor took the focus when it got ready, or a cell of a table has it since the press.
    if (uncounted && options.writable()) {
      uncounted = false;
      inTable = null;
      (inside ? leave : left)(view);
    }
    if (!inTable) onSelection();
    if (inTable && options.writable()) {
      const selection = inTable;
      inTable = null;
      if (inside || document.activeElement === document.body) {
        // The cell lost it when it became a field to write in. With the focus, the table takes it into the cell.
        const port = options.port();
        const top = port?.scrollTop ?? 0;
        view.focus();
        view.dispatch({ selection });
        queueMicrotask(() => port?.scrollTo(0, top));
      }
    }
    resolve(view);
    told();
  };

  /** The places that wait, also the one of a press whose button is still down. */
  const waiting = () =>
    [...(typing()?.places ?? []), ...(down ? [down] : [])].flatMap(({ place }) => (place && "pos" in place ? [place] : []));
  /** Everything else that moves along with a change. */
  const carry = (changes: ChangeDesc) => {
    // What others write directly before or behind the composed text is not a part of it.
    if (shown) {
      const from = changes.mapPos(shown.from, 1);
      shown = { from, to: Math.max(from, changes.mapPos(shown.to, -1)) };
    }
    if (title) title.at = changes.mapPos(title.at, -1);
    if (caret !== null) caret = changes.mapPos(caret, -1);
    if (gap !== null) gap = changes.mapPos(gap, -1);
    kept = kept?.map(changes) ?? null;
    written = written?.composeDesc(changes) ?? null;
  };

  /** The person went to a heading or a block. Writing goes on there, and until it can, the place waits like a clicked one. */
  const goesTo = (view: EditorView, pos: number) => {
    const input = window.notebookEarlyInput;
    if (!options.settling() || !input) return view.focus();
    resolve(view);
    const early = typing();
    const last = early?.places.at(-1)?.place;
    // It waits there since the press in the early view, with what was typed by now.
    if (last && "pos" in last && last.heading && last.pos === pos && document.activeElement === early?.field) return;
    input.write(options.noteId, { pos, cell: false, heading: true }, null, () => view.dom);
  };

  return {
    /**
     * The note's document has come, and `changes` make the text of the first view into its text. Unless that is the same,
     * what was typed goes into a paragraph below its place, and nothing else that was clicked or selected counts. Answers
     * what is selected then.
     */
    arrives: (view: EditorView, changes: ChangeSet): { anchor: number } | undefined => {
      const { doc, selection } = view.state;
      // Two texts with other signs for a line break are the same here.
      if (changes.apply(doc).eq(doc)) return;
      resolve(view);
      const settling = options.settling();
      const places = typing()?.places ?? [];
      since = settling && (!!down || !selection.main.empty || !!selectionOf(view));
      const clicked = since || (settling && places.length > 0);
      for (const typed of places) {
        const { place, text } = typed;
        if (!("pos" in place)) continue;
        // A heading is where the person wanted to go, wherever it stands now. Without letters, the caret waits there.
        const written = text || (typed === places.at(-1) && typing()?.field.value);
        typed.place =
          place.heading && !written && !deletes(changes, doc, place.pos)
            ? { ...place, pos: changes.mapPos(place.pos, 1) }
            : { pos: changes.mapPos(place.heading ? doc.lineAt(place.pos).to : place.pos, -1), cell: false, apart: true, gone: true };
      }
      if (down) {
        const { target, clientX, clientY, detail } = down.event;
        down.place = null;
        // The editor would go on selecting from a place that it compares itself.
        target?.dispatchEvent(new MouseEvent("mouseup", { clientX, clientY, detail, bubbles: true }));
      }
      carry(changes);
      if (!clicked) return;
      uncounted = true;
      return { anchor: 0 };
    },
    /** The text changed: what waits stays at its place. */
    moved: (tr: Transaction) => {
      const { changes } = tr;
      const before = tr.startState.doc;
      // Letters written at the same place before stand before these. A new paragraph behind a line leaves its end alone.
      const side = ({ apart, heading }: EarlyPos) => (heading || (tr.isUserEvent("input") && (apart || !tr.isUserEvent(BEHIND))) ? 1 : -1);
      for (const place of waiting()) {
        const { pos, selected } = place;
        place.pos = changes.mapPos(pos, selected ? -1 : side(place));
        if (deletes(changes, before, pos)) Object.assign(place, { apart: true, gone: true, cell: false, selected: undefined });
        // What comes to the edge of a selection is not selected.
        else if (selected) Object.assign(selected, { from: changes.mapPos(selected.from, 1), to: changes.mapPos(selected.to, -1) });
      }
      carry(changes);
    },
    replay,
    goesTo,
    /** A control in the text put the caret elsewhere and showed it: a link of the contents, "Show source", a comment. */
    jumped: (view: EditorView, { newSelection: { main } }: Transaction) => {
      if (options.settling() && main.empty) queueMicrotask(() => options.settling() && goesTo(view, main.head));
    },
    /** The person chose to go on writing, by a button beside the text: the caret comes back to the letters. */
    comesBack: () => {
      const early = typing();
      if (early) early.left = false;
    },
    /** Nobody can write in the note any more: the field goes, and whether letters go with it. */
    giveUp: () => {
      const lost = !!typing() && !!window.notebookEarlyInput?.lettersWait();
      dropEarlyTyping(options.noteId);
      return lost;
    },
    stop: () => {
      listening.abort();
      dropEarlyTyping(options.noteId);
    },
  };
};
