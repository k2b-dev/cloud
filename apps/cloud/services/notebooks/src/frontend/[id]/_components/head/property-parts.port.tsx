import type { ValueKind } from "@k2b/editor/values";
import { useLocale } from "@k2b/ui";
import { For, type JSX } from "solid-js";
import { KIND_ICONS, PROPERTY_KINDS } from "../../../../lib/note-properties";
import { propertyMessages } from "../../../../lib/property-messages";
import { notePropertyMessages } from "./property-messages";

// Parts of the panels for properties, for the rows under the title and for the columns of a database.

/** The kinds as a grid of buttons; a press chooses one. */
export const PropertyKinds = (props: { chosen?: ValueKind; busy?: boolean; onPick: (kind: ValueKind) => void }) => {
  const locale = useLocale();
  const kinds = () => propertyMessages.resolve([locale()]).t;
  return (
    <fieldset class="nb-prop-kinds" aria-busy={props.busy}>
      <legend>{notePropertyMessages.resolve([locale()]).t.kind}</legend>
      <For each={PROPERTY_KINDS}>
        {(kind) => (
          <button
            type="button"
            class="nb-prop-choice"
            aria-pressed={props.chosen === undefined ? undefined : props.chosen === kind}
            disabled={props.busy}
            onClick={() => props.onPick(kind)}
          >
            <i class={`ti ti-${KIND_ICONS[kind]}`} aria-hidden="true" />
            {kinds()[kind]}
          </button>
        )}
      </For>
    </fieldset>
  );
};

export const PropertyChoice = (props: { icon: string; danger?: boolean; onClick: () => void; children: JSX.Element }) => (
  <button type="button" class="nb-prop-choice" data-danger={props.danger ? "" : undefined} onClick={() => props.onClick()}>
    <i class={`ti ti-${props.icon}`} aria-hidden="true" />
    {props.children}
  </button>
);
