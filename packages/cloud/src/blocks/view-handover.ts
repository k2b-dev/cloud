/**
 * Hands the server's drawing of a whole view over to its code: what the person typed, focused, scrolled, opened or
 * pressed in the drawing while the code was loading goes to the same place of the view that replaces it.
 */

/** What `watch` keeps on the drawing. */
type Drawing = HTMLElement & {
  k2bPresses?: HTMLElement[];
  k2bScrolled?: Map<Element, Place>;
  k2bAround?: Element[];
};
type Place = readonly [top: number, left: number];
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** Buttons wait for the code. Links, checkboxes and fields work without it, so the browser keeps handling them. */
const PRESSED = "button,[role=button],[role=tab],[role=switch]";
const FIELDS = "input,textarea,select";
/** Every element that can hold the focus or a state of its own. */
const HELD = `${PRESSED},${FIELDS},a[href],summary,[tabindex]`;
/** The event a drawing fires for each press it remembers. */
const DRAWING_PRESS = "k2b-press";

/**
 * Remembers each button pressed in the drawing once, in order, and where the person scrolled in it and around it. It runs
 * as an inline script from the first picture on, so it uses nothing but its arguments.
 */
const watch = (drawing: Drawing, pressed: string, event: string) => {
  const presses: HTMLElement[] = [];
  const scrolled = new Map<Element, Place>();
  const around: Element[] = [];
  for (let area = drawing.parentElement; area && area.localName !== "solid-island"; area = area.parentElement) around.push(area);
  drawing.k2bPresses = presses;
  drawing.k2bScrolled = scrolled;
  drawing.k2bAround = around;
  drawing.addEventListener(
    "click",
    (click) => {
      const button = click.target instanceof Element ? click.target.closest<HTMLElement>(pressed) : null;
      if (!button || !drawing.contains(button)) return;
      click.preventDefault();
      if (!presses.includes(button)) presses.push(button);
      drawing.dispatchEvent(new Event(event));
    },
    true,
  );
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

const checkable = (field: Element): field is HTMLInputElement =>
  field instanceof HTMLInputElement && (field.type === "checkbox" || field.type === "radio");

const changed = (field: Field): boolean =>
  field instanceof HTMLSelectElement
    ? [...field.options].some((option) => option.selected !== option.defaultSelected)
    : checkable(field)
      ? field.checked !== field.defaultChecked
      : field.type !== "file" && field.value !== field.defaultValue;

/** What a person knows an element by. */
const identity = (element: Element): string =>
  [
    element.localName,
    ...["role", "type", "name", "href"].map((name) => element.getAttribute(name)),
    element.getAttribute("aria-label") ?? (element.matches(FIELDS) ? "" : element.textContent?.trim()),
  ].join("\u0000");

/** Finds the element that took the place of another: the same place in an equal list, else the same place among equals. */
const counterparts = (before: readonly Element[], after: readonly Element[], key: (element: Element) => string) => {
  const equal = before.length === after.length && before.every((element, index) => element.localName === after[index]?.localName);
  return (element: Element): Element | undefined => {
    if (equal) return after[before.indexOf(element)];
    const peers = before.filter((entry) => key(entry) === key(element));
    const matches = after.filter((entry) => key(entry) === key(element));
    return peers.length === matches.length ? matches[peers.indexOf(element)] : undefined;
  };
};

const placeOf = (element: Element): Place => [element.scrollTop, element.scrollLeft];
const scrollBack = (element: Element, [top, left]: Place) => {
  if (Math.abs(element.scrollTop - top) + Math.abs(element.scrollLeft - left) > 1) element.scrollTo({ top, left, behavior: "instant" });
};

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
  next.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText" }));
  next.dispatchEvent(new Event("change", { bubbles: true }));
};

/**
 * Takes over the drawing an island is putting back. `swap(replace)` runs `replace`, which puts the view in its place, as
 * soon as nothing in the drawing is held down and no input method writes there, since a swap would cancel both. `onPress`
 * runs at each press of a button until then.
 */
export const takeOverDrawing = (drawing: Drawing, onPress: () => void) => {
  // A drawing that came with a page swap ran no script.
  if (!drawing.k2bPresses) watch(drawing, PRESSED, DRAWING_PRESS);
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
    const all = () => [...parent.querySelectorAll("*")];
    const held = () => [...parent.querySelectorAll(HELD)];
    const details = () => [...parent.querySelectorAll("details")];
    const before = { all: all(), held: held(), details: details() };
    const places = [...areasAround(drawing), ...before.all].flatMap((area) => {
      const place = placeOf(area);
      return place[0] || place[1] ? [{ area, place }] : [];
    });
    const focused = document.activeElement && drawing.contains(document.activeElement) ? document.activeElement : undefined;
    const selection =
      focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement
        ? ([focused.selectionStart, focused.selectionEnd, focused.value.length] as const)
        : undefined;
    replace();

    const nextHeld = counterparts(before.held, held(), identity);
    // Found before anything is repeated, since each change can redraw a part.
    const pressed = (drawing.k2bPresses ?? []).map(nextHeld);
    const fields = [...drawing.querySelectorAll<Field>(FIELDS)].filter(changed).map((field) => [field, nextHeld(field)] as const);
    const nextDetails = counterparts(before.details, details(), identity);
    const opened = before.details.map((entry) => [entry.open, nextDetails(entry)] as const);
    const focus = focused && nextHeld(focused);
    const nextArea = counterparts(before.all, all(), (area) => area.className.toString());
    const scrolled = places.map(({ area, place }) => [area.isConnected ? area : nextArea(area), place] as const);
    for (const [field, next] of fields) repeatChange(field, next);
    for (const [open, next] of opened) if (next instanceof HTMLDetailsElement) next.open = open;
    for (const [area, place] of scrolled) if (area) scrollBack(area, place);
    if (focus instanceof HTMLElement) {
      focus.focus({ preventScroll: true });
      if (selection && (focus instanceof HTMLInputElement || focus instanceof HTMLTextAreaElement) && selection[0] !== null) {
        const moved = focus.value.length - selection[2];
        focus.setSelectionRange(selection[0] + moved, (selection[1] ?? selection[0]) + moved);
      }
    }
    for (const button of pressed) {
      // What an earlier press opened stands in front of the rest.
      if (document.querySelector("dialog:modal")) break;
      if (button instanceof HTMLElement && button.isConnected) button.click();
    }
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
