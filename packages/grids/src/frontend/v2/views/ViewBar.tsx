import { Bar, Button, Canvas, Menu, Tabs, useLocale } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";
import type { TableListState, TableQuery } from "../table/query";
import KindSwitch from "./KindSwitch";
import { viewMessages } from "./messages";
import type { ViewKind, ViewSummary } from "./view-kind";

export type ViewBarProps = {
  views: readonly ViewSummary[];
  /** The open view. */
  view: string;
  /** What a new record of the table is called, such as "Ersatzteil": the words of the primary action. */
  record: string;
  paths: {
    view: (id: string) => string;
    /** The open view shown as another kind. */
    kind: (kind: ViewKind) => string;
    settings: string;
    newRecord: string;
    /** A new view: an address, or an action that makes one in place; without it the head offers none (no Write). */
    newView?: string | (() => void);
  };
  /** How many records the open view shows, of how many: "8 von 642"; without a filter only the total. */
  count?: { shown: number; total: number };
  /** The order of the view, `ListOrder`, after the count. */
  order?: JSX.Element;
  /** The open view's kind, for the kind switch at the end; a calendar has it in its own toolbar instead. */
  kind?: ViewKind;
};

export type ViewToolsProps = {
  /** How many records the open view shows, of how many: "8 von 642"; without a filter only the total. */
  count?: { shown: number; total: number };
  /** The choice whose columns the tiles stand in (`ColumnsMenu`), before the order. */
  columns?: JSX.Element;
  /** The order of the view, `ListOrder`, after the count. */
  order?: JSX.Element;
  /** The open view's kind, for the kind switch. */
  kind?: ViewKind;
  /** The open view shown as another kind. */
  href: (kind: ViewKind) => string;
};

/**
 * How many records a view shows, its order and its kind (mockup `.whead` end, `styles/grids-views.port.css`): in the
 * end of the view's `FilterBar`, as the table view has them, so a quiet head holds them beside "+ Filter" and set
 * filters take their row under the head with them at its end; or in the head's end where a view has no filters.
 */
export function ViewTools(props: ViewToolsProps) {
  const locale = useLocale();
  const t = () => viewMessages.resolve([locale()]).t;
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  return (
    <>
      {/* the order stays where the count is not known (a state that could not be read) */}
      <Show when={props.count || props.order}>
        <Canvas label={t().count}>
          <span class="gw-tool">
            <Show when={props.count}>
              {(count) => (
                <span class="gw-count">
                  <Show when={count().shown !== count().total} fallback={number(count().total)}>
                    <b>{number(count().shown)}</b> {t().ofTotal({ total: number(count().total) })}
                  </Show>
                </span>
              )}
            </Show>
            <Show when={props.count && (props.columns || props.order)}>
              <span class="gw-sep" aria-hidden="true" />
            </Show>
            {props.columns}
            {props.order}
          </span>
        </Canvas>
      </Show>
      <Show when={props.kind}>
        {(kind) => (
          <Canvas label={t().kindGroup}>
            <KindSwitch
              kind={kind()}
              href={props.href}
              labels={{ group: t().kindGroup, table: t().kindTable, tiles: t().kindTiles, calendar: t().kindCalendar }}
            />
          </Canvas>
        )}
      </Show>
    </>
  );
}

export type ColumnsMenuProps = {
  query: TableQuery;
  state: TableListState;
  onChange: (state: TableListState) => void;
};

/**
 * "Spalten: Status" (mockup `cloud/grids-v2-templates-board` v5, `.grpby`): the choice whose options the tiles stand
 * in as columns, or none; a grouping of the list query, so the address, back and a saved view keep it. Only where the
 * table has a choice.
 */
export function ColumnsMenu(props: ColumnsMenuProps) {
  const locale = useLocale();
  const t = () => viewMessages.resolve([locale()]).t;
  const groups = () => Object.entries(props.query.group ?? {}) as [string, { label: string }][];
  const current = () => (props.state.group === undefined ? undefined : props.query.group?.[props.state.group]?.label);
  return (
    <Show when={groups().length > 0}>
      <Menu
        variant="text"
        icon="columns-3"
        items={[
          {
            title: t().columns,
            choice: props.state.group ?? "",
            onChoose: (value) => {
              const { group: _, ...rest } = props.state;
              props.onChange(value ? { ...rest, group: value } : rest);
            },
            items: [{ label: t().noColumns, value: "" }, ...groups().map(([key, group]) => ({ label: group.label, value: key }))],
          },
        ]}
      >
        <Show when={current()} fallback={t().columns}>
          {(label) => t().columnsOf({ field: label() })}
        </Show>
      </Menu>
    </Show>
  );
}

/**
 * The head of a table's view (mockup `cloud-dev/grids-v2-neu` v19, parts 1–3, `.whead`): the views as tabs with their
 * kind and count and "Neue Ansicht", then how many records show, the order, the kind switch, the table's settings and
 * "+ <record>" at the end. For the `Workspace` head of the base's frame, so the view's filters (`FilterBar` in the
 * pane's status) keep a row of their own under it, as the mockup draws them (`.wtool`). Count and kind switch are the
 * mockup's markup and CSS (`styles/grids-views.port.css`); they wait for a wider screen on the phone.
 */
export default function ViewBar(props: ViewBarProps) {
  const locale = useLocale();
  const t = () => viewMessages.resolve([locale()]).t;
  return (
    <Bar
      start={
        <>
          <Tabs
            label={t().views}
            items={props.views.map((view) => ({
              label: view.name,
              icon: view.kind === "tiles" ? "layout-grid" : view.kind,
              count: view.count,
              href: props.paths.view(view.id),
              current: view.id === props.view,
            }))}
          />
          <Show when={props.paths.newView}>
            {(make) => {
              const value = make();
              return typeof value === "string" ? (
                <Button variant="ghost" icon="plus" label={t().newView} href={value} />
              ) : (
                <Button variant="ghost" icon="plus" label={t().newView} onClick={value} />
              );
            }}
          </Show>
        </>
      }
      end={
        <>
          <ViewTools count={props.count} order={props.order} kind={props.kind} href={props.paths.kind} />
          <Button variant="ghost" icon="settings" label={t().tableSettings} href={props.paths.settings} />
          <Button variant="primary" icon="plus" href={props.paths.newRecord} floats>
            {props.record}
          </Button>
        </>
      }
    />
  );
}
