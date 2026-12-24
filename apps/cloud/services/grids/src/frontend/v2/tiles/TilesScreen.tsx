import { Button, Canvas, Empty, Failed, FilterBar, type FilterBarViews, Illustration, Loading, Pane, useLocale } from "@k2b/ui/v2";
import type { ListQuery, ListQueryField, ListQueryState } from "@k2b/ui/v2/list-query";
import { type JSX, Show } from "solid-js";
import KindSwitch from "../views/KindSwitch";
import { viewMessages } from "../views/messages";
import { countWords, type ViewTools } from "../views/ViewBar";
import ViewCount from "../views/ViewCount";
import BoardScreen, { type BoardScreenProps } from "./BoardScreen.port";
import TileGrid from "./TileGrid";
import type { TileRecord } from "./tiles-model";

export type TilesScreenProps<F extends Record<string, ListQueryField>, S extends string, G extends string> = {
  table: { name: string; record: string; total: number };
  view: string;
  /** The address of a new record, for the empty table's way to start; none for who may not write. */
  newRecord?: string;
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
  /** Another query's records are being read: the next page of the tiles that still show keeps its place, out of reach. */
  moreWaits?: boolean;
  /**
   * The records of the filters could not be read: the failure with its retry stands in place of the tiles. While a
   * read of the state that shows runs again (`reading`), placeholders stand there instead, so a retry is one read.
   */
  failed?: { text: string; onRetry: () => void; reading: boolean };
  /** The tiles stand in columns of a choice: the board (`BoardScreen`) in place of the grid, also with no record. */
  board?: BoardScreenProps;
  /** Saving the filters and order as the open view, or as a new one. */
  views?: FilterBarViews;
  current?: string;
  /** The view's head (`ViewBar`): with the filters under it one block with one line, as the mockup's head. */
  head?: JSX.Element;
  /**
   * How the tiles show (count, order, kind) at the end of the filters' line, as the table view has them: a quiet head
   * holds them beside "+ Filter", and set filters take their row with them.
   */
  tools?: ViewTools;
  /** The choice the tiles stand in columns of (`ColumnsMenu`), before the order. */
  columns?: JSX.Element;
  /** The view's order (`ListOrder`) among the tools. */
  order?: JSX.Element;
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
          history="manual"
          query={props.query}
          state={props.state}
          base={props.viewState}
          onChange={props.onQueryChange}
          views={props.views}
          end={
            <Show when={props.tools}>
              {(tools) => (
                <>
                  <Canvas label={t().count}>
                    <ViewCount
                      count={countWords(tools().count, locale())}
                      ofTotal={(total) => t().ofTotal({ total })}
                      columns={props.columns}
                      order={props.order}
                    />
                  </Canvas>
                  <Canvas label={t().kindGroup}>
                    <KindSwitch
                      kind={tools().kind}
                      href={tools().href}
                      unavailable={tools().unavailable}
                      labels={{ group: t().kindGroup, table: t().kindTable, tiles: t().kindTiles, calendar: t().kindCalendar }}
                    />
                  </Canvas>
                </>
              )}
            </Show>
          }
          // the count stands among the tools when the screen gives them, as in the table view: not twice
          results={props.tools ? undefined : t().shownOf({ shown: number(props.shown), total: number(props.table.total) })}
        />
      }
    >
      <Show
        when={props.failed}
        keyed
        fallback={
          <Show
            when={!props.board}
            fallback={
              <Show when={props.board}>
                {(board) => (
                  <Canvas label={props.table.name}>
                    <BoardScreen
                      board={board().board}
                      label={board().label}
                      field={board().field}
                      sum={board().sum}
                      direction={board().direction}
                      marked={board().marked}
                      loading={board().loading}
                      moving={board().moving}
                      newIn={board().newIn}
                      onMove={board().onMove}
                      onMore={board().onMore}
                    />
                  </Canvas>
                )}
              </Show>
            }
          >
            <Show
              when={props.tiles.length > 0}
              fallback={
                <Empty
                  illustration={<Illustration name={filtered() ? "filter" : "welcome"} />}
                  text={filtered() ? t().noMatches : t().noRecords}
                  inlineAction={!filtered() && props.newRecord ? { label: props.table.record, href: props.newRecord } : undefined}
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
                    disabled={props.moreWaits}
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
