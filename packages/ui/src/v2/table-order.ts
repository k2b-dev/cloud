import type { LinkNavigateEvent } from "@k2b/ssr/nav";
import type { SortTarget } from "./content";
import type { ListQuery, ListQueryField, ListQueryState, SortState } from "./list-query";

type Destination<State> =
  | { href: (next: State) => string; onChange?: (next: State, event: LinkNavigateEvent) => void | Promise<void> }
  | { href?: never; onChange: (next: State) => void };

/**
 * One list declaration owns the sort fields, directions and address. A column can keep the target
 * for its lifetime. Both the current indication and the next destination read the latest state.
 */
export function tableOrder<F extends Record<string, ListQueryField>, S extends string, G extends string>(
  options: {
    query: ListQuery<F, S, G>;
    /** The order of the rows on screen. */
    state: () => ListQueryState<F, S, G>;
    /** The requested order while the same rows are being sorted remotely. */
    pending?: () => SortState<S> | undefined;
  } & Destination<ListQueryState<F, S, G>>,
) {
  return {
    by(field: S): SortTarget | undefined {
      const choice = options.query.sort.options?.[field];
      if (!choice) return undefined;
      const directions = choice.directions ?? (["asc", "desc"] as const);
      const direction = (sort?: SortState<S>): SortTarget["direction"] =>
        sort?.field !== field ? undefined : sort.direction === "asc" ? "ascending" : "descending";
      const disabled = () => directions.length === 1 && options.state().sort.field === field && !options.pending?.();
      const next = () => {
        if (disabled()) return;
        const state = options.state();
        // A second press reverses the request even when its first response has yet to arrive.
        const sort = options.pending?.() ?? state.sort;
        const value = directions[sort.field === field ? (directions.indexOf(sort.direction) + 1) % directions.length : 0];
        return value && options.query.set(state, "sort", { field, direction: value });
      };
      if (options.href) {
        return {
          get direction() {
            return direction(options.state().sort);
          },
          get pending() {
            return direction(options.pending?.());
          },
          get disabled() {
            return disabled();
          },
          get href() {
            const change = next();
            return change ? options.href(change) : "";
          },
          onNavigate: options.onChange
            ? (event) => {
                const change = next();
                if (change) return options.onChange?.(change, event);
              }
            : undefined,
        };
      }
      return {
        get direction() {
          return direction(options.state().sort);
        },
        get pending() {
          return direction(options.pending?.());
        },
        get disabled() {
          return disabled();
        },
        onSort() {
          const change = next();
          if (change) options.onChange(change);
        },
      };
    },
  };
}
