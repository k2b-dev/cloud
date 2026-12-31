import type { Calendar } from "./calendar";
import type { SaveChange } from "./changes";
import type { Creating } from "./creating";
import { clamp, dayOfKey, keyOfDay, startOfWeek } from "./days";
import type { Entry } from "./entries";
import { canCheck } from "./entry";
import { isOfPage } from "./layers";
import { tabDayOf } from "./measures";
import { type Pressed, watchPress } from "./press";
import { wholeDay } from "./target";

const closest = (target: EventTarget | null, name: string): HTMLElement | undefined =>
  (target instanceof Element && target.closest<HTMLElement>(`[data-${name}]`)) || undefined;

const BUTTON = "a, button";
/**
 * A click with a held key asks the browser for a new tab or window. It can only open an address there, so everything else
 * does what it does without the key.
 */
const isAside = (event: MouseEvent, element: HTMLElement): boolean =>
  (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) && element.closest("a[href]") !== null;
const closestButton = (target: EventTarget | null) => (target instanceof Element && target.closest<HTMLElement>(BUTTON)) || undefined;

/**
 * What a click means, for every view and the small windows: an entry shows its card, a ring checks off, "+n more" lists
 * its day, a day, a week or a month opens, and a free day is chosen. Elements only say in `data-*` what they are.
 */
