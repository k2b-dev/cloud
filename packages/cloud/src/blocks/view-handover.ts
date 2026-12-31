/**
 * Hands the server's drawing of a whole view over to its code: what the person typed, set, focused, scrolled or opened in
 * the drawing while the code was loading goes to the same place of the view that replaces it. A press of a button that
 * holds no state does nothing until the code is there.
 */

/** What `watch` keeps on the drawing. */
type Drawing = HTMLElement & {
  k2bWatched?: true;
  /** The buttons with a state that the person pressed, by their last press. */
  k2bChosen?: Set<HTMLElement>;
  k2bScrolled?: Map<Element, Place>;
  k2bAround?: Element[];
};
type Place = readonly [top: number, left: number];
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** Buttons need the code. Links, checkboxes and fields work without it, so the browser keeps handling them. */
const PRESSED = ":is(button,[role=button],[role=tab],[aria-pressed],[aria-checked]):not(input)";
const FIELDS = "input,textarea,select";
/** Every element that can hold the focus or a state of its own. */
const HELD = `${PRESSED},${FIELDS},a[href],summary,details,[tabindex]`;
/** What stands in a list or a table once for each of its entries. */
const ROWS = "[data-virtual-key],li,tr,[role=listitem],[role=row]";
/** The event a drawing fires for each press and each change. */
const DRAWING_PRESS = "k2b-press";

/**
 * Remembers every button with a state that the person pressed in the drawing. None shows a change yet, so a second press
 * means the same as the first. Also remembers where the person scrolled in the drawing and around it. It runs as an inline
 * script from the first picture on, so it uses nothing but its arguments.
 */
const watch = (drawing: Drawing, pressed: string, event: string) => {
  const scrolled = new Map<Element, Place>();
  const chosen = new Set<HTMLElement>();
  const around: Element[] = [];
  for (let area = drawing.parentElement; area && area.localName !== "solid-island"; area = area.parentElement) around.push(area);
  drawing.k2bWatched = true;
  drawing.k2bChosen = chosen;
  drawing.k2bScrolled = scrolled;
  drawing.k2bAround = around;
  drawing.addEventListener(
    "click",
    (click) => {
      const button = click.target instanceof Element ? click.target.closest<HTMLElement>(pressed) : null;
      if (!button || !drawing.contains(button)) return;
      click.preventDefault();
      if (button.matches("[aria-pressed],[aria-checked]")) {
        chosen.delete(button);
        chosen.add(button);
      }
      drawing.dispatchEvent(new Event(event));
    },
    true,
  );
  drawing.addEventListener("change", () => drawing.dispatchEvent(new Event(event)));
  const scroll = ({ target }: Event) => {
    if (!drawing.isConnected) document.removeEventListener("scroll", scroll, true);
    else if (target instanceof Element && (drawing.contains(target) || around.includes(target)))
      scrolled.set(target, [target.scrollTop, target.scrollLeft]);
  };
  document.addEventListener("scroll", scroll, true);
};
/** The inline script of a view's server drawing (`ServerDrawing script`). */
export const drawingScript = () =>
  `(${watch})(document.currentScript.parentElement,${JSON.stringify(PRESSED)},${JSON.stringify(DRAWING_PRESS)})`;

const areasAround = (element: Element): Element[] => {
  const around: Element[] = [];
  for (let area = element.parentElement; area && area.localName !== "solid-island"; area = area.parentElement) around.push(area);
  return around;
};

const isField = (element: Element): element is Field => element.matches(FIELDS);
const checkable = (field: Element): field is HTMLInputElement =>
  field instanceof HTMLInputElement && (field.type === "checkbox" || field.type === "radio");

const isText = (element: Element): element is Field => isField(element) && !checkable(element);

const changed = (field: Field): boolean =>
  field instanceof HTMLSelectElement
    ? [...field.options].some((option) => option.selected !== option.defaultSelected)
    : checkable(field)
      ? field.checked !== field.defaultChecked
      : field.type !== "file" && field.value !== field.defaultValue;

