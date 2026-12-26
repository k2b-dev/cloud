/**
 * What a person does in the early view of a note, before its editor stands there. A link acts at once. Everything else
 * waits: the press is kept with its place and done in the editor's row, which has the same elements. A selection moves
 * along in the same way. A click into the text puts a hidden text field there, which takes what the person types until
 * they can write in the editor (`early-typing.ts`).
 */
import type { EditorView } from "@codemirror/view";

/** An element of a row: the row's line, whether a drawn block or a line of text stands there, and the way to it. */
type Place = { line: number; block: boolean; path: number[] };
type Press = Place & { task: boolean };
type Selected = { anchor: Place & { offset: number }; head: Place & { offset: number } };
/** The row at the top edge of the scroll port, by its place among the rows, and how far below the edge it begins. */
type Scrolled = { row: number; below: number };
/** A cell of a table, the text it shows, and the letter in it that the caret stands before, or -1 for its end. */
export type EarlyCell = { row: number; column: number; text: string; offset: number };
/** A click into the text: a row, and the point in it or the table cell. */
export type EarlyClick = Omit<Place, "path"> & { x: number; y: number; cell?: EarlyCell };
export type EarlyKey = Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey">;
/** `pos` is a place in the editor's text, for a click made there; `gone` once another person deleted its line. */
export type EarlyStep = { click: EarlyClick } | { pos: number; cell: boolean; gone?: boolean } | { text: string } | EarlyKey;
/** What was typed since the first click, in order. The text after the last step still stands in the field. */
export type EarlyTyping = {
  note: string;
  steps: EarlyStep[];
  field: HTMLTextAreaElement;
  /** An input method is composing in the field, or a dead key waits for its letter: the focus has to stay. */
  busy: boolean;
  /** Where the field stands for the Tab key. */
  near: () => Element | null | undefined;
};
type EarlyInput = {
  /** Where the reader scrolled the server's rows, until the page draws them anew. */
  scrolled: Scrolled | null;
  drawnAnew: boolean;
  press: Press | null;
  selected: Selected | null;
  /** The pointer is down in the early view: the editor waits for its release. */
  held: boolean;
  typing: EarlyTyping | null;
  /** The clicked table cell, `undefined` in other text, and `null` where the editor puts no caret either. */
  cellAt: (event: MouseEvent) => EarlyCell | undefined | null;
  /** Whatever is typed from now on belongs to this place. */
  write: (note: string, step: EarlyStep, event: MouseEvent, near: EarlyTyping["near"]) => EarlyTyping;
};

