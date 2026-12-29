import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { createBrake } from "../brake";
import type { Calendar } from "../calendar";
import { clamp, type Day, dayOfKey, keyOfDay, partsOfDay, weekdayOf } from "../days";
import type { Entry } from "../entries";
import { EntryRows, timeWidths } from "../entry-rows";
import { createGlide, GLIDE, isStill } from "../glide";
import { countedDays, LIST_BLOCK, LIST_PATIENCE, listDays } from "../list-days";
import type { ViewEntry, ViewProps } from "../view";
import { dayWhen } from "../words";
import { listMessages } from "./list-messages";

/** Days that are drawn at once. */
const CHUNK = 12;
/** Scrolled down this far, in px, it no longer stands at its first day. */
const AWAY = 4;
const NONE: readonly Entry[] = [];

/** What is planned from today on, day by day without an end. Days without entries are left out. */
const List = (props: ViewProps) => {
  const { calendar } = props;
  let scroller!: HTMLDivElement;
  const words = () => calendar.words();
  const t = () => listMessages(words().locale);
  const [count, setCount] = createSignal(CHUNK);
  /** The list looks this far by itself, and further when someone asks. */
  const [patience, setPatience] = createSignal(LIST_PATIENCE);
  const counted = createMemo(() => countedDays(calendar.props.omitted));
  /** The last day with an entry, where the application knows it: it says so, or its events are everything there is. */
  const lastDay = createMemo(() => {
    const told = calendar.props.lastDay;
    if (told === undefined && calendar.props.load) return undefined;
    let last = Math.max(calendar.from(), told === undefined ? 0 : dayOfKey(told));
    for (const entry of calendar.index().all) last = Math.max(last, entry.first);
    for (const day of counted()) last = Math.max(last, day);
    return last;
  });
  /** With `load` it reaches as far as it asked. Without it everything is there, so no gap is too long to look past. */
  const end = () => {
    const { to } = calendar.visible();
    return calendar.props.load ? to : Math.max(to, lastDay()! + 1);
  };
  const days = createMemo(() => listDays(calendar.index(), calendar.from(), end(), counted()));
  const shown = createMemo(() => [...days().keys()].slice(0, count()), undefined, {
    equals: (a, b) => a.length === b.length && a.every((day, at) => day === b[at]),
  });
  const complete = () => lastDay() !== undefined && end() > lastDay()!;
  /** Nothing came for a long time, so the list asks before it looks any further. */
  const waits = () => end() - ([...days().keys()].at(-1) ?? calendar.from()) >= patience();

  onMount(() => {
    /** Draws and loads on for as long as less than a screen is left below. */
    const more = () => {
      // Without a height there would never be enough.
      if (calendar.isHidden()) return;
      while (scroller.scrollHeight < scroller.scrollTop + 2 * scroller.clientHeight + 200) {
        if (count() < days().size) setCount(count() + CHUNK);
        else {
          if (!calendar.props.load) {
            // Nothing to ask for: this only says how far the picture reaches now.
            if (calendar.visible().to < end()) calendar.setListEnd(end());
          } else if (!complete() && !waits() && calendar.loading() === "loaded") calendar.setListEnd(end() + LIST_BLOCK);
          return;
        }
      }
    };
    createEffect(on([days, patience, calendar.loading, calendar.size, lastDay, calendar.appeared], more));
    /** On the way to the first day. A hidden list cannot scroll and drops its glide, so it goes there once it shows. */
    let toFirst = false;
    createEffect(
      on(
        calendar.appeared,
        () => {
          if (calendar.isHidden()) return;
          if (toFirst) scroller.scrollTo({ top: 0, behavior: "instant" });
          toFirst = false;
          calendar.setListAway(scroller.scrollTop >= AWAY);
        },
        { defer: true },
      ),
    );
    /** Where it belongs while the brake is on. */
    let put = 0;
    const brake = createBrake(calendar.clock, scroller, { place: () => ({ left: 0, top: put }), onLetGo: () => {} });
    const putTo = (top: number) => {
      put = top;
      scroller.scrollTop = top;
    };
    const unwatch = calendar.moves(() => {
      if (brake.pull()) put = scroller.scrollTop;
    });
    /** For the time that the brake is on, because the browser then finishes its own way before it glides anywhere else. */
    const glide = createGlide(calendar.clock, isStill);
    /**
     * Another size or other events: the browser then moves the list by itself, so that the same day stays, and says so with
     * the next frame. Nobody has rolled, but whatever scrolls after that is someone again.
     */
    let settles = false;
    let cancelSettles = () => {};
    createEffect(
      on(
        [calendar.size, days],
        () => {
          settles = true;
          cancelSettles();
          cancelSettles = calendar.clock.frame(() => {
            cancelSettles = calendar.clock.frame(() => {
              settles = false;
            });
          });
        },
        { defer: true },
      ),
    );
    let cancel: (() => void) | undefined;
    let rolls = false;
    const scrolled = () => {
      if (!settles && !calendar.isResizing()) rolls = true;
      cancel ??= calendar.clock.frame(() => {
        cancel = undefined;
        const rolled = rolls;
        rolls = false;
        if (calendar.isHidden()) return;
        if (scroller.scrollTop <= 0) toFirst = false;
        calendar.setListAway(scroller.scrollTop >= AWAY);
        if (rolled) calendar.rolled();
        calendar.placeWindow();
        more();
      });
    };
    scroller.addEventListener("scroll", scrolled, { passive: true });
    // Someone takes over in the middle of the glide.
    const takeOver = () => {
      toFirst = settles = false;
      glide.stop();
    };
    const takes = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    for (const type of takes) scroller.addEventListener(type, takeOver, { passive: true });
    const sectionOf = (day: Day) => scroller.querySelector<HTMLElement>(`[data-list-day="${keyOfDay(day)}"]`) ?? undefined;
    props.ready({
      show(how) {
        const hidden = calendar.isHidden();
        // Back at the first day the next key counts for it, and not for one further down.
        if (scroller.contains(document.activeElement)) {
          scroller.querySelector<HTMLElement>("[data-open-day]")?.focus({ preventScroll: true });
        }
        toFirst = hidden || scroller.scrollTop > 0;
        if (hidden) return;
        glide.stop();
        const [glides, from] = [how === "glide" && !isStill(), scroller.scrollTop];
        if (glides && brake.pulled()) return glide.run(GLIDE.page, (share) => putTo(from * (1 - share)));
        put = 0;
        scroller.scrollTo({ top: 0, behavior: glides ? "smooth" : "instant" });
      },
      spotAt(at, exact) {
        const under = document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>("[data-list-day]");
        if (under && scroller.contains(under)) return { day: dayOfKey(under.dataset.listDay!) };
        return exact ? undefined : { day: calendar.from() };
      },
      rectOf: ({ day }) => sectionOf(day)?.getBoundingClientRect(),
      rollAt: () => false,
      reveal: ({ day }) => sectionOf(day)?.scrollIntoView({ block: "nearest" }),
      finish: () => {},
      wheel: {
        rolls(by) {
          if (!brake.pulled()) {
            brake.wheeled();
            return false;
          }
          putTo(clamp(scroller.scrollTop + by, 0, scroller.scrollHeight - scroller.clientHeight));
          return true;
        },
      },
    });
    onCleanup(() => {
      cancel?.();
      cancelSettles();
      unwatch();
      glide.stop();
      brake.dispose();
      scroller.removeEventListener("scroll", scrolled);
      for (const type of takes) scroller.removeEventListener(type, takeOver);
      calendar.setListEnd(undefined);
      calendar.setListAway(false);
    });
  });

  const until = () => words().date(end() - 1, { weekday: false });
  const nothingMore = () => {
    if (complete()) return days().size > 0 ? t().end : t().nothing;
    return days().size > 0 ? t().endUntil({ day: until() }) : t().nothingUntil({ day: until() });
  };
  return (
    <div ref={scroller} class="k2-tcal-list" style={timeWidths(words())}>
      <For each={shown()}>{(day) => <ListDay calendar={calendar} day={day} entries={days().get(day) ?? NONE} />}</For>
      <Show when={shown().length === days().size}>
        <Show
          when={calendar.loading() === "loaded"}
          fallback={
            <Show when={calendar.loading() === "failed"} fallback={<p role="status">{words().messages.loading}</p>}>
              <p role="alert">
                {t().notLoaded}{" "}
                <button type="button" onClick={() => calendar.retry()}>
                  {words().messages.retry}
                </button>
              </p>
            </Show>
          }
        >
          <Show when={complete() || waits()}>
            <p>
              {nothingMore()}{" "}
              <Show when={!complete()}>
                <button type="button" onClick={() => setPatience(patience() + LIST_PATIENCE)}>
                  {t().further}
                </button>
              </Show>
            </p>
          </Show>
        </Show>
      </Show>
    </div>
  );
};

