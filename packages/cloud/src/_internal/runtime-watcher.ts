/**
 * Module-level singleton for the live cluster registry snapshot.
 *
 * `defineApp().start()` and the `middleware.runtime()` factory both call
 * `ensureRuntimeWatcher()` — the first call watches the app registry and
 * rebuilds the snapshot on changes (coalescing bursts); subsequent calls await the same
 * in-flight init promise. Reads happen via `getCurrentRuntime()`.
 *
 * One process = one app = one watcher; lives until `stopRuntimeWatcher()`
 * (called from defineApp's shutdown handler) or process exit.
 */

import type { CloudRuntime } from "../contracts/app";
import { pwaBuilds } from "../contracts/pwa-builds";
import { logger } from "../services/logging";
import { superviseRuntimeTask } from "../services/runtime-lifecycle";
import { listApps, listCapabilities, watchRuntimeRegistry } from "./registry";
import { buildRuntimeFromRegistry } from "./runtime-context";

const log = logger("runtime-watcher");

let current: CloudRuntime | undefined;
let mobileBuilds: Record<string, string> = {};

/** Current registered release identities for the existing mobile session keepalive. */
export const registeredPwaBuilds = (): Record<string, string> => mobileBuilds;

let coreRelease: string | undefined;
let coreUrl: string | undefined;
let coreRoutes: readonly string[] = [];
let initPromise: Promise<void> | undefined;
let watcherTask: Promise<void> | undefined;
let abort: AbortController | undefined;

const refresh = async () => {
  const apps = await listApps();
  const capabilities = await listCapabilities(apps);
  current = buildRuntimeFromRegistry(apps, capabilities);
  mobileBuilds = pwaBuilds(apps);
  const core = apps.find((app) => app.id === "core");
  coreRelease = core?.runtime?.release;
  coreUrl = core?.baseUrl;
  coreRoutes = core?.routes ?? [];
};

/** Core's release from the live registry, absent before initialization and after shutdown. */
export const registeredCoreRelease = (): string | undefined => coreRelease;

/** Core's address inside the installation, absent like its release. */
export const registeredCoreUrl = (): string | undefined => coreUrl;

/** A test's stand-in for the registered Core's routes, set only through `withCoreStylesheet` (`@k2b/cloud/ssr/testing`). */
let testCoreRoutes: readonly string[] | undefined;

/** The URL prefixes the registered Core declares, such as its shared stylesheets; empty before initialization. */
export const registeredCoreRoutes = (): readonly string[] => testCoreRoutes ?? coreRoutes;

/** Test seam: replaces the registered Core's routes, `undefined` reads the registry again; returns the stand-in it replaced. */
export const replaceRegisteredCoreRoutesForTest = (routes: readonly string[] | undefined): readonly string[] | undefined => {
  const previous = testCoreRoutes;
  testCoreRoutes = routes;
  return previous;
};

export const ensureRuntimeWatcher = (): Promise<void> => {
  // Concurrent callers (start() + first request) wait on the same init —
  // returning before `current` is populated would race getCurrentRuntime().
  if (initPromise) return initPromise;
  initPromise = (async () => {
    abort = new AbortController();
    const controller = abort;
    let initialized = false;
    let ready!: () => void;
    let fail!: (error: unknown) => void;
    const firstRefresh = new Promise<void>((resolve, reject) => {
      ready = resolve;
      fail = reject;
    });
    // runtime-timer: registry watcher that request routing reads; it never pauses.
    watcherTask = superviseRuntimeTask({
      name: "Runtime registry watcher",
      signal: controller.signal,
      run: (signal) =>
        watchRuntimeRegistry({
          signal,
          onChange: async () => {
            await refresh();
            initialized = true;
            ready();
          },
        }).catch((error: unknown) => {
          if (!initialized) {
            // The caller reports and repeats a failed initialization, so the supervisor does neither.
            fail(error);
            controller.abort();
          }
          throw error;
        }),
      onError: ({ error, failureCount, retryInMs }) =>
        log.error("Registry watcher failed; restarting", {
          error,
          failureCount,
          retryInMs,
        }),
    });
    const cancelled = () => fail(new Error("Runtime registry initialization aborted"));
    controller.signal.addEventListener("abort", cancelled, { once: true });
    try {
      await firstRefresh;
    } catch (error) {
      controller.abort();
      await watcherTask;
      // The next caller starts over instead of inheriting this failure.
      initPromise = undefined;
      throw error;
    } finally {
      controller.signal.removeEventListener("abort", cancelled);
    }
  })();
  return initPromise;
};

export const stopRuntimeWatcher = async (): Promise<void> => {
  // Await the watcher loop's exit before clearing state — otherwise an
  // in-flight refresh() can write `current` after we cleared it, or a
  // restart can overlap two watches.
  abort?.abort();
  if (watcherTask) {
    try {
      await watcherTask;
    } catch {
      // already logged inside the loop
    }
  }
  abort = undefined;
  watcherTask = undefined;
  initPromise = undefined;
  current = undefined;
  coreRelease = undefined;
  coreUrl = undefined;
  coreRoutes = [];
  mobileBuilds = {};
};

export const getCurrentRuntime = (): CloudRuntime => {
  if (!current) {
    throw new Error("Runtime not initialized — register middleware.runtime() in your router or call ensureRuntimeWatcher() during setup");
  }
  return current;
};
