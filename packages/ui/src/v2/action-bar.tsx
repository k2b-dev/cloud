import { For, Show } from "solid-js";
import { Button } from "./button";
import { Menu } from "./menu";

export type ActionBarAction = {
  /** The words of the action, such as "Antworten" or "In Mail öffnen". */
  label: string;
  /** Shorter words for the phone, where the bar spans the screen, such as "Öffnen" for "In Mail öffnen". */
  short?: string;
  /** A Tabler icon name before the words. */
  icon?: string;
  /** The one main action of the bar: filled blue, and on the phone it takes the room the others leave. At most one. */
  primary?: boolean;
  /** The keys that do the same, shown beside the words on a wide screen: "⌘↵". */
  keys?: string;
  /** On the phone the action moves into the bar's "…" menu; the main action and the others stay in sight. */
  folds?: boolean;
  /** The page the action opens, as a link. */
  href?: string;
  /** The deed; a press on the button passes its event (a modified click), an entry of the "…" menu none. */
  onClick?: (event?: MouseEvent) => void;
  /** The action cannot be taken now. */
  disabled?: boolean;
  /** The action is under way: a turning sign, no second press. */
  busy?: boolean;
};

export type ActionBarProps = {
  /** The name of the bar for assistive technology, such as "Aktionen für Rechnung 2026-118". */
  label: string;
  /** The actions in their order; the main one carries `primary`. */
  actions: readonly ActionBarAction[];
};

/**
 * The floating bar of the actions on one thing, such as a search hit in its preview: a light pill at the bottom of a
 * scrolling column, in the middle, on the surface of the `UnsavedBar` (look rule 12); the main action filled, the
 * others without a frame, each with the keys that do the same. Put it last in a column that scrolls in its own
 * flex column: it sticks 16 px above the column's bottom and keeps the room of its own height at the end, so scrolled
 * to the end the last line stands above it and it covers nothing. On the phone it spans the column above the safe
 * area, without keys; actions with `folds` move into its "…" menu.
 */
export const ActionBar = (props: ActionBarProps) => {
  const folding = () => props.actions.filter((action) => action.folds);
  return (
    <div class="k2-actionbar" data-k2-part="ActionBar" role="group" aria-label={props.label}>
      <For each={props.actions}>
        {(action) => (
          <span class="k2-actionbar-item" data-primary={action.primary ? "" : undefined} data-folds={action.folds ? "" : undefined}>
            <Button
              variant={action.primary ? "primary" : "ghost"}
              icon={action.icon}
              href={action.href}
              onClick={action.onClick && ((event) => action.onClick?.(event))}
              disabled={action.disabled}
              busy={action.busy}
              label={action.short ? action.label : undefined}
            >
              <span class="k2-actionbar-words">{action.label}</span>
              <Show when={action.short}>
                <span class="k2-actionbar-short">{action.short}</span>
              </Show>
              <Show when={action.keys}>
                <kbd class="k2-actionbar-keys" aria-hidden="true">
                  {action.keys}
                </kbd>
              </Show>
            </Button>
          </span>
        )}
      </For>
      <Show when={folding().length > 0}>
        <span class="k2-actionbar-more">
          <Menu
            items={folding().map((action) => ({
              label: action.label,
              icon: action.icon,
              href: action.href,
              disabled: action.disabled || action.busy,
              onClick: action.href ? undefined : () => action.onClick?.(),
            }))}
          />
        </span>
      </Show>
    </div>
  );
};
