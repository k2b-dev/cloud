/**
 * What a person does in the early view of a note, before its editor stands there. A link acts at once. Everything else
 * waits: the press is kept with its place and done in the editor's row, which has the same elements. A selection moves
 * along in the same way. A change pressed in an editor that cannot be written in yet waits here as well.
 */
import type { ChangeDesc, EditorSelection } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { onCleanup } from "solid-js";

/** An element of a row: its note, the row's line, whether a drawn block or a line of text stands there, and the way to it. */
type Place = { note: string; line: number; block: boolean; path: number[] };
/**
 * `changes`: the press changes the note, as a task or the remove button of a tag does. `text` is what the pressed row
 * says, or in a drawn block the name of a button or the address of a link: a change is only done where the same still stands.
 */
type Press = Place & { changes: boolean; text: string };
type Selected = { anchor: Place & { offset: number }; head: Place & { offset: number } };
/** The row at the top edge of the scroll port, by its place among the rows, and how far below the edge it begins. */
type Scrolled = { note: string; row: number; below: number };
type EarlyInput = {
  /** Where the reader scrolled the server's rows, until the page draws them anew. */
  scrolled: Scrolled | null;
  drawnAnew: boolean;
  /** What waits for the editor, in the order in which it was pressed. */
  presses: Press[];
  /** The elements that a person can press, as a selector. */
  pressable: string;
  /** Those whose press changes the note: only a person who can write gets it done. */
  writes: string;
  selected: Selected | null;
  /** The pointer or the space key is down in the early view: the editor waits for its release. */
  held: boolean;
  /** The page's code asks before the person leaves (`holdEarlyPresses`); until then the browser does. */
  guarded: boolean;
};

const EARLY_INPUT = "notebook-early-input";

declare global {
  interface Window {
    notebookEarlyInput?: EarlyInput;
  }
}

/**
 * Listens from the first paint on, so it runs as a script beside the early view and may use nothing outside itself.
 * The listeners stay on the document: the view is drawn anew when the page starts, and gone when the editor comes.
 */
