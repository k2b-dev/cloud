/**
 * What a person does in the early view of a note, before its editor stands there. A link acts at once. Everything else
 * waits: the press is kept with its place and done in the editor's row, which has the same elements. A selection moves
 * along in the same way. A change pressed in an editor that cannot be written in yet waits here as well.
 */
import type { ChangeSet, EditorSelection, Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { onCleanup } from "solid-js";
import { plainLines, sameLine } from "./same-line";

/** A row: its note, its line, and whether a drawn block or a line of text stands there. */
type Row = { note: string; line: number; block: boolean };
/** A node of a row, by the way to it. */
type Place = Row & { path: number[] };
/**
 * `changes`: the press changes the note, as a task does. `tag`: it opens the menu of a tag in the text. `kind` is the selector that the
 * pressed element matches, `name` its label, its address or the comment it stands for, and `nth` tells it from the others
 * of this kind and name in its row. `text` is what the row says, unless a drawn block stands there.
 */
type Press = Row & {
  changes: boolean;
  comment: boolean;
  tag: boolean;
  kind: string;
  name: string;
  nth: number;
  text: string;
  head?: HeadPress;
};
/** What was pressed under the title (`noteHeadHtml`), by its attribute and the value of it. The page answers it, not the editor. */
type HeadPress = { name: string; value: string };
type Selected = { anchor: Place & { offset: number }; head: Place & { offset: number } };
/** The row at the top edge of the scroll port, by its place among the rows, and how far below the edge it begins. */
type Scrolled = { note: string; row: number; below: number };
type EarlyInput = {
  /** Where the reader scrolled the server's rows, until the page draws them anew. */
  scrolled: Scrolled | null;
  /** The note whose early view the reader has scrolled, also when it stands at its top again. */
  scrolledNote: string | null;
  drawnAnew: boolean;
  /** What waits for the editor, in the order in which it was pressed. */
  presses: Press[];
  /** The elements that a person can press, as a selector. */
  pressable: string;
  /** Text with a comment, which a person can press where nothing else can be pressed. */
  passages: string;
  /** Those whose press changes the note: only a person who can write gets it done. */
  writes: string;
  /** The press on an element of a row, the same for the early view and for the editor. */
  pressOf: (row: Element, place: Row, element: Element) => Press;
  /** `root` and the elements in it with the kind and the name of a press: an image is a row of its own. */
  equals: (root: Element, press: Pick<Press, "kind" | "name">) => HTMLElement[];
  selected: Selected | null;
  /** The pointer or the space key is down in the early view: the editor waits for its release. */
  held: boolean;
  /** The page's code answers what stands under the title (`takeHeadPresses`); until then a press there waits as well. */
  headAnswers: boolean;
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
  const nameOf = (element: Element) =>
    element.getAttribute("data-annotation") ?? element.getAttribute("aria-label") ?? element.getAttribute("href") ?? "";
  const input: NonNullable<Window["notebookEarlyInput"]> = {
    scrolled: null,
    scrolledNote: null,
    drawnAnew: false,
    presses: [],
    pressable:
      "a[href], button, summary, input[type=checkbox], [role=button], .k2b-reference, .cm-link-icon, .cm-link-label[title], .cm-image-widget",
    passages: ".cm-annotation",
    writes: "input[type=checkbox], .cm-tag-add, .k2b-ste-table-add button",
    pressOf: (row, place, element) => {
      const kind = [...input.pressable.split(", "), input.passages].find((kind) => element.matches(kind)) ?? "";
      const name = nameOf(element);
      return {
        ...place,
        changes: element.matches(input.writes),
        comment: element.hasAttribute("data-annotation"),
        tag: element.matches(".cm-tag"),
        kind,
        name,
        nth: input.equals(row, { kind, name }).indexOf(element as HTMLElement),
        text: place.block ? "" : (row.textContent ?? ""),
      };
    },
    equals: (root, { kind, name }) =>
      [root as HTMLElement, ...root.querySelectorAll<HTMLElement>(kind)].filter(
        (element) => element.matches(kind) && nameOf(element) === name,
      ),
    selected: null,
    held: false,
    headAnswers: false,
    guarded: false,
  };
  window.notebookEarlyInput = input;
  const rowOf = (node: Node | null) => {
    const element = node instanceof Element ? node : node?.parentElement;
    return element?.closest(`#${viewId} [data-line]`) ?? null;
  };
  const noteOf = () => document.getElementById(viewId)?.getAttribute("data-note") ?? "";
  const placeOf = (row: Element) => ({
    note: noteOf(),
    line: Number(row.getAttribute("data-line")),
    block: !row.classList.contains("notebook-note-preview__line"),
  });
  const pathTo = (row: Element, node: Node) => {
    const path: number[] = [];
    for (let at = node; at !== row && at.parentNode; at = at.parentNode)
      path.unshift([...at.parentNode.childNodes].indexOf(at as ChildNode));
    return path;
  };
  /** As a press on a link, so the page swap takes it if it runs already. */
  const follow = (href: string) => {
    const link = document.body.appendChild(document.createElement("a"));
    link.href = href;
    link.click();
    link.remove();
  };
  const headOf = (element: Element): HeadPress | null => {
    const attribute = element.closest(".nb-head") && [...element.attributes].find(({ name }) => name.startsWith("data-nb-"));
    return attribute ? { name: attribute.name, value: attribute.value } : null;
  };
  /** What a press here does: nothing, something at once, or something that waits for the editor. */
  const actionOf = (target: EventTarget | null, event: MouseEvent | KeyboardEvent) => {
    const row = target instanceof Node ? rowOf(target) : null;
    if (!row || !(target instanceof Element)) return null;
    const element = [target.closest(input.pressable), target.closest(input.passages)].find((element) => row.contains(element));
    if (!element) return null;
    const head = headOf(element);
    if (head) return input.headAnswers ? null : { press: { ...input.pressOf(row, placeOf(row), element), head }, element };
    // Without the right to write, a task shows its state and nothing more.
    const readOnly = document.getElementById(viewId)?.hasAttribute("data-readonly");
    const changes = element.matches(input.writes);
    if (readOnly && changes) return { element, now: () => {} };
    const link = element.getAttribute("href");
    // The browser follows a link itself, and the page is not drawn anew while one is pressed. A heading of this note
    // opens in the editor, and so does the menu of a tag in the list of a query, but not of one under the title, unless a key asks for a new tab.
    const tag = element.matches("a.nb-tag:not(.nb-head *)") && !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
    if (link !== null && !link.startsWith("#") && !tag) return null;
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
    return { press: input.pressOf(row, placeOf(row), element), element };
  };
  const act = (action: NonNullable<ReturnType<typeof actionOf>>) => {
    if (action.now) return action.now();
    // Nothing has happened yet for the person, so a second press on the same place asks for the same thing.
    const pressed = JSON.stringify(action.press);
    const same = (press: Press) => JSON.stringify(press) === pressed;
    // Under the title the last one counts: a press beside the panel of the last change closes it again.
    if (action.press.head) input.presses = input.presses.filter((press) => !same(press));
    if (!input.presses.some(same)) input.presses.push(action.press);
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
  /** Releases after this event, unless the next press has begun by then: the editor waits for that one, too. */
  const releaseSoon = () => {
    const own = limit;
    setTimeout(() => own === limit && release());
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
      const action = actionOf(document.elementFromPoint(event.clientX, event.clientY), event) ?? actionOf(event.target, event);
      if (action) down = { action, x: event.clientX, y: event.clientY, time: event.timeStamp, mouse: event.pointerType === "mouse" };
    },
    true,
  );
  document.addEventListener(
    "click",
    (event) => {
      // A click from the keyboard or from code has no detail and belongs to no press.
      const again = acted && event.detail > 0;
      const pressed = again ? null : actionOf(event.target, event);
      // A click that ends a selection in a commented passage selects, as in the editor.
      const selects = !!pressed?.element.matches(input.passages) && document.getSelection()?.isCollapsed === false;
      const action = selects ? null : pressed;
      if (!again && !action) {
        // Until the page's code guards the change, a link loads a new document, so that the browser asks.
        if (unguarded() && event.target instanceof Element && event.target.closest("a[href]")) event.stopPropagation();
        // The page answers this click, also when the press began before it could.
        if (event.target instanceof Element && event.target.closest(".nb-head button")) {
          down = null;
          releaseSoon();
        }
        if (selects) giveUp();
        return;
      }
      acted = false;
      down = null;
      releaseSoon();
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
      if (!pressed) return releaseSoon();
      // The click of a mouse comes right after this event.
      setTimeout(() => {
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
      if (![" ", "Enter"].includes(event.key) || event.repeat || !(event.target instanceof Element)) return;
      // An image and the result of a formula are no buttons of the browser. The editor presses them as the key goes down.
      const own = event.target.matches(".cm-image-widget, [role=button]") ? actionOf(event.target, event) : null;
      if (own) {
        event.preventDefault();
        return act(own);
      }
      if (event.key !== " ") return;
      const action = event.target.matches("button, summary, input") ? actionOf(event.target, event) : null;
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
      const view = document.getElementById(viewId);
      const port = view?.querySelector(".k2b-scroll-area");
      if (!view || !port || event.target !== port) return;
      // `returned`: how far the page itself scrolled the view, back to where the note was read (entry-position.ts).
      if (Math.abs(port.scrollTop - Number(view.dataset.returned ?? 0)) >= 1) input.scrolledNote = noteOf();
      if (input.drawnAnew) return;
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
      anchor: { ...placeOf(from), path: pathTo(from, selection.anchorNode), offset: selection.anchorOffset },
      head: { ...placeOf(to), path: pathTo(to, selection.focusNode), offset: selection.focusOffset },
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

/**
 * Hands the presses under the title of a note to the page in their order: those from before it could answer, and one that
 * began by then and ends later. From now on every other click there reaches the page by itself.
 */
export const takeHeadPresses = (noteId: () => string, answer: (press: HeadPress) => void): (() => void) => {
  const input = window.notebookEarlyInput;
  if (!input) return () => {};
  const take = () => {
    const mine = input.presses.filter((press) => press.head && press.note === noteId());
    input.presses = input.presses.filter((press) => !mine.includes(press));
    for (const { head } of mine) answer(head!);
  };
  // After the component that answers stands, and after the click or the release that a press ends with.
  const soon = () => queueMicrotask(take);
  input.headAnswers = true;
  window.addEventListener(EARLY_INPUT, soon);
  soon();
  return () => {
    input.headAnswers = false;
    window.removeEventListener(EARLY_INPUT, soon);
  };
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
    if (input.scrolledNote === noteId) input.scrolledNote = null;
  });
};

/** Whether the reader has scrolled this early view. Its scroll event may still be on its way. */
export const earlyViewScrolled = (view: HTMLElement): boolean =>
  (!!view.dataset.note && window.notebookEarlyInput?.scrolledNote === view.dataset.note) ||
  Math.abs((view.querySelector(".k2b-scroll-area")?.scrollTop ?? 0) - Number(view.dataset.returned ?? 0)) >= 1;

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
export const editorRow = (view: EditorView, { line, block }: Pick<Row, "line" | "block">) =>
  [...view.contentDOM.children].find((row) => row.classList.contains("cm-line") !== block && lineOf(view, row) === line);

/** Makes the selection of the early view in the editor, once, and only in the same `text`. */
export const takeEarlySelection = (view: EditorView, noteId: string, text: string): void => {
  const input = window.notebookEarlyInput;
  const selected = input?.selected;
  if (!input || !selected) return;
  input.selected = null;
  if (selected.anchor.note !== noteId || view.state.doc.toString() !== text) return;
  const ends = endsOf(selected, (place) => editorRow(view, place));
  if (!ends) return;
  const [anchor, head] = [ends.anchor, ends.head].map(({ node, offset }) => view.posAtDOM(node, offset));
  // As in the editor, a press on a block with a button for its source places no caret.
  if (anchor === head && selected.head.block && editorRow(view, selected.head)?.querySelector(".cm-source-toggle")) return;
  view.dispatch({ selection: { anchor: anchor!, head: head! } });
  // An editor without focus leaves the page's own selection alone.
  select(ends);
};

/**
 * Where the element of a press stands in the note's text now: the line of its row, of its row in a table or of its tag in
 * a notice, or the heading that its link names, from the line's start to its end. `nth` tells it from the elements of the
 * same kind and name there.
 *
 * `says` is what stands there, and nothing is pressed where anything else stands: then the place is `lost`. A line
 * further down in a block has no element of its own that says so. Where several elements of the block are alike, `lines`
 * therefore counts all of its lines; an element that is `alone` has to be so still.
 */
type Kept = {
  from: number;
  to: number;
  lines: number;
  says: string;
  nth: number;
  alone: boolean;
  /** Its place among all elements of the row. */
  order: number;
  heading: boolean;
  /** The menu of a tag and the choice of one more open beside the row and take the focus, so they wait until the person sees the row. */
  opens: boolean;
  addsRow: boolean;
  lost: boolean;
};
const LOST: Kept = {
  from: 0,
  to: 0,
  lines: 1,
  says: "",
  nth: 0,
  alone: false,
  order: 0,
  heading: false,
  opens: false,
  addsRow: false,
  lost: true,
};
/** Whether a change deletes a line whole or beyond one of its ends. */
const cutsLine = (changes: ChangeSet, { from, to }: Kept): boolean => {
  let cuts = false;
  changes.iterChangedRanges((start, end) => {
    if (start < end && start <= to && end >= from)
      cuts ||= (start <= from && end >= to) || (start < from && end > from) || (start < to && end > to);
  }, true);
  return cuts;
};
/** Changes come first, then the choice of a tag, then everything else as it was pressed. */
const stepOf = ([press, place]: [Press, Kept]) => (place.opens ? 1 : press.changes ? 0 : 2);
/**
 * Changes run from the end of the note to its start, also within a row, so that none moves the place of the next one. A
 * new row draws its whole table anew, so it comes after the other changes there.
 */
const inOrder = (one: [Press, Kept], other: [Press, Kept]): number => {
  const step = stepOf(one) - stepOf(other);
  if (step || stepOf(one)) return step;
  const [here, there] = [one[1], other[1]];
  return other[0].line - one[0].line || Number(here.addsRow) - Number(there.addsRow) || there.order - here.order;
};

/** A press is being done for the person here. */
let doing = false;
/** Whether the click that runs now repeats an earlier press of the person, so it closes nothing they opened since. */
export const repeatsPress = (): boolean => doing;

/**
 * Does in the editor what was pressed in the early view, now or as soon as it is pressed. A task and
 * every other change wait until the person can write: also those pressed in the editor itself, which stands a while before
 * its document has opened. A press belongs to its place in the text, wherever the person reads by then, and it neither
 * scrolls the note nor takes the focus. It is done only where that place is certain, and `notDone` tells the person about
 * every other one.
 */
export const followEarlyPresses = (options: {
  noteId: string;
  /** The text that the early view shows. */
  text: string;
  view: () => EditorView | undefined;
  /** Whether the person can write, will be able to once the document has opened, or cannot in this editor. */
  writing: () => "now" | "soon" | "never";
  /** The line of the heading with this id in the editor's text. */
  headingLine: (id: string) => number | null;
  /** The line of a row in the table that begins at this position. */
  tableLine: (view: EditorView, from: number, row: number) => number | null;
  /** Opens a comment, or says that it is gone. */
  openComment: (id: string) => boolean;
  /** Opens the menu of the `nth` tag with this name in the line at `from`, also where its source shows by now. */
  openTag: (view: EditorView, from: number, name: string, nth: number) => boolean;
  /** Runs `act` while the editor draws the row at this position, and shows again what the person was reading. */
  drawnAt: <T>(view: EditorView, pos: number, act: () => T) => T;
  /** The text at the place of the press has changed, or the press could not be done for another reason. */
  notDone: (why: "changed" | "late") => void;
}) => {
  let stopped = false;
  /** The places of the presses that wait; `moved` carries them through every change of the text. */
  const kept = new Map<Press, Kept>();
  /** The caret while a press far from the person acts, carried along in the same way. */
  let caret: EditorSelection | null = null;
  const isBlock = (row: Element) => !row.classList.contains("cm-line");
  const rowOf = (view: EditorView, element: Element) => [...view.contentDOM.children].find((row) => row.contains(element));
  /** The line that an element belongs to by itself, or `null` when that is the line of its row. */
  const ownLine = (view: EditorView, row: Element, element: Element): number | null => {
    const tag = element.closest("[data-from]")?.getAttribute("data-from");
    if (tag) return view.state.doc.lineAt(Math.min(Number(tag), view.state.doc.length)).number;
    const tableRow = element.closest("tr[data-r]")?.getAttribute("data-r");
    return tableRow ? options.tableLine(view, view.posAtDOM(row), Number(tableRow)) : null;
  };
  /** The elements of the kind and name of a press that belong to this line, as far as the editor draws them. */
  const equalsAt = (view: EditorView, press: Press, line: number) =>
    (window.notebookEarlyInput?.equals(view.contentDOM, press) ?? []).filter((element) => {
      const row = rowOf(view, element);
      return row && isBlock(row) === press.block && (ownLine(view, row, element) ?? lineOf(view, row)) === line;
    });
  /** The pressed element where it is drawn now. */
  const look = (view: EditorView, press: Press): HTMLElement | null => {
    const place = kept.get(press);
    if (!place || place.lost) return null;
    const equals = equalsAt(view, press, view.state.doc.lineAt(place.from).number);
    return place.alone && equals.length > 1 ? null : (equals[place.nth] ?? null);
  };
  /** The row of a press, unless it is folded away or far outside the screen. */
  const rowNow = (view: EditorView, { block }: Press, from: number) => {
    const at = view.lineBlockAt(from).from;
    if (!block && at !== from) return undefined;
    const line = view.state.doc.lineAt(at).number;
    return [...view.contentDOM.children].find((row) => isBlock(row) === block && lineOf(view, row) === line);
  };
  const onScreen = (view: EditorView, element: Element | null | undefined): boolean => {
    const port = view.dom.closest(".k2b-scroll-area")?.getBoundingClientRect();
    const box = element?.getBoundingClientRect();
    return !!port && !!box && box.bottom > port.top && box.top < port.bottom;
  };
  /** Runs `act` with the row of the press drawn. */
  const drawn = <T>(view: EditorView, press: Press, from: number, act: () => T): T =>
    rowNow(view, press, from) ? act() : options.drawnAt(view, from, act);
  const saysAt = (doc: Transaction["newDoc"], line: number, lines: number): string =>
    plainLines(doc.sliceString(doc.line(line).from, doc.line(Math.min(line + lines - 1, doc.lines)).to)).join("\n");
  /** The place of a press that was made in the text as the editor has it now. */
  const placeNow = (view: EditorView, press: Press): Kept => {
    const { doc } = view.state;
    if (press.line > doc.lines) return LOST;
    const placeAt = (line: number, place: Partial<Kept>): Kept => {
      const { from, to } = doc.line(line);
      const lines = place.lines ?? 1;
      return { ...LOST, from, to, says: saysAt(doc, line, lines), ...place, lines, lost: false };
    };
    // A comment is known by its name, wherever its passage stands.
    if (press.comment) return placeAt(press.line, {});
    // A link of the contents means its heading: the block with the link is drawn anew after every change.
    const heading = press.block && press.name.startsWith("#") ? options.headingLine(press.name.slice(1)) : null;
    if (heading !== null) return placeAt(heading, { heading: true });
    const { from } = doc.line(press.line);
    return drawn(view, press, from, () => {
      const row = rowNow(view, press, from);
      const element = row && window.notebookEarlyInput?.equals(row, press)[press.nth];
      if (!row || !element || (!press.block && row.textContent !== press.text)) return LOST;
      const own = ownLine(view, row, element);
      const line = own ?? press.line;
      const equals = equalsAt(view, press, line);
      const block = view.lineBlockAt(from);
      const inside = own === null && press.block && doc.lineAt(block.to).number - press.line;
      return placeAt(line, {
        lines: inside && equals.length > 1 ? inside + 1 : 1,
        alone: !!inside && equals.length === 1,
        nth: equals.indexOf(element),
        order: [...row.querySelectorAll("*")].indexOf(element),
        opens: element.matches(".cm-tag, .cm-tag-add"),
        addsRow: element.matches(".k2b-ste-addRow"),
      });
    });
  };
  /**
   * Waits for the element of a press that changes nothing by itself, or for the person to see the row where one more tag
   * is chosen. A change draws blocks such as a query anew, and what stands in them may come from the server a little
   * later. What the person does by then goes first: a click or a typed word ends the wait.
   */
  const onceThere = (view: EditorView, press: Press, place: Kept) =>
    new Promise<HTMLElement | "done" | "changed" | "late">((resolve) => {
      let next: EventTarget | null = null;
      const end = (event: Event) => {
        if (event.isTrusted && !event.defaultPrevented) next ??= event.target;
      };
      for (const act of ["click", "input"]) document.addEventListener(act, end, true);
      let until = performance.now() + 10_000;
      const ask = (): HTMLElement | "done" | "changed" | "late" | null => {
        if (stopped) return "done";
        if (place.lost) return "changed";
        const element = place.opens ? look(view, press) : drawn(view, press, place.from, () => look(view, press));
        // The person has pressed it once more themselves.
        if (next) return element && next instanceof Node && element.contains(next) ? "done" : "late";
        if (element && (!place.opens || onScreen(view, element))) return element;
        // Time passes only while the row stands there without the element.
        if (place.opens && !onScreen(view, rowNow(view, press, place.from))) until = performance.now() + 10_000;
        return performance.now() > until ? "late" : null;
      };
      const wait = () => {
        const there = ask();
        // Drawing a row far away takes a while, so not in every frame.
        if (there === null)
          return void (onScreen(view, rowNow(view, press, place.from)) ? requestAnimationFrame(wait) : setTimeout(wait, 250));
        for (const act of ["click", "input"]) document.removeEventListener(act, end, true);
        resolve(there);
      };
      wait();
    });
  const openHeading = (view: EditorView, place: Kept) => {
    // A new row of a table takes the caret a little later, unless the person did something else by then. This says so to
    // the editor alone: a pointer press would close what is open beside it.
    view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
    view.dispatch({ selection: { anchor: place.from }, scrollIntoView: true });
    if (inNote(view)) view.focus();
  };
  /** The person is in no field, panel or dialog beside the text. */
  const inNote = (view: EditorView) => document.activeElement === document.body || view.dom.contains(document.activeElement);
  /** Only the click: whatever is open closes when a pointer goes down beside it, and the person pressed this before. */
  const pressOn = (element: HTMLElement) => {
    doing = true;
    element.click();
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
  const pressFar = (view: EditorView, press: Press, from: number, act: () => boolean): boolean =>
    keepFocus(view, () => {
      caret = view.state.selection;
      const done = options.drawnAt(view, from, act);
      if (press.changes && !caret.eq(view.state.selection)) view.dispatch({ selection: caret });
      caret = null;
      return done;
    });
  const perform = async (view: EditorView, press: Press, place: Kept): Promise<"done" | "changed" | "late"> => {
    if (press.comment) return options.openComment(press.name) ? "done" : "changed";
    if (place.lost) return "changed";
    if (press.changes && options.writing() !== "now") return "late";
    if (place.heading) {
      openHeading(view, place);
      return "done";
    }
    // Whoever went into the cell or the line of the tag since sees its source there. Its menu opens all the same.
    if (press.tag && rowNow(view, press, place.from) && !look(view, press) && options.openTag(view, place.from, press.name, place.nth))
      return "done";
    if (!press.changes || place.opens) {
      const there = await onceThere(view, press, place);
      if (typeof there === "string") return there;
    }
    const act = () => {
      const element = look(view, press);
      if (!element || element.matches(":disabled") || (press.changes && view.state.readOnly)) return false;
      const { doc } = view.state;
      pressOn(element);
      return !press.changes || place.opens || view.state.doc !== doc;
    };
    let done: boolean;
    if (!onScreen(view, look(view, press))) done = pressFar(view, press, place.from, act);
    else {
      // Only a new row and the choice of a tag want the caret, and a field beside the text keeps what the person types.
      done = inNote(view) && (!press.changes || place.addsRow || place.opens) ? act() : keepFocus(view, act);
    }
    return done ? "done" : "late";
  };
  const replay = async () => {
    const input = window.notebookEarlyInput;
    const view = options.view();
    if (!input || !view || stopped) return;
    const mine = input.presses.filter((press) => press.note === options.noteId && !press.head);
    const early = mine.filter((press) => !kept.has(press));
    // The rows of the early view say where a press stands only while the editor has the same text.
    const same = early.length > 0 && view.state.doc.toString() === options.text;
    for (const press of early) kept.set(press, same || press.comment ? placeNow(view, press) : LOST);
    // A jump to a heading would leave the row of a change that waits, so everything waits with it.
    if (options.writing() === "soon" && mine.some((press) => press.changes)) return;
    input.presses = input.presses.filter((press) => !mine.includes(press));
    const sorted = mine.map((press): [Press, Kept] => [press, kept.get(press)!]).sort(inOrder);
    let told = false;
    // Each one is awaited: what a press left for right after it runs before the next, as between two presses of a person.
    for (const [press, place] of sorted) {
      const end = perform(view, press, place).then((end) => {
        kept.delete(press);
        if (end === "done" || told || stopped) return;
        told = true;
        options.notDone(end);
      });
      // The choice of a tag may wait for the person to scroll back.
      if (!place.opens) await end;
      else await Promise.resolve();
    }
  };

  const keep = (press: Press) => {
    const input = window.notebookEarlyInput;
    const [place, as] = [kept.get(press), JSON.stringify([press.kind, press.name])];
    // Nothing has happened yet for the person, so a second press on the same element asks for the same thing.
    const again = input?.presses.some((other) => {
      const there = kept.get(other);
      return there?.from === place?.from && there?.nth === place?.nth && JSON.stringify([other.kind, other.name]) === as;
    });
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
    const target = input && event.target instanceof Element ? event.target : null;
    const element = target?.closest(input!.pressable) ?? target?.closest(input!.passages);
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
    const press = pressIn(view, element);
    if (!press) return;
    kept.set(press, placeNow(view, press));
    const [x, y, mouse] = key ? [0, 0, false] : [event.clientX, event.clientY, event.pointerType === "mouse"];
    under = { press, element, x, y, time: event.timeStamp, mouse };
  };
  /** The press on an element that the editor drew. */
  const pressIn = (view: EditorView, element: Element): Press | null => {
    const row = rowOf(view, element);
    const place = row && { note: options.noteId, line: lineOf(view, row), block: isBlock(row) };
    return (place && window.notebookEarlyInput?.pressOf(row, place, element)) ?? null;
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
    const press = pressIn(view, element);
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
    /**
     * The text changed: what waits stays with its row or its heading. `compared` says that the change was found by comparing
     * two texts, as when the document opens: it tells what is new, but not which of two equal rows a person took away.
     */
    moved: (tr: Transaction, compared: boolean) => {
      const { doc: before } = tr.startState;
      const { changes, newDoc: after } = tr;
      for (const place of kept.values()) {
        if (place.lost) continue;
        // Someone took the line away or wrote it anew. An equal one may stand there now, but not the one that was pressed.
        if (!compared && !doing && cutsLine(changes, place)) {
          place.lost = true;
          continue;
        }
        const says = (line: number) => saysAt(after, line, place.lines);
        // Text put in right above or below may have parted the line from one of its ends.
        const ends = [changes.mapPos(place.from, 1), changes.mapPos(place.to, -1)].map((pos) => after.lineAt(pos).number);
        const line = compared
          ? sameLine(before.toString(), after.toString(), before.lineAt(place.from).number)
          : (ends.find((line) => says(line) === place.says) ?? (doing ? ends[0]! : null));
        // Only a press that is done here may change what stands at the place of another one.
        if (line === null || (!doing && says(line) !== place.says)) place.lost = true;
        else Object.assign(place, { from: after.line(line).from, to: after.line(line).to, says: says(line) });
      }
      caret = caret?.map(changes) ?? null;
    },
    stop: () => {
      stopped = true;
      listening.abort();
    },
  };
};
