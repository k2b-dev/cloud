import { children, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { announce } from "../announce";
import { Icon } from "../icon";
import { tipText } from "../tips";
import { type Calendar, useCalendar } from "./calendar";
import { partsOfDay } from "./days";
import { focusMonth } from "./measures";
import { byLooks, inRooms } from "./phone-first";
import { Slider, type SliderHandle } from "./slider";
import { type TitledPicture, type TitleForm, titleOf } from "./title";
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

/** The words of a title and the quiet ones after it. Only one form is the heading, not those that can stand in for it. */
const Form = (props: { form: TitleForm; shorter?: boolean }) => (
  <>
    <Show when={props.shorter} fallback={<h2>{props.form[0]}</h2>}>
      <div data-title="">{props.form[0]}</div>
    </Show>
    <Show when={props.form[1]}>
      <small>{props.form[1]}</small>
    </Show>
  </>
);

/** A title before anything is measured: CSS shows the first of its forms that fits, and the last one gives way. */
const Forms = (props: { forms: readonly TitleForm[]; shorter?: boolean }) => (
  <Show
    when={props.forms.length > 1}
    fallback={
      <div class="k2-tcal-form">
        <Form form={props.forms[0]!} shorter={props.shorter} />
      </div>
    }
  >
    <div class="k2-tcal-forms">
      <div class="k2-tcal-shorter" aria-hidden="true">
        <Forms forms={props.forms.slice(1)} shorter />
      </div>
      <div class="k2-tcal-form">
        <Form form={props.forms[0]!} shorter={props.shorter} />
      </div>
    </div>
  </Show>
);

/** The title, the page's own controls, the arrows and "Today", the slider, and the button for the list. */
export const Head = (props: { ref: (element: HTMLElement) => void; slider: (handle: SliderHandle) => void }) => {
  const calendar = useCalendar();
  const t = () => calendar.words().messages;
  // A prop with elements makes them anew on every read.
  const controls = children(() => calendar.props.headControls);
  let heading!: HTMLDivElement;
  const [room, setRoom] = createSignal<number>();
  const [fonts, setFonts] = createSignal(0);

  const titled = (picture: Calendar) => titleOf(pictureOf(picture), calendar.words(), calendar.weekStart());
  const title = createMemo(() => titled(calendar));
  const failed = (room = calendar) => room.loading() === "failed";
  /** The forms of the first title in a room. Beside the news that days are missing the title only gives way. */
  const formsOf = (room: Calendar): readonly TitleForm[] => {
    const { forms } = titled(room);
    if (failed(room)) return [[forms[0]![0], ""]];
    const all = forms.filter((form, at) => form.join() !== forms[at - 1]?.join());
    const [next, last] = [all.at(-2), all.at(-1)!];
    // The last form drops its quiet words by itself.
    return next?.[0] === last[0] && !last[1] ? all.slice(0, -1) : all;
  };
  const titles = createMemo(() => byLooks(calendar, (room) => [failed(room), ...formsOf(room)].join("|")));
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
  const showsToday = (room: Calendar) => {
    // Its days always begin today, whatever of them is on the screen.
    if (room.view() === "list") return !calendar.listAway();
    const { from, to } = room.visible();
    return calendar.today() >= from && calendar.today() < to;
  };
  /** The rooms that show today, if some do and some do not. */
  const here = createMemo(() => {
    const [one, other] = byLooks(calendar, showsToday);
    return other && (showsToday(calendar) ? one! : other).rooms;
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
        (words) => onCleanup(calendar.clock.after(READ, () => calendar.isHidden() || announce(words))),
        { defer: true },
      ),
    );
    createEffect(() => {
      setSlow(false);
      if (calendar.loading() === "loading") onCleanup(calendar.clock.after(SLOW, () => setSlow(true)));
    });
  });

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
  const Failed = () => (
    <small data-failed="">
      {t().notLoaded} ·{" "}
      <button type="button" onClick={() => calendar.retry()}>
        {t().retry}
      </button>
    </small>
  );
  return (
    <header ref={props.ref} class="k2-tcal-head">
      <div ref={heading} class="k2-tcal-heading" data-news={failed() || slow() ? "" : undefined}>
        <Show
          when={calendar.measured()}
          fallback={
            <For each={titles()}>
              {({ calendar: room, rooms }) => (
                <div
                  class="k2-tcal-first"
                  data-rooms={titles().length > 1 ? "" : undefined}
                  style={titles().length > 1 ? inRooms(rooms) : undefined}
                >
                  <Forms forms={formsOf(room)} />
                  <Show when={failed(room)}>
                    <Failed />
                  </Show>
                </div>
              )}
            </For>
          }
        >
          <Form form={failed() ? [shown()[0], ""] : slow() ? [shown()[0], t().loading] : shown()} />
        </Show>
        <Show when={calendar.measured() && failed()}>
          <Failed />
        </Show>
      </div>
      <Show when={controls()}>
        <div class="k2-tcal-controls">{controls()}</div>
      </Show>
      <div class="k2-tcal-nav">
        <button
          type="button"
          class="k2-tcal-today"
          title={calendar.words().date(calendar.today(), { weekday: "long" })}
          data-here={here() ? "rooms" : showsToday(calendar) ? "" : undefined}
          style={here() && inRooms(here()!)}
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
