import { Link, type LinkNavigateEvent } from "@k2b/ssr/nav";
import { For, Show } from "solid-js";
import { describeField, FIELD_ICONS, type Words } from "../describe";
import type { V2Words } from "../messages";
import type { Field } from "../model";

/** A field's type in words; a format the person types ("RE-2026-#####") in the mono face. */
export const WordsText = (props: { words: Words }) => (
  <For each={props.words}>{(part) => (part.mono ? <span class="gv-mono">{part.text}</span> : part.text)}</For>
);

export type FieldListProps = {
  t: V2Words;
  fields: Field[];
  open?: string;
  href: (field: string) => string;
  onOpen: (field: string, navigation: LinkNavigateEvent) => void;
  /** Makes a row draggable by its grip (stdlib `dnd`), with the keyboard too. */
  sortable: (element: HTMLElement, field: string) => void;
  /** The field a dragged row would land before or after. */
  over?: string;
};

/**
 * The fields of a table in their order (mockup part 4 A, `.flist`): the grip, the type's mark, the name, the type in
 * words and "Pflicht". A drawing placed inside the screen's `Canvas`; on the phone each row is two lines with a
 * chevron and opens the field as a page (part 4 F).
 */
export default function FieldList(props: FieldListProps) {
  return (
    <ul class="gv-flist" aria-label={props.t.fields}>
      <For each={props.fields}>
        {(field) => (
          <li
            class="gv-r"
            data-on={field.id === props.open ? "" : undefined}
            data-sys={field.type === "sequence" ? "" : undefined}
            data-over={props.over === field.id ? "" : undefined}
            ref={(element) => props.sortable(element, field.id)}
          >
            <span class="gv-grip" role="button" tabindex="0" aria-label={props.t.moveField({ name: field.name })}>
              <i class="ti ti-grip-vertical" aria-hidden="true" />
            </span>
            <Link
              class="gv-r-open"
              href={props.href(field.id)}
              aria-current={field.id === props.open ? "true" : undefined}
              onNavigate={(navigation) => props.onOpen(field.id, navigation)}
            >
              <span class="gv-mark gv-m24 gv-m28-phone">
                <i class={`ti ti-${FIELD_ICONS[field.type]}`} aria-hidden="true" />
              </span>
              <span class="gv-r-main">
                <span class="gv-nm">{field.name}</span>
                <span class="gv-ty">
                  <WordsText words={describeField(field, props.t)} />
                </span>
              </span>
              <span class="gv-flags">
                <Show when={field.required}>
                  <span class="gv-badge">{props.t.required}</span>
                </Show>
              </span>
              <i class="ti ti-chevron-right" aria-hidden="true" />
            </Link>
          </li>
        )}
      </For>
    </ul>
  );
}
