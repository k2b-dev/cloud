import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { standAbove } from "../../internal/open-layers";
import { Button } from "../button";
import { SegmentedControl } from "../segmented";
import { useCalendar } from "./calendar";
import type { Creating } from "./creating";
import { editMessages } from "./edit-messages";
import type { Marks } from "./marks";
import { insidePage, isEscapeFor, placeOf } from "./small-windows";

const MOST_LETTERS = 300;
/** A second press this soon and this close to the one before belongs to the same double click. */
const DOUBLE_CLICK = 500;
const DOUBLE_CLICK_WAY = 4;
const isSecond = (first: PointerEvent | undefined, event: PointerEvent): boolean =>
  !!first &&
  event.timeStamp - first.timeStamp < DOUBLE_CLICK &&
  Math.hypot(event.clientX - first.clientX, event.clientY - first.clientY) < DOUBLE_CLICK_WAY;

/**
 * The window for a new entry. It stands beside the times it is for, and goes along with them. Only Escape gives away what
 * was typed: a click beside the window closes it while it is empty, and brings the focus back into it otherwise.
 */
export const CreateWindow = (props: { creating: Creating; marks: Marks }) => {
  const { creating } = props;
  let last: PointerEvent | undefined;
  onMount(() => {
    const pressed = (event: PointerEvent) => {
      last = event;
    };
    document.addEventListener("pointerdown", pressed, true);
    onCleanup(() => document.removeEventListener("pointerdown", pressed, true));
  });
  return <Show when={creating.draft() !== undefined}>{<Open {...props} openedBy={last} />}</Show>;
};

