import { type JSX, Show } from "solid-js";

export type ViewCountProps = {
  /** How many records the open view shows, of how many, already in the page's words; unknown for a state not read. */
  count?: { shown: string; total: string; filtered: boolean };
  /** "von 642" after the shown number of a filtered view. */
  ofTotal: (total: string) => string;
  /** The view's order (`ListOrder`), after the count and a line. */
  order?: JSX.Element;
};

/**
 * How many records a view shows and its order (mockup `cloud-dev/grids-v2-neu` v19, parts 1–3, `.count`, `.tsep`): "8 von
 * 642", without a filter only the total, then the order. A drawing for a `Canvas` (`styles/grids-views.port.css`), which
 * the view's `Bar` or `FilterBar` places at its end, beside the kind switch (`KindSwitch`).
 */
export default function ViewCount(props: ViewCountProps) {
  return (
    <span class="gw-tool">
      <Show when={props.count}>
        {(count) => (
          <>
            <span class="gw-count">
              <Show when={count().filtered} fallback={count().total}>
                <b>{count().shown}</b> {props.ofTotal(count().total)}
              </Show>
            </span>
            <span class="gw-sep" aria-hidden="true" />
          </>
        )}
      </Show>
      {props.order}
    </span>
  );
}
