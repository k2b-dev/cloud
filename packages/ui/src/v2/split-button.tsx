import { Show } from "solid-js";
import { Button } from "./button";
import { Menu, type MenuEntry } from "./menu";
import { safeProps } from "./safe-props";
import type { Action } from "./types";

export type SplitButtonProps = {
  /** The main way, pressed most often, such as "Neue Aufgabe": its words, symbol and deed (`onClick` or `href`). */
  action: Omit<Action, "items" | "meta" | "forward">;
  /** The other ways, such as "Neuer Termin" and the templates. */
  items: readonly MenuEntry[];
  /** The name of the menu's button, such as "Weitere Arten anlegen"; it shows as its hint. */
  label: string;
  /** `primary` for the page's main action (one per page), framed (`secondary`) by default. */
  variant?: "primary" | "secondary";
  /**
   * The head's twin of `Workspace`'s `primary`: on the phone the floating button stands for the main way, so the head
   * keeps only the other ways, behind a "…" of their own. As `Button floats`.
   */
  floats?: boolean;
};

/**
 * A main action with a menu of the other ways beside it, such as "Neue Aufgabe ▾": two buttons joined into one shape,
 * each a Tab stop of its own, the main one pressed directly and the chevron opening the menu (Enter, Space, the arrow
 * down). With `floats` the phone shows the main way as the floating button and the other ways behind a "…" in the head,
 * so no way is lost.
 */
export const SplitButton = (incoming: SplitButtonProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  return (
    <span class="k2-split-btn" data-k2-part="SplitButton" data-split-floats={props.floats ? "" : undefined}>
      <Button
        variant={props.variant}
        icon={props.action.icon}
        href={props.action.href}
        onNavigate={props.action.onNavigate}
        onClick={props.action.onClick ? () => props.action.onClick?.() : undefined}
        disabled={props.action.disabled}
      >
        {props.action.label}
      </Button>
      <Menu variant={props.variant ?? "secondary"} icon="chevron-down" label={props.label} items={props.items} />
      <Show when={props.floats}>
        <Menu variant="ghost" icon="dots" label={props.label} items={props.items} />
      </Show>
    </span>
  );
};
