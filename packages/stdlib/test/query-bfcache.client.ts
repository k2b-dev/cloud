import { createComputed, createRoot } from "solid-js";
import { query } from "../src/solid/query";

declare global {
  interface Window {
    __queryBfcache: { persisted: boolean; calls: number; aborted: boolean; loading: boolean; data: string | undefined };
  }
}

window.__queryBfcache = { persisted: false, calls: 0, aborted: false, loading: false, data: undefined };
window.addEventListener("pageshow", (event) => {
  window.__queryBfcache.persisted = event.persisted;
});
createRoot(() => {
  const current = query.create({
    source: () => "/items",
    load: (_source, { abortSignal }) => {
      window.__queryBfcache.calls++;
      if (window.__queryBfcache.calls > 1) return Promise.resolve("restored result");
      abortSignal.addEventListener(
        "abort",
        () => {
          window.__queryBfcache.aborted = true;
        },
        { once: true },
      );
      return new Promise<string>(() => {});
    },
  });
  createComputed(() => {
    window.__queryBfcache.loading = current.loading();
    window.__queryBfcache.data = current.data();
    document.querySelector("output")!.textContent = current.loading() ? "Loading" : (current.data() ?? "Idle");
  });
});
