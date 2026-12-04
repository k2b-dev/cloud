import { Button, Canvas, Empty, Failed, FilterBar, type FilterBarViews, Loading, Pane, useLocale } from "@k2b/ui/v2";
import type { ListQuery, ListQueryField, ListQueryState } from "@k2b/ui/v2/list-query";
import { type JSX, Show } from "solid-js";
import { viewMessages } from "../views/messages";
import TileGrid from "./TileGrid";
import type { TileRecord } from "./tiles-model";

export type TilesScreenProps<F extends Record<string, ListQueryField>, S extends string, G extends string> = {
  table: { name: string; record: string; total: number };
  view: string;
  /** The address of a new record, for the empty table's way to start. */
  newRecord: string;
  /** The table's declared filters and orders, the same the server parses the address with. */
  query: ListQuery<F, S, G>;
  state: ListQueryState<F, S, G>;
  /** The open view's own filters and order, which "Zurücksetzen" returns to. */
  viewState: ListQueryState<F, S, G>;
  onQueryChange: (state: ListQueryState<F, S, G>) => void;
  tiles: readonly TileRecord[];
  /** How many records match the filters; `tiles` is the first page of them. */
  shown: number;
  /** The next page, when more records match than the page holds. */
  more?: string;
  /** Loads the next page in place; the link stays for a new tab. */
  onMore?: () => void;
  /**
   * The records of the filters could not be read: the failure with its retry stands in place of the tiles. While a
   * read of the state that shows runs again (`reading`), placeholders stand there instead, so a retry is one read.
   */
  failed?: { text: string; onRetry: () => void; reading: boolean };
  /** The tiles stand in columns of a choice: `board` (`BoardScreen`) in place of the grid, also with no record. */
  boarded?: boolean;
  board?: JSX.Element;
  /** Saving the filters and order as the open view, or as a new one. */
  views?: FilterBarViews;
  current?: string;
  /** The view's head (`ViewBar`): with the filters under it one block with one line, as the mockup's head. */
  head?: JSX.Element;
  /** How the tiles show (`ViewTools`: count, order, kind) at the end of the filters' line, as the table view has them. */
  end?: JSX.Element;
};

/**
 * A table's view as tiles (mockup `cloud-dev/grids-v2-neu` v19, part 2, "Werkstatt › Ersatzteile"): the view's
 * filters in a row of their own (`FilterBar`), then the records as cards with picture, title and up to three fields,
 * as the table's "Darstellung › Kacheln" chose. The head is `ViewBar` in the pane's head, one block with the filters. The cards are the
 * mockup's markup and CSS (`styles/grids-tiles.port.css`). Grouped by a choice, the tiles stand in its columns (`board`).
 */
export default function TilesScreen<F extends Record<string, ListQueryField>, S extends string, G extends string>(
  props: TilesScreenProps<F, S, G>,
) {
  const locale = useLocale();
  const t = () => viewMessages.resolve([locale()]).t;
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const filtered = () => props.shown !== props.table.total;
  return (
    <Pane
      label={props.table.name}
      scrollKey={`grids-tiles-${props.view}`}
      head={props.head}
      status={
        <FilterBar
          query={props.query}
          state={props.state}
          base={props.viewState}
          onChange={props.onQueryChange}
          views={props.views}
          end={props.end}
          // the count stands in `end` when the screen gives one (`ViewTools`), as in the table view: not twice
          results={props.end ? undefined : t().shownOf({ shown: number(props.shown), total: number(props.table.total) })}
        />
      }
    >
      <Show
        when={props.failed}
        keyed
        fallback={
          <Show when={!props.boarded} fallback={props.board}>
            <Show
              when={props.tiles.length > 0}
              fallback={
                <Empty
                  icon="layout-grid"
                  text={filtered() ? t().noMatches : t().noRecords}
                  action={filtered() ? undefined : { label: props.table.record, icon: "plus", href: props.newRecord }}
                />
              }
            >
              <Canvas label={props.table.name}>
                <TileGrid tiles={props.tiles} current={props.current} label={props.table.name} />
              </Canvas>
              <Show when={props.more}>
                {(href) => (
                  <Button
                    href={href()}
                    onClick={(event) => {
                      if (!props.onMore) return;
                      event.preventDefault();
                      props.onMore();
                    }}
                  >
                    {t().moreTiles}
                  </Button>
                )}
              </Show>
            </Show>
          </Show>
        }
      >
        {(failed) => (failed.reading ? <Loading rows={3} lines={2} lead="mark" /> : <Failed text={failed.text} onRetry={failed.onRetry} />)}
      </Show>
    </Pane>
  );
}
