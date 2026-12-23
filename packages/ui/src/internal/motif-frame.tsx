import type { JSX } from "solid-js";

/** The artboard of every motif. `auto`: the state chose it, so the stylesheet may leave it out in a dense place. */
export const MotifFrame = (props: { name: string; auto?: boolean; children: JSX.Element }) => (
  <svg
    class="k2-ill"
    data-k2-part="Illustration"
    data-name={props.name}
    data-auto={props.auto ? "" : undefined}
    viewBox="0 0 160 120"
    width="160"
    height="120"
    aria-hidden="true"
    // `focusable="false"` only kept Internet Explorer from focusing an svg; Solid's types do not know it, and no
    // browser this package supports focuses a drawing without a tabindex
  >
    {props.children}
  </svg>
);
