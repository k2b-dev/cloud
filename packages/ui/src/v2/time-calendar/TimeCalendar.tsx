import { children, createEffect, createMemo, For, on, onCleanup, onMount, Show } from "solid-js";
import { accentStyle } from "../accent";
import { safeProps } from "../safe-props";
import { type Calendar, CalendarProvider, createCalendar, measureCalendar } from "./calendar";
import { createChanges } from "./changes";
import { watchClicks } from "./clicks";
import { browserClock, type Clock } from "./clock";
import { CommandDialogs, createCommands } from "./commands";
import { createEditing, EditingLayer } from "./editing";
import { watchFingers } from "./fingers";
import { keepFocus } from "./focus";
import { EASE_CSS, GLIDE, isStill } from "./glide";
import { Head } from "./head";
import { watchKeys } from "./keys";
import { firstPictures, inRooms } from "./phone-first";
import type { SliderHandle } from "./slider";
import { SmallWindows } from "./small-windows";
import type { ScaleStep } from "./steps";
import type { TimeCalendarProps } from "./types";
import type { ViewEntry, ViewHandle } from "./view";
import { views } from "./views";
import { createWheel, type WheelCover, type WheelStep } from "./wheel";
import { createZoom, placeOfWeeks } from "./zoom";

/** Safari reports two fingers on a trackpad with events of its own. */
type PinchEvent = UIEvent & { readonly scale: number; readonly clientX: number; readonly clientY: number };

/** Something from `target` up to `window` holds more than it shows, and scrolls up and down. */
const scrollsWithin = (window: HTMLElement, target: EventTarget | null): boolean => {
  for (let part = target instanceof Element ? target : null; part && window.contains(part); part = part.parentElement) {
    if (part.scrollHeight > part.clientHeight && /auto|scroll/.test(getComputedStyle(part).overflowY)) return true;
  }
  return false;
};

/** A calendar from one day to a year, in one picture that stretches, rolls and swipes. */
export const TimeCalendar = (props: TimeCalendarProps) => <TimeCalendarFrame {...props} views={views} />;

