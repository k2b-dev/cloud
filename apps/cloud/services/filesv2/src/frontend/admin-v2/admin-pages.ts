import { query } from "@k2b/stdlib/solid";
import { createMemo } from "solid-js";

// The middleware can refuse access before the typed route returns its success response.
export const lostAdminAccess = (response: { status: number }, signal: AbortSignal) =>
  !signal.aborted && (response.status === 401 || response.status === 403);

// A refresh replaces the server page. The old query and its requests leave with it.
export const createAdminPages = <T extends { id: string } | { path: string }>(
  initial: { items: T[]; next: string | null },
  after: string | undefined,
  fetchPage: (cursor: string, signal: AbortSignal) => Promise<{ items: T[]; next: string | null }>,
) => {
  // Each detail URL starts at the same cursor as the page that supplied its row.
  const pageOf = (page: typeof initial, cursor: string | undefined) => ({
    items: page.items.map((row) => ({ ...row, after: cursor })),
    next: page.next,
  });
  const paging = query.createInfinite<string | undefined, ReturnType<typeof pageOf>, string>({
    source: () => after,
    initial: { source: after, pages: [pageOf(initial, after)] },
    getNextCursor: (page) => page.next,
    // An empty cursor means that the server found nothing in time: the first page is asked for again.
    loadPage: async (_, { cursor, abortSignal }) =>
      cursor === undefined ? pageOf(initial, after) : pageOf(await fetchPage(cursor, abortSignal), cursor || undefined),
  });
  // Entries use their path within the current listing. Shares and archives have their own IDs. The same directory can
  // lie in two storage backends at once; both rows stay.
  const key = (row: T) => ("id" in row ? row.id : "backend" in row ? `${row.backend}:${row.path}` : row.path);
  const rows = createMemo(() => [...new Map(paging.pages().flatMap((page) => page.items.map((row) => [key(row), row] as const))).values()]);
  // A list opened at a cursor holds only the rest: how many rows it has says nothing about how many there are.
  return { paging, rows, fromStart: after === undefined };
};
