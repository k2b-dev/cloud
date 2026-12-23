import { listenPopState, navigate, replaceUrl, trackNavigation } from "@k2b/ssr/nav";
import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Button,
  Canvas,
  Dialog,
  Empty,
  Failed,
  Field,
  HeadSearch,
  Illustration,
  Inline,
  Input,
  Menu,
  type MenuEntry,
  Notice,
  type OnNavigate,
  Pane,
  SegmentedControl,
  Select,
  Tabs,
  Text,
  useToast,
  VirtualTableBody,
} from "@k2b/ui/v2";
import type { ListQueryStateOf } from "@k2b/ui/v2/list-query";
import { type Accessor, createComputed, createEffect, createMemo, createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { WEBHOOK_LOG_LIMIT } from "@/api/webhook-limit";
import ToolsScreen from "../ToolsScreen";
import { endpointMarkOf, methodColors } from "../tools-colors";
import { type WebhookMessages, webhookMessages } from "./webhook-messages";
import type { WebhookTesterData } from "./webhook-page-data";
import { assertOk, createWebhookQueries, type Endpoint, type WebhookLog, type WebhookQuerySource } from "./webhook-queries";
import { endpointChoices, METHODS, type Method, receivedQuery, sentQuery } from "./webhook-query";
import { hostOf, summaryOf, type WebhookTimes, webhookTimes } from "./webhook-request";
import {
  FilterTrigger,
  WEBHOOK_COLUMNS,
  WEBHOOK_ROW_HEIGHT,
  WebhookDetail,
  type WebhookEndpointCell,
  WebhookList,
  type WebhookStatement,
} from "./webhook-tester.port";

const BASE = "/tools/webhooks";
/** The open request: 440 px beside the list, as wide as its page on the phone; beside a list it keeps 400 px. */
const DETAIL_WIDTH = { min: 320, default: 440 };
const DETAIL_ROOM = 400;

/**
 * The requests' body: only the rows in and near the view are in the page; a WebKit page spent about 5 ms of script,
 * style and layout on each of 100 rows (#4942). `restoreKey` names the view and its filters, so reload and Back come
 * back to the place in that list.
 */
const RequestBody = (props: { rows: readonly WebhookLog[]; row: (log: Accessor<WebhookLog>) => JSX.Element; restoreKey: string }) => (
  <VirtualTableBody
    items={props.rows}
    rowKey={(log) => log.id}
    row={(log) => props.row(log)}
    columns={WEBHOOK_COLUMNS}
    estimate={() => WEBHOOK_ROW_HEIGHT}
    restoreKey={props.restoreKey}
  />
);

const isEndpoint = (value: unknown): value is Endpoint =>
  Boolean(value && typeof value === "object" && "id" in value && "urlPath" in value && typeof value.id === "string");

const isWebhookLog = (value: unknown): value is WebhookLog =>
  Boolean(value && typeof value === "object" && "id" in value && typeof value.id === "string");

/** An address of the tester: the view, the list's own parameters, and the open request. */
const addressOf = (mode: "receive" | "send", list: URLSearchParams, request?: string | null) => {
  const params = new URLSearchParams(mode === "send" ? "mode=send" : "");
  for (const [key, value] of list) if (key !== "mode" && key !== "request") params.append(key, value);
  if (request) params.set("request", request);
  return `${BASE}${params.size ? `?${params}` : ""}`;
};

/**
 * What both views share: the words, the time reader, the open request (in the address as `request`, opened and closed
 * in place) and the copy with its toast.
 */
const useTester = (data: WebhookTesterData) => {
  const locale = useLocale();
  const t = () => webhookMessages.resolve([locale()]).t;
  const times = createMemo(() => webhookTimes(locale(), data.timeZone, data.now, t()));
  const [request, setRequest] = createSignal(new URLSearchParams(data.address).get("request"));
  const toast = useToast();
  onMount(() => onCleanup(listenPopState(({ url }) => setRequest(url.searchParams.get("request")))));
  /** Opens (or with `null` closes) a request in place: one history entry, the list keeps its rows and scroll. */
  const show =
    (id: string | null): OnNavigate =>
    (navigation) => {
      navigation.push(undefined, { scroll: "manual" });
      setRequest(id);
    };
  const copy = (text: string) =>
    void navigator.clipboard.writeText(text).then(
      () => toast(t().copied, { status: "ok" }),
      () => toast(t().copyFailed, { status: "bad" }),
    );
  return { t, locale, times, request, setRequest, show, copy, toast };
};

/** The two views with their counts: what arrived at the person's endpoints, and what the person sent. */
const views = (t: WebhookMessages, mode: "receive" | "send", counts: { received?: number; sent?: number }) => (
  <Tabs
    label={t.views}
    items={[
      { label: t.modeReceive, icon: "inbox", href: BASE, current: mode === "receive", count: counts.received },
      { label: t.modeSend, icon: "send", href: `${BASE}?mode=send`, current: mode === "send", count: counts.sent },
    ]}
  />
);

/** What arrived: the requests each endpoint keeps, summed (the endpoints are loaded in both views). */
const receivedCount = (endpoints: readonly Endpoint[]) => endpoints.reduce((sum, endpoint) => sum + endpoint.requestCount, 0);

const methodSection = (t: WebhookMessages, method: Method | undefined, onChoose: (method: Method) => void): MenuEntry => ({
  title: t.filterMethod,
  choice: method ?? "",
  onChoose: (value) => {
    const chosen = METHODS.find((item) => item === value);
    if (chosen) onChoose(chosen);
  },
  items: METHODS.map((value) => ({ label: value, value, color: methodColors[value] })),
});

/** The search of the head (its symbol, "/" and its words): Enter applies it to the address, Escape clears it. */
const SearchInput = (props: { t: WebhookMessages; value: string; onSearch: (text: string) => void }) => (
  <HeadSearch
    label={props.t.searchLabel}
    placeholder={props.t.searchPlaceholder}
    value={props.value}
    onKeyDown={(event) => {
      if (isComposingKey(event)) return;
      const input = event.currentTarget as HTMLInputElement;
      if (event.key === "Enter") props.onSearch(input.value);
      if (event.key === "Escape" && input.value) {
        input.value = "";
        props.onSearch("");
      }
    }}
  />
);

/**
 * The webhook tester on v2. Received: the person's endpoints with their addresses, then every request that came in;
 * Send: a request to any public address, then what was sent. Both lists filter by the address, open a
 * request beside the list, and start with the rows the server loaded.
 */
export default function WebhookTester(props: { data: WebhookTesterData }) {
  return (
    <Show when={!props.data.needsPerson} fallback={<NeedsPerson />}>
      <Show when={props.data.mode === "send"} fallback={<Received data={props.data} />}>
        <Sent data={props.data} />
      </Show>
    </Show>
  );
}

/** A service account has no endpoints and no requests of its own: the page says so and reads nothing (it would fail). */
function NeedsPerson() {
  const locale = useLocale();
  const t = () => webhookMessages.resolve([locale()]).t;
  return (
    <ToolsScreen tool="webhooks" headless>
      <Pane label={t().requests}>
        <Empty illustration={<Illustration name="lock" />} text={t().needsPerson} />
      </Pane>
    </ToolsScreen>
  );
}

function Received(props: { data: WebhookTesterData }) {
  const { t, locale, times, request, setRequest, show, copy, toast } = useTester(props.data);
  // a failed read knows no endpoints; once a read works the list stays the last one that came
  const [known, setKnown] = createSignal(props.data.failed ? undefined : props.data.endpoints);
  const parse = (search: string) =>
    receivedQuery(t(), endpointChoices(known(), new URLSearchParams(search).get("endpoint"))).parse(search).state;
  const [held, setState] = createSignal<ListQueryStateOf<ReturnType<typeof receivedQuery>>>(parse(props.data.address));
  const query = createMemo(() => receivedQuery(t(), endpointChoices(known(), held().filters.endpoint)));
  /** The address's state; an endpoint that is not among the known ones falls out of it. */
  const state = createMemo(() => {
    const named = held().filters.endpoint;
    return named && !query().fields.endpoint.options.some((option) => option.value === named) ? query().clear(held(), "endpoint") : held();
  });
  const source = (): WebhookQuerySource => ({
    mode: "receive",
    endpointId: state().filters.endpoint ?? null,
    method: state().filters.method ?? null,
    query: state().search ?? "",
    requestId: null,
  });
  // what the server read is the first picture; after a failed read the person asks for the next one
  const queries = createWebhookQueries(
    source,
    props.data.failed ? undefined : { source: source(), endpoints: props.data.endpoints, logs: props.data.logs },
  );
  createComputed(() => {
    const read = queries.endpoints.data();
    if (read) setKnown(read);
  });
  const endpoints = () => known() ?? [];
  // Once the endpoints are known, one the address names that is not among them leaves it: on the first load, on back and
  // forward, and when it turned out to be gone. What the state holds is not enough to see it: reading the address
  // already left it out.
  createEffect(() => {
    const shown = state();
    if (held() !== shown) setState(shown);
    if (!known()) return;
    const address = new URLSearchParams(location.search);
    const named = address.get("endpoint");
    if (named === null || named === shown.filters.endpoint) return;
    replaceUrl(addressOf("receive", query().serialize(shown), address.get("request")));
  });
  const logs = () => queries.logs.data() ?? [];
  const failed = queries.logs.state.neverLoaded;
  // endpoints that could not be read are not "none yet": their place says it failed and offers to read again
  const endpointsFailed = queries.endpoints.state.neverLoaded;
  const waiting = createWaiting(queries.logs);
  // a list that could not be read says so with its retry and opens nothing beside it
  const open = () => Boolean(request()) && !failed();
  const listAddress = () => query().serialize(state());
  const href = (id: string | null) => addressOf("receive", listAddress(), id);
  const urlOf = (endpoint: Endpoint) => `${props.data.origin}${endpoint.urlPath}`;
  /** The address as a person reads it in a list: the end that tells endpoints apart. */
  const shortUrlOf = (endpoint: Endpoint) => `…/receive/${endpoint.token}`;
  const endpointName = (log: WebhookLog) =>
    endpoints().find((endpoint) => endpoint.id === log.endpointId)?.name ??
    // endpoints that were never read say nothing about the request's own
    (queries.endpoints.data() ? t().deletedEndpoint : "–");
  const endpointMark = (log: WebhookLog | undefined) =>
    endpointMarkOf(endpoints().find((endpoint) => endpoint.id === log?.endpointId)?.name);
  const search = (text: string) => {
    const next = query().set(state(), "q", text.trim());
    if (!next) return;
    replaceUrl(addressOf("receive", query().serialize(next), null));
    setRequest(null);
    setState(next);
  };
  onMount(() => onCleanup(listenPopState(({ url }) => setState(parse(url.search)))));
  /** A filter chosen in the head: the list follows in place, an open request stays. */
  const filter = (next: ReturnType<typeof state> | undefined) => {
    if (!next) return;
    replaceUrl(addressOf("receive", query().serialize(next), request()));
    setState(next);
  };
  const dropped = (field: "endpoint" | "method"): Pick<WebhookStatement, "href" | "onNavigate"> => {
    const next = query().clear(state(), field);
    return {
      href: addressOf("receive", query().serialize(next), request()),
      onNavigate: (navigation) => {
        navigation.replaceWith(undefined, { scroll: "manual" });
        setState(next);
      },
    };
  };
  const statements = (): WebhookStatement[] => {
    const named = state().filters.endpoint;
    const method = state().filters.method;
    return [
      ...(named
        ? [
            {
              field: t().filterEndpoint,
              // an endpoint that was never read has no name yet
              value: endpoints().find((endpoint) => endpoint.id === named)?.name ?? "–",
              ...dropped("endpoint"),
            },
          ]
        : []),
      ...(method ? [{ field: t().filterMethod, value: method, ...dropped("method") }] : []),
    ];
  };
  const filterTo = (endpoint: Endpoint) => query().set(state(), "endpoint", endpoint.id);
  /** A press on an endpoint shows its requests (as v1 did): the filter goes into the address, in place. */
  const applyFilter =
    (next: ListQueryStateOf<ReturnType<typeof receivedQuery>>): OnNavigate =>
    (navigation) => {
      navigation.replaceWith(undefined, { scroll: "manual" });
      setRequest(null);
      setState(next);
    };

  // ── Writes ──
  const [naming, setNaming] = createSignal(false);
  const [name, setName] = createSignal("");
  const [nameError, setNameError] = createSignal<string>();
  const create = mutation.create<Endpoint, { name: string }>({
    mutation: async (input, { abortSignal }) => {
      const response = await apiClient.webhooks.endpoints.$post({ json: input }, { init: { signal: abortSignal } });
      await assertOk(response);
      const endpoint: unknown = await response.json();
      if (!isEndpoint(endpoint)) throw new Error(t().unexpectedResponse);
      return endpoint;
    },
  });
  const createRemoval = (endpoint: Endpoint) =>
    mutation.create({
      mutation: async (_: void, { abortSignal }) => {
        const response = await apiClient.webhooks.endpoints[":endpointId"].$delete(
          { param: { endpointId: endpoint.id } },
          { init: { signal: abortSignal } },
        );
        await assertOk(response);
      },
      onSuccess: () => removed(endpoint),
      // Menu actions have no bound Button. A retry repeats what the person already agreed to.
      onError: (_error, _context, call) => toast(t().endpointDeleteFailed, { status: "bad", retry: () => void call.retry() }),
    });
  // one per endpoint, so two deletions run side by side
  const removals = new Map<string, ReturnType<typeof createRemoval>>();
  onCleanup(() => {
    create.abort();
    for (const removal of removals.values()) removal.abort();
  });
  const retryFailed = () =>
    void Promise.all(
      [queries.endpoints.state, queries.logs.state]
        .filter((read) => read.neverLoaded() || read.refreshFailed())
        .map((read) => read.retry()),
    );
  const [createError, setCreateError] = createSignal<string>();
  const openCreate = () => {
    setName("");
    setNameError(undefined);
    setCreateError(undefined);
    setNaming(true);
  };
  const submitCreate = async () => {
    if (create.loading()) return;
    const value = name().trim();
    if (!value) return setNameError(t().enterEndpointName);
    const outcome = await create.mutate({ name: value });
    // the reason stands in the dialog, where the name can be changed and sent again
    if (outcome === "error") return setCreateError(create.error()?.message || t().endpointCreateFailed);
    if (outcome !== "success") return;
    setNaming(false);
    toast(t().endpointCreated, { status: "ok" });
    // a failed read stays visible in the strip above the list
    await queries.endpoints.invalidate().catch(() => undefined);
  };
  const deleteEndpoint = async (endpoint: Endpoint) => {
    const agreed = await Dialog.confirm({
      title: t().deleteEndpointTitle({ name: endpoint.name }),
      description: t().deleteEndpointDescription,
      confirm: t().deleteConfirm,
      cancel: t().cancel,
    });
    if (!agreed) return;
    let removal = removals.get(endpoint.id);
    if (!removal) {
      removal = createRemoval(endpoint);
      removals.set(endpoint.id, removal);
    }
    await removal.mutate();
  };
  const removed = async (endpoint: Endpoint) => {
    const before = endpoints().map((each) => each.id);
    const at = before.indexOf(endpoint.id);
    // a filter on the deleted endpoint ends with it
    if (state().filters.endpoint === endpoint.id) {
      const cleared = query().clear(state(), "endpoint");
      replaceUrl(addressOf("receive", query().serialize(cleared), request()));
      setState(cleared);
    }
    toast(t().endpointDeleted, { status: "ok" });
    const reads = [queries.endpoints.invalidate(), queries.logs.invalidate()];
    await reads[0]?.catch(() => undefined);
    // its menu went with it: the focus goes on to the endpoint after it that is still there, else to the one before it,
    // else to the way to create one
    if (!document.activeElement || document.activeElement === document.body) {
      const there = new Set(endpoints().map((each) => each.id));
      const next = [...before.slice(at + 1), ...before.slice(0, at).reverse()].find((id) => there.has(id));
      if (next) document.querySelector<HTMLElement>(`[data-endpoint="${next}"] a`)?.focus();
      else {
        const create = [...document.querySelectorAll("button")].find(
          (button) => button.textContent?.trim() === t().newEndpoint && button.getClientRects().length > 0,
        );
        create?.focus();
      }
    }
    await Promise.all(reads).catch(() => undefined);
  };
  const deeds = (endpoint: Endpoint): MenuEntry[] => {
    const filtered = filterTo(endpoint);
    return [
      { label: t().copyUrl, icon: "copy", onClick: () => copy(urlOf(endpoint)) },
      ...(filtered ? [{ label: t().showRequests, icon: "filter", href: addressOf("receive", query().serialize(filtered), null) }] : []),
      { label: t().deleteEndpoint({ name: endpoint.name }), icon: "trash", danger: true, onClick: () => void deleteEndpoint(endpoint) },
    ];
  };
  const cell = (endpoint: Endpoint): WebhookEndpointCell => {
    const filtered = filterTo(endpoint);
    return {
      name: endpoint.name,
      sign: endpointMarkOf(endpoint.name),
      address: shortUrlOf(endpoint),
      meta: endpoint.lastRequestAt
        ? `${t().requestCount({ count: endpoint.requestCount })} · ${times().last(endpoint.lastRequestAt)}`
        : `${t().noRequestYet} · ${t().createdOn({ date: times().date(endpoint.createdAt) })}`,
      current: state().filters.endpoint === endpoint.id,
      href: filtered ? addressOf("receive", query().serialize(filtered), null) : href(null),
      onNavigate: filtered ? applyFilter(filtered) : show(null),
      copy: () => copy(urlOf(endpoint)),
    };
  };
  const openLog = () => {
    const id = request();
    return id ? logs().find((log) => log.id === id) : undefined;
  };
  /** The list of one endpoint is named by it; else its newest request says when and where the last one came in. */
  const line = () => {
    const last = logs()[0];
    const only = endpoints().find((endpoint) => endpoint.id === state().filters.endpoint);
    const known = Boolean(queries.logs.data());
    return {
      lead: only?.name ?? (last ? t().lastArrived({ time: times().sentence(last.createdAt) }) : t().requests),
      // without the endpoints nothing is known about where it came in
      from: known && last && !only && queries.endpoints.data() ? t().arrivedFrom({ name: endpointName(last) }) : undefined,
      count: known && logs().length > 0 ? countOf(t(), logs().length) : undefined,
      note: known && logs().length > 0 && !open() ? newestNote(t(), logs().length) : undefined,
    };
  };

  return (
    <ToolsScreen
      tool="webhooks"
      // what was not read has no figure
      views={views(t(), "receive", {
        received: queries.endpoints.data() && receivedCount(endpoints()),
        sent: props.data.failed ? undefined : props.data.sentCount,
      })}
      detail={open() ? DETAIL_ROOM : undefined}
      // on the phone the open request is the page, without the list's deed
      primary={open() ? undefined : { label: t().newEndpoint, icon: "plus", onClick: openCreate }}
      end={
        <>
          {/* MOCKUP PORT: the "+ Filter" of the head; a set filter stands as a sentence in the list's statement */}
          <Inline>
            <Canvas label={t().addFilter}>
              <FilterTrigger text={t().addFilter}>
                <Menu
                  icon="filter"
                  label={t().addFilter}
                  items={[
                    {
                      title: t().filterEndpoint,
                      choice: state().filters.endpoint ?? "",
                      onChoose: (value) => filter(query().set(state(), "endpoint", value)),
                      items: endpoints().map((endpoint) => ({
                        label: endpoint.name,
                        value: endpoint.id,
                        ...endpointMarkOf(endpoint.name),
                      })),
                    },
                    methodSection(t(), state().filters.method, (value) => filter(query().set(state(), "method", value))),
                  ]}
                />
              </FilterTrigger>
            </Canvas>
          </Inline>
          <SearchInput t={t()} value={state().search ?? ""} onSearch={search} />
          <Button variant="primary" floats icon="plus" onClick={openCreate}>
            {t().newEndpoint}
          </Button>
        </>
      }
    >
      <Pane.Split>
        <Pane label={t().requests}>
          {/* MOCKUP PORT (cloud-dev/u2-tools-mockup v1, screens webhooks and webhooks-open) */}
          <Canvas label={t().requests} height="fill">
            <WebhookList
              label={t().requests}
              mode="receive"
              line={line()}
              statements={statements()}
              refresh={<Refresh t={t()} reload={queries.logs.state.reload} />}
              strip={
                <RefreshFailed
                  t={t()}
                  when={queries.logs.state.refreshFailed() || queries.endpoints.state.refreshFailed()}
                  onRetry={retryFailed}
                />
              }
              // with a request open the list is only the requests: the request beside it says where it came from
              endpoints={open() ? undefined : endpoints()}
              cell={cell}
              menu={(endpoint) => <Menu label={t().endpointActions({ name: endpoint().name })} items={deeds(endpoint())} />}
              endpointsWaiting={queries.endpoints.state.waiting()}
              endpointsState={
                open() ? undefined : endpointsFailed() ? (
                  // when the requests failed too, one statement and one way to try again stand for both
                  <Failed text={failed() ? t().bothLoadFailed : t().endpointsLoadFailed} onRetry={retryFailed} />
                ) : undefined
              }
              rows={logs()}
              row={(log) => ({
                name: endpointName(log),
                sign: endpointMark(log),
                time: times().row(log.createdAt),
                full: times().exact(log.createdAt),
              })}
              waiting={waiting()}
              current={request()}
              compact={open()}
              state={
                failed() ? (
                  endpointsFailed() ? (
                    <></>
                  ) : (
                    <Failed
                      illustration={<Illustration name="error" />}
                      text={t().loadFailed}
                      onRetry={() => void queries.logs.state.retry()}
                    />
                  )
                ) : waiting() > 0 || logs().length > 0 ? undefined : state().search ||
                  state().filters.endpoint ||
                  state().filters.method ? (
                  <Empty
                    illustration={<Illustration name="filter" />}
                    text={t().noMatches}
                    inlineAction={{ label: t().resetFilters, href: BASE, onNavigate: applyFilter(parse("")) }}
                  />
                ) : endpointsFailed() || queries.endpoints.state.waiting() ? (
                  <></>
                ) : (
                  <Empty
                    illustration={<Illustration name="welcome" />}
                    text={endpoints().length ? t().emptyIncoming : t().noEndpoints}
                    inlineAction={endpoints().length ? undefined : { label: t().firstEndpoint, onClick: openCreate }}
                  />
                )
              }
              scrollKey="tools-webhooks"
              body={(row) => <RequestBody rows={logs()} row={row} restoreKey={`tools-webhooks?${listAddress()}`} />}
              locale={locale()}
              t={t()}
              href={href}
              onOpen={(id) => show(id)}
            />
          </Canvas>
        </Pane>
        <Show when={open()}>
          <RequestPane
            log={openLog()}
            waiting={queries.logs.state.waiting()}
            notice={queries.endpoints.data() ? undefined : { text: t().endpointsLoadFailed, onRetry: retryFailed }}
            title={openLog() ? summaryOf(openLog()!) : t().requests}
            sign={endpointMark(openLog())}
            where={openLog() ? endpointName(openLog()!) : undefined}
            action={
              <Show when={endpoints().find((endpoint) => endpoint.id === openLog()?.endpointId)}>
                {(endpoint) => (
                  <Button icon="copy" onClick={() => copy(urlOf(endpoint()))}>
                    {t().copyEndpoint}
                  </Button>
                )}
              </Show>
            }
            t={t()}
            times={times()}
            locale={locale()}
            closeHref={href(null)}
            onClose={show(null)}
            copy={copy}
          />
        </Show>
      </Pane.Split>
      <Dialog
        title={t().newEndpoint}
        open={naming()}
        onOpenChange={setNaming}
        foot={
          <>
            <Button onClick={() => setNaming(false)}>{t().cancel}</Button>
            <Button variant="primary" icon="plus" mutation={create} failed={false} action={() => void submitCreate()}>
              {t().create}
            </Button>
          </>
        }
      >
        <Show when={createError()}>
          {(reason) => (
            <Notice tone="bad" title={t().endpointCreateFailed}>
              {reason()}
            </Notice>
          )}
        </Show>
        <Field label={t().nameLabel} hint={t().nameHint} error={nameError()} required>
          <Input
            value={name()}
            placeholder={t().namePlaceholder}
            maxLength={120}
            onInput={(value) => {
              setName(value);
              setNameError(undefined);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !isComposingKey(event)) void submitCreate();
            }}
          />
        </Field>
      </Dialog>
    </ToolsScreen>
  );
}

