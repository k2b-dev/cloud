import { createEffect, onCleanup, untrack } from "solid-js";
import type { PanelPageContext } from "../contracts/panel-context";

// Its own module keeps the consent prompt out of providers' eager bundles.
export { askPanelConsent } from "./panel-consent";
export { onPanelBeforeLeave } from "./panel-leave";

import {
  PAGE_CONTEXT_CHANGED,
  PAGE_CONTEXT_COLLECT,
  PANEL_CONTEXT_CHANGED,
  type PageContextCollection,
  type PageContextSource,
  readProviderContext,
} from "./panel-context-bridge";

export type PanelRequest = { action: "open"; provider: string; search?: string; accepted: boolean } | { action: "close" | "toggle" };

declare global {
  interface WindowEventMap {
    "cloud.panel.request": CustomEvent<PanelRequest>;
  }
}

/** Opens a visible provider. False leaves navigation with the caller when this page has no matching slot. */
export function openPanel(provider: string, options?: { search?: string }): boolean {
  const detail: PanelRequest = {
    action: "open",
    provider,
    search: typeof options?.search === "string" && options.search.length <= 2048 ? options.search : undefined,
    accepted: false,
  };
  window.dispatchEvent(new CustomEvent("cloud.panel.request", { detail }));
  return detail.accepted;
}

/** Closes the panel when it is open. */
export function closePanel(): void {
  if (window.parent !== window && document.querySelector("[data-cloud-panel-page]")) {
    window.parent.postMessage({ type: "cloud.panel.close" }, location.origin);
    return;
  }
  window.dispatchEvent(new CustomEvent<PanelRequest>("cloud.panel.request", { detail: { action: "close" } }));
}

/** An accessor follows the owning island. One publication changes in place, without
 * momentarily revealing the server's old detail between two client-side views. */
export function publishPageContext(read: () => PageContextSource): void;
/** A standalone publication lives until the caller disposes it. */
export function publishPageContext(value: PageContextSource): () => void;
export function publishPageContext(context: PageContextSource | (() => PageContextSource)) {
  let source: PageContextSource | undefined;
  const collect = (event: Event) => {
    if (source) (event as CustomEvent<PageContextCollection>).detail.sources.push(source);
  };
  const publish = (next: PageContextSource) => {
    if (!source) window.addEventListener(PAGE_CONTEXT_COLLECT, collect);
    source = {
      ...next,
      ...(next.scope ? { scope: { ...next.scope } } : {}),
      ...(next.open ? { open: next.open.map((ref) => ({ ...ref })) } : {}),
    };
    untrack(() => window.dispatchEvent(new Event(PAGE_CONTEXT_CHANGED)));
  };
  const dispose = () => {
    if (!source) return;
    source = undefined;
    window.removeEventListener(PAGE_CONTEXT_COLLECT, collect);
    window.dispatchEvent(new Event(PAGE_CONTEXT_CHANGED));
  };
  if (typeof context === "function") {
    createEffect(() => publish(context()));
    onCleanup(dispose);
    return;
  }
  publish(context);
  return dispose;
}

/** The validated URL snapshot, then the most recent accepted host message. */
export function getContext(): PanelPageContext | null {
  return readProviderContext();
}

/** Called on each accepted change, including null on close or withdrawal. */
export function onContextChange(cb: (context: PanelPageContext | null) => void): () => void {
  const changed = () => cb(getContext());
  window.addEventListener(PANEL_CONTEXT_CHANGED, changed);
  return () => window.removeEventListener(PANEL_CONTEXT_CHANGED, changed);
}
