import { Show } from "solid-js";
import { custom } from "./marks";
import { type LoadingProps, LoadingRows, LoadingStatus } from "./states";

// `Loading` and its parts in a module of their own: the primitives that draw rows on their way use `LoadingRows`, so
// an island that draws no own placeholders loads none of the parts, also where islands share their modules.

export type LoadingTextProps = {
  /** Lines of text the words will take; 1 when not set. */
  lines?: number;
  /** The bar's width: pixels, or a share of its box such as `"45%"`; 60 % when not set, as the bars of `Loading`. */
  width?: number | `${number}%`;
  /** The first bar of a load says "loading" to assistive technology, once; every other bar stays silent. */
  said?: boolean;
};

/**
 * Words on their way in an own drawing, such as a `Canvas` port's row or a `VirtualList` placeholder: one bar as high
 * as a line of the text where it stands (its font and line height decide), or `lines` of them, so the drawing keeps
 * its height when the words come. Hidden from assistive technology and out of the focus order.
 */
const LoadingText = (props: LoadingTextProps) => (
  <>
    <span
      class="k2-skel"
      data-k2-part="Loading.Text"
      style={custom({
        "--k2-loading-lines": props.lines && props.lines > 1 ? String(props.lines) : undefined,
        "--k2-loading-width": typeof props.width === "number" ? `${props.width}px` : props.width,
      })}
      aria-hidden="true"
    />
    <Show when={props.said}>
      <LoadingStatus />
    </Show>
  </>
);

export type LoadingLeadProps = {
  /** `round` for an avatar or a round picture; `square` (when not set) keeps the corners of its place. */
  shape?: "square" | "round";
};

/**
 * The lead of an own drawing's row on its way: a placeholder of the mark, picture or avatar to come. It stands in the
 * box that will hold them and fills it, so it takes that place's size, and as a square that place's corners.
 */
const LoadingLead = (props: LoadingLeadProps) => (
  <span class="k2-skel" data-k2-part="Loading.Lead" data-round={props.shape === "round" ? "" : undefined} aria-hidden="true" />
);

/**
 * Loading: square placeholders in the heights of the real rows, so nothing moves when the data arrives (see
 * `LoadingRows`). Its parts `Loading.Text` and `Loading.Lead` are the same placeholders for an own drawing.
 */
export const Loading = /* @__PURE__ */ Object.assign((props: LoadingProps) => <LoadingRows {...props} />, {
  Text: LoadingText,
  Lead: LoadingLead,
});
