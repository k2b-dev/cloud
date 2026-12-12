import { For, Show } from "solid-js";
import type { TileRecord } from "./tiles-model";

export type TileGridProps = {
  tiles: readonly TileRecord[];
  /** The record open beside or last opened: its tile carries the ring. */
  current?: string;
  /** The name of the grid for assistive technology, such as "Ersatzteile". */
  label: string;
};

/**
 * The records of a tiles view as cards (mockup `cloud-dev/grids-v2-neu` v19, part 2): the picture field 120 px high
 * (96 on the phone) with the chosen choice as a chip on it, the title, the first field quiet under it, the two further
 * fields at the foot. Each card is one link to its record. A drawing for a `Canvas` (`styles/grids-tiles.port.css`); it
 * imports nothing of v2, the screen places it.
 */
export default function TileGrid(props: TileGridProps) {
  return (
    <div class="gk">
      <ul class="gk-grid" aria-label={props.label}>
        <For each={props.tiles}>
          {(tile) => (
            <li>
              <a class="gk-card" href={tile.href} aria-current={tile.id === props.current ? "true" : undefined}>
                <span
                  class="gk-pic"
                  data-none={tile.picture === null ? "" : undefined}
                  style={tile.picture && "color" in tile.picture ? { "--c": tile.picture.color } : undefined}
                >
                  <Show
                    when={tile.picture && "src" in tile.picture ? tile.picture : undefined}
                    fallback={
                      <i class={`ti ti-${tile.picture && "icon" in tile.picture ? tile.picture.icon : "photo-off"}`} aria-hidden="true" />
                    }
                  >
                    {(picture) => <img src={picture().src} alt={picture().alt} loading="lazy" decoding="async" />}
                  </Show>
                  <Show when={tile.choice}>
                    {(choice) => (
                      <span class="gk-chip" data-color={choice().color}>
                        {choice().label}
                      </span>
                    )}
                  </Show>
                </span>
                <span class="gk-body">
                  <b class="gk-title">{tile.title}</b>
                  <Show when={tile.meta}>
                    {(meta) => (
                      <span class="gk-meta" data-mono={meta().mono ? "" : undefined}>
                        {meta().text}
                      </span>
                    )}
                  </Show>
                  <Show when={tile.foot[0] || tile.foot[1]}>
                    <span class="gk-foot">
                      <span data-tone={tile.foot[0]?.tone}>{tile.foot[0]?.text}</span>
                      <span data-tone={tile.foot[1]?.tone}>{tile.foot[1]?.text}</span>
                    </span>
                  </Show>
                </span>
              </a>
            </li>
          )}
        </For>
      </ul>
    </div>
  );
}
