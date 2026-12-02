import { listenPopState } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Band,
  Bar,
  Button,
  Cells,
  Dialog,
  Empty,
  Failed,
  Field,
  FilterBar,
  HeadSearch,
  Inline,
  Input,
  List,
  Loading,
  Menu,
  type MenuEntry,
  Notice,
  type OnNavigate,
  Pane,
  Row,
  Section,
  Select,
  Tabs,
  Text,
  useToast,
} from "@k2b/ui/v2";
import type { ListQueryStateOf } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { WEBHOOK_LOG_LIMIT } from "@/api/webhook-limit";
import ToolsScreen from "../ToolsScreen";
import { endpointMarkOf } from "../tools-colors";
import { type WebhookMessages, webhookMessages } from "./webhook-messages";
import type { WebhookTesterData } from "./webhook-page-data";
import { assertOk, createWebhookQueries, type Endpoint, type WebhookLog, type WebhookQuerySource } from "./webhook-queries";
import { METHODS, type Method, receivedQuery, sentQuery } from "./webhook-query";
import { hostOf, RequestPane, RequestTable, rowTimeReader, timeReader } from "./webhook-request";

const BASE = "/tools/webhooks";
const DETAIL_WIDTH = 400;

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
  const when = createMemo(() => timeReader(locale(), data.timeZone, data.now, t()));
  const rowWhen = createMemo(() => rowTimeReader(locale(), data.timeZone, data.now));
  const [request, setRequest] = createSignal(new URLSearchParams(data.address).get("request"));
  const toast = useToast();
  onMount(() => onCleanup(listenPopState(({ url }) => setRequest(url.searchParams.get("request")))));
  /** Opens (or with `null` closes) a request in place: one history entry, the list keeps its rows and scroll. */
  const show =
    (id: string | null): OnNavigate =>
    (navigation) => {
      history.pushState(history.state, "", navigation.href);
      setRequest(id);
    };
  const copy = (text: string) =>
    void navigator.clipboard.writeText(text).then(
      () => toast(t().copied, { status: "ok" }),
      () => toast(t().copyFailed, { status: "bad" }),
    );
  return { t, locale, when, rowWhen, request, setRequest, show, copy, toast };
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

