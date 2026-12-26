/**
 * What a person does in the early view of a note, before its editor stands there. A link acts at once. Everything else
 * waits: the press is kept with its place and done in the editor's row, which has the same elements. A selection moves
 * along in the same way.
 */
import type { EditorView } from "@codemirror/view";

/** An element of a row: the row's line, whether a drawn block or a line of text stands there, and the way to it. */
type Place = { line: number; block: boolean; path: number[] };
type Press = Place & { task: boolean };
type Selected = { anchor: Place & { offset: number }; head: Place & { offset: number } };
/** The row at the top edge of the scroll port, by its place among the rows, and how far below the edge it begins. */
type Scrolled = { row: number; below: number };
type EarlyInput = {
  /** The server's rows, until the page's code takes them into its own drawing of the early view. */
  rows: Element | null;
  /** Where the reader scrolled the server's rows, until the page draws them anew. */
  scrolled: Scrolled | null;
  drawnAnew: boolean;
  press: Press | null;
  selected: Selected | null;
  /** The pointer is down in the early view: the editor waits for its release. */
  held: boolean;
  /** Answers a press on what stands under the title (`noteHeadHtml`), once the page can; it needs no editor. */
  head: ((selector: string) => void) | null;
  /** Such a press from before that. */
  headPress: string | null;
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
    rows: document.querySelector(`#${viewId} .notebook-note-preview__rows`),
    scrolled: null,
    drawnAnew: false,
    press: null,
    selected: null,
    held: false,
    head: null,
    headPress: null,
  };
  window.notebookEarlyInput = input;
  const rowOf = (node: Node | null) => {
    const element = node instanceof Element ? node : node?.parentElement;
    return element?.closest(`#${viewId} [data-line]`) ?? null;
  };
  const placeOf = (row: Element, node: Node) => {
    const path: number[] = [];
    for (let at = node; at !== row && at.parentNode; at = at.parentNode)
      path.unshift([...at.parentNode.childNodes].indexOf(at as ChildNode));
    return { line: Number(row.getAttribute("data-line")), block: !row.classList.contains("notebook-note-preview__line"), path };
  };
  /** What a press here does: nothing, something at once, or something that waits for the editor. */
  const actionOf = (target: EventTarget | null) => {
    const row = target instanceof Node ? rowOf(target) : null;
    if (!row || !(target instanceof Element)) return null;
    const element = target.closest(
      "a[href], button, summary, input[type=checkbox], .k2b-reference, .cm-link-icon, .cm-link-label[title], .cm-image-widget",
    );
    if (!element || !row.contains(element)) return null;
    const head = ["data-nb-part", "data-nb-contents", "data-nb-more", "data-nb-compare"].find((name) => element.hasAttribute(name));
    if (head) {
      if (input.head) return null;
      const selector = `[${head}="${element.getAttribute(head)}"]`;
      return {
        now: () => {
          input.headPress = selector;
        },
      };
    }
    const task = element.matches("input");
    if (task && element.closest("[data-readonly]")) return { now: () => {} };
    const link = element.getAttribute("href");
    // The browser follows a link itself; a heading of this note opens in the editor.
    if (link !== null && !link.startsWith("#")) return null;
    const note = element.getAttribute("data-note-href");
    if (note)
      return {
        now: () => {
          // As a press on a link, so the page swap takes it if it runs already.
          const link = document.body.appendChild(document.createElement("a"));
          link.href = note;
          link.click();
          link.remove();
        },
      };
    if (element.matches(".cm-link-icon, .cm-link-label")) {
      const url = element.getAttribute("title") ?? "";
      return {
        now: () => {
          if (["http:", "https:", "mailto:", "tel:"].includes(new URL(url, location.href).protocol))
            window.open(url, "_blank", "noopener,noreferrer");
        },
      };
    }
    return { press: { ...placeOf(row, element), task }, element };
  };
  const act = (action: NonNullable<ReturnType<typeof actionOf>>) => {
    if (action.now) return action.now();
    input.press = action.press;
    action.element.setAttribute("aria-busy", "true");
    window.dispatchEvent(new Event(changed));
  };

  let down: { action: NonNullable<ReturnType<typeof actionOf>>; x: number; y: number } | null = null;
  const release = () => {
    if (!input.held) return;
    input.held = false;
    window.dispatchEvent(new Event(changed));
  };
  document.addEventListener(
    "pointerdown",
    (event) => {
      down = null;
      const inside = event.target instanceof Node && rowOf(event.target);
      if (!inside) return;
      input.held = true;
      input.selected = null;
      const action = event.button === 0 ? actionOf(event.target) : null;
      if (action) down = { action, x: event.clientX, y: event.clientY };
    },
    true,
  );
  document.addEventListener(
    "click",
    (event) => {
      const action = actionOf(event.target);
      if (!action) return;
      down = null;
      event.preventDefault();
      event.stopPropagation();
      act(action);
    },
    true,
  );
  document.addEventListener(
    "pointerup",
    (event) => {
      // The click comes after this event. It never comes when the pressed element was drawn anew in between.
      setTimeout(() => {
        const pressed = down;
        down = null;
        if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < 10) act(pressed.action);
        release();
      });
    },
    true,
  );
  document.addEventListener(
    "pointercancel",
    () => {
      down = null;
      release();
    },
    true,
  );
  // Scroll events do not bubble.
  document.addEventListener(
    "scroll",
    (event) => {
      const port = document.querySelector(`#${viewId} .k2b-scroll-area`);
      if (input.drawnAnew || !port || event.target !== port) return;
      const edge = port.getBoundingClientRect().top;
      const rows = [...port.querySelectorAll("[data-line]")];
      const row = rows.findIndex((at) => at.getBoundingClientRect().bottom > edge);
      input.scrolled = port.scrollTop < 1 || row < 0 ? null : { row, below: rows[row]!.getBoundingClientRect().top - edge };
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

/**
 * The rows the server drew for this note, once: the page's code keeps them instead of drawing the same ones again. A page
 * swap can bring another note before the page's code took them.
 */
export const takeEarlyRows = (noteId: string): Element | null => {
  const input = window.notebookEarlyInput;
  const rows = input?.rows ?? null;
  if (input) input.rows = null;
  return rows?.getAttribute("data-note") === noteId ? rows : null;
};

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

/** Takes the presses under the title from now on, first the one that came before the page could answer. */
export const takeHeadPresses = (answer: (selector: string) => void): (() => void) => {
  const input = window.notebookEarlyInput;
  if (!input) return () => {};
  input.head = answer;
  const early = input.headPress;
  input.headPress = null;
  if (early) answer(early);
  return () => {
    if (input.head === answer) input.head = null;
  };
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
  const row = input.scrolled && view.querySelectorAll("[data-line]")[input.scrolled.row];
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
  if (selected)
    select(
      endsOf(selected, ({ line, block }) =>
        [...view.querySelectorAll(`[data-line="${line}"]`)].find((row) => row.classList.contains("notebook-note-preview__line") !== block),
      ),
    );
};

/** The editor's row for a place in the early view; rows far outside the screen are not drawn. */
const editorRow = (view: EditorView, { line, block }: Place) =>
  [...view.contentDOM.children].find(
    (row) => row.classList.contains("cm-line") !== block && view.state.doc.lineAt(view.posAtDOM(row)).number === line,
  );

/** The selection made in the early view, once: true when the editor's text has it now. */
export const takeEarlySelection = (view: EditorView): boolean => {
  const input = window.notebookEarlyInput;
  const selected = input?.selected;
  if (!input || !selected) return false;
  input.selected = null;
  const ends = endsOf(selected, (place) => editorRow(view, place));
  if (!ends) return false;
  const [anchor, head] = [ends.anchor, ends.head].map(({ node, offset }) => view.posAtDOM(node, offset));
  view.dispatch({ selection: { anchor: anchor!, head: head! } });
  // An editor without focus leaves the page's own selection alone.
  select(ends);
  return true;
};

/**
 * Does in the editor what was pressed in the early view, now or as soon as it is pressed. A task and every other change
 * wait until the person can write. `lost` tells them when the place is no longer there.
 */
export const followEarlyPresses = (options: { view: () => EditorView | undefined; writable: () => boolean; lost: () => void }) => {
  const replay = () => {
    const input = window.notebookEarlyInput;
    const press = input?.press;
    const view = options.view();
    if (!input || !press || !view || (press.task && !options.writable())) return;
    input.press = null;
    const element = nodeAt(editorRow(view, press), press.path);
    if (!(element instanceof HTMLElement)) return options.lost();
    const place = element.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, view: window, clientX: place.x + place.width / 2, clientY: place.y + place.height / 2 };
    element.dispatchEvent(new MouseEvent("mousedown", { ...at, buttons: 1, detail: 1 }));
    element.dispatchEvent(new MouseEvent("mouseup", { ...at, detail: 1 }));
    // Pressing a task redraws its line, so its box is gone by now.
    if (element.isConnected) element.click();
  };
  window.addEventListener(EARLY_INPUT, replay);
  return { replay, stop: () => window.removeEventListener(EARLY_INPUT, replay) };
};
