import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, untrack } from "solid-js";
import { useCalendar } from "./calendar";
import { isStill } from "./glide";
import { weeksAt } from "./measures";
import { byLooks, inRooms } from "./phone-first";
import {
  LOW_HEIGHT,
  type ScaleStep,
  type SliderForm,
  type SliderWords,
  sliderFace,
  sliderPlace,
  sliderSlots,
  stepBeside,
  WEEKS_OF,
} from "./steps";
import type { Words } from "./words";

const DRAG = 4;
const ARROWS: Readonly<Record<string, 1 | -1>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

export const stepName = (step: ScaleStep, t: Words["messages"]): string => {
  const weeks = WEEKS_OF[step];
  return weeks ? t.weeks({ count: weeks }) : t[step as "day" | "week" | "month" | "year"];
};

/** Lets something else move the white face, such as a zoom: a place on the axis, or nothing to rest on the step. */
export type SliderHandle = { lean: (place: number | undefined) => void };

/**
 * How much time is in view: a choice of named steps whose white face can also be dragged. CSS lays the steps out, so the
 * server draws the same slider; the face is placed once their widths are known. Until then the chosen step is white itself.
 */
export const Slider = (props: { ref: (handle: SliderHandle) => void }) => {
  const calendar = useCalendar();
  let root!: HTMLDivElement;
  let face!: HTMLElement;
  let leftShadow!: HTMLElement;
  let rightShadow!: HTMLElement;
  /** The room between the edge of the track and the steps, in px. */
  let rim = 0;
  const [widths, setWidths] = createSignal<{ words: SliderWords; form: SliderForm }>();
  /** The step the face is closest to while it is dragged or leans. */
  const [near, setNear] = createSignal<ScaleStep>();
  const listed = () => calendar.step() === "list";
  const checked = createMemo(() => near() ?? (listed() ? undefined : (calendar.step() as ScaleStep)));
  /** The rooms that show another step than the chosen one, as long as nobody knows the size. */
  const instead = createMemo(() => byLooks(calendar, (room) => room.step()).slice(1));
  // Before the size is known these are all steps, and CSS hides the ones without room.
  const steps = calendar.offered;
  const stop = () => {
    if (!listed()) return checked();
    const before = calendar.before();
    return steps().includes(before) ? before : steps().includes("month") ? "month" : steps()[0];
  };

  const slotsFor = (chosen: ScaleStep | undefined) => {
    const { words, form } = widths()!;
    return sliderSlots(steps(), chosen, words, form);
  };
  /** Draws the face straight on its element, because a drag changes it in every frame. */
  const draw = (place: number) => {
    if (!widths()) return;
    const { left, width } = sliderFace(place, slotsFor, steps());
    const from = rim + left;
    const to = from + width;
    const middle = from + Math.round(width / 2);
    // Cut out of a face over the whole slider, which glides without rounding to whole px and lays out nothing.
    face.style.clipPath = `inset(0 calc(100% - ${to}px) 0 ${from}px round var(--k2-seg-value-radius))`;
    // A cut shape casts no `box-shadow`. Two boxes as wide as the slider do, one for each end of the face, and each shows
    // only up to the middle of it. So both ends move without a change of any size.
    leftShadow.style.clipPath = `inset(-20px calc(100% - ${middle}px) -20px -20px)`;
    (leftShadow.firstElementChild as HTMLElement).style.transform = `translateX(${from}px)`;
    rightShadow.style.clipPath = `inset(-20px -20px -20px ${middle}px)`;
    (rightShadow.firstElementChild as HTMLElement).style.transform = `translateX(calc(${to}px - 100%))`;
  };
  const rest = () => {
    setNear(undefined);
    const at = steps().indexOf(calendar.step() as ScaleStep);
    if (at >= 0) draw(at);
  };
  const lean = (place: number | undefined) => {
    root.toggleAttribute("data-dragging", place !== undefined);
    if (place === undefined) return rest();
    setNear(steps()[Math.round(place)]);
    draw(place);
  };

  const measure = () => {
    rim = Number.parseFloat(getComputedStyle(root).paddingLeft);
    const box = (selector: string) => root.querySelector(selector)?.getBoundingClientRect().width ?? 0;
    const word = (step: ScaleStep) => box(`[data-step="${step}"]`) - 24;
    // On a phone, or for fingers, the steps are plain words and their room is not there.
    const form: SliderForm = calendar.phone() ? { equal: root.clientWidth - 2 * rim } : calendar.size().touch ? "words" : "points";
    const point =
      form === "words"
        ? Math.max(0, ...steps().map((step) => (WEEKS_OF[step] ? word(step) + 4 : 0)))
        : box(".k2-tcal-points-room") - 10 - pointRoom();
    root.setAttribute("data-still", "");
    setWidths({ words: { day: word("day"), week: word("week"), month: word("month"), year: word("year"), point }, form });
    rest();
    // The face takes its first place without a motion; reading a size draws it there.
    void root.offsetWidth;
    root.removeAttribute("data-still");
  };
  const points = createMemo(() => steps().filter((step) => WEEKS_OF[step]));
  /** What the points take besides the widest word: its padding and the small points beside it. */
  const pointRoom = () => 10 + (points().length - 1) * 15;

  onMount(() => {
    props.ref({ lean });
    // A step that the pull itself opens does not end it.
    onCleanup(calendar.moves(() => opening || end()));
    // A press can also be let go beside the slider, before that holds the pointer.
    for (const type of ["pointerup", "pointercancel"] as const) {
      window.addEventListener(type, up, true);
      onCleanup(() => window.removeEventListener(type, up, true));
    }
    // Only once all of it is gone: what is read in the middle of that would take the same parts away a second time.
    onCleanup(() => queueMicrotask(end));
    const watch = new ResizeObserver(() => root.clientWidth > 0 && measure());
    watch.observe(root);
    onCleanup(() => watch.disconnect());
    createEffect(
      on(
        () => [steps().join(), calendar.words(), calendar.measured()],
        () => calendar.measured() && measure(),
      ),
    );
    createEffect(on(calendar.step, () => near() === undefined && rest(), { defer: true }));
    // The points beside a chosen one move over. Their buttons stand there at once and only look as if they glide.
    const glide = (chosen: ScaleStep | undefined, before: ScaleStep | undefined) => {
      if (!widths() || widths()!.form !== "points" || root.hasAttribute("data-still") || isStill()) return;
      const [old, now] = [slotsFor(before), slotsFor(chosen)];
      const middle = ({ left, width }: { left: number; width: number }) => left + width / 2;
      for (const [at, slot] of now.entries()) {
        const way = middle(old[at]!) - middle(slot);
        if (!WEEKS_OF[slot.step] || Math.abs(way) < 0.5) continue;
        root.querySelector(`[data-step="${slot.step}"]`)?.animate([{ transform: `translateX(${way}px)` }, { transform: "none" }], {
          duration: 140,
          easing: "ease-out",
          composite: "add",
        });
      }
    };
    // It begins with the step that stands there: a deferred `on` would not know it at the first change.
    createEffect((before: ScaleStep | undefined) => {
      const chosen = checked();
      if (chosen !== before) untrack(() => glide(chosen, before));
      return chosen;
    }, untrack(checked));
  });

  /* ---- Dragging ---- */
  let drag:
    | { id: number; x: number; left: number; moving: boolean; release?: () => void; stretching?: boolean; step?: ScaleStep }
    | undefined;
  let swallow = false;
  let opening = false;
  const down = (event: PointerEvent) => {
    // One pointer at a time. The same one presses again only when nobody told us that it was let go.
    if (drag && event.pointerId !== drag.id) return;
    up(event);
    swallow = false;
    if (event.button || !event.isPrimary || calendar.phone() || calendar.kept() || !widths()) return;
    drag = { id: event.pointerId, x: event.clientX, left: root.getBoundingClientRect().left, moving: false };
  };
  const move = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return;
    // Let go outside of the window, where nobody told us.
    if (event.pointerType !== "touch" && !(event.buttons & 1)) return up(event);
    if (!drag.moving) {
      if (Math.abs(event.clientX - drag.x) < DRAG) return;
      calendar.begin();
      drag.moving = true;
      drag.release = calendar.hold();
      swallow = true;
      root.setPointerCapture(drag.id);
    }
    const place = sliderPlace(event.clientX - drag.left - rim, slotsFor(undefined));
    const step = steps()[Math.round(place)]!;
    drag.step = step;
    const band = calendar.bandSteps();
    const stretch = calendar.handle()?.stretch;
    if (stretch && calendar.view() === "weeks" && band.some((other) => other.step === step)) {
      // The rows grow along with the face, and the week someone looks at keeps its place.
      if (!drag.stretching) {
        drag.stretching = true;
        const day = calendar.lookedAt();
        calendar.choose(day);
        stretch.hold({ day });
      }
      const weeks = weeksAt(place, band);
      calendar.setStretched(weeks);
      stretch.to(calendar.bandRoom() / weeks);
    } else if (step !== calendar.step() || drag.stretching) {
      drag.stretching = false;
      opening = true;
      calendar.open(step);
      opening = false;
    }
    lean(place);
  };
  const end = () => {
    if (!drag?.moving) return;
    const ended = drag;
    drag = undefined;
    // The application can take the step away, and the slider with it.
    if (ended.stretching && ended.step) calendar.restBand(steps().includes(ended.step) ? ended.step : (calendar.step() as ScaleStep));
    lean(undefined);
    ended.release?.();
  };
  const up = (event: PointerEvent) => {
    if (event.pointerId !== drag?.id) return;
    end();
    drag = undefined;
  };

  const keydown = (event: KeyboardEvent) => {
    const by = ARROWS[event.key];
    if (!by || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (calendar.kept()) return;
    calendar.endZoom();
    const now = stop();
    const next = (now && stepBeside(now, steps(), by)) ?? steps().at(by > 0 ? 0 : -1);
    if (!next) return;
    calendar.open(next);
    root.querySelector<HTMLElement>(`[data-step="${next}"]`)?.focus();
  };

  const Step = (item: { step: ScaleStep; at?: number }) => {
    const name = () => stepName(item.step, calendar.words().messages);
    const standsIn = () => instead().flatMap(({ calendar: room, rooms }) => (room.step() === item.step ? rooms : []));
    return (
      <button
        type="button"
        role="radio"
        class="k2-tcal-step"
        data-step={item.step}
        data-point={item.at === undefined ? undefined : ""}
        aria-checked={checked() === item.step}
        data-instead={standsIn().length > 0 ? "" : undefined}
        aria-label={name()}
        title={item.at === undefined ? undefined : name()}
        tabindex={stop() === item.step ? 0 : -1}
        style={item.at === undefined ? (standsIn().length > 0 ? inRooms(standsIn()) : undefined) : pointStyle(item.at)}
        onClick={(event) => {
          if (swallow && event.detail > 0) return;
          calendar.open(item.step);
        }}
      >
        <span>{name()}</span>
      </button>
    );
  };
  /** Where a point stands in the room of all points: evenly, or close beside the one whose word shows. */
  const pointStyle = (at: number) => {
    const count = points().length;
    const chosen = points().indexOf(checked() as ScaleStep);
    const rest = (count - 1) * 15;
    if (chosen < 0) return { left: `${(100 / count) * at}%`, width: `${100 / count}%` };
    return {
      left: at <= chosen ? `${at * 15}px` : `calc(100% - ${rest - (at - 1) * 15}px)`,
      width: at === chosen ? `calc(100% - ${rest}px)` : "15px",
    };
  };
  /** The first picture does not know its width, so CSS takes the slider away where it would have one step only. */
  const aloneBelow = (widths: readonly number[], touch: boolean) =>
    calendar.measured()
      ? undefined
      : widths.filter((width) => calendar.offeredAt({ width: width - 1, height: calendar.size().height, touch }).length <= 1).at(-1);
  /** The same for a low calendar, at any width: there the steps between week and month go. */
  const aloneWhenLow = () => !calendar.measured() && calendar.offeredAt({ ...calendar.size(), height: LOW_HEIGHT - 1 }).length <= 1;
  const before = () => steps().filter((step) => step === "day" || step === "week");
  const after = () => steps().filter((step) => step === "month" || step === "year");
  return (
    <div
      ref={root}
      class="k2-tcal-slider"
      role="radiogroup"
      aria-label={calendar.words().messages.steps}
      data-listed={listed() ? "" : undefined}
      data-placed={widths() ? "" : undefined}
      data-alone={aloneBelow([560, 640, 720], false)}
      data-alone-touch={aloneBelow([960], true)}
      data-alone-low={aloneWhenLow() ? "" : undefined}
      onPointerDown={down}
      onPointerMove={move}
      onLostPointerCapture={(event) => event.target === root && up(event)}
      onKeyDown={keydown}
    >
      <i class="k2-tcal-face" aria-hidden="true">
        <i ref={face} />
        <i ref={leftShadow}>
          <i />
        </i>
        <i ref={rightShadow}>
          <i />
        </i>
      </i>
      <For each={before()}>{(step) => <Step step={step} />}</For>
      <div class="k2-tcal-points" hidden={points().length === 0}>
        <div class="k2-tcal-points-room" aria-hidden="true" style={{ "padding-inline": `${pointRoom() / 2 + 5}px` }}>
          <For each={points()}>{(step) => <span>{stepName(step, calendar.words().messages)}</span>}</For>
        </div>
        <For each={points()}>{(step, at) => <Step step={step} at={at()} />}</For>
      </div>
      <For each={after()}>{(step) => <Step step={step} />}</For>
    </div>
  );
};
