// PORT of the approved mockup cloud-dev/w8-rest v4 (MOCKUP-PORT STANDARD, 29.11.): the drawings of the start page that
// v2 has no default for yet, with the mockup's markup and classes (styles/start.port.css). They are drawings: the screen
// places each one in a `Canvas` and hands in the v2 parts they show (a stack of faces, a button) as slots.
import type { WidgetFigureBlock, WidgetListItem } from "@k2b/cloud/contracts";
import { For, type JSX, Show } from "solid-js";

/** A data colour for the drawings' `--k` (only `#rrggbb`, as the widget contract allows). */
const dataColor = (color: string | undefined) => (color && /^#[0-9a-fA-F]{6}$/.test(color) ? { "--k": color } : undefined);

/** A widget names its symbols as Tabler classes (`ti ti-calendar`); the drawing takes the class as it is. */
const iconClass = (icon: string | undefined) => (icon?.startsWith("ti ") ? icon : `ti ti-${icon || "link"}`);

/**
 * Heute: one row per appointment, its time in front, a stroke in its colour, its people at the end; an appointment that
 * is over is quieter, the one running now tinted.
 */
export const AgendaRows = (props: { items: readonly WidgetListItem[]; people: (item: WidgetListItem) => JSX.Element }) => (
  <div class="db-port" role="list">
    <For each={props.items}>
      {(item) => (
        <div class="db-ev" role="listitem" data-state={item.state} style={dataColor(item.color)}>
          <span class="t">{item.time ?? ""}</span>
          <span class="bar" aria-hidden="true" />
          <span>
            <Show when={item.href} fallback={<span class="nm">{item.label}</span>}>
              {(href) => (
                <a class="nm" href={href()}>
                  {item.label}
                </a>
              )}
            </Show>
            <Show when={item.sub ?? item.meta}>{(sub) => <span class="sub">{sub()}</span>}</Show>
          </span>
          <span>{props.people(item)}</span>
        </div>
      )}
    </For>
  </div>
);

/**
 * Schichten: one row per shift with its time after the name, its staff as ticks (open places outlined) and the count
 * beside them, amber where someone is missing.
 */
export const ShiftRows = (props: {
  items: readonly WidgetListItem[];
  accent?: string;
  /** The ticks' words for assistive technology, such as "3 von 4 besetzt". */
  said: (filled: number, total: number) => string;
}) => (
  <div class="db-port" role="list" style={dataColor(props.accent)}>
    <For each={props.items}>
      {(item) => {
        const units = item.units ?? { filled: 0, total: 0 };
        return (
          <div class="db-shift" role="listitem">
            <span class="nm">
              <Show when={item.href} fallback={item.label}>
                {(href) => <a href={href()}>{item.label}</a>}
              </Show>
              <Show when={item.meta}>
                <span class="t">{item.meta}</span>
              </Show>
            </span>
            <span class="db-ticks" role="img" aria-label={props.said(units.filled, units.total)}>
              <For each={Array.from({ length: units.total }, (_, index) => index < units.filled)}>
                {(filled) => <i data-open={filled ? undefined : ""} />}
              </For>
            </span>
            <span class="n" data-short={units.filled < units.total ? "" : undefined} aria-hidden="true">
              {units.filled}/{units.total}
            </span>
          </div>
        );
      }}
    </For>
  </div>
);

export type ShortcutPlace = { id: string; title: string; icon: string; href: string; color?: string };

/**
 * The person's own places in one quiet line, each with its tinted sign; while the board is arranged each place carries
 * its remove button (a slot) in the same line, so nothing moves. The last slot adds a place.
 */
export const ShortcutLine = (props: {
  label: string;
  places: readonly ShortcutPlace[];
  editing: boolean;
  remove: (place: ShortcutPlace) => JSX.Element;
  add: JSX.Element;
}) => (
  <nav class="db-port db-short" aria-label={props.label}>
    <For each={props.places}>
      {(place) => (
        <span class="db-place">
          <a href={place.href} tabindex={props.editing ? -1 : undefined}>
            <span class="db-mark" style={dataColor(place.color)} aria-hidden="true">
              <i class={iconClass(place.icon)} />
            </span>
            {place.title}
          </a>
          <Show when={props.editing}>{props.remove(place)}</Show>
        </span>
      )}
    </For>
    {props.add}
  </nav>
);

/** Where a value stands on its scale, in percent from the start. */
const at = (value: number, min: number, max: number) => ((Math.min(Math.max(value, min), max) - min) / (max - min)) * 100;

/**
 * Wetter: the one figure (the temperature now) with its sign, a line of words, today's range on the one scale of every
 * temperature (coloured by the widget's stops, read along the range), and a quiet foot.
 */
export const FigureTile = (props: { block: WidgetFigureBlock }) => {
  const range = props.block.range;
  const span = () => {
    if (!range) return undefined;
    const low = at(Math.min(range.low, range.high), range.min, range.max);
    const high = at(Math.max(range.low, range.high), range.min, range.max);
    // the stops' colours along the range itself: a stop's place relative to the range (outside 0–100 % is fine)
    const width = Math.max(high - low, 0.0001);
    const stops = (range.stops ?? [])
      .filter((stop) => /^#[0-9a-fA-F]{6}$/.test(stop.color))
      .map((stop) => `${stop.color} ${((at(stop.at, range.min, range.max) - low) / width) * 100}%`);
    return {
      left: `${low}%`,
      right: `${100 - high}%`,
      ...(stops.length > 1 ? { background: `linear-gradient(90deg, ${stops.join(", ")})` } : {}),
    };
  };
  return (
    <div class="db-port db-figure">
      <div class="fig">
        <Show when={props.block.icon}>
          <i class={iconClass(props.block.icon)} aria-hidden="true" />
        </Show>
        {props.block.value}
      </div>
      <Show when={props.block.text}>
        <div class="sline">{props.block.text}</div>
      </Show>
      <Show when={range}>
        <div class="wrange" role="img" aria-label={range?.label}>
          <i style={span()} />
        </div>
      </Show>
      <Show when={props.block.foot}>
        <div class="small-foot">{props.block.foot}</div>
      </Show>
    </div>
  );
};