/** `openedBy`: the last press before the window opened, whose double click it outlasts. */
const Open = (props: { creating: Creating; marks: Marks; openedBy?: PointerEvent }) => {
  const calendar = useCalendar();
  const { creating, marks } = props;
  const t = () => editMessages(calendar.words().locale);
  const placeholder = () => (creating.kind() === "task" ? calendar.words().messages.newTask : calendar.words().messages.newEvent);
  let root!: HTMLFormElement;
  let input!: HTMLInputElement;

  onMount(() => {
    const frame = root.closest(".k2-tcal")!;
    root.showPopover();
    onCleanup(standAbove(root, () => root.matches(":popover-open")));
    const place = () => {
      creating.mark();
      const anchor = marks.rect() ?? (calendar.handle()?.layerOf ? undefined : untrack(creating.draft)?.near);
      const own = { width: root.offsetWidth, height: root.offsetHeight };
      const { left, top } = root.style;
      // When its times rolled out of the picture, the window waits where it is, but still inside of a page that got smaller.
      const at =
        !anchor && left
          ? insidePage({ left: Number.parseFloat(left), top: Number.parseFloat(top) }, own)
          : placeOf({}, anchor ?? frame.getBoundingClientRect(), own);
      root.style.left = `${at.left}px`;
      root.style.top = `${at.top}px`;
    };
    place();
    input.focus({ preventScroll: true });
    calendar.followWindow(place);
    const stop = new AbortController();
    const { signal } = stop;
    const grown = new ResizeObserver(place);
    grown.observe(root);

    // The browser scrolls, and the view may draw what comes into the picture one frame later.
    let later = () => {};
    const follow = () => {
      place();
      later();
      later = calendar.clock.frame(() => {
        later = calendar.clock.frame(place);
      });
    };
    const scrolled = (event: Event) => {
      if (event.target instanceof Node && !root.contains(event.target)) follow();
    };
    document.addEventListener("scroll", scrolled, { capture: true, passive: true, signal });
    window.addEventListener("resize", follow, { signal });
    createEffect(
      on(
        [
          creating.draft,
          creating.kind,
          calendar.handle,
          calendar.from,
          calendar.band,
          calendar.columns,
          calendar.size,
          calendar.index,
          calendar.words,
        ],
        follow,
        { defer: true },
      ),
    );
    createEffect(on(creating.draft, () => input.focus({ preventScroll: true }), { defer: true }));

    /** The pointer of a press beside the window that the calendar must not hear of, because there is something to lose. */
    let blocked: number | undefined;
    let opener = props.openedBy;
    const beside = (event: Event) =>
      event.target instanceof Element && !root.contains(event.target) && !event.target.closest("[data-k2-toaster]");
    const isHere = (event: Event) => event.target instanceof Node && frame.contains(event.target);
    const pressed = (event: PointerEvent) => {
      blocked = undefined;
      const second = isSecond(opener, event);
      opener = second ? event : undefined;
      if (!second && !beside(event)) return;
      if (!second && !untrack(creating.typed)) return creating.close();
      if (!isHere(event)) return;
      blocked = event.pointerId;
      event.preventDefault();
      event.stopPropagation();
      input.focus({ preventScroll: true });
    };
    // All that belongs to it ends with it: a mouse says everything in the task in which it lets go, and a finger's click
    // comes later, but never after another press or a key.
    const released = (event: PointerEvent) => {
      if (event.pointerId !== blocked || (event.pointerType === "touch" && event.type === "pointerup")) return;
      calendar.clock.after(0, () => {
        if (event.pointerId === blocked) blocked = undefined;
      });
    };
    const heldBack = (event: Event) => {
      if (blocked === undefined || !isHere(event)) return;
      // A click of the keyboard or of the page itself has no count.
      if (event.type === "click" && event instanceof MouseEvent && event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("pointerdown", pressed, { capture: true, signal });
    for (const type of ["mousedown", "click", "dblclick", "contextmenu"])
      document.addEventListener(type, heldBack, { capture: true, signal });
    for (const type of ["pointerup", "pointercancel"] as const) document.addEventListener(type, released, { capture: true, signal });
    const escape = (event: KeyboardEvent) => {
      if (!isEscapeFor(event, root, calendar)) return;
      event.preventDefault();
      creating.close(true);
    };
    document.addEventListener("keydown", escape, { signal });
    document.addEventListener("keydown", () => (blocked = undefined), { capture: true, signal });
    window.addEventListener("blur", () => !untrack(creating.typed) && creating.close(), { signal });
    const uncover = calendar.cover(root);
    onCleanup(() => {
      calendar.followWindow(undefined);
      grown.disconnect();
      stop.abort();
      later();
      uncover();
    });
  });

  const entered = (event: KeyboardEvent) => {
    // While an input method puts a sign together, Enter belongs to it.
    if (event.key === "Enter" && (isComposingKey(event) || !creating.typed())) event.preventDefault();
  };
  return (
    <form
      ref={root}
      class="k2-tcal-window"
      popover="manual"
      role="dialog"
      aria-label={placeholder()}
      data-kind="new"
      onSubmit={(event) => {
        event.preventDefault();
        void creating.submit();
      }}
    >
      <input
        ref={input}
        class="k2-tcal-new-title"
        type="text"
        value={creating.title()}
        placeholder={placeholder()}
        aria-label={t().title}
        aria-invalid={creating.error() !== undefined ? "true" : undefined}
        maxLength={MOST_LETTERS}
        autocomplete="off"
        readOnly={creating.busy()}
        onInput={(event) => creating.setTitle(event.currentTarget.value)}
        onKeyDown={entered}
      />
      <Show when={creating.kinds().length > 1}>
        <SegmentedControl
          compact
          wide
          label={t().kind}
          value={creating.kind()}
          disabled={creating.busy()}
          options={creating.kinds().map((kind) => ({ value: kind, label: t()[kind] }))}
          onChange={(value) => {
            const kind = creating.kinds().find((one) => one === value);
            if (kind) creating.setKind(kind);
          }}
        />
      </Show>
      <Show when={calendar.props.onCreateMore}>
        <p>{creating.when()}</p>
      </Show>
      <Show when={creating.error()}>
        {(error) => (
          <p role="alert" data-bad="">
            {error()}
          </p>
        )}
      </Show>
      <div class="k2-tcal-window-foot">
        <Show when={calendar.props.onCreateMore} fallback={<span>{creating.when()}</span>}>
          <Button variant="text" disabled={creating.busy() || !creating.allowed()} onClick={creating.more}>
            {t().moreDetails}
          </Button>
        </Show>
        <Button variant="primary" type="submit" disabled={!creating.typed() || !creating.allowed()} busy={creating.busy()}>
          {t().create}
        </Button>
      </div>
    </form>
  );
};
