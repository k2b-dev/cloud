import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { announce } from "../announce";
import { Icon } from "../icon";
import { tipText } from "../tips";
import { type Calendar, useCalendar } from "./calendar";
import { partsOfDay } from "./days";
import { focusMonth } from "./measures";
import { asPhone, drawsBoth } from "./phone-first";
import { Slider, type SliderHandle } from "./slider";
import { type TitledPicture, titleOf } from "./title";
import { createTitleFit } from "./title-fit";

/** A quick answer says nothing about loading; only a slow one does. */
const SLOW = 300;
/** The title is read out once the picture rests, not for every week that rolls past. */
const READ = 500;

const pictureOf = (calendar: Calendar): TitledPicture => {
  const [from, weeks] = [calendar.from(), calendar.weeks()];
  switch (calendar.view()) {
    case "list":
      return { kind: "list" };
    case "year":
      return { kind: "year", year: partsOfDay(from)[0] };
    case "hours":
      return { kind: calendar.step() === "day" ? "day" : "week", from };
    default:
      if (calendar.wholeMonth()) return { kind: "month", month: focusMonth(from, weeks) };
      return calendar.phone() ? { kind: "phone-week", from, day: calendar.day() } : { kind: "weeks", from, weeks };
  }
};

/** Words of the title, with the ones of a phone beside them as long as nobody knows the width. */
const Words = (props: { wide: string; narrow: string | undefined }) => (
  <Show when={props.narrow !== undefined} fallback={props.wide}>
    <span data-wide="">{props.wide}</span>
    <span data-narrow="">{props.narrow}</span>
  </Show>
);

/** The title with the arrows and "Today", the slider, and the button for the list. */
export const Head = (props: { ref: (element: HTMLElement) => void; slider: (handle: SliderHandle) => void }) => {
  const calendar = useCalendar();
  const t = () => calendar.words().messages;
  let heading!: HTMLDivElement;
  const [room, setRoom] = createSignal<number>();
  const [fonts, setFonts] = createSignal(0);

  const title = createMemo(() => titleOf(pictureOf(calendar), calendar.words(), calendar.weekStart()));
  const onPhone = createMemo(() =>
    drawsBoth(calendar) ? titleOf(pictureOf(asPhone(calendar)), calendar.words(), calendar.weekStart()).forms[0] : undefined,
  );
  let fit: ReturnType<typeof createTitleFit> | undefined;
  const shown = createMemo(
    () => {
      fonts();
      const [forms, width] = [title().forms, room()];
      return width === undefined || !fit ? forms[0]! : fit.fit(forms, width);
    },
    undefined,
    { equals: (a, b) => a[0] === b[0] && a[1] === b[1] },
  );
  const isToday = createMemo(() => {
    const { from, to } = calendar.visible();
    return calendar.today() >= from && calendar.today() < to;
  });
  const [slow, setSlow] = createSignal(false);
  const listed = () => calendar.view() === "list";

  onMount(() => {
    fit = createTitleFit(heading);
    const watch = new ResizeObserver(() => heading.clientWidth > 0 && setRoom(heading.clientWidth));
    watch.observe(heading);
    setRoom(heading.clientWidth || undefined);
    const arrived = () => {
      fit?.forget();
      setFonts((count) => count + 1);
    };
    document.fonts?.addEventListener("loadingdone", arrived);
    onCleanup(() => {
      watch.disconnect();
      document.fonts?.removeEventListener("loadingdone", arrived);
    });
    createEffect(
      on(
        () => title().forms[0]!.filter(Boolean).join(", "),
        (words) => onCleanup(calendar.clock.after(READ, () => announce(words))),
        { defer: true },
      ),
    );
    createEffect(() => {
      setSlow(false);
      if (calendar.loading() === "loading") onCleanup(calendar.clock.after(SLOW, () => setSlow(true)));
    });
  });

  const retry = (event: MouseEvent & { currentTarget: HTMLElement }) => {
    // The button goes away while it loads. Its focus goes to the day where the Tab key stops.
    if (document.activeElement === event.currentTarget)
      heading.closest(".k2-tcal")?.querySelector<HTMLElement>('.k2-tcal-area [tabindex="0"]')?.focus({ preventScroll: true });
    calendar.retry();
  };
  const arrow = (by: 1 | -1) => {
    const name = () => (by < 0 ? title().previous : title().next);
    return (
      <button
        type="button"
        class="k2-tcal-arrow"
        aria-label={name()}
        data-k2-tip={tipText()}
        disabled={listed()}
        onClick={() => calendar.turn(by)}
      >
        <Icon name={by < 0 ? "chevron-left" : "chevron-right"} />
      </button>
    );
  };
  return (
    <header ref={props.ref} class="k2-tcal-head">
      <div ref={heading} class="k2-tcal-heading" data-news={calendar.loading() === "failed" || slow() ? "" : undefined}>
        <h2>
          <Words wide={shown()[0]} narrow={onPhone()?.[0]} />
        </h2>
        <Show
          when={calendar.loading() === "failed"}
          fallback={
            <Show when={slow() || shown()[1] || onPhone()?.[1]}>
              <small>{slow() ? t().loading : <Words wide={shown()[1]} narrow={onPhone()?.[1]} />}</small>
            </Show>
          }
        >
          <small data-failed="">
            {t().notLoaded} ·{" "}
            <button type="button" onClick={retry}>
              {t().retry}
            </button>
          </small>
        </Show>
      </div>
      <div class="k2-tcal-nav">
        <button
          type="button"
          class="k2-tcal-today"
          title={calendar.words().date(calendar.today(), { weekday: "long" })}
          data-here={isToday() ? "" : undefined}
          onClick={() => calendar.goToNow()}
        >
          {t().today}
        </button>
        {arrow(-1)}
        {arrow(1)}
      </div>
      <Show when={calendar.offered().length > 1}>
        <Slider ref={props.slider} />
      </Show>
      <Show when={calendar.draws("list") && (calendar.props.steps?.includes("list") ?? true)}>
        <button
          type="button"
          class="k2-tcal-list-button"
          aria-pressed={listed()}
          aria-label={t().list}
          data-k2-tip={tipText()}
          onClick={() => calendar.open(listed() ? calendar.before() : "list")}
        >
          <Icon name="list" />
        </button>
      </Show>
    </header>
  );
};
