import {
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { Button } from "../actions/Button";
import { useUiMessages } from "../intl/messages";
import { prefersReducedMotion } from "../motion";
import { brakedScroll, GESTURE_GAP_MS, SETTLE_RADIUS, settleTarget, stopCrossing, stopIndexAt, wheelPixels } from "./calendar-day-scroll";
import {
  addDayKeys,
  DAY_MINUTES,
  type DayGroup,
  dayGroups,
  dayHeightTerms,
  dayKeyRange,
  dayMinuteAt,
  dayY,
  dayYTerms,
  markerLanes,
  termsCss,
} from "./calendar-days";
import { CalendarDayOverflow } from "./calendar-overflow";
import { EventChip, eventHref, followCalendarHref } from "./calendar-shared";
import {
  AllDayChips,
  createTimeView,
  DAY_HOUR_PX,
  DAY_PHONE_HOUR_PX,
  dayBands,
  dayGaps,
  daySummary,
  eventAccent,
  foldedEntries,
  gapAside,
  isNearNow,
  longDay,
  markerAbove,
  midnightCovered,
  nightHours,
  readDayGeometry,
  shortDay,
  soonNote,
  TimeBand,
  TimeCheck,
  TimeGap,
  TimeMarker,
  TimeMore,
  TimeOverlays,
  TimeQuickCreate,
  type TimeView,
  type TimeViewHandle,
  type TimeViewProps,
} from "./calendar-time-view";

const groupFirst = (group: DayGroup) => (group.kind === "day" ? group.key : group.keys[0]!);

/**
 * The day view with `dayHours`: the loaded days in a single scroll. Each open day keeps its heading on top while
 * in view. Runs of empty days fold into one row per week.
 */
export const CalendarDayView = (props: TimeViewProps) => {
  const view = createTimeView(props);
  const [mounted, setMounted] = createSignal(false);
  // Remember which days were opened together. A following week or a separately opened day is independent.
  const [unfolded, setUnfolded] = createSignal<ReadonlyMap<string, readonly string[]>>(new Map());
  const [topKey, setTopKey] = createSignal(untrack(view.anchorKey));
  const [hover, setHover] = createSignal<{ key: string; minute: number } | null>(null);
  /** Where today's day lies from the view, kept current while scrolling for the Today button's arrow. */
  const [todayPlace, setTodayPlace] = createSignal<"up" | "down" | "">("");
  let scroller: HTMLDivElement | undefined;
  let track: HTMLDivElement | undefined;
  const helpId = createUniqueId();

  // The server and the first render start at the shown day, so the page never flashes the days before it; once
  // mounted the earlier days join above it without moving the view.
  const keys = createMemo(() => {
    const { first, last } = view.range();
    const anchor = view.anchorKey();
    const from = mounted() || anchor < first || anchor > last ? first : anchor;
    return dayKeyRange(from, last);
  });
  // The host can echo the first visible day into the URL. Only a navigation pins a new day open.
  const pinned = createMemo<string>((previous) => {
    const key = view.anchorKey();
    return previous && key === untrack(topKey) ? previous : key;
  });
  const empty = (key: string) => {
    const omitted = props.owner.omittedByDay?.[key] ?? 0;
    return view.dayOf(key).empty && !(Number.isInteger(omitted) && omitted > 0);
  };
  const groups = createMemo(() =>
    dayGroups(
      keys(),
      empty,
      new Set([view.nowKey(), pinned(), ...unfolded().keys()]),
      view.dateConfig().firstDayOfWeek,
      (key) => view.dayOf(key).early,
    ),
  );
  const foldable = (key: string) => {
    const run = unfolded().get(key);
    if (!run) return [];
    // A live update can bring entries, including omitted ones, into a previously empty week.
    const days = run.filter((day) => unfolded().get(day) === run && loaded(day) && day !== pinned() && day !== view.nowKey() && empty(day));
    return days.includes(key) ? days : [];
  };
  let runs = 0;
  // Keep a run's identity so focus on its button survives days joining it at either end.
  const entries = createMemo<Array<{ id: string; group: DayGroup }>>((previous) => {
    const taken = new Set<string>();
    return groups().map((group) => {
      if (group.kind === "day") return { id: `d:${group.key}`, group };
      const continued = previous.find(
        ({ id, group: old }) => old.kind === "empty" && !taken.has(id) && old.keys.some((key) => group.keys.includes(key)),
      );
      const id = continued?.id ?? `e:${++runs}`;
      taken.add(id);
      return { id, group };
    });
  }, []);
  const groupIds = createMemo(() => entries().map(({ id }) => id));
  const groupsById = createMemo(() => new Map(entries().map(({ id, group }) => [id, group])));

  // Where each group starts in the scroll, measured after every change of the groups and on resize.
  let sections: HTMLElement[] = [];
  let tops: number[] = [];
  // A folded row is shorter than the wheel's braking zone. Only open days slow and settle the scroll.
  let dayStarts: number[] = [];
  const measure = () => {
    if (!track) return;
    sections = [...track.querySelectorAll<HTMLElement>(":scope > [data-calendar-group]")];
    tops = sections.map((section) => section.offsetTop);
    dayStarts = tops.filter((_, index) => !sections[index]!.hasAttribute("data-empty"));
  };
  const keysOf = (section: HTMLElement | undefined) => (section?.dataset.calendarKeys ?? "").split(",").filter(Boolean);
  const sectionOf = (key: string) => sections.find((section) => keysOf(section).includes(key));

  const unfold = (keys: readonly string[], focused = false) => {
    const next = new Map(unfolded());
    for (const key of keys) next.set(key, keys);
    setUnfolded(next);
    // The row button leaves the page. Tab should continue in the first day it opened.
    if (focused) sectionOf(keys[0]!)?.querySelector<HTMLButtonElement>(".k2b-calendar-days__title-button")?.focus({ preventScroll: true });
  };

  /** The group at the top of the view and how far into it the view is, kept across changes above it. */
  let anchor: { key: string; delta: number } | null = null;
  /** A day the host moved to before its days loaded; it goes on screen once they arrive. */
  let pendingTarget: string | null = null;
  /** The last scroll position the view read, to tell the reader's direction. */
  let lastScrollTop = 0;
  const rememberAnchor = () => {
    if (!scroller || sections.length === 0) return;
    const index = stopIndexAt(tops, scroller.scrollTop);
    const section = sections[index];
    if (section) anchor = { key: keysOf(section)[0]!, delta: scroller.scrollTop - tops[index]! };
  };
  const restoreAnchor = () => {
    if (!scroller || !anchor) return;
    const saved = anchor;
    let index = sections.findIndex((section) => keysOf(section).includes(saved.key));
    if (index < 0) index = sections.findIndex((section) => keysOf(section)[0]! >= saved.key);
    if (index < 0) return;
    const top = tops[index]! + Math.min(saved.delta, sections[index]!.offsetHeight - 1);
    if (Math.abs(scroller.scrollTop - top) > 0.5) scroller.scrollTop = top;
    lastScrollTop = scroller.scrollTop;
  };

  const fold = (key: string, button: HTMLButtonElement) => {
    const days = foldable(key);
    if (!scroller || !days.length) return;
    const focused = document.activeElement === button;
    const top = button.getBoundingClientRect().top;
    const next = new Map(unfolded());
    for (const day of days) next.delete(day);
    if (days.includes(view.selection()?.key ?? "")) view.setSelection(null);
    if (days.includes(view.touchDraft()?.key ?? "")) view.setTouchDraft(null);
    if (days.includes(hover()?.key ?? "")) setHover(null);
    glideTarget = null;
    setUnfolded(next);
    // A sticky heading can be many hours into the day. Keep its replacement in the same place.
    const row = sectionOf(key)?.querySelector<HTMLButtonElement>("[data-calendar-unfold]");
    if (!row) return;
    scroller.scrollTop += row.getBoundingClientRect().top - top;
    lastScrollTop = scroller.scrollTop;
    rememberAnchor();
    if (focused) row.focus({ preventScroll: true });
  };

  /** The scroll position of a minute of a day, or of the day's start without a minute. */
  const topFor = (key: string, minute?: number) => {
    const section = sectionOf(key);
    if (!section) return null;
    const index = sections.indexOf(section);
    const body = section.querySelector<HTMLElement>("[data-calendar-body]");
    if (minute === undefined || !body) return tops[index]!;
    const geometry = readDayGeometry(body, view.wake(), body.dataset.expanded === "true");
    return tops[index]! + body.offsetTop + dayY(geometry, minute);
  };

  // Gliding: arrows, Today, and Go to scroll smoothly; the stops and loading wait until the glide arrived.
  let glideTarget: number | null = null;
  let glideTimer = 0;
  const glide = (top: number) => {
    if (!scroller) return;
    const target = Math.round(Math.max(0, Math.min(top, scroller.scrollHeight - scroller.clientHeight)));
    glideTarget = target;
    window.clearTimeout(glideTimer);
    glideTimer = window.setTimeout(() => {
      glideTarget = null;
    }, 1600);
    // What the view keeps in place from now on is where the glide arrives, not where it started.
    const index = stopIndexAt(tops, target);
    const section = sections[index];
    if (section) anchor = { key: keysOf(section)[0]!, delta: target - tops[index]! };
    scroller.scrollTo({ top: target, behavior: prefersReducedMotion() ? "instant" : "smooth" });
  };

  /** Puts a day on screen: now in the upper third today, else an hour before its first entry, else its start. */
  const positionAt = (key: string) => {
    if (!scroller) return;
    measure();
    if (key === view.nowKey()) {
      const top = topFor(key, view.nowMinute());
      // Now in the upper third, but never showing the end of the day before above the day's own heading.
      if (top !== null) scroller.scrollTop = clearHours(key, Math.max(topFor(key) ?? 0, top - scroller.clientHeight / 3));
      lastScrollTop = scroller.scrollTop;
      return;
    }
    const model = view.dayOf(key);
    const first = Math.min(
      ...model.bands.map((band) => band.start),
      ...model.markers.map((marker) => marker.minute),
      Number.POSITIVE_INFINITY,
    );
    const start = topFor(key);
    if (start === null) return;
    const entry = Number.isFinite(first) && first > 120 ? topFor(key, first - 60) : null;
    scroller.scrollTop = entry === null ? start : clearHours(key, Math.max(start, entry - 44));
    lastScrollTop = scroller.scrollTop;
  };

  /**
   * A place where an hour's label would stand half under the day's sticky heading moves up until the label stands
   * whole below it; the day's own start is the highest it goes.
   */
  const clearHours = (key: string, top: number) => {
    const section = sectionOf(key);
    const start = topFor(key);
    const head = section?.querySelector<HTMLElement>(".k2b-calendar-days__head");
    if (!scroller || !section || start === null || !head) return top;
    const origin = scroller.getBoundingClientRect().top - scroller.scrollTop;
    const height = head.getBoundingClientRect().height;
    // the heading sticks at the view's top: below it, the day shows from `top + height` on
    const edge = top + height;
    for (const label of section.querySelectorAll<HTMLElement>(".k2b-calendar-days__hour")) {
      const box = label.getBoundingClientRect();
      if (box.height === 0) continue;
      const labelTop = box.top - origin;
      if (labelTop < edge - 0.5 && box.bottom - origin > edge + 0.5) return Math.max(start, labelTop - height - 2);
    }
    return top;
  };

  // Input: the wheel brakes at day starts; a resting scroll glides onto a near one.
  let lastInput: "wheel" | "touch" | "other" = "other";
  let fingers = 0;
  let settling = false;
  let restTimer = 0;
  let frame = 0;
  let ready = false;
  let carry = 0;
  let lastWheel = 0;
  const settle = () => {
    if (!scroller || fingers > 0 || settling || glideTarget !== null || view.dragging()) return;
    const target = settleTarget(dayStarts, scroller.scrollTop, lastInput === "touch" ? SETTLE_RADIUS.touch : SETTLE_RADIUS.wheel);
    if (target === undefined) return;
    settling = true;
    scroller.scrollTo({ top: target, behavior: prefersReducedMotion() ? "instant" : "smooth" });
    window.setTimeout(() => {
      settling = false;
    }, 450);
  };
  const onWheel = (event: WheelEvent) => {
    if (!scroller || event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || view.dragging()) return;
    const delta = wheelPixels(event.deltaY, event.deltaMode, scroller.clientHeight);
    const top = scroller.scrollTop;
    const max = scroller.scrollHeight - scroller.clientHeight;
    // At the ends the wheel asks for more days instead.
    if ((delta > 0 && top >= max - 1) || (delta < 0 && top <= 1)) {
      void (delta > 0 ? later : earlier).load();
      return;
    }
    if (event.timeStamp - lastWheel > GESTURE_GAP_MS) carry = 0;
    // A gesture that goes on takes over from a glide onto a day start; the view settles again once it rests.
    settling = false;
    lastWheel = event.timeStamp;
    const next = brakedScroll(dayStarts, top + carry, delta);
    lastInput = "wheel";
    if (next === undefined) {
      carry = 0;
      return;
    }
    event.preventDefault();
    glideTarget = null;
    const bounded = Math.max(0, Math.min(max, next));
    scroller.scrollTop = bounded;
    // Steps too small for a pixel add up instead of vanishing.
    carry = bounded - scroller.scrollTop;
  };

  // Scroll and the button share one request per edge. A short list may have no scroll events at all.
  const ui = useUiMessages();
  const createEnd = (edge: "earlier" | "later") => {
    const earlier = edge === "earlier";
    const loader = () => (earlier ? props.owner.onLoadEarlier : props.owner.onLoadLater);
    const boundary = () => (earlier ? view.range().first : view.range().last);
    const [request, setRequest] = createSignal<{ key: string; state: "loading" | "stopped" | "failed" }>();
    const state = () => (request()?.key === boundary() ? request()?.state : undefined);
    const adjacent = () => addDayKeys(boundary(), earlier ? -1 : 1);
    const canOpen = () => state() === "stopped" && (props.owner.getDateHref || props.owner.onDateChange);
    const load = async (button?: HTMLButtonElement) => {
      const read = loader();
      if (!ready || !read || view.dragging() || state() === "loading" || (!button && state())) return;
      // Like the month view, use host navigation when a bounded range cannot grow further.
      if (canOpen()) {
        const date = view.parseKey(adjacent());
        const href = props.owner.getDateHref?.(date, "day");
        if (href) followCalendarHref(props.owner, href);
        else props.owner.onDateChange?.(date, "day");
        return;
      }
      if (earlier && glideTarget !== null && !button) return;
      const key = boundary();
      const pending = { key, state: "loading" } as const;
      setRequest(pending);
      try {
        await read();
        if (request() !== pending) return;
        setRequest(boundary() === key ? { key, state: "stopped" } : undefined);
        // Keep keyboard focus in sight after an explicit load. This movement must not request the next week.
        if (button && document.activeElement === button && scroller && boundary() !== key) {
          scroller.scrollTop = earlier ? 0 : scroller.scrollHeight;
          lastScrollTop = scroller.scrollTop;
          rememberAnchor();
        }
      } catch {
        if (request() === pending) setRequest({ key, state: "failed" });
      }
    };
    const label = () => {
      if (state() === "loading") return ui().loading;
      if (canOpen()) return view.messages().openDate({ label: longDay(view, adjacent()) });
      if (state()) return ui().retry;
      const day = shortDay(view, boundary(), true);
      return earlier ? view.messages().calendarLoadEarlier({ day }) : view.messages().calendarLoadLater({ day });
    };
    const control = () => (
      <Show when={loader() && (!earlier || mounted())}>
        <div class="k2b-calendar-days__more" aria-live="polite">
          <Button
            size="sm"
            variant="subtle"
            aria-disabled={state() === "loading" || undefined}
            onClick={(event) => void load(event.currentTarget)}
          >
            <i class={earlier ? "ti ti-chevron-up" : "ti ti-chevron-down"} aria-hidden="true" />
            {label()}
          </Button>
        </div>
      </Show>
    );
    return { load, control };
  };
  const earlier = createEnd("earlier");
  const later = createEnd("later");

  let reportTimer = 0;
  let reported = "";
  /** Tells the host the days the reader sees once they changed, after the scroll calmed down. */
  const reportVisible = () => {
    const { first, last } = untrack(visibleKeys);
    if (`${first}/${last}` === reported) return;
    reported = `${first}/${last}`;
    window.clearTimeout(reportTimer);
    reportTimer = window.setTimeout(
      () => props.owner.onVisibleDateChange?.(view.parseKey(first), view.parseKey(last), view.parseKey(first)),
      250,
    );
  };
  const updateChrome = () => {
    if (!scroller) return;
    const top = scroller.scrollTop;
    const index = stopIndexAt(tops, top);
    const key = keysOf(sections[index])[0];
    if (key && key !== untrack(topKey)) setTopKey(key);
    reportVisible();
    for (const [position, section] of sections.entries()) {
      if (section.hasAttribute("data-empty")) continue;
      const head = section.firstElementChild as HTMLElement | null;
      if (!head) continue;
      const crossing = position > 0 ? stopCrossing(tops[position]!, top) : 0;
      if (crossing > 0) head.style.setProperty("--k2b-calendar-cross", String(crossing));
      else if (head.style.getPropertyValue("--k2b-calendar-cross")) head.style.removeProperty("--k2b-calendar-cross");
    }
    setTodayPlace(placeOfToday());
    // Only the reader's own scrolling asks for more: days that came in above push the view down, and runs of empty
    // days are short, so asking whenever the view is near an end would load one empty week after the other.
    const direction = Math.sign(top - lastScrollTop);
    lastScrollTop = top;
    // Tabbing through the last few empty weeks must reach the end button instead of adding another tab stop each time.
    if (!tabbing() && (!settling || atEnd(scroller))) {
      if (direction > 0 && top + scroller.clientHeight > scroller.scrollHeight - 2 * scroller.clientHeight) void later.load();
      else if (direction < 0 && top < scroller.clientHeight) void earlier.load();
    }
    rememberAnchor();
  };
  const atEnd = (element: HTMLElement) => element.scrollTop <= 1 || element.scrollTop + element.clientHeight >= element.scrollHeight - 1;
  const onScroll = () => {
    if (!scroller) return;
    if (glideTarget !== null && Math.abs(scroller.scrollTop - glideTarget) < 2) glideTarget = null;
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        updateChrome();
      });
    window.clearTimeout(restTimer);
    // A scroll that reached an end is already at rest. New rows must not turn it into a glide to another week.
    if (!atEnd(scroller)) restTimer = window.setTimeout(settle, lastInput === "touch" ? 90 : 160);
  };

  onMount(() => {
    setMounted(true);
    queueMicrotask(() => {
      positionAt(view.anchorKey());
      rememberAnchor();
      ready = true;
      updateChrome();
    });
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(() => {
            measure();
            // A glide owns the scroll until it arrives; putting the view back meanwhile would stop it.
            if (glideTarget === null) restoreAnchor();
          });
    if (track) observer?.observe(track);
    onCleanup(() => {
      observer?.disconnect();
      window.clearTimeout(restTimer);
      window.clearTimeout(reportTimer);
      window.clearTimeout(glideTimer);
      if (frame) cancelAnimationFrame(frame);
    });
  });
  // Before new days or an unfolded run change the page, note where the reader is from the page as it stands: the
  // place remembered in the last frame can be a scroll behind on a busy page. A computation runs before any render
  // effect touches the page.
  createComputed(
    on(
      () => [groupIds(), view.days()] as const,
      () => {
        if (!untrack(mounted)) return;
        measure();
        rememberAnchor();
      },
      { defer: true },
    ),
  );
  // New days above or below, a folded night, or an unfolded run: keep what the reader looks at in place.
  createEffect(
    on(
      () => [groupIds(), view.days()] as const,
      () => {
        if (!untrack(mounted)) return;
        measure();
        if (pendingTarget && loaded(pendingTarget)) {
          positionAt(pendingTarget);
          pendingTarget = null;
          rememberAnchor();
        } else restoreAnchor();
        updateChrome();
      },
      { defer: true },
    ),
  );
  // Another date from the host puts that day on screen.
  createEffect(
    on(
      view.anchorKey,
      (key) => {
        if (!untrack(mounted)) return;
        pendingTarget = loaded(key) ? null : key;
        if (pendingTarget) return;
        if (key === untrack(visibleKeys).first) {
          rememberAnchor();
          return;
        }
        queueMicrotask(() => {
          positionAt(key);
          rememberAnchor();
          updateChrome();
        });
      },
      { defer: true },
    ),
  );

  /** Whether today's day is above, below, or in the view. */
  const placeOfToday = (): "up" | "down" | "" => {
    const key = view.nowKey();
    if (!scroller) return "";
    const section = sectionOf(key);
    if (!section) return key < untrack(topKey) ? "up" : "down";
    const index = sections.indexOf(section);
    const top = scroller.scrollTop;
    if (tops[index]! + section.offsetHeight < top) return "up";
    if (tops[index]! > top + scroller.clientHeight) return "down";
    return "";
  };
  const visibleKeys = () => {
    const first = topKey();
    if (!scroller || sections.length === 0) return { first, last: first };
    const bottom = scroller.scrollTop + scroller.clientHeight;
    const index = stopIndexAt(tops, bottom - 1);
    const keysAtBottom = keysOf(sections[index]);
    return { first, last: keysAtBottom[keysAtBottom.length - 1] ?? first };
  };
  const loaded = (key: string) => key >= view.range().first && key <= view.range().last;
  const goTo = (key: string) => {
    if (!loaded(key) || !scroller) return false;
    // A day inside a run of empty days opens on its own, so the view goes to that day and not to the run.
    if (untrack(groups).some((group) => group.kind === "empty" && group.keys.includes(key))) unfold([key]);
    measure();
    const top = topFor(key);
    if (top === null) return false;
    glide(top);
    return true;
  };
  const handle: TimeViewHandle = {
    visibleKeys,
    step: (direction) => {
      if (!scroller) return false;
      measure();
      const top = scroller.scrollTop;
      const index = stopIndexAt(tops, top);
      const target = direction > 0 ? tops[index + 1] : top - tops[index]! > 8 ? tops[index] : tops[index - 1];
      if (target === undefined) return false;
      glide(target);
      return true;
    },
    goTo,
    today: () => {
      const key = view.nowKey();
      if (!loaded(key) || !scroller) return false;
      measure();
      const top = topFor(key, view.nowMinute());
      if (top === null) return false;
      glide(Math.max(topFor(key) ?? 0, top - scroller.clientHeight / 3));
      return true;
    },
    todayDirection: () => {
      const key = view.nowKey();
      const { first, last } = view.range();
      if (key < first) return "up";
      if (key > last) return "down";
      return todayPlace();
    },
    controller: {
      quickCreate: (create) => {
        const target = view.createTarget(visibleKeys());
        const body = scroller?.querySelector<HTMLElement>(`[data-calendar-body="${target.key}"]`);
        view.openQuickCreate(
          target.key,
          target.start,
          target.end,
          anchorFor(target.key, target.start, target.end) ?? body ?? scroller!,
          create,
        );
      },
      createTarget: () => {
        const target = view.createTarget(visibleKeys());
        return view.rangeOfSelection(target);
      },
      dragIn: (event, item, onDrop) => view.dragIn(event, item, onDrop, scroller),
    },
  };
  /** The place of a slot on screen for the quick create, when it is in view. */
  const anchorFor = (key: string, start: number, end: number): DOMRect | null => {
    const body = scroller?.querySelector<HTMLElement>(`[data-calendar-body="${key}"]`);
    if (!body || !scroller) return null;
    const rect = body.getBoundingClientRect();
    const bounds = scroller.getBoundingClientRect();
    const geometry = readDayGeometry(body, view.wake(), body.dataset.expanded === "true");
    const top = rect.top + dayY(geometry, start);
    const bottom = rect.top + dayY(geometry, end);
    if (bottom < bounds.top + 40 || top > bounds.bottom - 20) return null;
    const left = rect.left + 56;
    const clampedTop = Math.max(bounds.top, top);
    return new DOMRect(left, clampedTop, Math.min(rect.right - left, 320), Math.max(8, Math.min(bottom, bounds.bottom) - clampedTop));
  };
  onMount(() => props.register(handle));
  onCleanup(() => props.register(null));

  /** Tab into the stream lands on the first stop on screen, not on the first loaded day weeks above. */
  let tabbedAt = -1e9;
  const tabbing = () => performance.now() - tabbedAt <= 400;
  onMount(() => {
    const note = (event: KeyboardEvent) => {
      if (event.key === "Tab") {
        tabbedAt = performance.now();
        if (scroller) restingTop = scroller.scrollTop;
      }
    };
    window.addEventListener("keydown", note, true);
    onCleanup(() => window.removeEventListener("keydown", note, true));
  });
  let restingTop = 0;
  const onFocusIn = (event: FocusEvent) => {
    if (!scroller) return;
    const from = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (!tabbing() || (from && scroller.contains(from))) {
      restingTop = scroller.scrollTop;
      return;
    }
    // Undo the scroll to the focused stop, which some engines make before this runs and some after; a stop on screen
    // keeps the focus.
    if (Math.abs(scroller.scrollTop - restingTop) >= 1) scroller.scrollTop = restingTop;
    const bounds = scroller.getBoundingClientRect();
    const visible = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rect.height > 0 && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
    };
    if (event.target instanceof Element && visible(event.target)) return;
    const stops = [...scroller.querySelectorAll<HTMLElement>("a[href],button:not([tabindex='-1'])")].filter(visible);
    const back = Boolean(from && scroller.compareDocumentPosition(from) & Node.DOCUMENT_POSITION_FOLLOWING);
    (back ? stops[stops.length - 1] : stops[0])?.focus({ preventScroll: true });
  };

  return (
    <div
      class="k2b-calendar-days"
      data-view="day"
      data-dragging={view.dragging() || undefined}
      data-copying={view.copying() ? "" : undefined}
    >
      <div
        ref={scroller}
        class="k2b-calendar-days__scroll k2b-detail-trail"
        tabIndex={-1}
        aria-describedby={helpId}
        onScroll={onScroll}
        onWheel={onWheel}
        onTouchStart={(event) => {
          fingers = event.touches.length;
          lastInput = "touch";
          glideTarget = null;
        }}
        onTouchEnd={(event) => {
          fingers = event.touches.length;
        }}
        onTouchCancel={(event) => {
          fingers = event.touches.length;
        }}
        onFocusIn={onFocusIn}
      >
        <div ref={track} class="k2b-calendar-days__track">
          {earlier.control()}
          <For each={groupIds()}>
            {(id) => {
              const group = () => groupsById().get(id);
              return (
                <Show when={group()}>
                  {(current) =>
                    current().kind === "day" ? (
                      <DaySection
                        view={view}
                        dayKey={groupFirst(current())}
                        foldCount={foldable(groupFirst(current())).length}
                        onFold={fold}
                        hover={hover}
                        setHover={setHover}
                        scroller={() => scroller}
                      />
                    ) : (
                      <EmptyRun view={view} keys={(current() as Extract<DayGroup, { kind: "empty" }>).keys} onUnfold={unfold} />
                    )
                  }
                </Show>
              );
            }}
          </For>
          {later.control()}
        </div>
      </div>
      <p class="k2b-calendar-sr" id={helpId}>
        {view.messages().calendarDayKeyboardHelp}
        <Show when={props.owner.onEventDrop}> {view.messages().calendarMoveKeyboardHelp}</Show>
        <Show when={props.owner.onEventResize}> {view.messages().calendarResizeKeyboardHelp}</Show>
      </p>
      <TimeQuickCreate view={view} />
    </div>
  );
};

