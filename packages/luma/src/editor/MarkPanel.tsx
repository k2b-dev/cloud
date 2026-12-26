import { Icon, TileButton } from "@k2b/ui/v2";
import { createUniqueId, For, type JSX, Show } from "solid-js";
import { LayerList } from "./LayerList";
import { type MarkTool, markColors, markSizes, markTools } from "./marks";
import { useMessages } from "./messages";
import { useModel } from "./model";

/** What a new mark looks like, and the list of all marks. Color and size are those of the selected mark as well. */
export const MarkPanel = () => {
  const t = useMessages();
  const { marking, view } = useModel();
  const name = createUniqueId();
  const hint = () => (marking.selected() ? t().selectedHint : marking.tool() === "text" ? t().textHint : t().drawHint);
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
  return (
    <>
      <section class="luma-section">
        <div class="luma-mark-tools" role="radiogroup" aria-label={t().tool}>
          <For each={markTools}>
            {({ tool, icon }) => (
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
            )}
          </For>
        </div>
        <Show when={!view.narrow() && !view.low()}>
          <span class="luma-hint">{hint()}</span>
        </Show>
      </section>
      <div class="luma-mark-look">
        <Group title={t().color} class="luma-mark-colors">
          <For each={markColors}>
            {({ color, name: word }) => (
              <TileButton
                type="radio"
                labelHidden
                name={`${name}-color`}
                value={color}
                label={t()[word]}
                visual={<span class="luma-swatch" style={{ background: color }} />}
                checked={marking.color() === color}
                onChange={marking.setColor}
              />
            )}
          </For>
        </Group>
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
