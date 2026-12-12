import { type JSX, Show } from "solid-js";

export type ViewCountProps = {
  /** How many records the open view shows, of how many, already in the page's words; unknown for a state not read. */
  count?: { shown: string; total: string; filtered: boolean };
  /** "von 642" after the shown number of a filtered view. */
  ofTotal: (total: string) => string;
  /** The choice the tiles stand in columns of (`ColumnsMenu`), after the count, before the order. */
  columns?: JSX.Element;
  /** The view's order (`ListOrder`), after the count. */
  order?: JSX.Element;
};

/**
 * How many records a view shows, its columns and its order (mockup `cloud-dev/grids-v2-neu` v19, parts 1–3, `.count`, `.tsep`): "8 von
 * 642", only when filtered, then the order. A drawing for a `Canvas` (`styles/grids-views.port.css`), which
 * the view's `Bar` or `FilterBar` places at its end, beside the kind switch (`KindSwitch`).
 */
export default function ViewCount(props: ViewCountProps) {
  return (
    <span class="gw-tool">
      <Show when={props.count?.filtered && props.count}>
        {(count) => (
          <span class="gw-count">
            <b>{count().shown}</b> {props.ofTotal(count().total)}
          </span>
        )}
      </Show>
      {props.columns}
      {props.order}
    </span>
  );
}
