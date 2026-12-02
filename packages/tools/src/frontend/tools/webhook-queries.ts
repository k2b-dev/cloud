import { query } from "@k2b/stdlib/solid";
import { type Accessor, createEffect, createMemo, createSignal, on } from "solid-js";
import { apiClient } from "@/api/client";

export type Endpoint = {
  id: string;
  token: string;
  name: string;
  urlPath: string;
  requestCount: number;
  lastRequestAt: string | null;
  createdAt: string;
};

export type WebhookLog = {
  id: string;
  endpointId: string | null;
  direction: "incoming" | "outgoing";
  method: string;
  url: string;
  path: string;
  query: string;
  requestHeaders: Record<string, string>;
  requestBody: string | null;
  requestContentType: string | null;
  responseStatus: number | null;
  responseHeaders: Record<string, string> | null;
  responseBody: string | null;
  durationMs: number | null;
  error: string | null;
  createdAt: string;
};

type WebhookMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type WebhookQuerySource = {
  mode: "receive" | "send";
  endpointId: string | null;
  method: WebhookMethod | null;
  query: string;
  requestId: null;
};

/**
 * A point in time as ISO text. The database hands out dates, and the last request as Postgres text
 * ("2026-11-26 09:42:00.123+00"), which not every browser reads; both renders format the same ISO text.
 */
export const instant = (value: unknown): string => {
  if (value instanceof Date) return value.toISOString();
  const text = String(value)
    .trim()
    .replace(" ", "T")
    .replace(/([+-]\d\d)$/, "$1:00");
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
};

export const normalizeEndpoint = (endpoint: Endpoint): Endpoint => ({
  ...endpoint,
  createdAt: instant(endpoint.createdAt),
  lastRequestAt: endpoint.lastRequestAt === null ? null : instant(endpoint.lastRequestAt),
});

export const normalizeLog = (log: WebhookLog): WebhookLog => ({ ...log, createdAt: instant(log.createdAt) });

export const assertOk = async (response: Pick<Response, "json" | "ok" | "status">): Promise<void> => {
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const message =
      body && typeof body === "object" && "message" in body && typeof body.message === "string" ? body.message : `HTTP ${response.status}`;
    throw new Error(message);
  }
};

const buildLogQuery = (state: WebhookQuerySource) => {
  const result: { endpointId?: string; method?: WebhookMethod; q?: string } = {};
  if (state.endpointId && state.mode === "receive") result.endpointId = state.endpointId;
  if (state.method) result.method = state.method;
  const q = state.query.trim();
  if (q) result.q = q;
  return result;
};

const sameWebhookSource = (left: WebhookQuerySource, right: WebhookQuerySource) =>
  left.mode === right.mode &&
  left.endpointId === right.endpointId &&
  left.method === right.method &&
  left.query === right.query &&
  left.requestId === right.requestId;

type Read = { error: Accessor<Error | null>; loading: Accessor<boolean>; refreshing: Accessor<boolean>; refresh: () => Promise<void> };

/** What a read shows: its data, the one reason it has none, or a strip beside data that could not be refreshed. */
const readState = (read: Read, shown: Accessor<unknown>, asked: Accessor<boolean>, ask: () => void) => {
  const has = () => shown() !== undefined;
  const busy = () => read.loading() || read.refreshing();
  const failedRead = createMemo<boolean>((failed) => Boolean(read.error()) || (read.refreshing() && failed), false);
  const [reloading, setReloading] = createSignal(false);
  const refresh = () => read.refresh().catch(() => undefined);
  /** Reads once more and keeps what is shown; after a failed server read it is the first read. */
  const retry = async () => {
    if (asked()) await refresh();
    else ask();
  };
  return {
    busy,
    /** Nothing was ever read for this address: `Failed` stands in the data's place. */
    neverLoaded: () => !has() && (!asked() || (Boolean(read.error()) && !busy())),
    /** The data of this address stays, but its last read failed: a strip says so until a read works. */
    refreshFailed: () => has() && failedRead(),
    /** The result on its way is not on screen: placeholders hold the rows' place. */
    waiting: () => reloading() || (!has() && asked() && (busy() || !read.error())),
    retry,
    /** The person asked to see the list anew: the rows give way to placeholders until it is there. */
    reload: async () => {
      if (!asked()) return ask();
      setReloading(true);
      await refresh();
      setReloading(false);
    },
  };
};

/**
 * The endpoints and the requests of the current address. `initial` is what the server loaded for the first address,
 * so the first picture has its rows and nothing loads again until the address changes. Without it the server's read
 * failed: nothing is read until the person tries again or changes the address.
 */
export const createWebhookQueries = (
  source: Accessor<WebhookQuerySource>,
  initial?: { source: WebhookQuerySource; endpoints: Endpoint[]; logs: WebhookLog[] },
) => {
  const [asked, setAsked] = createSignal(initial !== undefined);
  createEffect(on(source, () => setAsked(true), { defer: true }));
  const endpoints = query.create({
    source: () => "endpoints",
    enabled: asked,
    initial: initial && { source: "endpoints", data: initial.endpoints },
    load: async (_source, { abortSignal }) => {
      const response = await apiClient.webhooks.endpoints.$get({}, { init: { signal: abortSignal } });
      await assertOk(response);
      return ((await response.json()) as { items: Endpoint[] }).items.map(normalizeEndpoint);
    },
  });
  const logs = query.create({
    source,
    enabled: asked,
    isSameSource: sameWebhookSource,
    initial: initial && { source: initial.source, data: { source: initial.source, items: initial.logs } },
    load: async (state, { abortSignal }) => {
      const logQuery = buildLogQuery(state);
      const response =
        state.mode === "receive"
          ? await apiClient.webhooks["incoming-logs"].$get({ query: logQuery }, { init: { signal: abortSignal } })
          : await apiClient.webhooks["outgoing-logs"].$get({ query: logQuery }, { init: { signal: abortSignal } });
      await assertOk(response);
      return { source: state, items: ((await response.json()) as { items: WebhookLog[] }).items.map(normalizeLog) };
    },
  });
  const currentLogs = () => {
    const loaded = logs.data();
    return loaded && sameWebhookSource(loaded.source, source()) ? loaded.items : undefined;
  };
  const ask = () => setAsked(true);
  /** After a change the person made: what is shown must be read again, also after a failed server read. */
  const invalidating = (invalidate: () => Promise<void>) => () => {
    ask();
    return invalidate();
  };
  return {
    endpoints: {
      ...endpoints,
      invalidate: invalidating(() => endpoints.invalidate()),
      state: readState(endpoints, endpoints.data, asked, ask),
    },
    logs: {
      ...logs,
      data: currentLogs,
      invalidate: invalidating(() => logs.invalidate()),
      state: readState(logs, currentLogs, asked, ask),
    },
  };
};
