import type { CatalogRole } from "../api/capabilities";
import { type CapabilityCaller, listCapabilityCatalog } from "./server-invoke";
import type { CapabilityCatalogApp } from "./types";

// The interactive discovery budget of manifest roles, the same as the calendar reader's. Cursor pages are sequential
// (one in flight).
const MAX_CALLS = 60;
const MAX_BYTES = 4 * 1024 * 1024;

export type CatalogDiscoveryOptions = {
  deadline: number;
  signal?: AbortSignal;
  page?: <T>(read: () => Promise<T>) => Promise<T>;
};

/**
 * Request-local walk of the caller's capability catalog that keeps the first entry `pick` returns per app. Failure,
 * truncation, and cancellation throw `<code>_DEADLINE`, `<code>_BYTE_BUDGET`, `<code>_CALL_BUDGET`, or
 * `<code>_CURSOR_LOOP`; there is no partial success, no cache, and no retained authority.
 */
export const discoverCatalogApps = async <T>(
  caller: CapabilityCaller,
  options: CatalogDiscoveryOptions,
  role: { key: CatalogRole; code: string; name: string; pick: (app: CapabilityCatalogApp) => T | null },
): Promise<T[]> => {
  if (!Number.isFinite(options.deadline)) throw new RangeError(`${role.name} deadline must be a finite epoch time in milliseconds`);
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    ...[caller.signal, options.signal].filter((signal): signal is AbortSignal => !!signal),
  ]);
  const timer = setTimeout(() => controller.abort(new Error(`${role.code}_DEADLINE`)), Math.max(0, options.deadline - Date.now()));
  let bytes = 0;
  const addBytes = (size: number) => {
    bytes += size;
    if (bytes > MAX_BYTES) {
      controller.abort(new Error(`${role.code}_BYTE_BUDGET`));
      signal.throwIfAborted();
    }
  };
  const credentials: CapabilityCaller = {
    ...caller,
    signal,
    ...(!caller.authority
      ? {
          transport: async (request: Request) => {
            const response = await (caller.transport ?? ((request: Request) => fetch(request, { redirect: "error" })))(request);
            if (!response.body) return response;
            const body = response.body.pipeThrough(
              new TransformStream<Uint8Array, Uint8Array>({
                transform(chunk, stream) {
                  addBytes(chunk.byteLength);
                  stream.enqueue(chunk);
                },
              }),
              { signal },
            );
            return new Response(body, { status: response.status, headers: response.headers });
          },
        }
      : {}),
  };
  const found: T[] = [];
  const seen = new Set<string>();
  const appIds = new Set<string>();
  let cursor: string | undefined;
  let onAbort: (() => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    for (let calls = 0; calls < MAX_CALLS; calls++) {
      if (options.deadline <= Date.now()) controller.abort(new Error(`${role.code}_DEADLINE`));
      signal.throwIfAborted();
      const read = () => listCapabilityCatalog({ caller: credentials, cursor, limit: 25, preferRole: role.key });
      const page = await Promise.race([options.page ? options.page(read) : read(), cancelled]);
      signal.throwIfAborted();
      if (!page.ok) throw new Error(`${role.name} discovery unavailable: ${page.error.code}`);
      if (caller.authority) addBytes(new TextEncoder().encode(JSON.stringify(page.data)).byteLength);
      for (const app of page.data.apps) {
        if (appIds.has(app.appId)) continue;
        const picked = role.pick(app);
        if (picked === null) continue;
        appIds.add(app.appId);
        found.push(picked);
      }
      if (!page.data.page.hasMore) return found;
      cursor = page.data.page.nextCursor;
      if (seen.has(cursor)) throw new Error(`${role.code}_CURSOR_LOOP`);
      seen.add(cursor);
    }
    throw new Error(`${role.code}_CALL_BUDGET`);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener("abort", onAbort);
    controller.abort();
  }
};
