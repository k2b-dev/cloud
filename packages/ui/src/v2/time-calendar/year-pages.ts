import { createBrake } from "./brake";
import type { Calendar } from "./calendar";
import { clamp, type Day, firstOfMonth, monthOfDay, partsOfDay } from "./days";
import { createGlide, GLIDE } from "./glide";
import { createSwipe, type Swipe } from "./swipe";
import { looseMonth, type YearSize } from "./year-size";
import type { Point } from "./zoom";

/** Places for years below each other. Few of them are filled, and near an end all move back to the middle. */
export const YEAR_PAGES = 41;
const MIDDLE = 20;
/** Resting this close to an end, or turning to a page this close to it, begins from the middle again. */
const REST_MARGIN = 4;
const TURN_MARGIN = 2;
/** The scroller stands still once it has said nothing for this long. */
const STILL = 180;
/** How much of the way of two fingers the picture follows before it gives way to a month. */
const LEAN = 0.12;

export type YearPagesOptions = {
  calendar: Calendar;
  still: () => boolean;
  scroller: HTMLElement;
  /** The year of the first page. */
  onBase: (base: number) => void;
  /** Fills the years from one to another, both included. `resting` allows some beside them. */
  draw: (from: number, to: number, resting: boolean) => void;
  /** It rests after a movement, and everything stands where it shows. */
  rested: () => void;
};

export const firstOfYear = (year: number): Day => firstOfMonth(year * 12);
export const yearOf = (day: Day): number => partsOfDay(day)[0];

/**
 * What moves in the year: one page for every movement, or free rolling where a year does not fit. What changes in every
 * frame is a number here and goes straight to the element.
 */