export const watchEarlyInput = (viewId: string, changed: string) => {
  if (window.notebookEarlyInput) return;
  const input: NonNullable<Window["notebookEarlyInput"]> = {
    scrolled: null,
    drawnAnew: false,
    presses: [],
    pressable: "a[href], button, summary, input[type=checkbox], .k2b-reference, .cm-link-icon, .cm-link-label[title], .cm-image-widget",
    writes: "input[type=checkbox], .cm-tag-remove, .cm-tag-add, .k2b-ste-table-add button",
    selected: null,
    held: false,
    guarded: false,
  };
  window.notebookEarlyInput = input;
  const rowOf = (node: Node | null) => {
    const element = node instanceof Element ? node : node?.parentElement;
    return element?.closest(`#${viewId} [data-line]`) ?? null;
  };
  const noteOf = () => document.getElementById(viewId)?.getAttribute("data-note") ?? "";
  const placeOf = (row: Element, node: Node) => {
    const path: number[] = [];
    for (let at = node; at !== row && at.parentNode; at = at.parentNode)
      path.unshift([...at.parentNode.childNodes].indexOf(at as ChildNode));
    return {
      note: noteOf(),
      line: Number(row.getAttribute("data-line")),
      block: !row.classList.contains("notebook-note-preview__line"),
      path,
    };
  };
  /** As a press on a link, so the page swap takes it if it runs already. */
  const follow = (href: string) => {
    const link = document.body.appendChild(document.createElement("a"));
    link.href = href;
    link.click();
    link.remove();
  };
  /** What a press here does: nothing, something at once, or something that waits for the editor. */
  const actionOf = (target: EventTarget | null) => {
    const row = target instanceof Node ? rowOf(target) : null;
    if (!row || !(target instanceof Element)) return null;
    const element = target.closest(input.pressable);
    if (!element || !row.contains(element)) return null;
    // Without the right to write, a task shows its state and nothing more.
    const readOnly = document.getElementById(viewId)?.hasAttribute("data-readonly");
    const changes = element.matches(input.writes);
    if (readOnly && changes) return { element, now: () => {} };
    const link = element.getAttribute("href");
    // The browser follows a link itself, and the page is not drawn anew while one is pressed. A heading of this note
    // opens in the editor.
    if (link !== null && !link.startsWith("#")) return null;
    const note = element.getAttribute("data-note-href");
    if (note) return { element, now: () => follow(note) };
    if (element.matches(".cm-link-icon, .cm-link-label")) {
      const url = element.getAttribute("title") ?? "";
      return {
        element,
        now: () => {
          if (["http:", "https:", "mailto:", "tel:"].includes(new URL(url, location.href).protocol))
            window.open(url, "_blank", "noopener,noreferrer");
        },
      };
    }
    const place = placeOf(row, element);
    const text = (place.block ? (element.getAttribute("aria-label") ?? link) : row.textContent) ?? "";
    return { press: { ...place, changes, text }, element };
  };
  const act = (action: NonNullable<ReturnType<typeof actionOf>>) => {
    if (action.now) return action.now();
    // Nothing has happened yet for the person, so a second press on the same place asks for the same thing.
    const pressed = JSON.stringify(action.press);
    if (!input.presses.some((press) => JSON.stringify(press) === pressed)) input.presses.push(action.press);
    action.element.setAttribute("aria-busy", "true");
    window.dispatchEvent(new Event(changed));
  };

  /** A change waits, and the page's code does not guard it yet. */
  const unguarded = () => !input.guarded && input.presses.some((press) => press.changes);
  /** The press that has not acted yet. A mouse always clicks; the click of a finger or a key may stay away. */
  let down: { action: NonNullable<ReturnType<typeof actionOf>>; x: number; y: number; time: number; mouse: boolean } | null = null;
  /** The last press acted without its click, which may still come. */
  let acted = false;
  /** Ends a press that lasts unusually long, so that the editor comes in any case. */
  let limit: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    clearTimeout(limit);
    if (!input.held) return;
    input.held = false;
    window.dispatchEvent(new Event(changed));
  };
  /**
   * The click does what was pressed. None comes when the pressed element was drawn anew in between. A finger's tap on an
   * element without a listener of its own may end without a click too, or with one beside the element, and so does a key
   * once the element has lost the focus.
   */
  const finish = (pressed: NonNullable<typeof down>, complete: boolean, waited: boolean) => {
    // Its click came, or the next press began.
    if (down !== pressed) return;
    const drawnAnew = !pressed.action.element.isConnected;
    if (!drawnAnew && !waited) return void setTimeout(() => finish(pressed, complete, true), 300);
    down = null;
    if (complete && (drawnAnew || !pressed.mouse)) {
      act(pressed.action);
      // Set last: following a link is a click as well.
      acted = true;
    }
    release();
  };
  /** The press ends without doing anything. */
  const giveUp = () => {
    down = null;
    release();
  };
  document.addEventListener(
    "pointerdown",
    (event) => {
      giveUp();
      acted = false;
      const inside = event.target instanceof Node && rowOf(event.target);
      // Another button opens a menu, and with a second finger a person zooms.
      if (!inside || event.button !== 0 || !event.isPrimary) return;
      input.held = true;
      limit = setTimeout(giveUp, 10_000);
      input.selected = null;
      // The browser may move a tap to an element near the finger; what stands exactly under it comes first.
      const action = actionOf(document.elementFromPoint(event.clientX, event.clientY)) ?? actionOf(event.target);
      if (action) down = { action, x: event.clientX, y: event.clientY, time: event.timeStamp, mouse: event.pointerType === "mouse" };
    },
    true,
  );
  document.addEventListener(
    "click",
    (event) => {
      // A click from the keyboard or from code has no detail and belongs to no press.
      const again = acted && event.detail > 0;
      const action = again ? null : actionOf(event.target);
      if (!again && !action) {
        // Until the page's code guards the change, a link loads a new document, so that the browser asks.
        if (unguarded() && event.target instanceof Element && event.target.closest("a[href]")) event.stopPropagation();
        return;
      }
      acted = false;
      down = null;
      setTimeout(release);
      event.preventDefault();
      event.stopPropagation();
      if (action) act(action);
    },
    true,
  );
  document.addEventListener(
    "pointerup",
    (event) => {
      const pressed = down;
      // The click of a mouse comes right after this event.
      setTimeout(() => {
        if (!pressed) return release();
        const near = Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < 10;
        // A finger that stays longer does not press.
        finish(pressed, near && (pressed.mouse || event.timeStamp - pressed.time < 500), false);
      });
    },
    true,
  );
  // The space key presses when it goes up, and only the element on which it went down.
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== " " || event.repeat || !(event.target instanceof Element)) return;
      const action = event.target.matches("button, summary, input") ? actionOf(event.target) : null;
      if (!action) return;
      giveUp();
      input.held = true;
      limit = setTimeout(giveUp, 10_000);
      down = { action, x: 0, y: 0, time: event.timeStamp, mouse: false };
    },
    true,
  );
  document.addEventListener(
    "keyup",
    (event) => {
      const pressed = down;
      if (event.key === " " && pressed) setTimeout(() => finish(pressed, true, false));
    },
    true,
  );
  // No release comes when the browser takes the pointer for its menu, for a drag or for a scroll, or when the person
  // changes to another window. A mouse that let go outside the window comes back without a button.
  for (const end of ["pointercancel", "contextmenu", "dragstart"]) document.addEventListener(end, giveUp, true);
  window.addEventListener("blur", giveUp);
  document.addEventListener(
    "pointermove",
    (event) => {
      if (input.held && event.pointerType === "mouse" && !event.buttons) giveUp();
    },
    true,
  );
  // A change that waits is work not yet saved: the browser asks before it leaves the page, as it does for typed text.
  window.addEventListener("beforeunload", (event) => {
    if (unguarded()) event.preventDefault();
  });
  // Scroll events do not bubble.
  document.addEventListener(
    "scroll",
    (event) => {
      const port = document.querySelector(`#${viewId} .k2b-scroll-area`);
      if (input.drawnAnew || !port || event.target !== port) return;
      const edge = port.getBoundingClientRect().top;
      const rows = [...port.querySelectorAll("[data-line]")];
      const row = rows.findIndex((at) => at.getBoundingClientRect().bottom > edge);
      input.scrolled = port.scrollTop < 1 || row < 0 ? null : { note: noteOf(), row, below: rows[row]!.getBoundingClientRect().top - edge };
    },
    true,
  );
  document.addEventListener("selectionchange", () => {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || !selection.anchorNode || !selection.focusNode) return;
    const [from, to] = [rowOf(selection.anchorNode), rowOf(selection.focusNode)];
    if (!from || !to) return;
    input.selected = {
      anchor: { ...placeOf(from, selection.anchorNode), offset: selection.anchorOffset },
      head: { ...placeOf(to, selection.focusNode), offset: selection.focusOffset },
    };
  });
};

