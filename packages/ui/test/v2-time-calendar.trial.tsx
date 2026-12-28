import { createEffect, createMemo, For, on, onCleanup, onMount } from "solid-js";
import type { Calendar } from "../src/v2/time-calendar/calendar";
import { DAY_MINUTES, type Day, dayOfKey, firstOfMonth, keyOfDay, monthOfDay } from "../src/v2/time-calendar/days";
import { createGlide, GLIDE, isStill } from "../src/v2/time-calendar/glide";
import { bandSize, leastHourHeight, MOST_HOUR_HEIGHT, restingTop, topWeekFor, wholeHour, wholeRow } from "../src/v2/time-calendar/measures";
import type { ViewName } from "../src/v2/time-calendar/steps";
import { createSwipe } from "../src/v2/time-calendar/swipe";
import type { ViewEntry, ViewProps } from "../src/v2/time-calendar/view";

/**
 * Views that draw nothing but days, to test the frame, the state and the gestures in a browser before and apart from the
 * real ones. Their elements say in `data-*` where they stand.
 */

/** Pages side by side (day, week) or one below the other (year), moved by their own code. */
const Pages = (props: ViewProps) => {
  const { calendar } = props;
  const year = calendar.view() === "year";
  const count = 61;
  const middle = 30;
  const base = calendar.from();
  const length = calendar.step() === "day" ? 1 : 7;
  const first = (page: number): Day => (year ? firstOfMonth(monthOfDay(base) + 12 * (page - middle)) : base + length * (page - middle));
  const pageOf = (day: Day) => middle + (year ? (monthOfDay(day) - monthOfDay(base)) / 12 : (day - base) / length);
  let root!: HTMLDivElement;
  onMount(() => {
    const glide = createGlide(calendar.clock, isStill);
    const size = () => (year ? root.clientHeight : root.clientWidth);
    const position = () => (year ? root.scrollTop : root.scrollLeft);
    const move = (to: number) => {
      if (year) root.scrollTop = to;
      else root.scrollLeft = to;
    };
    const place = () => move(pageOf(calendar.from()) * size());
    const turnTo = (page: number) => {
      const [from, to] = [position(), page * size()];
      root.dataset.gliding = "";
      glide.run(
        GLIDE.page,
        (share) => move(from + (to - from) * share),
        () => {
          delete root.dataset.gliding;
          calendar.arrive(first(page), true);
        },
      );
    };
    const swipe = createSwipe(calendar.clock, {
      size,
      position,
      move,
      page: () => pageOf(calendar.from()),
      take: () => {
        glide.stop();
        calendar.take();
      },
      turnTo(page) {
        calendar.arrive(first(page));
        turnTo(page);
      },
    });
    let hourHeight = calendar.hourHeight();
    let zoomed = 1;
    let held = { minute: 0, y: 0 };
    const draw = () => {
      root.dataset.size = String(year ? zoomed : hourHeight);
      root.dataset.minute = String(Math.round(calendar.minute ?? 0));
    };
    place();
    draw();
    const watch = new ResizeObserver(place);
    watch.observe(root);
    onCleanup(() => {
      watch.disconnect();
      glide.stop();
      swipe.drop();
    });
    props.ready({
      show(how, minute) {
        if (typeof minute === "number") calendar.minute = minute;
        draw();
        swipe.drop();
        if (how === "glide" && Math.abs(pageOf(calendar.from()) - position() / size()) < 3) turnTo(pageOf(calendar.from()));
        else {
          // Too far for a glide, such as when a busy browser gets many clicks at once. It rests here.
          glide.stop();
          delete root.dataset.gliding;
          place();
          calendar.arrive(calendar.from(), true);
        }
      },
      spotAt(at) {
        const box = root.getBoundingClientRect();
        if (year) return { day: calendar.from() + Math.floor(((at.y - box.top) / box.height) * 360) };
        const minute = Math.max(0, Math.min(DAY_MINUTES - 1, (calendar.minute ?? 0) + ((at.y - box.top) / hourHeight) * 60));
        return { day: calendar.from() + Math.min(length - 1, Math.max(0, Math.floor(((at.x - box.left) / box.width) * length))), minute };
      },
      rectOf: () => undefined,
      rollAt: () => false,
      reveal: () => {},
      finish: () => {},
      wheel: { pages: { axis: year ? "y" : "x", swipe } },
      stretch: {
        hold(at) {
          const y = "y" in at ? at.y - root.getBoundingClientRect().top : 0;
          held = { y, minute: (calendar.minute ?? 0) + (y / hourHeight) * 60 };
        },
        size: () => (year ? zoomed : hourHeight),
        limits: () => (year ? { least: 1, most: 1 } : { least: leastHourHeight(root.clientHeight), most: MOST_HOUR_HEIGHT }),
        to(size) {
          if (year) zoomed = size;
          else {
            hourHeight = Math.max(leastHourHeight(root.clientHeight), Math.min(MOST_HOUR_HEIGHT, size));
            calendar.minute = held.minute - (held.y / hourHeight) * 60;
          }
          draw();
        },
        rest() {
          zoomed = 1;
          if (!year) {
            hourHeight = wholeHour(hourHeight, leastHourHeight(root.clientHeight));
            calendar.setHourHeight(hourHeight);
          }
          draw();
          return undefined;
        },
      },
    });
  });
  return (
    <div ref={root} class="trial-pages" data-axis={year ? "y" : "x"} data-from={keyOfDay(calendar.from())}>
      <For each={Array.from({ length: count }, (_, page) => page)}>{(page) => <div data-page={page}>{keyOfDay(first(page))}</div>}</For>
    </div>
  );
};

