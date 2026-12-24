import { fileIcons } from "@k2b/stdlib";
import { getFileViewPreviewKind } from "@k2b/ui";
import { apiClient } from "../api/client";
import { type DownloadIntent, type DownloadLease, ErrorSchema, type FileEntry } from "../contracts";

export const fileIcon = (entry: FileEntry) =>
  `ti ${fileIcons.getFileIcon({ name: entry.name, type: entry.directory ? "directory" : "file" })}`;
export const previewFile = (entry: FileEntry) => ({ path: entry.path, size: entry.size, mediaType: mimeType(entry.name) });
export const previewKind = (entry: FileEntry) => {
  if (entry.directory) return null;
  // A video streams from its lease through range requests, so its size never bounds the preview.
  if (getFileViewPreviewKind({ path: entry.path, mediaType: mimeType(entry.name) }) === "video") return "video";
  return getFileViewPreviewKind(previewFile(entry));
};
function mimeType(name: string) {
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  const types: Record<string, string> = {
    pdf: "application/pdf",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml",
    avif: "image/avif",
    mp4: "video/mp4",
    m4v: "video/x-m4v",
    mov: "video/quicktime",
    ogv: "video/ogg",
    webm: "video/webm",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    ogg: "audio/ogg",
    md: "text/markdown",
    txt: "text/plain",
    json: "application/json",
    csv: "text/csv",
  };
  return types[extension];
}
export class FilesApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "FilesApiError";
  }
}
export async function apiFailure(response: { json: () => Promise<unknown>; status?: number }, fallback: string): Promise<never> {
  const error = ErrorSchema.safeParse(await response.json().catch(() => null));
  if (error.success) throw new FilesApiError(error.data.code, error.data.message, response.status);
  // A denial from middleware may arrive without a Files error envelope.
  if (response.status === 401 || response.status === 403) throw new FilesApiError("forbidden", fallback, response.status);
  throw new Error(fallback);
}
/**
 * An address the browser itself follows: a tab, a download, a picture or a video. `intent` `download` when the person
 * saves the file, `preview` for the small one in its details; everything else opens it, and their recent entries say so.
 */
export async function contentLease(baseId: string, path: string, signal: AbortSignal, fallback: string, intent: DownloadIntent = "open") {
  const response = await apiClient.bases[":baseId"].download.$post({ param: { baseId }, json: { path, intent } }, { init: { signal } });
  if (!response.ok) return apiFailure(response, fallback);
  return checkedLease(await response.json(), fallback);
}

export function checkedLease(lease: DownloadLease, fallback: string) {
  const url = new URL(lease.url);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || lease.method !== "GET") throw new Error(fallback);
  return lease;
}

/** The stable page address of a stored PDF in the browser's viewer; its last segment is the file name the viewer shows. */
export const inlinePdfHref = (baseId: string, path: string) =>
  `/app/filesv2/pdf/${encodeURIComponent(baseId)}/${path.split("/").map(encodeURIComponent).join("/")}`;

/**
 * The bytes a viewer or editor shows, served by Cloud with the read right of a download. A page may not read them from a
 * lease: the storage usually has an origin of its own, and a browser refuses that read unless its operator set up CORS.
 * `preview` for what stands beside a list: the person did not open the file.
 */
export async function readContent(
  baseId: string,
  path: string,
  signal: AbortSignal,
  fallback: string,
  intent: Exclude<DownloadIntent, "download"> = "open",
) {
  // Offline, or cut off midway: what the browser says then is English and names no file.
  const unread = (error: unknown): never => {
    throw signal.aborted ? error : new Error(fallback);
  };
  const response = await apiClient.bases[":baseId"].content
    .$post({ param: { baseId }, json: { path, intent } }, { init: { signal } })
    .catch(unread);
  if (!response.ok) return apiFailure(response, fallback);
  return new Response(await response.blob().catch(unread), { headers: response.headers });
}