/** The script beside the early view. Both names are this file's own, so nothing of a note stands in it. */
export const earlyInputScript = (viewId: string) => `(${watchEarlyInput})("${viewId}","${EARLY_INPUT}")`;
/** The same after a page swap, which runs no script of the page it brings. */
export const startEarlyInput = (viewId: string) => watchEarlyInput(viewId, EARLY_INPUT);

/** Runs `then` once no pointer is held down in the early view, so a press ends where it began. */
export const afterEarlyPress = (then: () => void) => {
  const next = () => {
    if (window.notebookEarlyInput?.held) return;
    window.removeEventListener(EARLY_INPUT, next);
    then();
  };
  window.addEventListener(EARLY_INPUT, next);
  next();
};

/** Whether a change pressed in the early view of this note still waits for the editor. */
export const earlyChangeWaits = (noteId: string): boolean =>
  !!window.notebookEarlyInput?.presses.some((press) => press.changes && press.note === noteId);

/**
 * For the view or the editor of a note, on mount: from now on its own `protectUnsavedInput` asks before the person leaves,
 * on every way out. What still waits when the note goes was asked about, so it is not done when the note opens again.
 */
export const holdEarlyPresses = (noteId: string) => {
  const input = window.notebookEarlyInput;
  if (!input) return;
  input.guarded = true;
  onCleanup(() => {
    input.presses = input.presses.filter((press) => press.note !== noteId);
  });
};

