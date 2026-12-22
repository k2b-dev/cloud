import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { navigate as commitHistory, trackNavigation } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import {
  Bar,
  Button,
  Canvas,
  Chip,
  Digest,
  Empty,
  Failed,
  HeadSearch,
  Illustration,
  Loading,
  Menu,
  type MenuEntry,
  type NavProps,
  Notice,
  Pane,
  Text,
  useLocale,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, Match, on, Show, Switch, untrack } from "solid-js";
import {
  type ActivityBasesPage,
  ActivityBasesPageSchema,
  type ActivityEntry,
  type ActivityPage,
  type HistoryAction,
} from "../../activity-contracts";
import { apiClient } from "../../api/client";
import {
  type AdminActivityBase,
  type AdminActivityFilters,
  type AdminBasesLoader,
  adminActivityHref,
  adminBaseLabel,
  adminBaseOptions,
  adminChannel,
  adminItem,
  adminPlaceDescriber,
  adminTime,
  adminWhat,
  adminWho,
  entryBase,
  loadAdminBaseLabels,
} from "../admin-history";
import { useAdminHistoryMessages } from "../admin-history-messages";
import { openAdminBasePicker, openExportHistoryDialog } from "../ExportHistoryDialog";
import { isHistoryUnavailable } from "../HistoryUnavailable";
import { actorOf, dayGroups, type HistoryEnvironment, historyRows, statusOf } from "../history-actions";
import { loadActivity } from "../history-api";
import { useHistoryMessages } from "../history-messages";
import { type ActivityWhen, activityRequest } from "../history-requests";
import { read } from "./actions";
import { filesAdminMessages } from "./messages";
import { PendingRows, pendingLayout } from "./pending-layout";

function PendingActivity(props: { count: number; heights?: readonly number[] }) {
  return (
    <div aria-hidden="true" inert>
      <Digest>
        <PendingRows count={props.count} heights={props.heights}>
          {() => <Loading rows={1} lines={2} lead="timeline" />}
        </PendingRows>
      </Digest>
    </div>
  );
}

export type ActivityData = {
  filters: AdminActivityFilters;
  now: string;
  timeZone: string;
  retentionDays: number;
  bases: ActivityBasesPage | null;
  baseLabels?: AdminActivityBase[] | null;
  initial?: { filters: AdminActivityFilters; page: ActivityPage } | null;
};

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
/** The tone of a running, unclear, failed or skipped change, as the state pills draw it. */
const STATUS_TONE = { running: "run", warning: "warn", error: "bad", neutral: "quiet" } as const;
const filterKey = (filters: AdminActivityFilters) =>
  JSON.stringify([filters.baseId ?? null, filters.actor ?? null, filters.action ?? null, filters.when ?? null, filters.q ?? null]);

/**
 * Aktivität: who changed which file in which storage and how, across all storages, grouped by day; for the question
 * "who deleted this?" and for the export to an audit. The filters (storage, who, what, when) live in the address and
 * show as a row of chips only while one is active. Ported from cloud-dev/files-admin-v2 v2 (screens 17–20).
 */
