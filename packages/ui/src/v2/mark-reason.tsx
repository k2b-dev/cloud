import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { useTip } from "./behavior/tip";
import { PageLayer } from "./page-layer";

/**
 * Why a box cannot be chosen, as the tip of the box: on hover, on the keyboard focus of the box or of its row (the
 * opener of a `Row`, a row of a tree), and on a press, so a touch reads it too. The box itself is described by the same
 * words (`MarkCheck`), so the tip only shows them. Loaded by the first box that has a reason.
 */
export const MarkReason = (props: { box: HTMLInputElement; reason: string }) => {
  const [open, setOpen] = createSignal(false);
  const tip = useTip(() => ({ open: open(), onOpenChange: setOpen, toggleable: true }), "visual");
  onMount(() => onCleanup(tip.bindTrigger(props.box)));
  createEffect(() => {
    const row = props.box.closest<HTMLElement>("[data-tree-row], .k2-row");
    const own = row?.matches("[data-tree-row]") ? row : row?.querySelector<HTMLElement>(":scope > .k2-row-open");
    if (!own) return;
    const show = () => own.matches(":focus-visible") && setOpen(true);
    const hide = () => setOpen(false);
    const escape = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    own.addEventListener("focus", show);
    own.addEventListener("blur", hide);
    own.addEventListener("keydown", escape);
    if (own === document.activeElement) show();
    onCleanup(() => {
      own.removeEventListener("focus", show);
      own.removeEventListener("blur", hide);
      own.removeEventListener("keydown", escape);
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