/** The search of the head (its symbol, "/" and its words): Enter applies it to the address, Escape clears it. */
const SearchInput = (props: { t: WebhookMessages; value: string; onSearch: (text: string) => void }) => (
  <HeadSearch
    label={props.t.searchLabel}
    placeholder={props.t.searchPlaceholder}
    value={props.value}
    onKeyDown={(event) => {
      if (event.isComposing) return;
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
 * Send: a request to any public address, then what was sent. Both lists filter by the address (FilterBar), open a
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
        <Empty icon="user" text={t().needsPerson} />
      </Pane>
    </ToolsScreen>
  );
}

function Received(props: { data: WebhookTesterData }) {
  const { t, locale, when, rowWhen, request, setRequest, show, copy, toast } = useTester(props.data);
  const declared = (endpoints: readonly Endpoint[]) => receivedQuery(t(), endpoints);
  const [state, setState] = createSignal<ListQueryStateOf<ReturnType<typeof receivedQuery>>>(
    declared(props.data.endpoints).parse(props.data.address).state,
  );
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
  const endpoints = () => queries.endpoints.data() ?? [];
  const query = createMemo(() => declared(endpoints()));
  const logs = () => queries.logs.data() ?? [];
  const failed = queries.logs.state.neverLoaded;
  // endpoints that could not be read are not "none yet": the section says it failed and offers to read again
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
    history.pushState(history.state, "", addressOf("receive", query().serialize(next), null));
    setRequest(null);
    setState(next);
  };
  const filterTo = (endpoint: Endpoint) => query().set(state(), "endpoint", endpoint.id);
  /** A press on an endpoint shows its requests (as v1 did): the filter goes into the address, in place. */
  const applyFilter =
    (next: ListQueryStateOf<ReturnType<typeof receivedQuery>>): OnNavigate =>
    (navigation) => {
      history.pushState(history.state, "", navigation.href);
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
    // a filter on the deleted endpoint ends with it
    if (state().filters.endpoint === endpoint.id) {
      const next = query().clear(state(), "endpoint");
      history.replaceState(history.state, "", addressOf("receive", query().serialize(next), request()));
      setState(next);
    }
    toast(t().endpointDeleted, { status: "ok" });
    await Promise.all([queries.endpoints.invalidate(), queries.logs.invalidate()]).catch(() => undefined);
  };
  const deeds = (endpoint: Endpoint): MenuEntry[] => {
    const filtered = filterTo(endpoint);
    return [
      { label: t().copyUrl, icon: "copy", onClick: () => copy(urlOf(endpoint)) },
      ...(filtered ? [{ label: t().showRequests, icon: "filter", href: addressOf("receive", query().serialize(filtered), null) }] : []),
      { label: t().deleteEndpoint({ name: endpoint.name }), icon: "trash", danger: true, onClick: () => void deleteEndpoint(endpoint) },
    ];
  };
  const openLog = () => {
    const id = request();
    return id ? logs().find((log) => log.id === id) : undefined;
  };

  return (
    <ToolsScreen
      tool="webhooks"
      // what was not read has no figure
      views={views(t(), "receive", {
        received: queries.endpoints.data() && receivedCount(endpoints()),
        sent: props.data.failed ? undefined : props.data.sentCount,
      })}
      detail={open() ? DETAIL_WIDTH : undefined}
      primary={{ label: t().newEndpoint, icon: "plus", onClick: openCreate }}
      end={
        <>
          <SearchInput t={t()} value={state().search ?? ""} onSearch={search} />
          <Button variant="primary" floats icon="plus" onClick={openCreate}>
            {t().newEndpoint}
          </Button>
        </>
      }
    >
      <Pane.Split>
        <Pane
          label={t().requests}
          scrollKey="tools-webhooks"
          status={
            <>
              <FilterBar
                query={query()}
                state={state()}
                onChange={setState}
                icons={{ endpoint: "webhook", method: "code" }}
                results={queries.logs.data() ? countOf(t(), logs().length) : undefined}
              />
              <RequestStatus
                t={t()}
                logs={logs()}
                unknown={!queries.logs.data()}
                direction="incoming"
                when={when()}
                endpointOf={queries.endpoints.data() ? endpointName : undefined}
                reload={queries.logs.state.reload}
              />
            </>
          }
        >
          <RefreshFailed
            t={t()}
            when={queries.logs.state.refreshFailed() || queries.endpoints.state.refreshFailed()}
            onRetry={retryFailed}
          />
          {/* with a request open the list is only the requests: the request beside it says where it came from */}
          <Show when={!open()}>
            <Show
              when={!endpointsFailed() && endpoints().length >= 2 && endpoints().length <= 4}
              fallback={
                <Section title={t().endpoints} count={endpointsFailed() ? undefined : endpoints().length}>
                  <Show
                    when={!endpointsFailed()}
                    fallback={
                      // when the requests failed too, one statement and one way to try again stand for both
                      <Failed text={failed() ? t().bothLoadFailed : t().endpointsLoadFailed} onRetry={retryFailed} />
                    }
                  >
                    <Show when={!queries.endpoints.state.waiting()} fallback={<Loading rows={3} lines={2} lead="mark" />}>
                      <Show
                        when={endpoints().length > 0}
                        fallback={
                          <Empty
                            icon="webhook"
                            text={t().noEndpoints}
                            action={{ label: t().newEndpoint, icon: "plus", onClick: openCreate }}
                          />
                        }
                      >
                        <List label={t().endpoints}>
                          <For each={endpoints()}>
                            {(endpoint) => (
                              <Menu.Context items={deeds(endpoint)}>
                                <Row
                                  mark={endpointMarkOf(endpoint.name)}
                                  lines={[endpoint.name, shortUrlOf(endpoint)]}
                                  meta={t().requestCount({ count: endpoint.requestCount })}
                                  time={
                                    endpoint.lastRequestAt ? t().lastRequest({ time: when()(endpoint.lastRequestAt) }) : t().noRequestYet
                                  }
                                  current={state().filters.endpoint === endpoint.id}
                                  href={filterTo(endpoint) ? addressOf("receive", query().serialize(filterTo(endpoint)!), null) : undefined}
                                  onNavigate={filterTo(endpoint) ? applyFilter(filterTo(endpoint)!) : undefined}
                                  end={
                                    <>
                                      <Button variant="ghost" icon="copy" label={t().copyUrl} onClick={() => copy(urlOf(endpoint))} />
                                      <Menu label={t().endpointActions({ name: endpoint.name })} items={deeds(endpoint)} />
                                    </>
                                  }
                                />
                              </Menu.Context>
                            )}
                          </For>
                        </List>
                      </Show>
                    </Show>
                  </Show>
                </Section>
              }
            >
              {/* k2b-ui gap: Tiles have no copy or menu of their own; the strip is drawn with Cells, at most four */}
              <Cells>
                <For each={endpoints()}>
                  {(endpoint) => (
                    <Cells.Cell
                      icon={endpointMarkOf(endpoint.name).icon}
                      color={endpointMarkOf(endpoint.name).color}
                      label={endpoint.name}
                      href={filterTo(endpoint) ? addressOf("receive", query().serialize(filterTo(endpoint)!), null) : undefined}
                      // the token and the endpoint's "…" (copy first) beside it on one line.
                      // k2b-ui gap: text in an Inline does not give way, and an app may not add a width rule, so the
                      // copy cannot stand beside the path only where there is room; it is the first deed of the "…"
                      value={
                        <Inline>
                          <Text type="meta" mono>
                            {endpoint.token}
                          </Text>
                          <Menu label={t().endpointActions({ name: endpoint.name })} items={deeds(endpoint)} />
                        </Inline>
                      }
                      meta={`${t().requestCount({ count: endpoint.requestCount })} · ${
                        endpoint.lastRequestAt ? t().lastRequest({ time: when()(endpoint.lastRequestAt) }) : t().noRequestYet
                      }`}
                    />
                  )}
                </For>
              </Cells>
            </Show>
          </Show>
          <Show
            when={!failed()}
            fallback={
              <Show when={!endpointsFailed()}>
                <Failed text={t().loadFailed} onRetry={() => void queries.logs.state.retry()} />
              </Show>
            }
          >
            <RequestTable
              locale={locale()}
              label={t().requests}
              rows={logs()}
              waiting={waiting()}
              current={request()}
              t={t()}
              when={when()}
              rowWhen={rowWhen()}
              href={href}
              onOpen={(id) => show(id)}
              endpointOf={endpointName}
              markOf={endpointMark}
              empty={
                state().search || state().filters.endpoint || state().filters.method
                  ? { icon: "filter-off", text: t().noMatches, action: { label: t().resetFilters, icon: "filter-off", href: BASE } }
                  : { icon: "inbox", text: t().emptyIncoming }
              }
            />
          </Show>
          <Band>
            <Text type="meta" muted>
              {t().dataNotice}
            </Text>
          </Band>
        </Pane>
        <Show when={open()}>
          <RequestPane
            log={openLog()}
            waiting={queries.logs.state.waiting()}
            notice={queries.endpoints.data() ? undefined : { text: t().endpointsLoadFailed, onRetry: retryFailed }}
            t={t()}
            locale={locale()}
            mark={endpointMark(openLog())}
            when={when()}
            listLabel={t().requests}
            closeHref={href(null)}
            onClose={show(null)}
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
              if (event.key === "Enter" && !event.isComposing) void submitCreate();
            }}
          />
        </Field>
      </Dialog>
    </ToolsScreen>
  );
}