/** How many placeholder rows stand while a result is on its way: as many as stood there. An empty list stays empty. */
const createWaiting = (logs: ReturnType<typeof createWebhookQueries>["logs"]) => {
  trackNavigation(logs.state.waiting);
  const count = createMemo<number>((last) => logs.data()?.length ?? last, 3);
  return () => (logs.state.waiting() ? count() : 0);
};

/** Content that stays although its last read failed: one line with the next try, until a read works. */
const RefreshFailed = (props: { t: WebhookMessages; when: boolean; onRetry: () => void }) => (
  <Show when={props.when}>
    <Notice tone="bad" actions={[{ label: props.t.retry, icon: "refresh", onClick: props.onRetry }]}>
      {props.t.listNotRefreshed}
    </Notice>
  </Show>
);

/** "24 Anfragen", or for a full list "Die neuesten 100 Anfragen": the service returns only the newest. */
const countOf = (t: WebhookMessages, count: number) =>
  count >= WEBHOOK_LOG_LIMIT ? t.newestRequests({ count }) : t.requestCount({ count });

/** What the list shows: its order, and that it holds only the newest (a full list names them in its count). */
const newestNote = (t: WebhookMessages, count: number) =>
  count >= WEBHOOK_LOG_LIMIT ? t.newestFirst : t.newestFirstOf({ count: WEBHOOK_LOG_LIMIT });

