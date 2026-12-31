import { createBrake, ROUNDED } from "./brake";
import type { Calendar } from "./calendar";
import { clamp, DAY_MINUTES, type Day } from "./days";
import { createGlide, GLIDE } from "./glide";
import { HOUR_HEIGHT, leastHourHeight, MOST_HOUR_HEIGHT, wholeHour } from "./measures";
import { createSwipe, type Swipe } from "./swipe";
import type { Point } from "./zoom";

/** Places for pages beside each other. Few of them are filled, and near an end all move back to the middle. */
export const HOUR_PAGES = 61;
export const MIDDLE_PAGE = 30;
/** Resting this close to an end, or turning to a page this close to it, begins from the middle again. */
const REST_MARGIN = 8;
const TURN_MARGIN = 3;
/** The scroller stands still once it has said nothing for this long. */
const STILL = 160;

/** A time to roll to. What can still change until the hours are there, such as the height of the heads, is asked anew. */
type Minute = number | (() => number);
const minuteOf = (minute: Minute): number => (typeof minute === "number" ? minute : minute());

/** Little by little while something moves, at rest also the pages beside it, or everything in the picture at once. */
export type DrawHow = "moving" | "resting" | "now";

export type HourPagesOptions = {
  calendar: Calendar;
  still: () => boolean;
  /** Scrolls through the hours, and holds the pages side by side. */
  scroller: HTMLElement;
  /** Sticks to the upper edge with the heads of the days, and the hours below it. */
  head: HTMLElement;
  net: HTMLElement;
  days: number;
  /** The height the heads of the page in front want. They get it once the page rests. */
  headHeight: () => number;
  /** The first day of page 0. */
  onBase: (base: Day) => void;
  /** Fills the pages from one first day to another, both included. */
  draw: (from: Day, to: Day, how: DrawHow) => void;
  /** The height of an hour changed. Called in every frame of a gesture. */
  onHour: (hourHeight: number) => void;
};

/**
 * What moves in day and week: the page sideways, the hours up and down, and the height of an hour. Everything that
 * changes in every frame is a number here and goes straight to the element. Nothing is read from the document in a
 * motion after something was set.
 */
