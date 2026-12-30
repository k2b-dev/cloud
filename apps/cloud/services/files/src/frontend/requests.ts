import type { AccessEntry } from "@k2b/cloud/contracts";
import { z } from "zod";
import { apiClient } from "../api/client";
import {
  AccessEntrySchema,
  type BlankFile,
  type ChangeStorage,
  type CreateStorage,
  DeletionPreviewSchema,
  type Entry,
  EntrySchema,
  FOLDER_VIEW_LIMIT,
  type FolderView,
  FolderViewSchema,
  FreeNameSchema,
  type Storage,
  StorageChangedSchema,
  StorageListSchema,
  type StoragePrincipal,
  StorageSchema,
} from "../contracts";
import type { FilesMessages } from "./messages";
import type { Place } from "./place";

/** What went wrong with one request; `code` is the server's, `null` when it did not answer or answered with no reason. */
export type Problem = {
  status: number;
  code: string | null;
  message: string | null;
  /** The storage that is there already, when a new one is refused because of it. */
  storage?: string | null;
};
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
  if (!response.ok)
    return {
      ok: false,
      problem: { status: response.status, code: text(body, "code"), message: text(body, "message"), storage: text(body, "storage") },
    };
  return { ok: true, data: read(body) };
};

/** Whether the answer says that the person may not see this (any more). Missing and forbidden are one answer here. */
export const isGone = (status: number) => status === 401 || status === 403 || status === 404;

/** Whether nobody knows if the request was carried out: no answer came, or the server broke off. */
export const isUnsure = (status: number) => status === 0 || status >= 500;

/** Whether the same request can work a little later. Every other refusal stays the same until something else changes. */
export const canRetry = ({ status, code }: Problem) => isUnsure(status) || status === 429 || code === "ACCESS_BUSY" || code === "BUSY";

/**
 * Why a request failed, in the language of the page. Files itself answers in that language and with a code. What stands
 * in front of it (the sign-in, the limit of requests, the access to the application) answers in English, and so does a
 * fault inside, so those have words here.
 */
export const reasonOf = (t: FilesMessages, { status, code, message }: Problem): string => {
  if (status === 0) return t.noConnection;
  if (status === 429) return t.tooManyRequests;
  if (code === "app_access_denied") return t.noFiles;
  if (code && code !== "INTERNAL" && message) return message;
  return status === 401 ? t.signedOut : status >= 500 ? t.brokeOff : t.refused;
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

const storage = (body: unknown): Storage => StorageSchema.parse(body);
const done = () => null;
const list: (body: unknown) => AccessEntry[] = (body) => z.array(AccessEntrySchema).parse(body);

export const createStorage = (input: CreateStorage) => answer(apiClient.storages.$post({ json: input }), storage);
/** Also a deleted one, for those who manage it. */
export const readStorage = (id: string) => answer(apiClient.storages[":id"].$get({ param: { id } }), storage);
/** Answers the name and the icon that the server found there. */
export const changeStorage = (id: string, change: ChangeStorage) =>
  answer(apiClient.storages[":id"].$patch({ param: { id }, json: change }), (body) => StorageChangedSchema.parse(body).before);
export const previewDeletion = (id: string) =>
  answer(apiClient.storages[":id"]["deletion-preview"].$get({ param: { id } }), (body) => DeletionPreviewSchema.parse(body).files);
export const deleteStorage = (id: string) => answer(apiClient.storages[":id"].$delete({ param: { id } }), done);
export const restoreStorage = (id: string) => answer(apiClient.storages[":id"].restore.$post({ param: { id } }), done);
export const readAccess = (id: string) => answer(apiClient.storages[":id"].access.$get({ param: { id } }), list);
export const grantAccess = (id: string, principal: StoragePrincipal, permission: Storage["permission"]) =>
  answer(apiClient.storages[":id"].access.$post({ param: { id }, json: { principal, permission } }), (body) =>
    AccessEntrySchema.parse(body),
  );
export const changeAccess = (id: string, accessId: string, permission: Storage["permission"]) =>
  answer(apiClient.storages[":id"].access[":accessId"].$patch({ param: { id, accessId }, json: { permission } }), done);
export const removeAccess = (id: string, accessId: string) =>
  answer(apiClient.storages[":id"].access[":accessId"].$delete({ param: { id, accessId } }), done);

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
