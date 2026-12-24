import { query } from "@k2b/stdlib/solid";
import { createMemo, createSignal, onCleanup } from "solid-js";

export type AiTablePage<T> = { items: T[]; page: number; perPage: number; total: number };

/** The server opens one batch, possibly in the middle of a filtered list. Changing the filters replaces the island. */
export function createAiTable<T>(
  initial: AiTablePage<T>,
  key: (row: T) => string,
  read: (page: number, signal: AbortSignal) => Promise<AiTablePage<T> | { status: number }>,
) {
  const [denied, setDenied] = createSignal(false);
  const leaving = new AbortController();
  onCleanup(() => leaving.abort());
  const load = async (page: number, signal: AbortSignal) => {
    const result = await read(page, signal);
    if ("status" in result) {
      if (!signal.aborted && [401, 403].includes(result.status)) setDenied(true);
      throw new Error(`Could not load page (${result.status})`);
    }
    if (result.page !== page || result.perPage !== initial.perPage) throw new Error("Unexpected result page");
    return result;
  };
  const next = query.createInfinite<number, AiTablePage<T>, number>({
    source: () => initial.page,
    initial: { source: initial.page, pages: [initial] },
    getNextCursor: (last) => (last.page * last.perPage < last.total ? last.page + 1 : null),
    loadPage: (first, { cursor, abortSignal }) => load(cursor ?? first, abortSignal),
  });
  const [before, setBefore] = createSignal<AiTablePage<T>[]>([]);
  const start = () => before()[0]?.page ?? initial.page;
  const loaded = createMemo(() => {
    const rows: T[] = [];
    const pages = new Map<string, number>();
    // Keep the address of the batch that provided the row even if a concurrent edit moves it across a boundary.
    for (const batch of [...before(), ...next.pages()]) {
      for (const row of batch.items) {
        const id = key(row);
        if (pages.has(id)) continue;
        pages.set(id, batch.page);
        rows.push(row);
      }
    }
    return { rows, pages };
  });
  return {
    denied,
    total: initial.total,
    rows: () => loaded().rows,
    pageOf: (row: T) => loaded().pages.get(key(row)) ?? initial.page,
    paging: {
      ...next,
      hasPrevious: () => start() > 1,
      loadPrevious: async () => {
        const previous = await load(start() - 1, leaving.signal);
        setBefore((current) => [previous, ...current]);
      },
    },
  };
}