export const createYearPages = (options: YearPagesOptions) => {
  const { calendar, scroller } = options;
  const { clock } = calendar;
  const glide = createGlide(clock, options.still);
  const spring = createGlide(clock, options.still);
  let base = yearOf(calendar.from()) - MIDDLE;
  let size: YearSize = { columns: 4, rowHeight: 28, mark: 28, page: 1, loose: false };
  /** The height of the picture, which is the one of a page unless the years roll freely. */
  let room = 1;
  let top = 0;
  let factor = 1;
  /** Where a glide leads. */
  let goal = 0;
  let cancelStill = () => {};
  /** It has moved, and nobody has said yet that it rests. */
  let unsettled = false;
  let cancelFrame: (() => void) | undefined;

  const setTop = (to: number) => {
    top = to;
    scroller.scrollTop = to;
  };
  /** Someone rolls, or the calendar glides on: a small window that lies on the picture hears of it. */
  const moveTo = (to: number) => {
    setTop(to);
    calendar.rolled();
  };
  /** The page that takes the middle of the picture. */
  const pageNow = () => clamp(Math.floor((top + room / 2) / size.page), 0, YEAR_PAGES - 1);
  const drawFrom = (from: number, to: number, resting = false) => {
    const last = Math.min(YEAR_PAGES - 1, Math.ceil((to + room) / size.page - 0.001) - 1);
    options.draw(base + Math.max(0, Math.floor(from / size.page + 0.001)), base + last, resting);
  };
  /** Puts a page into the middle, with everything beside it where it was. */
  const recentre = (page: number) => {
    const by = MIDDLE - page;
    base -= by;
    options.onBase(base);
    setTop(top + by * size.page);
    return MIDDLE;
  };
  /** Where the picture stands for a page. A year that rolls also shows the month of the chosen day. */
  const topOf = (page: number) => {
    const start = page * size.page;
    if (!size.loose) return start;
    const { bottom } = looseMonth(size, monthOfDay(calendar.day()) % 12);
    return start + Math.max(0, bottom + 8 - room);
  };

  const rest = () => {
    cancelStill();
    unsettled = false;
    if (brake.finger() || glide.running() || swipe.holding()) return;
    const page = pageNow();
    if (!size.loose && Math.abs(top - page * size.page) > 1) return turnTo(page);
    delete scroller.dataset.free;
    calendar.arrive(firstOfYear(base + page), true);
    if (page < REST_MARGIN || page >= YEAR_PAGES - REST_MARGIN) recentre(page);
    drawFrom(top, top, true);
    options.rested();
  };
  const waitForRest = () => {
    cancelStill();
    unsettled = true;
    cancelStill = clock.after(STILL, rest);
  };
  const brake = createBrake(clock, scroller, { place: () => ({ left: 0, top }), onLetGo: waitForRest });
  const glideTo = (target: number) => {
    const from = top;
    goal = target;
    drawFrom(Math.min(from, target), Math.max(from, target));
    glide.run(GLIDE.page, (share) => moveTo(share === 1 ? target : from + (target - from) * share), rest);
  };
  const turnTo = (to: number) => {
    glide.stop();
    const page = to < TURN_MARGIN || to >= YEAR_PAGES - TURN_MARGIN ? recentre(to) : to;
    scroller.dataset.free = "";
    glideTo(topOf(page));
  };
  /** Shows a year at once. */
  const place = (year: number) => {
    glide.stop();
    swipe.drop();
    cancelStill();
    unsettled = false;
    let page = year - base;
    if (page < REST_MARGIN || page >= YEAR_PAGES - REST_MARGIN) {
      base = year - MIDDLE;
      options.onBase(base);
      page = MIDDLE;
    }
    delete scroller.dataset.free;
    setTop(topOf(page));
    drawFrom(top, top, true);
  };

  const swipe: Swipe = createSwipe(clock, {
    size: () => size.page,
    position: () => top,
    move(to) {
      moveTo(to);
      drawFrom(to, to);
    },
    page: () => yearOf(calendar.from()) - base,
    take() {
      glide.stop();
      calendar.take();
      scroller.dataset.free = "";
    },
    turnTo(page) {
      calendar.arrive(firstOfYear(base + page));
      turnTo(page);
    },
  });

  /* ---- What the browser scrolls by itself: years that roll freely, and pages on a screen for fingers ---- */
  const scrolled = () => {
    cancelFrame = undefined;
    // The browser says 0 for a hidden year, which stays where it was.
    if (calendar.isHidden()) return;
    // Px that the browser rounded away are no movement.
    if (Math.abs(scroller.scrollTop - top) <= 1) return;
    top = scroller.scrollTop;
    calendar.rolled();
    drawFrom(top, top);
    calendar.arrive(firstOfYear(base + pageNow()));
  };
  const onScroll = () => {
    cancelFrame ??= clock.frame(scrolled);
    waitForRest();
  };
  // Someone takes over in the middle of a glide.
  const takeOver = () => {
    if (!glide.running()) return;
    glide.stop();
    calendar.take();
    delete scroller.dataset.free;
  };
  scroller.addEventListener("scroll", onScroll, { passive: true });
  scroller.addEventListener("touchstart", takeOver, { passive: true });

  const leanTo = (next: number) => {
    factor = next;
    scroller.style.transform = next === 1 ? "" : `scale(${1 + (next - 1) * LEAN})`;
  };

  return {
    swipe,
    /** Another size of the calendar: the same year stays, and where it rolls the same place of it. */
    resize(next: YearSize, height: number, first: boolean) {
      const [year, share] = [base + pageNow(), (top - pageNow() * size.page) / size.page];
      // On its way to a year it goes there, and not to where it is just now.
      const stays = !first && !glide.running() && size.loose && next.loose && year === yearOf(calendar.from());
      const wasUnsettled = unsettled;
      size = next;
      room = height;
      if (first) options.onBase(base);
      place(yearOf(calendar.from()));
      if (!stays) return;
      setTop((year - base + share) * size.page);
      drawFrom(top, top, true);
      // It still has to come to rest from what moved it before.
      if (wasUnsettled) waitForRest();
    },
    show(how: "glide" | "jump") {
      swipe.drop();
      if (how === "glide") turnTo(yearOf(calendar.from()) - base);
      else place(yearOf(calendar.from()));
    },
    /** Rolls as little as possible until the month of a day in this year is in the picture, or will be once it stands there. */
    reveal(day: Day) {
      if (!size.loose) return;
      const leads = glide.running() ? goal : top;
      const start = (yearOf(day) - base) * size.page;
      const month = looseMonth(size, monthOfDay(day) % 12);
      const to = clamp(leads, start + month.bottom + 8 - room, start + month.top - 8);
      if (to === leads) return;
      if (glide.running()) return glideTo(to);
      setTop(to);
      drawFrom(top, top, true);
    },
    /** Two fingers: the picture only leans towards them, because a year has no other height. */
    stretch: {
      hold(at: Point | { day: Day }) {
        spring.stop();
        // Still on the way to a year that was asked for: it counts, so the picture stands there before it is zoomed.
        glide.finish();
        const box = scroller.getBoundingClientRect();
        scroller.style.transformOrigin = "x" in at ? `${at.x - box.left}px ${at.y - box.top}px` : "50% 50%";
      },
      size: () => factor,
      limits: () => ({ least: 1, most: 1 }),
      to: leanTo,
      rest() {
        const from = factor;
        spring.run(GLIDE.spring, (share) => leanTo(share === 1 ? 1 : from + (1 - from) * share));
        return undefined;
      },
    },
    finish(there = false) {
      spring.finish();
      if (there) glide.finish();
    },
    /**
     * A jump begins, and what the browser still scrolls ends here. A year that it leaves halfway glides to its place. Years
     * that rolled freely say right now where they stand, so that a key counts for the same day as after a pause.
     */
    brake() {
      const settles = unsettled && size.loose && !glide.running();
      if (brake.pull()) waitForRest();
      if (!settles) return;
      unsettled = false;
      options.rested();
    },
    /** The wheel goes up or down where the years roll freely. True when they have rolled with it already. */
    rolls(by: number): boolean {
      takeOver();
      if (!brake.pulled()) {
        brake.wheeled();
        return false;
      }
      moveTo(clamp(top + by, 0, YEAR_PAGES * size.page - room));
      drawFrom(top, top);
      calendar.arrive(firstOfYear(base + pageNow()));
      waitForRest();
      return true;
    },
    dispose() {
      cancelStill();
      cancelFrame?.();
      glide.stop();
      spring.stop();
      swipe.drop();
      brake.dispose();
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("touchstart", takeOver);
    },
  };
};