/** A number or the size of a file. */
const COUNT = /^\P{L}*\p{N}\P{L}*(\s[KMGT]?B)?$/u;
/**
 * What an element says, without a time, what stands in a field and what `without` matches; without `counts` also without a
 * count in an element of its own.
 */
const words = (element: Element, counts: boolean, without = ""): string =>
  [...element.childNodes]
    .map((node) => {
      // Solid leaves comments between the words.
      if (!(node instanceof Element)) return node.nodeType === Node.TEXT_NODE ? node.nodeValue : "";
      if (node.matches(`time,${FIELDS}${without}`)) return "";
      return !counts && COUNT.test(node.textContent ?? "") ? "" : words(node, counts, without);
    })
    .join("")
    .replace(/\s+/g, " ");

/** The elements that name an element: a field goes by its label, `details` by their summary. */
const namedBy = (element: Element): Element[] => {
  const ids = element.getAttribute("aria-labelledby")?.split(/\s+/) ?? [];
  const names = ids.flatMap((id) => document.getElementById(id) ?? []);
  if (names.length) return names;
  if (isField(element)) return [...(element.labels ?? [])];
  return element.localName === "details" ? [...element.querySelectorAll(":scope > summary")] : [element];
};
/** The name of an element, as somebody hears it. */
const nameOf = (element: Element, counts: boolean): string => {
  const said = namedBy(element).map((name) => words(name, counts).trim() || name.textContent);
  const label = !element.hasAttribute("aria-labelledby") && element.getAttribute("aria-label");
  return label || said.join(" ") || element.getAttribute("title") || element.getAttribute("placeholder") || "";
};
/**
 * The row an element stands in, and the rows around that one up to the first with a key. A row without a key goes by its
 * words, and a number there always counts: it can be all that tells one invoice from the next. Of a row around another one,
 * only its own words count.
 */
const rowOf = (element: Element): string => {
  const path: string[] = [];
  for (let row = element.closest(ROWS); row; row = row.parentElement?.closest(ROWS) ?? null) {
    const key = row.getAttribute("data-virtual-key");
    path.push(key ?? words(row, true, path.length ? `,${ROWS}` : ""));
    if (key !== null) break;
  }
  return path.join("\u0001");
};
/** What a person knows an element by: its name and its row. */
const identity = (element: Element, counts: boolean): string =>
  [
    element.localName,
    ...["role", "type", "name", "href", "title"].map((name) => element.getAttribute(name)),
    nameOf(element, counts),
    rowOf(element),
  ].join("\u0000");
/** The ways to know an element, the strictest first: with its counts, without them, and a link by its address alone. */
const identities = (element: Element): string[] => [
  identity(element, true),
  identity(element, false),
  ...(element.matches(`a[href]:not(${PRESSED})`) ? [`a ${element.getAttribute("href")}`] : []),
];

/** How far up the part of the page reaches that holds one of these elements and none of the others. */
const reach = (equals: readonly Element[]): number =>
  Math.min(
    ...equals.map((element) => {
      let levels = 0;
      for (let area = element.parentElement; area; area = area.parentElement) {
        if (equals.some((other) => other !== element && area.contains(other))) break;
        levels += 1;
      }
      return levels;
    }),
  );
const partAround = (element: Element, levels: number): Element => {
  let area = element;
  for (let level = 0; level < levels; level++) area = area.parentElement ?? area;
  return area;
};

/**
 * Finds the element that took the place of another, only when it is certain which one: the only one with its name and row,
 * before and after. Of several, the only one with the same words around it. A row can draw a part twice and hide one, so
 * what shows goes only to what shows. The order and the number of equals decide nothing, since a press on the wrong row does
 * harm and a lost one does not. A count in the element itself may change if nothing else says the same without it. Text
 * fields that nothing names and nothing around them tells apart go by their place, while the text fields of their row are the
 * same as before. Called before the change, it returns what finds them after it. Everything that needs the page is read at
 * once: a field that left it has no label any more.
 */
