import { ResourceApiKeys } from "@k2b/cloud/access/v2";
import { cloudIdMessages, useCloudIdCopy } from "@k2b/cloud/browser/cloud-id";
import { replaceUrl, swapPage } from "@k2b/ssr/nav";
import { dates, text } from "@k2b/stdlib";
import { clipboard } from "@k2b/stdlib/browser";
import { Illustration, useLocale } from "@k2b/ui";
import {
  Band,
  Bar,
  Button,
  Canvas,
  Dialog,
  Empty,
  Facts,
  HeadSearch,
  Inline,
  List,
  Mark,
  Menu,
  type MenuEntry,
  Notice,
  Pane,
  Prose,
  Row,
  Section,
  StatusRow,
  Table,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { batch, createEffect, createMemo, createSignal, on, onCleanup, Show, untrack } from "solid-js";
import { isServer } from "solid-js/web";
import type { AlertRule } from "../../alert-contracts";
import type { FetchMinute, PulseBaseRead, PulseSource, SourceAlert, SourceEvent } from "../../contracts";
import { localizedSourceError } from "../../messages";
import { jsonFetch } from "../http";
import { createKeptContent, createKeptEntries, createKeptSlots, ForEachId } from "../refreshed-lists";
import { usePulseMessages } from "../use-messages";
import { compactDate, compactDateWithDelta, compactMoment, type PulseDateContext } from "../workspace/date-format";
import { installPeriodicRefresh } from "../workspace/periodic-refresh";
import { launchPulseOverviewAssistant, launchPulseSqlAssistant } from "../workspace/pulse-assistant-launch";
import { buildPulseWorkspaceHref } from "../workspace/routes";
import { createSourceController } from "../workspace/source-controller";
import { lastDelivery, sourceStatus } from "../workspace/source-helpers";
import { installStoreRecheck } from "../workspace/store-recheck";
import type { PulseWorkspaceProps, SourceCreateKind } from "../workspace/types";
import { BaseGone, createPulseWorkspaceQueries } from "../workspace/workspace-queries";
import BaseFrame, { baseHref } from "./BaseFrame";
import { useScreenMessages } from "./messages";
import { EditSourceDialog, NewSourceDialog } from "./SourceDialogs";
import { AttentionSection, formatEvery, SourcesHead, SourceWays, sourcesFacts, sourcesLead } from "./SourcesStatus";
import { FetchLogDrawing, HourlyDrawing, SourceHourDrawing } from "./sources-drawings";

export type SourcesScreenProps = PulseWorkspaceProps & {
  /** `?q=`: the words the source list is filtered by. */
  initialSearch?: string;
  /** How many sources the base has; the server reads only the first page of them. */
  sourceCount?: number;
};

type StateWord = Pick<ReturnType<typeof sourceStatus>, "label" | "tone"> & { quiet?: boolean };
const stateWord = (state: () => StateWord) => {
  const tone = { ok: "ok", warning: "warn", error: "bad", neutral: undefined } as const;
  // while the store is gone every state is from before: quiet, without its colour (concept v3, image 10)
  const kind = () => (state().quiet ? undefined : tone[state().tone]);
  return (
    <Inline>
      <Show when={!state().quiet}>
        <Text tone={kind()} muted={kind() === undefined}>
          ●
        </Text>
      </Show>
      <Text
        tone={kind() === "ok" ? undefined : kind()}
        muted={kind() === undefined}
        weight={state().quiet || kind() === "ok" ? undefined : "medium"}
      >
        {state().label}
      </Text>
    </Inline>
  );
};

/** An address that may break after each of its slashes, so it wraps at its segments and never inside a word. */
const atSegments = (address: string) => address.split(/(?<=\/)/).map((part) => [part, <wbr />]);

/** The mark of a source's kind: a scraped metrics endpoint and pushed events look different in every list. */
export const sourceMark = (source: PulseSource) =>
  source.kind === "metrics" ? { icon: "chart-dots", color: "#7c3aed" } : { icon: "webhook", color: "#0891b2" };

/** The path every push source sends its values to. */
const INGEST_PATH = "/api/pulse/ingest";

const curlExample = (origin: string) => `curl -fsS -X POST ${origin}${INGEST_PATH} \\
  -H "Authorization: Bearer <api-key>" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: import-2026-10-19-0001" \\
  --data '{
    "metrics": [
      { "name": "orders.created", "value": 1, "type": "counter", "dimensions": { "channel": "webshop" } },
      { "name": "solar.output_watts", "value": 4200, "type": "gauge", "unit": "W", "dimensions": { "site": "warehouse" } }
    ],
    "events": [
      { "kind": "order.created", "dimensions": { "channel": "webshop" }, "payload": { "orderId": "demo-1001" } },
      { "kind": "import.finished", "dimensions": { "dataset": "inventory" }, "payload": { "rows": 128 } }
    ],
    "states": [
      { "key": "checkout.enabled", "value": true },
      { "key": "integration.online", "value": true, "dimensions": { "integration": "webshop" } }
    ]
  }'`;

/**
 * The sources of one base on v2: what needs attention (store, fired alerts) above the source table, the open source
 * beside it. The address holds the open source and the search; the server renders the first picture with its data.
 */
export default function SourcesScreen(props: SourcesScreenProps) {
  const [gone, setGone] = createSignal(false);
  const t = usePulseMessages();
  const words = useScreenMessages();
  // Dispose the old rows, detail and polling even if the next document takes time or never arrives.
  const leave = () => {
    setGone(true);
    void swapPage("/app/pulse");
  };
  return (
    <Show
      when={!gone()}
      fallback={
        <Band>
          <Text>{words().noAccessHead}</Text>
          <Button href="/app/pulse">{t().appName}</Button>
        </Band>
      }
    >
      <SourcesWorkspace {...props} leave={leave} />
    </Show>
  );
}

function SourcesWorkspace(props: SourcesScreenProps & { leave: () => void }) {
  const t = usePulseMessages();
  const words = useScreenMessages();
  const locale = useLocale();
  const toast = useToast();
  // Every refresh brings new rows: each cell keeps one element and only what it says changes, so a press on it arrives.
  const nameContent = createKeptContent<{ name: string; quiet: boolean }>((says) => (
    <Text weight="strong" muted={says().quiet}>
      {says().name}
    </Text>
  ));
  const stateContent = createKeptContent<StateWord>(stateWord);
  // "Letzter Eingang": plain words; muted while the store is gone, red and strong once the source is overdue
  const lastContent = createKeptContent<{ words: string; look?: "quiet" | "overdue" }>((says) => (
    <Text
      muted={says().look === "quiet"}
      tone={says().look === "overdue" ? "bad" : undefined}
      weight={says().look === "overdue" ? "strong" : undefined}
    >
      {says().words}
    </Text>
  ));
  const todayContent = createKeptContent<{ count: string; quiet: boolean }>((says) => <Text muted={says().quiet}>{says().count}</Text>);
  const hourlySlots = createKeptSlots<{ name: string; label: string; hours: readonly number[] }>();
  const phoneContent = createKeptContent<{
    state?: { said: string; tone: "bad" | "warn" | undefined };
    kind: string;
    last: string;
    overdue: boolean;
  }>((says) => (
    <>
      <Show when={says().state}>
        <Text tone={says().state?.tone} muted={says().state?.tone === undefined}>
          {says().state?.said}
        </Text>
        {" · "}
      </Show>
      {`${says().kind} · `}
      <Text tone={says().overdue ? "bad" : undefined}>{says().last}</Text>
    </>
  ));
  const baseId = props.initialBaseId;
  const selectedSourceId = () => props.initialRouteState.sourceId;
  // someone who only reads the base sees no deed they cannot take, and one line that says why (concept v3, image 09)
  const canWrite = () => props.initialPermissions?.write ?? false;
  // the phone's second line: the kind, and today's values (the state stands as a chip at its end)
  // the phone's second line (study B): a problem first, in its colour ("● Fehler seit 10:40"), then the kind and
  // today's values; a source that delivers starts with its kind
  const phoneLine = (source: PulseSource) => {
    // the table's "Letzter Eingang" on the phone: the kind and when the last values came, red with how long ago once
    // the source is overdue
    const now = readAt();
    const delivery = lastDelivery(source, now);
    const last = delivery.at
      ? delivery.overdue
        ? `${words().lastInputAt({ time: compactMoment(delivery.at, { ...dateContext(), now }) })} · ${dates.formatTimeSpan(delivery.at, { ...dateContext(), base: now })}`
        : words().lastInputAt({ time: compactMoment(delivery.at, { ...dateContext(), now }) })
      : words().noInputYet;
    const kind = source.kind === "metrics" ? t().metricsEndpoint : t().httpIngest;
    const status = sourceStatus(source, t());
    const since =
      status.tone === "error" && source.lastErrorAt
        ? ` ${words().sinceTime({ time: compactDate(source.lastErrorAt, dateContext()) })}`
        : "";
    const tone = status.tone === "error" ? ("bad" as const) : status.tone === "warning" ? ("warn" as const) : undefined;
    const problem = status.tone === "ok" ? undefined : { said: `● ${status.label}${since}`, tone };
    return phoneContent(source.id, { state: problem, kind, last, overdue: !problem && delivery.overdue });
  };
  const [loading, setLoading] = createSignal(false);
  const [search, setSearch] = createSignal(props.initialSearch ?? "");
  const [adding, setAdding] = createSignal(false);
  const [addKind, setAddKind] = createSignal<SourceCreateKind>();
  const [editing, setEditing] = createSignal<PulseSource | null>(null);
  const [assistantPending, setAssistantPending] = createSignal(false);
  const [removedNotice, setRemovedNotice] = createSignal(props.initialNotice === "dashboards-removed");
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  // the list is searched on the server once the words settle, not on every keystroke
  const [settled, setSettled] = createSignal(props.initialSearch ?? "");
  let settle: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(settle));
  // where the shown page starts: the address's page while its search stands, the first page of a new search
  const [pageOffset, setPageOffset] = createSignal(props.initialRouteState.offset ?? 0);
  const queries = createPulseWorkspaceQueries(props, selectedSourceId, () => true, settled, pageOffset);
  const sources = () => queries.directory().items;
  // The figures cover all sources, including those outside the loaded range.
  const figures = () => queries.figures.data() ?? props.initialFigures ?? null;
  const base = () => queries.base.data() ?? props.initialBase;
  const baseName = () => base()?.name ?? t().appName;
  const selected = () =>
    sources().find((source) => source.id === selectedSourceId()) ??
    (props.initialOpenSource?.id === selectedSourceId() ? props.initialOpenSource : null);
  // Whether a source is open, which the layout asks: every refresh brings a new object for the same source.
  const opened = createMemo(() => selected() !== null);
  const sourceCount = createMemo(() => Math.max(props.sourceCount ?? 0, sources().length));
  const paging = queries.baseData;
  const readQueries = () =>
    // the figures belong to the page's reads, so a failed refresh of them shows like any other
    selectedSourceId()
      ? [queries.base, queries.baseData, queries.figures, queries.sourceDetail]
      : [queries.base, queries.baseData, queries.figures];
  const writeBlocked = () => readQueries().some((query) => query.loading() || query.stale() || query.error() !== null);
  const readError = () =>
    readQueries()
      .find((query) => query.error() && (query !== paging || !queries.appending()))
      ?.error() ?? null;
  const refreshing = () => readQueries().some((query) => query.loading() || query.refreshing());
  const dateContext = (): PulseDateContext => ({ ...props.initialDateConfig, now: props.initialNow });
  // the server's time of the list's last answer: overdue and "vor N Minuten" move on with every refresh, and the first
  // render reads the same time the server rendered with
  const readAt = () => figures()?.readAt ?? props.initialNow;
  // When a source's last values came. It is overdue once they are older than two of its intervals (a fetch or a
  // delivery missed, not one that is a few seconds late), or once the server marked it as not delivering; then
  // the time stands in red with how long ago. A paused source is never overdue.
  const lastValues = (source: PulseSource) => {
    const now = readAt();
    const { at, overdue } = lastDelivery(source, now);
    if (!at) return lastContent(source.id, { words: words().neverDelivered });
    const moment = compactMoment(at, { ...dateContext(), now });
    if (store.down()) return lastContent(source.id, { words: moment, look: "quiet" });
    if (!overdue) return lastContent(source.id, { words: moment });
    const ago = dates.formatTimeSpan(at, { ...dateContext(), base: now });
    return lastContent(source.id, { words: `${moment} · ${ago}`, look: "overdue" });
  };
  const when = (value: string) => compactDateWithDelta(value, dateContext());
  // what a source is under its name: its kind, and how often it fetches or when it is expected
  const kindLine = (source: PulseSource) => {
    const kind = source.kind === "metrics" ? t().metricsEndpoint : t().httpIngest;
    const rhythm =
      source.kind === "metrics"
        ? words().fetchesEvery({ every: formatEvery(source.scrapeIntervalSeconds ?? 60, number) })
        : source.expectEverySeconds
          ? words().expectsEvery({ every: formatEvery(source.expectEverySeconds, number) })
          : source.expectDailyBy
            ? words().expectsDailyBy({ time: source.expectDailyBy.slice(0, 5) })
            : "";
    return rhythm ? `${kind} · ${rhythm}` : kind;
  };

  // The source list follows collection while the page is visible; the open source with it.
  installPeriodicRefresh({
    active: () => !loading() && !paging.loadingMore(),
    refresh: async () => {
      await Promise.all([
        queries.baseData.refresh(),
        queries.figures.refresh(),
        ...(selectedSourceId() ? [queries.sourceDetail.refresh()] : []),
      ]);
      const error = [queries.baseData, queries.sourceDetail].find((query) => query.error())?.error();
      if (error) throw error;
    },
  });
  // The store cannot take or answer data: Pulse checks again every 30 s while visible and reloads the list once it answers.
  const store = installStoreRecheck({
    initial: props.initialAttention?.store ?? { unavailable: false, since: null },
    failedSince: () => base()?.store.state === "failed",
    watching: () => true,
    check: async () => (await jsonFetch<PulseBaseRead>(`/api/pulse/bases/${baseId}`)).outage,
    recovered: async () => {
      await Promise.all([queries.base.refresh(), queries.baseData.refresh(), queries.figures.refresh()]);
    },
  });
  const storeDownSince = () => store.since() ?? base()?.store.errorAt ?? null;
  // A base the person lost access to leaves; Pulse opens the next base they can open in its place.
  createEffect(
    on(
      () => [queries.base, paging, queries.figures].some((query) => query.error() instanceof BaseGone),
      (gone) => {
        if (gone) props.leave();
      },
      { defer: true },
    ),
  );

  const launch = async (start: () => ReturnType<typeof launchPulseOverviewAssistant>) => {
    if (assistantPending()) return;
    setAssistantPending(true);
    try {
      const result = await start();
      if (!disposed) void swapPage(result.href);
    } catch {
      if (!disposed) toast(t().assistantRetry, { status: "bad" });
    } finally {
      if (!disposed) setAssistantPending(false);
    }
  };
  const askAssistant = () => launch(() => launchPulseOverviewAssistant({ base: { id: baseId, name: baseName() }, locale: locale() }));
  const adjustAlert = (alertId: string) =>
    launch(async () => {
      const rule = await jsonFetch<AlertRule>(`/api/pulse/bases/${baseId}/alerts/${encodeURIComponent(alertId)}`);
      return launchPulseSqlAssistant({
        base: { id: baseId, name: baseName() },
        sql: rule.sql,
        params: rule.params,
        queryName: rule.name,
        locale: locale(),
      });
    });

  // the list's search and page in the address, so reload, back and an opened source return to the same rows
  const listQuery = (offset = pageOffset()) => {
    const params = new URLSearchParams();
    if (search().trim()) params.set("q", search().trim());
    if (offset > 0) params.set("offset", String(offset));
    return params.size ? `?${params}` : "";
  };
  const listHref = (offset?: number) => `${baseHref(baseId)}${listQuery(offset)}`;
  const sourceHref = (source: Pick<PulseSource, "id">) =>
    `${buildPulseWorkspaceHref({ baseId, state: { view: "sources", sourceId: source.id } })}${listQuery(queries.directory().offsets.get(source.id))}`;
  const controller = createSourceController({
    selectedBaseId: () => baseId,
    notify: (text, status) => toast(text, { status }),
    confirm: (question) => Dialog.confirm({ ...question, cancel: words().cancel }),
    loading,
    setLoading,
    selectedSourceId,
    navigate: (state) =>
      void swapPage(
        state.sourceId ? buildPulseWorkspaceHref({ baseId, state: { view: "sources", sourceId: state.sourceId } }) : listHref(),
      ),
    writeBlocked,
    refreshBaseData: async () => {
      await Promise.all([queries.baseData.invalidate(), queries.figures.invalidate()]);
      if (queries.baseData.error()) throw queries.baseData.error();
    },
    refreshSourceDetail: async () => {
      if (!selectedSourceId()) return;
      await queries.sourceDetail.invalidate();
      if (queries.sourceDetail.error()) throw queries.sourceDetail.error();
    },
  });

  const changeSearch = (value: string) => {
    setSearch(value);
    clearTimeout(settle);
    settle = setTimeout(() => {
      batch(() => {
        setPageOffset(0);
        setSettled(value.trim());
      });
    }, 250);
    if (isServer) return;
    const url = new URL(location.href);
    if (value.trim()) url.searchParams.set("q", value.trim());
    else url.searchParams.delete("q");
    // a new search starts on its first page
    url.searchParams.delete("offset");
    replaceUrl(`${url.pathname}${url.search}`);
  };
  const dismissRemovedNotice = () => {
    setRemovedNotice(false);
    const url = new URL(location.href);
    url.searchParams.delete("notice");
    replaceUrl(`${url.pathname}${url.search}${url.hash}`);
  };
  const openAdd = (kind?: SourceCreateKind) => {
    if (!controller.requireWritable()) return;
    setAddKind(kind);
    setAdding(true);
  };
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const alerts = () => props.initialAttention?.alerts ?? [];
  // a base without any source and no search: the head and the ways to the first data stand in place of the list
  const empty = () => !search().trim() && figures()?.total === 0;

  return (
    <BaseFrame
      nav={props.initialNav}
      baseId={baseId}
      baseName={baseName()}
      view="sources"
      sourceCount={sourceCount()}
      // A detail stands beside the list only while a source is open; without one the list has the whole width.
      detail={opened() ? 420 : undefined}
      more={[{ label: t().sqlAskAssistant, icon: "sparkles", disabled: assistantPending(), onClick: () => void askAssistant() }]}
      // an open source is its own page on the phone, without the list's floating "Neue Quelle"
      primary={opened() || !canWrite() ? undefined : { label: t().newSource, icon: "plus", onClick: () => openAdd(), disabled: loading() }}
      end={
        <>
          {/* the head's search stands as its symbol until it is pressed or holds words (design QA round 4) */}
          <HeadSearch
            label={t().searchSourcesPlaceholder}
            placeholder={t().searchSourcesPlaceholder}
            value={search()}
            onInput={changeSearch}
            onKeyDown={(event) => {
              if (event.key === "Escape" && search()) {
                event.preventDefault();
                changeSearch("");
              }
            }}
          />
          <Show when={canWrite()}>
            <Button variant="primary" icon="plus" disabled={loading()} onClick={() => openAdd()}>
              {t().newSource}
            </Button>
          </Show>
        </>
      }
    >
      <Pane.Split>
        <Pane
          label={words().sources}
          // beside an open source the list keeps a width of its own; alone it has the whole page
          width={opened() ? { min: 360, default: 720 } : undefined}
          scrollKey="pulse-sources"
          // the head of the concept: whether everything arrives, when the newest values came and how many today; a
          // search says what it found, a store that is gone and a base without sources say so instead
          status={
            search().trim() ? (
              <StatusRow
                // while new words are asked for, the old count stands as loading, not as the answer
                lead={words().matchesFound({ count: pageOffset() + sources().length, more: paging.hasMore() })}
                loading={refreshing() || queries.baseData.stale()}
              />
            ) : store.down() ? (
              <SourcesHead
                lead={t().storeDownTitle}
                facts={[...(storeDownSince() ? [t().storeDownSince({ time: when(storeDownSince()!) })] : []), t().storeDownChecks]}
              />
            ) : empty() ? (
              <SourcesHead
                lead={words().emptyTitle({ base: baseName() })}
                facts={base()?.createdAt ? [words().createdAt({ time: compactMoment(base()!.createdAt, dateContext()) })] : []}
              />
            ) : figures() ? (
              <SourcesHead
                lead={sourcesLead(figures()!, words(), number)}
                facts={sourcesFacts(figures()!, words(), number, dateContext())}
              />
            ) : undefined
          }
        >
          <Show when={removedNotice()}>
            <Notice
              tone="note"
              icon="info-circle"
              title={t().dashboardsRemovedTitle}
              actions={[{ label: t().dashboardsRemovedDismiss, onClick: dismissRemovedNotice }]}
            >
              {t().dashboardsRemovedDetail}
            </Notice>
          </Show>
          {/* a store that is gone is the head's sentence; this line says what it means for new data */}
          <Show when={store.down() && !search().trim()}>
            <Band tone="warn">
              <Text>{t().storeDownConsequence({ time: when(props.initialAttention?.readAt ?? props.initialNow) })}</Text>
            </Band>
          </Show>
          <Show when={readError()}>
            {(error) => (
              <Notice
                tone="bad"
                icon="alert-circle"
                title={t().pulseDataRefreshFailed}
                actions={[
                  {
                    label: words().retry,
                    icon: "refresh",
                    onClick: () => void Promise.all(readQueries().map((query) => query.refresh())),
                  },
                ]}
              >
                {error().message}
              </Notice>
            )}
          </Show>
          {/* what needs a person (concept v3): failing and overdue sources and fired alerts, above the list; alerts
              have no block of their own any more, and an alert's notification marks its row */}
          {/* while the store is gone the list is from before, so nothing in it asks for a deed (concept v3, image 10) */}
          <Show
            when={
              !search().trim() && !store.down() && figures() && (figures()!.failingCount + figures()!.staleCount > 0 || alerts().length > 0)
            }
          >
            <AttentionSection
              figures={figures()!}
              alerts={alerts()}
              selectedAlert={props.initialRouteState.alertId}
              context={dateContext()}
              sourceHref={(sourceId) => sourceHref({ id: sourceId })}
              alertHref={(alertId) => buildPulseWorkspaceHref({ baseId, state: { view: "sql", alertId } })}
              adjust={(alertId) => void adjustAlert(alertId)}
              pending={assistantPending()}
            />
          </Show>
          {/* a base without sources (concept v3, image 03): why it is empty and the ways to its first data */}
          <Show when={empty()}>
            <Band>
              <Text>{words().emptyLead}</Text>
            </Band>
            <Show when={canWrite()}>
              <SourceWays push={() => openAdd("http_ingest")} pull={() => openAdd("metrics")} disabled={loading()} />
            </Show>
          </Show>
          <Show when={pageOffset() > 0}>
            <Bar
              start={
                <Button icon="arrow-up" href={listHref(0)}>
                  {words().fromStart}
                </Button>
              }
            />
          </Show>
          <Show when={!empty()}>
            <Table
              label={words().sources}
              rows={sources()}
              virtual={{ lines: 2, restoreKey: `pulse-sources-${baseId}-${pageOffset()}-${settled()}` }}
              paging={paging.error() && !queries.appending() ? undefined : paging}
              rowKey={(source) => source.id}
              current={selectedSourceId() || undefined}
              open={(source) => ({ href: sourceHref(source) })}
              empty={
                search().trim()
                  ? {
                      illustration: <Illustration name="search" />,
                      text: words().noMatches,
                      inlineAction: { label: words().clearSearch, onClick: () => changeSearch("") },
                    }
                  : {
                      illustration: <Illustration name="welcome" />,
                      text: t().noSources,
                      inlineAction: canWrite() ? { label: t().newSource, onClick: () => openAdd() } : undefined,
                    }
              }
              phone={(source) => ({
                mark: sourceMark(source),
                lines: [source.name, phoneLine(source)],
              })}
              // mockup w5-pulse-mockup v1: one line per source with its name, its state as dot and word, when its last values
              // came ("Zuletzt", red with how long ago once it is overdue), and today's values. Kind and endpoint stand in
              // the detail, and on the phone in the second line.
              columns={[
                {
                  title: t().source,
                  // no width of its own: with the last column it takes what the fixed columns leave, so the table
                  // spans its pane (concept v3, image 01); k2-ui gap: `Column rest` (#4670) names this once it lands
                  mark: sourceMark,
                  // its name and what it is: the kind and how often it fetches or is expected (concept v3, image 01)
                  cell: (source) => ({
                    lines: [nameContent(source.id, { name: source.name, quiet: store.down() }), kindLine(source)],
                  }),
                },
                {
                  title: words().sourceStatusColumn,
                  // as wide as its longest word, "● Noch keine Daten", so no state is ever cut
                  width: { min: 160, default: 168 },
                  cell: (source) => {
                    const status = sourceStatus(source, t());
                    return stateContent(source.id, { label: status.label, tone: status.tone, quiet: store.down() });
                  },
                },
                // "Zuletzt" steps aside while a source is open: its detail says when it last delivered, and the list beside
                // the detail keeps its name, state and values whole down to 1024 (columns drop on the phone only, rule 7)
                ...(opened()
                  ? []
                  : [
                      {
                        title: words().lastColumn,
                        width: { min: 110, default: 150 },
                        drop: true,
                        cell: (source: PulseSource) => lastValues(source),
                      },
                    ]),
                {
                  title: words().dataColumn,
                  align: "end",
                  width: { min: 110, default: 124 },
                  drop: true,
                  // one figure for every kind of source, so the column compares like with like; none today is a dash
                  cell: (source) => {
                    const count = source.todayCount ? number(source.todayCount) : "–";
                    return todayContent(source.id, { count, quiet: store.down() });
                  },
                },
                // "Eingang je Stunde" (concept v3): is data arriving, hour by hour over the last day; it steps aside while a
                // source is open and drops on the phone, as the row's other figures over time did
                ...(opened()
                  ? []
                  : [
                      {
                        title: words().hourlyColumn,
                        width: { min: 124, default: 132 },
                        // the last column takes the rest with the name; its bars stand at the end of the row
                        align: "end" as const,
                        drop: true,
                        cell: (source: PulseSource) => {
                          const hours = source.hourly;
                          if (!hours) return "";
                          const name = words().hourlyOf({ name: source.name });
                          const label = words().hourlyLabel({ count: number(hours.reduce((sum, value) => sum + value, 0)) });
                          return hourlySlots(source.id, { name, label, hours }, (says) => (
                            <Canvas label={says().name}>
                              <HourlyDrawing hours={says().hours} label={says().label} />
                            </Canvas>
                          ));
                        },
                      },
                    ]),
              ]}
            />
          </Show>
          {/* someone who only reads the base: why there is nothing to add or change (concept v3, image 09) */}
          <Show when={!canWrite()}>
            <Band>
              <Text type="meta" muted>
                {words().readOnlyNote}
              </Text>
            </Band>
          </Show>
        </Pane>
        {/* a detail belongs to the id of its source: a refresh changes only the values in it, and another source gets its own */}
        <Show when={selected()?.id} keyed>
          {(id) => {
            const source = createMemo(
              (before: PulseSource) => {
                const next = selected();
                return next?.id === id ? next : before;
              },
              untrack(() => selected()!),
            );
            return (
              <SourceDetail
                source={source()}
                origin={props.initialOrigin}
                when={when}
                clock={(value) => compactDate(value, dateContext())}
                loading={loading() || writeBlocked()}
                scrapes={queries.currentDetail()?.scrapes ?? []}
                minutes={queries.currentDetail()?.minutes ?? []}
                alerts={queries.currentDetail()?.alerts ?? []}
                history={queries.currentDetail()?.history ?? []}
                alertHref={(alertId) => buildPulseWorkspaceHref({ baseId, state: { view: "sql", alertId } })}
                now={props.initialNow}
                timeZone={dateContext().timeZone}
                canWrite={canWrite()}
                apiKeys={queries.currentDetail()?.apiKeys ?? []}
                closeHref={listHref()}
                edit={() => {
                  if (controller.requireWritable()) setEditing(source());
                }}
                toggle={() => void controller.toggleSource(source())}
                scrape={() => void controller.scrape(source())}
                remove={() => void controller.removeSource(source())}
                createKey={(input) => controller.createApiKey(source(), input)}
                revokeKey={(credentialId) => controller.revokeApiKey(source(), credentialId)}
                copy={(text) =>
                  void clipboard.copy(text).then(
                    () => toast(t().commandCopied, { status: "ok" }),
                    () => toast(t().copySetupFailed, { status: "bad" }),
                  )
                }
              />
            );
          }}
        </Show>
      </Pane.Split>
      <NewSourceDialog
        open={adding()}
        onOpenChange={setAdding}
        baseName={baseName()}
        create={controller.createSource}
        inspect={() => void swapPage(listHref())}
        kind={addKind()}
      />
      <EditSourceDialog
        source={editing()}
        onClose={() => setEditing(null)}
        timezone={base()?.timezone ?? "UTC"}
        save={controller.saveSource}
      />
    </BaseFrame>
  );
}

