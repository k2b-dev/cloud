import { query } from "@k2b/stdlib/solid";
import { createMemo } from "solid-js";
import { z } from "zod";
import { AdminApprovalSchema, AdminCodeSchema, AdminDecidedSchema, UnusedDatabaseSchema } from "../../../code/admin-list-contracts";
import { type CodeAreaQuery, codeAreaHref } from "./area";
import { postCodeAdmin, readCleanupPage } from "./client";
import { type CodeAreaData, type Loaded, ok } from "./data";

type Page<T> = { items: T[]; nextCursor: string | null };
const pageOf = <S extends z.ZodType>(item: S) => z.object({ items: z.array(item), nextCursor: z.string().nullable() });
const codes = pageOf(AdminCodeSchema);
const approvals = pageOf(AdminApprovalSchema);
const decisions = pageOf(AdminDecidedSchema);
const databases = pageOf(UnusedDatabaseSchema);

/** A row link carries the cursor that loaded it, even after sorting or filtering the loaded rows. */
function createPages<T>(
  list: CodeAreaQuery,
  first: Loaded<Page<T>> | undefined,
  key: (item: T) => string,
  read: (cursor: string, signal: AbortSignal) => Promise<Page<T>>,
) {
  const restoreKey = codeAreaHref(list);
  const paging = query.createInfinite<string, Page<T>, string>({
    source: () => restoreKey,
    enabled: () => ok(first),
    initial: { source: restoreKey, pages: ok(first) ? [first] : [] },
    loadPage: (_, { cursor, abortSignal }) => {
      if (!cursor) throw new Error("Missing continuation cursor");
      return read(cursor, abortSignal);
    },
    getNextCursor: (page) => page.nextCursor,
  });
  const loaded = createMemo(() => {
    const items: T[] = [];
    const cursors = new Map<string, string | undefined>();
    let after = list.after;
    for (const page of paging.pages()) {
      for (const row of page.items) {
        const id = key(row);
        if (cursors.has(id)) continue;
        cursors.set(id, after);
        items.push(row);
      }
      after = page.nextCursor ?? undefined;
    }
    return { items, cursors };
  });
  return { paging, restoreKey, items: () => loaded().items, afterFor: (id: string) => loaded().cursors.get(id) };
}

export const createAutomations = (list: CodeAreaQuery, first: CodeAreaData["codes"]) =>
  createPages(
    list,
    first,
    (row) => row.id,
    (cursor, signal) =>
      postCodeAdmin(
        "list",
        { list: "code", cursor, q: list.q, app: list.app, status: list.status, reported: list.view === "reports" || undefined },
        codes,
        signal,
      ),
  );

export const createApprovals = (list: CodeAreaQuery, first: CodeAreaData["approvals"] | CodeAreaData["decided"]) =>
  createPages<z.infer<typeof AdminApprovalSchema> | z.infer<typeof AdminDecidedSchema>>(
    list,
    first,
    (row) => row.versionId,
    (cursor, signal) =>
      list.tab === "decided"
        ? postCodeAdmin("list", { list: "decided", cursor, q: list.q }, decisions, signal)
        : postCodeAdmin("list", { list: "approvals", cursor, q: list.q }, approvals, signal),
  );

export const createCleanup = (list: CodeAreaQuery, first: CodeAreaData["cleanup"]) =>
  createPages(list, first, (row) => row.id, readCleanupPage);
export const createDatabases = (list: CodeAreaQuery, first: CodeAreaData["databases"]) =>
  createPages(
    list,
    first,
    (row) => row.codeId,
    (cursor, signal) => postCodeAdmin("list", { list: "databases", cursor }, databases, signal),
  );
