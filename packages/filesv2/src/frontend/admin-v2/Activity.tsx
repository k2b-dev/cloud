import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { navigate as commitHistory, refreshCurrentPath, trackNavigation } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import {
  Bar,
  Button,
  Canvas,
  Chip,
  Digest,
  Empty,
  type ActivityEntry as EventEntry,
  Failed,
  HeadSearch,
  Illustration,
  Menu,
  type MenuEntry,
  type NavProps,
  Notice,
  Pane,
  Text,
  useLocale,
  VirtualList,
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
  sideBase,
} from "../admin-history";
import { useAdminHistoryMessages } from "../admin-history-messages";
import { openAdminBasePicker, openExportHistoryDialog } from "../ExportHistoryDialog";
import { FilesApiError } from "../file-preview";
import { isHistoryUnavailable } from "../HistoryUnavailable";
import { actorOf, dayGroups, type HistoryEnvironment, type HistoryRowModel, historyRows, statusOf } from "../history-actions";
import { loadActivity } from "../history-api";
import { useHistoryMessages } from "../history-messages";
import { type ActivityWhen, activityRequest } from "../history-requests";
import { focusSearch } from "../search-focus";
import { useStateMessages } from "../state-messages";
import { read } from "./actions";
import { lostAdminAccess } from "./admin-pages";
import { State } from "./drawing";
import { filesAdminMessages } from "./messages";
import { PendingEvents } from "./PendingEvents";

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
  const s = useStateMessages();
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
  const [labelsDenied, setLabelsDenied] = createSignal(false);
  const loadBases: AdminBasesLoader = async (input, signal) => {
    const response = await apiClient.admin.activity.bases.$get({ query: input }, { init: { signal } });
    if (lostAdminAccess(response, signal)) setLabelsDenied(true);
    return ActivityBasesPageSchema.parse(await read(response, t().failed));
  };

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
  const denied = () => {
    const error = pages.error();
    return labelsDenied() || (error instanceof FilesApiError && (error.status === 401 || error.status === 403));
  };
  const visiblePages = createMemo(() =>
    pages
      .pages()
      .filter((result) => result.source === source())
      .flatMap((result) => (result.page ? [result.page] : [])),
  );
  const entries = createMemo(() => [
    ...new Map(visiblePages().flatMap((page) => page.items.map((entry) => [entry.id, entry] as const))).values(),
  ]);
  // Later pages resolve only the metadata they need. The initial result, including failure, belongs to SSR.
  const labelSource = createMemo(() => ({ entries: entries(), selected: filters().baseId }));
  const labelsEnabled = () => !denied() && visiblePages().length > 0 && !filters().baseId?.startsWith("freeipa:");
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
    describeStorage: (side) => {
      const base = sideBase(side, byBinding());
      return base ? adminBaseLabel(base, a(), locale()) : undefined;
    },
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
  const placeholders = () =>
    visiblePages().length === 0 && (pages.loading() || pages.refreshing() || (pages.pages()[0]?.source !== source() && !pages.error()));
  trackNavigation(placeholders);
  // A wrapped scan-limit note can occupy several lines. Reserve its box without retaining its words.
  let note: HTMLParagraphElement | undefined;
  const noteHeight = createMemo<number>((previous) => {
    source();
    placeholders();
    return note?.isConnected && !note.querySelector(".fa-loading-note") ? note.getBoundingClientRect().height : previous;
  }, 0);
  // A filtered scan can reach its server budget without a single visible result. Wait for
  // a deliberate continuation at that cursor instead of scanning an entire history unattended.
  const paused = () => pages.hasMore() && visiblePages().at(-1)?.items.length === 0;
  const paging = { ...pages, hasMore: () => !paused() && pages.hasMore() };
  const lines = createMemo(() =>
    dayGroups(rows(), locale(), h(), env()).flatMap(({ key, label, detail, rows }) => {
      const group = { key, label, count: detail ?? undefined };
      return rows.map((row, index) => ({ row, group, connected: index + 1 < rows.length }));
    }),
  );
  const pendingGroups = () =>
    dayGroups(
      historyRows(
        pages.pages().flatMap(({ page }) => page?.items ?? []),
        { batches: true },
      ),
      locale(),
      h(),
      env(),
    ).map((group) => group.rows.length);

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
  /** The tone of what happened: a final deletion is bad, a deviation waits. */
  const whatTone = (row: HistoryRowModel): "bad" | "warn" | undefined =>
    row.lead.action === "item.purge"
      ? "bad"
      : row.lead.action === "item.differs" || row.lead.action === "item.missing"
        ? "warn"
        : undefined;
  const baseOf = (row: ReturnType<typeof rows>[number]) => {
    const base = entryBase(row.lead, byBinding());
    return base ? adminBaseLabel(base, a(), locale()) : labelsLoading() && !labelsFailed() ? a().basesLoading : a().unknownBase;
  };

  const [expanded, setExpanded] = createSignal(new Set<string>());
  createEffect(on(source, () => setExpanded(new Set<string>()), { defer: true }));
  const event = (row: HistoryRowModel): EventEntry => {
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
          <Show when={status}>{(value) => <State tone={STATUS_TONE[value().tone]}>{value().label}</State>}</Show>
          {status ? " · " : ""}
          <Show when={whatTone(row)} fallback={adminWhat(row, a())}>
            {(tone) => <State tone={tone()}>{adminWhat(row, a())}</State>}
          </Show>
          {" · "}
          <Text weight="strong">{adminItem(row, a(), env()) ?? "–"}</Text>
        </>
      ),
      place: baseOf(row),
      at: row.lead.time,
      time: adminTime(row.lead, locale(), env()),
      tag: channel ? <Chip>{channel}</Chip> : undefined,
      count: changes?.length,
      get open() {
        return expanded().has(row.key);
      },
      onOpenChange: (open) => {
        const next = new Set(expanded());
        if (open) next.add(row.key);
        else next.delete(row.key);
        setExpanded(next);
      },
      detail: changes
        ? () => (
            <Digest
              timeline
              label={adminWhat(row, a())}
              activity={changes.map((entry) => {
                const line = { key: entry.id, lead: entry, kind: "single" as const, entries: [entry] };
                return {
                  id: entry.id,
                  text: [adminWhat(line, a()), adminItem(line, a(), env())].filter(Boolean).join(" · "),
                  time: adminTime(entry, locale(), env()),
                  at: entry.time,
                };
              })}
            />
          )
        : undefined,
    };
  };
  return (
    <AdminWorkspace
      nav={props.nav}
      head={
        <Show when={!denied()}>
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
        </Show>
      }
    >
      <Pane label={t().activity} scrollKey="files-admin-activity">
        <Show
          when={!denied()}
          fallback={<Failed illustration={<Illustration name="lock" />} text={t().historyAccessDenied} onRetry={refreshCurrentPath} />}
        >
          <Canvas label={t().activity} height="fill">
            <div class="fa" aria-busy={pages.loading() || pages.refreshing()} data-loading={placeholders() ? "" : undefined}>
              <Show when={chips().length > 0}>
                <div class="fa-fbar">
                  <For each={chips()}>
                    {(chip) => (
                      <span class="fa-fchip">
                        <span class="fa-k">{chip.key}:</span> {chip.value}
                        <Button
                          danger={false /* the × of a filter's chip */}
                          variant="ghost"
                          icon="x"
                          label={`${t().clearFilter}: ${chip.key}`}
                          onClick={chip.clear}
                        />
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
                  <Empty fill illustration={<Illustration name="missing" />} text={h().historyLocalOnly} />
                </Match>
                <Match when={!placeholders() && visiblePages().length === 0 && (pages.error() || initialFailed())}>
                  <Failed
                    title={h().errorTitle}
                    text={filtered() || filters().q ? s().againFilters : s().againText}
                    retryLabel={s().again}
                    onRetry={retry}
                  />
                </Match>
                <Match when={!placeholders() && rows().length === 0 && (pages.hasMore() || pages.error())}>
                  {/* one element through loading and a failure, so the underlined words keep the focus */}
                  <Empty
                    fill
                    illustration={<Illustration name={pages.error() ? "error" : "search"} />}
                    title={!pages.error() ? h().nothingYet : pages.hasMore() ? h().olderNotLoaded : h().errorTitle}
                    text={pages.loadingMore() ? "{action}" : pages.error() ? s().againText : s().can}
                    inlineAction={{
                      label: pages.loadingMore() ? h().loadingOlder : pages.error() ? s().again : h().loadOlderInline,
                      busy: pages.loadingMore(),
                      onClick: () => void (pages.hasMore() ? pages.loadMore() : retry()),
                    }}
                  />
                </Match>
                <Match when={!placeholders() && visiblePages().length > 0 && rows().length === 0}>
                  <Empty
                    fill
                    illustration={<Illustration name={filtered() ? "filter" : filters().q ? "search" : "welcome"} />}
                    title={filtered() ? h().emptyTitle : filters().q ? h().emptySearchTitle(filters().q!) : undefined}
                    text={filtered() && filters().q ? s().resetKeepsSearch : filtered() || filters().q ? s().can : h().noActivity}
                    inlineAction={
                      filtered()
                        ? { label: s().resetFilters, onClick: resetFilters }
                        : filters().q
                          ? {
                              label: s().clearSearch,
                              onClick: () => {
                                change({ q: undefined });
                                focusSearch(document);
                              },
                            }
                          : undefined
                    }
                  />
                </Match>
                <Match when={rows().length > 0 || placeholders()}>
                  <Show when={placeholders()}>
                    <span class="fa-sr" role="status">
                      {h().loading}
                    </span>
                  </Show>
                  <div class="fa-events" aria-busy={placeholders()}>
                    <Show when={!placeholders()} fallback={<PendingEvents label={t().activity} groups={pendingGroups()} />}>
                      <VirtualList
                        label={t().activity}
                        lines={2}
                        rowHeight="auto"
                        loadingShape={{ lead: "timeline" }}
                        restoreKey={`files-admin-activity-${source()}`}
                        items={lines()}
                        rowKey={(line) => line.row.key}
                        group={(line) => line.group}
                        paging={paging}
                        row={(line) => <Digest.Event timeline virtual connected={line().connected} entry={event(line().row)} />}
                      />
                    </Show>
                  </div>
                  <Show when={paused() && !placeholders()}>
                    <Notice
                      tone={pages.error() ? "bad" : "note"}
                      actions={[
                        {
                          label: pages.error() ? h().retry : h().loadOlder,
                          busy: pages.loadingMore(),
                          onClick: () => void pages.loadMore(),
                        },
                      ]}
                    >
                      {pages.error() ? h().olderFailed : h().nothingVisibleYet}
                    </Notice>
                  </Show>
                  <Show when={limited()}>
                    <p
                      ref={note}
                      class="fa-hint fa-small fa-lnote"
                      style={{ height: placeholders() && noteHeight() ? `${noteHeight()}px` : undefined }}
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
        </Show>
      </Pane>
    </AdminWorkspace>
  );
}
