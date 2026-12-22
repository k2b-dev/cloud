import type { JSX } from "solid-js";
import { custom } from "./marks";

// Its own module, so a drawing that needs only `Canvas` (a capability block, a ported part) does not load the layout
// primitives with it.

export type CanvasProps = {
  /** What the drawing shows, for assistive technology. */
  label: string;
  /**
   * The height of the drawing in px; the width comes from its place. `"fill"`: the drawing is the whole pane (an
   * editor, a frame of another page, a map that is the page). It stands directly in its `Pane` and takes the height
   * the pane has left under what stands above it, from the first render on, so nothing is measured and nothing moves;
   * it scrolls itself, and below 240 px the pane scrolls instead. It asks its pane for those 240 px only, never for
   * what the drawing holds: one drawing that asks for no height of its own takes the whole height, and what is taller
   * scrolls inside it. Give it one child, the drawing: a second child stands in a row of its own under the first and
   * is cut away.
   */
  height?: number | "fill";
  /**
   * Parts of the drawing may hold on the pane's scroll (`position: sticky`), such as the foot of a letter being
   * written in a thread, which stays at the bottom of the view while the text runs below it. The drawing is still cut
   * at its edges, but it is no scroll box of its own, and its column draws no fade at its end (it would wash out what
   * holds there). Only without `height`: a drawing with a height scrolls itself. A part that holds beside a long one
   * (the details beside a record's members) may take `var(--k2-sticky-room)` as its height: what the pane's column
   * shows under what sticks at its top (a head's line). On a wide screen that is the column's own height, so a banner
   * of the shell above the page takes nothing off it; where the window scrolls (a phone), the window's.
   */
  sticky?: boolean;
  /** Use the workspace colour for primary actions and compact choices inside this drawing. */
  appAccent?: boolean;
  /** The drawing: an SVG, a map, a chart of `@k2b/ui`; inside it, CSS is free. */
  children: JSX.Element;
};

/**
 * The one way out: a surface with its own drawing, where an app may write its own CSS. Never measured by the rules.
 * It draws no line of its own; the structure around it separates it, and a drawing that needs an edge draws it.
 * While the drawing loads, has no data or fails, `Loading`, `Empty` or `Failed` stand inside it and keep its height.
 */
export const Canvas = (props: CanvasProps) => (
  <div
    class="k2-canvas"
    data-k2-part="Canvas"
    data-k2-canvas=""
    data-app-accent={props.appAccent ? "" : undefined}
    role="group"
    aria-label={props.label}
    data-height={props.height !== undefined ? "" : undefined}
    data-fill={props.height === "fill" ? "" : undefined}
    data-sticky={props.sticky && props.height === undefined ? "" : undefined}
    style={custom({ "--k2-canvas-h": typeof props.height === "number" ? `${props.height}px` : undefined })}
  >
    {props.children}
  </div>
);
