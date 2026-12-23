import { trackNavigation } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import {
  Button,
  Dropdown,
  FilterChip,
  type FilterChipSection,
  Illustration,
  InlineGuidance,
  Placeholder,
  Skeleton,
  TextInput,
  useLocale,
  VirtualFeed,
} from "@k2b/ui";
import { createEffect, createMemo, createSignal, Match, on, Show, Switch } from "solid-js";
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
import { HistoryRow, HistoryRunRow, OpenedRow, SkeletonRows } from "./history-rows";
import MissingItemView from "./MissingItemView";
import { useStartMessages } from "./start/start-messages";
import { useStateMessages } from "./state-messages";
import { ActivityScope } from "./v2/activity-scope";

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
  "admin.read",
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
 * Runs and batches this tab has opened. They stay open when the person comes back from a file they opened from the history;
 * opening is presentation only, so a reload starts closed.
 */
const openedRuns = new Set<string>();

/** A file the person opened, shown only in their own activity ("Me"); the server authorized it for this read. */
export type OpenedLine = { kind: "opened"; key: string; item: MarkedEntry };
export type ActivityLine = { item: HistoryRun | OpenedLine; repeat: boolean };
export type ActivityDay = { key: string; label: string; detail: string | null; items: ActivityLine[] };

const singleRow = (item: ActivityLine["item"]) => (item.kind === "row" ? item.row : null);
const runRows = (item: ActivityLine["item"]) => (item.kind === "run" ? item.rows : null);
const openedItem = (item: ActivityLine["item"]) => (item.kind === "opened" ? item.item : null);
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
  /**
   * Files this person opened, joined into "Me" only. `initial` is the server's authorized list for the first view;
   * `load` reads it again. Without it "Me" shows changes alone.
   */
  opened?: { initial?: readonly MarkedEntry[] | null; load: (signal: AbortSignal) => Promise<readonly MarkedEntry[]> };
};