const DaySection = (props: {
  view: TimeView;
  dayKey: string;
  foldCount: number;
  onFold: (key: string, button: HTMLButtonElement) => void;
  hover: () => { key: string; minute: number } | null;
  setHover: (value: { key: string; minute: number } | null) => void;
  scroller: () => HTMLElement | undefined;
}) => {
  const view = props.view;
  const model = createMemo(() => view.dayOf(props.dayKey));
  const expanded = () => view.nightOpen(props.dayKey, model());
  const headingId = createUniqueId();
  const badge = () => view.props.owner.dayBadges?.[props.dayKey];
  const today = () => props.dayKey === view.calendarToday();
  const selectedDay = () => {
    const current = view.selection();
    return Boolean(current && current.key === props.dayKey && current.start === undefined);
  };
  const selectionHint = () => {
    if (selectedDay()) return view.messages().calendarClearSelection;
    return view.canCreate() ? view.messages().calendarSelectForCreate : view.messages().calendarSelectDay;
  };
  const soon = () => soonNote(view, props.dayKey);
  const wake = () => view.wake();
  const nowMinute = () => (props.dayKey === view.nowKey() ? view.nowMinute() : null);
  const bands = createMemo(() => dayBands(view, props.dayKey, expanded(), DAY_PHONE_HOUR_PX));
  const gaps = createMemo(() => dayGaps(view, props.dayKey));
  const markers = () => model().markers.filter((marker) => marker.minute < (expanded() ? DAY_MINUTES : wake()));
  /** Deadlines whose pills would cover each other share the width; keyed by marker, so rows keep their elements. */
  const lanes = createMemo(() => new Map(markerLanes(markers(), wake()).map((entry) => [entry.item, entry])));
  const folded = () => (expanded() ? [] : foldedEntries(view, props.dayKey));
  const nightLabel = () =>
    view.messages().calendarNight({ from: shortDay(view, props.dayKey), to: shortDay(view, addDayKeys(props.dayKey, 1)) });
  const foldLabel = () =>
    view.messages().calendarNightHours({
      from: view.clock(wake()).slice(0, 2),
      to: view.clock(DAY_MINUTES).slice(0, 2),
    });

  // Gaps, bands, and markers in one time order, so Tab runs through the day as it reads. Unchanged rows keep their
  // elements and focus when the clock updates the gaps.
  const timeline = createMemo<
    Array<
      | { at: number; kind: "gap"; gap: ReturnType<typeof gaps>[number] }
      | { at: number; kind: "band"; band: ReturnType<typeof bands>["shown"][number] }
      | { at: number; kind: "more"; more: ReturnType<typeof bands>["more"][number] }
      | { at: number; kind: "marker"; marker: ReturnType<typeof markers>[number] }
    >
  >(
    (previous) =>
      [
        ...gaps().map(
          (gap) =>
            previous.find(
              (row) => row.kind === "gap" && row.gap.start === gap.start && row.gap.end === gap.end && row.gap.past === gap.past,
            ) ?? { at: gap.start, kind: "gap" as const, gap },
        ),
        ...bands().shown.map(
          (band) =>
            previous.find((row) => row.kind === "band" && row.band === band) ?? {
              at: Math.max(0, band.start),
              kind: "band" as const,
              band,
            },
        ),
        ...bands().more.map(
          (more) => previous.find((row) => row.kind === "more" && row.more === more) ?? { at: more.minute, kind: "more" as const, more },
        ),
        ...markers().map(
          (marker) =>
            previous.find((row) => row.kind === "marker" && row.marker === marker) ?? {
              at: marker.minute,
              kind: "marker" as const,
              marker,
            },
        ),
      ].sort((left, right) => left.at - right.at),
    [],
  );

  const isEmptyTarget = (target: EventTarget | null) =>
    target instanceof Element &&
    !target.closest("a,button,[data-calendar-event],.k2b-calendar-band,.k2b-calendar-marker,.k2b-calendar-draft,.k2b-calendar-fold");
  const minuteAt = (element: HTMLElement, clientY: number) => {
    const geometry = readDayGeometry(element, wake(), expanded());
    const rect = element.getBoundingClientRect();
    return Math.max(0, Math.min((expanded() ? DAY_MINUTES : wake()) - 15, dayMinuteAt(geometry, clientY - rect.top)));
  };
  let lastPointer = "mouse";

  return (
    <section
      class="k2b-calendar-days__day"
      data-calendar-group=""
      data-calendar-keys={props.dayKey}
      aria-labelledby={headingId}
      data-today={today() ? "true" : undefined}
      data-past={props.dayKey < view.nowKey() ? "true" : undefined}
      data-selected={selectedDay() ? "true" : undefined}
    >
      <header class="k2b-calendar-days__head">
        <Dynamic component={`h${view.props.owner.headingLevel ?? 2}` as const} class="k2b-calendar-days__title" id={headingId}>
          <button
            type="button"
            class="k2b-calendar-days__title-button"
            aria-pressed={selectedDay() ? "true" : "false"}
            title={selectionHint()}
            aria-description={selectionHint()}
            onClick={() => {
              view.setTouchDraft(null);
              view.setSelection(selectedDay() ? null : { key: props.dayKey });
            }}
          >
            <Show when={today()}>
              <span class="k2b-calendar-days__today">{view.props.labels.today}</span>
            </Show>
            <span class="k2b-calendar-days__long">{longDay(view, props.dayKey)}</span>
            <span class="k2b-calendar-days__short">{shortDay(view, props.dayKey, true)}</span>
          </button>
        </Dynamic>
        <span class="k2b-calendar-days__note" data-cheer={view.cheered() === props.dayKey ? "true" : undefined}>
          <span class="k2b-calendar-days__soon">
            <Show when={selectedDay()}>
              <i class="ti ti-check" aria-hidden="true" />
              <span>{view.messages().calendarDaySelected}</span>
            </Show>
            <Show when={soon()}>
              <i class="ti ti-clock" aria-hidden="true" />
              <span>{soon()}</span>
            </Show>
          </span>
          {/* Screen readers hear it as an announcement; this only marks the moment. */}
          <span class="k2b-calendar-days__cheer" aria-hidden="true">
            <i class="ti ti-confetti" aria-hidden="true" />
            {view.messages().calendarAllDone}
          </span>
        </span>
        <Show when={badge()}>
          {(current) => (
            <span class="k2b-calendar-days__badge">
              <Show when={current().icon}>{(icon) => <i class={`ti ti-${icon()}`} aria-hidden="true" />}</Show>
              {current().label}
            </span>
          )}
        </Show>
        <CalendarDayOverflow
          owner={view.props.owner}
          dayKey={props.dayKey}
          events={[
            ...new Set([
              ...model().bands.map((band) => band.item),
              ...model().markers.map((marker) => marker.item),
              ...model().spans.map((span) => span.item),
            ]),
          ]}
        />
        <Show when={props.foldCount > 0} fallback={<span class="k2b-calendar-days__summary">{daySummary(view, props.dayKey)}</span>}>
          <button
            type="button"
            class="k2b-calendar-days__collapse"
            aria-expanded="true"
            aria-label={view.messages().calendarFoldDays({ count: props.foldCount })}
            onClick={(event) => props.onFold(props.dayKey, event.currentTarget)}
          >
            <span class="k2b-calendar-days__summary">{view.messages().calendarFoldDays({ count: props.foldCount })}</span>
            <i class="ti ti-chevron-up" aria-hidden="true" />
          </button>
        </Show>
      </header>
      {/* Always one line, also while empty, so an all-day entry that arrives later moves nothing in the common case;
          more entries still add lines. */}
      <div
        class="k2b-calendar-days__all-day"
        role="group"
        aria-label={view.messages().calendarAllDayAndDue}
        aria-hidden={model().spans.length === 0 ? "true" : undefined}
        data-drop={(() => {
          const drop = view.allDayDrop();
          return drop && drop.first <= props.dayKey && props.dayKey <= drop.last ? "" : undefined;
        })()}
      >
        <AllDayChips view={view} dayKey={props.dayKey} spans={model().spans} />
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: free time is reached through its gap buttons; the pointer adds drawing and slots. */}
      <div
        ref={(element) => view.registerBody(props.dayKey, element, expanded)}
        class="k2b-calendar-days__body"
        data-calendar-body={props.dayKey}
        data-expanded={expanded() ? "true" : "false"}
        style={{ height: termsCss(dayHeightTerms(wake(), expanded())) }}
        onPointerDown={(event) => {
          lastPointer = event.pointerType;
          if (event.button !== 0 || !isEmptyTarget(event.target)) return;
          view.startDraw(event, props.dayKey, props.scroller());
        }}
        // Some engines send a tap as touch events only; a tap is a tap either way.
        onTouchStart={() => {
          lastPointer = "touch";
        }}
        // Listening on the timeline itself, not through delegation, makes it a tap target on iOS.
        on:click={(event) => {
          if (!isEmptyTarget(event.target) || !view.canCreate()) return;
          const minute = Math.floor(minuteAt(event.currentTarget, event.clientY) / 30) * 30;
          const end = Math.min(minute + 60, expanded() ? DAY_MINUTES : wake());
          if (lastPointer === "mouse") {
            view.setTouchDraft(null);
            view.setSelection({ key: props.dayKey, start: minute, end });
            return;
          }
          view.setTouchDraft({ key: props.dayKey, start: minute, end });
          view.setSelection({ key: props.dayKey, start: minute, end });
        }}
        onDblClick={(event) => {
          if (!isEmptyTarget(event.target) || lastPointer !== "mouse") return;
          const minute = Math.floor(minuteAt(event.currentTarget, event.clientY) / 30) * 30;
          view.openQuickCreate(props.dayKey, minute, Math.min(minute + 60, expanded() ? DAY_MINUTES : wake()), event.currentTarget);
        }}
        onPointerMove={(event) => {
          if (event.pointerType !== "mouse" || view.dragging() || !isEmptyTarget(event.target)) {
            if (props.hover()?.key === props.dayKey) props.setHover(null);
            return;
          }
          const minute = Math.floor(minuteAt(event.currentTarget, event.clientY) / 15) * 15;
          props.setHover({ key: props.dayKey, minute });
        }}
        onPointerLeave={() => {
          if (props.hover()?.key === props.dayKey) props.setHover(null);
        }}
      >
        <For each={Array.from({ length: wake() / 60 + 1 }, (_, index) => index * 60)}>
          {(minute) => (
            <>
              <span class="k2b-calendar-days__line" style={{ top: termsCss(dayYTerms(wake(), expanded(), minute)) }} aria-hidden="true" />
              <span
                class="k2b-calendar-days__hour"
                data-near-now={isNearNow(view, props.dayKey, minute) ? "true" : undefined}
                style={{ top: termsCss(dayYTerms(wake(), expanded(), minute)) }}
                aria-hidden="true"
              >
                {view.clock(minute)}
              </span>
            </>
          )}
        </For>
        <Show
          when={expanded()}
          fallback={
            <div class="k2b-calendar-fold" style={{ top: `calc(${termsCss(dayYTerms(wake(), false, wake()))} + 3px)` }}>
              <button
                type="button"
                class="k2b-calendar-fold__toggle"
                aria-expanded="false"
                aria-label={view.messages().calendarOpenNight}
                onClick={() => view.setNight(props.dayKey, true)}
              >
                <i class="ti ti-moon" aria-hidden="true" />
                <span>{foldLabel()}</span>
                <i class="ti ti-chevron-down" aria-hidden="true" />
              </button>
              <Show when={folded().length > 0}>
                <ul class="k2b-calendar-fold__chips">
                  <For each={folded()}>
                    {(entry) => {
                      const checked = () => view.checkedOf(entry.event);
                      return (
                        <li
                          data-checkbox={checked() !== undefined ? "true" : undefined}
                          data-checked={checked() ? "true" : undefined}
                          style={{ "--k2b-calendar-accent": eventAccent(entry.event) }}
                        >
                          <Show when={checked() !== undefined}>
                            <TimeCheck view={view} event={entry.event} />
                          </Show>
                          <EventChip
                            event={view.normalized(entry.event, props.dayKey)}
                            owner={view.props.owner}
                            href={eventHref(view.props.owner, entry.event)}
                            compact
                            timeline
                            leadingTime={entry.time}
                            checkbox={checked() !== undefined}
                            onCheck={view.checkOf(entry.event)}
                          />
                        </li>
                      );
                    }}
                  </For>
                </ul>
              </Show>
            </div>
          }
        >
          <span
            class="k2b-calendar-night"
            style={{ top: termsCss(dayYTerms(wake(), true, wake())), height: termsCss(dayHeightTermsNight(wake())) }}
            aria-hidden="true"
          />
          <button
            type="button"
            class="k2b-calendar-night__bar"
            aria-expanded="true"
            style={{ top: termsCss(dayYTerms(wake(), true, wake())) }}
            onClick={() => view.setNight(props.dayKey, false)}
          >
            <i class="ti ti-moon" aria-hidden="true" />
            <span>{nightLabel()}</span>
            <span class="k2b-calendar-night__action">
              {view.messages().calendarFoldNight}
              <i class="ti ti-chevron-up" aria-hidden="true" />
            </span>
          </button>
          <For each={nightHours(wake())}>
            {(minute) => (
              <>
                <span
                  class="k2b-calendar-days__line"
                  data-midnight={view.clock(minute) === "00:00" ? "true" : undefined}
                  style={{ top: termsCss(dayYTerms(wake(), true, minute)) }}
                  aria-hidden="true"
                />
                <span
                  class="k2b-calendar-days__hour"
                  data-night="true"
                  style={{ top: termsCss(dayYTerms(wake(), true, minute)) }}
                  aria-hidden="true"
                >
                  {view.clock(minute)}
                </span>
                <Show when={view.clock(minute) === "00:00" && !midnightCovered(model(), minute)}>
                  <span class="k2b-calendar-days__midnight" style={{ top: termsCss(dayYTerms(wake(), true, minute)) }} aria-hidden="true">
                    {shortDay(view, addDayKeys(props.dayKey, 1), true)}
                  </span>
                </Show>
              </>
            )}
          </For>
        </Show>
        <For each={timeline()}>
          {(entry) =>
            entry.kind === "gap" ? (
              <TimeGap view={view} gap={entry.gap} dayKey={props.dayKey} expanded={expanded()} aside={gapAside(model(), entry.gap)} />
            ) : entry.kind === "band" ? (
              <TimeBand
                view={view}
                band={entry.band}
                dayKey={props.dayKey}
                expanded={expanded()}
                showLocation
                hourPx={DAY_HOUR_PX}
                phoneHourPx={DAY_PHONE_HOUR_PX}
                scroller={props.scroller}
              />
            ) : entry.kind === "more" ? (
              <TimeMore view={view} more={entry.more} dayKey={props.dayKey} expanded={expanded()} />
            ) : (
              <TimeMarker
                view={view}
                event={entry.marker.item}
                minute={entry.marker.minute}
                dayKey={props.dayKey}
                expanded={expanded()}
                above={markerAbove(model(), entry.marker.minute)}
                lane={lanes().get(entry.marker)?.lane ?? 0}
                lanes={lanes().get(entry.marker)?.lanes ?? 1}
                showTime
                scroller={props.scroller}
              />
            )
          }
        </For>
        <TimeOverlays view={view} dayKey={props.dayKey} expanded={expanded()} hourPx={DAY_HOUR_PX} phoneHourPx={DAY_PHONE_HOUR_PX} />
        <Show when={props.hover()?.key === props.dayKey && props.hover()}>
          {(current) => (
            <span class="k2b-calendar-hover" style={{ top: termsCss(dayYTerms(wake(), expanded(), current().minute)) }} aria-hidden="true">
              {view.clock(current().minute)}
            </span>
          )}
        </Show>
        <Show when={nowMinute() !== null && nowMinute()! >= 0 && nowMinute()! < (expanded() ? DAY_MINUTES : wake())}>
          <div class="k2b-calendar-now" style={{ top: termsCss(dayYTerms(wake(), expanded(), nowMinute()!)) }} aria-hidden="true">
            <span class="k2b-calendar-now__time">{view.clock(nowMinute()!)}</span>
          </div>
        </Show>
      </div>
    </section>
  );
};