const nodeAt = (row: Element | undefined, path: number[]): Node | undefined =>
  path.reduce<Node | undefined>((node, index) => node?.childNodes[index], row);

/** Where a selection begins and ends in the rows drawn now, or `null` when they are no longer the same. */
const endsOf = (selected: Selected, rowOf: (place: Place) => Element | undefined) => {
  const [anchor, head] = [selected.anchor, selected.head].map((place) => ({
    node: nodeAt(rowOf(place), place.path),
    offset: place.offset,
  }));
  if (!anchor?.node || !head?.node) return null;
  const length = (node: Node) => (node instanceof CharacterData ? node.length : node.childNodes.length);
  if (anchor.offset > length(anchor.node) || head.offset > length(head.node)) return null;
  return { anchor: { ...anchor, node: anchor.node }, head: { ...head, node: head.node } };
};

const select = (ends: ReturnType<typeof endsOf>) => {
  if (ends) document.getSelection()?.setBaseAndExtent(ends.anchor.node, ends.anchor.offset, ends.head.node, ends.head.offset);
};

/** The rows drawn anew stand where the reader had scrolled the server's own. */
const keepEarlyScroll = (view: HTMLElement, input: EarlyInput) => {
  if (input.drawnAnew) return;
  input.drawnAnew = true;
  const port = view.querySelector(".k2b-scroll-area");
  if (!port) return;
  const groups = view.querySelectorAll<HTMLElement>(".notebook-note-preview__later");
  const show = (rows: "" | "hidden" | "visible") => {
    for (const group of groups) group.style.contentVisibility = rows;
  };
  const row = input.scrolled?.note === view.getAttribute("data-note") && view.querySelectorAll("[data-line]")[input.scrolled.row];
  if (!input.scrolled || !row) {
    // Rows well below the screen are not laid out a second time until the reader scrolls: the editor comes sooner so.
    show("hidden");
    if (groups[0] && groups[0].getBoundingClientRect().top < window.innerHeight * 1.5) show("");
    else port.addEventListener("scroll", () => show(""), { once: true });
    return;
  }
  // The rows above are laid out as well: with a height by estimate they would move the text once they come near the screen.
  show("visible");
  port.scrollTop += row.getBoundingClientRect().top - port.getBoundingClientRect().top - input.scrolled.below;
};

/** Scrolls and selects in the early view's own rows as the person did before they were drawn anew. */
export const keepEarlyPlace = (view: HTMLElement) => {
  const input = window.notebookEarlyInput;
  if (!input) return;
  keepEarlyScroll(view, input);
  const { selected } = input;
  if (selected?.anchor.note === view.getAttribute("data-note"))
    select(
      endsOf(selected, ({ line, block }) =>
        [...view.querySelectorAll(`[data-line="${line}"]`)].find((row) => row.classList.contains("notebook-note-preview__line") !== block),
      ),
    );
};

/** Where a drawn row of the editor stands in the note. */
const lineOf = (view: EditorView, row: Element) => view.state.doc.lineAt(view.posAtDOM(row)).number;
/** The editor's row for a place in the early view; rows far outside the screen are not drawn. */
const editorRow = (view: EditorView, { line, block }: Place) =>
  [...view.contentDOM.children].find((row) => row.classList.contains("cm-line") !== block && lineOf(view, row) === line);

/** Makes the selection of the early view in the editor, once. */
export const takeEarlySelection = (view: EditorView, noteId: string): void => {
  const input = window.notebookEarlyInput;
  const selected = input?.selected;
  if (!input || !selected) return;
  input.selected = null;
  if (selected.anchor.note !== noteId) return;
  const ends = endsOf(selected, (place) => editorRow(view, place));
  if (!ends) return;
  const [anchor, head] = [ends.anchor, ends.head].map(({ node, offset }) => view.posAtDOM(node, offset));
  view.dispatch({ selection: { anchor: anchor!, head: head! } });
  // An editor without focus leaves the page's own selection alone.
  select(ends);
};

