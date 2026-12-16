/**
 * Shared utilities for SSR adapters - path helpers, asset responses,
 * SSE live reload, and security utilities.
 */

import { existsSync, readFileSync } from "fs";
import { dirname, join, resolve } from "path";
import type { SsrConfig } from "../index";

/**
 * Normalize a public app base path.
 * - undefined, "", "/" => ""
 * - "/docs/" => "/docs"
 * - values without leading slash are rejected
 */
export const normalizeBasePath = (input?: string): string => {
  const value = input?.trim() ?? "";
  if (!value || value === "/") return "";
  if (!value.startsWith("/")) {
    throw new Error(`[ssr] basePath must start with "/" or be empty. Received: ${JSON.stringify(input)}`);
  }
  // A loop instead of /\/+$/, which backtracks quadratically on long runs of slashes.
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return value.slice(0, end);
};

/**
 * Public HTTP path prefix used for SSR assets/endpoints.
 */
export const toSsrPath = (basePath: string): string => (basePath ? `${basePath}/_ssr` : "/_ssr");

/**
 * Get the _ssr directory path based on dev/prod mode.
 * Dev: uses config.rootDir (fallback process.cwd())
 * Prod: uses dirname(Bun.main) (next to compiled binary)
 */
export const getSsrDir = (config: SsrConfig): string => join(config.dev ? (config.rootDir ?? process.cwd()) : dirname(Bun.main), "_ssr");

/** One build's content version and each entry's static import closure. */
export type AssetBuild = { version: string; entries: Record<string, string[]> };
/** The default build at the root of `_ssr/`, plus each further island variant's build in `_ssr/<name>/`. */
export type AssetManifest = AssetBuild & { variants?: Record<string, AssetBuild> };
export const ASSET_MANIFEST = "manifest.json";
const ASSET_FILE = /^[a-z0-9._-]+\.js(?:\.map)?$/i;
/** Island variant names: one lowercase path segment. */
export const VARIANT_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const isAssetBuild = (value: unknown): value is AssetBuild =>
  typeof value === "object" &&
  value !== null &&
  "version" in value &&
  typeof value.version === "string" &&
  /^[a-f0-9]{16}$/.test(value.version) &&
  "entries" in value &&
  typeof value.entries === "object" &&
  value.entries !== null &&
  !Array.isArray(value.entries) &&
  Object.values(value.entries).every(
    (files) => Array.isArray(files) && files.every((file) => typeof file === "string" && ASSET_FILE.test(file) && /\.js$/i.test(file)),
  );

const isAssetManifest = (value: unknown): value is AssetManifest =>
  isAssetBuild(value) &&
  (!("variants" in value) ||
    (typeof value.variants === "object" &&
      value.variants !== null &&
      !Array.isArray(value.variants) &&
      Object.entries(value.variants).every(([name, build]) => VARIANT_NAME.test(name) && isAssetBuild(build))));

const assetManifests = new Map<string, AssetManifest>();
const unbuiltAssetManifest: AssetManifest = { version: "0", entries: {} };

/**
 * Reads the production island manifest on first use, never at import time:
 * build scripts load application modules before any island exists.
 * A process without an _ssr directory (tests, build scripts) has no island
 * output to serve and gets the fixed version 0; that answer is not memoized.
 */
export const readAssetManifest = (config: SsrConfig): AssetManifest => {
  const directory = getSsrDir(config);
  const cached = assetManifests.get(directory);
  if (cached) return cached;
  if (!existsSync(directory)) return unbuiltAssetManifest;

  const path = join(directory, ASSET_MANIFEST);
  if (!existsSync(path)) {
    throw new Error(
      `[ssr] Missing ${path}. buildIslands() writes it with the production island build; deploy the whole _ssr directory next to the server bundle.`,
    );
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // Reported below with the expected shape.
  }
  if (!isAssetManifest(manifest)) {
    throw new Error(
      `[ssr] Invalid ${path}. Expected a 16-character hexadecimal version and an entries object of JavaScript filename arrays matching /^[a-z0-9._-]+\\.js$/i, and optional variants of the same shape keyed by lowercase names.`,
    );
  }
  assetManifests.set(directory, manifest);
  return manifest;
};

/**
 * The directory that serves one production version: the default build's `_ssr/`, or a variant's `_ssr/<name>/`.
 * Development serves `_ssr/` without a version. Relative imports inherit the version directory, unlike a query string.
 */
export const getAssetDirectory = (config: SsrConfig, version?: string): string | undefined => {
  const directory = getSsrDir(config);
  if (config.dev) return directory;
  const manifest = readAssetManifest(config);
  if (version === manifest.version) return directory;
  for (const [name, build] of Object.entries(manifest.variants ?? {})) if (version === build.version) return join(directory, name);
  return undefined;
};

const HASHED_CHUNK = /^chunk-[a-z0-9]+\.js$/i;

const acceptedEncodings = (header: string | null): Array<"br" | "gzip" | "identity"> => {
  const qualities = new Map<string, number>();
  for (const part of header?.split(",") ?? []) {
    const [name, ...parameters] = part.trim().toLowerCase().split(";");
    if (!name) continue;
    const q = parameters.map((parameter) => parameter.trim()).find((parameter) => parameter.startsWith("q="));
    const quality = q === undefined ? 1 : Number(q.slice(2));
    qualities.set(name, Number.isFinite(quality) && quality >= 0 && quality <= 1 ? quality : 0);
  }
  const quality = (encoding: string) =>
    qualities.get(encoding) ?? (encoding === "identity" ? (qualities.get("*") === 0 ? 0 : 1) : (qualities.get("*") ?? 0));
  return (["br", "gzip", "identity"] as const)
    .filter((encoding) => quality(encoding) > 0)
    .sort((left, right) => quality(right) - quality(left));
};

