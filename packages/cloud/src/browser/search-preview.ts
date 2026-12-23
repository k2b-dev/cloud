import { type Accessor, createEffect, createSignal, onCleanup } from "solid-js";
import type { FormValues } from "../blocks/forms";
import type { IssuedForm } from "../blocks/issued-form-host";
import type { BoundBlockView } from "../blocks/schema";
import type { CloudResourceRef } from "../contracts";

/**
 * What the preview column shows for the active hit: its reader's view, or the search facts when there is none. A view
 * with a form carries the form Cloud issued for it; `note` confirms the answer that replaced the previous view.
 */
export type SearchPreviewState =
  | { state: "idle" }
  | { state: "loading" }
  | ({ state: "view"; note?: string } & Preview)
  | { state: "facts" };

/** Previews kept while the dialog is open; the oldest gives way, so a long session holds a bounded number of views. */
export const SEARCH_PREVIEW_CACHE_SIZE = 50;

/** Arrow keys move fast through hits; only a hit the person rests on asks its reader. */
export const SEARCH_PREVIEW_DELAY_MS = 150;

type Preview = { view: BoundBlockView; form?: IssuedForm; draft?: { values?: FormValues } };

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
  reload: (ref: CloudResourceRef) => void;
  /** The view a submitted form answered with replaces the hit's preview, with a short confirmation above it. */
  replace: (ref: CloudResourceRef, view: BoundBlockView, formId: string | undefined, note: string) => void;
  /** A form was answered without a new view: the next visit asks the reader again, the shown view stays. */
  forget: (ref: CloudResourceRef) => void;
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
      // Prefer evicting an untouched hit. Drafts never outlive this bounded dialog cache.
      for (const [id, entry] of cache) {
        if (entry?.draft?.values) continue;
        cache.delete(id);
        break;
      }
    }
  };
  createEffect(() => {
    const current = ref();
    version();
    stop();
    if (!current) return setState({ state: "idle" });
    const cached = cache.get(key(current));
    if (cached !== undefined) return setState(cached ? { state: "view", ...cached } : { state: "facts" });
    setState({ state: "loading" });
    timer = setTimeout(() => {
      const controller = new AbortController();
      request = controller;
      const query = new URLSearchParams({ type: current.type, id: current.id });
      void fetch(`/api/search/preview?${query}`, { signal: controller.signal, credentials: "same-origin" })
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
    reload: (changed: CloudResourceRef) => {
      if (cache.get(key(changed))?.draft?.values) return;
      cache.delete(key(changed));
      setVersion((value) => value + 1);
    },
    replace: (changed: CloudResourceRef, view: BoundBlockView, formId: string | undefined, note: string) => {
      const preview = previewWith(view, formId);
      remember(changed, preview);
      if (shown(changed)) setState({ state: "view", ...preview, note });
    },
    forget: (changed: CloudResourceRef) => {
      cache.delete(key(changed));
    },
  });
}
