import type { JSX } from "solid-js";
import { Icon } from "./marks";

/**
 * The number a floating bar is about, on its left: a blue circle, a pill from three digits (v2.css). The bar carries
 * `barsChars` of the same words, from which the stylesheet takes the number's width and keeps the bar's right end.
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
