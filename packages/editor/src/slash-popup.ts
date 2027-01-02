import { EditorState, type Extension, Facet, Prec, StateEffect, StateField, Transaction } from "@codemirror/state";
import { EditorView, repositionTooltips, showTooltip, type Tooltip, type TooltipView, tooltips, ViewPlugin } from "@codemirror/view";
import { isComposingKey } from "@k2b/stdlib/browser";
import { tableHost } from "@k2b/ui/text-editor";
import { asUndoStep } from "./editor-state";
import { inCode, isStep, matchSlash, type SlashEntry, type SlashRow, type SlashStep, slashAt } from "./slash-match";

/** The open second step: what was typed to find it (`name`, the `/` included), and where its own search starts. */
type OpenStep = { step: SlashStep; name: string; at: number };

type Menu = {
  /** The `/`, and the caret after what is typed. */
  from: number;
  to: number;
  typed: string;
  /** Escape closed the menu: it stays closed for this `/`. */
  closed: boolean;
  step: OpenStep | null;
  rows: readonly SlashRow[];
  selected: number;
  /** The id of the list on screen. */
  id: string;
  /** The popup of these rows; other rows get another one, so CodeMirror measures it anew. */
  tooltip: Tooltip | null;
  /** Where the popup stands, kept while the rows change, so a shorter list does not jump to the other side. */
  place: { above: boolean };
  /** Joins all undo steps since the `/`, in an editor whose history can. */
  joinSteps?: () => void;
};

const setMenu = StateEffect.define<Partial<Pick<Menu, "closed" | "step" | "selected">> | null>();
/** What joins the steps since a `/`, by the state it was typed into. */
const stepsSinceSlash = new WeakMap<EditorState, () => void>();
/**
 * A typed `/` starts an undo step before it reaches the history, so that an entry can join what was typed to find it with
 * what it does. It adds nothing to the transaction: CodeMirror would make a new one, and every filter that already
 * looked at the text after the key would read the whole note again.
 */
const startStep = EditorState.transactionExtender.of((tr) => {
  const groupUndo = tr.startState.facet(tableHost)?.groupUndo;
  if (!groupUndo || !tr.docChanged || !tr.isUserEvent("input.type")) return null;
  let starts = false;
  tr.changes.iterChanges((from, _to, _fromB, _toB, inserted) => {
    const before = from && tr.startState.sliceDoc(from - 1, from);
    starts ||= inserted.sliceString(0, 1) === "/" && (!before || /\s/.test(before));
  });
  if (starts) stepsSinceSlash.set(tr.startState, groupUndo());
  return null;
});
/** The menu of an editor, for its keys and its popup. */
const currentMenu = Facet.define<Menu | null, Menu | null>({ combine: (menus) => menus[0] ?? null });

let popups = 0;
const withPopup = (menu: Omit<Menu, "id" | "tooltip">): Menu => {
  const id = `cm-slash-${++popups}`;
  const { rows, step, place } = menu;
  // A step stays open while its search finds nothing, because its head is the way back.
  if (menu.closed || (!rows.length && !step)) return { ...menu, id, tooltip: null };
  const grouped = !step && !menu.typed;
  return {
    ...menu,
    id,
    tooltip: { pos: menu.from, above: place.above, create: (view) => popup(view, { id, rows, grouped, step: step?.step, place }) },
  };
};

/**
 * The menu is part of the editor's state and changes in the same transaction as the text. So it stands in the frame
 * that shows the `/`, an Enter right after the last letter finds its rows, and nothing waits between typing and asking.
 */
