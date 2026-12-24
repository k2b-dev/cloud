import { createEffect, createMemo, createSignal, on, untrack } from "solid-js";
import { unwrap } from "solid-js/store";
import { apiClient } from "../../api/client";
import { EMPTY_MAIL_EVENTS_FILTER, type MailEventsFilter, mailEventsQuery } from "../../mail-events-route";
import type { MailEventsPage } from "../../service/workspace";
import { readApiError } from "./api-response";
import { type MailEventPages, mergeMailEventPages } from "./mail-events-presentation";

const PAGE_SIZE = "50";
const sameFilter = (left: MailEventsFilter, right: MailEventsFilter) =>
  left.kind === right.kind && left.actorId === right.actorId && left.mine === right.mine;

export type MailEventsFeedState = ReturnType<typeof createMailEventsFeed>;

/**
 * The feed's pages for one mailbox: the server's first page, and older pages loaded below it. It lives with the
 * mailbox, not with the feed's place on screen, so opening a conversation beside the feed keeps what was loaded.
 */
export function createMailEventsFeed(input: { mailboxId: string; page: () => MailEventsPage | null; failedMessage: () => string }) {
  // The workspace store updates its snapshot in place, so the feed follows a copy of the page, read in full: a new
  // first page or filter then always reaches it, and later store writes cannot change what it shows.
  const snapshot = createMemo(
    () => {
      const page = input.page();
      // Serializing reads every field through the store, so any change of the page reruns this.
      return page ? { key: JSON.stringify(page), page: structuredClone(unwrap(page)) } : null;
    },
    undefined,
    { equals: (left, right) => left?.key === right?.key },
  );
  const copy = (value: ReturnType<typeof snapshot>): MailEventsPage | null => value?.page ?? null;
  const initial = copy(untrack(snapshot));
  const [pages, setPages] = createSignal<MailEventPages | null>(initial ? { items: initial.items, nextCursor: initial.nextCursor } : null);
  const [loadingMore, setLoadingMore] = createSignal(false);
  const [loadMoreError, setLoadMoreError] = createSignal<string | null>(null);
  let loadedFilter = initial?.filter ?? EMPTY_MAIL_EVENTS_FILTER;
  let loadGeneration = 0;
  createEffect(
    on(
      snapshot,
      (value) => {
        const page = copy(value);
        loadGeneration += 1;
        setLoadingMore(false);
        setLoadMoreError(null);
        if (!page) return setPages(null);
        const first = { items: page.items, nextCursor: page.nextCursor };
        const sameList = sameFilter(loadedFilter, page.filter);
        // "Concerns me" follows who is assigned now, so an older loaded page may no longer match; it starts over.
        setPages((shown) => (sameList && !page.filter.mine ? mergeMailEventPages(shown, first) : first));
        loadedFilter = page.filter;
      },
      { defer: true },
    ),
  );
  const loadOlder = async () => {
    const cursor = pages()?.nextCursor;
    if (!cursor || loadingMore()) return;
    const generation = loadGeneration;
    const filter = loadedFilter;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const response = await apiClient.mailboxes[":mailboxId"].activity.$get({
        param: { mailboxId: input.mailboxId },
        query: { ...mailEventsQuery(filter), cursor, limit: PAGE_SIZE },
      });
      if (!response.ok) throw new Error(await readApiError(response, input.failedMessage()));
      const next = await response.json();
      if (generation !== loadGeneration) return;
      // A failed or late page keeps everything already shown.
      setPages((shown) => ({ items: [...(shown?.items ?? []), ...next.items], nextCursor: next.nextCursor }));
    } catch (error) {
      if (generation === loadGeneration) setLoadMoreError(error instanceof Error ? error.message : input.failedMessage());
    } finally {
      if (generation === loadGeneration) setLoadingMore(false);
    }
  };
  return {
    pages,
    loadingMore,
    loadMoreError,
    loadOlder,
  };
}
