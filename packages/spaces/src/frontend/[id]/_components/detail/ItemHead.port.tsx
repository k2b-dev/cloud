import { Inline, Text } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";

export default function ItemHead(props: {
  space: string;
  title: string;
  mark: JSX.Element;
  meta: JSX.Element;
  actions: JSX.Element;
  children: JSX.Element;
}) {
  return (
    <header class="it-dhead" data-port="">
      <div class="it-barrow">
        <Text icon="briefcase" muted title={props.space}>
          {props.space}
        </Text>
        <Inline>{props.actions}</Inline>
      </div>
      <div class="it-top">
        <span class="it-mark">{props.mark}</span>
        <div>
          <h2 class="it-h1" tabIndex={-1}>
            {props.title}
          </h2>
          <Show when={props.meta}>
            <p class="it-ometa">{props.meta}</p>
          </Show>
        </div>
      </div>
      {props.children}
    </header>
  );
}
