import { PWA_SERVICE_WORKER_PATH, PWA_SHELL_APP_ID } from "@k2b/cloud/contracts";
import { PUBLIC_HOST_HEADER, PUBLIC_SURFACE_PREFIX } from "@k2b/cloud/contracts/app-domains";
import { REQUEST_IDLE_TIMEOUT_MAX_SECONDS, REQUEST_IDLE_TIMEOUT_SECONDS } from "@k2b/cloud/server/request-timeout.ts";
import { publishRequestTelemetry, ROUTE_TEMPLATE_HEADER } from "@k2b/cloud/services";
import { createLoginRedirectUrl } from "@k2b/cloud/shared";
import type { PublicTarget } from "./app-domains";
import type { AppUnavailableReason } from "./availability";
import type { ClientAddress } from "./client-address";
import { compressBody } from "./compression";
import { boundTemplateCardinality, derivePathTemplate } from "./path-template";
import { publicResponseHeaders, stripCloudCookies, stripPublicHeaders } from "./public-protections";
import { isDomainCheckPath, isInternalPath, upstreamUrl } from "./request-boundary";
import type { RouteTable } from "./trie";
import { matchRoute } from "./trie";
import { type RequestFailureCode, requestFailedAnswer, wantsPage } from "./unavailable-answer";
import { fetchUpstream } from "./upstream";

// Leave room for the JavaScript header deadline to answer 504 before Bun's
// coarse client idle timer closes the socket (255 s setting, ~252–256 s).
const CLIENT_WAIT_SECONDS = 255;

// ─── Proxy statistics ────────────────────────────────────────────────────────

export type AppStats = {
  count: number;
  totalMs: number;
  errors: number;
};

/** Per-route hit counter. Bounded to MAX_ROUTE_ENTRIES to prevent unbounded memory growth. */
export type RouteHit = { count: number; errors: number; lastSeen: number };

const MAX_ROUTE_ENTRIES = 500;

export type ProxyStats = {
  totalRequests: number;
  byApp: Map<string, AppStats>;
  byRoute: Map<string, RouteHit>;
  noRouteCount: number;
  startedAt: number;
};

export const createProxyStats = (): ProxyStats => ({
  totalRequests: 0,
  byApp: new Map(),
  byRoute: new Map(),
  noRouteCount: 0,
  startedAt: Date.now(),
});

/** Track a route hit. Evicts oldest entries when over MAX_ROUTE_ENTRIES. */
const trackRoute = (stats: ProxyStats, prefix: string, isError: boolean) => {
  let hit = stats.byRoute.get(prefix);
  const admitted = !!hit;
  if (!hit) {
    // Evict oldest if at capacity
    if (stats.byRoute.size >= MAX_ROUTE_ENTRIES) {
      let oldestKey = "";
      let oldestTime = Infinity;
      for (const [k, v] of stats.byRoute) {
        if (v.lastSeen < oldestTime) {
          oldestTime = v.lastSeen;
          oldestKey = k;
        }
      }
      if (oldestKey) stats.byRoute.delete(oldestKey);
    }
    hit = { count: 0, errors: 0, lastSeen: 0 };
    stats.byRoute.set(prefix, hit);
  }
  // Admission already counted this request; a failure only adds its outcome.
  if (!isError || !admitted) hit.count++;
  hit.lastSeen = Date.now();
  if (isError) hit.errors++;
};

// ─── Error rate limiting (prevent log spam when upstream is down) ────────────

const errorThrottle = new Map<string, number>(); // appId → last log timestamp
const ERROR_LOG_INTERVAL_MS = 5_000; // log at most once per 5s per app

const shouldLogError = (appId: string): boolean => {
  const now = Date.now();
  const last = errorThrottle.get(appId) ?? 0;
  if (now - last < ERROR_LOG_INTERVAL_MS) return false;
  errorThrottle.set(appId, now);
  return true;
};

