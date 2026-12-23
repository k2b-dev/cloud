import type { PaginationResponse } from "@k2b/cloud/contracts";
import { query } from "@k2b/stdlib/solid";
import { createMemo } from "solid-js";

type Page<Row> = { rows: Row[] | null; total: number; next: number | null };

/** A filter change replaces the island. Start at its server page, including for saved links. */
export function createActivityList<Row>(options: {
  source: string;
  page: number;
  size: number;
  maxPage: number;
  total: number;
  rows: Row[] | null;
  key: (row: Row) => string;
  load: (page: number, signal: AbortSignal) => Promise<{ rows: Row[]; pagination: PaginationResponse } | null>;
}) {
  const next = (page: number, more: boolean) => (more && page < options.maxPage ? page + 1 : null);
  const paging = query.createInfinite<string, Page<Row>, number>({
    source: () => options.source,
    initial: {
      source: options.source,
      pages: [
        {
          rows: options.rows,
          total: options.total,
          next: next(options.page, options.rows !== null && options.page * options.size < options.total),
        },
      ],
    },
    loadPage: async (_source, { cursor = options.page, abortSignal }) => {
      const result = await options.load(cursor, abortSignal);
      // A revoked grant or a removed batch invalidates the previously loaded rows too.
      if (!result) return { rows: null, total: 0, next: null };
      const { pagination, rows } = result;
      if (pagination.page !== cursor) throw new Error("Unexpected activity page");
      return { rows, total: pagination.total, next: next(cursor, pagination.has_next) };
    },
    getNextCursor: (page) => page.next,
  });
  const rows = createMemo(() => {
    const loaded = new Map<string, Row>();
    for (const page of paging.pages()) {
      if (!page.rows) return null;
      // An entry can move across a page boundary between two reads.
      for (const row of page.rows) loaded.set(options.key(row), row);
    }
    return [...loaded.values()];
  });
  return { paging, rows, total: () => paging.pages().at(-1)?.total ?? options.total };
}