const menuField = (entries: readonly SlashEntry[]) => {
  const find = (state: EditorState, step: OpenStep | null, typed: string, to: number) =>
    step ? matchSlash(step.step.items, state.sliceDoc(step.at, to), state) : matchSlash(entries, typed, state);

  /** Back from a step, the row that opened it is the chosen one again. */
  const opener = (rows: readonly SlashRow[], left: OpenStep | null) =>
    Math.max(
      0,
      rows.findIndex((row) => row.entry === left?.step),
    );

  /** The menu after the text changed. */
  const follow = (menu: Menu | null, tr: Transaction): Menu | null => {
    const { state } = tr;
    const { main, ranges } = state.selection;
    // Typing opens the menu, and so does Backspace that brings a `/name` back. Text that arrives otherwise does not.
    const opens = tr.isUserEvent("input.type") || tr.isUserEvent("delete.backward");
    if (state.readOnly || ranges.length > 1 || !main.empty || (!menu && !opens)) return null;
    const to = main.head;
    const found = slashAt(state, to);
    if (!found) return null;
    const { from, typed } = found;
    if (!menu || tr.changes.mapPos(menu.from, 1) !== from) {
      if (!opens || inCode(state, to)) return null;
      const rows = matchSlash(entries, typed, state);
      return withPopup({ from, to, typed, closed: false, step: null, rows, selected: 0, place: { above: false } });
    }
    if (menu.closed) return { ...menu, from, to, typed };
    const at = menu.step && tr.changes.mapPos(menu.step.at, -1);
    // Deleting what found the step leads back out of it.
    const step = menu.step && at !== null && state.sliceDoc(from, at) === menu.step.name ? { ...menu.step, at } : null;
    // Somebody else wrote: the same rows, maybe at another place.
    if (typed === menu.typed) return { ...menu, from, to, step, tooltip: menu.tooltip && { ...menu.tooltip, pos: from } };
    const rows = find(state, step, typed, to);
    return withPopup({ ...menu, from, to, typed, step, rows, selected: step ? 0 : opener(rows, menu.step) });
  };

  /** The menu after a key or a press in it. */
  const change = (menu: Menu, next: Partial<Pick<Menu, "closed" | "step" | "selected">>, state: EditorState): Menu => {
    const { closed = menu.closed, step = menu.step, selected = menu.selected } = next;
    if (closed === menu.closed && step === menu.step) return { ...menu, selected };
    const rows = find(state, step, menu.typed, menu.to);
    return withPopup({ ...menu, closed, step, rows, selected: step ? 0 : opener(rows, menu.step) });
  };

  return StateField.define<Menu | null>({
    create: () => null,
    update(menu, tr) {
      let next = menu;
      if (tr.docChanged) next = follow(menu, tr);
      else if (tr.state.readOnly || !tr.newSelection.eq(tr.startState.selection)) next = null;
      for (const effect of tr.effects) {
        if (effect.is(setMenu)) next = effect.value && next ? change(next, effect.value, tr.state) : null;
      }
      const joinSteps = tr.docChanged && stepsSinceSlash.get(tr.startState);
      return next && joinSteps ? { ...next, joinSteps } : next;
    },
    provide: (field) => [
      currentMenu.from(field),
      showTooltip.from(field, (menu) => menu?.tooltip ?? null),
      EditorView.contentAttributes.from(
        field,
        (menu): Record<string, string> =>
          menu?.tooltip
            ? {
                "aria-haspopup": "listbox",
                "aria-controls": menu.id,
                "aria-expanded": "true",
                ...(menu.rows.length ? { "aria-activedescendant": `${menu.id}-${menu.selected}` } : {}),
              }
            : {},
      ),
    ],
  });
};

/**
 * Takes typed letters of the menu out of the text. CodeMirror's own history forgets them. The history of a shared text
 * records it, because it refuses a step whose letters went away behind its back; there `joinSteps` leaves them out.
 */
const withdraw = (view: EditorView, from: number, to: number, menu: Partial<Pick<Menu, "step">> | null) =>
  view.dispatch({
    changes: { from, to },
    effects: setMenu.of(menu),
    annotations: Transaction.addToHistory.of(false),
    userEvent: "input.complete",
  });

/**
 * From a step back to all entries. What was typed only searched: the letters that found the step and those typed in it
 * leave the text, so the first step does not search for both together, and the `/` stands there as at the start.
 */
const back = (view: EditorView, { from, to }: Menu) => withdraw(view, from + 1, to, { step: null });

const pick = (view: EditorView, menu: Menu, index: number) => {
  const row = menu.rows[index];
  if (!row) return;
  const { entry, params } = row;
  const { from, to } = menu;
  if (isStep(entry)) {
    view.dispatch({ effects: setMenu.of({ step: { step: entry, name: view.state.sliceDoc(from, to), at: to } }) });
    return;
  }
  // A block action typed after text starts on a fresh line.
  const line = view.state.doc.lineAt(from);
  const freshLine = !entry.inline && line.text.slice(0, from - line.from).trim().length > 0;
  // One step takes back the action together with the typed `/name`, so the line is as it was before the `/`. What an
  // action does later, such as after a file was chosen, is a step of its own.
  const joinSteps = menu.joinSteps ?? view.state.facet(tableHost)?.groupUndo?.();
  try {
    withdraw(view, from, to, null);
    void asUndoStep(view, () => {
      if (freshLine) view.dispatch({ changes: { from, insert: "\n" }, selection: { anchor: from + 1 } });
      return entry.run(view, params);
    });
  } finally {
    joinSteps?.();
  }
};

