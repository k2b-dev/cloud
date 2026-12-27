import type { PulseSource } from "../../contracts";
import { PULSE_NOT_CONFIGURED } from "../../store/gate";
import { answeredInTime, jsonFetch, messageFromBody } from "../http";
import { formatIngestCounts, normalizeEndpointInput, parseScrapeInterval } from "./source-helpers";
import type { CreateSourceInput } from "./types";

type IngestCounts = {
  events: number;
  metrics: number;
  states: number;
};

type SourceCreateRequest =
  | {
      bearerToken: string | null;
      endpointUrl: string;
      kind: "metrics";
      name: string;
      scrapeIntervalSeconds: number;
      metricFilters?: string[];
    }
  | {
      kind: "http_ingest";
      name: string;
      expectEverySeconds?: number | null;
      expectDailyBy?: string | null;
    };

export const sourceCreateRequest = (input: CreateSourceInput): SourceCreateRequest => {
  const name = input.name.trim() || (input.kind === "http_ingest" ? "Telemetry push" : "Metrics endpoint");
  if (input.kind === "metrics") {
    return {
      kind: "metrics",
      name,
      endpointUrl: normalizeEndpointInput(String(input.endpointUrl ?? "").trim()),
      bearerToken: input.bearerToken?.trim() || null,
      metricFilters: input.metricFilters,
      scrapeIntervalSeconds: parseScrapeInterval(String(input.scrapeIntervalSeconds ?? 60)),
    };
  }
  return {
    kind: input.kind,
    name,
    ...(input.expectEverySeconds !== undefined ? { expectEverySeconds: input.expectEverySeconds } : {}),
    ...(input.expectDailyBy !== undefined ? { expectDailyBy: input.expectDailyBy } : {}),
  };
};

export const sourceCreateValidationError = (input: CreateSourceInput): string | null => {
  if (input.kind !== "metrics") return null;
  return String(input.endpointUrl ?? "").trim() ? null : "Endpoint URL is required";
};

export const sourceCreatedMessage = (kind: CreateSourceInput["kind"]): string =>
  `${kind === "http_ingest" ? "HTTP ingest" : "Metrics"} source created`;

export const sourceInitialScrapeSuccessMessage = (counts: IngestCounts): string =>
  `Metrics source added and scraped: ${formatIngestCounts(counts)}`;

export const sourceInitialScrapeFailureMessage = (error: unknown): string =>
  error instanceof Error ? `Source added, initial scrape failed: ${error.message}` : "Source added, initial scrape failed";

/** Creating a source failed: the server refused it with a status and perhaps a code, or its answer was lost. */
export class SourceCreateError extends Error {
  constructor(
    readonly kind: "rejected" | "uncertain",
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** Saving a source's edit failed: someone changed it meanwhile, the answer was lost, or the server refused it. */
export class SourceEditError extends Error {
  constructor(
    readonly kind: "conflict" | "uncertain" | "rejected",
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/**
 * The answers with 503 that come before Pulse takes a request: in maintenance and without its store. An app that goes
 * away (`app_unavailable`) may have taken it.
 */
const NOT_TAKEN = ["maintenance", PULSE_NOT_CONFIGURED.code];

/** Whether an answer leaves open if the write happened: a failure on the way, but no refusal before it. */
export const answerLost = (status: number, code: string | undefined): boolean =>
  (status >= 500 || status === 408) && !(status === 503 && code !== undefined && NOT_TAKEN.includes(code));

/** The code of a refused request, such as `FORBIDDEN`. */
export const codeFromBody = (body: unknown): string | undefined =>
  body && typeof body === "object" && "code" in body && typeof body.code === "string" ? body.code : undefined;

export const createPulseSource = (baseId: string, input: CreateSourceInput, signal?: AbortSignal): Promise<PulseSource> =>
  answeredInTime(signal, (signal) =>
    jsonFetch<PulseSource>(
      `/api/pulse/bases/${baseId}/sources`,
      {
        method: "POST",
        body: JSON.stringify(sourceCreateRequest(input)),
        signal,
      },
      "REQUEST_FAILED",
      (status, body) => {
        const code = codeFromBody(body);
        return new SourceCreateError(
          answerLost(status, code) ? "uncertain" : "rejected",
          messageFromBody(body, "REQUEST_FAILED"),
          status,
          code,
        );
      },
    ),
  );

export const scrapePulseSourceOnce = (baseId: string, sourceId: string, signal?: AbortSignal): Promise<IngestCounts> =>
  answeredInTime(signal, (signal) =>
    jsonFetch<IngestCounts>(`/api/pulse/bases/${baseId}/sources/${sourceId}/scrape`, {
      method: "POST",
      body: "{}",
      signal,
    }),
  );
