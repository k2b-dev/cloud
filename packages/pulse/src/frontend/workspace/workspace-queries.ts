import type { ResourceApiKey } from "@k2b/cloud/access/ui";
import { query } from "@k2b/stdlib/solid";
import { type Accessor, createMemo, createSignal } from "solid-js";
import {
  type FetchMinute,
  type PulseBase,
  type PulseSource,
  type PulseSourceScrape,
  SOURCE_HOURS_MAX_SOURCES,
  type SourceAlert,
  type SourceEvent,
  type SourceFigures,
} from "../../contracts";
import { jsonFetch, messageFromBody } from "../http";
import { SOURCES_PAGE } from "./source-page";
import type { PulseWorkspaceProps } from "./types";

/** The open base is gone for this person: deleted, or their access ended. */
export class BaseGone extends Error {}
const baseError = (status: number, body: unknown) =>
  [401, 403, 404].includes(status) ? new BaseGone() : new Error(messageFromBody(body, "Request failed"));

type SourceDetail = {
  baseId: string;
  sourceId: string;
  scrapes: PulseSourceScrape[];
  apiKeys: ResourceApiKey[];
  /** A metrics source's last hour per minute; push sources have none. */
  minutes: FetchMinute[];
  /** The alert rules that concern the source. */
  alerts: SourceAlert[];
  /** What happened to the source, newest first. */
  history: SourceEvent[];
};

export const createPulseWorkspaceQueries = (
  props: PulseWorkspaceProps & { initialSearch?: string },
  selectedSourceId: Accessor<string>,
  loadSources?: Accessor<boolean>,
  /** The words the source list is searched for on the server; settled, not every keystroke. */
  search?: Accessor<string>,
  /** Where the shown page of the source list starts. */
  offset?: Accessor<number>,
) => {
  const baseId = props.initialBaseId;
  // the open base alone: its store state and time zone; the sidebar's bases come once with the page
  const base = query.create({
    source: () => baseId,
    initial: props.initialQueryCoverage.base ? { source: baseId, data: props.initialBase } : undefined,
    load: (id, { abortSignal }) => jsonFetch<PulseBase>(`/api/pulse/bases/${id}`, { signal: abortSignal }, undefined, baseError),
  });
  // Keep the search and starting offset together. Only the server knows which names match.
  const pageSource = () => ({ baseId, q: (search?.() ?? "").trim(), offset: offset?.() ?? 0 });
  type SourcePage = { offset: number; items: PulseSource[]; limit: number };
  const initialOffset = props.initialRouteState.offset ?? 0;
  const [appending, setAppending] = createSignal(false);
  const baseData = query.createInfinite<ReturnType<typeof pageSource>, SourcePage, number>({
    enabled: () => loadSources?.() ?? props.initialRouteState.view === "sources",
    source: pageSource,
    isSameSource: (left, right) => left.baseId === right.baseId && left.q === right.q && left.offset === right.offset,
    initial: props.initialQueryCoverage.baseData
      ? {
          source: { baseId, q: (props.initialSearch ?? "").trim(), offset: initialOffset },
          pages: [{ items: props.initialSources, offset: initialOffset, limit: SOURCES_PAGE }],
        }
      : undefined,
    loadPage: async (page, { cursor = page.offset, abortSignal, cause }) => {
      setAppending(cause.type === "load-more");
      // Keep the first read small. Load later batches up to the hourly chart limit, so a refresh
      // does not issue a separate request for every 30 rows the user has scrolled past.
      const limit = cursor === page.offset ? SOURCES_PAGE : SOURCE_HOURS_MAX_SOURCES;
      const params = new URLSearchParams({ limit: String(limit), offset: String(cursor) });
      if (page.q) params.set("q", page.q);
      const items = await jsonFetch<PulseSource[]>(
        `/api/pulse/bases/${page.baseId}/sources?${params}`,
        { signal: abortSignal },
        undefined,
        baseError,
      );
      return { items, offset: cursor, limit };
    },
    getNextCursor: (page) => (page.items.length === page.limit ? page.offset + page.items.length : null),
  });
  const directory = createMemo(() => {
    const rows = new Map<string, PulseSource>();
    const offsets = new Map<string, number>();
    for (const page of baseData.pages()) {
      for (const [index, source] of page.items.entries()) {
        rows.set(source.id, source);
        // Detail links must open the smaller server page that actually contains the selected source.
        offsets.set(source.id, page.offset + Math.floor(index / SOURCES_PAGE) * SOURCES_PAGE);
      }
    }
    return { items: [...rows.values()], offsets };
  });
  const figures = query.create({
    enabled: () => loadSources?.() ?? props.initialRouteState.view === "sources",
    source: () => baseId,
    initial: props.initialFigures ? { source: baseId, data: props.initialFigures } : undefined,
    load: (id, { abortSignal }) =>
      jsonFetch<SourceFigures>(`/api/pulse/bases/${id}/sources/figures`, { signal: abortSignal }, undefined, baseError),
  });
  // the open source when it stands on another page than the shown one (opened from a link), as the server read it
  const openAlone = (id: string) => (props.initialOpenSource?.id === id ? props.initialOpenSource : undefined);
  const source = createMemo(() => ({
    baseId,
    sourceId: selectedSourceId(),
    kind: (directory().items.find((item) => item.id === selectedSourceId()) ?? openAlone(selectedSourceId()))?.kind,
  }));
  const initialId = props.initialRouteState.sourceId;
  const sourceDetail = query.create({
    source,
    initial:
      initialId && props.initialQueryCoverage.sourceDetail
        ? {
            source: {
              baseId,
              sourceId: initialId,
              kind: (props.initialSources.find((item) => item.id === initialId) ?? openAlone(initialId))?.kind,
            },
            data: {
              baseId,
              sourceId: initialId,
              scrapes: props.initialSourceScrapes[initialId] ?? [],
              apiKeys: props.initialSourceApiKeys[initialId] ?? [],
              minutes: props.initialSourceMinutes?.[initialId] ?? [],
              alerts: props.initialSourceAlerts?.[initialId] ?? [],
              history: props.initialSourceHistory?.[initialId] ?? [],
            },
          }
        : undefined,
    enabled: () => Boolean(selectedSourceId()),
    isSameSource: (a, b) => a.baseId === b.baseId && a.sourceId === b.sourceId && a.kind === b.kind,
    load: async ({ baseId, sourceId, kind }, { abortSignal }): Promise<SourceDetail> => {
      const path = `/api/pulse/bases/${baseId}/sources/${sourceId}`;
      const [scrapes, apiKeys, minutes, alerts, history] = await Promise.all([
        jsonFetch<PulseSourceScrape[]>(`${path}/scrapes`, { signal: abortSignal }),
        kind === "http_ingest" ? jsonFetch<ResourceApiKey[]>(`${path}/api-keys`, { signal: abortSignal }) : Promise.resolve([]),
        kind === "metrics" ? jsonFetch<FetchMinute[]>(`${path}/minutes`, { signal: abortSignal }) : Promise.resolve([]),
        jsonFetch<SourceAlert[]>(`${path}/alerts`, { signal: abortSignal }),
        jsonFetch<SourceEvent[]>(`${path}/history`, { signal: abortSignal }),
      ]);
      return { baseId, sourceId, scrapes, apiKeys, minutes, alerts, history };
    },
  });
  const currentDetail = () => {
    const detail = sourceDetail.data();
    return detail?.baseId === baseId && detail.sourceId === selectedSourceId() ? detail : undefined;
  };
  return { base, baseData, directory, appending, figures, sourceDetail, currentDetail };
};
