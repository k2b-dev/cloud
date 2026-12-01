import { Bar, Button, Canvas, Dialog, FilterBar, ListOrder, Menu, Pane, Tabs, useLocale, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import type { Invoice } from "../_fixtures/rechnungen";
import GridsV2Frame from "../_frame/GridsV2Frame";
import { v2Messages } from "../messages";
import type { Base, TableConfig, View } from "../model";
import { v2Paths } from "../paths";
import KindSwitch from "../views/KindSwitch";
import { viewMessages } from "../views/messages";
import { type InvoicePage, invoicePage, PAGE_SIZE } from "./data";
import InvoiceTable from "./InvoiceTable";
import { type InvoiceListState, invoiceQuery } from "./query";

export type TableScreenProps = {
  base: Base;
  config: TableConfig;
  views: View[];
  /** The list state the server parsed from the address. */
  state: InvoiceListState;
  /** The first page the server rendered for it. */
  page: InvoicePage;
};

/**
 * A table's view as a table, ported from cloud-dev/grids-v2-neu v19 (part 1, "Werkstatt › Rechnungen"): the views as
 * tabs with their kind and count, the count and the order, the table's settings and "+ <Datensatz>" in the head; the
 * filters under it; then the records in their groups with the groups' sums, a box to select each, the deeds of a row
 * under the pointer, and "N weitere" for the next page. The head is the same composition as the tiles and calendar
 * views (`@k2b/ui` `Bar`, `Tabs`, `FilterBar`, `ListOrder`); the views' bar is the workspace's head and the filters the
 * pane's status, so they stand as the mockup's two rows at every width (in one `Pane` head block they share one row
 * from 1080 px and the filters slide under the end). The table is the mockup's markup and CSS
 * (styles/grids-table.port.css). The address holds the filters, the order and the grouping.
 */
export default function TableScreen(props: TableScreenProps) {
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  const k = () => viewMessages.resolve([locale()]).t;
  const toast = useToast();
  const query = createMemo(() => invoiceQuery(locale()));
  const [state, setState] = createSignal(props.state);
  const [page, setPage] = createSignal(props.page);
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set());
  const [removed, setRemoved] = createSignal<ReadonlySet<string>>(new Set());
  const number = (value: number) => value.toLocaleString(locale());
  const name = (id: string) => props.config.fields.find((field) => field.id === id)?.name ?? id;
  const tablePath = v2Paths.table(props.base.id, props.config.id);
  const href = (next: InvoiceListState) => {
    const text = query().serialize(next).toString();
    return text ? `${tablePath}?${text}` : tablePath;
  };
  // the views are saved states of the list (slice 8 stores them); a tab is open while the address holds its state
  const viewStates: Record<string, InvoiceListState> = {
    alle: { filters: {}, sort: { field: "datum", direction: "desc" }, group: "zustand" },
    "nicht-finalisiert": { filters: { zustand: ["entwurf"] }, sort: { field: "datum", direction: "desc" } },
    "noch-offen": { filters: { offen: { min: 0.01 } }, sort: { field: "datum", direction: "desc" } },
  };
  const currentView = () =>
    Object.keys(viewStates).find((id) => {
      const view = viewStates[id];
      return view !== undefined && query().serialize(view).toString() === query().serialize(state()).toString();
    });

  // the filters, the order and the grouping live in the address: a change loads the first page for it
  const change = (next: InvoiceListState) => {
    history.pushState(null, "", href(next));
    apply(next);
  };
  const apply = (next: InvoiceListState) => {
    setState(next);
    setSelected(new Set<string>());
    setPage(invoicePage(next));
  };
  onMount(() => {
    const back = () => apply(query().parse(new URLSearchParams(location.search)).state);
    window.addEventListener("popstate", back);
    onCleanup(() => window.removeEventListener("popstate", back));
  });

  const rows = () => page().rows.filter((row) => !removed().has(row.id));
  const more = () => page().matching - page().rows.length;
  const loadMore = () => {
    const next = invoicePage(state(), page().rows.length, PAGE_SIZE);
    setPage((current) => ({ ...current, rows: [...current.rows, ...next.rows] }));
  };
  const select = (id: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const title = (row: Invoice) => row.number ?? row.customer.name;
  const remove = async (row: Invoice) => {
    if (
      !(await Dialog.confirm({ title: t().deleteQuestion({ name: title(row) }), description: t().deleteDetail, confirm: t().deleteRecord }))
    )
      return;
    setRemoved((current) => new Set([...current, row.id]));
    toast(t().deleted({ name: title(row) }), {
      status: "ok",
      undo: () => setRemoved((current) => new Set([...current].filter((id) => id !== row.id))),
    });
  };
  const filtered = () => page().matching !== page().total;
  const previewOnly = () => toast(t().fixturePreviewOnly);
  return (
    <GridsV2Frame
      base={props.base}
      current={props.config.id}
      primary={{ label: t().newRecord({ name: props.config.recordName }), icon: "plus", onClick: previewOnly }}
      head={
        <Bar
          start={
            <>
              <Tabs
                label={t().views}
                items={[
                  ...props.views.map((view) => ({
                    label: view.name,
                    icon: view.kind === "tiles" ? "layout-grid" : view.kind,
                    count: view.count,
                    href: href(viewStates[view.id] ?? state()),
                    current: view.id === currentView(),
                  })),
                ]}
              />
              <Button variant="ghost" icon="plus" label={t().newView} onClick={previewOnly} />
            </>
          }
          end={
            <>
              <Button variant="ghost" icon="settings" label={t().configureTable} href={v2Paths.config(props.base.id, props.config.id)} />
              <Button variant="primary" icon="plus" onClick={previewOnly} floats>
                {props.config.recordName}
              </Button>
            </>
          }
        />
      }
    >
      <Pane
        label={props.config.name}
        scrollKey={`grids-table-${props.config.id}`}
        status={
          <FilterBar
            query={query()}
            state={state()}
            base={viewStates[currentView() ?? "alle"]}
            onChange={change}
            // the count stands in the line's end in the mockup's words ("<b>214</b> Rechnungen"), so no `results` beside it
            end={
              <>
                <Canvas label={t().countOf({ formatted: number(page().matching), table: props.config.name })}>
                  <span class="gv-tool">
                    <span class="gv-count">
                      <Show
                        when={selected().size > 0}
                        fallback={
                          <Show
                            when={filtered()}
                            fallback={
                              <>
                                <b>{number(page().total)}</b> {props.config.name}
                              </>
                            }
                          >
                            <b>{number(page().matching)}</b> {t().ofTotal({ total: number(page().total) })}
                          </Show>
                        }
                      >
                        <b>{number(selected().size)}</b> {t().selectedWord}
                      </Show>
                    </span>
                    <span class="gv-tsep" aria-hidden="true" />
                    <ListOrder query={query()} state={state()} onChange={change} icons />
                  </span>
                </Canvas>
                {/* the kind of the view (mockup `.kindsw`), the same part as the tiles and calendar views */}
                <Canvas label={k().kindGroup}>
                  <KindSwitch
                    kind="table"
                    unavailable={["tiles", "calendar"]}
                    href={(kind) =>
                      kind === "table"
                        ? href(state())
                        : `${href(state())}${href(state()).includes("?") ? "&" : "?"}art=${kind === "tiles" ? "kacheln" : "kalender"}`
                    }
                    labels={{ group: k().kindGroup, table: k().kindTable, tiles: k().kindTiles, calendar: k().kindCalendar }}
                  />
                </Canvas>
              </>
            }
          />
        }
      >
        <Show
          when={rows().length > 0}
          fallback={
            <Canvas label={t().noneForFilters({ table: props.config.name })}>
              <div class="gv-empty">
                <span class="gv-mark gv-m40">
                  <i class="ti ti-filter-off" aria-hidden="true" />
                </span>
                <h2>{t().noneForFilters({ table: props.config.name })}</h2>
                <p>{t().fewerFilters}</p>
                <span class="gv-ea">
                  <Button
                    href={href({ ...state(), filters: {} })}
                    onClick={(event) => {
                      event.preventDefault();
                      change({ ...state(), filters: {} });
                    }}
                  >
                    {t().resetFilters}
                  </Button>
                </span>
              </div>
            </Canvas>
          }
        >
          <Canvas label={props.config.name}>
            <div class="gv-view">
              <InvoiceTable
                t={t()}
                locale={locale()}
                names={{
                  nr: name("nr"),
                  kunde: name("kunde"),
                  datum: name("datum"),
                  netto: name("netto"),
                  ust: name("ust"),
                  brutto: name("brutto"),
                  offen: name("offen"),
                }}
                rows={rows()}
                groups={page().groups}
                grouped={state().group}
                sorted={state().sort.field}
                descending={state().sort.direction === "desc"}
                selected={selected()}
                onSelect={select}
                onSelectAll={(on) => setSelected(on ? new Set(rows().map((row) => row.id)) : new Set<string>())}
                recordHref={(id) => v2Paths.record(props.base.id, props.config.id, id)}
                actions={(row) => (
                  <>
                    {/* a record not finalised yet: edit and open at the row's end, as the mockup draws them under the pointer */}
                    <Show when={row.state === "draft"}>
                      <span class="gv-act-edit">
                        <Button
                          variant="ghost"
                          icon="pencil"
                          label={`${t().edit}: ${title(row)}`}
                          href={v2Paths.record(props.base.id, props.config.id, row.id)}
                        />
                      </span>
                      <Button
                        variant="ghost"
                        icon="arrow-right"
                        label={`${t().open}: ${title(row)}`}
                        href={v2Paths.record(props.base.id, props.config.id, row.id)}
                      />
                    </Show>
                    <Menu
                      label={t().rowActions({ name: title(row) })}
                      items={[
                        { label: t().open, icon: "arrow-right", href: v2Paths.record(props.base.id, props.config.id, row.id) },
                        ...(row.state === "draft"
                          ? ([
                              "separator",
                              { label: t().deleteRecord, icon: "trash", danger: true, onClick: () => void remove(row) },
                            ] as const)
                          : []),
                      ]}
                    />
                  </>
                )}
                more={
                  more() > 0 ? (
                    <Button variant="text" icon="chevron-down" onClick={loadMore}>
                      {t().more({ formatted: number(more()) })}
                    </Button>
                  ) : undefined
                }
              />
            </div>
          </Canvas>
        </Show>
      </Pane>
    </GridsV2Frame>
  );
}