export const createHourPages = (options: HourPagesOptions) => {
  const { calendar, scroller, head, net, days } = options;
  const { clock } = calendar;
  const across = createGlide(clock, options.still);
  const stretching = createGlide(clock, options.still);

  /** Nothing until the first page has its place. The first picture stands without one. */
  let base: Day = Number.NaN;
  let width = 1;
  let height = 1;
  let hour = calendar.hourHeight();
  let headNow = 0;
  /** Where the scroller stands, as it was last set or heard. */
  let left = 0;
  let top = 0;
  /** The way the browser rolls sideways. */
  let heading = 0;
  /**
   * The pages that the last swipe of a finger may lead to, wherever the browser rolls: one from where it began, and once it
   * rested only that one. Nothing after something else turned the page.
   */
  let reach: { least: number; most: number } | undefined;
  /** `opened`: the time at the upper edge before the hours were taken hold of. */
  let held: { minute: number; y: number; opened: number | undefined } | undefined;
  /** The upper edge of the scroller in the window when something was last held. */
  let heldFrom = 0;
  /** The time a glide to a page also rolls to, until someone rolls by hand. */
  let goal: Minute | undefined;
  /** The scroller moved and has not rested since. */
  let moving = false;
  let cancelStill = () => {};
  let cancelFrame: (() => void) | undefined;

  const first = (page: number): Day => base + page * days;
  const pageOf = (day: Day) => (day - base) / days;
  const nearest = () => {
    const page = clamp(Math.round(left / width), 0, HOUR_PAGES - 1);
    return reach ? clamp(page, reach.least, reach.most) : page;
  };
  const least = () => leastHourHeight(height - headNow);
  const topOf = (minute: number, below = headNow) => clamp(Math.round((minute / 60) * hour), 0, Math.max(0, 24 * hour - (height - below)));

  const setLeft = (to: number) => {
    left = to;
    scroller.scrollLeft = to;
  };
  const setTop = (to: number) => {
    top = clamp(to, 0, Math.max(0, 24 * hour - (height - headNow)));
    scroller.scrollTop = top;
    calendar.minute = (top / hour) * 60;
  };
  const setHour = (to: number) => {
    hour = to;
    net.style.height = `${24 * to}px`;
    options.onHour(to);
  };
  const setHead = (to: number) => {
    if (to === headNow) return false;
    headNow = to;
    head.style.height = `${to}px`;
    return true;
  };
  const drawAt = (how: DrawHow) => {
    const at = left / width;
    options.draw(first(Math.max(0, Math.floor(at + 0.001))), first(Math.min(HOUR_PAGES - 1, Math.ceil(at - 0.001))), how);
  };
  /** Puts a page into the middle, with everything beside it where it was. */
  const recentre = (page: number) => {
    const by = MIDDLE_PAGE - page;
    base -= by * days;
    options.onBase(base);
    if (reach) reach = { least: reach.least + by, most: reach.most + by };
    setLeft(left + by * width);
    return MIDDLE_PAGE;
  };

  /** The picture is somewhere else: a small window goes along, or closes. */
  const moved = () => {
    calendar.rolled();
    calendar.placeWindow();
  };

  const rest = () => {
    cancelStill();
    moving = false;
    if (brake.finger() || held || across.running() || stretching.running() || swipe.holding()) return;
    const page = nearest();
    // What the browser still rolls of a swipe that has its page leads nowhere else.
    if (reach) reach = { least: page, most: page };
    if (Math.abs(left - page * width) > 1) return glideTo(page);
    delete scroller.dataset.free;
    calendar.arrive(first(page), true);
    // The heads take their height now, and the hours stay where they are on the screen.
    const before = headNow;
    if (setHead(options.headHeight())) setTop(goal === undefined ? top + headNow - before : topOf(minuteOf(goal)));
    goal = undefined;
    if (page < REST_MARGIN || page >= HOUR_PAGES - REST_MARGIN) recentre(page);
    drawAt("resting");
    calendar.placeWindow();
    calendar.touch();
  };
  const waitForRest = () => {
    moving = true;
    cancelStill();
    cancelStill = clock.after(STILL, rest);
  };

  const brake = createBrake(clock, scroller, { place: () => ({ left, top }), onLetGo: waitForRest });

  const turnTo = (to: number, minute?: Minute) => {
    reach = undefined;
    glideTo(to, minute);
  };
  const glideTo = (to: number, minute?: Minute) => {
    across.stop();
    let page = to;
    if (page < TURN_MARGIN || page >= HOUR_PAGES - TURN_MARGIN) page = recentre(page);
    scroller.dataset.free = "";
    const target = page * width;
    // Never further than a page, however far away it is.
    if (Math.abs(target - left) > 2 * width) setLeft(target - Math.sign(target - left) * width);
    const [fromLeft, fromTop, at] = [left, top, left / width];
    // Once for the whole glide: a frame that comes late in it is no new movement.
    calendar.rolled();
    options.draw(
      first(Math.min(Math.floor(at + 0.001), page)),
      first(Math.max(Math.ceil(at - 0.001), page)),
      options.still() ? "now" : "moving",
    );
    goal = minute;
    across.run(
      GLIDE.page,
      (share) => {
        setLeft(share === 1 ? target : fromLeft + (target - fromLeft) * share);
        if (goal !== undefined) {
          // The heads of that page take their height once it rests and cover or free so much of the hours. Entries that
          // arrive on the way change it.
          const below = options.headHeight();
          setTop(fromTop + (topOf(minuteOf(goal), below) + headNow - below - fromTop) * share);
        }
        calendar.placeWindow();
        // The application hears of it once the page stands, not on its way.
        calendar.touch();
      },
      rest,
    );
  };

  /** Shows a page at once. Without a time the hours stay where they are on the screen. */
  const place = (from: Day, minute?: number) => {
    across.stop();
    reach = undefined;
    swipe.drop();
    cancelStill();
    moving = false;
    goal = undefined;
    let page = pageOf(from);
    if (!Number.isInteger(page) || page < REST_MARGIN || page >= HOUR_PAGES - REST_MARGIN) {
      base = from - MIDDLE_PAGE * days;
      options.onBase(base);
      page = MIDDLE_PAGE;
    }
    const before = headNow;
    setHead(options.headHeight());
    setLeft(page * width);
    setTop(minute === undefined ? top + headNow - before : topOf(minute));
    delete scroller.dataset.free;
    drawAt("now");
    calendar.placeWindow();
  };

  const swipe: Swipe = createSwipe(clock, {
    size: () => width,
    position: () => left,
    move(to) {
      setLeft(to);
      drawAt("moving");
      moved();
    },
    page: () => pageOf(calendar.from()),
    take() {
      across.stop();
      reach = undefined;
      goal = undefined;
      calendar.take();
      scroller.dataset.free = "";
    },
    turnTo(page) {
      calendar.arrive(first(page));
      turnTo(page);
    },
  });

  /* ---- What the browser scrolls by itself: the hours, and on a screen for fingers the pages as well ---- */
  const scrolled = () => {
    cancelFrame = undefined;
    // The browser says 0 for hidden hours, which stay where they were. With another size they find their place anew.
    if (calendar.isHidden() || calendar.isResizing()) return;
    const [toLeft, toTop] = [scroller.scrollLeft, scroller.scrollTop];
    // What the browser rounded away is no movement. Sideways a page beside its place by one px already counts as resting.
    const [sideways, upwards] = [Math.abs(toLeft - left) > 1, Math.abs(toTop - top) >= ROUNDED];
    if (!sideways && !upwards) return;
    if (upwards) {
      top = toTop;
      calendar.minute = (top / hour) * 60;
      calendar.touch();
    }
    if (sideways) {
      heading = Math.sign(toLeft - left);
      left = toLeft;
      drawAt("moving");
      const page = nearest();
      calendar.arrive(first(page));
      // The browser rolls on beyond the page that this swipe leads to.
      if (reach && !brake.finger() && !across.running() && (left - page * width) * heading > 1 && page !== Math.round(left / width))
        glideTo(page);
    }
    moved();
  };
  const onScroll = () => {
    cancelFrame ??= clock.frame(scrolled);
    waitForRest();
  };
  const onTouch = ({ touches }: TouchEvent) => {
    // A second finger is no new swipe. One that begins while the last still rolls counts from the page that one leads to.
    if (touches.length < 2) {
      const at = left / width;
      const rests = Math.abs(at - Math.round(at)) * width <= 1;
      const onwards = rests ? Math.round(at) : heading > 0 ? Math.ceil(at) : Math.floor(at);
      const to = across.running() ? pageOf(calendar.from()) : onwards;
      const page = reach ? clamp(to, reach.least, reach.most) : to;
      reach = { least: page - 1, most: page + 1 };
    }
    if (!across.running()) return;
    across.stop();
    goal = undefined;
    calendar.take();
    delete scroller.dataset.free;
  };
  scroller.addEventListener("scroll", onScroll, { passive: true });
  scroller.addEventListener("touchstart", onTouch, { passive: true });

  /* ---- The height of an hour ---- */
  const stretchTo = (size: number) => {
    if (!held) return;
    setHour(clamp(size, least(), MOST_HOUR_HEIGHT));
    setTop(headNow + (held.minute / 60) * hour - held.y);
  };
  const hold = (at?: Point) => {
    stretching.stop();
    // A page and a time that were asked for count, so they stand before anything takes hold of the hours.
    across.finish();
    calendar.closeWindow();
    const box = scroller.getBoundingClientRect();
    heldFrom = box.top;
    const y = clamp(at ? at.y - box.top : (headNow + height) / 2, headNow, height);
    held = { y, minute: clamp(((top + y - headNow) / hour) * 60, 0, DAY_MINUTES), opened: calendar.minute };
  };
  const letGo = () => {
    if (!held) return;
    stretchTo(wholeHour(hour, least()));
    held = undefined;
    calendar.setHourHeight(hour);
    drawAt("resting");
    waitForRest();
  };

  return {
    swipe,
    /** Another size of the calendar, or it shows again after it was hidden: the same page and the same time stay. */
    resize(size: { width: number; height: number }) {
      stretching.finish();
      // A glide that also rolls to a time would leave the hours halfway there.
      across.finish();
      const { minute } = calendar;
      ({ width, height } = size);
      setHead(options.headHeight());
      setHour(clamp(held ? hour : calendar.hourHeight(), least(), MOST_HOUR_HEIGHT));
      place(calendar.from(), minute);
    },
    show(how: "glide" | "jump", minute?: Minute) {
      calendar.closeWindow();
      swipe.drop();
      // Asked before anything is drawn. Nobody sees a hidden glide.
      const hidden = calendar.isHidden();
      const glides = how === "glide" && !hidden;
      const wanted = clamp(calendar.hourHeight(), least(), MOST_HOUR_HEIGHT);
      if (!glides && wanted !== hour && !held) setHour(wanted);
      if (glides) turnTo(pageOf(calendar.from()), minute);
      else {
        const at = minute === undefined ? undefined : minuteOf(minute);
        place(calendar.from(), at);
        // The calendar can have another height once it shows, and then room for a time that this one has not.
        if (hidden && at !== undefined) calendar.minute = at;
      }
    },
    /** The heads of the page in front want another height, because its entries changed. */
    settle() {
      // On its way to another page it does so once that one rests, and not for the page it leaves.
      if (!moving && Math.abs(pageOf(calendar.from()) * width - left) <= 1) rest();
    },
    finish(there = false) {
      stretching.finish();
      if (there) across.finish();
    },
    rollsToTime: () => goal !== undefined,
    /** A jump begins, and what the browser still scrolls ends here. A page that it leaves halfway glides to its place. */
    brake() {
      if (brake.pull()) waitForRest();
    },
    /** The wheel goes up or down: someone takes over in the middle of a glide. True when the hours have rolled with it already. */
    rolls(by: number): boolean {
      goal = undefined;
      if (!brake.pulled()) {
        brake.wheeled();
        return false;
      }
      setTop(top + by);
      moved();
      waitForRest();
      return true;
    },
    hold,
    /** The pointer that holds a time goes on with it. */
    moveHeld(y: number) {
      if (held) held.y = y - heldFrom;
    },
    stretchTo,
    letGo,
    /** Back to the usual height, with the time at this point where it is. */
    reset(at: Point) {
      hold(at);
      const [from, to] = [hour, Math.max(HOUR_HEIGHT, least())];
      stretching.run(GLIDE.hours, (share) => stretchTo(from + (to - from) * share), letGo);
    },
    hour: () => hour,
    limits: () => ({ least: least(), most: MOST_HOUR_HEIGHT }),
    /** Rolls by some px, and says whether it moved. */
    rollBy(by: number): boolean {
      const before = top;
      setTop(top + by);
      return top !== before;
    },
    /** Moves as little as possible until an hour is in the picture. */
    revealHour(minute: number) {
      const [from, room] = [(minute / 60) * hour, height - headNow];
      if (from < top) setTop(from - 10);
      else if (from + hour > top + room) setTop(from + hour - room + 10);
    },
    /** The scroller in the window, with where its heads end, and what lies in it at a point. */
    box: () => scroller.getBoundingClientRect(),
    headEnd: () => headNow,
    /** Px from the first day of the page in front, and the minute of the day, for px from the corner of the scroller. */
    at: (x: number, y: number) => ({
      x: x + left - pageOf(calendar.from()) * width,
      minute: ((top + y - headNow) / hour) * 60,
    }),
    /** The other way round: px below the upper edge of the scroller. */
    yOf: (minute: number) => headNow + (minute / 60) * hour - top,
    shift: () => pageOf(calendar.from()) * width - left,
    dispose() {
      // A pinch led to another view. The height it had reached is not kept, so neither is the time that belonged to it.
      if (held) calendar.minute = held.opened;
      cancelStill();
      cancelFrame?.();
      across.stop();
      stretching.stop();
      swipe.drop();
      brake.dispose();
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("touchstart", onTouch);
    },
  };
};
export type HourPages = ReturnType<typeof createHourPages>;