export const EARLY_INPUT = "notebook-early-input";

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
  const tell = () => window.dispatchEvent(new Event(changed));

  /** Any input method works in a text field as it does everywhere, so the letters need no reading of keys. */
  const openField = (note: string, near: EarlyTyping["near"]): EarlyTyping => {
    const field = document.createElement("textarea");
    const typing: EarlyTyping = { note, steps: [], field, busy: false, near };
    let composing = false;
    /** The text typed so far comes before what follows. */
    const keep = (step?: EarlyStep) => {
      typing.steps.push({ text: field.value });
      field.value = "";
      if (step) typing.steps.push(step);
      tell();
    };
    const busy = (dead = false) => {
      typing.busy = composing || dead;
    };
    field.ariaLabel = document.getElementById(viewId)?.dataset.label ?? "";
    // As in the editor, a phone changes nothing by itself.
    for (const name of ["autocapitalize", "autocomplete", "autocorrect"]) field.setAttribute(name, "off");
    field.spellcheck = false;
    // iOS enlarges the page for a field with smaller letters.
    field.style.cssText =
      "position:fixed;width:1px;height:20px;padding:0;border:0;opacity:0;font-size:16px;resize:none;overflow:hidden;pointer-events:none";
    field.onkeydown = (event) => {
      const { key, shiftKey, ctrlKey } = event;
      busy(key === "Dead");
      if (event.isComposing || event.keyCode === 229) return;
      const at = typing.near();
      // The browser goes on from the clicked place.
      if (key === "Tab" && at) {
        at.after(field);
        field.focus({ preventScroll: true });
      }
      if (event.altKey || event.metaKey) return;
      const page = key === "PageDown" ? 0.9 : key === "PageUp" ? -0.9 : 0;
      if (page) (at?.closest(".k2b-scroll-area") ?? document.querySelector(`#${viewId} .k2b-scroll-area`))?.scrollBy(0, page * innerHeight);
      // What moves or erases beyond the typed text is a matter of the editor.
      if (!/^(Enter|Delete|Arrow\w+|Home|End|Backspace)$/.test(key) || (key === "Backspace" && field.selectionEnd)) return;
      event.preventDefault();
      keep({ key, shiftKey, ctrlKey });
    };
    // The keyboard of a phone may name no key.
    field.addEventListener("beforeinput", (event) => {
      if (event.inputType !== "insertLineBreak") return;
      event.preventDefault();
      keep({ key: "Enter", shiftKey: false, ctrlKey: false });
    });
    field.addEventListener("compositionstart", () => {
      composing = true;
      busy();
    });
    field.addEventListener("compositionend", () => {
      composing = false;
      busy();
      tell();
    });
    field.oninput = () => {
      busy();
      tell();
    };
    field.onkeyup = tell;
    field.onblur = () => {
      composing = false;
      busy();
      keep();
    };
    return typing;
  };

  const input: NonNullable<Window["notebookEarlyInput"]> = {
    scrolled: null,
    drawnAnew: false,
    press: null,
    selected: null,
    held: false,
    typing: null,
    cellAt: ({ target, clientX, clientY }) => {
      if (!(target instanceof Element) || target.closest("a, button, input, summary, .k2b-chart")) return null;
      const cell = target.closest(".k2b-ste-cell");
      const field = cell?.closest("td, th");
      const row = field?.closest("tr");
      if (!cell || !(field instanceof HTMLTableCellElement) || !row) return target.closest(".k2b-ste-table") ? null : undefined;
      const at = document.caretPositionFromPoint?.(clientX, clientY);
      const range = at ? null : document.caretRangeFromPoint?.(clientX, clientY);
      const node = at?.offsetNode ?? range?.startContainer;
      const text = cell.textContent;
      return {
        // A table without a header does not draw its empty first row.
        row: row.rowIndex + (field.closest("[data-header=false]") ? 1 : 0),
        column: field.cellIndex,
        text,
        offset: node instanceof Text && cell.contains(node) && node.data === text ? (at?.offset ?? range?.startOffset ?? -1) : -1,
      };
    },
    write: (note, step, { clientX, clientY }, near) => {
      if (input.typing?.note !== note) {
        input.typing?.field.remove();
        input.typing = openField(note, near);
      }
      const { typing } = input;
      const { field, steps } = typing;
      // What was typed until now belongs to the place before.
      field.blur();
      typing.near = near;
      steps.push(step);
      field.style.left = `${clientX}px`;
      field.style.top = `${clientY - 10}px`;
      document.body.append(field);
      field.focus({ preventScroll: true });
      return typing;
    },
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
    tell();
  };

  /** A click into the text of a note that the person may change. */
  const clickOf = (event: MouseEvent) => {
    const view = document.getElementById(viewId);
    const target = event.target;
    if (event.button || !(target instanceof Element) || !view?.contains(target) || view.matches("[data-readonly]")) return null;
    const cell = input.cellAt(event);
    if (cell === null) return null;
    // Below the last line the editor decides, too.
    const row = rowOf(target) ?? [...view.querySelectorAll("[data-line]")].at(-1);
    const box = row?.getBoundingClientRect();
    if (!row || !box || (!row.contains(target) && event.clientY < box.bottom)) return null;
    const { line, block } = placeOf(row, row);
    const click: EarlyClick = { line, block, x: event.clientX - box.left, y: event.clientY - box.top, cell };
    return () => {
      if (document.getSelection()?.isCollapsed !== false)
        input.write(view.dataset.note ?? "", { click }, event, () => document.querySelector(`#${viewId} [data-line="${line}"]`));
    };
  };

  let into: ReturnType<typeof clickOf> = null;
  let down: { action: NonNullable<ReturnType<typeof actionOf>>; x: number; y: number } | null = null;
  const release = () => {
    if (!input.held) return;
    input.held = false;
    tell();
  };
  document.addEventListener(
    "pointerdown",
    (event) => {
      down = null;
      const action = event.button === 0 ? actionOf(event.target) : null;
      into = action ? null : clickOf(event);
      const inside = event.target instanceof Node && rowOf(event.target);
      if (!inside) return;
      input.held = true;
      input.selected = null;
      if (action) down = { action, x: event.clientX, y: event.clientY };
    },
    true,
  );
  document.addEventListener(
    "click",
    (event) => {
      const action = actionOf(event.target);
      // In the click itself, or a phone does not show its keyboard. After a tap, the mouse events between its end and
      // its click have taken the focus away again.
      const write = into ?? (action ? null : clickOf(event));
      into = null;
      write?.();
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
      // The click comes after this event. It never comes when the pressed element was drawn anew in between, and Safari
      // may send none for a tap on plain text.
      setTimeout(() => {
        const pressed = down;
        down = null;
        if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < 10) act(pressed.action);
        into?.();
        into = null;
        release();
      });
    },
    true,
  );
  document.addEventListener(
    "pointercancel",
    () => {
      down = into = null;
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
  if (selected) select(endsOf(selected, (place) => earlyRow(view, place)));
};

/** Forgets what was typed for a note that the person leaves, so that nothing of it lands in the next one. */
export const dropEarlyTyping = (note: string) => {
  const input = window.notebookEarlyInput;
  if (input?.typing?.note !== note) return;
  const { field } = input.typing;
  input.typing = null;
  field.remove();
};

const earlyRow = (view: HTMLElement, { line, block }: Pick<Place, "line" | "block">) =>
  [...view.querySelectorAll(`[data-line="${line}"]`)].find((row) => row.classList.contains("notebook-note-preview__line") !== block);

const KEPT_TYPING = "notebook-early-typing";
type KeptTyping = { note: string; steps: { step: EarlyStep; row?: string | null }[] };

/** Only a fresh page can bring the editor now: what was typed comes along in this tab, with the text of the clicked rows. */
export const keepEarlyTyping = (view: HTMLElement) => {
  const typing = window.notebookEarlyInput?.typing;
  if (!typing) return;
  const steps = [...typing.steps, { text: typing.field.value }];
  const kept: KeptTyping = {
    note: typing.note,
    steps: steps.map((step) => ("click" in step ? { step, row: earlyRow(view, step.click)?.textContent } : { step })),
  };
  sessionStorage.setItem(KEPT_TYPING, JSON.stringify(kept));
};

/** The same on the fresh page. Its text may be newer, so a clicked row is found again by what stands in it. */
export const takeKeptTyping = (view: HTMLElement, note: string) => {
  const input = window.notebookEarlyInput;
  const saved = sessionStorage.getItem(KEPT_TYPING);
  if (!input || !saved) return;
  sessionStorage.removeItem(KEPT_TYPING);
  const kept: KeptTyping = JSON.parse(saved);
  if (kept.note !== note || input.typing) return;
  const rows = [...view.querySelectorAll("[data-line]")];
  const steps = kept.steps.map(({ step, row }) => {
    if (!("click" in step) || earlyRow(view, step.click)?.textContent === row) return step;
    const same = rows.find((at) => at.textContent === row) ?? rows.at(-1);
    return { click: { ...step.click, line: Number(same?.getAttribute("data-line") ?? 1) } };
  });
  const [first, ...rest] = steps;
  if (!first) return;
  input.write(note, first, new MouseEvent("click"), () => view).steps.push(...rest);
};

/** The editor's row for a place in the early view; rows far outside the screen are not drawn. */
export const editorRow = (view: EditorView, { line, block }: Pick<Place, "line" | "block">) =>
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
