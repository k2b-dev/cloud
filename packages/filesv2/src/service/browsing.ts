import { createHash } from "node:crypto";
import type { ListingOptions } from "@k2b/filegate";
import { z } from "zod";
import { type BrowseOptions, BrowseOptionsSchema, SEARCH_SORTS, type SearchSort } from "../contracts";
import { openCursor, sealCursor } from "./cursor-seal";
import { FilesError } from "./errors";

const cursorSchema = z.object({
  phase: z.enum(["all", "files", "directories"]),
  after: z.string().optional(),
  /** A search's total from its first page; Filegate keeps one observation for all pages of a query. */
  total: z.number().int().min(0).nullable().optional(),
  truncated: z.boolean().optional(),
});
export type BrowseInput = Partial<BrowseOptions> & { after?: string };
/** Searches also sort by relevance; a relevance page never groups folders and ignores order. */
export type PageInput = Omit<BrowseInput, "sort"> & { sort?: SearchSort };
const PageOptionsSchema = BrowseOptionsSchema.extend({ sort: z.enum(SEARCH_SORTS).default("name") });

/** At most two reads join the directory/file boundary. Filegate cursors bind their limit:
 * keep it fixed and allow at most 2 * pageSize - 1 entries on this one boundary page. */
export async function browsePage<T>(
  input: PageInput,
  scope: string,
  fetchPage: (
    options: Pick<ListingOptions, "sort" | "order" | "type" | "after" | "limit">,
  ) => Promise<{ items: T[]; next?: string | null; total?: number | null; truncated?: boolean }>,
  pageSize = 50,
): Promise<{ items: T[]; next: string | null; total: number | null; truncated: boolean }> {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) throw new FilesError("invalid_input");
  const options = PageOptionsSchema.parse(input);
  const key = createHash("sha256")
    .update(JSON.stringify([scope, options.sort, options.order, options.type, options.groupFolders, pageSize]))
    .digest("hex");
  const grouped = options.type === "all" && options.groupFolders && options.sort !== "relevance";
  let phase = grouped ? ("directories" as const) : options.type;
  let after: string | undefined;
  let total: number | null | undefined;
  let truncated = false;
  if (input.after) {
    try {
      // sealed for this listing (`key`): one of another listing, or changed, does not open
      const cursor = cursorSchema.parse(openCursor(input.after, key));
      if (grouped ? cursor.phase === "all" : cursor.phase !== options.type) throw new Error("query changed");
      phase = cursor.phase;
      after = cursor.after;
      total = cursor.total ?? null;
      truncated = cursor.truncated ?? false;
    } catch {
      throw new FilesError("cursor_invalid", 409);
    }
  }
  let page = await fetchPage({ sort: options.sort, order: options.order, type: phase, after, limit: pageSize });
  if (grouped && phase === "directories" && !page.next && page.items.length < pageSize) {
    phase = "files";
    const files = await fetchPage({ sort: options.sort, order: options.order, type: phase, limit: pageSize });
    page = { items: [...page.items, ...files.items], next: files.next };
  }
  // Two grouped phases are two Filegate queries; only one ungrouped query reports a total for the whole result.
  // Continuations keep the first page's total, so fetchPage only has to compute it without a cursor.
  if (total === undefined) {
    total = grouped ? null : (page.total ?? null);
    truncated = !grouped && !!page.truncated;
  }
  const nextPhase = page.next ? phase : grouped && phase === "directories" ? "files" : null;
  return {
    items: page.items,
    next: nextPhase ? sealCursor({ phase: nextPhase, ...(page.next ? { after: page.next } : {}), total, truncated }, key) : null,
    total,
    truncated,
  };
}
