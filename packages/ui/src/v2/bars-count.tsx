import type { JSX } from "solid-js";
import { Icon } from "./marks";
import { measureLayer } from "./tray-stack";

/** The number as the circle shows it: from five digits "9999+", so the room it takes has an end (v2.css). */
export const barsNumber = (value: number, locale: string): string => (value > 9999 ? "9999+" : new Intl.NumberFormat(locale).format(value));

/**
 * Writes the height a floating bar really has, a failure's reason or a second line included, as `--k2-bars-tall` on its
 * pane and its workspace, the highest of their bars: what keeps clear of a bar reckons with it (v2.css). A bar in a
 * dialog's foot is docked and writes nothing. Returns what takes it back.
 */
export const barsRoom = (bar: HTMLElement): (() => void) => {
  if (typeof ResizeObserver === "undefined" || !bar.parentElement?.classList.contains("k2-scroll")) return () => {};
  const owners = [bar.closest<HTMLElement>(".k2-pane"), bar.closest<HTMLElement>(".k2-ws")].filter((owner) => owner !== null);
  const stops = owners.map((owner) => measureLayer(bar, owner, rooms, "--k2-bars-tall", 0, true));
  return () => {
    for (const stop of stops) stop();
  };
};
const rooms = Symbol.for("k2b.ui.v2.barRoom");

/**
 * The number a floating bar is about, on its left: a blue circle, a pill from three digits (v2.css). The bar carries
 * `barsChars` of the same words, from which the stylesheet takes the number's width and keeps what stands beside it.
 */
export const BarsCount = (props: { value: string; hidden?: boolean }) => (
  <span class="k2-bars-count" aria-hidden={props.hidden ? "true" : undefined}>
    {props.value}
  </span>
);

/** The custom property a floating bar with a number sets on itself. */
export const barsChars = (value: string): JSX.CSSProperties => ({ "--k2-bars-chars": `${value.length}` });

/** After a failure, a red sign in the number's place. */
export const BarsFailed = () => (
  <span class="k2-bars-bad">
    <Icon name="alert-circle" />
  </span>
);