const dayHeightTermsNight = (wake: number) => {
  const total = dayHeightTerms(wake, true);
  return [0, total[1], total[2], 0] as const;
};

const EmptyRun = (props: { view: TimeView; keys: string[]; onUnfold: (keys: readonly string[], focused: boolean) => void }) => {
  const view = props.view;
  const headingId = createUniqueId();
  const first = () => props.keys[0]!;
  const last = () => props.keys[props.keys.length - 1]!;
  const range = () => {
    const crossesMonth = first().slice(0, 7) !== last().slice(0, 7);
    return `${shortDay(view, first(), crossesMonth)} – ${shortDay(view, last(), true)}`;
  };
  return (
    <section
      class="k2b-calendar-days__day"
      data-calendar-group=""
      data-calendar-keys={props.keys.join(",")}
      data-empty="true"
      data-past={last() < view.nowKey() ? "true" : undefined}
      aria-labelledby={headingId}
    >
      <Dynamic component={`h${view.props.owner.headingLevel ?? 2}` as const} class="k2b-calendar-days__title" id={headingId}>
        <button
          type="button"
          class="k2b-calendar-days__empty"
          data-calendar-unfold=""
          aria-expanded="false"
          onClick={(event) => props.onUnfold(props.keys, document.activeElement === event.currentTarget)}
        >
          <span class="k2b-calendar-days__run">
            <Show when={props.keys.length === 1} fallback={range()}>
              <span class="k2b-calendar-days__long">{longDay(view, first())}</span>
              <span class="k2b-calendar-days__short">{shortDay(view, first(), true)}</span>
            </Show>
          </span>
          <Show when={props.keys.length > 1}>
            <span class="k2b-calendar-days__summary">{view.messages().calendarDayCount({ count: props.keys.length })}</span>
          </Show>
          <span class="k2b-calendar-days__badges">
            <For each={props.keys.filter((key) => view.props.owner.dayBadges?.[key])}>
              {(key) => {
                const badge = view.props.owner.dayBadges![key]!;
                return (
                  <span class="k2b-calendar-days__badge" data-run="true">
                    <Show when={props.keys.length > 1}>
                      <span class="k2b-calendar-days__badge-day">{shortDay(view, key).split(/[\s,.]/)[0]}</span>
                    </Show>
                    <Show when={badge.icon}>{(icon) => <i class={`ti ti-${icon()}`} aria-hidden="true" />}</Show>
                    {badge.label}
                  </span>
                );
              }}
            </For>
          </span>
          {/* The night above can reach into this date; the line then speaks of the day's own hours. */}
          <span class="k2b-calendar-days__empty-status">
            {view.dayOf(first()).early
              ? view.messages().calendarNothingPlannedFrom({ time: view.clock(0) })
              : view.messages().calendarNothingPlannedShort}
          </span>
          <i class="ti ti-chevron-down" aria-hidden="true" />
          <span class="k2b-calendar-sr">{view.messages().calendarUnfoldDays({ count: props.keys.length })}</span>
        </button>
      </Dynamic>
    </section>
  );
};
