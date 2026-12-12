import { query } from "@k2b/stdlib/solid";
import { Button, FilterChip, IconButton, Placeholder, Skeleton, TextInput, useLocale } from "@k2b/ui";
import { createEffect, createMemo, createSignal, For, type JSX, Match, on, Show, Switch } from "solid-js";
import type { ActivityBatchContext, ActivityChain, ActivityEntry, ActivityPage, HistoryAction } from "../activity-contracts";
import type { MarkedEntry } from "../contracts";
import HistoryUnavailable, { isHistoryUnavailable } from "./HistoryUnavailable";
import {
  dayGroups,
  dayHeading,
  dayKey,
  type HistoryActions,
  type HistoryEnvironment,
  type HistoryRowModel,
  type HistoryRun,
  historyRows,
  historyRuns,
  sameActor,
} from "./history-actions";
import { type HistoryMessages, useHistoryMessages } from "./history-messages";
import { type ActivityFilters, type ActivityRequest, type ActivityWhen, activityRequest } from "./history-requests";
import { HistoryRow, HistoryRunRow, MoreFooter, OpenedRow, SkeletonRows } from "./history-rows";
import MissingItemView from "./MissingItemView";
import { useStartMessages } from "./start/start-messages";

/* ------------------------------------------------------------------ activity view */

const WHAT: readonly HistoryAction[] = [
  "folder.create",
  "file.upload",
  "file.overwrite",
  "file.edit",
  "item.rename",
  "item.move",
  "item.copy",
  "item.trash",
  "item.restore",
  "item.purge",
  "version.restore",
  "share.create",
  "share.revoke",
  "item.differs",
  "item.missing",
];
const filterKey = (filters: ActivityFilters) =>
  JSON.stringify([
    filters.baseId ?? null,
    filters.path ?? null,
    filters.scope ?? "item",
    filters.actor ?? null,
    filters.action ?? null,
    filters.when ?? null,
    filters.q ?? null,
  ]);

/**
 * Runs this tab has opened. They stay open when the person comes back from a file they opened from the history;
 * opening is presentation only, so a reload starts closed.
 */
const openedRuns = new Set<string>();

/** A file the person opened, shown only in their own activity ("Me"); the server authorized it for this read. */
export type OpenedLine = { kind: "opened"; key: string; item: MarkedEntry };
export type ActivityLine = { item: HistoryRun | OpenedLine; repeat: boolean };
export type ActivityDay = { key: string; label: string; detail: string | null; items: ActivityLine[] };

const lineTime = (item: HistoryRun | OpenedLine) =>
  item.kind === "opened" ? item.item.markedAt : item.kind === "run" ? item.rows[0]!.lead.time : item.row.lead.time;
const lineEntry = (item: HistoryRun | OpenedLine) =>
  item.kind === "opened" ? null : item.kind === "run" ? item.rows[0]!.lead : item.row.lead;

/**
 * Day groups of rows and runs, each line knowing whether the line above names the same actor. Opened files join in
 * time order, but only as far back as the loaded changes reach while older pages remain, so a later page never
 * slips a change in above an opened file it should follow.
 */
export function activityDays(
  rows: readonly HistoryRowModel[],
  opened: readonly MarkedEntry[],
  options: { complete: boolean; locale: string; t: HistoryMessages; env: HistoryEnvironment },
): ActivityDay[] {
  const days = new Map<string, ActivityDay>();
  const day = (iso: string) => {
    const key = dayKey(iso, options.env.timeZone);
    let found = days.get(key);
    if (!found) {
      found = { key, ...dayHeading(iso, options.locale, options.t, options.env), items: [] };
      days.set(key, found);
    }
    return found;
  };
  for (const group of dayGroups(rows, options.locale, options.t, options.env))
    for (const item of historyRuns(group.rows)) day(lineTime(item)).items.push({ item, repeat: false });
  const oldest = rows.at(-1)?.entries.at(-1)?.time;
  for (const item of opened) {
    if (!options.complete && (!oldest || item.markedAt < oldest)) continue;
    day(item.markedAt).items.push({ item: { kind: "opened", key: `opened:${item.base.id}:${item.entry.path}`, item }, repeat: false });
  }
  return [...days.values()]
    .sort((a, b) => b.key.localeCompare(a.key))
    .map((group) => {
      const items = group.items.sort((a, b) => lineTime(b.item).localeCompare(lineTime(a.item)));
      return {
        ...group,
        items: items.map((line, index) => {
          const entry = lineEntry(line.item);
          const previous = index > 0 ? lineEntry(items[index - 1]!.item) : null;
          return { ...line, repeat: !!entry && !!previous && sameActor(previous, entry) };
        }),
      };
    });
}