const ListDay = (props: { calendar: Calendar; day: Day; entries: readonly Entry[] }) => {
  const { calendar, day } = props;
  const [year, month, date] = partsOfDay(day);
  const words = () => calendar.words();
  const t = () => listMessages(words().locale);
  const thisYear = () => partsOfDay(calendar.today())[0];
  const today = () => day === calendar.today();
  const name = () => (today() ? words().messages.today : day === calendar.today() + 1 ? t().tomorrow : words().weekdays[weekdayOf(day)]);
  /** The day of a bar stands beside it already, so it only says until when it goes on. */
  const when = (entry: Entry) => {
    if (!entry.bar) return dayWhen(words(), entry, day);
    if (entry.last <= day) return undefined;
    return words().messages.until({ day: words().date(entry.last, { year: partsOfDay(entry.last)[0] !== thisYear() }) });
  };
  return (
    <section class="k2-tcal-list-day" data-list-day={keyOfDay(day)}>
      <h3>
        <button
          type="button"
          data-open-day={keyOfDay(day)}
          data-today={today() ? "" : undefined}
          aria-label={t().openDay({
            day: words().date(day, { weekday: "long" }) + (today() ? `, ${words().messages.today.toLowerCase()}` : ""),
          })}
        >
          <span class="k2-tcal-list-date">{date}</span>
          <span>
            <b>{name()}</b>
            <small>{year === thisYear() ? words().months[month] : words().month(year * 12 + month)}</small>
          </span>
        </button>
      </h3>
      <div>
        <EntryRows entries={props.entries} when={when} place />
        <Show when={calendar.props.omitted?.[keyOfDay(day)]}>
          {(count) => (
            <button type="button" class="k2-tcal-rest" data-more={keyOfDay(day)}>
              {words().messages.more({ count: count() })}
            </button>
          )}
        </Show>
      </div>
    </section>
  );
};

export const list: ViewEntry = { name: "list", view: List };