/** Reads the list again; a refresh that fails is said by the strip above the list. */
const Refresh = (props: { t: WebhookMessages; reload: ReturnType<typeof createWebhookQueries>["logs"]["state"]["reload"] }) => (
  <Button
    variant="ghost"
    icon="refresh"
    label={props.t.refresh}
    mutation={props.reload}
    failed={false}
    action={() => void props.reload.mutate()}
  />
);

/** The open request in its pane beside the list; on the phone it is the page, with the way back above it. */
const RequestPane = (props: {
  log: WebhookLog | undefined;
  /** The list is on its way, so the request may still come. */
  waiting: boolean;
  /** A read beside the request failed, such as its endpoints: said here, with the next try. */
  notice?: { text: string; onRetry: () => void };
  title: string;
  sign: { icon: string; color?: string };
  /** The endpoint it came in at. */
  where?: string;
  action?: JSX.Element;
  t: WebhookMessages;
  times: WebhookTimes;
  locale: string;
  closeHref: string;
  onClose: OnNavigate;
  copy: (text: string) => void;
}) => (
  <Pane
    detail
    ownHead
    width={DETAIL_WIDTH}
    label={props.title}
    back={{ label: props.t.requests, href: props.closeHref, onNavigate: props.onClose }}
  >
    {/* MOCKUP PORT (cloud-dev/u2-tools-mockup v1, screen webhooks-open) */}
    <Canvas label={props.title} height="fill">
      <WebhookDetail
        log={props.log}
        waiting={props.waiting}
        notice={
          <Show when={props.notice}>
            {(notice) => (
              <Notice tone="bad" actions={[{ label: props.t.retry, icon: "refresh", onClick: notice().onRetry }]}>
                {notice().text}
              </Notice>
            )}
          </Show>
        }
        gone={
          <Empty
            illustration={<Illustration name="missing" />}
            text={props.t.requestGone}
            inlineAction={{ label: props.t.close, href: props.closeHref }}
          />
        }
        failure={
          <Show when={props.log?.error}>
            {(reason) => (
              <Notice tone="bad" title={props.t.noAnswer}>
                {reason()}
              </Notice>
            )}
          </Show>
        }
        action={<Show when={props.action}>{(action) => <div class="wht-part">{action()}</div>}</Show>}
        copyJson={
          <Button
            variant="secondary"
            icon="braces"
            label={props.t.copyJson}
            onClick={() => props.copy(JSON.stringify(props.log, null, 2))}
          />
        }
        close={<Button variant="ghost" icon="x" label={props.t.close} href={props.closeHref} onNavigate={props.onClose} />}
        view={(raw, set) => (
          <SegmentedControl
            label={props.t.viewAs}
            value={raw() ? "raw" : "fields"}
            onChange={(value) => set(value === "raw")}
            options={[
              { value: "fields", label: props.t.fields },
              { value: "raw", label: props.t.raw },
            ]}
          />
        )}
        title={props.title}
        sign={props.sign}
        meta={[props.where, props.log && props.times.exact(props.log.createdAt)].filter(Boolean).join(" · ")}
        locale={props.locale}
        t={props.t}
        copy={props.copy}
      />
    </Canvas>
  </Pane>
);

