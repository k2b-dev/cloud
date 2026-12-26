import { Icon, Menu } from "@k2b/ui/v2";
import { onCleanup, onMount, Show } from "solid-js";
import { type Shape, shapeNames } from "../state";
import { shapeIcons } from "./marks";
import { useMessages } from "./messages";
import { useModel } from "./model";

/** The tool for all shapes. A press chooses it with the shape that it shows, and opens the menu with the others. */
export const ShapeTool = () => {
  const t = useMessages();
  const { marking, view } = useModel();
  let tile!: HTMLDivElement;
  onMount(() => {
    const choose = () => marking.tool() !== "shape" && marking.setTool("shape");
    tile.addEventListener("click", choose);
    onCleanup(() => tile.removeEventListener("click", choose));
  });
  const choose = (name: string) => {
    const shape = shapeNames.find((shape): shape is Shape => shape === name);
    if (shape) marking.setShape(shape);
  };
  return (
    <div ref={tile} class="luma-mark-shape" data-checked={marking.tool() === "shape" ? "" : undefined}>
      <Menu
        variant="ghost"
        items={[
          {
            title: "",
            choice: marking.shape(),
            onChoose: choose,
            items: shapeNames.map((shape) => ({ value: shape, label: t()[shape], icon: shapeIcons[shape] })),
          },
        ]}
      >
        <span class="luma-mark-tool">
          <Icon name={shapeIcons[marking.shape()]} />
          <Show when={!view.narrow()}>
            <span aria-hidden="true">{t().shape}</span>
          </Show>
          <span class="luma-unseen">{t().shapeTool({ shape: t()[marking.shape()], chosen: marking.tool() === "shape" })}</span>
        </span>
      </Menu>
    </div>
  );
};
