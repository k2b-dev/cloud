import { Icon } from "@k2b/ui/v2";
import { For, Show } from "solid-js";

// PORT (styled by `styles/folder.port.css`, placed inside a `Canvas`): the way to the place a move or copy goes to
// (cloud-dev/files-v2-mockup v4, image 08), a band between lines under the dialog's head. Every step but the last one
// goes back there; the last one is where the person stands.

export type Crumb = { label: string; icon?: string; onGo: () => void };

export function DestinationCrumbs(props: { label: string; crumbs: readonly Crumb[] }) {
  return (
    <nav class="fz-crumbs" data-port aria-label={props.label}>
      <ol>
        <For each={props.crumbs}>
          {(crumb, index) => (
            <li>
              <Show when={index() > 0}>
                <span class="fz-crumbs-sep" aria-hidden="true">
                  <Icon name="chevron-right" />
                </span>
              </Show>
              <Show
                when={index() < props.crumbs.length - 1}
                fallback={
                  <span aria-current="location">
                    <Show when={crumb.icon}>{(icon) => <Icon name={icon()} />}</Show>
                    {crumb.label}
                  </span>
                }
              >
                <button type="button" onClick={() => crumb.onGo()}>
                  <Show when={crumb.icon}>{(icon) => <Icon name={icon()} />}</Show>
                  {crumb.label}
                </button>
              </Show>
            </li>
          )}
        </For>
      </ol>
    </nav>
  );
}
