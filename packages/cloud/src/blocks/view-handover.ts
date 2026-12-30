/**
 * Hands the server's drawing of a whole view over to its code: what the person typed, focused, scrolled, opened or
 * pressed in the drawing while the code was loading goes to the same place of the view that replaces it.
 */

/** What `watch` keeps on the drawing. */
type Drawing = HTMLElement & {
  k2bPresses?: Set<HTMLElement>;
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
 * Remembers each button pressed in the drawing once, in the order of its last press, and where the person scrolled in it
 * and around it. It runs as an inline script from the first picture on, so it uses nothing but its arguments.
 */
const watch = (drawing: Drawing, pressed: string, event: string) => {
  const presses = new Set<HTMLElement>();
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
      presses.delete(button);
      presses.add(button);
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

/** Everything an element says. */
const words = (element: Element): string => element.textContent ?? "";
/** The same without what changes by itself: a time, and a number in an element of its own, such as the count of a tab. */
const lastingWords = (element: Element): string =>
  [...element.childNodes]
    .map((node) => {
      // Solid leaves comments between the words.
      if (!(node instanceof Element)) return node.nodeType === Node.TEXT_NODE ? node.nodeValue : "";
      return node.localName === "time" || /^\P{L}*\p{N}\P{L}*$/u.test(words(node)) ? "" : lastingWords(node);
    })
    .join("");

type Key = (element: Element) => string;
/** The elements that say what an element is: a box goes by its label, `details` by their summary, other fields by nothing. */
const namedBy = (element: Element): Element[] => {
  const ids = element.getAttribute("aria-labelledby")?.split(/\s+/) ?? [];
  const names = ids.flatMap((id) => document.getElementById(id) ?? []);
  if (names.length) return names;
  if (checkable(element)) return [...(element.labels ?? [])];
  if (element.localName === "details") return [...element.querySelectorAll(":scope > summary")];
  return element.matches(FIELDS) ? [] : [element];
};
/** What a person knows an element by. */
const identity =
  (say: Key): Key =>
  (element) => {
    const label = element.hasAttribute("aria-labelledby") ? null : element.getAttribute("aria-label");
    const said = (how: Key) => namedBy(element).map(how).join(" ").trim();
    return [
      element.localName,
      ...["role", "type", "name", "href"].map((name) => element.getAttribute(name)),
      label ?? (said(say) || said(words)),
    ].join("\u0000");
  };
const byWords = identity(words);
const byLastingWords = identity(lastingWords);

const grouped = <Kind extends Element>(elements: Iterable<Kind>, key: Key): Map<string, Kind[]> => {
  const groups = new Map<string, Kind[]>();
  for (const element of elements) {
    const name = key(element);
    const group = groups.get(name);
    if (group) group.push(element);
    else groups.set(name, [element]);
  }
  return groups;
};

/**
 * Finds the elements that take the place of others. Called before the change, it returns what finds them after it. `same`
 * pairs equals in their order if there are as many of them as before, and by the `lasting` key what is the only one of its
 * kind both times: "Files 5" is "Files 4" of before, but in a list of runs "Run 6" is not "Run 5". `placed` also takes what
 * stands in the same place of a list of the same shape, if nothing else belongs there. A press and a box ask for `same`
 * only: another one in that place would do what the person never asked for.
 */
const counterparts = <Kind extends Element>(read: () => Kind[], key: Key, lasting?: Key) => {
  const before = read();
  const named = grouped(before, key);
  const kinds = lasting && grouped(before, lasting);
  return () => {
    const after = read();
    const found = new Map<Kind, Kind>();
    const free = new Set(after);
    const pair = (element: Kind | undefined, next: Kind | undefined) => {
      if (!element || !next || found.has(element) || !free.has(next)) return;
      found.set(element, next);
      free.delete(next);
    };
    const equals = grouped(after, key);
    for (const [name, peers] of named) {
      const next = equals.get(name);
      if (next?.length === peers.length) peers.forEach((element, index) => pair(element, next[index]));
    }
    if (lasting && kinds) {
      const alone = grouped(after, lasting);
      for (const [name, peers] of kinds) {
        const next = alone.get(name);
        if (peers.length === 1 && next?.length === 1) pair(peers[0], next[0]);
      }
    }
    const alike = before.length === after.length && before.every((element, index) => element.localName === after[index]?.localName);
    const same = (element: Kind): Kind | undefined => found.get(element);
    const placed = (element: Kind): Kind | undefined => {
      const next = alike ? after[before.indexOf(element)] : undefined;
      return same(element) ?? (next && free.has(next) ? next : undefined);
    };
    return { same, placed };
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
  next.dispatchEvent(new Event("input", { bubbles: true }));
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
    const held = counterparts(() => [...parent.querySelectorAll(HELD)], byWords, byLastingWords);
    const details = counterparts(() => [...parent.querySelectorAll("details")], byWords, byLastingWords);
    const areas = counterparts(
      () => [...parent.querySelectorAll("*")],
      (area) => area.getAttribute("class") ?? "",
    );
    const drawn = [...drawing.querySelectorAll("details")];
    const places = [...areasAround(drawing), ...parent.querySelectorAll("*")].flatMap((area) => {
      const place = placeOf(area);
      return place[0] || place[1] ? [{ area, place }] : [];
    });
    const focused = document.activeElement && drawing.contains(document.activeElement) ? document.activeElement : undefined;
    const selection =
      focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement
        ? ([focused.selectionStart, focused.selectionEnd, focused.value.length] as const)
        : undefined;
    replace();

    const nextHeld = held();
    // Found before anything is repeated, since each change can redraw a part.
    const pressed = [...(drawing.k2bPresses ?? [])].map(nextHeld.same);
    const fields = [...drawing.querySelectorAll<Field>(FIELDS)]
      .filter(changed)
      .map((field) => [field, checkable(field) ? nextHeld.same(field) : nextHeld.placed(field)] as const);
    const nextDetails = details();
    const opened = drawn.map((entry) => [entry.open, nextDetails.placed(entry)] as const);
    const focus = focused && nextHeld.placed(focused);
    const nextArea = areas();
    const scrolled = places.map(({ area, place }) => [area.isConnected ? area : nextArea.placed(area), place] as const);
    for (const [field, next] of fields) repeatChange(field, next);
    for (const [open, next] of opened) if (next) next.open = open;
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