const counterparts = (parent: Element) => {
  const read = () =>
    [...parent.querySelectorAll(HELD)].map((element) => ({
      element,
      known: identities(element),
      shows: element.getClientRects().length > 0,
      row: rowOf(element),
      nameless: isText(element) && !element.name && !nameOf(element, true),
    }));
  const before = read();
  return () => {
    const after = read();
    return (element: Element): Element | undefined => {
      const asked = before.find((entry) => entry.element === element);
      if (!asked) return undefined;
      if (asked.nameless) {
        const [fields, others] = [before, after].map((list) => list.filter((entry) => isText(entry.element) && entry.row === asked.row));
        if (fields?.length !== others?.length || fields?.some((entry, index) => entry.known[0] !== others?.[index]?.known[0]))
          return undefined;
      }
      for (const [way, known] of asked.known.entries()) {
        const equals = (list: typeof before) => list.filter((entry) => entry.known[way] === known);
        let [peers, next] = [equals(before), equals(after)];
        if (peers.length > 1 || next.length > 1) {
          const levels = Math.min(...[peers, next].map((list) => reach(list.map((entry) => entry.element))));
          const around = (entry: Element) => words(partAround(entry, levels), true);
          const alike = (entry: (typeof before)[number]) => entry.shows === asked.shows && around(entry.element) === around(element);
          [peers, next] = [peers.filter(alike), next.filter(alike)];
        }
        if (peers.length === 1 && next.length === 1) return next[0]?.element;
        if (asked.nameless && peers.length === next.length) return next[peers.indexOf(asked)]?.element;
      }
      return undefined;
    };
  };
};

/** Whether a person can scroll an element, as it stands now. */
const scrolls = (element: Element): boolean =>
  (element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth) &&
  /auto|scroll/.test(getComputedStyle(element).overflow);
const placeOf = (element: Element): Place => [element.scrollTop, element.scrollLeft];
/** Scrolls at once and says so at once, not with the next frame: a long list then draws the rows of that place right away. */
const scrollBack = (element: Element, [top, left]: Place) => {
  if (Math.abs(element.scrollTop - top) + Math.abs(element.scrollLeft - left) <= 1) return;
  element.scrollTo({ top, left, behavior: "instant" });
  element.dispatchEvent(new Event("scroll"));
};

const press = (button: Element | undefined) => {
  if (button instanceof HTMLElement) button.click();
};

/** The state a button holds. */
const stateOf = (button: Element) => button.getAttribute("aria-pressed") ?? button.getAttribute("aria-checked");

/** The typed text; in a text area it stands behind the text the view brought itself, such as a restored draft. */
const joined = (field: Field, next: Field): string => {
  if (!(field instanceof HTMLTextAreaElement) || ["", field.defaultValue, field.value].includes(next.value)) return field.value;
  const added = (field.value.startsWith(field.defaultValue) ? field.value.slice(field.defaultValue.length) : field.value).trimStart();
  return added ? `${next.value}\n${added}` : next.value;
};

const repeatChange = (field: Field, next: Element | undefined) => {
  if (checkable(field)) {
    if (next && checkable(next) && next.checked !== field.checked) next.click();
    return;
  }
  const same =
    (next instanceof HTMLInputElement && field instanceof HTMLInputElement) ||
    (next instanceof HTMLTextAreaElement && field instanceof HTMLTextAreaElement) ||
    (next instanceof HTMLSelectElement && field instanceof HTMLSelectElement);
  if (!same || next.disabled) return;
  const value = joined(field, next);
  if (value === next.value) return;
  next.value = value;
  next.dispatchEvent(new Event("input", { bubbles: true }));
  next.dispatchEvent(new Event("change", { bubbles: true }));
};

/**
 * Takes over the drawing an island is putting back. `swap(replace)` runs `replace`, which puts the view in its place, as
 * soon as nothing in the drawing is held down and no input method writes there, since a swap would cancel both. Everything
 * goes over in that same step, so nothing the person does in the view can come before it. In a list that draws only the rows
 * in sight, what a person typed or set in rows that are out of sight by then is lost. `onPress` runs at each press of a button
 * until then.
 */