/** The press on an element that the editor drew, as the early view keeps its own. */
const pressIn = (view: EditorView, note: string, element: Element, changes: boolean): Press | null => {
  const row = [...view.contentDOM.children].find((row) => row.contains(element));
  if (!row) return null;
  const path: number[] = [];
  for (let at: Element = element; at !== row && at.parentElement; at = at.parentElement)
    path.unshift([...at.parentElement.childNodes].indexOf(at));
  const block = !row.classList.contains("cm-line");
  const text = (block ? labelOf(element) : row.textContent) ?? "";
  return { note, line: lineOf(view, row), block, path, changes, text };
};
/** What names an element of a drawn block. */
const labelOf = (element: Element) => element.getAttribute("aria-label") ?? element.getAttribute("href");

/**
 * The place of a press in the note's text: the line of its row, or of the heading that its link names, from its start to
 * its end. `source` is what the line said when it was pressed, or `null` when the row said something else.
 */
type Kept = { from: number; to: number; source: string | null; heading: boolean };
type Found = { press: Press; element: HTMLElement | null };
/** Changes come first, then what opens beside the text and closes with a change, then everything else as it was pressed. */
const stepOf = ({ press, element }: Found) => (!press.changes ? 2 : element?.matches(".cm-tag-add") ? 1 : 0);
/**
 * Changes run from the end of the note to its start, also within a row, so that none moves the place of the next one. A
 * new row draws its whole table anew, so it comes after the other changes there.
 */
const inOrder = (one: Found, other: Found): number => {
  const step = stepOf(one) - stepOf(other);
  if (step || stepOf(one)) return step;
  const addsRow = ({ element }: Found) => Number(!!element?.matches(".k2b-ste-addRow"));
  const [here, there] = [one.press.path, other.press.path];
  const apart = here.findIndex((index, depth) => index !== there[depth]);
  return other.press.line - one.press.line || addsRow(one) - addsRow(other) || (there[apart] ?? 0) - (here[apart] ?? 0);
};

/** What a mouse says when its button goes down or up on an element. */
const pointer = (element: Element, type: "pointerdown" | "pointerup", at: MouseEventInit = {}) =>
  element.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      ...at,
      buttons: Number(type === "pointerdown"),
      isPrimary: true,
      pointerType: "mouse",
    }),
  );

/**
 * Does in the editor what was pressed in the early view, now or as soon as it is pressed. A task and
 * every other change wait until the person can write: also those pressed in the editor itself, which stands a while before
 * its document has opened. A press belongs to its place in the text, wherever the person reads by then, and it neither
 * scrolls the note nor takes the focus. `lost` tells the person when another text stands there.
 */