export type ActivityViewProps = {
  env: HistoryEnvironment;
  actions?: HistoryActions;
  filters: ActivityFilters;
  onFiltersChange: (filters: ActivityFilters) => void;
  /** Bases and people this person may filter by; labels are final display names. */
  bases: readonly { id: string; label: string }[];
  people: readonly { id: string; label: string }[];
  /** Authorized SSR snapshot for `filters`. */
  initial?: { filters: ActivityFilters; page: ActivityPage } | null;
  load: (request: ActivityRequest, signal: AbortSignal) => Promise<ActivityPage>;
  loadChain: (entry: ActivityEntry, signal: AbortSignal) => Promise<ActivityChain>;
  loadBatch?: (entry: ActivityEntry, signal: AbortSignal) => Promise<ActivityBatchContext>;
  /** Configured retention, named when a history search finds nothing. */
  retentionDays: number;
  /** Optional trailing head controls, such as the administration's export. */
  headActions?: JSX.Element;
  /**
   * Files this person opened, joined into "Me" only. `initial` is the server's authorized list for the first view;
   * `load` reads it again. Without it "Me" shows changes alone.
   */
  opened?: { initial?: readonly MarkedEntry[] | null; load: (signal: AbortSignal) => Promise<readonly MarkedEntry[]> };
};

