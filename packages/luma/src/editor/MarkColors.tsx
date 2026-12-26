import { Icon, Popover, TileButton } from "@k2b/ui/v2";
import { createSignal, createUniqueId, For, Show } from "solid-js";
import { colorName, markColors } from "./marks";
import { useMessages } from "./messages";

/** A color as a dot, as a ring when it is that of a line, or the sign for none. */
const Swatch = (props: { color: string | null; ring?: boolean }) => (
  <Show when={props.color} fallback={<Icon name="ban" />}>
    {(color) => (
      <span
        class="luma-swatch"
        data-ring={props.ring ? "" : undefined}
        style={props.ring ? { "border-color": color() } : { background: color() }}
      />
    )}
  </Show>
);

type Choice = {
  color: string | null;
  onChange: (color: string | null) => void;
  /** Whether it is the color of a line. */
  ring?: boolean;
  /** Offers "None" as well. */
  none?: boolean;
};
const offered = (none?: boolean): readonly (string | null)[] => [...(none ? [null] : []), ...markColors.map(({ color }) => color)];

/** The colors side by side, for one of the groups beside the photo. */
export const ColorTiles = (props: Choice) => {
  const t = useMessages();
  const name = createUniqueId();
  return (
    <For each={offered(props.none)}>
      {(color) => (
        <TileButton
          type="radio"
          labelHidden
          name={name}
          value={color ?? ""}
          label={colorName(t(), color)}
          visual={<Swatch color={color} ring={props.ring} />}
          checked={props.color === color}
          onChange={() => props.onChange(color)}
        />
      )}
    </For>
  );
};

/** The colors behind a button, where a narrow place has no room for those of the line and of the fill side by side. */
export const ColorChoice = (props: Choice & { title: string; word: string }) => {
  const t = useMessages();
  const [open, setOpen] = createSignal(false);
  return (
    <Popover
      title={props.title}
      variant="ghost"
      open={open()}
      onOpenChange={setOpen}
      content={
        <div class="luma-choices luma-paints">
          <For each={offered(props.none)}>
            {(color) => (
              <TileButton
                label={colorName(t(), color)}
                visual={<Swatch color={color} ring={props.ring} />}
                pressed={props.color === color}
                onClick={() => {
                  setOpen(false);
                  props.onChange(color);
                }}
              />
            )}
          </For>
        </div>
      }
    >
      <span class="luma-mark-paint">
        <Swatch color={props.color} ring={props.ring} />
        <span aria-hidden="true">{props.word}</span>
        <span class="luma-unseen">
          {props.title}: {colorName(t(), props.color)}
        </span>
      </span>
    </Popover>
  );
};
