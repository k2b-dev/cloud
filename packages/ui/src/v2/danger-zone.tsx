import { For, type JSX } from "solid-js";
import { ActionButton } from "./button";
import type { Action } from "./types";

/** One deed that cannot be taken back, such as deleting a space. */
export type DangerItem = {
  /** What the deed is, such as "Space löschen". */
  title: string;
  /** What it does and that it cannot be undone, such as "Löscht 41 offene Einträge … Das lässt sich nicht rückgängig machen." */
  text: JSX.Element;
  /** The deed: a framed button in the colour of wrong at the end. Ask with `Dialog.confirm` before it acts. */
  action: Action;
};

export type DangerZoneProps = {
  /** A name for the zone, such as "Gefahrenbereich", for assistive technology. */
  label: string;
  /** The deeds, each a row; one or a few. */
  items: readonly DangerItem[];
};

/**
 * The deeds of a page that cannot be taken back (delete, hand over, archive for good), at its end: a frame with a thin
 * edge in the colour of wrong, a row per deed with its title, its sentence and its button at the end, lines in the
 * same colour between the rows. On a narrow screen the words wrap beside the button, which keeps its place.
 */
export const DangerZone = (props: DangerZoneProps) => (
  <div class="k2-danger" data-k2-part="DangerZone" role="group" aria-label={props.label}>
    <For each={props.items}>
      {(item) => (
        <div class="k2-danger-row">
          <span class="k2-danger-words">
            <span class="k2-danger-title">{item.title}</span>
            <span class="k2-danger-text">{item.text}</span>
          </span>
          <ActionButton action={item.action} variant="secondary" />
        </div>
      )}
    </For>
  </div>
);
