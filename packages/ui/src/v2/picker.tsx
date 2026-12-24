import { createEffect, createSignal, type JSX, mergeProps, on, onCleanup, onMount, Show } from "solid-js";
import { useUiMessages } from "../intl/messages";
import { usePopover } from "./behavior/overlays";
import { useControlMessages } from "./control-messages";
import type { SelectOption } from "./controls";
import type { LookupItem } from "./list-query";
import type { LookupLoad, LookupResolve } from "./lookup-search";
import { TriggerFace } from "./menu";
import { usePhone } from "./phone";
import { safeProps } from "./safe-props";
import { loadSearchLive, SelectSearch } from "./select-search";
import { whenIdle } from "./select-values";

export type PickerProps = {
  label: string;
  placeholder: string;
  noResults?: string;
  disabled?: boolean;
  limit?: number;
  value: readonly string[];
  onChange: (values: string[]) => void;
  /** The current value as it stands on the page, also before the page wakes. */
  children: JSX.Element;
} & (
  | { options: readonly (string | SelectOption)[]; load?: never }
  | { load: LookupLoad; known?: readonly LookupItem[]; resolve?: LookupResolve; options?: never }
);

/** Change several values on the value itself. The first search runs with an empty query on opening. */
export const Picker = (incoming: PickerProps) => {
  const props = safeProps(incoming);
  const phone = usePhone();
  const t = useControlMessages();
  const words = useUiMessages();
  const [Live, setLive] = createSignal<typeof import("./select-search-live").SelectSearchLive>();
  const [failed, setFailed] = createSignal(false);
  let gone = false;
  onCleanup(() => {
    gone = true;
  });
  const reach = () => {
    if (gone || Live() || props.disabled) return;
    setFailed(false);
    loadSearchLive().then(
      (module) => {
        if (!gone) setLive(() => module.SelectSearchLive);
      },
      () => {
        if (!gone) setFailed(true);
      },
    );
  };
  onMount(() => whenIdle(reach));
  let trigger: HTMLElement | undefined;
  const [open, setOpen] = createSignal(false);
  const [offset, setOffset] = createSignal({ side: 0, align: 0 }, { equals: (a, b) => a.side === b.side && a.align === b.align });
  const pop = usePopover(() => ({
    presentation: phone() ? "sheet" : "popover",
    open: open(),
    onOpenChange: (next) => {
      if (next) reach();
      setOpen(next);
    },
  }));
  createEffect(() => {
    if (props.disabled) setOpen(false);
  });
  const place = (panel: HTMLElement) => {
    // The first face sits 3 px inside its chip. Keep the list at its opening line as the chips wrap.
    let firstHeight: number | undefined;
    const measure = () => {
      if (!trigger || phone()) return;
      const box = trigger.getBoundingClientRect();
      const face = trigger.querySelector(".k2-av, .k2-chip") ?? trigger.querySelector(".k2-icon");
      const at = face?.getBoundingClientRect() ?? box;
      const inset = face?.matches(".k2-av") ? 11 : 8;
      const height = panel.querySelector(".k2-picker-field")?.clientHeight;
      if (height) firstHeight ??= height;
      const growth = (height ?? 0) - (firstHeight ?? 0);
      setOffset({
        side: Math.max(8 - box.bottom, Math.min(32, box.height) / 2 - box.height - 20 - growth),
        align: (getComputedStyle(trigger).direction === "rtl" ? box.right - at.right : at.left - box.left) - inset,
      });
    };
    // A new place gives the panel other room and can resize it, so it never moves inside a resize delivery.
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const observer = new ResizeObserver(later);
    observer.observe(panel);
    if (trigger) observer.observe(trigger);
    // A choice can wrap the chips. The panel places itself in the next frame, so it hears of that before the frame.
    createEffect(
      on(
        () => props.value,
        () => queueMicrotask(measure),
        { defer: true },
      ),
    );
    onCleanup(() => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    });
    measure();
  };
  const select = mergeProps(props, { multiple: true as const, search: true as const });
  return (
    <>
      <pop.Trigger
        ref={(el: HTMLElement) => {
          trigger = el;
        }}
        class="k2-btn"
        data-k2-part="Button"
        data-variant="text"
        data-menu=""
        disabled={props.disabled}
        onPointerEnter={reach}
        onFocus={reach}
      >
        <TriggerFace prefix={props.label} label={props.children} iconOnly={false} chevron />
      </pop.Trigger>
      <pop.Popup
        ref={place}
        class="k2-pop k2-picker"
        data-k2-part="Picker"
        aria-label={props.label}
        side="bottom"
        align="start"
        sideOffset={offset().side}
        alignOffset={offset().align}
        collisionPadding={8}
      >
        <Show
          when={Live()}
          fallback={
            <Show when={failed()}>
              <p class="k2-select-note">
                {t().pickerFailed}{" "}
                <button type="button" class="k2-select-retry" onClick={reach}>
                  {words().retry}
                </button>
              </p>
            </Show>
          }
        >
          {(live) => <SelectSearch select={select} picker={live()} />}
        </Show>
      </pop.Popup>
    </>
  );
};
