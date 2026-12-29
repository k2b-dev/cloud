import { createEffect, createMemo, createSignal, For, type JSX, on, Show } from "solid-js";
import { Icon } from "./icon";
import type { LightboxItem } from "./lightbox";
import { useLightboxMessages } from "./lightbox-frame-messages";
import { useKeyTips } from "./lightbox-keys";
import { fileSign } from "./lightbox-sign";
import { ActionMenu, type MenuEntry } from "./menu";
import { tipText } from "./tips";

/** From this many files on, each small picture on the strip carries its number: more files than the strip shows. */
export const NUMBERED = 10;

/** The files around the shown one, and where it stands among them. The arrow keys, Home and End walk the small pictures. */
export const LightboxStrip = (props: {
  items: readonly LightboxItem[];
  index: number;
  /** How many files it shows at once. */
  size: number;
  /** The bar beside the tools. Its ends are the first and the last file; the arrows stand beside the file. */
  floating: boolean;
  /** The arrow keys go to the other files too; in a video they seek. */
  keys: boolean;
  /** Every file, for the menu of the count. */
  files: readonly MenuEntry[];
  onChoose: (index: number) => void;
}): JSX.Element => {
  const t = useLightboxMessages();
  const { tip } = useKeyTips();
  let strip!: HTMLElement;
  const [roving, setRoving] = createSignal<number>();
  const pointer = () => roving() ?? props.index;
  createEffect(
    on(
      () => props.index,
      () => setRoving(undefined),
    ),
  );
  const shown = createMemo(() => {
    const count = props.items.length;
    const size = Math.min(count, props.size);
    const middle = pointer() - Math.floor(size / 2);
    const start = count === size ? 0 : props.floating ? Math.max(0, Math.min(middle, count - size)) : middle;
    return Array.from({ length: size }, (_, i) => (start + i + count) % count);
  });
  const keys = (event: KeyboardEvent) => {
    if (!(event.target instanceof HTMLElement) || !event.target.closest(".k2-lightbox-thumb")) return;
    const next = { ArrowLeft: pointer() - 1, ArrowRight: pointer() + 1, Home: 0, End: props.items.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    setRoving((next + props.items.length) % props.items.length);
    strip.querySelector<HTMLButtonElement>('.k2-lightbox-thumb[tabindex="0"]')?.focus({ preventScroll: true });
  };
  const edge = (direction: "previous" | "next") => (
    <Show when={!props.floating}>
      <button
        type="button"
        class="k2-lightbox-edge"
        data-direction={direction}
        aria-label={t()[direction]}
        data-k2-tip={tipText(tip(t()[direction], props.keys ? (direction === "previous" ? "←" : "→") : undefined))}
        onClick={() => props.onChoose(props.index + (direction === "previous" ? -1 : 1))}
      >
        <Icon name={direction === "previous" ? "chevron-left" : "chevron-right"} />
      </button>
    </Show>
  );
  return (
    <nav
      ref={strip}
      class="k2-lightbox-strip"
      classList={{ "k2b-overlay-surface": props.floating }}
      data-k2-part="Lightbox.Strip"
      aria-label={t().files}
      on:keydown={keys}
    >
      {edge("previous")}
      <div class="k2-lightbox-film">
        <For each={shown()}>
          {(position) => {
            const entry = () => props.items[position]!;
            const look = () => fileSign(entry());
            const current = () => position === props.index;
            const place = () => t().place({ number: position + 1, total: props.items.length });
            return (
              <button
                type="button"
                class="k2-lightbox-thumb"
                data-picture={look().icon === "photo" ? "" : undefined}
                aria-label={current() ? `${entry().name}, ${t().current}` : entry().name}
                data-k2-tip={tipText(current() ? `${entry().name} · ${place()}` : entry().name)}
                aria-current={current() ? "true" : undefined}
                tabIndex={position === pointer() ? 0 : -1}
                onClick={() => {
                  setRoving(undefined);
                  props.onChoose(position);
                }}
              >
                <Show when={entry().thumbnail} fallback={<Icon name={look().icon} color={look().color} />}>
                  {(src) => <img src={src()} alt="" draggable={false} />}
                </Show>
                <Show when={props.items.length >= NUMBERED}>
                  <small aria-hidden="true">{position + 1}</small>
                </Show>
              </button>
            );
          }}
        </For>
      </div>
      {edge("next")}
      <div class="k2-lightbox-count" style={{ "--k2-lightbox-digits": `${2 * String(props.items.length).length + 3}ch` }}>
        <ActionMenu variant="ghost" name={t().files} title={t().files} items={props.files}>
          {props.index + 1} / {props.items.length}
        </ActionMenu>
      </div>
    </nav>
  );
};
