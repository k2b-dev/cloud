import { createMemo, For, type JSX, Show } from "solid-js";
import { isV2Block } from "./BlockKinds";
import { BlockLeaf } from "./BlockTree";
import type { Block } from "./schema";

export type WidgetBlockTreeProps = {
  blocks: readonly Block[];
  /** The owning application's colour, for marks and ticks without a colour of their own. */
  accent?: string;
  locale: string;
  timeZone: string;
};

/**
 * The blocks of a widget in a dashboard tile. The tile lays out its own body from top to bottom: the v2 kinds stand in
 * it one after another, exactly as the tile's own rows; every other block stands on the tile's text edge, without the
 * six-column grid. A module of its own, so the places that draw a view in a conversation load none of it.
 */
export function WidgetBlockTree(props: WidgetBlockTreeProps): JSX.Element {
  // Neighbours of the same scope stand together.
  const groups = createMemo(() => {
    const result: Block[][] = [];
    props.blocks.forEach((block, index) => {
      const previous = props.blocks[index - 1];
      if (previous && isV2Block(previous) === isV2Block(block)) result.at(-1)!.push(block);
      else result.push([block]);
    });
    return result;
  });
  const leaf = (block: Block) => (
    <BlockLeaf block={block} host="widget" locale={props.locale} timeZone={props.timeZone} accent={props.accent} />
  );
  return (
    <For each={groups()}>
      {(group) => (
        <Show when={!isV2Block(group[0]!)} fallback={<For each={group}>{leaf}</For>}>
          <div class="cloud-blocks" data-host="widget">
            <For each={group}>
              {(block) => (
                <div class="cloud-blocks__cell" data-kind={block.kind}>
                  {leaf(block)}
                </div>
              )}
            </For>
          </div>
        </Show>
      )}
    </For>
  );
}