export const takeOverDrawing = (drawing: Drawing, onPress: () => void) => {
  // A drawing that came with a page swap ran no script.
  if (!drawing.k2bWatched) watch(drawing, PRESSED, DRAWING_PRESS);
  drawing.addEventListener(DRAWING_PRESS, onPress);
  let composing = false;
  drawing.addEventListener("compositionstart", () => {
    composing = true;
  });
  drawing.addEventListener("compositionend", () => {
    composing = false;
  });
  // The island's runtime repeats typed text in its new fields. These are still the old ones, so the text of a text area
  // stands aside until then; otherwise it would be there twice.
  const typed = [...drawing.querySelectorAll("textarea")].map((field) => ({ field, value: field.value }));
  for (const { field } of typed) field.value = field.defaultValue;
  queueMicrotask(() => {
    for (const { field, value } of typed) if (field.value === field.defaultValue) field.value = value;
    if (!drawing.isConnected) return;
    const around = areasAround(drawing);
    for (const [area, place] of drawing.k2bScrolled ?? []) {
      const next = drawing.contains(area) ? area : around[drawing.k2bAround?.indexOf(area) ?? -1];
      if (next?.className === area.className) scrollBack(next, place);
    }
  });

  const handOver = (replace: () => void) => {
    const parent = drawing.parentElement;
    if (!parent) return replace();
    const find = counterparts(parent);
    const details = [...drawing.querySelectorAll("details")];
    const fields = [...drawing.querySelectorAll<Field>(FIELDS)].filter(changed);
    const chosen = [...(drawing.k2bChosen ?? [])];
    const focused = document.activeElement && drawing.contains(document.activeElement) ? document.activeElement : undefined;
    const selection =
      focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement
        ? ([focused.selectionStart, focused.selectionEnd, focused.value.length] as const)
        : undefined;
    const areas = () => [...parent.querySelectorAll("*")].filter(scrolls);
    const before = areas();
    const places = [...areasAround(drawing), ...before].flatMap((area) => {
      const place = placeOf(area);
      return place[0] || place[1] ? [[area, place] as const] : [];
    });
    replace();

    const goBack = () => {
      const after = areas();
      for (const [area, place] of places) {
        // To scroll does no harm, so here the order of equals is good enough.
        const alike = (entry: Element) => entry.getAttribute("class") === area.getAttribute("class");
        const [peers, equals] = [before.filter(alike), after.filter(alike)];
        const next = area.isConnected ? area : peers.length === equals.length ? equals[peers.indexOf(area)] : undefined;
        if (next) scrollBack(next, place);
      }
    };
    const open = () => {
      const next = find();
      for (const entry of details) next(entry)?.toggleAttribute("open", entry.open);
    };
    // What is open makes room to scroll, and a long list draws the rows of a place once the view stands there.
    open();
    goBack();
    open();
    // Found before anything is repeated. A change can redraw the part of the next one, which is then looked up again.
    const next = find();
    const found = new Map([...fields, ...chosen, ...(focused ? [focused] : [])].map((element) => [element, next(element)]));
    const now = (element: Element) => {
      const target = found.get(element);
      return target?.isConnected ? target : find()(element);
    };
    // A state that changed meanwhile is what the person wanted already.
    const kept = chosen.filter((button) => {
      const target = found.get(button);
      return target && stateOf(target) === stateOf(button);
    });
    for (const field of fields) repeatChange(field, now(field));
    for (const button of kept) press(now(button));
    const target = focused && now(focused);
    if (target instanceof HTMLElement) {
      target.focus({ preventScroll: true });
      if (selection && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) && selection[0] !== null) {
        const moved = target.value.length - selection[2];
        target.setSelectionRange(selection[0] + moved, (selection[1] ?? selection[0]) + moved);
      }
    }
    goBack();
  };

  return {
    swap: (replace: () => void) => {
      const wait = () => {
        if (drawing.isConnected && (composing || drawing.matches(":active"))) requestAnimationFrame(wait);
        else handOver(replace);
      };
      queueMicrotask(wait);
    },
  };
};