function Sent(props: { data: WebhookTesterData }) {
  const { t, locale, times, request, setRequest, show, copy, toast } = useTester(props.data);
  const query = createMemo(() => sentQuery(t()));
  const [state, setState] = createSignal<ListQueryStateOf<ReturnType<typeof sentQuery>>>(query().parse(props.data.address).state);
  const source = (): WebhookQuerySource => ({
    mode: "send",
    endpointId: null,
    method: state().filters.method ?? null,
    query: state().search ?? "",
    requestId: null,
  });
  const queries = createWebhookQueries(
    source,
    props.data.failed ? undefined : { source: source(), endpoints: props.data.endpoints, logs: props.data.logs },
  );
  const logs = () => queries.logs.data() ?? [];
  const failed = queries.logs.state.neverLoaded;
  const waiting = createWaiting(queries.logs);
  // a list that could not be read says so with its retry and opens nothing beside it
  const open = () => Boolean(request()) && !failed();
  const href = (id: string | null) => addressOf("send", query().serialize(state()), id);
  const search = (text: string) => {
    const next = query().set(state(), "q", text.trim());
    if (!next) return;
    replaceUrl(addressOf("send", query().serialize(next), null));
    setRequest(null);
    setState(next);
  };

  onMount(() => onCleanup(listenPopState(({ url }) => setState(query().parse(url.search).state))));
  /** A filter chosen in the head: the list follows in place, an open request stays. */
  const filter = (next: ReturnType<typeof state> | undefined) => {
    if (!next) return;
    replaceUrl(addressOf("send", query().serialize(next), request()));
    setState(next);
  };
  const statements = (): WebhookStatement[] => {
    const method = state().filters.method;
    if (!method) return [];
    const next = query().clear(state(), "method");
    return [
      {
        field: t().filterMethod,
        value: method,
        href: addressOf("send", query().serialize(next), request()),
        onNavigate: (navigation) => {
          navigation.replaceWith(undefined, { scroll: "manual" });
          setState(next);
        },
      },
    ];
  };

  type Draft = { target: string; method: Method; headers: string; body: string };
  const [draft, setDraft] = createSignal<Draft>({
    target: "",
    method: "POST",
    headers: '{\n  "content-type": "application/json"\n}',
    body: '{\n  "hello": "world"\n}',
  });
  // Editing a log starts a separate draft. The one in the page head survives cancellation and a send.
  const [revision, setRevision] = createSignal<Draft>();
  const form = () => revision() ?? draft();
  const change = (patch: Partial<Draft>) => {
    const next = { ...form(), ...patch };
    if (revision()) setRevision(next);
    else setDraft(next);
  };
  const [headersError, setHeadersError] = createSignal<string>();
  const [targetError, setTargetError] = createSignal<string>();
  const [sendError, setSendError] = createSignal<string>();
  const [composing, setComposing] = createSignal(false);
  const compose = (source?: Draft) => {
    setHeadersError(undefined);
    setTargetError(undefined);
    setSendError(undefined);
    setRevision(source);
    setComposing(true);
  };
  const close = () => {
    setComposing(false);
    setRevision(undefined);
  };
  const send = mutation.create<WebhookLog, { url: string; method: Method; headers: Record<string, string>; body: string }>({
    mutation: async (intent, { abortSignal }) => {
      const response = await apiClient.webhooks.send.$post({ json: intent }, { init: { signal: abortSignal } });
      await assertOk(response);
      const log: unknown = await response.json();
      if (!isWebhookLog(log)) throw new Error(t().unexpectedResponse);
      return log;
    },
  });
  onCleanup(() => send.abort());
  // the requests sent on this page count on the tab at once; the server's count comes with the next page
  const [sentHere, setSentHere] = createSignal(0);
  const parseHeaders = (): Record<string, string> | undefined => {
    const text = form().headers.trim();
    if (!text) return {};
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        return Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, String(value)]));
    } catch {
      // the field says what is wrong
    }
    setHeadersError(t().headersMustBeJsonObject);
    return undefined;
  };
  const submit = async () => {
    if (send.loading()) return;
    setSendError(undefined);
    if (!form().target.trim()) return setTargetError(t().enterTarget);
    const parsed = parseHeaders();
    if (!parsed) return;
    const startedAt = location.href;
    const outcome = await send.mutate({
      url: form().target.trim(),
      method: form().method,
      headers: parsed,
      body: form().method === "GET" ? "" : form().body,
    });
    // the reason (a blocked or unreachable target) stands in the dialog, where the request can be changed
    if (outcome === "error") return setSendError(send.error()?.message || t().requestFailed);
    if (outcome !== "success") return;
    const log = send.data()!;
    close();
    setSentHere((count) => count + 1);
    toast(t().requestSent, { status: "ok" });
    try {
      await queries.logs.invalidate();
    } catch {
      // the strip above the list says it and offers the next read
      return;
    }
    // the answer opens beside the list, unless the person went elsewhere while it was sent
    if (location.href !== startedAt) return;
    // A GET filter may hide a POST we just sent. Leave that filter in the previous history entry for Back.
    if ((state().filters.method || state().search) && !logs().some((row) => row.id === log.id)) {
      setState(query().parse("").state);
    }
    navigate(href(log.id), { scroll: "manual", viewTransition: false });
    setRequest(log.id);
  };
  const openLog = () => {
    const id = request();
    return id ? logs().find((log) => log.id === id) : undefined;
  };
  const editableRequest = createMemo<Draft | undefined>(() => {
    const log = openLog();
    if (!log) return;
    const method = METHODS.find((item) => item === log.method);
    // Stored headers may be redacted. Never turn those entries into credentials on a new request.
    return method && { target: log.url, method, headers: "", body: log.requestBody ?? "" };
  });
  /** How many answers failed, and when and where the last request went. */
  const line = () => {
    const last = logs()[0];
    const known = Boolean(queries.logs.data());
    const errors = logs().filter((log) => log.error || (log.responseStatus ?? 0) >= 400).length;
    return {
      lead: !last ? t().requests : errors > 0 ? t().answersFailed({ count: errors, total: logs().length }) : t().answersOk,
      bad: known && errors > 0,
      facts: last ? t().sentTo({ time: times().sentence(last.createdAt), host: hostOf(last) }) : undefined,
      count: known && logs().length >= WEBHOOK_LOG_LIMIT ? countOf(t(), logs().length) : undefined,
    };
  };

  return (
    <ToolsScreen
      tool="webhooks"
      // what was not read has no figure
      views={views(t(), "send", {
        received: queries.endpoints.data() && receivedCount(queries.endpoints.data() ?? []),
        sent: props.data.failed ? undefined : props.data.sentCount + sentHere(),
      })}
      detail={open() ? DETAIL_ROOM : undefined}
      primary={open() ? undefined : { label: t().sendRequestTitle, icon: "send", onClick: () => compose() }}
      end={
        <>
          {/* MOCKUP PORT: the "+ Filter" of the head; a set filter stands as a sentence in the list's statement */}
          <Inline>
            <Canvas label={t().addFilter}>
              <FilterTrigger text={t().addFilter}>
                <Menu
                  icon="filter"
                  label={t().addFilter}
                  items={[methodSection(t(), state().filters.method, (value) => filter(query().set(state(), "method", value)))]}
                />
              </FilterTrigger>
            </Canvas>
          </Inline>
          <SearchInput t={t()} value={state().search ?? ""} onSearch={search} />
          <Button variant="primary" floats icon="send" onClick={() => compose()}>
            {t().sendRequestTitle}
          </Button>
        </>
      }
    >
      <Pane.Split>
        <Pane label={t().requests}>
          {/* MOCKUP PORT (cloud-dev/u2-tools-mockup v1, screen webhooks-sent) */}
          <Canvas label={t().requests} height="fill">
            <WebhookList
              label={t().requests}
              mode="send"
              line={line()}
              statements={statements()}
              refresh={<Refresh t={t()} reload={queries.logs.state.reload} />}
              strip={<RefreshFailed t={t()} when={queries.logs.state.refreshFailed()} onRetry={() => void queries.logs.state.retry()} />}
              rows={logs()}
              row={(log) => ({
                name: hostOf(log),
                sign: { icon: "send", color: methodColors[log.method] },
                time: times().row(log.createdAt),
                full: times().exact(log.createdAt),
              })}
              waiting={waiting()}
              current={request()}
              compact={open()}
              state={
                failed() ? (
                  <Failed
                    illustration={<Illustration name="error" />}
                    text={t().loadFailed}
                    onRetry={() => void queries.logs.state.retry()}
                  />
                ) : waiting() > 0 || logs().length > 0 ? undefined : state().search || state().filters.method ? (
                  <Empty
                    illustration={<Illustration name="filter" />}
                    text={t().noMatches}
                    inlineAction={{
                      label: t().resetFilters,
                      href: `${BASE}?mode=send`,
                      onNavigate: (navigation) => {
                        navigation.replaceWith(undefined, { scroll: "manual" });
                        setRequest(null);
                        setState(query().parse("").state);
                      },
                    }}
                  />
                ) : (
                  <Empty illustration={<Illustration name="welcome" />} text={t().emptyOutgoing} />
                )
              }
              scrollKey="tools-webhooks-sent"
              body={(row) => <RequestBody rows={logs()} row={row} restoreKey={`tools-webhooks-sent?${query().serialize(state())}`} />}
              locale={locale()}
              t={t()}
              href={href}
              onOpen={(id) => show(id)}
            />
          </Canvas>
        </Pane>
        <Show when={open()}>
          <RequestPane
            log={openLog()}
            waiting={queries.logs.state.waiting()}
            title={openLog() ? hostOf(openLog()!) : t().requests}
            action={
              <Show when={editableRequest()}>
                {(source) => (
                  <Button icon="edit" onClick={() => compose(source())}>
                    {t().editRequest}
                  </Button>
                )}
              </Show>
            }
            sign={{ icon: "send", color: openLog() ? methodColors[openLog()!.method] : undefined }}
            t={t()}
            times={times()}
            locale={locale()}
            closeHref={href(null)}
            onClose={show(null)}
            copy={copy}
          />
        </Show>
      </Pane.Split>
      <Dialog
        title={t().sendRequestTitle}
        open={composing()}
        onOpenChange={(open) => {
          if (!open && !send.loading()) close();
        }}
        foot={
          <>
            <Button disabled={send.loading()} onClick={close}>
              {t().cancel}
            </Button>
            <Button variant="primary" icon="send" mutation={send} failed={false} action={() => void submit()}>
              {t().send}
            </Button>
          </>
        }
      >
        <Text>{t().sendRequestSubtitle}</Text>
        <Show when={revision()}>
          <Text>{t().reviewRequest}</Text>
        </Show>
        <Show when={sendError()}>
          {(reason) => (
            <Notice tone="bad" title={t().requestFailed}>
              {reason()}
            </Notice>
          )}
        </Show>
        <Field.Row>
          <Field label={t().methodLabel}>
            <Select
              options={[...METHODS]}
              value={form().method}
              onChange={(value) => change({ method: METHODS.find((item) => item === value) ?? "POST" })}
            />
          </Field>
          <Field label={t().targetUrlLabel} error={targetError()} required>
            <Input
              type="url"
              placeholder="https://example.com/webhook"
              value={form().target}
              autocomplete="url"
              spellcheck={false}
              onInput={(value) => {
                change({ target: value });
                setTargetError(undefined);
              }}
            />
          </Field>
        </Field.Row>
        <Field label={t().headersLabel} hint={t().headersHint} error={headersError()}>
          <Input
            multiline
            spellcheck={false}
            value={form().headers}
            onInput={(value) => {
              change({ headers: value });
              setHeadersError(undefined);
            }}
          />
        </Field>
        <Field label={t().bodyLabel} hint={form().method === "GET" ? t().bodyHint : undefined}>
          <Input multiline spellcheck={false} value={form().body} onInput={(body) => change({ body })} disabled={form().method === "GET"} />
        </Field>
      </Dialog>
    </ToolsScreen>
  );
}
