import { query } from "@k2b/stdlib/solid";
import { createMemo, createSignal, onCleanup } from "solid-js";

/** Admin links can open in the middle of a result. Filters replace the island and its anchored query. */
export function createTablePages<Page extends { page: number; hasMore: boolean }>(
  initial: Page,
  read: (page: number, signal: AbortSignal) => Promise<Page>,
) {
  const leaving = new AbortController();
  onCleanup(() => leaving.abort());
  const next = query.createInfinite<number, Page, number>({
    source: () => initial.page,
    initial: { source: initial.page, pages: [initial] },
    getNextCursor: (last) => (last.hasMore ? last.page + 1 : null),
    loadPage: (first, { cursor, abortSignal }) => read(cursor ?? first, abortSignal),
  });
  const [before, setBefore] = createSignal<Page[]>([]);
  const start = () => before()[0]?.page ?? initial.page;
  return {
    pages: createMemo(() => [...before(), ...next.pages()]),
    paging: {
      ...next,
      hasPrevious: () => start() > 1,
      loadPrevious: async () => {
        const previous = await read(start() - 1, leaving.signal);
        setBefore((current) => [previous, ...current]);
      },
    },
  };
}