export default function ActivityView(props: ActivityViewProps) {
  const h = useHistoryMessages();
  const locale = useLocale();
  const source = () => filterKey(props.filters);
  const pages = query.createInfinite({
    source,
    initial:
      props.initial && filterKey(props.initial.filters) === source()
        ? { source: source(), pages: [{ source: source(), page: props.initial.page }] }
        : undefined,
    loadPage: async (key, { cursor, abortSignal }) => ({
      source: key,
      page: await props.load({ ...activityRequest(props.filters, props.env), ...(cursor ? { cursor } : {}) }, abortSignal),
    }),
    getNextCursor: (result: { source: string; page: ActivityPage }) => result.page.next,
  });
  // The query keeps its last good value while a new source loads; it is not a result for the new filters.
  const visiblePages = createMemo(() =>
    pages
      .pages()
      .filter((result) => result.source === source())
      .map((result) => result.page),
  );
  const entries = createMemo(() => visiblePages().flatMap((page) => page.items));
  const rows = createMemo(() => historyRows(entries(), { batches: true, merge: true }));
  const [openRuns, setOpenRuns] = createSignal<ReadonlySet<string>>(new Set(openedRuns));
  const toggleRun = (key: string, open: boolean) => {
    if (open) openedRuns.add(key);
    else openedRuns.delete(key);
    setOpenRuns(new Set(openedRuns));
  };
  /** "Me" is the person's own activity: no actor column, and the files they opened join in. */
  const mine = () => props.filters.actor === "me";
  const mode = () => (mine() ? ("me" as const) : ("all" as const));
  const recent = query.create({
    source: () => "opened",
    enabled: () => mine() && !!props.opened,
    initial: props.opened?.initial ? { source: "opened", data: props.opened.initial } : undefined,
    load: (_, { abortSignal }) => props.opened!.load(abortSignal),
  });
  const start = useStartMessages();
  const opened = () => (mine() ? (recent.data() ?? []) : []);
  // Scoped views name one place; opened files then belong to no filter and stay out.
  const narrowed = () => !!(props.filters.baseId || props.filters.action || props.filters.when || props.filters.q);
  const waitingForRecent = () => mine() && !narrowed() && !!props.opened && (!!recent.error() || recent.loading());
  const groups = createMemo(() =>
    activityDays(rows(), narrowed() ? [] : opened(), { complete: !pages.hasMore(), locale: locale(), t: h(), env: props.env }),
  );
  const limited = () => visiblePages().some((page) => page.searchLimitReached);
  const [text, setText] = createSignal(props.filters.q ?? "");
  // Back and forward change the URL; the field follows it.
  createEffect(
    on(
      () => props.filters.q,
      (q) => setText(q ?? ""),
      { defer: true },
    ),
  );
  // "Me" is where Activity starts; anything else, "All" included, is a filter that Reset takes back.
  const filtered = () => !!(props.filters.baseId || props.filters.path || !mine() || props.filters.action || props.filters.when);
  const change = (patch: Partial<ActivityFilters>) => {
    const next: ActivityFilters = { ...props.filters, ...patch };
    for (const key of Object.keys(next) as (keyof ActivityFilters)[])
      if (next[key] === undefined || (next[key] === "" && key !== "path")) delete next[key];
    props.onFiltersChange(next);
  };
  const resetFilters = () =>
    change({ baseId: undefined, path: undefined, scope: undefined, actor: "me", action: undefined, when: undefined });
  /** "Who": a segmented "Me | All" row, then the people; choosing a person replaces "Me" or "All" and back. */
  const whoValue = () => [props.filters.actor ?? "all"];
  const changeWho = (value: string[]) => {
    const added = value.find((item) => !whoValue().includes(item));
    if (added) change({ actor: added === "all" ? undefined : added });
    else if (!value.length) change({ actor: undefined });
  };
  const submit = () => change({ q: text().trim() || undefined });
  const single = (value: string[]) => value.at(-1);
  const placeLabel = () => props.bases.find((base) => base.id === props.filters.baseId)?.label;
  const emptyText = () => {
    const place = placeLabel();
    const range = props.filters.when
      ? h()[({ today: "rangeToday", "7": "range7", "30": "range30", "365": "range365" } as const)[props.filters.when]]
      : null;
    if (place && range) return h().emptyIn.replace("{place}", place).replace("{range}", range);
    if (range) return h().emptyRange.replace("{range}", range);
    if (place) return h().emptyPlace.replace("{place}", place);
    return h().emptyAny;
  };
  const loadedOnce = () => visiblePages().length > 0;
  const actionLabel = (action: HistoryAction) => {
    const labels: Partial<Record<HistoryAction, string>> = {
      "folder.create": h().whatCreated,
      "file.upload": h().whatUploaded,
      "file.overwrite": h().whatOverwritten,
      "file.edit": h().whatEdited,
      "item.rename": h().whatRenamed,
      "item.move": h().whatMoved,
      "item.copy": h().whatCopied,
      "item.trash": h().whatTrashed,
      "item.restore": h().whatRestored,
      "item.purge": h().whatPurged,
      "version.restore": h().whatVersionRestored,
      "share.create": h().whatShareCreated,
      "share.revoke": h().whatShareRevoked,
      "item.differs": h().whatDiffers,
      "item.missing": h().whatMissing,
    };
    return labels[action] ?? action;
  };

  return (
    <section class="filesv2-history" aria-label={h().activity}>
      <div class="filesv2-history-head">
        <TextInput
          type="search"
          icon="ti ti-search"
          class="filesv2-history-search"
          placeholder={h().searchPlaceholder}
          aria-label={h().searchLabel}
          maxLength={4096}
          value={text()}
          onValueChange={setText}
          onSubmit={submit}
          clearable
          clearLabel={h().clearSearch}
          onClear={() => {
            setText("");
            if (props.filters.q) change({ q: undefined });
          }}
        />
        <div class="filesv2-history-head__filters k2b-focus-inset">
          <FilterChip
            label={h().filterWho}
            icon="ti ti-user"
            showValue
            value={whoValue()}
            defaultValue={["me"]}
            onValueChange={changeWho}
            options={[
              {
                label: h().whoShow,
                layout: "row",
                options: [
                  { value: "me", label: h().whoMe },
                  { value: "all", label: h().whoAll },
                ],
              },
              ...(props.people.length
                ? [{ label: h().whoPerson, options: props.people.map((person) => ({ value: person.id, label: person.label })) }]
                : []),
            ]}
          />
          <FilterChip
            label={h().filterBase}
            icon="ti ti-folders"
            showValue
            value={props.filters.baseId ? [props.filters.baseId] : []}
            onValueChange={(value) => change({ baseId: single(value), path: undefined, scope: undefined })}
            options={[{ options: props.bases.map((base) => ({ value: base.id, label: base.label })) }]}
          />
          <Show when={props.filters.baseId && props.filters.path}>
            {(path) => (
              <FilterChip
                label={h().filterItem}
                icon="ti ti-file"
                showValue
                value={[path()]}
                onValueChange={(value) => change({ path: single(value), scope: single(value) ? props.filters.scope : undefined })}
                options={[{ options: [{ value: path(), label: path().split("/").at(-1) ?? path() }] }]}
              />
            )}
          </Show>
          <FilterChip
            label={h().filterWhat}
            iconOnly={!props.filters.action}
            icon="ti ti-activity"
            showValue
            value={props.filters.action ? [props.filters.action] : []}
            onValueChange={(value) => change({ action: single(value) as HistoryAction | undefined })}
            options={[{ options: WHAT.map((action) => ({ value: action, label: actionLabel(action) })) }]}
          />
          <FilterChip
            label={h().filterWhen}
            iconOnly={!props.filters.when}
            icon="ti ti-calendar"
            showValue
            value={props.filters.when ? [props.filters.when] : []}
            onValueChange={(value) => change({ when: single(value) as ActivityWhen | undefined })}
            options={[
              {
                options: [
                  { value: "today", label: h().whenToday },
                  { value: "7", label: h().when7 },
                  { value: "30", label: h().when30 },
                  { value: "365", label: h().when365 },
                ],
              },
            ]}
          />
          <Show when={filtered() && (groups().length > 0 || props.filters.q || pages.hasMore() || pages.error())}>
            <Button size="sm" variant="text" class="filesv2-history-link" onClick={resetFilters}>
              {h().reset}
            </Button>
          </Show>
        </div>
        <div class="filesv2-history-head__actions">
          <Show
            when={props.headActions}
            fallback={
              <IconButton label={h().refreshActivity} variant="ghost" disabled={pages.loading()} onClick={() => void pages.refresh()}>
                <i class="ti ti-refresh" aria-hidden="true" />
              </IconButton>
            }
          >
            {props.headActions}
          </Show>
        </div>
      </div>
      <div class="filesv2-history-body" aria-busy={pages.loading() || pages.refreshing()}>
        <Show
          when={
            !props.filters.baseId &&
            !isHistoryUnavailable(pages.error()) &&
            props.bases.some((base) => base.id.startsWith("cloud:")) &&
            props.bases.some((base) => base.id.startsWith("freeipa:"))
          }
        >
          <HistoryUnavailable overview />
        </Show>
        <Show
          when={!props.filters.q || props.filters.baseId?.startsWith("freeipa:") || isHistoryUnavailable(pages.error())}
          fallback={
            <MissingItemView
              query={props.filters.q ?? ""}
              entries={entries()}
              state={
                pages.error() && !loadedOnce() ? "error" : (pages.loading() || pages.refreshing()) && !loadedOnce() ? "loading" : "ready"
              }
              onRetry={() => void pages.refresh()}
              hasMore={pages.hasMore()}
              loadingMore={pages.loadingMore()}
              moreFailed={!!pages.error() && loadedOnce()}
              onLoadMore={() => void (pages.hasMore() ? pages.loadMore() : pages.refresh())}
              limitReached={limited()}
              env={props.env}
              actions={props.actions}
              loadChain={props.loadChain}
              loadBatch={props.loadBatch}
              retentionDays={props.retentionDays}
              onClearSearch={() => {
                setText("");
                change({ q: undefined });
              }}
              onChanged={() => void pages.refresh()}
            />
          }
        >
          <div class="filesv2-history-list filesv2-history-list--compact">
            <Show when={waitingForRecent()}>
              <Show when={recent.error()} fallback={<Placeholder state="loading" title={h().loading} />}>
                <Placeholder
                  state="error"
                  title={start().recentFailed}
                  action={
                    <Button variant="secondary" onClick={() => void recent.refresh()}>
                      {h().retry}
                    </Button>
                  }
                />
              </Show>
            </Show>
            <Switch>
              <Match when={props.filters.baseId?.startsWith("freeipa:") || isHistoryUnavailable(pages.error())}>
                <HistoryUnavailable />
              </Match>
              <Match when={!loadedOnce() && pages.error()}>
                <Placeholder
                  class="filesv2-history-placeholder"
                  state="error"
                  icon="ti ti-alert-triangle"
                  title={h().errorTitle}
                  description={h().errorText}
                  action={
                    <Button variant="secondary" onClick={() => void pages.refresh()}>
                      <i class="ti ti-refresh" aria-hidden="true" />
                      {h().retry}
                    </Button>
                  }
                />
              </Match>
              <Match when={!loadedOnce()}>
                <p class="sr-only" role="status">
                  {h().loading}
                </p>
                <Skeleton class="filesv2-history-skeleton__day" />
                <SkeletonRows count={4} variant="compact" />
                <Skeleton class="filesv2-history-skeleton__day" />
                <SkeletonRows count={3} variant="compact" />
              </Match>
              <Match when={groups().length === 0 && (pages.hasMore() || pages.error())}>
                <p class="filesv2-history-scanned">{h().nothingVisibleYet}</p>
                <MoreFooter
                  hasMore={pages.hasMore()}
                  loadingMore={pages.loadingMore()}
                  failed={!!pages.error()}
                  limitReached={limited()}
                  onMore={() => void (pages.hasMore() ? pages.loadMore() : pages.refresh())}
                />
              </Match>
              <Match when={groups().length === 0 && waitingForRecent()}>{null}</Match>
              <Match when={groups().length === 0 && mine() && !narrowed()}>
                {/* Nothing of their own yet: the way to everyone else's changes is one click. */}
                <Placeholder
                  class="filesv2-history-placeholder"
                  state="empty"
                  icon="ti ti-history"
                  title={h().noMineTitle}
                  description={h().noMineText}
                  action={
                    <Button variant="secondary" onClick={() => change({ actor: undefined })}>
                      <i class="ti ti-users" aria-hidden="true" />
                      {h().showAll}
                    </Button>
                  }
                />
              </Match>
              <Match when={groups().length === 0}>
                <Placeholder
                  class="filesv2-history-placeholder"
                  state={filtered() ? "no-results" : "empty"}
                  icon="ti ti-history"
                  title={filtered() ? h().emptyTitle : h().noActivityTitle}
                  description={filtered() ? emptyText() : h().noActivityText}
                  action={
                    filtered() ? (
                      <Button variant="secondary" onClick={resetFilters}>
                        <i class="ti ti-filter-off" aria-hidden="true" />
                        {h().resetFilters}
                      </Button>
                    ) : undefined
                  }
                />
              </Match>
              <Match when={groups().length > 0}>
                <For each={groups()}>
                  {(group) => (
                    <section class="filesv2-history-day" aria-label={group.detail ? `${group.label}, ${group.detail}` : group.label}>
                      <h2 class="filesv2-history-day__title">
                        {group.label}
                        <Show when={group.detail}>
                          <small>{group.detail}</small>
                        </Show>
                      </h2>
                      <ul class="filesv2-history-rows">
                        <For each={group.items}>
                          {(line) => (
                            <li>
                              <Switch>
                                <Match when={line.item.kind === "row" && line.item}>
                                  {(single) => (
                                    <HistoryRow
                                      row={single().row}
                                      env={props.env}
                                      actions={props.actions}
                                      context="activity"
                                      dated
                                      variant="compact"
                                      mode={mode()}
                                      links
                                      repeat={line.repeat}
                                      onChanged={() => void pages.refresh()}
                                    />
                                  )}
                                </Match>
                                <Match when={line.item.kind === "run" && line.item}>
                                  {(run) => (
                                    <HistoryRunRow
                                      rows={run().rows}
                                      env={props.env}
                                      actions={props.actions}
                                      mode={mode()}
                                      links
                                      repeat={line.repeat}
                                      expanded={openRuns().has(run().key)}
                                      onToggle={(open) => toggleRun(run().key, open)}
                                      onChanged={() => void pages.refresh()}
                                    />
                                  )}
                                </Match>
                                <Match when={line.item.kind === "opened" && line.item}>
                                  {(file) => <OpenedRow item={file().item} env={props.env} bases={props.bases} />}
                                </Match>
                              </Switch>
                            </li>
                          )}
                        </For>
                      </ul>
                    </section>
                  )}
                </For>
                <MoreFooter
                  hasMore={pages.hasMore()}
                  loadingMore={pages.loadingMore()}
                  failed={!!pages.error()}
                  limitReached={limited()}
                  onMore={() => void (pages.hasMore() ? pages.loadMore() : pages.refresh())}
                />
              </Match>
            </Switch>
          </div>
        </Show>
      </div>
    </section>
  );
}
