import { type Accessor, createEffect, createSignal, onCleanup } from "solid-js";
import type { ViewFormDraft } from "../blocks/forms";
import type { IssuedForm } from "../blocks/issued-form-host";
import type { BoundBlockView } from "../blocks/schema";
import type { CloudResourceRef } from "../contracts";
import { CAPABILITY_VIEW_LEVEL, CAPABILITY_VIEW_LEVEL_HEADER } from "../contracts/capability-view-level";

/**
 * What the preview column shows for the active hit: its reader's view, or the search facts when there is none. A view
 * with a form carries the form Cloud issued for it; `note` confirms the answer that replaced the previous view.
 */
export type SearchPreviewState = { state: "idle" } | { state: "loading" } | ({ state: "view" } & Preview) | { state: "facts" };

/**
 * Previews kept while the dialog is open; the oldest gives way, so a long session holds a bounded number of views. The
 * newest one and every one whose form is in use stay, also beyond this number.
 */
export const SEARCH_PREVIEW_CACHE_SIZE = 50;

/** Arrow keys move fast through hits; only a hit the person rests on asks its reader. */
export const SEARCH_PREVIEW_DELAY_MS = 150;

type Preview = {
  view: BoundBlockView;
  form?: IssuedForm;
  draft?: ViewFormDraft;
  /** Confirms the answer that replaced the previous view, until the person moves on from it. */
  note?: string;
  /** The form is answered or expired: the view stays until the person moves on from it, then the reader is asked again. */
  spent?: boolean;
};

/** The form holds input, a request, an open approval or an unclear outcome: only the person lets its view go. */
const formInUse = (preview: Preview | null | undefined) => {
  if (preview?.draft?.values) return true;
  const sent = preview?.form?.sent;
  return sent !== undefined && sent.reply?.status !== "done" && sent.reply?.status !== "expired";
};

const key = (ref: CloudResourceRef) => `${ref.type}\u0000${ref.id}`;

const previewWith = (view: BoundBlockView, formId: string | undefined): Preview => ({
  view,
  ...(formId ? { form: { id: formId }, draft: {} } : {}),
});

/** Cloud checked and bound the view before it answered; this only tells an answer with a view from one without. */
const previewOf = (body: unknown): Preview | null => {
  if (!body || typeof body !== "object" || !("view" in body)) return null;
  const view = body.view;
  if (!(view && typeof view === "object" && "version" in view && view.version === 1 && "blocks" in view && Array.isArray(view.blocks)))
    return null;
  const formId = "formId" in body && typeof body.formId === "string" ? body.formId : undefined;
  return previewWith({ version: 1, blocks: view.blocks }, formId);
};

/**
 * Loads the reader view of the active search hit through `/api/search/preview`, as the person: after a short delay,
 * cancelling the previous request, and kept for as long as the dialog is open. Without a reader, on an error, a
 * timeout or without access the column keeps the search facts, so a missing view never blanks it.
 */
export function createSearchPreview(ref: Accessor<CloudResourceRef | undefined>): Accessor<SearchPreviewState> & {
  hasDraft: () => boolean;
  /** The hit changed: its reader is asked again. A form in use keeps its view, unless the person asks for a new one. */
  reload: (ref: CloudResourceRef, asked?: boolean) => void;
  /** The view a submitted form answered with replaces the hit's preview, with a short confirmation above it. */
  replace: (ref: CloudResourceRef, view: BoundBlockView, formId: string | undefined, note: string) => void;
  /** The hit's form is answered without a new view, or expired: its view says so once more, then the reader is asked again. */
  spend: (ref: CloudResourceRef) => void;
} {
  const cache = new Map<string, Preview | null>();
  const [state, setState] = createSignal<SearchPreviewState>({ state: "idle" });
  // a changed resource asks its reader again, such as after an Action ran on it
  const [version, setVersion] = createSignal(0);
  let request: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    request?.abort();
    request = undefined;
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  const remember = (current: CloudResourceRef, preview: Preview | null) => {
    cache.delete(key(current));
    cache.set(key(current), preview);
    if (cache.size > SEARCH_PREVIEW_CACHE_SIZE) {
      for (const [id, entry] of cache) {
        if (formInUse(entry) || id === key(current)) continue;
        cache.delete(id);
        break;
      }
    }
  };
  let visited: string | undefined;
  /** The person moved on from a hit: a note is read, and an answered form gives way to a new view. */
  const leave = (id: string) => {
    const entry = cache.get(id);
    if (!entry) return;
    if (entry.spent) return void cache.delete(id);
    const { note: _read, ...rest } = entry;
    cache.set(id, rest);
  };
  createEffect(() => {
    const current = ref();
    version();
    stop();
    const next = current && key(current);
    if (visited !== undefined && visited !== next) leave(visited);
    visited = next;
    if (!current) return setState({ state: "idle" });
    const cached = cache.get(key(current));
    if (cached !== undefined) return setState(cached ? { state: "view", ...cached } : { state: "facts" });
    setState({ state: "loading" });
    timer = setTimeout(() => {
      const controller = new AbortController();
      request = controller;
      const query = new URLSearchParams({ type: current.type, id: current.id });
      void fetch(`/api/search/preview?${query}`, {
        signal: controller.signal,
        credentials: "same-origin",
        headers: { [CAPABILITY_VIEW_LEVEL_HEADER]: String(CAPABILITY_VIEW_LEVEL) },
      })
        .then(async (response) => (response.ok ? previewOf(await response.json()) : null))
        .catch(() => (controller.signal.aborted ? undefined : null))
        .then((preview) => {
          if (preview === undefined || controller.signal.aborted) return;
          remember(current, preview);
          setState(preview ? { state: "view", ...preview } : { state: "facts" });
        });
    }, SEARCH_PREVIEW_DELAY_MS);
  });
  onCleanup(stop);
  const shown = (changed: CloudResourceRef) => {
    const current = ref();
    return current !== undefined && key(current) === key(changed);
  };
  return Object.assign(state, {
    hasDraft: () => [...cache.values()].some((entry) => Boolean(entry?.draft?.values)),
    reload: (changed: CloudResourceRef, asked = false) => {
      if (!asked && formInUse(cache.get(key(changed)))) return;
      cache.delete(key(changed));
      setVersion((value) => value + 1);
    },
    replace: (changed: CloudResourceRef, view: BoundBlockView, formId: string | undefined, note: string) => {
      const preview = { ...previewWith(view, formId), note };
      remember(changed, preview);
      if (shown(changed)) setState({ state: "view", ...preview });
    },
    spend: (changed: CloudResourceRef) => {
      const entry = cache.get(key(changed));
      if (entry) cache.set(key(changed), { ...entry, spent: true });
    },
  });
}
