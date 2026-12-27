import { Icon, TileButton } from "@k2b/ui/v2";
import { createUniqueId, For, type JSX, Match, Show, Switch } from "solid-js";
import { FontChoice } from "./FontChoice";
import { LayerList } from "./LayerList";
import { ColorChoice, ColorTiles } from "./MarkColors";
import { type MarkTool, markSizes, markTools, withColor } from "./marks";
import { useMessages } from "./messages";
import { useModel } from "./model";
import { ShapeTool } from "./ShapeTool";

/** What a new mark looks like, and the list of all marks. Colors, size and font are those of the selected mark as well. */
export const MarkPanel = () => {
  const t = useMessages();
  const { marking, view } = useModel();
  const name = createUniqueId();
  const Group = (props: { title: string; class: string; children: JSX.Element }) => (
    <section class="luma-section">
      <Show when={!view.narrow()}>
        <h3>{props.title}</h3>
      </Show>
      <div class={props.class} role="radiogroup" aria-label={props.title}>
        {props.children}
      </div>
    </section>
  );
  /** The two colors of a shape. */
  const parts = [
    { part: "color", title: "lineColor", word: "line", ring: true },
    { part: "fill", title: "fillColor", word: "fill", ring: false },
  ] as const;
  return (
    <>
      <section class="luma-section">
        <div class="luma-mark-tools" role="group" aria-label={t().tool}>
          <For each={markTools}>
            {({ tool, icon }) => (
              <Show when={tool !== "shape"} fallback={<ShapeTool />}>
                <TileButton<MarkTool>
                  type="radio"
                  labelHidden
                  name={`${name}-tool`}
                  value={tool}
                  label={t()[tool]}
                  visual={
                    <span class="luma-mark-tool">
                      <Icon name={icon} />
                      <Show when={!view.narrow()}>{t()[tool]}</Show>
                    </span>
                  }
                  checked={marking.tool() === tool}
                  onChange={marking.setTool}
                />
              </Show>
            )}
          </For>
        </div>
        <Show when={!view.narrow() && !view.low()}>
          <span class="luma-hint">{marking.hint()}</span>
        </Show>
      </section>
      <div class="luma-mark-look">
        <Show when={marking.kind() === "text"}>
          <section class="luma-section">
            <Show when={!view.narrow()}>
              <h3>{t().font}</h3>
            </Show>
            <FontChoice />
          </section>
        </Show>
        <Switch
          fallback={
            <Group title={t().color} class="luma-mark-colors">
              <ColorTiles color={marking.color()} onChange={(color) => color && marking.setColor(color)} />
            </Group>
          }
        >
          <Match when={marking.kind() === "shape"}>
            <For each={parts}>
              {({ part, title, word, ring }) => {
                const color = () => marking.colors()[part];
                const change = (color: string | null) => marking.setColors(withColor(marking.colors(), part, color));
                return (
                  <Show
                    when={view.narrow()}
                    fallback={
                      <Group title={t()[title]} class="luma-mark-colors">
                        <ColorTiles none ring={ring} color={color()} onChange={change} />
                      </Group>
                    }
                  >
                    <section class="luma-section">
                      <ColorChoice none ring={ring} title={t()[title]} word={t()[word]} color={color()} onChange={change} />
                    </section>
                  </Show>
                );
              }}
            </For>
          </Match>
        </Switch>
        <Group title={t().size} class="luma-mark-sizes">
          <For each={markSizes}>
            {({ dot, name: word }, index) => (
              <TileButton
                type="radio"
                labelHidden
                name={`${name}-size`}
                value={word}
                label={t()[word]}
                visual={<span class="luma-mark-dot" style={{ width: `${dot}px`, height: `${dot}px` }} />}
                checked={marking.size() === index()}
                // The size is that of the line.
                disabled={!marking.hasSize()}
                onChange={() => marking.setSize(index())}
              />
            )}
          </For>
        </Group>
      </div>
      <LayerList />
    </>
  );
};