/**
 * Stable entry names can change during development. Content-hashed chunks
 * cannot, so the browser may retain them across page navigations.
 */
export const getCacheHeaders = (dev: boolean, filename = "") =>
  !dev || HASHED_CHUNK.test(filename) ? "public, max-age=31536000, immutable" : "no-cache";

const matchesEtag = (header: string, etag: string): boolean => {
  const normalized = etag.replace(/^W\//, "");
  return header.split(",").some((candidate) => {
    const value = candidate.trim();
    return value === "*" || value.replace(/^W\//, "") === normalized;
  });
};

const isNotModified = (request: Request, etag: string, lastModified: number): boolean => {
  const ifNoneMatch = request.headers.get("If-None-Match");
  if (ifNoneMatch) return matchesEtag(ifNoneMatch, etag);

  const ifModifiedSince = request.headers.get("If-Modified-Since");
  if (!ifModifiedSince) return false;
  const since = Date.parse(ifModifiedSince);
  return Number.isFinite(since) && Math.floor(lastModified / 1000) <= Math.floor(since / 1000);
};

/**
 * Serves generated island assets without eagerly buffering their contents.
 * Dev validators make stable entries cheap to revalidate while preserving
 * immediate rebuild visibility.
 */
export const createAssetResponse = async (request: Request, directory: string, filename: string, dev: boolean): Promise<Response> => {
  if (!ASSET_FILE.test(filename)) return notFound();
  const path = safePath(directory, filename);
  if (!path) return notFound();

  const contentType = filename.endsWith(".map") ? "application/json; charset=utf-8" : "application/javascript";
  const file = Bun.file(path, { type: contentType });
  if (!(await file.exists())) return notFound();

  const cacheControl = getCacheHeaders(dev, filename);
  if (!dev) {
    for (const encoding of acceptedEncodings(request.headers.get("Accept-Encoding"))) {
      const selected = encoding === "identity" ? file : Bun.file(`${path}${encoding === "br" ? ".br" : ".gz"}`);
      if (!(await selected.exists())) continue;
      const headers = new Headers({
        "Content-Type": contentType,
        "Content-Length": String(selected.size),
        "Cache-Control": cacheControl,
        Vary: "Accept-Encoding",
      });
      if (encoding !== "identity") headers.set("Content-Encoding", encoding);
      return new Response(request.method === "HEAD" ? null : selected, { headers });
    }
    return new Response(null, { status: 406, headers: { Vary: "Accept-Encoding" } });
  }

  // Development builds rewrite entries in place. Stream the current file, never a stale build sibling.
  const encoding = acceptedEncodings(request.headers.get("Accept-Encoding")).find((name) => name !== "br");
  if (!encoding) return new Response(null, { status: 406, headers: { Vary: "Accept-Encoding" } });
  const lastModified = file.lastModified;
  const etag = `W/"${file.size.toString(16)}-${Math.trunc(lastModified).toString(16)}"`;
  const validatorHeaders = {
    "Cache-Control": cacheControl,
    ETag: etag,
    Vary: "Accept-Encoding",
    "Last-Modified": new Date(lastModified).toUTCString(),
  };

  if (isNotModified(request, etag, lastModified)) {
    return new Response(null, { status: 304, headers: validatorHeaders });
  }

  if (encoding === "gzip") {
    const body = request.method === "HEAD" ? null : file.stream().pipeThrough(new CompressionStream("gzip"));
    return new Response(body, {
      headers: { "Content-Type": contentType, "Content-Encoding": encoding, ...validatorHeaders },
    });
  }
  return new Response(request.method === "HEAD" ? null : file, {
    headers: { "Content-Type": contentType, ...validatorHeaders },
  });
};

/**
 * SSE headers for live reload
 */
export const SSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache",
  Connection: "keep-alive",
} as const;

const reloadId = crypto.randomUUID();
const reloadConnected = new TextEncoder().encode(`: connected\ndata: ${reloadId}\n\n`);
const reloadPing = new TextEncoder().encode(": ping\n\n");

export const getReloadId = (): string => reloadId;

export const createPingResponse = (): Response => new Response("ok", { headers: { "X-SSR-Reload-ID": reloadId } });

/**
 * Creates a Server-Sent Events stream for live reload
 */
export const createReloadStream = (signal?: AbortSignal): ReadableStream<Uint8Array> => {
  let interval: ReturnType<typeof setInterval> | undefined;
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
  const handleAbort = () => {
    stopHeartbeat();
    try {
      streamController?.close();
    } catch {
      // The consumer may already have canceled the stream.
    }
  };
  const stopHeartbeat = () => {
    if (interval === undefined) return;
    clearInterval(interval);
    interval = undefined;
    signal?.removeEventListener("abort", handleAbort);
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
      if (signal?.aborted) {
        controller.close();
        return;
      }

      signal?.addEventListener("abort", handleAbort, { once: true });
      controller.enqueue(reloadConnected);
      interval = setInterval(() => {
        try {
          controller.enqueue(reloadPing);
        } catch {
          stopHeartbeat();
        }
      }, 5000);
    },
    cancel: stopHeartbeat,
  });
};

/**
 * Creates a Response for the SSE reload endpoint
 */
export const createReloadResponse = (signal?: AbortSignal): Response => new Response(createReloadStream(signal), { headers: SSE_HEADERS });

/**
 * 404 Response
 */
export const notFound = (): Response => new Response("Not found", { status: 404 });

/**
 * Safely join paths, preventing path traversal attacks.
 * Returns null if the resulting path escapes the base directory.
 */
export const safePath = (base: string, filename: string): string | null => {
  const resolved = resolve(base, filename);
  return resolved.startsWith(resolve(base) + "/") ? resolved : null;
};