const SAFE_ERROR_CODE = /^[A-Za-z0-9_]{1,40}$/;

/**
 * Loggable fields of a transport failure. Messages and `err.path` can carry the
 * upstream URL and query, so keep only the error type and an enum-like code
 * (Bun reports every fetch failure as `TypeError`; `ECONNREFUSED` or
 * `ENOTFOUND` tells the operator what failed).
 */
export const transportErrorFields = (err: unknown): { error: string; code?: string } => {
  const error = err instanceof Error ? err.name : "UnknownError";
  const code = err instanceof Error && "code" in err ? err.code : undefined;
  return typeof code === "string" && SAFE_ERROR_CODE.test(code) ? { error, code } : { error };
};

/** Bound the shared, redacted fallback template for requests without an app template. */
const fallbackPathTemplate = (appId: string, pathname: string): string => boundTemplateCardinality(appId, derivePathTemplate(pathname));

// ─── Request proxying ────────────────────────────────────────────────────────

/** How the proxy answers for an app that restarts or cannot be reached; the handler binds it per host. */
export type ProxyAvailability = {
  /** The recently vanished app that owned a longer prefix of the path than the live match, if any. */
  vanishedOwner: (pathname: string, matchedPrefix: string | null) => { appId: string; reason: AppUnavailableReason } | null;
  answer: (req: Request, appId: string, reason?: AppUnavailableReason) => Response;
  isLive: (appId: string) => boolean;
  /** Neither registered nor just gone, once the apps had time to register. */
  isUnknownApp: (appId: string) => boolean;
  requestFailed: (req: Request, appId: string, status: 503 | 504, code: RequestFailureCode) => Response;
  /** Upstream outcome per app, so the status endpoint does not call a crashed app available. */
  upstreamFailed: (appId: string) => void;
  upstreamAnswered: (appId: string) => void;
};

/** Whether a request path lies in the mobile app's scope, segment-wise like the route trie. */
const isPwaPath = (pathname: string): boolean => pathname.split("/").find(Boolean) === "pwa";

/**
 * What Core is asked for instead of a page of an app that does not exist: an address that no app has, so Core draws
 * its "page not found". Nothing of the requested address goes with it.
 */
export const NOT_FOUND_PAGE_PATH = "/_cloud/page-not-found";

/** A browser opens a page below `/app/<id>`, no route matches it, and no app `<id>` is or just was there. */
const isUnknownAppPage = (req: Request, pathname: string, table: RouteTable, availability: ProxyAvailability): boolean => {
  const [namespace, appId] = pathname.split("/").filter(Boolean);
  return (
    namespace === "app" &&
    !!appId &&
    wantsPage(req) &&
    !req.headers.has("Service-Worker") &&
    !matchRoute(table, pathname) &&
    availability.isUnknownApp(appId)
  );
};