export default function Activity(props: ActivityData & { nav: NavProps }) {
  const locale = useLocale();
  const t = () => filesAdminMessages.resolve([locale()]).t;
  const h = useHistoryMessages();
  const a = useAdminHistoryMessages();
  // A filter changes the current entry. The list reads its own pages.
  const [filters, setFilters] = createSignal(props.filters);
  // back and forward change the address and so the page's filters: the list follows them
  createEffect(
    on(
      () => filterKey(props.filters),
      () => setFilters(props.filters),
      { defer: true },
    ),
  );
  const change = (patch: Partial<AdminActivityFilters>) => {
    const next: AdminActivityFilters = { ...filters(), ...patch };
    for (const key of Object.keys(next) as (keyof AdminActivityFilters)[]) if (!next[key]) delete next[key];
    setFilters(next);
    commitHistory(adminActivityHref(next), { replace: true, scroll: "manual", viewTransition: false });
  };
  const resetFilters = () => change({ baseId: undefined, actor: undefined, action: undefined, when: undefined });
  const loadBases: AdminBasesLoader = async (input, signal) =>
    ActivityBasesPageSchema.parse(
      await read(await apiClient.admin.activity.bases.$get({ query: input }, { init: { signal } }), t().failed),
    );

  const [pickedLabels, setLabels] = createSignal<AdminActivityBase[]>([...(props.bases?.items ?? []), ...(props.baseLabels ?? [])]);
  const source = () => filterKey(filters());
  const pages = query.createInfinite({
    source,
    initial: {
      source: source(),
      pages: [{ source: source(), page: props.initial && filterKey(props.initial.filters) === source() ? props.initial.page : null }],
    },
    loadPage: async (key, { cursor, abortSignal }) => ({
      source: key,
      page: await loadActivity(
        { ...activityRequest(filters(), { now: props.now, timeZone: props.timeZone }), ...(cursor ? { cursor } : {}) },
        abortSignal,
        h().errorTitle,
      ),
    }),
    getNextCursor: (result: { source: string; page: ActivityPage | null }) => result.page?.next,
  });
  const visiblePages = createMemo(() =>
    pages
      .pages()
      .filter((result) => result.source === source())
      .flatMap((result) => (result.page ? [result.page] : [])),
  );
  const entries = createMemo(() => visiblePages().flatMap((page) => page.items));
  // Later pages resolve only the metadata they need. The initial result, including failure, belongs to SSR.
  const labelSource = createMemo(() => ({ entries: entries(), selected: filters().baseId }));
  const labelsEnabled = () => visiblePages().length > 0 && !filters().baseId?.startsWith("freeipa:");
  const labelRead = query.create({
    source: labelSource,
    initial: { source: labelSource(), data: props.baseLabels === null ? null : pickedLabels() },
    enabled: labelsEnabled,
    load: (input, { abortSignal }) => loadAdminBaseLabels(input.entries, untrack(labels), input.selected, loadBases, abortSignal),
  });
  const labels = (): AdminActivityBase[] => [
    ...new Map([...pickedLabels(), ...(labelRead.data() ?? [])].map((base) => [base.bindingId, base])).values(),
  ];
  const byBinding = createMemo(() => new Map(labels().map((base) => [base.bindingId, base])));
  const env = createMemo<HistoryEnvironment>(() => ({
    now: props.now,
    timeZone: props.timeZone,
    describePlace: adminPlaceDescriber(byBinding(), a(), locale()),
  }));
  const rows = createMemo(() => historyRows(entries(), { batches: true }));
  const limited = () =>
    placeholders()
      ? pages.pages().some((result) => result.page?.searchLimitReached)
      : visiblePages().some((page) => page.searchLimitReached);
  const unavailable = () => filters().baseId?.startsWith("freeipa:") || isHistoryUnavailable(pages.error());

  const labelsFailed = createMemo<boolean>(
    (failed) => labelsEnabled() && (Boolean(labelRead.error()) || labelRead.data() === null || (labelRead.refreshing() && failed)),
    false,
  );
  const labelsLoading = () => labelRead.loading() || labelRead.refreshing();
  const initialFailed = () => pages.pages().some((result) => result.source === source() && result.page === null);
  const retry = () => pages.refresh();
  const olderFailed = createMemo<boolean>(
    (failed) => visiblePages().length > 0 && (Boolean(pages.error()) || ((pages.loadingMore() || pages.refreshing()) && failed)),
    false,
  );
  const previousRows = createMemo(() =>
    historyRows(
      pages.pages().flatMap((result) => result.page?.items ?? []),
      { batches: true },
    ),
  );
  const placeholders = () => (pages.loading() || pages.refreshing()) && visiblePages().length === 0;
  trackNavigation(placeholders);
  const knownEmpty = () => previousRows().length === 0 && pages.pages().some((result) => result.page !== null);
  const groups = createMemo(() => new Map(dayGroups(rows(), locale(), h(), env()).map((group) => [group.key, group])));
  const layout = pendingLayout(source, () => placeholders() || pages.loadingMore());
  const moreCount = () => Math.max(historyRows(visiblePages().at(-1)?.items ?? [], { batches: true }).length, 1);

  // people to filter by are the actors seen so far; the reader has no directory of them
  const people = createMemo(() => {
    const known: Record<string, string> = {};
    for (const entry of entries()) if (entry.actor.userId && entry.actor.name) known[entry.actor.userId] = entry.actor.name;
    return known;
  });
  const baseOptions = createMemo(() => adminBaseOptions(labels(), a(), locale()));
  const chooseBase = async () => {
    const picked = await openAdminBasePicker({
      bases: props.bases,
      selected: filters().baseId,
      labels: labels(),
      title: a().base,
      load: async (input, signal) => {
        const page = await loadBases(input, signal);
        setLabels((known) => [...new Map([...known, ...page.items].map((base) => [base.bindingId, base])).values()]);
        return page;
      },
    });
    if (typeof picked === "string") change({ baseId: picked || undefined });
  };
  const whatLabel = (action: HistoryAction) => a()[`what.${action}`];
  const whenLabel = (when: ActivityWhen) => ({ today: h().whenToday, "7": h().when7, "30": h().when30, "365": h().when365 })[when];
  const placeLabel = () => baseOptions().find((base) => base.value === filters().baseId)?.label ?? h().filterBase;
  const filtered = () => !!(filters().baseId || filters().actor || filters().action || filters().when);
  /** Why the list is empty, in the words of the filters: the place and the period. */
  const emptyText = () => {
    const when = filters().when;
    const range = when ? h()[({ today: "rangeToday", "7": "range7", "30": "range30", "365": "range365" } as const)[when]] : null;
    const place = filters().baseId ? baseOptions().find((base) => base.value === filters().baseId)?.label : undefined;
    if (place && range) return h().emptyIn.replace("{place}", place).replace("{range}", range);
    if (place) return h().emptyPlace.replace("{place}", place);
    return range ? a().emptyAllRange.replace("{range}", range) : a().emptyAll;
  };
  const filterMenu = (): MenuEntry[] => [
    {
      title: h().filterBase,
      choice: filters().baseId ?? "",
      onChoose: (value) => (value === "search-bases" ? void chooseBase() : change({ baseId: value || undefined })),
      items: [
        { label: a().allBases, value: "" },
        ...baseOptions().map((base) => ({ label: base.label, value: base.value })),
        { label: a().baseSearchMore, value: "search-bases" },
      ],
    },
    {
      title: h().filterWho,
      choice: filters().actor ?? "",
      onChoose: (value) => change({ actor: value || undefined }),
      items: [{ label: t().allPeople, value: "" }, ...Object.entries(people()).map(([value, label]) => ({ label, value }))],
    },
    {
      title: h().filterWhat,
      choice: filters().action ?? "",
      onChoose: (value) => change({ action: (value || undefined) as HistoryAction | undefined }),
      items: [{ label: t().allChanges, value: "" }, ...WHAT.map((action) => ({ label: whatLabel(action), value: action }))],
    },
    {
      title: h().filterWhen,
      choice: filters().when ?? "",
      onChoose: (value) => change({ when: (value || undefined) as ActivityWhen | undefined }),
      items: [
        { label: t().anyTime, value: "" },
        ...(["today", "7", "30", "365"] as const).map((when) => ({ label: whenLabel(when), value: when })),
      ],
    },
  ];
  const chips = () =>
    [
      filters().baseId ? { key: h().filterBase, value: placeLabel(), clear: () => change({ baseId: undefined }) } : null,
      filters().actor
        ? { key: h().filterWho, value: people()[filters().actor!] ?? h().selectedPerson, clear: () => change({ actor: undefined }) }
        : null,
      filters().action ? { key: h().filterWhat, value: whatLabel(filters().action!), clear: () => change({ action: undefined }) } : null,
      filters().when ? { key: h().filterWhen, value: whenLabel(filters().when!), clear: () => change({ when: undefined }) } : null,
    ].filter((chip) => chip !== null);
  const exportHistory = () =>
    void openExportHistoryDialog({
      title: a().exportTitle,
      filters: filters(),
      bases: props.bases,
      baseLabels: labels(),
      loadBases,
      people: people(),
      whatLabel,
      now: props.now,
    });
  /** Who acted, as a face to draw: a person's name, or the sign of a service and its tone. */
  const signOf = (entry: ActivityEntry): { person?: string; icon: string; tone?: "warn" } => {
    const actor = actorOf(entry, h(), env());
    return {
      person: actor.kind === "person" || actor.kind === "delegate" ? (actor.person?.name ?? actor.label) : undefined,
      icon: (actor.icon ?? "ti ti-user").replace(/^ti ti-/, ""),
      tone: actor.kind === "observed" ? "warn" : undefined,
    };
  };
  const pendingGroups = createMemo(() => {
    let index = 0;
    const known = dayGroups(previousRows(), locale(), h(), env());
    return known.map((group) => {
      const start = index;
      index += group.rows.length;
      return { count: group.rows.length, heights: layout.shape().heights.slice(start, index) };
    });
  });
  /** The tone of what happened: a final deletion is bad, a deviation waits. */
  const whatTone = (row: ReturnType<typeof rows>[number]) =>
    row.lead.action === "item.purge"
      ? "bad"
      : row.lead.action === "item.differs" || row.lead.action === "item.missing"
        ? "warn"
        : undefined;
  const baseOf = (row: ReturnType<typeof rows>[number]) => {
    const base = entryBase(row.lead, byBinding());
    return base ? adminBaseLabel(base, a(), locale()) : labelsLoading() && !labelsFailed() ? a().basesLoading : a().unknownBase;
  };

  return (
    <AdminWorkspace
      nav={props.nav}
      head={
        <Bar
          start={
            <Text muted>
              {filters().baseId ? placeLabel() : a().allBases} · {t().retained({ days: props.retentionDays })}
            </Text>
          }
          end={
            <>
              <HeadSearch
                name="q"
                label={h().searchLabel}
                value={filters().q ?? ""}
                send={{
                  action: "/admin/filesv2",
                  params: [...new URLSearchParams(adminActivityHref({ ...filters(), q: undefined }).split("?")[1] ?? "")],
                  onSearch: (text) => change({ q: text.trim() || undefined }),
                }}
              />
              <Show when={chips().length === 0}>
                <Menu variant="ghost" icon="filter" items={filterMenu()}>
                  {t().filter}
                </Menu>
              </Show>
              <Button icon="download" disabled={unavailable()} onClick={exportHistory}>
                {a().exportButton}
              </Button>
            </>
          }
        />
      }
    >
      <Pane label={t().activity} scrollKey="files-admin-activity">
        <Canvas label={t().activity} height="fill">
          <div ref={layout.ref} class="fa" aria-busy={pages.loading() || pages.refreshing()} data-loading={placeholders() ? "" : undefined}>
            <Show when={chips().length > 0}>
              <div class="fa-fbar">
                <For each={chips()}>
                  {(chip) => (
                    <span class="fa-fchip">
                      <span class="fa-k">{chip.key}:</span> {chip.value}
                      <Button variant="ghost" icon="x" label={`${t().clearFilter}: ${chip.key}`} onClick={chip.clear} />
                    </span>
                  )}
                </For>
                <Menu variant="ghost" icon="plus" items={filterMenu()}>
                  {t().filter}
                </Menu>
                <Button variant="text" onClick={resetFilters}>
                  {t().reset}
                </Button>
              </div>
            </Show>
            <Show when={labelsFailed()}>
              <Notice tone="bad" actions={[{ label: a().retry, icon: "refresh", onClick: () => void labelRead.refresh() }]}>
                {a().basesFailed}
              </Notice>
            </Show>
            <Switch>
              <Match when={unavailable()}>
                <Empty fill illustration={<Illustration name="error" />} text={h().historyUnavailable} />
              </Match>
              <Match when={!placeholders() && visiblePages().length === 0 && (pages.error() || initialFailed())}>
                <Failed text={`${h().errorTitle} ${h().errorText}`} onRetry={retry} />
              </Match>
              <Match when={!placeholders() && previousRows().length === 0 && (pages.hasMore() || pages.error())}>
                <div class="fa-empty">
                  <div class="fa-t2">{h().nothingVisibleYet}</div>
                  <div class="fa-acts">
                    <Button busy={pages.loadingMore()} onClick={() => void (pages.hasMore() ? pages.loadMore() : retry())}>
                      {pages.error() ? h().retry : h().loadOlder}
                    </Button>
                  </div>
                </div>
              </Match>
              <Match when={!placeholders() && (knownEmpty() || (visiblePages().length > 0 && rows().length === 0))}>
                <Empty
                  fill
                  illustration={<Illustration name={filtered() || filters().q ? "filter" : "welcome"} />}
                  title={filtered() || filters().q ? t().nothingFound : h().noActivityTitle}
                  text={filtered() || filters().q ? emptyText() : h().noActivityText}
                  inlineAction={filtered() ? { label: h().resetFilters, onClick: resetFilters } : undefined}
                />
              </Match>
              <Match when={rows().length > 0 || placeholders()}>
                <Show when={placeholders() || pages.loadingMore()}>
                  <span class="fa-sr" role="status">
                    {h().loading}
                  </span>
                </Show>
                <div class="fa-events" aria-busy={placeholders()}>
                  <Show
                    when={!placeholders()}
                    fallback={
                      <For each={pendingGroups()} fallback={<PendingActivity count={1} />}>
                        {(group) => (
                          <>
                            <div class="fa-event-day" aria-hidden="true">
                              <Loading.Text width={90} />
                            </div>
                            <PendingActivity count={group.count} heights={group.heights} />
                          </>
                        )}
                      </For>
                    }
                  >
                    <For each={[...groups().keys()]}>
                      {(key) => {
                        const group = () => groups().get(key)!;
                        return (
                          <>
                            <h3 class="fa-event-day">
                              {group().label}
                              <Show when={group().detail}>
                                {(detail) => (
                                  <Text muted type="meta">
                                    {detail()}
                                  </Text>
                                )}
                              </Show>
                            </h3>
                            <Digest
                              label={group().label}
                              timeline
                              activity={group().rows.map((row) => {
                                const sign = signOf(row.lead);
                                const channel = adminChannel(row.lead, h(), a(), env());
                                const status = statusOf(row.lead, h());
                                const changes = row.entries.length > 1 ? row.entries : undefined;
                                return {
                                  id: row.key,
                                  person: sign.person ? { name: sign.person } : undefined,
                                  icon: sign.icon,
                                  tone: sign.tone,
                                  actor: adminWho(row.lead, h(), a(), env()),
                                  text: (
                                    <>
                                      <Show when={status}>
                                        {(value) => (
                                          <span class="fa-state" data-tone={STATUS_TONE[value().tone]}>
                                            {value().label}
                                          </span>
                                        )}
                                      </Show>
                                      {status ? " · " : ""}
                                      <Show when={whatTone(row)} fallback={adminWhat(row, a())}>
                                        {(tone) => (
                                          <span class="fa-state" data-tone={tone()}>
                                            {adminWhat(row, a())}
                                          </span>
                                        )}
                                      </Show>
                                      {" · "}
                                      <Text weight="strong">{adminItem(row, a()) ?? "–"}</Text>
                                    </>
                                  ),
                                  description: baseOf(row),
                                  at: row.lead.time,
                                  time: adminTime(row.lead, locale(), env()),
                                  tag: channel ? <Chip>{channel}</Chip> : undefined,
                                  count: changes?.length,
                                  detail: changes
                                    ? () => (
                                        <Digest
                                          timeline
                                          label={adminWhat(row, a())}
                                          activity={changes.map((entry) => {
                                            const line = { key: entry.id, lead: entry, kind: "single" as const, entries: [entry] };
                                            return {
                                              id: entry.id,
                                              text: [adminWhat(line, a()), adminItem(line, a())].filter(Boolean).join(" · "),
                                              time: adminTime(entry, locale(), env()),
                                              at: entry.time,
                                            };
                                          })}
                                        />
                                      )
                                    : undefined,
                                };
                              })}
                            />
                          </>
                        );
                      }}
                    </For>
                  </Show>
                  <Show when={pages.loadingMore()}>
                    <PendingActivity count={moreCount()} />
                  </Show>
                </div>
                <Show when={olderFailed()}>
                  {/* Keep the band's intrinsic phone height in the port's flex column when rows append. */}
                  <div>
                    <Notice
                      tone="bad"
                      actions={[{ label: h().retry, icon: "refresh", onClick: () => void (pages.hasMore() ? pages.loadMore() : retry()) }]}
                    >
                      {h().olderFailed}
                    </Notice>
                  </div>
                </Show>
                <Show when={pages.hasMore() || pages.error()}>
                  <div class="fa-lfoot" aria-hidden={placeholders() ? "true" : undefined} inert={placeholders()}>
                    <Show when={!placeholders()} fallback={<span class="fa-loading-control" aria-hidden="true" />}>
                      <Button busy={pages.loadingMore()} onClick={() => void (pages.hasMore() ? pages.loadMore() : retry())}>
                        {h().loadOlder}
                      </Button>
                    </Show>
                  </div>
                </Show>
                <Show when={limited()}>
                  <p
                    class="fa-hint fa-small fa-lnote"
                    style={{ height: placeholders() && layout.shape().noteHeight ? `${layout.shape().noteHeight}px` : undefined }}
                  >
                    <Show when={!placeholders()} fallback={<span class="fa-loading-note" aria-hidden="true" />}>
                      {h().searchLimit}
                    </Show>
                  </p>
                </Show>
              </Match>
            </Switch>
          </div>
        </Canvas>
      </Pane>
    </AdminWorkspace>
  );
}
