import { For, Show } from "solid-js";
import { fillsWindow, stagePath } from "./ComponentShowcase";
import type { ComponentPage } from "./collections";
import { showcases } from "./components";
import { Icon } from "./icons";
import { tilesOf } from "./tiles";

/** The first variant of a component as a picture. One that only shows while it is open runs in a small window. */
const Picture = (props: { slug: string }) => {
  const item = showcases[props.slug]!;
  const html = tilesOf(props.slug)[Object.keys(item.variants)[0]!];
  return (
    <Show
      when={html}
      fallback={
        <span class="ui-demo__picture" data-window={fillsWindow(item) ? "whole" : "part"}>
          <iframe title={props.slug} tabindex={-1} loading="lazy" src={`${stagePath}/${props.slug}`} />
        </span>
      }
    >
      {(picture) => <span class="k2-ui ui-demo__picture" data-place={item.place} innerHTML={picture()} />}
    </Show>
  );
};

/** The components of a topic as pictures with their names. The examples are inert; one link covers each card. */
export const ComponentGrid = (props: { components: readonly ComponentPage[] }) => (
  <div class="ui-component-grid ui-component-grid--live">
    <For each={props.components}>
      {(part) => (
        <div class="ui-component-card">
          <div class="ui-component-sample" inert aria-hidden="true">
            <Picture slug={part.slug} />
          </div>
          <a class="ui-show__caption" href={part.href}>
            {part.label}
            <Icon name="arrow" />
          </a>
        </div>
      )}
    </For>
  </div>
);
