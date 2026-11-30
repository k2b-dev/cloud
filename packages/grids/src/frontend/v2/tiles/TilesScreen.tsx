import { Bar, Button, Canvas, Empty, FilterBar, ListOrder, Pane, Tabs, useLocale } from "@k2b/ui/v2";
import type { ListQuery, ListQueryField, ListQueryState } from "@k2b/ui/v2/list-query";
import { Show } from "solid-js";
import KindSwitch from "../views/KindSwitch";
import { viewMessages } from "../views/messages";
import type { ViewKind } from "../views/view-kind";
import TileGrid from "./TileGrid";
import type { TileRecord } from "./tiles-model";

type View = { id: string; name: string; kind: ViewKind; count: number };
export type TilesScreenProps<F extends Record<string, ListQueryField>, S extends string, G extends string> = {
  table: { name: string; record: string; total: number };
  views: readonly View[];
  view: string;
  /** The address of a view, of a view shown as another kind, of the table's settings and of a new record. */
  paths: { view: (id: string) => string; kind: (kind: ViewKind) => string; settings: string; newRecord: string; newView: string };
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
  current?: string;
};

/**
 * A table's view as tiles (mockup `cloud-dev/grids-v2-neu` v19, part 2, "Werkstatt › Ersatzteile"): the views as tabs
 * with their kind and count, the table's settings and "+ <record>" at the end of the head; under it the filters, how
 * many match, the order and the kind of the view; then the records as cards with picture, title and up to three
 * fields, as the table's "Darstellung › Kacheln" chose. The head comes from @k2b/ui (`Bar`, `Tabs`, `FilterBar`,
 * `StatusRow`, `ListOrder`); the cards and the kind switch are the mockup's markup and CSS
 * (`styles/grids-tiles.port.css`, `styles/grids-views.port.css`).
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
      head={
        <Bar
          start={
            <Tabs
              label={t().views}
              items={[
                ...props.views.map((view) => ({
                  label: view.name,
                  icon: view.kind === "tiles" ? "layout-grid" : view.kind,
                  count: view.count,
                  href: props.paths.view(view.id),
                  current: view.id === props.view,
                })),
                { label: t().newView, icon: "plus", href: props.paths.newView },
              ]}
            />
          }
          end={
            <>
              <Canvas label={t().count}>
                <span class="gw-tool">
                  <span class="gw-count">
                    <Show when={filtered()} fallback={number(props.table.total)}>
                      <b>{number(props.shown)}</b> {t().ofTotal({ total: number(props.table.total) })}
                    </Show>
                  </span>
                  <span class="gw-sep" aria-hidden="true" />
                  {/* the phone's filter sheet holds the order; here it stands with the count on wider screens */}
                  <ListOrder query={props.query} state={props.state} onChange={props.onQueryChange} />
                </span>
              </Canvas>
              <Canvas label={t().kindGroup}>
                <KindSwitch
                  kind="tiles"
                  href={props.paths.kind}
                  labels={{ group: t().kindGroup, table: t().kindTable, tiles: t().kindTiles, calendar: t().kindCalendar }}
                />
              </Canvas>
              <Button variant="ghost" icon="settings" label={t().tableSettings} href={props.paths.settings} />
              <Button variant="primary" icon="plus" href={props.paths.newRecord} floats>
                {props.table.record}
              </Button>
            </>
          }
        />
      }
      status={
        <FilterBar
          query={props.query}
          state={props.state}
          base={props.viewState}
          onChange={props.onQueryChange}
          results={t().shownOf({ shown: number(props.shown), total: number(props.table.total) })}
        />
      }
    >
      <Show
        when={props.tiles.length > 0}
        fallback={
          <Empty
            icon="layout-grid"
            text={filtered() ? t().noMatches : t().noRecords}
            action={filtered() ? undefined : { label: props.table.record, icon: "plus", href: props.paths.newRecord }}
          />
        }
      >
        <Canvas label={props.table.name}>
          <TileGrid tiles={props.tiles} current={props.current} label={props.table.name} />
        </Canvas>
        <Show when={props.more}>{(href) => <Button href={href()}>{t().moreTiles}</Button>}</Show>
      </Show>
    </Pane>
  );
}
