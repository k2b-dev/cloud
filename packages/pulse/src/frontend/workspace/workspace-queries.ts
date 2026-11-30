import type { ResourceApiKey } from "@k2b/cloud/access/ui";
import { query } from "@k2b/stdlib/solid";
import { type Accessor, createMemo } from "solid-js";
import type { FetchMinute, PulseBase, PulseSource, PulseSourceScrape, SourceAlert, SourceEvent, SourceFigures } from "../../contracts";
import { jsonFetch, messageFromBody } from "../http";
import { SOURCES_PAGE } from "./source-page";
import type { PulseWorkspaceProps } from "./types";

/** The open base is gone for this person: deleted, or their access ended. */
export class BaseGone extends Error {}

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
    load: (id, { abortSignal }) =>
      jsonFetch<PulseBase>(`/api/pulse/bases/${id}`, { signal: abortSignal }, undefined, (status, body) =>
        status === 403 || status === 404 ? new BaseGone() : new Error(messageFromBody(body, "Request failed")),
      ),
  });
  // One page of sources, searched on the server; the next page replaces it, so the list never holds more than
  // SOURCES_PAGE rows. The figures above the list cover all sources, so the list never needs all of them.
  const pageSource = () => ({ baseId, q: (search?.() ?? "").trim(), offset: offset?.() ?? 0 });
  const baseData = query.create({
    enabled: () => loadSources?.() ?? props.initialRouteState.view === "sources",
    source: pageSource,
    isSameSource: (left, right) => left.baseId === right.baseId && left.q === right.q && left.offset === right.offset,
    initial: props.initialQueryCoverage.baseData
      ? {
          source: { baseId, q: (props.initialSearch ?? "").trim(), offset: props.initialRouteState.offset ?? 0 },
          data: props.initialSources,
        }
      : undefined,
    load: (page, { abortSignal }) => {
      const query = new URLSearchParams({ limit: String(SOURCES_PAGE), offset: String(page.offset) });
      if (page.q) query.set("q", page.q);
      return jsonFetch<PulseSource[]>(`/api/pulse/bases/${page.baseId}/sources?${query}`, { signal: abortSignal });
    },
  });
  const figures = query.create({
    enabled: () => loadSources?.() ?? props.initialRouteState.view === "sources",
    source: () => baseId,
    initial: props.initialFigures ? { source: baseId, data: props.initialFigures } : undefined,
    load: (id, { abortSignal }) => jsonFetch<SourceFigures>(`/api/pulse/bases/${id}/sources/figures`, { signal: abortSignal }),
  });
  // the open source when it stands on another page than the shown one (opened from a link), as the server read it
  const openAlone = (id: string) => (props.initialOpenSource?.id === id ? props.initialOpenSource : undefined);
  const source = createMemo(() => ({
    baseId,
    sourceId: selectedSourceId(),
    kind: (baseData.data()?.find((item) => item.id === selectedSourceId()) ?? openAlone(selectedSourceId()))?.kind,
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
  return { base, baseData, figures, sourceDetail, currentDetail };
};