/** How many placeholder rows stand while a result is on its way: as many as stood there. An empty list stays empty. */
const createWaiting = (logs: ReturnType<typeof createWebhookQueries>["logs"]) => {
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

/**
 * The one statement of the list, under the head: when the last request came in (and from where), or how many answers
 * failed; the count is a quiet fact (the newest 100 when the list is full); refreshing is a mark beside it.
 */
const RequestStatus = (props: {
  t: WebhookMessages;
  logs: WebhookLog[];
  /** No requests are known for this address (a failed read, or one on its way): the line says no figure. */
  unknown: boolean;
  direction: "incoming" | "outgoing";
  when: (value: string) => string;
  endpointOf?: (log: WebhookLog) => string;
  reload: ReturnType<typeof createWebhookQueries>["logs"]["state"]["reload"];
}) => {
  const errors = () => props.logs.filter((log) => log.error || (log.responseStatus ?? 0) >= 400).length;
  const newest = () => props.logs[0];
  const lead = () => {
    const last = newest();
    if (props.unknown) return props.t.requests;
    if (!last) return props.direction === "incoming" ? props.t.nothingArrived : props.t.nothingSent;
    if (props.direction === "outgoing")
      return errors() > 0 ? props.t.answersFailed({ count: errors(), total: props.logs.length }) : props.t.answersOk;
    return props.t.lastArrived({ time: props.when(last.createdAt) });
  };
  const facts = (): { value?: string; after?: string }[] => {
    const last = newest();
    if (props.unknown || !last) return [];
    const count = { value: countOf(props.t, props.logs.length) };
    if (props.direction === "outgoing") return [{ after: props.t.sentTo({ time: props.when(last.createdAt), host: hostOf(last) }) }, count];
    // without the endpoints nothing is known about where it came in
    return props.endpointOf ? [{ after: props.t.arrivedFrom({ name: props.endpointOf(last) }) }, count] : [count];
  };
  return (
    <Bar
      start={
        <Inline>
          <Text type="meta" weight="strong">
            {lead()}
          </Text>
          <For each={facts()}>
            {(fact) => (
              <Text type="meta" muted={fact.value === undefined}>
                {fact.value ?? fact.after}
              </Text>
            )}
          </For>
        </Inline>
      }
      end={
        // a failed refresh is said by the strip above the list
        <Button variant="ghost" icon="refresh" mutation={props.reload} failed={false} action={() => void props.reload.mutate()}>
          {props.t.refresh}
        </Button>
      }
    />
  );
};

function Sent(props: { data: WebhookTesterData }) {
  const { t, locale, when, rowWhen, request, setRequest, show, toast } = useTester(props.data);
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
    history.pushState(history.state, "", addressOf("send", query().serialize(next), null));
    setRequest(null);
    setState(next);
  };

  const [target, setTarget] = createSignal("");
  const [method, setMethod] = createSignal<Method>("POST");
  const [headers, setHeaders] = createSignal('{\n  "content-type": "application/json"\n}');
  const [body, setBody] = createSignal('{\n  "hello": "world"\n}');
  const [headersError, setHeadersError] = createSignal<string>();
  const [targetError, setTargetError] = createSignal<string>();
  const [sendError, setSendError] = createSignal<string>();
  // the form keeps what was typed between two sends, so a request is easy to send again with a change
  const [composing, setComposing] = createSignal(false);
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
    const text = headers().trim();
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
    if (!target().trim()) return setTargetError(t().enterTarget);
    const parsed = parseHeaders();
    if (!parsed) return;
    const startedAt = location.href;
    const outcome = await send.mutate({ url: target().trim(), method: method(), headers: parsed, body: method() === "GET" ? "" : body() });
    // the reason (a blocked or unreachable target) stands in the dialog, where the request can be changed
    if (outcome === "error") return setSendError(send.error()?.message || t().requestFailed);
    if (outcome !== "success") return;
    const log = send.data()!;
    setComposing(false);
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
    history.pushState(history.state, "", href(log.id));
    setRequest(log.id);
  };
  const openLog = () => {
    const id = request();
    return id ? logs().find((log) => log.id === id) : undefined;
  };

  return (
    <ToolsScreen
      tool="webhooks"
      // what was not read has no figure
      views={views(t(), "send", {
        received: queries.endpoints.data() && receivedCount(queries.endpoints.data() ?? []),
        sent: props.data.failed ? undefined : props.data.sentCount + sentHere(),
      })}
      detail={open() ? DETAIL_WIDTH : undefined}
      primary={{ label: t().sendRequestTitle, icon: "send", onClick: () => setComposing(true) }}
      end={
        <>
          <SearchInput t={t()} value={state().search ?? ""} onSearch={search} />
          <Button variant="primary" floats icon="send" onClick={() => setComposing(true)}>
            {t().sendRequestTitle}
          </Button>
        </>
      }
    >
      <Pane.Split>
        <Pane
          label={t().requests}
          scrollKey="tools-webhooks-sent"
          status={
            <>
              <FilterBar
                query={query()}
                state={state()}
                onChange={setState}
                icons={{ method: "code" }}
                results={queries.logs.data() ? countOf(t(), logs().length) : undefined}
              />
              <RequestStatus
                t={t()}
                logs={logs()}
                unknown={!queries.logs.data()}
                direction="outgoing"
                when={when()}
                reload={queries.logs.state.reload}
              />
            </>
          }
        >
          <RefreshFailed t={t()} when={queries.logs.state.refreshFailed()} onRetry={() => void queries.logs.state.retry()} />
          <Show when={!failed()} fallback={<Failed text={t().loadFailed} onRetry={() => void queries.logs.state.retry()} />}>
            <RequestTable
              locale={locale()}
              label={t().requests}
              rows={logs()}
              waiting={waiting()}
              current={request()}
              t={t()}
              when={when()}
              rowWhen={rowWhen()}
              href={href}
              onOpen={(id) => show(id)}
              empty={
                state().search || state().filters.method
                  ? {
                      icon: "filter-off",
                      text: t().noMatches,
                      action: { label: t().resetFilters, icon: "filter-off", href: `${BASE}?mode=send` },
                    }
                  : { icon: "send", text: t().emptyOutgoing }
              }
            />
          </Show>
          <Band>
            <Text type="meta" muted>
              {t().dataNotice}
            </Text>
          </Band>
        </Pane>
        <Show when={open()}>
          <RequestPane
            log={openLog()}
            waiting={queries.logs.state.waiting()}
            t={t()}
            locale={locale()}
            when={when()}
            listLabel={t().requests}
            closeHref={href(null)}
            onClose={show(null)}
          />
        </Show>
      </Pane.Split>
      <Dialog
        title={t().sendRequestTitle}
        open={composing()}
        onOpenChange={setComposing}
        foot={
          <>
            <Button onClick={() => setComposing(false)}>{t().cancel}</Button>
            <Button variant="primary" icon="send" mutation={send} failed={false} action={() => void submit()}>
              {t().send}
            </Button>
          </>
        }
      >
        <Text>{t().sendRequestSubtitle}</Text>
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
              value={method()}
              onChange={(value) => setMethod(METHODS.find((item) => item === value) ?? "POST")}
            />
          </Field>
          <Field label={t().targetUrlLabel} error={targetError()} required>
            <Input
              type="url"
              placeholder="https://example.com/webhook"
              value={target()}
              autocomplete="url"
              spellcheck={false}
              onInput={(value) => {
                setTarget(value);
                setTargetError(undefined);
              }}
            />
          </Field>
        </Field.Row>
        <Field label={t().headersLabel} hint={t().headersHint} error={headersError()}>
          <Input
            multiline
            spellcheck={false}
            value={headers()}
            onInput={(value) => {
              setHeaders(value);
              setHeadersError(undefined);
            }}
          />
        </Field>
        <Field label={t().bodyLabel} hint={method() === "GET" ? t().bodyHint : undefined}>
          <Input multiline spellcheck={false} value={body()} onInput={setBody} disabled={method() === "GET"} />
        </Field>
      </Dialog>
    </ToolsScreen>
  );
}