const PAGE = 6;

/** Runs a key of the open menu; `false` leaves it to the editor. The cells of a table hand their keys over, too. */
export const slashKey = (view: EditorView, event: KeyboardEvent): boolean => {
  const menu = view.state.facet(currentMenu);
  if (!menu?.tooltip || isComposingKey(event) || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
  const { rows, selected, step } = menu;
  const select = (index: number) => {
    if (rows[index]) view.dispatch({ effects: setMenu.of({ selected: index }) });
  };
  switch (event.key) {
    case "ArrowDown":
      select((selected + 1) % rows.length);
      break;
    case "ArrowUp":
      select((selected - 1 + rows.length) % rows.length);
      break;
    case "PageDown":
      select(Math.min(rows.length - 1, selected + PAGE));
      break;
    case "PageUp":
      select(Math.max(0, selected - PAGE));
      break;
    case "ArrowLeft":
      if (!step) return false;
      back(view, menu);
      break;
    case "ArrowRight":
      if (step || !rows[selected] || !isStep(rows[selected].entry)) return false;
      pick(view, menu, selected);
      break;
    case "Escape":
      if (step) back(view, menu);
      else view.dispatch({ effects: setMenu.of({ closed: true }) });
      break;
    case "Tab":
      if (view.state.facet(tableHost)?.tabMovesFocus?.()) return false;
      pick(view, menu, selected);
      break;
    case "Enter":
      pick(view, menu, selected);
      break;
    default:
      return false;
  }
  return true;
};

type Popup = { id: string; rows: readonly SlashRow[]; grouped: boolean; step?: SlashStep; place: Menu["place"] };

const popup = (view: EditorView, { id, rows, grouped, step, place }: Popup): TooltipView => {
  const make = (tag: string, className: string, text?: string) => {
    const element = view.dom.ownerDocument.createElement(tag);
    element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const sign = (name: string, className: string) => {
    const icon = make("i", `ti ${name} ${className}`);
    icon.setAttribute("aria-hidden", "true");
    return icon;
  };

  const dom = make("div", "cm-tooltip-autocomplete cm-slash-menu");
  if (step) {
    const head = dom.appendChild(make("button", "cm-slash-back"));
    head.setAttribute("type", "button");
    head.setAttribute("aria-label", step.backLabel);
    // The keys lead back with Escape and the left arrow; Tab stays with the text.
    head.tabIndex = -1;
    head.append(sign("ti-chevron-left", "cm-slash-icon"), make("span", "cm-completionLabel", step.label));
  }
  const list = dom.appendChild(make("ul", ""));
  list.id = id;
  list.setAttribute("role", "listbox");
  if (step) list.setAttribute("aria-label", step.label);
  let group: string | undefined;
  const options = rows.map(({ entry }, index) => {
    if (grouped && entry.group !== group) {
      group = entry.group;
      // The heading is for the eye: each row says by itself what it does.
      if (group) list.appendChild(make("div", "cm-slash-group", group)).setAttribute("aria-hidden", "true");
    }
    const option = list.appendChild(make("li", ""));
    option.id = `${id}-${index}`;
    option.setAttribute("role", "option");
    option.append(sign(entry.icon, "cm-slash-icon"), make("span", "cm-completionLabel", entry.label));
    if (entry.description) option.append(make("span", "cm-completion-detail", entry.description));
    if (isStep(entry)) option.append(sign("ti-chevron-right", "cm-slash-more"));
    return option;
  });

  let shown: HTMLElement | undefined;
  const reveal = () => {
    if (!shown) return;
    const box = list.getBoundingClientRect();
    const heading = shown.previousElementSibling;
    const top = (heading?.matches(".cm-slash-group") ? heading : shown).getBoundingClientRect().top;
    const { bottom } = shown.getBoundingClientRect();
    if (top < box.top) list.scrollTop -= box.top - top;
    else if (bottom > box.bottom) list.scrollTop += bottom - box.bottom;
  };
  const choose = () => {
    const option = options[view.state.facet(currentMenu)?.selected ?? 0];
    if (option === shown) return false;
    shown?.removeAttribute("aria-selected");
    shown = option;
    shown?.setAttribute("aria-selected", "true");
    return true;
  };

  // The press keeps the caret in the text and a phone's keyboard open. The release picks, so a picker that the action
  // opens is not closed by the same press, and a press that leaves the menu picks nothing.
  let pressed = false;
  dom.addEventListener("mousedown", (event) => {
    event.preventDefault();
    pressed = event.button === 0;
  });
  dom.addEventListener("mouseup", (event) => {
    if (!pressed || !(event.target instanceof Element)) return;
    pressed = false;
    const menu = view.state.facet(currentMenu);
    if (!menu) return;
    if (event.target.closest(".cm-slash-back")) return back(view, menu);
    const option = event.target.closest("li");
    const index = options.findIndex((one) => one === option);
    if (index >= 0) queueMicrotask(() => pick(view, menu, index));
  });

  // The marked row follows a pointer that moves, so there is only one; a pointer that rests leaves the keys alone.
  let pointed = false;
  list.addEventListener("mousemove", (event) => {
    const option = event.target instanceof Element ? event.target.closest("li") : null;
    const index = options.findIndex((one) => one === option);
    if (index < 0 || option === shown || (!event.movementX && !event.movementY)) return;
    pointed = true;
    view.dispatch({ effects: setMenu.of({ selected: index }) });
    pointed = false;
  });

  let positioned = false;
  return {
    dom,
    offset: { x: 0, y: 4 },
    mount: () => void choose(),
    update: () => {
      if (choose() && !pointed) reveal();
    },
    positioned: () => {
      place.above = dom.classList.contains("cm-tooltip-above");
      if (!positioned) reveal();
      positioned = true;
    },
  };
};

/** Leaving the editor or pressing beside the menu closes it; a phone's keyboard that comes or goes places it anew. */
const surroundings = ViewPlugin.define((view) => {
  const page = view.dom.ownerDocument;
  const screen = page.defaultView?.visualViewport;
  const open = () => !!view.state.facet(currentMenu)?.tooltip;
  const close = () => {
    if (open()) view.dispatch({ effects: setMenu.of(null) });
  };
  const press = (event: Event) => {
    if (open() && !(event.target instanceof Element && event.target.closest(".cm-slash-menu"))) close();
  };
  let alive = true;
  const leave = (event: FocusEvent) => {
    if (!open() || (event.relatedTarget instanceof Node && view.dom.contains(event.relatedTarget))) return;
    // The focus may leave while the editor draws, and a cell takes it a moment later.
    queueMicrotask(() => {
      if (alive && !view.dom.contains(page.activeElement)) close();
    });
  };
  const place = () => {
    if (open()) repositionTooltips(view);
  };
  page.addEventListener("pointerdown", press, true);
  view.dom.addEventListener("focusout", leave);
  screen?.addEventListener("resize", place);
  screen?.addEventListener("scroll", place);
  return {
    destroy() {
      alive = false;
      page.removeEventListener("pointerdown", press, true);
      view.dom.removeEventListener("focusout", leave);
      screen?.removeEventListener("resize", place);
      screen?.removeEventListener("scroll", place);
    },
  };
});

/** Popups stay on the part of the page that a phone's keyboard leaves free; the window does not know about it. */
const visiblePart = (view: EditorView) => {
  const page = view.dom.ownerDocument;
  const { clientWidth, clientHeight } = page.documentElement;
  const screen = page.defaultView?.visualViewport;
  // A page that is zoomed in shows a part of itself without any keyboard.
  const part = screen && screen.scale <= 1.01 ? { top: screen.offsetTop, bottom: screen.offsetTop + screen.height } : null;
  return { top: part?.top ?? 0, left: 0, right: clientWidth, bottom: Math.min(clientHeight, part?.bottom ?? clientHeight) };
};

export const slashPopup = (entries: readonly SlashEntry[]): Extension => [
  startStep,
  menuField(entries),
  surroundings,
  tooltips({ tooltipSpace: visiblePart }),
  Prec.highest(
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (!slashKey(view, event)) return false;
        event.stopPropagation();
        return true;
      },
    }),
  ),
];