export const watchClicks = (
  root: HTMLElement,
  calendar: Calendar,
  save: SaveChange,
  editing: { lift: (event: PointerEvent) => Pressed["lift"]; creating: Pick<Creating, "open"> },
) => {
  const entryOf = (id: string): Entry | undefined => calendar.entry(id) ?? calendar.lent.rest().get(id);
  const named = (id: string) => `[data-entry="${CSS.escape(calendar.entry(id)?.id ?? id)}"]`;
  // An entry over several weeks also stands in the pages beside the one in front.
  const find = (id: string) =>
    root.querySelector<HTMLElement>(`.k2-tcal-area [data-front] ${named(id)}`) ??
    root.querySelector<HTMLElement>(`.k2-tcal-area ${named(id)}`) ??
    undefined;
  const dayCell = (key: string) => root.querySelector<HTMLElement>(`.k2-tcal-area [data-day="${key}"]`) ?? undefined;
  const focusCell = (key: string) => root.querySelector<HTMLElement>(`.k2-tcal-area [data-day="${key}"][tabindex]`) ?? undefined;
  const inBand = () => calendar.view() === "weeks" || calendar.view() === "phone";
  /**
   * The day where the Tab key stops, and in the list its first one. While the band glides that day goes along with what
   * passes by, so the one counts where the band comes to rest.
   */
  const anyDay = () =>
    (inBand()
      ? focusCell(keyOfDay(tabDayOf(calendar.day(), { from: calendar.from(), weeks: calendar.weeks() }, calendar.wholeMonth())))
      : undefined) ??
    root.querySelector<HTMLElement>('.k2-tcal-area :is([data-day][tabindex="0"], .k2-tcal-list [data-open-day])') ??
    undefined;
  /**
   * The focus goes only to what shows. The hours keep the pages beside the one in front, hidden from everyone, and the band
   * keeps weeks that have rolled away.
   */
  const inPicture = (element: HTMLElement | null | undefined): HTMLElement | undefined => {
    if (!element?.isConnected || element.closest("[aria-hidden]")) return undefined;
    const key = element.closest<HTMLElement>("[data-day]")?.dataset.day;
    if (key === undefined || !inBand()) return element;
    const [{ from, to }, monday] = [calendar.visible(), startOfWeek(dayOfKey(key), calendar.weekStart())];
    return monday < to && monday + 7 > from ? element : undefined;
  };
  const firstInPicture = (selector: string) =>
    [...root.querySelectorAll<HTMLElement>(`.k2-tcal-area ${selector}`)].find((element) => inPicture(element));
  /** Where the focus goes for an entry or a day: the entry, "+n more" of its day, the day, or the day where Tab stops. */
  const nearest = (id: string | undefined, key: string | undefined) =>
    (id === undefined ? undefined : firstInPicture(named(id))) ??
    (key === undefined ? undefined : (firstInPicture(`[data-more="${key}"]`) ?? inPicture(focusCell(key)))) ??
    anyDay();

  /** What was pressed went away with its picture. The focus goes on to the chosen day, so that the keys still work. */
  const refocus = () => {
    if (!root.contains(document.activeElement)) anyDay()?.focus({ preventScroll: true });
  };

  const check = (id: string) => {
    const entry = entryOf(id);
    const onCheck = calendar.props.onCheck;
    if (!entry || !onCheck || !canCheck(calendar, entry)) return;
    const done = !entry.event.done;
    void save({ ...entry.event, done }, async () => onCheck(entry.event, done));
  };
  /** Opens it for good, without a card. True when that is done, and false when the browser has to follow the link. */
  const openNow = ({ event }: Entry): boolean => {
    if (event.busy || calendar.isMade(event.id)) return true;
    if (!calendar.props.onOpen) return event.href === undefined;
    calendar.closeWindow();
    calendar.props.onOpen(event);
    return true;
  };
  /** True when the calendar does it itself, instead of the browser following the link. */
  const open = (id: string, element: HTMLElement, x?: number, pressed?: DOMRect): boolean => {
    const entry = entryOf(id);
    if (!entry) return true;
    if (calendar.props.card === false) return openNow(entry);
    const list = calendar.window();
    if (list?.kind === "day" && element.closest(".k2-tcal-window")) {
      const { left } = element.getBoundingClientRect();
      calendar.openWindow({ kind: "card", entry, anchor: list.anchor, x: left + 24 });
      return true;
    }
    const now = () => (element.isConnected ? element : find(id));
    // New events can push it behind "+n more" between pressing and letting go, and a small month has only a dot for it. Its
    // card then stands at its day.
    const day = () => keyOfDay(clamp(calendar.from(), entry.first, entry.until));
    calendar.openWindow(
      {
        kind: "card",
        entry,
        anchor: () => (now() ?? dayCell(day()))?.getBoundingClientRect(),
        pressed,
        // Another width can draw it as a line instead.
        get beside() {
          return now()?.dataset.look === "block";
        },
        ...(x !== undefined && { x }),
      },
      () => inPicture(now()) ?? nearest(id, day()),
    );
    return true;
  };
  /** The window stands at the cell of the day. "+n more" outside of a cell, as in the list, is its own place. */
  const listDay = (key: string, back?: HTMLElement, pressed?: DOMRect) => {
    // Asked every time, because another width can draw the day in the other way.
    const place = () => {
      const more = root.querySelector<HTMLElement>(`.k2-tcal-area [data-more="${key}"]`);
      return more && !more.closest("[data-day]") ? more : dayCell(key);
    };
    calendar.openWindow(
      { kind: "day", day: dayOfKey(key), anchor: () => place()?.getBoundingClientRect(), pressed },
      () => inPicture(back) ?? nearest(undefined, key),
    );
  };

  /** The minute of the day that was pressed. Until the button is let go, the hours can roll on. */
  let minute: number | undefined;
  /** `again` finds the element that stands for it once it was drawn again. */
  type Meant = { element: HTMLElement; again?: () => HTMLElement | null | undefined; run: (x?: number, pressed?: DOMRect) => boolean };
  /** The element that a click on `target` means, and what the click does. True when the browser has nothing left to do. */
  const meant = (target: EventTarget | null): Meant | undefined => {
    const does = (element: HTMLElement, run: (pressed?: DOMRect) => void): Meant => ({
      element,
      run: (_x, pressed) => {
        run(pressed);
        return true;
      },
    });
    // It knows itself what it creates, as every click on it says.
    const plus = closest(target, "plus");
    if (plus) return does(plus, () => plus.click());
    const ring = closest(target, "check");
    if (ring) return does(ring, () => check(ring.dataset.check!));
    const entry = closest(target, "entry");
    if (entry) {
      const id = entry.dataset.entry!;
      return { element: entry, again: () => find(id), run: (x, pressed) => open(id, entry, x, pressed) };
    }
    const link = closest(target, "opens") && closestButton(target);
    const card = calendar.window();
    if (link && card?.kind === "card") {
      const { id } = card.entry;
      // Only the list of its day may have it. One that the calendar has can be deleted before the button is let go.
      const isKnown = calendar.entry(id) !== undefined;
      return {
        element: link,
        again: () => root.querySelector<HTMLElement>("[data-opens] :is(a, button)"),
        run: () => {
          const now = calendar.entry(id) ?? (isKnown ? undefined : card.entry);
          return !now || openNow(now);
        },
      };
    }
    const more = closest(target, "more");
    if (more) return does(more, (pressed) => listDay(more.dataset.more!, more, pressed));
    const fresh = closest(target, "new-on");
    if (fresh) return does(fresh, () => editing.creating.open(wholeDay(dayOfKey(fresh.dataset.newOn!))));
    const week = closest(target, "open-week");
    if (week) {
      return does(week, () => {
        const [start, day] = [dayOfKey(week.dataset.openWeek!), calendar.day()];
        calendar.open("week", { day: day >= start && day < start + 7 ? day : start });
        refocus();
      });
    }
    const single = closest(target, "open-day");
    if (single) {
      return does(single, () => {
        calendar.open("day", { day: dayOfKey(single.dataset.openDay!) });
        refocus();
      });
    }
    const month = closest(target, "open-month");
    if (month) {
      return does(month, () => {
        calendar.open("month", { day: dayOfKey(month.dataset.openMonth!) });
        refocus();
      });
    }
    const day = closest(target, "day");
    const pressed = minute;
    return (
      day &&
      does(day, () => {
        calendar.choose(dayOfKey(day.dataset.day!));
        if (pressed !== undefined) calendar.handle()?.stand?.(pressed);
      })
    );
  };

  /**
   * Whoever clicks on something else is done with what was moved last, and what they clicked on stays in view instead. The
   * ring of a task belongs to it, although it stands beside its element.
   */
  const goOn = (element: HTMLElement) => {
    // "Open" stands in the card of what was moved.
    if (closest(element, "opens")) return;
    const { dataset } = element;
    if (calendar.moved()) calendar.setMoved(dataset.entry ?? dataset.check);
  };

  /**
   * Every other button of the calendar, such as "Retry", does by itself what its click means, and the slider knows its own
   * presses. Drawn again, a button is the one with the same words in the same place.
   */
  const buttonAt = (target: EventTarget | null) => {
    const element = closestButton(target);
    const place = element?.closest(".k2-tcal-window, .k2-tcal-head");
    if (!element || !place || element.closest(".k2-tcal-slider")) return undefined;
    const nameOf = (one: HTMLElement) => one.ariaLabel ?? one.textContent;
    const name = nameOf(element);
    const again = () => [...place.querySelectorAll<HTMLElement>(BUTTON)].find((one) => nameOf(one) === name);
    return { element, click: () => (element.isConnected ? element : place.isConnected ? again() : undefined)?.click() };
  };

  const press = watchPress(root, calendar.clock, (event) => {
    if (isOfPage(event.target)) return undefined;
    minute = calendar.handle()?.spotAt({ x: event.clientX, y: event.clientY }, true)?.minute;
    const what = meant(event.target);
    const lift = editing.lift(event);
    if (!what) {
      const on = buttonAt(event.target);
      return (lift || on) && { ...(lift && { lift }), ...(on && { on }) };
    }
    const { element, again, run } = what;
    const pressed = element.getBoundingClientRect();
    return {
      ...(lift && { lift }),
      on: {
        element,
        click: () => {
          // The browser follows a link also when nothing draws it any more.
          const link = () => (element.isConnected ? element : (again?.() ?? element));
          const { ctrlKey, metaKey, shiftKey, altKey } = event;
          if (again && isAside(event, element)) {
            link().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey, metaKey, shiftKey, altKey }));
            return;
          }
          goOn(element);
          if (!run(event.clientX, pressed)) link().click();
        },
      },
    };
  });

  const click = (event: MouseEvent) => {
    // A click of the keyboard or of the page itself has no count, and no press before it.
    if (!event.detail) minute = undefined;
    const what = isOfPage(event.target) ? undefined : meant(event.target);
    if (!what) return;
    const link = what.again !== undefined;
    if (link && (event.defaultPrevented || event.button !== 0 || isAside(event, what.element))) return;
    goOn(what.element);
    const done = what.run(event.detail ? event.clientX : undefined);
    if (!link) return;
    if (done) event.preventDefault();
    // The browser follows the link, and what stood open here has done its part.
    else calendar.closeWindow();
  };
  /** The whole title for the pointer where the picture cuts it. */
  const hover = (event: PointerEvent) => {
    const entry = closest(event.target, "entry");
    const title = entry?.querySelector<HTMLElement>(".k2-tcal-title");
    if (!entry || !title) return;
    const cut = title.scrollWidth > title.clientWidth || title.scrollHeight > title.clientHeight + 2;
    if (cut) entry.title = title.textContent?.trim() ?? "";
    else entry.removeAttribute("title");
  };
  root.addEventListener("click", click);
  root.addEventListener("pointerover", hover);
  return {
    press,
    check,
    listDay: (key: string) => listDay(key, focusCell(key)),
    entryOf,
    find,
    inPicture,
    nearest,
    refocus,
    keyOf: keyOfDay,
    dispose() {
      press.dispose();
      root.removeEventListener("click", click);
      root.removeEventListener("pointerover", hover);
    },
  };
};
export type Clicks = ReturnType<typeof watchClicks>;
