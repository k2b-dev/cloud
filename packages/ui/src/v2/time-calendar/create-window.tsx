import { protectUnsavedInput } from "@k2b/ssr/nav";
import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { standAbove } from "../../internal/open-layers";
import { keyboardPlatform } from "../../intl/shortcut";
import { Button } from "../button";
import { confirm } from "../overlays";
import { SegmentedControl } from "../segmented";
import { useUnsavedMessages } from "../unsaved-messages";
import { useCalendar } from "./calendar";
import type { Creating } from "./creating";
import { editMessages } from "./edit-messages";
import { isInFront, isShown, onceCovered, onceHidden } from "./layers";
import type { Marks } from "./marks";
import { insidePage, isEscapeFor, placeOf } from "./small-windows";

const MOST_LETTERS = 300;
const FIELDS = "input, textarea, select, [contenteditable]";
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
  const calendar = useCalendar();
  let last: PointerEvent | undefined;
  /** Its button or finger has not let go yet. */
  let down = false;
  /** The calendar must hear no more of the last press. */
  let held: { frame: Element; letGo: () => void } | undefined;
  const holdBack: OpenProps["holdBack"] = (frame, letGo) => {
    if (down) held = { frame, letGo };
  };
  // It ends with its pointer and the click that belongs to it, and not with the window, which a key can close while the
  // button is down. A mouse clicks in the task in which it lets go, a finger or a pen later or not at all.
  onMount(() => {
    const stop = new AbortController();
    const options = { capture: true, signal: stop.signal };
    const pressed = (event: PointerEvent) => {
      last = event;
      down = true;
      held = undefined;
    };
    const end = () => {
      const ended = held;
      calendar.clock.after(0, () => {
        if (held === ended) held = undefined;
      });
    };
    const released = (event: PointerEvent) => {
      if (!down || last?.pointerId !== event.pointerId) return;
      down = false;
      if (!held) return;
      held.letGo();
      if (event.pointerType === "mouse" || event.type !== "pointerup") end();
    };
    const rest = (event: MouseEvent) => {
      if (!held || !(event.target instanceof Node && held.frame.contains(event.target))) return;
      // A click of the keyboard or of the page itself has no count.
      if (event.type === "click" && event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === "click" && !down) end();
    };
    document.addEventListener("pointerdown", pressed, options);
    for (const type of ["mousedown", "mouseup", "click", "dblclick", "contextmenu"] as const)
      document.addEventListener(type, rest, options);
    for (const type of ["pointerup", "pointercancel"] as const) document.addEventListener(type, released, options);
    // Let go outside of the window, where nobody told us.
    document.addEventListener("pointermove", (event) => !event.buttons && released(event), { ...options, passive: true });
    // Where that click never came, a key may open the menu.
    const key = () => {
      if (!down) held = undefined;
    };
    document.addEventListener("keydown", key, options);
    onCleanup(() => stop.abort());
  });
  return <Show when={creating.draft() !== undefined}>{<Open {...props} openedBy={last} holdBack={holdBack} />}</Show>;
};

type OpenProps = {
  creating: Creating;
  marks: Marks;
  /** The last press before the window opened, whose double click it outlasts. */
  openedBy?: PointerEvent;
  /** Keeps what still follows from a press that is down away from the calendar, and says when its pointer lets go. */
  holdBack: (frame: Element, letGo: () => void) => void;
};
const Open = (props: OpenProps) => {
  const calendar = useCalendar();
  const { creating, marks } = props;
  const t = () => editMessages(calendar.words().locale);
  const leave = useUnsavedMessages();
  const placeholder = () => (creating.kind() === "task" ? calendar.words().messages.newTask : calendar.words().messages.newEvent);
  let root!: HTMLFormElement;
  let input!: HTMLInputElement;

  onMount(() => {
    const frame = root.closest(".k2-tcal")!;
    root.showPopover();
    onCleanup(standAbove(root, () => root.matches(":popover-open") && isShown(root)));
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
    onCleanup(calendar.followWindow(root, place));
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

    let opener = props.openedBy;
    // The card of an entry or the list of a day that keys opened stands in front of this window, and not beside it.
    const beside = (event: Event) => event.target instanceof Element && !event.target.closest(".k2-tcal-window, [data-k2-toaster]");
    const letGo = () => {
      // Tab can have led out of the title meanwhile.
      if (!signal.aborted && isInFront(root)) input.focus({ preventScroll: true });
    };
    // A key or the page opened the window while something else was pressed. That press means nothing any more.
    props.holdBack(frame, letGo);
    const pressed = (event: PointerEvent) => {
      const second = isSecond(opener, event);
      opener = second ? event : undefined;
      if (!second && !beside(event)) return;
      if (!second && !untrack(creating.typed)) return creating.close();
      if (!(event.target instanceof Node && frame.contains(event.target))) return;
      // There is something to lose, so the calendar must not hear of it.
      event.preventDefault();
      event.stopPropagation();
      props.holdBack(frame, letGo);
      input.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", pressed, { capture: true, signal });
    // A click on nothing, such as the page around the calendar, has taken the focus along. Whoever marks words there needs it.
    const clicked = (event: MouseEvent) => {
      if (beside(event) && document.activeElement === document.body && document.getSelection()?.isCollapsed !== false) letGo();
    };
    document.addEventListener("click", clicked, { signal });
    const escape = (event: KeyboardEvent) => {
      if (!isEscapeFor(event, root)) return;
      event.preventDefault();
      creating.close(true);
    };
    document.addEventListener("keydown", escape, { signal });
    window.addEventListener("blur", () => !untrack(creating.typed) && creating.close(), { signal });
    // Alt and an arrow means "back" to the browser, and the text would be gone. On a Mac it goes from word to word in a field.
    const back = (event: KeyboardEvent) => {
      const { target, key } = event;
      if (!event.altKey || !key.startsWith("Arrow") || !(target instanceof Element) || !isShown(root)) return;
      if (keyboardPlatform() === "apple" && target.closest(FIELDS)) return;
      if (key === "ArrowLeft" || key === "ArrowRight" || frame.contains(target)) event.preventDefault();
    };
    document.addEventListener("keydown", back, { signal });
    // Every other way out of the page, such as a reload, a link or "back" of the browser itself, asks first.
    protectUnsavedInput({
      dirty: () => untrack(creating.typed),
      confirm: () => confirm({ title: leave().leaveQuestion, description: leave().lost({ count: 1 }), confirm: leave().leave }),
    });
    // The page hides the calendar: only a text is worth waiting for.
    createEffect(() => {
      if (!creating.typed()) onCleanup(onceHidden(calendar.clock, root, () => creating.close()));
    });
    onCleanup(
      onceCovered(root, () => {
        root.hidePopover();
        root.showPopover();
        input.focus({ preventScroll: true });
        follow();
      }),
    );
    const uncover = calendar.cover(root);
    onCleanup(() => {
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
      onMouseDown={(event) => {
        // A press on its words or its edge would take the focus out of the title, and the next letters would be lost.
        if (event.target instanceof Element && !event.target.closest("input, button, label")) event.preventDefault();
      }}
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