export default function ActivityView(props: ActivityViewProps) {
  const h = useHistoryMessages();
  const s = useStateMessages();
  const start = useStartMessages();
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
  trackNavigation(() => visiblePages().length === 0 && (pages.loading() || pages.refreshing()));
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
  const opened = () => (mine() ? (recent.data() ?? []) : []);
  // Scoped views name one place; opened files then belong to no filter and stay out.
  const narrowed = () => !!(props.filters.baseId || props.filters.action || props.filters.when || props.filters.q);
  // Without its opened files "Me" shows the changes and says what is missing, also while it reads them again.
  const [retryingRecent, setRetryingRecent] = createSignal(false);
  const retryRecent = async () => {
    setRetryingRecent(true);
    await recent.refresh();
    setRetryingRecent(false);
  };
  const recentFailed = () => mine() && !narrowed() && loadedOnce() && (!!recent.error() || retryingRecent());
  const groups = createMemo(() =>
    activityDays(rows(), narrowed() ? [] : opened(), { complete: !pages.hasMore(), locale: locale(), t: h(), env: props.env }),
  );
  // An older page can extend an existing day or run. Keep the mounted disclosure and its focus by key.
  const lines = createMemo(() => {
    const byKey = new Map<string, { day: ActivityDay; line: ActivityLine; connected: boolean }>();
    for (const day of groups()) {
      for (const line of day.items) {
        const { item } = line;
        byKey.set(item.kind === "row" ? item.row.key : item.key, { day, line, connected: line !== day.items.at(-1) });
      }
    }
    return byKey;
  });
  const [refreshError, setRefreshError] = createSignal<Error | null>(null);
  const refresh = async () => {
    await pages.refresh();
    setRefreshError(pages.error());
  };
  const loadMore = async () => {
    await pages.loadMore();
    if (pages.error()) throw new Error(h().olderFailed);
  };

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
  /** One person of the list instead of "Me" or "All". */
  const person = () => (props.filters.actor && !mine() ? props.filters.actor : undefined);
  // "Me" and "All" are the two halves of Activity; only what narrows one of them is a filter that Reset takes back.
  const filtered = () => !!(props.filters.baseId || props.filters.path || person() || props.filters.action || props.filters.when);
  const change = (patch: Partial<ActivityFilters>) => {
    const next: ActivityFilters = { ...props.filters, ...patch };
    for (const key of Object.keys(next) as (keyof ActivityFilters)[])
      if (next[key] === undefined || (next[key] === "" && key !== "path")) delete next[key];
    props.onFiltersChange(next);
  };
  const resetFilters = () =>
    change({
      baseId: undefined,
      path: undefined,
      scope: undefined,
      actor: mine() ? "me" : undefined,
      action: undefined,
      when: undefined,
    });
  const submit = () => change({ q: text().trim() || undefined });
  const single = (value: string[]) => value.at(-1);
  // One button holds every filter; each one set stands in words in a row of its own below the head.
  const sections = (): Record<"who" | "base" | "what" | "when", FilterChipSection> => ({
    base: { label: h().filterBase, options: props.bases.map((base) => ({ value: base.id, label: base.label })) },
    what: { label: h().filterWhat, options: WHAT.map((action) => ({ value: action, label: actionLabel(action) })) },
    when: {
      label: h().filterWhen,
      options: [
        { value: "today", label: h().whenToday },
        { value: "7", label: h().when7 },
        { value: "30", label: h().when30 },
        { value: "365", label: h().when365 },
      ],
    },
    who: { label: h().whoPerson, options: props.people.map((entry) => ({ value: entry.id, label: entry.label })) },
  });
  const chosen = () => [props.filters.baseId, props.filters.action, props.filters.when, person()].flatMap((value) => value ?? []);
  /** The one value of a section in the next choice: the added one wins over the one it replaces. */
  const pick = (values: string[], section: FilterChipSection) => {
    const own = values.filter((value) => section.options.some((option) => option.value === value));
    return own.find((value) => !chosen().includes(value)) ?? own[0];
  };
  const changeAll = (values: string[]) => {
    const { base, what, when, who } = sections();
    const baseId = pick(values, base);
    const chosenPerson = pick(values, who);
    change({
      baseId,
      ...(baseId === props.filters.baseId ? {} : { path: undefined, scope: undefined }),
      action: pick(values, what) as HistoryAction | undefined,
      when: pick(values, when) as ActivityWhen | undefined,
      actor: chosenPerson ?? (mine() ? "me" : undefined),
    });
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
      "admin.read": h().whatAdminRead,
      "item.differs": h().whatDiffers,
      "item.missing": h().whatMissing,
    };
    return labels[action] ?? action;
  };

  return (
    <section class="filesv2-history" aria-label={h().activity}>
      <header class="filesv2-history-head">
        <h1 class="filesv2-history-head__title">{h().activity}</h1>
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
        <FilterChip
          label={h().filter}
          icon="ti ti-adjustments-horizontal"
          iconOnly
          variant="ghost"
          position="bottom-right"
          value={chosen()}
          onValueChange={changeAll}
          options={[sections().base, sections().what, sections().when, ...(props.people.length ? [sections().who] : [])]}
        />
        <Dropdown.Root
          items={[{ label: h().refreshActivity, icon: "ti ti-refresh", disabled: pages.loading(), action: () => void refresh() }]}
          align="end"
        >
          <Dropdown.Trigger iconOnly variant="ghost" label={h().activityActions}>
            <i class="ti ti-dots" aria-hidden="true" />
          </Dropdown.Trigger>
        </Dropdown.Root>
        <div class="filesv2-history-head__scope k2-ui">
          <ActivityScope
            label={h().whoShow}
            mine={mine()}
            labels={{ mine: h().whoMe, all: h().whoAll }}
            onChange={(own) => change({ actor: own ? "me" : undefined })}
          />
        </div>
      </header>
      <Show when={filtered()}>
        <div class="filesv2-history-filters k2b-focus-inset">
          <Show when={person()}>
            {(value) => (
              <FilterChip
                label={h().filterWho}
                icon="ti ti-user"
                showValue
                value={[value()]}
                onValueChange={(values) => change({ actor: single(values) })}
                options={[sections().who]}
              />
            )}
          </Show>
          <Show when={props.filters.baseId}>
            {(value) => (
              <FilterChip
                label={h().filterBase}
                icon="ti ti-folders"
                showValue
                value={[value()]}
                onValueChange={(values) => change({ baseId: single(values), path: undefined, scope: undefined })}
                options={[sections().base]}
              />
            )}
          </Show>
          <Show when={props.filters.baseId && props.filters.path}>
            {(path) => (
              <FilterChip
                label={h().filterItem}
                icon="ti ti-file"
                showValue
                value={[path()]}
                onValueChange={(values) => change({ path: single(values), scope: single(values) ? props.filters.scope : undefined })}
                options={[{ options: [{ value: path(), label: path().split("/").at(-1) ?? path() }] }]}
              />
            )}
          </Show>
          <Show when={props.filters.action}>
            {(value) => (
              <FilterChip
                label={h().filterWhat}
                icon="ti ti-activity"
                showValue
                value={[value()]}
                onValueChange={(values) => change({ action: single(values) as HistoryAction | undefined })}
                options={[sections().what]}
              />
            )}
          </Show>
          <Show when={props.filters.when}>
            {(value) => (
              <FilterChip
                label={h().filterWhen}
                icon="ti ti-calendar"
                showValue
                value={[value()]}
                onValueChange={(values) => change({ when: single(values) as ActivityWhen | undefined })}
                options={[sections().when]}
              />
            )}
          </Show>
          <Button size="sm" variant="text" class="filesv2-history-link" onClick={resetFilters}>
            {h().reset}
          </Button>
        </div>
      </Show>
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
          <div class="filesv2-history-list" classList={{ "filesv2-history-list--feed": groups().length > 0 }}>
            <Show when={recentFailed()}>
              <InlineGuidance role="alert" tone="danger">
                {start().recentFailed}{" "}
                <Button size="sm" variant="text" loading={retryingRecent()} onClick={() => void retryRecent()}>
                  {h().retry}
                </Button>
              </InlineGuidance>
            </Show>
            <Switch>
              <Match when={props.filters.baseId?.startsWith("freeipa:") || isHistoryUnavailable(pages.error())}>
                <Placeholder
                  class="filesv2-history-state"
                  description={h().historyLocalOnly}
                  illustration={<Illustration name="missing" />}
                />
              </Match>
              <Match when={!loadedOnce() && pages.error()}>
                <Placeholder
                  state="error"
                  class="filesv2-history-state"
                  title={h().errorTitle}
                  description={s().againFilters}
                  illustration={<Illustration name="error" />}
                  inlineAction={{ label: s().again, onClick: () => void pages.refresh() }}
                />
              </Match>
              <Match when={!loadedOnce()}>
                <p class="sr-only" role="status">
                  {h().loading}
                </p>
                <Skeleton class="filesv2-history-skeleton__day" />
                <div class="k2-ui" aria-hidden="true">
                  <SkeletonRows count={4} />
                </div>
                <Skeleton class="filesv2-history-skeleton__day" />
                <div class="k2-ui" aria-hidden="true">
                  <SkeletonRows count={3} />
                </div>
              </Match>
              <Match when={groups().length === 0 && (pages.hasMore() || pages.error())}>
                {/* one element through loading and a failure, so the underlined words keep the focus */}
                <Placeholder
                  class="filesv2-history-state"
                  title={pages.error() ? h().olderNotLoaded : h().nothingYet}
                  description={pages.error() ? s().againText : s().can}
                  illustration={<Illustration name={pages.error() ? "error" : "search"} />}
                  inlineAction={{
                    label: pages.error() ? s().again : h().loadOlderInline,
                    busy: pages.loadingMore(),
                    onClick: () => void (pages.hasMore() ? pages.loadMore() : pages.refresh()),
                  }}
                />
                <Show when={limited()}>
                  <InlineGuidance tone="info">{h().searchLimit}</InlineGuidance>
                </Show>
              </Match>
              {/* opened files that are not read yet may still fill the list */}
              <Match when={groups().length === 0 && mine() && !narrowed() && (recentFailed() || recent.loading())}>{null}</Match>
              <Match when={groups().length === 0 && mine() && !narrowed()}>
                {/* Nothing of their own yet: the way to everyone else's changes is one click. */}
                <Placeholder
                  class="filesv2-history-state"
                  title={h().noMineTitle}
                  description={s().can}
                  illustration={<Illustration name="welcome" />}
                  inlineAction={{ label: h().showEveryone, onClick: () => change({ actor: undefined }) }}
                />
              </Match>
              <Match when={groups().length === 0 && filtered()}>
                <Placeholder
                  state="no-results"
                  class="filesv2-history-state"
                  title={h().emptyTitle}
                  description={s().can}
                  illustration={<Illustration name="filter" />}
                  inlineAction={{ label: s().resetFilters, onClick: resetFilters }}
                />
              </Match>
              <Match when={groups().length === 0}>
                <Placeholder class="filesv2-history-state" description={h().noActivity} illustration={<Illustration name="welcome" />} />
              </Match>
              <Match when={groups().length > 0}>
                <Show when={pages.error() && pages.error() === refreshError()}>
                  <InlineGuidance role="alert" tone="danger">
                    {h().historyFailed}{" "}
                    <Button size="sm" variant="text" loading={pages.refreshing()} onClick={() => void refresh()}>
                      {h().retry}
                    </Button>
                  </InlineGuidance>
                </Show>
                <VirtualFeed
                  anchor="start"
                  label={h().activity}
                  items={[...lines().keys()]}
                  getKey={(id) => id}
                  estimateSize={() => 48}
                  hasMore={pages.hasMore()}
                  onLoadMore={loadMore}
                  stickySeparators
                  separator={(id, previous) => {
                    const day = lines().get(id)?.day;
                    if (!day || (previous && lines().get(previous)?.day === day)) return;
                    return (
                      <span role="heading" aria-level="2" class="filesv2-history-day__title">
                        {day.label}
                      </span>
                    );
                  }}
                >
                  {(id) => (
                    <div class="filesv2-history-rows k2-ui" role="list">
                      <Show when={lines().get(id)?.line}>
                        {(line) => {
                          const item = () => line().item;
                          const connected = () => lines().get(id)?.connected;
                          return (
                            <Switch>
                              <Match when={singleRow(item())}>
                                {(single) => (
                                  <HistoryRow
                                    connected={connected()}
                                    row={single()}
                                    env={props.env}
                                    actions={props.actions}
                                    context="activity"
                                    dated
                                    variant="compact"
                                    mode={mode()}
                                    links
                                    repeat={line().repeat}
                                    expanded={openRuns().has(id)}
                                    onToggle={(open) => toggleRun(id, open)}
                                    onChanged={() => void refresh()}
                                  />
                                )}
                              </Match>
                              <Match when={runRows(item())}>
                                {(run) => (
                                  <HistoryRunRow
                                    connected={connected()}
                                    rows={run()}
                                    env={props.env}
                                    actions={props.actions}
                                    mode={mode()}
                                    links
                                    repeat={line().repeat}
                                    expanded={openRuns().has(id)}
                                    onToggle={(open) => toggleRun(id, open)}
                                    onChanged={() => void refresh()}
                                  />
                                )}
                              </Match>
                              <Match when={openedItem(item())}>
                                {(file) => <OpenedRow connected={connected()} item={file()} env={props.env} bases={props.bases} />}
                              </Match>
                            </Switch>
                          );
                        }}
                      </Show>
                    </div>
                  )}
                </VirtualFeed>
              </Match>
            </Switch>
          </div>
        </Show>
      </div>
    </section>
  );
}