export const followEarlyPresses = (options: {
  noteId: string;
  view: () => EditorView | undefined;
  /** Whether the person can write, will be able to once the document has opened, or cannot in this editor. */
  writing: () => "now" | "soon" | "never";
  /** The line of the heading with this id in the editor's text. */
  headingLine: (id: string) => number | null;
  /** Runs `act` while the editor draws the row at this position, and shows again what the person was reading. */
  drawnAt: <T>(view: EditorView, pos: number, act: () => T) => T;
  lost: () => void;
}) => {
  let stopped = false;
  /** The places of the presses that wait; `moved` carries them through every change of the text. */
  const kept = new Map<Press, Kept>();
  /** The caret while a press far from the person acts, carried along in the same way. */
  let caret: EditorSelection | null = null;
  /** The line of a press now, and whether it still says the same. */
  const lineNow = (view: EditorView, press: Press) => {
    const { doc } = view.state;
    const place = kept.get(press);
    if (!place) return { line: doc.line(Math.min(press.line, doc.lines)), same: true };
    // Text put in right above or below may have parted the line from one of its ends.
    const lines = [doc.lineAt(place.from), doc.lineAt(place.to)];
    const same = lines.find((line) => line.text === place.source);
    return { line: same ?? lines[0]!, same: !!same };
  };
  const rowNow = (view: EditorView, press: Press) => editorRow(view, { ...press, line: lineNow(view, press).line.number });
  const onScreen = (view: EditorView, row: Element | undefined): boolean => {
    const port = view.dom.closest(".k2b-scroll-area")?.getBoundingClientRect();
    const box = row?.getBoundingClientRect();
    return !!port && !!box && box.bottom > port.top && box.top < port.bottom;
  };
  /** Runs `act` with the row of the press drawn: rows far outside the screen are not. */
  const drawn = <T>(view: EditorView, press: Press, act: () => T): T =>
    rowNow(view, press) ? act() : options.drawnAt(view, lineNow(view, press).line.from, act);
  const placeNow = (view: EditorView, press: Press): Kept => {
    const { doc } = view.state;
    // A link of the contents means its heading: the block with the link is drawn anew after every change.
    const heading = press.block && press.text.startsWith("#") ? options.headingLine(press.text.slice(1)) : null;
    const line = doc.line(Math.min(heading ?? press.line, doc.lines));
    const same = heading !== null || press.block || drawn(view, press, () => rowNow(view, press)?.textContent === press.text);
    return { from: line.from, to: line.to, source: same ? line.text : null, heading: heading !== null };
  };
  /** The pressed element, while the same still stands there. */
  const find = (view: EditorView, press: Press): HTMLElement | null => {
    if (press.changes && (options.writing() !== "now" || !lineNow(view, press).same)) return null;
    const element = drawn(view, press, () => nodeAt(rowNow(view, press), press.path));
    if (!(element instanceof HTMLElement) || element.matches(":disabled")) return null;
    return press.changes && press.block && (labelOf(element) ?? "") !== press.text ? null : element;
  };
  /**
   * The element of a press that changes nothing by itself. A change draws blocks such as a query anew, and what stands in
   * them comes from the server a little later. The press waits for it, and `ready` says for what else, unless the person
   * does something else first: then it is `"over"`.
   */
  const onceThere = (view: EditorView, press: Press, ready: () => boolean, ending: string[], until: number) =>
    new Promise<HTMLElement | "over" | null>((resolve) => {
      let over = false;
      const end = (event: Event) => {
        over ||= event.isTrusted;
      };
      for (const act of ending) window.addEventListener(act, end, { capture: true, passive: true });
      const look = () => {
        const element = over || stopped || !ready() ? null : find(view, press);
        const there = element && (!press.block || (labelOf(element) ?? "") === press.text);
        const late = performance.now() > until;
        // Drawing a row far away takes a while, so not in every frame.
        if (!there && !over && !stopped && !late)
          return void (onScreen(view, rowNow(view, press)) ? requestAnimationFrame(look) : setTimeout(look, 250));
        for (const act of ending) window.removeEventListener(act, end, true);
        resolve(there ? element : over || stopped ? "over" : null);
      };
      look();
    });
  const openHeading = (view: EditorView, press: Press): boolean => {
    const { line, same } = lineNow(view, press);
    if (!same) return false;
    // A new row of a table takes the caret a little later, unless the pointer went down somewhere else by then.
    pointer(view.contentDOM, "pointerdown");
    pointer(view.contentDOM, "pointerup");
    view.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
    view.focus();
    return true;
  };
  /** A press of the person themselves, and not one that is done for them here. */
  let doing = false;
  const pressOn = (element: HTMLElement) => {
    const box = element.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, view: window, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
    doing = true;
    pointer(element, "pointerdown", at);
    element.dispatchEvent(new MouseEvent("mousedown", { ...at, buttons: 1, detail: 1 }));
    pointer(element, "pointerup", at);
    element.dispatchEvent(new MouseEvent("mouseup", { ...at, detail: 1 }));
    // Pressing a task redraws its line, so its box is gone by now.
    if (element.isConnected) element.click();
    doing = false;
  };
  /** Gives the focus back to where the person has it. */
  const keepFocus = (view: EditorView, act: () => boolean): boolean => {
    const before = document.activeElement;
    const done = act();
    const after = document.activeElement;
    if (after !== before && before instanceof HTMLElement && before.isConnected) {
      if (before === document.body && after instanceof HTMLElement) after.blur();
      // The editor's own way: WebKit scrolls to the caret in a text that gets the focus, whatever it is asked.
      if (before === view.contentDOM) view.focus();
      else before.focus({ preventScroll: true });
    }
    return done;
  };
  /**
   * Presses in a row that the person does not see: what they read and their focus stay. So does their caret when the press
   * changes the note. "Show source" shows it only while the caret stands in its block.
   */
  const pressFar = (view: EditorView, press: Press, act: () => boolean): boolean =>
    keepFocus(view, () => {
      caret = view.state.selection;
      const done = options.drawnAt(view, lineNow(view, press).line.from, act);
      if (press.changes && !caret.eq(view.state.selection)) view.dispatch({ selection: caret });
      caret = null;
      return done;
    });
  const perform = async (view: EditorView, { press, element: found }: Found): Promise<boolean> => {
    if (kept.get(press)?.heading) return openHeading(view, press);
    let element = found;
    if (!press.changes || found?.matches(".cm-tag-add")) {
      // The choice of a tag opens beside its row and takes the focus, so it waits until the person is there again.
      const [ready, ending, until] = press.changes
        ? [() => onScreen(view, rowNow(view, press)), ["pointerdown", "keydown"], Number.POSITIVE_INFINITY]
        : [() => true, ["pointerdown", "keydown", "wheel"], performance.now() + 10_000];
      const there = await onceThere(view, press, ready, ending, until);
      if (there === "over") return true;
      element = there;
    }
    if (!element) return false;
    const act = () => {
      // A press before this one may have drawn the row anew.
      const now = element.isConnected ? element : nodeAt(rowNow(view, press), press.path);
      if (!(now instanceof HTMLElement)) return false;
      pressOn(now);
      return true;
    };
    if (!onScreen(view, rowNow(view, press))) return pressFar(view, press, act);
    // In the text the caret goes where it was pressed; a field beside it keeps what the person types.
    const { activeElement } = document;
    return activeElement === document.body || view.dom.contains(activeElement) ? act() : keepFocus(view, act);
  };
  const replay = async () => {
    const input = window.notebookEarlyInput;
    const view = options.view();
    if (!input || !view || stopped) return;
    const mine = input.presses.filter((press) => press.note === options.noteId);
    for (const press of mine) if (!kept.has(press)) kept.set(press, placeNow(view, press));
    // A jump to a heading would leave the row of a change that waits, so everything waits with it.
    if (options.writing() === "soon" && mine.some((press) => press.changes)) return;
    input.presses = input.presses.filter((press) => press.note !== options.noteId);
    // All are looked up before the first one acts: a change may move or redraw what the next one belongs to.
    const found = mine.map((press) => ({ press, element: find(view, press) })).sort(inOrder);
    let undone = false;
    // Each one is awaited: what a press left for right after it runs before the next, as between two presses of a person.
    for (const one of found) {
      const done = perform(view, one).then((done) => {
        kept.delete(one.press);
        if (!done && !undone && !stopped) options.lost();
        undone ||= !done;
      });
      // The choice of a tag may wait for the person to scroll back.
      if (stepOf(one) !== 1) await done;
      else await Promise.resolve();
    }
  };

  const keep = (press: Press) => {
    const input = window.notebookEarlyInput;
    const again = input?.presses.some((other) => JSON.stringify(other) === JSON.stringify(press));
    if (!input || again) return void kept.delete(press);
    input.presses.push(press);
    // Not within the click of a key: the browser lets no second click through to the same button until that one has ended.
    setTimeout(() => void replay());
  };
  /**
   * The press that began while the document was still opening. It may open, or a row be drawn anew, before the button, the
   * finger or the key goes up. A change is then done from here and nowhere else, so that it happens once.
   */
  let under: { press: Press; element: Element; x: number; y: number; time: number; mouse: boolean } | null = null;
  /** The last press was done without its click, which may still come. */
  let acted = false;
  const giveUp = () => {
    if (under) kept.delete(under.press);
    under = null;
  };
  const elementOf = (event: Event) => {
    const input = window.notebookEarlyInput;
    const element = input && event.target instanceof Element && event.target.closest(input.pressable);
    return element && options.view()?.contentDOM.contains(element) ? element : null;
  };
  const changes = (element: Element) => element.matches(window.notebookEarlyInput?.writes ?? "");
  const begin = (event: PointerEvent | KeyboardEvent) => {
    if (doing) return;
    const key = event instanceof KeyboardEvent;
    if (key && (event.key !== " " || event.repeat)) return;
    giveUp();
    acted = false;
    const view = options.view();
    const element = elementOf(event);
    if (!view || !element || options.writing() !== "soon") return;
    if (key ? !element.matches("button, summary, input") : event.button !== 0 || !event.isPrimary) return;
    const press = pressIn(view, options.noteId, element, changes(element));
    if (!press) return;
    kept.set(press, placeNow(view, press));
    const [x, y, mouse] = key ? [0, 0, false] : [event.clientX, event.clientY, event.pointerType === "mouse"];
    under = { press, element, x, y, time: event.timeStamp, mouse };
  };
  /** Its click comes right after the release, for a finger a little later, or not at all as in the early view. */
  const finish = (pressed: NonNullable<typeof under>, complete: boolean, waited: boolean) => {
    if (under !== pressed || stopped) return;
    const drawnAnew = !pressed.element.isConnected;
    if (!drawnAnew && !waited) return void setTimeout(() => finish(pressed, complete, true), 300);
    if (!complete || !(drawnAnew || (!pressed.mouse && pressed.press.changes))) return giveUp();
    under = null;
    acted = true;
    keep(pressed.press);
  };
  const release = (event: PointerEvent | KeyboardEvent) => {
    const pressed = under;
    if (doing || !pressed) return;
    let complete = true;
    if (event instanceof KeyboardEvent) {
      if (event.key !== " ") return;
    } else {
      const near = Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < 10;
      complete = near && (pressed.mouse || event.timeStamp - pressed.time < 500);
    }
    setTimeout(() => finish(pressed, complete, false));
  };
  const hold = (event: MouseEvent) => {
    if (doing) return;
    const view = options.view();
    const element = elementOf(event);
    if (!view || !element) return;
    const pressed = under;
    const late = acted && event.detail > 0;
    // A press of its own in an editor that can be written in, or one that changes nothing: the editor does it.
    if (!late && (!changes(element) || !(pressed?.press.changes || options.writing() === "soon"))) {
      if (event.type === "click") giveUp();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.type !== "click" || late) return;
    under = null;
    element.setAttribute("aria-busy", "true");
    if (pressed && (pressed.element === element || !pressed.element.isConnected)) return keep(pressed.press);
    // From code or a reader's own command, without a press before it.
    if (pressed) kept.delete(pressed.press);
    const press = pressIn(view, options.noteId, element, true);
    if (!press) return;
    kept.set(press, placeNow(view, press));
    keep(press);
  };
  const listening = new AbortController();
  const capture = { capture: true, signal: listening.signal };
  window.addEventListener(EARLY_INPUT, replay, capture);
  for (const type of ["pointerdown", "keydown"] as const) document.addEventListener(type, begin, capture);
  for (const type of ["pointerup", "keyup"] as const) document.addEventListener(type, release, capture);
  for (const type of ["mousedown", "click"] as const) document.addEventListener(type, hold, capture);
  for (const type of ["pointercancel", "contextmenu", "dragstart"]) document.addEventListener(type, giveUp, capture);
  window.addEventListener("blur", giveUp, { signal: listening.signal });
  return {
    replay,
    /** The text changed: what waits stays with its row or its heading. */
    moved: (changes: ChangeDesc) => {
      for (const place of kept.values()) {
        place.from = changes.mapPos(place.from, 1);
        place.to = changes.mapPos(place.to, -1);
      }
      caret = caret?.map(changes) ?? null;
    },
    stop: () => {
      stopped = true;
      listening.abort();
    },
  };
};
