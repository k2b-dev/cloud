import type { LinkProps } from "@k2b/ssr/nav";
import type { Action } from "@k2b/ui/v2";
import { type Accessor, createMemo, For, type JSX } from "solid-js";

/** A deed in the head of the open chat: a button, pressed while it is on, turning while it runs. */
export type ChatHeadButton = Action & {
  /** Which deed it is, the same while its words and state change: the head keeps its element, and so its focus. */
  key?: string;
  pressed?: boolean;
  beforeNavigate?: LinkProps["beforeNavigate"];
  busy?: boolean;
  words?: boolean;
  keep?: boolean;
};

/**
 * The head's deeds by their key: a detail computed anew (the chat renamed live, its state changed) updates a deed's
 * button in place instead of making a new one, so the focus on it stays.
 */
export function HeadButtons(props: {
  buttons: readonly ChatHeadButton[] | undefined;
  /** Reads the deed through the accessor, so its button follows the deed's changes. */
  children: (button: Accessor<ChatHeadButton>) => JSX.Element;
}): JSX.Element {
  const keyOf = (button: ChatHeadButton) => button.key ?? button.label;
  const keys = createMemo(() => (props.buttons ?? []).map(keyOf), undefined, {
    equals: (a, b) => a.length === b.length && a.every((key, index) => key === b[index]),
  });
  return (
    <For each={keys()}>
      {(key) => {
        const button = createMemo<ChatHeadButton>(
          (previous) => props.buttons?.find((each) => keyOf(each) === key) ?? previous,
          props.buttons!.find((each) => keyOf(each) === key)!,
        );
        return props.children(button);
      }}
    </For>
  );
}