/** The frame around the views: it draws the head, holds one view at a time and hands the wheel to it. */
export const TimeCalendarFrame = (incoming: TimeCalendarProps & { views: readonly ViewEntry[]; clock?: Clock }) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const clock = props.clock ?? browserClock;
  const calendar = createCalendar(props, clock, (view) => props.views.some(({ name }) => name === view));
  const save = createChanges(calendar);
  const editing = createEditing(calendar, save);
  let create = (_kind?: "event" | "task") => {};
  const commands = createCommands(calendar, editing, (kind) => create(kind));
  let root!: HTMLElement;
  let head!: HTMLElement;
  let area!: HTMLDivElement;
  let slider: SliderHandle | undefined;

  onMount(() => {
    const touch = matchMedia("(pointer: coarse)");
    /** The calendar was hidden since its views last found their place. */
    let missed = false;
    let focus: ReturnType<typeof keepFocus> | undefined;
    const measure = () => {
      const [width, height] = [root.clientWidth, root.clientHeight];
      // A hidden page has no size. What stood there stays, and the next one that shows is measured.
      if (!width || !height) {
        missed = true;
        return;
      }
      measureCalendar(calendar, { width, height, head: head.offsetHeight, touch: touch.matches }, () => area.getBoundingClientRect().top);
      if (!missed) return;
      missed = false;
      calendar.appear();
      focus?.appear();
    };
    const watch = new ResizeObserver(measure);
    // Also true for the moment in which it shows already and Safari reports scrolling, but no view has its place back.
    calendar.isHidden = () => {
      if (missed || (root.clientWidth && root.clientHeight)) return missed;
      missed = true;
      // Watched anew it tells of the next size in any case, also when the page shows it again within the same frame.
      watch.unobserve(root);
      watch.observe(root);
      return true;
    };
    calendar.isResizing = () => root.clientWidth !== calendar.size().width || root.clientHeight !== calendar.size().height;
    measure();
    watch.observe(root);
    watch.observe(head);
    touch.addEventListener("change", measure);

    const zoom = createZoom(clock, {
      picture: () =>
        calendar.phone() || calendar.view() === "list"
          ? undefined
          : { view: calendar.view(), id: calendar.picture(), stretch: calendar.handle()?.stretch },
      step: () => (calendar.step() === "list" ? undefined : (calendar.step() as ScaleStep)),
      offered: calendar.offered,
      band: () => ({ steps: calendar.bandSteps(), room: calendar.bandRoom() }),
      open: (step, at) => calendar.open(step, { at }),
      rest: calendar.restBand,
      hold: calendar.hold,
      stretched: (weeks) => {
        calendar.setStretched(weeks);
        slider?.lean(weeks === undefined ? undefined : placeOfWeeks(weeks, calendar.bandSteps()));
      },
    });
    const wheel = createWheel({
      clock,
      use: () => calendar.handle()?.wheel,
      zoom,
      turn: (by, what) => (what === "row" ? calendar.roll(by) : calendar.turn(by)),
      height: () => area.clientHeight,
      locked: calendar.kept,
      begins: calendar.begins,
    });
    let scale = 1;
    let dropped = false;
    const pinchStart = (event: Event) => {
      event.preventDefault();
      calendar.begins();
      scale = 1;
      dropped = false;
    };
    const pinch = (event: Event) => {
      event.preventDefault();
      const { scale: next, clientX: x, clientY: y } = event as PinchEvent;
      const factor = next / scale;
      scale = next;
      if (dropped) return;
      if (factor > 0 && Number.isFinite(factor) && !calendar.kept()) zoom.by(factor, { x, y });
    };
    const pinchEnd = (event: Event) => {
      event.preventDefault();
      zoom.end();
    };
    const listen = (element: HTMLElement, coverOf?: (event: Event) => WheelCover) => {
      const stop = new AbortController();
      const on = (type: string, run: (event: Event) => void) =>
        element.addEventListener(
          type,
          (event) => {
            // A window that stands inside the picture's element must not count twice.
            event.stopPropagation();
            run(event);
          },
          { passive: false, signal: stop.signal },
        );
      on("wheel", (event) => wheel.step(event as WheelEvent & WheelStep, coverOf?.(event)));
      on("gesturestart", pinchStart);
      on("gesturechange", pinch);
      on("gestureend", pinchEnd);
      return () => stop.abort();
    };
    listen(area);
    const fingers = watchFingers(area, { by: (factor, at) => calendar.kept() || zoom.by(factor, at), end: zoom.end });
    calendar.endZoom = () => {
      zoom.drop();
      fingers.drop();
      dropped = true;
    };
    const unwatchZoom = calendar.moves(calendar.endZoom);
    const unwatchWheel = calendar.moves(wheel.drop);
    calendar.cover = (window) => listen(window, ({ target }) => ({ scrolls: scrollsWithin(window, target) }));
    const clicks = watchClicks(root, calendar, save, editing);
    const unwatchKeys = watchKeys(root, calendar, clicks, editing);
    focus = keepFocus(root, calendar, clicks);
    const controller = editing.attach(root, area, clicks);
    create = controller.create;
    props.controller?.({ ...controller, openShortcuts: commands.openShortcuts });
    onCleanup(() => {
      unwatchKeys();
      unwatchZoom();
      unwatchWheel();
      fingers.dispose();
      focus?.dispose();
      clicks.dispose();
      watch.disconnect();
      touch.removeEventListener("change", measure);
    });

    // Another picture comes in from a little closer or further away, from the point that was zoomed on.
    createEffect(
      on(
        calendar.picture,
        () => {
          if (isStill()) return;
          const { inwards, at } = calendar.entrance();
          const box = area.getBoundingClientRect();
          area.style.transformOrigin = at ? `${at.x - box.left}px ${at.y - box.top}px` : "50% 30%";
          const comes = area.animate(
            [
              { opacity: 0, transform: `scale(${1 + inwards * 0.025})` },
              { opacity: 1, transform: "none" },
            ],
            { duration: GLIDE.view, easing: EASE_CSS },
          );
          // What a small window belongs to stands in its place only now.
          comes.onfinish = calendar.placeWindow;
        },
        { defer: true },
      ),
    );
  });

  /** One view, which gets its handle back only as long as it is the one in the picture. */
  const Picture = (own: { calendar: Calendar }) => {
    const entry = props.views.find(({ name }) => name === own.calendar.view());
    let mine: ViewHandle | undefined;
    onCleanup(() => {
      if (mine && calendar.handle() === mine) calendar.attach(undefined);
    });
    return entry?.view({
      calendar: own.calendar,
      ready: (handle) => {
        // One of the first pictures that goes away before anybody can use it.
        if (own.calendar !== calendar) return;
        mine = handle;
        calendar.attach(handle);
      },
    });
  };
  const pictures = createMemo(() => firstPictures(calendar));
  const instead = children(() => props.instead);
  const today = createMemo(() => {
    const colors = accentStyle(props.accent);
    return colors && { "--k2-tcal-today": colors["--k2-primary"], "--k2-tcal-today-ink": colors["--k2-primary-ink"] };
  });
  return (
    <CalendarProvider value={calendar}>
      <section
        ref={root}
        class="k2-tcal"
        style={today()}
        aria-label={props.label ?? calendar.words().messages.calendar}
        data-step={calendar.step()}
        data-phone={calendar.phone() ? "" : undefined}
        data-measured={calendar.measured() ? "" : undefined}
        data-instead={instead() ? "" : undefined}
      >
        <Head ref={(element) => (head = element)} slider={(handle) => (slider = handle)} />
        <div ref={area} class="k2-tcal-area">
          <div
            class="k2-tcal-picture"
            data-rooms={pictures().length > 1 ? "" : undefined}
            style={pictures().length > 1 ? inRooms(pictures()[0]!.rooms) : undefined}
          >
            <Show when={calendar.picture()} keyed>
              {(_picture) => <Picture calendar={calendar} />}
            </Show>
          </div>
          <For each={pictures().slice(1)}>
            {(first) => (
              <div class="k2-tcal-picture" data-rooms="" style={inRooms(first.rooms)}>
                <CalendarProvider value={first.calendar}>
                  <Picture calendar={first.calendar} />
                </CalendarProvider>
              </div>
            )}
          </For>
        </div>
        <Show when={instead()}>
          <div class="k2-tcal-instead">{instead()}</div>
        </Show>
        <SmallWindows />
        <EditingLayer editing={editing} />
        <CommandDialogs commands={commands} />
      </section>
    </CalendarProvider>
  );
};
