import { createEffect, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { useTip } from "./behavior/tip";
import { PageLayer } from "./page-layer";

/**
 * Why a box cannot be chosen, as the tip of the box: on hover, on the keyboard focus of the box or of its row (the
 * opener of a `Row`, a row of a tree) and their Space, and on a press, so a touch reads it too. The box itself is
 * described by the same words (`MarkCheck`), so the tip only shows them. Loaded by the first box that has a reason.
 * A disabled `Button` with its `reason` shows it the same way (`alone`).
 */
export const MarkReason = (props: {
  box: HTMLElement;
  reason: string;
  /** The box was pressed while this part was on its way: it opens at once. */
  asked: boolean;
  /** A button's reason: only its own hover, focus and press show it, never its row's focus. */
  alone?: boolean;
}) => {
  // what asked before this part was there gets its answer now: a press, or the keyboard on the box (its row: below)
  const [open, setOpen] = createSignal(untrack(() => props.asked || props.box.matches(":focus-visible")));
  const tip = useTip(() => ({ open: open(), onOpenChange: setOpen, closeOnPress: false }), "visual");
  const show = () => setOpen(true);
  const hide = () => setOpen(false);
  onMount(() => {
    onCleanup(tip.bindTrigger(props.box));
    // a press on the box chooses nothing, so it says why; a tap has no hover
    props.box.addEventListener("click", show);
    onCleanup(() => props.box.removeEventListener("click", show));
  });
  createEffect(() => {
    // a button shows its reason as its hint until this tip is there; now the tip says it, once
    if (props.alone && props.reason) props.box.removeAttribute("title");
    if (props.alone) return;
    const row = props.box.closest<HTMLElement>("[data-tree-row], .k2-row");
    const own = row?.matches("[data-tree-row]") ? row : row?.querySelector<HTMLElement>(":scope > .k2-row-open");
    if (!own) return;
    const focus = () => own.matches(":focus-visible") && show();
    // Space would choose the row: it says why it does not
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
      else if (event.key === " ") show();
    };
    own.addEventListener("focus", focus);
    own.addEventListener("blur", hide);
    own.addEventListener("keydown", keys);
    if (own === document.activeElement) focus();
    onCleanup(() => {
      own.removeEventListener("focus", focus);
      own.removeEventListener("blur", hide);
      own.removeEventListener("keydown", keys);
    });
  });
  return (
    <PageLayer from={() => props.box}>
      <tip.Popup class="k2-tip" data-k2-part="Popover" side="top" sideOffset={6} collisionPadding={8} aria-hidden="true">
        {props.reason}
      </tip.Popup>
    </PageLayer>
  );
};
