/**
 * What a person does in the early view of a note, before its editor stands there. A link acts at once. Everything else
 * waits: the press is kept with its place and done in the editor's row, which has the same elements. A selection moves
 * along in the same way. A change pressed in an editor that cannot be written in yet waits here as well.
 * A click into the text puts a hidden text field there, which takes what the person types until they can write in the
 * editor (`early-typing.ts`).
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
 * `changes`: the press changes the note, as a task or the remove button of a tag does. `kind` is the selector that the
 * pressed element matches, `name` its label, its address or the comment it stands for, and `nth` tells it from the others
 * of this kind and name in its row. `text` is what the row says, unless a drawn block stands there.
 */
type Press = Row & { changes: boolean; comment: boolean; kind: string; name: string; nth: number; text: string };
type Selected = { anchor: Place & { offset: number }; head: Place & { offset: number } };
/** The row at the top edge of the scroll port, by its place among the rows, and how far below the edge it begins. */
type Scrolled = { note: string; row: number; below: number };
/** A cell of a table, the text it shows, and the letter in it that the caret stands before, or -1 for its end. */
export type EarlyCell = { row: number; column: number; text: string; offset: number };
/** A click into the text: a row, and the point in it or the table cell. */
export type EarlyClick = Pick<Place, "line" | "block"> & { x: number; y: number; cell?: EarlyCell };
export type EarlyKey = Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey">;
/** A place in the editor's text, or a selection up to `head`; `gone` once another person deleted its line. */
export type EarlyPos = { pos: number; head?: number; cell: boolean; extend?: boolean; gone?: boolean };
/** `extend`: a click with Shift selects from the caret. `selected`: text that was selected and then typed over. */
export type EarlyStep = { click: EarlyClick; extend?: boolean } | { selected: Selected } | EarlyPos | { text: string } | EarlyKey;
/** What was typed since the first click, in order. The text after the last step still stands in the field. */
export type EarlyTyping = {
  note: string;
  steps: EarlyStep[];
  field: HTMLTextAreaElement;
  /** An input method is composing in the field, or a dead key waits for its letter: the focus has to stay. */
  busy: boolean;
  /** All of it is kept for the fresh page that the person asked for, so leaving loses nothing. */
  kept?: boolean;
  /** Where the field stands for the Tab key. */
  near: () => Element | null | undefined;
};
type EarlyInput = {
  /** Where the reader scrolled the server's rows, until the page draws them anew. */
  scrolled: Scrolled | null;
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
  typing: EarlyTyping | null;
  /** Whether typed letters still wait for the editor. */
  lettersWait: () => boolean;
  /** The table cell around a point in the drawn text. */
  cellOf: (node: Node | null | undefined, offset?: number) => EarlyCell | undefined;
  /** The clicked table cell, `undefined` in other text, and `null` where the editor puts no caret either. */
  cellAt: (event: MouseEvent) => EarlyCell | undefined | null;
  /** A third click selects the whole line or cell, as in the editor. Safari would go on to the end of the page. */
  selectWhole: (event: MouseEvent) => void;
  /** Whether a key replaces the text that is selected in the note. */
  overwrites: (event: KeyboardEvent) => boolean;
  /** Whatever is typed from now on belongs to this place, or replaces the selected text when a key begins it. */
  write: (note: string, step: EarlyStep, event: MouseEvent | KeyboardEvent, near: EarlyTyping["near"]) => EarlyTyping;
  /** The page's code asks before the person leaves (`holdEarlyPresses`); until then the browser does. */
  guarded: boolean;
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
      typing.kept = false;
    };
    field.ariaLabel = document.getElementById(viewId)?.dataset.label ?? "";
    // As in the editor, a phone changes nothing by itself.
    for (const name of ["autocapitalize", "autocomplete", "autocorrect"]) field.setAttribute(name, "off");
    field.spellcheck = false;
    // iOS enlarges the page for a field with smaller letters.
    field.style.cssText =
      "position:fixed;width:1px;height:20px;padding:0;border:0;opacity:0;font-size:16px;resize:none;overflow:hidden;pointer-events:none";
    field.onkeydown = (event) => {
      const { key, shiftKey, ctrlKey, metaKey } = event;
      busy(key === "Dead");
      if (event.isComposing || event.keyCode === 229) return;
      const at = typing.near();
      // The browser goes on from the clicked place.
      if (key === "Tab" && at) {
        at.after(field);
        field.focus({ preventScroll: true });
      }
      const all = (ctrlKey || metaKey) && key === "a";
      if (event.altKey || (metaKey && !all)) return;
      const page = key === "PageDown" ? 0.9 : key === "PageUp" ? -0.9 : 0;
      if (page) (at?.closest(".k2b-scroll-area") ?? document.querySelector(`#${viewId} .k2b-scroll-area`))?.scrollBy(0, page * innerHeight);
      // What moves or erases beyond the typed text is a matter of the editor.
      if (!all && (!/^(Enter|Delete|Arrow\w+|Home|End|Backspace)$/.test(key) || (key === "Backspace" && field.selectionEnd))) return;
      event.preventDefault();
      keep({ key, shiftKey, ctrlKey, metaKey });
    };
    // The keyboard of a phone may name no key.
    field.addEventListener("beforeinput", (event) => {
      if (event.inputType !== "insertLineBreak") return;
      event.preventDefault();
      keep({ key: "Enter", shiftKey: false, ctrlKey: false, metaKey: false });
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

  const nameOf = (element: Element) =>
    element.getAttribute("data-annotation") ?? element.getAttribute("aria-label") ?? element.getAttribute("href") ?? "";
  const input: NonNullable<Window["notebookEarlyInput"]> = {
    scrolled: null,
    drawnAnew: false,
    presses: [],
    pressable:
      "a[href], button, summary, input[type=checkbox], [role=button], .k2b-reference, .cm-link-icon, .cm-link-label[title], .cm-image-widget",
    passages: ".cm-annotation",
    writes: "input[type=checkbox], .cm-tag-remove, .cm-tag-add, .k2b-ste-table-add button",
    pressOf: (row, place, element) => {
      const kind = [...input.pressable.split(", "), input.passages].find((kind) => element.matches(kind)) ?? "";
      const name = nameOf(element);
      return {
        ...place,
        changes: element.matches(input.writes),
        comment: element.hasAttribute("data-annotation"),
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
    typing: null,
    lettersWait: () => {
      const { typing } = input;
      return !!typing && !typing.kept && (!!typing.field.value || typing.steps.some((step) => "text" in step && !!step.text));
    },
    cellOf: (node, offset = -1) => {
      const cell = (node instanceof Element ? node : node?.parentElement)?.closest(".k2b-ste-cell");
      const field = cell?.closest("td, th");
      const row = field?.closest("tr");
      if (!cell || !(field instanceof HTMLTableCellElement) || !row) return;
      const text = cell.textContent;
      return {
        // A table without a header does not draw its empty first row.
        row: row.rowIndex + (field.closest("[data-header=false]") ? 1 : 0),
        column: field.cellIndex,
        text,
        offset: node instanceof Text ? (node.data === text ? offset : -1) : offset && -1,
      };
    },
    cellAt: ({ target, clientX, clientY }) => {
      if (
        !(target instanceof Element) ||
        target.closest("a, button, input, summary, [role=button], .k2b-chart, .k2b-reference, .cm-link-icon, .cm-image-widget")
      )
        return null;
      const cell = input.cellOf(target);
      if (!cell) return target.closest(".k2b-ste-table") ? null : undefined;
      const at = document.caretPositionFromPoint?.(clientX, clientY);
      const range = at ? null : document.caretRangeFromPoint?.(clientX, clientY);
      const there = input.cellOf(at?.offsetNode ?? range?.startContainer, at?.offset ?? range?.startOffset);
      return there?.row === cell.row && there.column === cell.column ? there : cell;
    },
    selectWhole: ({ target, detail }) => {
      if (detail !== 3 || !(target instanceof Element)) return;
      const cell = target.closest(".k2b-ste-cell");
      const whole = cell ?? target.closest(`#${viewId} .notebook-note-preview__line`);
      if (!whole) return;
      const rows = [...document.querySelectorAll(`#${viewId} [data-line]`)];
      const next = cell ? undefined : rows[rows.indexOf(whole) + 1];
      document.getSelection()?.setBaseAndExtent(whole, 0, next ?? whole, next ? 0 : whole.childNodes.length);
    },
    overwrites: (event) => {
      const selection = document.getSelection();
      return (
        selection?.isCollapsed === false &&
        // Any other field keeps its keys.
        !!document.activeElement?.contains(selection.anchorNode) &&
        (event.getModifierState("AltGraph") || !(event.ctrlKey || event.metaKey)) &&
        (event.key.length === 1 || /^(Dead|Process|Unidentified|Enter|Backspace|Delete)$/.test(event.key))
      );
    },
    write: (note, step, event, near) => {
      const { left, top } =
        event instanceof KeyboardEvent
          ? document.getSelection()!.getRangeAt(0).getBoundingClientRect()
          : { left: event.clientX, top: event.clientY - 10 };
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
      input.selected = null;
      field.style.left = `${left}px`;
      field.style.top = `${top}px`;
      document.body.append(field);
      field.focus({ preventScroll: true });
      // The key's own letter follows into the field.
      if (event instanceof KeyboardEvent) field.onkeydown?.(event);
      return typing;
    },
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
  /** What a press here does: nothing, something at once, or something that waits for the editor. */
  const actionOf = (target: EventTarget | null) => {
    const row = target instanceof Node ? rowOf(target) : null;
    if (!row || !(target instanceof Element)) return null;
    const element = [target.closest(input.pressable), target.closest(input.passages)].find((element) => row.contains(element));
    if (!element) return null;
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
    return { press: input.pressOf(row, placeOf(row), element), element };
  };
  const act = (action: NonNullable<ReturnType<typeof actionOf>>) => {
    if (action.now) return action.now();
    // Nothing has happened yet for the person, so a second press on the same place asks for the same thing.
    const pressed = JSON.stringify(action.press);
    if (!input.presses.some((press) => JSON.stringify(press) === pressed)) input.presses.push(action.press);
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
    const { line, block } = placeOf(row);
    const click: EarlyClick = { line, block, x: event.clientX - box.left, y: event.clientY - box.top, cell };
    const extend = event.shiftKey && !!input.typing && document.activeElement === input.typing.field;
    return () => {
      if (extend || document.getSelection()?.isCollapsed !== false)
        input.write(noteOf(), { click, extend: extend || undefined }, event, rowAt(line));
    };
  };
  const rowAt = (line: number) => () => document.querySelector(`#${viewId} [data-line="${line}"]`);
  const selectionOf = (): Selected | null => {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || !selection.anchorNode || !selection.focusNode) return null;
    const [from, to] = [rowOf(selection.anchorNode), rowOf(selection.focusNode)];
    if (!from || !to) return null;
    return {
      anchor: { ...placeOf(from), path: pathTo(from, selection.anchorNode), offset: selection.anchorOffset },
      head: { ...placeOf(to), path: pathTo(to, selection.focusNode), offset: selection.focusOffset },
    };
  };

  let into: ReturnType<typeof clickOf> = null;
  /** A change waits, and the page's code does not guard it yet. */
  const unguarded = () => !input.guarded && (input.lettersWait() || input.presses.some((press) => press.changes));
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
    tell();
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
    down = into = null;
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
      // Commented text opens its comment and takes the caret, as in the editor.
      if (!action || action.element.matches(input.passages)) into = clickOf(event);
    },
    true,
  );
  document.addEventListener(
    "click",
    (event) => {
      // A click from the keyboard or from code has no detail and belongs to no press.
      const again = acted && event.detail > 0;
      const pressed = again ? null : actionOf(event.target);
      // A click that ends a selection in a commented passage selects, as in the editor.
      const selects = !!pressed?.element.matches(input.passages) && document.getSelection()?.isCollapsed === false;
      const action = selects ? null : pressed;
      // In the click itself, or a phone does not show its keyboard. After a tap, the mouse events between its end and
      // its click have taken the focus away again.
      const write = into ?? (again || (action && !action.element.matches(input.passages)) ? null : clickOf(event));
      into = null;
      if (write) input.selectWhole(event);
      write?.();
      if (!again && !action) {
        // Until the page's code guards the change, a link loads a new document, so that the browser asks.
        if (unguarded() && event.target instanceof Element && event.target.closest("a[href]")) event.stopPropagation();
        if (selects) giveUp();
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
        // Safari may send no click for a tap on plain text.
        into?.();
        into = null;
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
      const selected = input.overwrites(event) ? selectionOf() : null;
      if (selected && !document.querySelector(`#${viewId}[data-readonly]`)) {
        input.write(noteOf(), { selected }, event, rowAt(selected.head.line));
        return;
      }
      if (![" ", "Enter"].includes(event.key) || event.repeat || !(event.target instanceof Element)) return;
      // An image and the result of a formula are no buttons of the browser. The editor presses them as the key goes down.
      const own = event.target.matches(".cm-image-widget, [role=button]") ? actionOf(event.target) : null;
      if (own) {
        event.preventDefault();
        return act(own);
      }
      if (event.key !== " ") return;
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
    input.selected = selectionOf() ?? input.selected;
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

/** Whether a change pressed in the early view of this note, or a letter typed there, still waits for the editor. */
export const earlyChangeWaits = (noteId: string): boolean => {
  const input = window.notebookEarlyInput;
  if (!input) return false;
  return (input.typing?.note === noteId && input.lettersWait()) || input.presses.some((press) => press.changes && press.note === noteId);
};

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

/** One end of a selection in the row drawn now, or `null` when that is no longer the same. */
export const endIn = (row: Element | undefined, { path, offset }: Selected["head"]) => {
  const node = nodeAt(row, path);
  if (!node || offset > (node instanceof CharacterData ? node.length : node.childNodes.length)) return null;
  return { node, offset };
};
/** Where a selection begins and ends in the rows drawn now, or `null` when they are no longer the same. */
const endsOf = (selected: Selected, rowOf: (place: Place) => Element | undefined) => {
  const [anchor, head] = [selected.anchor, selected.head].map((place) => endIn(rowOf(place), place));
  return anchor && head ? { anchor, head } : null;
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
  if (selected?.anchor.note === view.getAttribute("data-note")) select(endsOf(selected, (place) => earlyRow(view, place)));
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
type KeptTyping = { note: string; steps: { step: EarlyStep; rows: (string | null | undefined)[] }[] };
const placesOf = (step: EarlyStep) =>
  "click" in step ? [step.click] : "selected" in step ? [step.selected.anchor, step.selected.head] : [];

/** Only a fresh page can bring the editor now: what was typed comes along in this tab, with the text of the clicked rows. */
export const keepEarlyTyping = (view: HTMLElement) => {
  const typing = window.notebookEarlyInput?.typing;
  if (!typing) return;
  const steps = [...typing.steps, { text: typing.field.value }];
  const kept: KeptTyping = {
    note: typing.note,
    steps: steps.map((step) => ({ step, rows: placesOf(step).map((place) => earlyRow(view, place)?.textContent) })),
  };
  sessionStorage.setItem(KEPT_TYPING, JSON.stringify(kept));
  typing.kept = true;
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
  const lineOf = (row?: Element) => Number(row?.getAttribute("data-line") ?? 1);
  const steps = kept.steps.map(({ step, rows: were }): EarlyStep => {
    const places = placesOf(step);
    if (places.every((place, index) => earlyRow(view, place)?.textContent === were[index])) return step;
    const [first, last] = were.map((row) => rows.find((at) => at.textContent === row));
    if ("click" in step) return { ...step, click: { ...step.click, line: lineOf(first ?? rows.at(-1)) } };
    if (!("selected" in step)) return step;
    const { anchor, head } = step.selected;
    if (first && last) return { selected: { anchor: { ...anchor, line: lineOf(first) }, head: { ...head, line: lineOf(last) } } };
    // Nothing is replaced once the selected text cannot be found.
    return { click: { line: lineOf(rows.at(-1)), block: false, x: 0, y: 0 } };
  });
  const [first, ...rest] = steps;
  if (!first) return;
  input.write(note, first, new MouseEvent("click"), () => view).steps.push(...rest);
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
  /** The choice of one more tag opens beside the row and takes the focus, so it waits until the person sees the row. */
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
        opens: element.matches(".cm-tag-add"),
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
    // A new row of a table takes the caret a little later, unless the pointer went down somewhere else by then.
    pointer(view.contentDOM, "pointerdown");
    pointer(view.contentDOM, "pointerup");
    view.dispatch({ selection: { anchor: place.from }, scrollIntoView: true });
    view.focus();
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
      // In the text the caret goes where it was pressed; a field beside it keeps what the person types.
      const { activeElement } = document;
      done = activeElement === document.body || view.dom.contains(activeElement) ? act() : keepFocus(view, act);
    }
    return done ? "done" : "late";
  };
  const replay = async () => {
    const input = window.notebookEarlyInput;
    const view = options.view();
    if (!input || !view || stopped) return;
    const mine = input.presses.filter((press) => press.note === options.noteId);
    const early = mine.filter((press) => !kept.has(press));
    // The rows of the early view say where a press stands only while the editor has the same text.
    const same = early.length > 0 && view.state.doc.toString() === options.text;
    for (const press of early) kept.set(press, same || press.comment ? placeNow(view, press) : LOST);
    // A jump to a heading would leave the row of a change that waits, so everything waits with it.
    if (options.writing() === "soon" && mine.some((press) => press.changes)) return;
    input.presses = input.presses.filter((press) => press.note !== options.noteId);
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
