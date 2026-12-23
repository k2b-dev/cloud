import { documentNavigate, refreshCurrentPath } from "@k2b/ssr/nav";
import { apiClient } from "../../api/client";
import {
  type AdminBrowseResult,
  type AdminEntry,
  type ArchiveEntry,
  type Area,
  ErrorSchema,
  type FileEntry,
  type InventoryEntry,
} from "../../contracts";

type ResponseLike = { ok: boolean; json: () => Promise<unknown> };

/** A refused request in the server's words, or the fallback when it gave none it may show. */
export class AdminActionError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}
/** The page shows an older state than the server has: it reads again, so the next confirmation is for what is there now. */
const OUTDATED = new Set(["source_changed", "binding_changed", "location_key_required"]);

/** Reads a response: its body when it succeeded, else a failure in the server's words or the fallback. */
export const read = async <T>(response: ResponseLike, fallback: string): Promise<T> => {
  const body = await response.json().catch(() => null);
  if (response.ok) return body as T;
  const parsed = ErrorSchema.safeParse(body);
  throw new AdminActionError(
    parsed.success && parsed.data.code !== "unavailable" ? parsed.data.message : fallback,
    parsed.success ? parsed.data.code : undefined,
  );
};

/** Whether the operation finished or still runs: the outcome a toast names. */
export type Outcome = "done" | "pending";

/** Sends an action, reads its outcome and reads the page again, so every list and figure shows the new state. */
const act = async (request: () => Promise<ResponseLike>, fallback: string): Promise<Outcome> => {
  const body = await read<unknown>(await request(), fallback).catch((error: unknown) => {
    if (error instanceof AdminActionError && error.code && OUTDATED.has(error.code)) refreshCurrentPath();
    throw error;
  });
  refreshCurrentPath();
  return body && typeof body === "object" && "state" in body && body.state === "pending" ? "pending" : "done";
};

/** The storage of a row. Its key keeps a confirmed deed from another storage that has the same name by then. */
const target = (row: InventoryEntry) => ({ area: row.area, kind: row.kind, name: row.name, locationKey: row.locationKey });
/** What the page showed of an entry. A deletion for good confirms exactly this one, never what changed since. */
const shown = (entry: { entryId?: string; revision?: string }) => ({ entryId: entry.entryId, revision: entry.revision });
const identity = (row: InventoryEntry) => ({ area: row.area, kind: row.kind, identityId: row.identityId ?? "" });

/** The deeds of the storages, each one request; the screen asks first where a deed asks. */
export const storageActions = (fallback: string) => ({
  create: (row: InventoryEntry) => act(() => apiClient.admin.directories.create.$post({ json: identity(row) }), fallback),
  adopt: (row: InventoryEntry) => act(() => apiClient.admin.adopt.$post({ json: identity(row) }), fallback),
  retry: (operationId: string) => act(() => apiClient.admin.operations[":id"].retry.$post({ param: { id: operationId } }), fallback),
  archive: (row: InventoryEntry, archivePath: string) =>
    act(() => apiClient.admin.directories.archive.$post({ json: { ...target(row), archivePath } }), fallback),
  retire: (row: InventoryEntry) => act(() => apiClient.admin.directories.retire.$post({ json: target(row) }), fallback),
  deleteDirectory: (row: InventoryEntry) =>
    act(() => apiClient.admin.directories.delete.$post({ json: { ...target(row), ...shown(row), confirmPath: row.path } }), fallback),
  restore: (row: ArchiveEntry) =>
    act(() => apiClient.admin.archives[":id"].restore.$post({ param: { id: row.id }, json: { confirmPath: row.originalPath } }), fallback),
  deleteArchive: (row: ArchiveEntry) =>
    act(() => apiClient.admin.archives[":id"].$delete({ param: { id: row.id }, json: { confirmPath: row.path } }), fallback),
  deleteEntry: (browse: AdminBrowseResult, entry: AdminEntry) =>
    act(
      () =>
        apiClient.admin.entries.$delete({
          json: { ...locator(browse, entry), ...shown(entry), confirmPath: fullPath(browse, entry) },
        }),
      fallback,
    ),
  root: (kind: "refresh" | "rebuild", area: Area) =>
    act(
      () =>
        kind === "refresh"
          ? apiClient.admin.root.refresh.$post({ json: { area } })
          : apiClient.admin.root.rebuild.$post({ json: { area } }),
      fallback,
    ),
});

/** The full path of an entry in its storage, as a deletion asks it to be typed. */
export const fullPath = (browse: AdminBrowseResult, entry: FileEntry) => [browse.basePath, entry.path].filter(Boolean).join("/");

/** The locator of an entry, as versions and downloads take it. */
export const locator = (browse: AdminBrowseResult, entry: FileEntry) => ({
  area: browse.area,
  kind: browse.kind,
  name: browse.name,
  archiveId: browse.archiveId ?? undefined,
  path: entry.path,
  locationKey: browse.locationKey,
});

/** Starts the download of an entry: Filegate hands out a short lease the browser follows. */
export const downloadEntry = async (browse: AdminBrowseResult, entry: FileEntry, fallback: string) => {
  const lease = await read<{ url: string }>(await apiClient.admin.download.$post({ json: locator(browse, entry) }), fallback);
  documentNavigate(lease.url);
};
