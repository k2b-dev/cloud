import { createMemo, For, type JSX, Show } from "solid-js";
import { isV2Block, V2Block } from "./BlockKinds";
import { BlockLeaf } from "./BlockTree";
import type { ViewFormHost } from "./forms";
import type { Block } from "./schema";

export type WidgetBlockTreeProps = {
  blocks: readonly Block[];
  /** The owning application's colour, for marks and ticks without a colour of their own. */
  accent?: string;
  locale: string;
  timeZone: string;
  /** Where the view's one form is answered; the dashboard replaces the view with the answer. */
  form?: ViewFormHost;
};

/**
 * The blocks of a widget in a dashboard tile. The tile lays out its own body from top to bottom: the v2 kinds stand in
 * it one after another, exactly as the tile's own rows, in its v2 scope and with its app's colour; every other block
 * stands on the tile's text edge, without the six-column grid, as in a conversation. A module of its own, so the places
 * that draw a view in a conversation load none of it.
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
  const leaf = (block: Block) =>
    isV2Block(block) ? (
      <V2Block block={block} accent={props.accent} locale={props.locale} />
    ) : block.kind === "Section" ? (
      <section class="cloud-blocks__section" aria-label={block.title}>
        <h4 class="cloud-blocks__title">
          <Show when={block.icon}>{(icon) => <i class={icon()} aria-hidden="true" />}</Show>
          {block.title}
        </h4>
        <Show when={block.description}>{(description) => <p class="cloud-blocks__hint">{description()}</p>}</Show>
        <WidgetBlockTree blocks={block.children} accent={props.accent} locale={props.locale} timeZone={props.timeZone} form={props.form} />
      </section>
    ) : (
      <BlockLeaf block={block} host="result" locale={props.locale} timeZone={props.timeZone} form={props.form} />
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
