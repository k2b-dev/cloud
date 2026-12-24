import { coreClient } from "@k2b/cloud/clients/core";
import { type GroupDirectoryPage, GroupDirectoryPageSchema, type GroupMembersPage, GroupMembersPageSchema } from "@k2b/cloud/contracts";
import { createNavigation } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import { createMemo, createSignal } from "solid-js";
import type { OpenGroup } from "./GroupRecordPane";
import type { GroupsMessages } from "./messages";
import { groupsHref, groupsSearch, recordState } from "./query";

type Page = GroupDirectoryPage | GroupMembersPage;

function searchList<T extends Page>(
  search: () => string,
  first: T | null,
  paused: () => boolean,
  read: (search: string, cursor: string | undefined, signal: AbortSignal) => Promise<T>,
) {
  const initial = search();
  // A failed server read waits for a retry or the first new search. Returning to the original search must load it too.
  const [enabled, setEnabled] = createSignal(first !== null);
  const list = query.createInfinite<string, T & { source: string }, string>({
    source: search,
    enabled: () => enabled() && !paused(),
    initial: { source: initial, pages: first ? [{ ...first, source: initial }] : [] },
    loadPage: async (wanted, { cursor, abortSignal }) => ({
      ...(await read(wanted, cursor, abortSignal)),
      source: wanted,
    }),
    getNextCursor: (page) => page.next,
  });
  /** The search whose result is on screen: one still on its way has found nothing yet. */
  const shown = () => list.pages()[0]?.source ?? search();
  const current = () => list.pages()[0]?.source === search();
  const entries = createMemo(() => {
    const seen = new Set<string>();
    const items: T["items"][number][] = [];
    for (const page of list.pages()) {
      for (const entry of page.items) {
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        items.push(entry);
      }
    }
    return items;
  });
  return {
    list,
    entries,
    search,
    shown,
    current,
    ready: () => !enabled() || current(),
    error: () => !current() && list.error(),
    failed: () => !list.pages().length && !list.loading(),
    enable: () => setEnabled(true),
    retry: () => (enabled() ? void list.refresh() : setEnabled(true)),
  };
}

class MemberSearchError extends Error {}

/** The two paginated lists have separate requests but share one address and one Back/Forward operation. */
export function createGroupDirectory(initial: string, first: GroupDirectoryPage | null, open: OpenGroup | null, t: () => GroupsMessages) {
  const [source, setSource] = createSignal({ q: initial, member: open?.search ?? "", details: open?.details ?? false });
  const navigation = createNavigation({
    source,
    setSource(next) {
      if (next.q !== source().q) groups.enable();
      if (next.member !== source().member) members.enable();
      setSource(next);
    },
    href: (next) => groupsHref(next.q, open?.id, next),
    ready: (): boolean => groups.ready() && members.ready(),
    error: (): Error | null => {
      const error = members.error();
      return error ? new MemberSearchError(error.message, { cause: error }) : groups.error() || null;
    },
  });
  navigation.follow(({ searchParams }) => {
    const record = open?.record ? recordState(searchParams) : undefined;
    return { q: groupsSearch(searchParams), member: record?.search ?? "", details: record?.details ?? false };
  });
  // A rollback should leave the last rows behind the retry, without querying the previous address a second time.
  const memberFailure = () => navigation.failed()?.error instanceof MemberSearchError;
  const groupFailure = () => !!navigation.failed() && !memberFailure();
  const groups = searchList(
    () => source().q,
    first,
    groupFailure,
    async (search, cursor, signal) => {
      const response = await coreClient.admin.core.groups.$get(
        { query: { ...(search ? { q: search } : {}), ...(cursor ? { after: cursor } : {}) } },
        { init: { signal } },
      );
      if (!response.ok) throw new Error(t().loadFailed);
      return GroupDirectoryPageSchema.parse(await response.json());
    },
  );
  const members = searchList(
    () => source().member,
    open?.members ?? null,
    memberFailure,
    async (search, cursor, signal) => {
      if (!open?.record) throw new Error(t().groupMissing);
      const response = await coreClient.admin.core.groups[":id"].members.$get(
        { param: { id: open.id }, query: { ...(search ? { q: search } : {}), ...(cursor ? { after: cursor } : {}) } },
        { init: { signal } },
      );
      if (!response.ok) throw new Error(t().membersFailed);
      return GroupMembersPageSchema.parse(await response.json());
    },
  );
  return {
    groups: {
      ...groups,
      searchFor: (text: string) => navigation.navigate({ ...source(), q: text.trim() }, { replace: true }),
      failed: () => groups.failed() || groupFailure(),
      retry: () => (groupFailure() ? navigation.failed()?.retry() : groups.retry()),
    },
    members: {
      ...members,
      details: () => source().details,
      searchFor: (text: string) => navigation.navigate({ ...source(), member: text.trim() }, { replace: true }),
      show: (details: boolean) => navigation.navigate({ ...source(), details }, { replace: true }),
      failed: () => members.failed() || memberFailure(),
      retry: () => (memberFailure() ? navigation.failed()?.retry() : members.retry()),
    },
  };
}

export type MembersDirectory = ReturnType<typeof createGroupDirectory>["members"];