export const proxyRequest = async (
  req: Request,
  table: RouteTable,
  stats: ProxyStats,
  log: (msg: string, meta?: Record<string, unknown>) => void,
  client: ClientAddress | null,
  timeout: (req: Request, seconds: number) => void,
  publicTarget?: PublicTarget,
  availability?: ProxyAvailability,
): Promise<Response> => {
  const requested = new URL(req.url);
  if (isInternalPath(requested.pathname, !!publicTarget) && !(publicTarget && isDomainCheckPath(requested.pathname)))
    return new Response("Not found", { status: 404 });
  const start = performance.now();
  stats.totalRequests++;

  const unknownPage = !publicTarget && !!availability && isUnknownAppPage(req, requested.pathname, table, availability);
  const url = unknownPage ? new URL(NOT_FOUND_PAGE_PATH, requested) : requested;
  // Telemetry names what was asked for, not what Core was asked for in its place.
  const publish: typeof publishRequestTelemetry = unknownPage
    ? (event) =>
        publishRequestTelemetry({
          ...event,
          appId: "gateway",
          routePrefix: "(unmatched)",
          pathTemplate: fallbackPathTemplate("gateway", requested.pathname),
          errorKind: "unmatched_route",
        })
    : publishRequestTelemetry;

  const route = publicTarget ? { ...publicTarget, matchedPrefix: "/" } : matchRoute(table, url.pathname);
  // Only Core may draw that page, also when an app claims the address Core is asked for.
  const match = unknownPage && route?.appId !== "core" ? null : route;

  // A path a recently vanished app owned answers as that app, not as a fallback route such as Core's 404.
  const vanished = publicTarget ? null : availability?.vanishedOwner(url.pathname, match?.matchedPrefix ?? null);
  if (unknownPage || vanished || !match) stats.noRouteCount++;
  if (vanished && availability) {
    publish({
      appId: vanished.appId,
      routePrefix: "(unavailable)",
      pathTemplate: fallbackPathTemplate(vanished.appId, url.pathname),
      method: req.method,
      status: 503,
      durationMs: performance.now() - start,
      errorKind: "upstream_unavailable",
    });
    return availability.answer(req, vanished.appId, vanished.reason);
  }

  if (!match) {
    publish({
      appId: "gateway",
      routePrefix: "(unmatched)",
      // The only record of what was actually requested — no app saw it.
      pathTemplate: fallbackPathTemplate("gateway", url.pathname),
      method: req.method,
      status: 502,
      durationMs: performance.now() - start,
      errorKind: "unmatched_route",
    });
    return new Response("Bad Gateway — no app registered for this path", {
      status: 502,
      headers: { "Retry-After": "5" },
    });
  }

  // Only the mobile app shell serves a service worker below /pwa. Any other
  // worker there could take over the shell's scope: a script at a bare part
  // root such as /pwa/<id> may claim /pwa/ without Service-Worker-Allowed.
  if (
    !publicTarget &&
    req.headers.get("Service-Worker") === "script" &&
    isPwaPath(url.pathname) &&
    (match.appId !== PWA_SHELL_APP_ID || url.pathname !== PWA_SERVICE_WORKER_PATH || !!url.search)
  ) {
    return new Response("Forbidden — only the mobile app serves a service worker below /pwa", { status: 403 });
  }

  if (!publicTarget && req.headers.get("Service-Worker") === "script" && !isPwaPath(url.pathname)) {
    // A script at an ancestor or at a bare surface root could control the installation without a widened header.
    // Keep Core's existing push worker; every App-PWA permits only its generated worker at its exact path.
    const generated = table.installables.some(
      ({ appId, declaration }) => match.appId === appId && url.pathname === `${declaration.path}sw.js` && !url.search,
    );
    const pushWorker = match.appId === "core" && url.pathname === "/service-worker.js" && !url.search;
    if (!generated && !pushWorker) return new Response("Forbidden — undeclared service worker", { status: 403 });
  }

  // Track per-app stats
  let appStats = stats.byApp.get(match.appId);
  if (!appStats) {
    appStats = { count: 0, totalMs: 0, errors: 0 };
    stats.byApp.set(match.appId, appStats);
  }
  appStats.count++;
  trackRoute(stats, match.matchedPrefix, false);

  try {
    const targetUrl = upstreamUrl(match.baseUrl, url);
    if (publicTarget) targetUrl.pathname = PUBLIC_SURFACE_PREFIX + url.pathname;

    // Forward the request — fix Host header for upstream
    const fwdHeaders = new Headers(req.headers);
    stripPublicHeaders(fwdHeaders);
    if (publicTarget) {
      stripCloudCookies(fwdHeaders);
      fwdHeaders.set(PUBLIC_HOST_HEADER, publicTarget.authority);
    }
    fwdHeaders.set("Host", targetUrl.host);
    fwdHeaders.set("X-Forwarded-Host", publicTarget?.authority ?? url.host);
    fwdHeaders.set("X-Forwarded-Proto", publicTarget?.scheme ?? url.protocol.replace(":", ""));
    // Apps read the client from these headers; only the gateway may set them.
    fwdHeaders.delete("CF-Connecting-IP");
    fwdHeaders.delete("Forwarded");
    if (client) {
      fwdHeaders.set("X-Forwarded-For", client.forwardedFor);
      fwdHeaders.set("X-Real-IP", client.address);
    } else {
      fwdHeaders.delete("X-Forwarded-For");
      fwdHeaders.delete("X-Real-IP");
    }

    // Bun parses headers before calling fetch, so slow headers keep the default timeout.
    let waitingForHeaders = true;
    const headersAbort = new AbortController();
    let headersTimer: ReturnType<typeof setTimeout> | undefined;
    let uploadTimer: ReturnType<typeof setTimeout> | undefined;
    const raiseTimeout = () => {
      if (!waitingForHeaders || headersTimer !== undefined) return;
      clearTimeout(uploadTimer);
      timeout(req, CLIENT_WAIT_SECONDS);
      // runtime-timer: an absolute header deadline after upload, independent of Bun's coarse native idle timer.
      headersTimer = setTimeout(
        () => headersAbort.abort(new DOMException("Upstream response headers timed out", "TimeoutError")),
        REQUEST_IDLE_TIMEOUT_MAX_SECONDS * 1000,
      );
    };
    const upload = req.body?.getReader();
    // The normal idle limit is for a client that sends nothing although the app wants more. While the app is still busy
    // with the bytes it has, for example because its storage is slow, the client can do nothing and must not be cut off.
    const allowClient = (seconds: number) => {
      if (waitingForHeaders) timeout(req, seconds);
    };
    const body =
      upload &&
      new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            allowClient(REQUEST_IDLE_TIMEOUT_SECONDS);
            const next = await upload.read();
            if (next.done) {
              raiseTimeout();
              controller.close();
              return;
            }
            allowClient(CLIENT_WAIT_SECONDS);
            controller.enqueue(next.value);
          },
          cancel: (reason) => upload.cancel(reason),
        },
        { highWaterMark: 0 },
      );
    // Ask the app to close successful bodyless responses, reducing TIME_WAIT
    // pressure on gateway source ports. Simultaneous closes can still retain it.
    if (!body) fwdHeaders.set("Connection", "close");
    const codeRoute = match.appId === "core" && url.pathname.startsWith("/code/");
    let proxyRes: Response;
    try {
      const init: BunFetchRequestInit & { duplex?: "half" } = {
        method: req.method,
        headers: fwdHeaders,
        body,
        // Headers use headersAbort. Bun pads 240 s to its 300 s minute wheel;
        // keep that coarse timer only as the body idle limit. Code streams
        // use the operator deadline below instead.
        // https://github.com/oven-sh/bun/blob/bun-v1.4.4/src/http/lib.rs#L340-L365
        timeout: codeRoute ? false : REQUEST_IDLE_TIMEOUT_MAX_SECONDS * 1000,
        // A client disconnect cancels the upstream request, so the app's request signal aborts too.
        signal: AbortSignal.any([req.signal, headersAbort.signal]),
        // Bun fetch decompresses upstream responses by default while preserving
        // Content-Encoding headers. A reverse proxy must forward the wire body
        // unchanged so precompressed static assets stay valid and small.
        decompress: false,
        // Bun 1.4.4 retries idempotent byte-body requests on reused sockets
        // after a close before headers. No retry option exists. A streamed
        // body cannot be replayed; only bodyless requests need fresh sockets.
        // This deliberately includes bodyless POST/PATCH; their socket cost
        // buys one uniform delivery guard for every request without a stream.
        // https://github.com/oven-sh/bun/blob/bun-v1.4.4/src/http/lib.rs#L2233-L2250
        keepalive: !!body,
        duplex: req.body ? "half" : undefined,
        redirect: "manual",
      };
      if (codeRoute && body) {
        // runtime-timer: Code disables Bun's native idle timer; bound its upload phase separately from the header wait.
        uploadTimer = setTimeout(
          () => headersAbort.abort(new DOMException("Code request upload timed out", "TimeoutError")),
          REQUEST_IDLE_TIMEOUT_MAX_SECONDS * 1000,
        );
      }
      if (!req.body) raiseTimeout();
      proxyRes = await fetchUpstream(targetUrl, init, appStats.count - 1);
    } finally {
      clearTimeout(uploadTimer);
      clearTimeout(headersTimer);
      waitingForHeaders = false;
      timeout(req, REQUEST_IDLE_TIMEOUT_SECONDS);
    }

    const ms = performance.now() - start;
    appStats.totalMs += ms;
    availability?.upstreamAnswered(match.appId);
    // The app reports the route it matched; fall back to deriving one for
    // apps that don't run the platform middleware (or don't run Hono).
    const reportedTemplate = proxyRes.headers.get(ROUTE_TEMPLATE_HEADER);
    publish({
      appId: match.appId,
      routePrefix: match.matchedPrefix,
      pathTemplate: reportedTemplate ?? fallbackPathTemplate(match.appId, url.pathname),
      method: req.method,
      status: proxyRes.status,
      durationMs: ms,
      errorKind: null,
    });

    // Copy response headers, add gateway headers
    const headers = new Headers(proxyRes.headers);
    // Connection: close belongs to the upstream hop; clients can still reuse
    // their gateway socket after a successful bodyless response.
    headers.delete("Connection");
    // Internal telemetry channel — never surface it to the client.
    headers.delete(ROUTE_TEMPLATE_HEADER);
    const fileDeadline = Number(headers.get("X-Code-File-Deadline"));
    headers.delete("X-Code-File-Deadline");
    // Only Core may widen a service worker's scope (its root push worker). A
    // worker from any other app stays inside its script's directory, so no app
    // outside /pwa can register a worker for the mobile app's scope.
    if (!publicTarget && (match.appId !== "core" || url.pathname !== "/service-worker.js" || url.search))
      headers.delete("Service-Worker-Allowed");
    // Core sends a visitor who must sign in first back to what it was asked for; that is the address they opened.
    if (unknownPage && headers.get("Location") === createLoginRedirectUrl(targetUrl.href))
      headers.set("Location", createLoginRedirectUrl(upstreamUrl(match.baseUrl, requested).href));
    if (publicTarget) publicResponseHeaders(headers);
    else {
      headers.set("X-Gateway-App", match.appId);
      headers.set("X-Gateway-Ms", ms.toFixed(1));
    }

    const attachment = /^attachment(?:;|$)/i.test(headers.get("Content-Disposition") ?? "");
    let responseBody = compressBody(
      req,
      proxyRes,
      headers,
      !!publicTarget && !fwdHeaders.has("Cookie") && !fwdHeaders.has("Authorization"),
      !!publicTarget,
    );
    if (codeRoute && responseBody && Number.isSafeInteger(fileDeadline) && fileDeadline > 0 && attachment) {
      // Core bounds this transfer with the admitted run deadline. A quiet CSV source must not hit the normal idle timer.
      timeout(req, 0);
      const reader = responseBody.getReader();
      let finished = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (!finished) {
          finished = true;
          clearTimeout(timer);
          timeout(req, REQUEST_IDLE_TIMEOUT_SECONDS);
        }
      };
      responseBody = new ReadableStream(
        {
          start(controller) {
            // runtime-timer: Core supplied this admitted file attempt's operator deadline; enforce it even under client backpressure.
            timer = setTimeout(
              () => {
                if (finished) return;
                finish();
                controller.error(new Error("code_file_deadline"));
                void reader.cancel().catch(() => undefined);
              },
              Math.max(1, fileDeadline - Date.now()),
            );
          },
          async pull(controller) {
            try {
              const part = await reader.read();
              if (finished) return;
              if (part.done) {
                finish();
                controller.close();
              } else controller.enqueue(part.value);
            } catch (error) {
              finish();
              controller.error(error);
            }
          },
          async cancel(reason) {
            try {
              await reader.cancel(reason);
            } finally {
              finish();
            }
          },
        },
        { highWaterMark: 0 },
      );
    } else if (responseBody && attachment) {
      // A person on a slow line, or a paused download, takes nothing for longer than the normal idle limit while the
      // buffers in between are full. Nobody can tell when the last bytes have left, so the limit is never put back;
      // instead the client connection ends with the download.
      timeout(req, REQUEST_IDLE_TIMEOUT_MAX_SECONDS);
      headers.set("Connection", "close");
    }
    return new Response(responseBody, {
      status: proxyRes.status,
      statusText: proxyRes.statusText,
      headers,
    });
  } catch (err) {
    const ms = performance.now() - start;
    appStats.totalMs += ms;
    const disconnected = req.signal.aborted;
    const transport = transportErrorFields(err);
    // Bun exposes an idle close as ECONNRESET, just like other peer closes.
    // It proves neither an idle timeout nor that the app is unreachable.
    const closed = transport.code === "ECONNRESET";
    // Gateway phase timers and Bun's own socket timer reject with TimeoutError.
    // A kernel ETIMEDOUT errno is a transport failure, regardless of elapsed time.
    const timedOut = transport.error === "TimeoutError";
    const exhausted = transport.code === "EADDRNOTAVAIL" || transport.code === "EMFILE" || transport.code === "ENFILE";
    const departed = availability && !availability.isLive(match.appId);
    const status = disconnected ? 499 : departed ? 503 : timedOut ? 504 : closed || exhausted || publicTarget || availability ? 503 : 502;
    const requestFailure: RequestFailureCode | null = timedOut
      ? "upstream_timeout"
      : closed
        ? "upstream_connection_closed"
        : exhausted
          ? "gateway_resource_exhausted"
          : null;
    const errorKind = disconnected ? null : (requestFailure ?? "upstream_unavailable");
    if (!disconnected) {
      appStats.errors++;
      trackRoute(stats, match.matchedPrefix, true);
    }
    const pathTemplate = fallbackPathTemplate(match.appId, url.pathname);
    publish({
      appId: match.appId,
      routePrefix: match.matchedPrefix,
      // No response to read a template off — the request died in flight.
      pathTemplate,
      method: req.method,
      status,
      durationMs: ms,
      errorKind,
    });

    if (disconnected) return new Response(null, { status: 499 });

    // Throttled logging — at most once per 5s per app
    if (shouldLogError(match.appId)) {
      log(
        timedOut
          ? "Upstream timed out"
          : closed
            ? "Upstream connection closed"
            : exhausted
              ? "Gateway resources exhausted"
              : "Upstream unavailable",
        {
          appId: match.appId,
          // Unbounded by the telemetry budget: this log is already throttled per app.
          path: derivePathTemplate(url.pathname),
          ...transport,
        },
      );
    }

    if (availability) {
      // Re-read registry state after the wait: a shutdown can remove the app
      // while this request is in flight. Its normal recovery page is valid.
      if (departed) return availability.answer(req, match.appId);
      if (!requestFailure) {
        availability.upstreamFailed(match.appId);
        return availability.answer(req, match.appId, "unavailable");
      }
      return availability.requestFailed(req, match.appId, timedOut ? 504 : 503, requestFailure);
    }
    if (requestFailure) {
      const response = requestFailedAnswer(req, match.appId, timedOut ? 504 : 503, requestFailure);
      if (publicTarget) publicResponseHeaders(response.headers);
      return response;
    }
    const headers = new Headers({ "Retry-After": "3" });
    if (publicTarget) publicResponseHeaders(headers);
    return new Response(req.method === "HEAD" ? null : "Bad Gateway — upstream unavailable", {
      status,
      headers,
    });
  }
};