/** The band: rows of one week whose height stretches. It jumps instead of gliding. */
const Rows = (props: ViewProps) => {
  const { calendar } = props;
  let root!: HTMLDivElement;
  const rows = createMemo(() => Array.from({ length: Math.ceil(calendar.weeks()) + 1 }, (_, row) => calendar.from() + 7 * row));
  onMount(() => {
    const glide = createGlide(calendar.clock, isStill);
    const origin = dayOfKey("2020-01-06") - (calendar.weekStart() === 0 ? 1 : 0);
    let height = calendar.band().rowHeight;
    let top = (calendar.from() - origin) / 7;
    let held = { row: 0, offset: 0 };
    let free = false;
    const draw = () => {
      root.style.setProperty("--row", `${height}px`);
      root.style.setProperty("--shift", `${(Math.round(top) - top) * height}px`);
      root.dataset.top = String(Math.round(top * 1000) / 1000);
    };
    createEffect(
      on([calendar.band, calendar.from], ([band, from]) => {
        if (free || glide.running()) return;
        height = band.rowHeight;
        top = (from - origin) / 7;
        draw();
      }),
    );
    props.ready({
      show: () => {},
      spotAt(at) {
        const box = root.getBoundingClientRect();
        const row = Math.floor(top + (at.y - box.top) / height);
        const column = Math.max(0, Math.min(6, Math.floor((at.x - box.left - calendar.columns().left) / calendar.columns().column)));
        return { day: origin + row * 7 + column };
      },
      rectOf: () => undefined,
      rollAt: () => false,
      reveal: () => {},
      finish: glide.finish,
      wheel: { tallRows: () => height >= 170 },
      stretch: {
        hold(at) {
          if ("day" in at) {
            const row = (at.day - origin) / 7;
            held = {
              row: Math.floor(row) + 0.5,
              offset: Math.max(0, Math.min(calendar.bandRoom(), (Math.floor(row) + 0.5 - top) * height)),
            };
          } else {
            const offset = Math.max(0, Math.min(calendar.bandRoom(), at.y - root.getBoundingClientRect().top));
            held = { row: top + offset / height, offset };
          }
        },
        size: () => height,
        limits: () => {
          const steps = calendar.bandSteps();
          return { least: calendar.bandRoom() / steps.at(-1)!.weeks, most: calendar.bandRoom() / steps[0]!.weeks };
        },
        to(size) {
          free = true;
          height = wholeRow(size);
          top = held.row - held.offset / height;
          root.dataset.drawn = String(Number(root.dataset.drawn ?? 0) + 1);
          draw();
        },
        rest(step) {
          const size = bandSize(step!, calendar.bandRoom(), false);
          const target = restingTop(held, size);
          const month = step === "month" ? topWeekFor(calendar.day(), size.weeks, true, calendar.weekStart()) : undefined;
          const to = month === undefined ? target.top : (month - origin) / 7;
          const from = { height, top };
          free = false;
          glide.run(GLIDE.rest, (share) => {
            height = wholeRow(from.height + (size.rowHeight - from.height) * share);
            top = from.top + (to - from.top) * share;
            draw();
          });
          return origin + 7 * to;
        },
      },
    });
  });
  return (
    <div
      ref={root}
      class="trial-rows"
      data-from={keyOfDay(calendar.from())}
      data-weeks={calendar.weeks()}
      // The page knows how many weeks of a month fit (`time-calendar-page.ts`), and only the calendar how many it chose.
      style={{ "--fit": calendar.wholeMonth() ? undefined : calendar.weeks() }}
    >
      <For each={rows()}>{(week) => <div>{keyOfDay(week)}</div>}</For>
    </div>
  );
};

const Plain = (props: { calendar: Calendar }) => <div data-plain={props.calendar.view()}>{keyOfDay(props.calendar.from())}</div>;

const entry = (name: ViewName, view: ViewEntry["view"]): ViewEntry => ({ name, view });
export const trialViews: readonly ViewEntry[] = [
  entry("weeks", Rows),
  entry("hours", Pages),
  entry("year", Pages),
  entry("list", Plain),
  entry("phone", Plain),
];
