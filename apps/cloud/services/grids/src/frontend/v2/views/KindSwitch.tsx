import { For } from "solid-js";
import { kindIcon, VIEW_KINDS, type ViewKind } from "./view-kind";

export type KindSwitchProps = {
  /** The open view's kind. */
  kind: ViewKind;
  /** Where each kind leads: the same view shown as that kind (the server keeps the view's kind). */
  href: (kind: ViewKind) => string;
  /** The words of each kind ("Tabelle", "Kacheln", "Kalender") and of the group ("Art der Ansicht"). */
  labels: Record<ViewKind, string> & { group: string };
  /** Kinds this table cannot show yet, such as the calendar of a table without a date field. */
  unavailable?: readonly ViewKind[];
};

/**
 * The kind of the open view as one segment of three icon buttons (mockup `cloud-dev/grids-v2-neu` v19, parts 1–3,
 * `.kindsw`): table, tiles, calendar. It chooses a value of the view, so it is links with `aria-current`, never tabs;
 * a kind the table cannot show is dimmed and not a link. A drawing for a `Canvas` (`styles/grids-views.port.css`);
 * candidate for @k2b/ui (bauplan slice 8).
 */
export default function KindSwitch(props: KindSwitchProps) {
  return (
    <nav class="gw-kinds" aria-label={props.labels.group}>
      <For each={VIEW_KINDS}>
        {(kind) =>
          props.unavailable?.includes(kind) ? (
            <span class="gw-kind" aria-disabled="true" title={props.labels[kind]}>
              <i class={`ti ti-${kindIcon[kind]}`} aria-hidden="true" />
              <span class="gw-sr">{props.labels[kind]}</span>
            </span>
          ) : (
            <a class="gw-kind" href={props.href(kind)} aria-current={kind === props.kind ? "true" : undefined} title={props.labels[kind]}>
              <i class={`ti ti-${kindIcon[kind]}`} aria-hidden="true" />
              <span class="gw-sr">{props.labels[kind]}</span>
            </a>
          )
        }
      </For>
    </nav>
  );
}