/** The open source beside the list; on the phone it is the page, with the way back to the list. */
function SourceDetail(props: {
  source: PulseSource;
  origin: string;
  when: (value: string) => string;
  /** A time as its clock time only, such as the start of a run of fetches. */
  clock: (value: string) => string;
  loading: boolean;
  scrapes: import("../../contracts").PulseSourceScrape[];
  apiKeys: import("@k2b/cloud/access/ui").ResourceApiKey[];
  /** A metrics source's last hour per minute, oldest first. */
  minutes: FetchMinute[];
  /** The alert rules that concern the source, firing first. */
  alerts: SourceAlert[];
  /** What happened to the source, newest first. */
  history: SourceEvent[];
  /** Where an alert opens: its SQL in the console. */
  alertHref: (alertId: string) => string;
  /** Now, for the hour's end. */
  now: string;
  /** The base's zone, in which the fetches' times stand. */
  timeZone?: string;
  closeHref: string;
  edit: () => void;
  toggle: () => void;
  scrape: () => void;
  remove: () => void;
  createKey: Parameters<typeof ResourceApiKeys>[0]["createKey"];
  revokeKey: Parameters<typeof ResourceApiKeys>[0]["revokeKey"];
  copy: (text: string) => void;
  /** The person may change the base: fetch, connect, edit, pause and remove. */
  canWrite: boolean;
}) {
  const t = usePulseMessages();
  const words = useScreenMessages();
  const locale = useLocale();
  const cloudId = useCloudIdCopy();
  const source = () => props.source;
  const status = () => source().status;
  const command = () => curlExample(props.origin);
  const [connecting, setConnecting] = createSignal(false);
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  // what the source is, in one line: its kind, how often it is read, how many series it fills
  const metaLine = () =>
    [
      source().kind === "metrics" ? t().metricsEndpoint : t().httpIngest,
      source().kind === "metrics" ? t().scrapeEvery({ seconds: source().scrapeIntervalSeconds ?? 60 }) : "",
      words().seriesShort({ count: number(source().seriesCount ?? 0) }),
      !status().lastError && status().newestDataAt ? words().lastValuesAt({ time: props.when(status().newestDataAt!) }) : "",
      creator() ? words().createdBy({ name: creator()! }) : "",
    ]
      .filter(Boolean)
      .join(" · ");
  // who set the source up, as its history names them
  const creator = () => props.history.find((event) => event.kind === "created")?.actor?.name;
  // what does not arrive and why (concept v3, image 02): a failing fetch, a missed delivery, refused requests
  const rejected = () => status().rejected;
  const notArriving = () => Boolean(status().lastError || source().staleSince || (rejected()?.last24h ?? 0) > 0);
  const notArrivingTitle = () =>
    status().lastError
      ? status().lastErrorAt
        ? words().noValuesSince({ time: props.clock(status().lastErrorAt!) })
        : words().fetchFailing
      : source().staleSince
        ? words().overdueSince({ time: props.clock(source().staleSince!) })
        : words().requestsRefused({ count: number(rejected()?.last24h ?? 0) });
  const notArrivingLines = (): string[] => [
    ...(status().lastError
      ? [
          [localizedSourceError(status().lastError, t()), failedInARow() > 1 ? words().inARow({ count: failedInARow() }) : ""]
            .filter(Boolean)
            .join(" · "),
        ]
      : []),
    ...(!status().lastError && source().staleSince && source().expectEverySeconds
      ? [words().expectedEvery({ every: formatEvery(source().expectEverySeconds!, number) })]
      : []),
    ...((rejected()?.last24h ?? 0) > 0
      ? [
          [
            words().refusedInDay({ count: number(rejected()!.last24h) }),
            rejected()!.lastReason ? words().lastReason({ reason: rejected()!.lastReason! }) : "",
          ]
            .filter(Boolean)
            .join(" · "),
        ]
      : []),
  ];
  // one entry of the history as a sentence: who did what, or what happened by itself
  const historyLine = (event: SourceEvent) =>
    event.kind === "stale"
      ? words().historyStale
      : event.kind === "fresh"
        ? words().historyFresh
        : event.kind === "created"
          ? words().historyCreated({ name: event.actor?.name ?? words().someone })
          : words().historyUpdated({ name: event.actor?.name ?? words().someone });
  // an alert's state in words: when it fired, since when it has no data or cannot be checked, or that it is quiet
  const alertLine = (alert: SourceAlert) => {
    const since = alert.since ? props.when(alert.since) : "";
    return alert.state === "firing"
      ? words().alertFiredAt({ time: since })
      : alert.state === "no_data"
        ? words().alertNoDataSince({ time: since })
        : alert.state === "error"
          ? words().alertErrorSince({ time: since })
          : alert.state === "pending"
            ? words().alertPending
            : words().alertQuiet;
  };
  // the failures at the head of the fetches, newest first, that end now
  const failedInARow = () => {
    let count = 0;
    for (const scrape of props.scrapes) {
      if (scrape.success) break;
      count += 1;
    }
    return count;
  };
  const hourStart = () => props.clock(new Date(Date.parse(props.now) - (props.minutes.length - 1) * 60_000).toISOString());
  const hourLabel = () =>
    words().hourLabel({
      values: number(props.minutes.reduce((sum, minute) => sum + minute.values, 0)),
      failed: number(props.minutes.filter((minute) => minute.slot === "bad").length),
    });
  // the newest fetches one per line: when, what came or why not, how long it took
  const logRows = () =>
    props.scrapes.slice(0, 5).map((scrape) => ({
      id: scrape.startedAt,
      time: new Intl.DateTimeFormat(locale(), {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
        timeZone: props.timeZone,
      }).format(new Date(scrape.startedAt)),
      failed: !scrape.success,
      result: scrape.success ? words().metricsCount({ count: number(scrape.metrics) }) : shortError(scrape.errorMessage),
      duration:
        scrape.durationMs >= 1000
          ? `${new Intl.NumberFormat(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(scrape.durationMs / 1000)} s`
          : `${number(scrape.durationMs)} ms`,
    }));
  const shortError = (message: string | null) =>
    !message
      ? words().failedShort
      : /timed out/.test(message)
        ? words().timeoutShort
        : (/returned HTTP (\d{3})/.exec(message)?.[1] ?? null)
          ? `HTTP ${/returned HTTP (\d{3})/.exec(message)![1]}`
          : words().failedShort;
  const deeds = (): MenuEntry[] => [
    ...(props.canWrite
      ? [
          { label: t().edit, icon: "pencil", disabled: props.loading, onClick: props.edit },
          {
            label: source().enabled ? t().pause : t().resume,
            icon: source().enabled ? "player-pause" : "player-play",
            disabled: props.loading,
            onClick: props.toggle,
          },
        ]
      : []),
    ...(cloudId.available()
      ? [
          {
            label: cloudIdMessages.resolve([locale()]).t.copy,
            icon: "link",
            onClick: () => cloudId.copy({ type: "pulse.source", id: source().id }),
          },
        ]
      : []),
    ...(props.canWrite ? [{ label: t().removeSource, icon: "trash", danger: true, disabled: props.loading, onClick: props.remove }] : []),
  ];
  // the keys the connect dialog creates or revokes count in the settings fact at once
  const [keys, setKeys] = createSignal(props.apiKeys);
  createEffect(on(() => props.apiKeys, setKeys, { defer: true }));
  const createKey: Parameters<typeof ResourceApiKeys>[0]["createKey"] = async (input) => {
    const created = await props.createKey(input);
    setKeys((current) => [created.credential, ...current]);
    return created;
  };
  const revokeKey: Parameters<typeof ResourceApiKeys>[0]["revokeKey"] = async (credentialId) => {
    await props.revokeKey(credentialId);
    setKeys((current) => current.filter((key) => key.id !== credentialId));
  };
  const activeKeys = () =>
    keys().filter((key) => !key.revokedAt && (!key.expiresAt || Date.parse(key.expiresAt) > Date.parse(props.now))).length;
  // plain words first: an entry that says the same stays the same object, so `Facts` keeps its row
  const factWords = () => [
    { label: words().kindColumn, value: source().kind === "metrics" ? t().metricsEndpoint : t().httpIngest },
    ...(source().kind === "http_ingest" ? [{ label: words().keysLabel, value: words().activeKeys({ count: activeKeys() }) }] : []),
    {
      label: t().target,
      value: source().kind === "metrics" ? (source().endpointUrl ?? t().noEndpoint) : `POST ${props.origin}/api/pulse/ingest`,
      address: true,
      copy: source().kind === "metrics" ? (source().endpointUrl ?? undefined) : `${props.origin}/api/pulse/ingest`,
    },
    ...(source().kind === "metrics"
      ? [
          { label: t().interval, value: t().scrapeEvery({ seconds: source().scrapeIntervalSeconds ?? 60 }) },
          {
            label: t().metricsKept,
            value: source().metricFilters.length ? source().metricFilters.join(", ") : t().allMetrics,
            mono: source().metricFilters.length > 0,
          },
        ]
      : []),
    ...(source().expectEverySeconds != null || source().expectDailyBy
      ? [
          {
            label: t().sourceExpectation,
            value: source().expectDailyBy
              ? `${t().sourceExpectationDaily} · ${source().expectDailyBy}`
              : `${t().sourceExpectationEvery} · ${source().expectEverySeconds} ${words().seconds}`,
          },
        ]
      : []),
    ...(status().refusedHistograms.length
      ? [
          {
            label: t().refusedHistograms,
            value: status()
              .refusedHistograms.map((item) => `${item.family} · ${t().refusedHistogramReason({ reason: item.reason })}`)
              .join("; "),
          },
        ]
      : []),
    ...(status().skippedSummaries
      ? [
          {
            label: t().skipped,
            value: t().skippedSummaries({
              count: status().skippedSummaries,
              shown: text.pprintNumber(status().skippedSummaries, { locale: locale() }),
            }),
          },
        ]
      : []),
    {
      label: words().created,
      value: new Intl.DateTimeFormat(locale(), { dateStyle: "medium" }).format(new Date(source().createdAt)),
    },
  ];
  // an address breaks at its slashes like words, not sign by sign as a token would
  const facts = createKeptEntries(factWords, (fact) => ("address" in fact ? { ...fact, value: atSegments(fact.value) } : fact));
  return (
    <Pane
      detail
      label={source().name}
      scrollKey="pulse-source"
      back={{ label: words().backToSources, href: props.closeHref }}
      head={
        <Bar
          start={
            <Inline>
              <Mark {...sourceMark(source())} />
              <Text type="lead">{source().name}</Text>
            </Inline>
          }
          end={
            <>
              <Show when={props.canWrite && source().kind === "metrics"}>
                <Button icon="refresh" keep disabled={props.loading || !source().enabled} onClick={props.scrape}>
                  {words().fetchNow}
                </Button>
              </Show>
              <Show when={props.canWrite && source().kind === "http_ingest"}>
                <Button icon="plug-connected" keep onClick={() => setConnecting(true)}>
                  {words().connect}
                </Button>
              </Show>
              <Show when={deeds().length > 0}>
                <Menu label={t().moreSourceActions} items={deeds()} />
              </Show>
              <Button variant="ghost" icon="x" closes label={t().closeSourceDetails} href={props.closeHref} />
            </>
          }
        />
      }
    >
      {/* the head of the open source (identity B): what it is in one line and, when it fails, the cause in red right
          there; it becomes the tinted object head once @k2b/ui has it */}
      {/* the state line under the head (concept v3, image 02): its state, what it is, who set it up */}
      <Band label={source().name}>
        <Inline>
          {stateWord(() => sourceStatus(source(), t()))}
          <Text muted>{metaLine()}</Text>
        </Inline>
      </Band>
      {/* what does not arrive, in red, with the reason in words and the way out where there is one (image 02) */}
      <Show when={notArriving()}>
        <Section title={words().notArrivingTitle}>
          <Notice
            tone="bad"
            icon="alert-circle"
            title={notArrivingTitle()}
            actions={props.canWrite ? [{ label: t().edit, icon: "pencil", onClick: props.edit }] : undefined}
          >
            {notArrivingLines().join(" ")}
          </Notice>
        </Section>
      </Show>
      <Show when={status().throttled}>
        <Notice tone="warn" icon="gauge" title={t().throttled}>
          {t().throttledDetail}
        </Notice>
      </Show>
      <Show when={source().kind === "metrics" && props.minutes.length > 0}>
        <Section title={words().valuesPerMinute} count={words().lastHourWord}>
          <Canvas label={words().valuesPerMinute}>
            <SourceHourDrawing
              minutes={props.minutes}
              start={hourStart()}
              middle={words().fetchesWord}
              end={props.clock(props.now)}
              label={hourLabel()}
            />
          </Canvas>
        </Section>
      </Show>
      {/* the rules that concern this source (identity B): firing ones first, each opening its SQL */}
      <Show when={props.alerts.length > 0}>
        <Section title={words().alertsWord} count={props.alerts.length}>
          <List label={words().alertsWord}>
            <ForEachId each={props.alerts} id={(alert) => alert.id}>
              {(alert) => (
                <Row
                  mark={
                    alert().state === "firing"
                      ? { icon: "bell-ringing", color: alert().severity === "critical" ? "#b91c1c" : "#b45309" }
                      : alert().state === "no_data" || alert().state === "error"
                        ? { icon: "bell-exclamation", color: "#b45309" }
                        : { icon: "bell", color: "var(--k2-muted)" }
                  }
                  lines={[alert().name, alertLine(alert())]}
                  strong={alert().state === "firing"}
                  href={props.alertHref(alert().id)}
                />
              )}
            </ForEachId>
          </List>
        </Section>
      </Show>
      <Show when={source().kind === "metrics"}>
        <Section title={words().scrapesTitle}>
          <Show when={props.scrapes.length > 0} fallback={<Empty illustration={<Illustration name="welcome" />} text={t().noScrapes} />}>
            <Canvas label={words().scrapesTitle}>
              <FetchLogDrawing rows={logRows()} label={words().scrapesTitle} />
            </Canvas>
          </Show>
        </Section>
      </Show>
      {/* connecting a push source is a flow of its own (rule g): numbered steps in a dialog the head opens;
          k2b-ui gap: no side sheet and no steps part yet, so the dialog carries the steps as numbered sections */}
      <Dialog
        title={words().connectTitle({ name: source().name })}
        open={connecting()}
        onOpenChange={setConnecting}
        foot={
          <Button variant="primary" onClick={() => setConnecting(false)}>
            {words().done}
          </Button>
        }
      >
        <ResourceApiKeys
          title={words().connectStepKey}
          description={`${t().apiKeysDescription} ${t().bearerTokenHint}`}
          initialKeys={props.apiKeys}
          permissionOptions={[{ value: "write", label: t().ingest, description: t().ingestDescription }]}
          createKey={createKey}
          revokeKey={revokeKey}
        />
        <Section
          title={words().connectStepSend}
          summary={t().idempotencyHint}
          actions={[{ label: t().copy, icon: "copy", onClick: () => props.copy(command()) }]}
        >
          {/* k2b-ui gap: no code block in v2 yet; Prose renders the command as preformatted Markdown. */}
          <Prose markdown={`\`\`\`bash\n${command()}\n\`\`\``} />
        </Section>
        <Section title={words().connectStepCheck}>
          <Text>{words().connectCheckText}</Text>
        </Section>
      </Dialog>
      <Section title={words().sourceSettings}>
        <Facts items={facts()} />
      </Section>
      {/* who set the source up and changed it, and when it stopped or started delivering (study B: "Verlauf" last) */}
      <Show when={props.history.length > 0}>
        <Section title={words().historyTitle}>
          <List label={words().historyTitle}>
            <ForEachId each={props.history} id={(event) => `${event.at} ${event.kind}`}>
              {(event) => (
                <Row
                  {...(event().actor
                    ? { avatar: { name: event().actor!.name } }
                    : event().kind === "stale"
                      ? { mark: { icon: "plug-connected-x", color: "#b91c1c" } }
                      : { mark: { icon: "plug-connected", color: "var(--k2-muted)" } })}
                  lines={[historyLine(event()), props.when(event().at)]}
                />
              )}
            </ForEachId>
          </List>
        </Section>
      </Show>
    </Pane>
  );
}
