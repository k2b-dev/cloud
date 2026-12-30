import { onCleanup } from "solid-js";
import { apiClient } from "../api/client";
import {
  type BlankFile,
  type Entry,
  EntrySchema,
  FOLDER_VIEW_LIMIT,
  type FolderView,
  FolderViewSchema,
  FreeNameSchema,
  type Storage,
  StorageListSchema,
} from "../contracts";
import type { Place } from "./place";

/** What went wrong with one request; `code` is the server's, `null` when it did not answer or answered with no reason. */
export type Problem = { status: number; code: string | null; message: string | null };
export type Answer<T> = { ok: true; data: T } | { ok: false; problem: Problem };

const text = (value: unknown, key: string) =>
  value && typeof value === "object" && key in value
    ? ((found) => (typeof found === "string" ? found : null))((value as Record<string, unknown>)[key])
    : null;

/** What the typed client and `fetch` answer alike. */
type Reply = Pick<Response, "ok" | "status"> & { json(): Promise<unknown> };

const answer = async <T>(sent: Promise<Reply>, read: (body: unknown) => T): Promise<Answer<T>> => {
  let response: Reply;
  let body: unknown;
  try {
    response = await sent;
    body = await response.json();
  } catch {
    return { ok: false, problem: { status: 0, code: null, message: null } };
  }
  if (!response.ok) return { ok: false, problem: { status: response.status, code: text(body, "code"), message: text(body, "message") } };
  return { ok: true, data: read(body) };
};

/** Whether the answer says that the person may not see this (any more). Missing and forbidden are one answer here. */
export const isGone = (status: number) => status === 401 || status === 403 || status === 404;

/**
 * Asks until Cloud has answered, each time a little later. For what a person may no longer see or do: nobody would
 * notice that such a question got no answer. `ask` says whether it did, and a new question takes the place of the old.
 */
export const persistent = (ask: () => Promise<boolean>) => {
  let turn = 0;
  onCleanup(() => turn++);
  return async () => {
    const own = ++turn;
    for (let wait = 1_000; !(await ask()) && own === turn; wait = Math.min(wait * 2, 15_000)) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (own !== turn) return;
    }
  };
};

/** The first page comes quickly; the rest of a long folder comes in few large ones. */
export const FIRST_PAGE = 200;

/** One page of a folder; `null` when there is nothing here for this person. Throws when Cloud does not answer. */
export const loadFolder = async (
  id: string,
  { sort, direction }: Pick<Place, "sort" | "direction">,
  cursor: string | undefined,
  signal: AbortSignal,
): Promise<FolderView | null> => {
  const response = await apiClient.entries[":id"].view.$get(
    { param: { id }, query: { sort, direction, limit: String(cursor ? FOLDER_VIEW_LIMIT : FIRST_PAGE), ...(cursor ? { cursor } : {}) } },
    { init: { signal } },
  );
  if (isGone(response.status)) return null;
  if (!response.ok) throw new Error(`folder ${response.status}`);
  return FolderViewSchema.parse(await response.json());
};

export const loadStorages = async (signal: AbortSignal): Promise<Storage[]> => {
  const storages: Storage[] = [];
  for (let cursor: string | undefined; ; ) {
    const response = await apiClient.storages.$get({ query: { limit: "200", ...(cursor ? { cursor } : {}) } }, { init: { signal } });
    if (isGone(response.status)) return [];
    if (!response.ok) throw new Error(`storages ${response.status}`);
    const page = StorageListSchema.parse(await response.json());
    storages.push(...page.items);
    if (!page.nextCursor) return storages;
    cursor = page.nextCursor;
  }
};

const entry = (body: unknown): Entry => EntrySchema.parse(body);

export const freeName = (folderId: string, name: string) =>
  answer(
    apiClient.entries[":id"]["free-name"].$get({ param: { id: folderId }, query: { name } }),
    (body) => FreeNameSchema.parse(body).name,
  );
export const createFolder = (folderId: string, name: string) =>
  answer(apiClient.entries[":id"].folders.$post({ param: { id: folderId }, json: { name } }), entry);
export const createBlankFile = (folderId: string, input: BlankFile) =>
  answer(apiClient.entries[":id"]["blank-files"].$post({ param: { id: folderId }, json: input }), entry);
export const renameEntry = (id: string, name: string) => answer(apiClient.entries[":id"].$patch({ param: { id }, json: { name } }), entry);
export const readEntry = (id: string) => answer(apiClient.entries[":id"].$get({ param: { id } }), entry);
/** The content is the body itself, which the typed client does not know. */
export const uploadFile = (folderId: string, name: string, file: File, signal: AbortSignal) =>
  answer(
    fetch(`/api/files/entries/${encodeURIComponent(folderId)}/files?${new URLSearchParams({ name })}`, {
      method: "POST",
      body: file,
      signal,
    }),
    entry,
  );
