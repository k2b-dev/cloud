import { type Accessor, createMemo, For, type JSX } from "solid-js";
import type { HeadHeading } from "./note-head";

/**
 * Draws something for each heading. While others write, a heading keeps its element and only its words change, so the
 * focus, a list that is open and a press that has begun stay.
 */
export function EachHeading(props: { headings: readonly HeadHeading[]; children: (heading: Accessor<HeadHeading>) => JSX.Element }) {
  const byKey = createMemo(() => new Map(props.headings.map((heading) => [heading.key, heading])));
  return (
    <For each={props.headings.map((heading) => heading.key)}>
      {(key) => props.children(createMemo<HeadHeading>((before) => byKey().get(key) ?? before, byKey().get(key)!))}
    </For>
  );
}
