import { Inline } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";

export default function ItemHead(props: {
  /** The item's name, as `ItemTitle` draws it. */
  title: JSX.Element;
  mark: JSX.Element;
  meta: JSX.Element;
  actions: JSX.Element;
  children: JSX.Element;
}) {
  return (
    <header class="it-dhead" data-port="">
      <div class="it-top">
        <span class="it-mark">{props.mark}</span>
        {props.title}
        <div class="it-barrow">
          <Inline>{props.actions}</Inline>
        </div>
      </div>
      <Show when={props.meta}>
        <p class="it-ometa">{props.meta}</p>
      </Show>
      {props.children}
    </header>
  );
}
