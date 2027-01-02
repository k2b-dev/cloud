import { Popover } from "@k2b/ui/v2";
import { createSignal, type JSX, onMount, Show } from "solid-js";

/** A button of the strip that opens a panel: drawn here, because its colours are the strip's. */
export function StripPopover(props: {
  /** The heading of the panel. */
  title: string;
  /** The button's hint. */
  hint?: string;
  icon?: string;
  /** Small, in the line of words. */
  inline?: boolean;
  width?: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled?: boolean;
  content: JSX.Element;
  children: JSX.Element;
}) {
  let button: HTMLButtonElement | undefined;
  const [trigger, setTrigger] = createSignal<HTMLElement>();
  // The server knows no button to open the panel from, so the panel comes once the page is alive.
  onMount(() => setTrigger(button));
  return (
    <span class="nb-strip-pop" data-port>
      <button
        ref={button}
        type="button"
        class="nb-strip-btn"
        data-inline={props.inline ? "" : undefined}
        aria-haspopup="dialog"
        title={props.hint}
        disabled={props.disabled}
      >
        <Show when={props.icon}>{(icon) => <i class={`ti ti-${icon()}`} aria-hidden="true" />}</Show>
        {props.children}
        <i class="ti ti-chevron-down" aria-hidden="true" />
      </button>
      <Show when={trigger()}>
        {(element) => (
          <Popover
            trigger={element()}
            title={props.title}
            width={props.width}
            open={props.open}
            onOpenChange={props.onOpenChange}
            disabled={props.disabled}
            content={props.content}
          />
        )}
      </Show>
    </span>
  );
}
