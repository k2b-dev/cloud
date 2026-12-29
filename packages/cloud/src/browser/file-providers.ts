import { checkMimeType, getMimeType } from "@k2b/stdlib/browser";
import { invokeCapabilityWithDataSchema, listCapabilityCatalog } from "../capabilities/client";
import { readCapabilityResponse } from "../capabilities/response";
import { transferCapabilityStream } from "../capabilities/streams";
import type { CapabilityCatalogApp, CapabilityClientError, CapabilityHttpOptions } from "../capabilities/types";
import { CapabilityErrorSchema, capabilityResultSchema } from "../contracts/capability-calls";
import type { CapabilityStream } from "../contracts/capability-streams";
import { CapabilityStreamStatusSchema } from "../contracts/capability-streams";
import {
  type FileProviderContext,
  type FileProviderEntry,
  type FileProviderEntryPart,
  type FileProviderEntryPreview,
  FileProviderEntryPreviewSchema,
  type FileProviderIssue,
  FileProviderListDataSchema,
  FileProviderReadDataSchema,
  FileProviderSaveDataSchema,
  FileProviderSaveInputSchema,
  fileProviderAcceptsContext,
  fileProviderEntryParts,
  fileProviderIssues,
  fileProviderListsRecent,
  fileProviderSearchesTree,
} from "../contracts/file-provider";
import { LOCALE_HEADER } from "../shared/locale";
import { beginAppAction } from "./app-actions";
import { FileProviderError } from "./file-provider-error";

export { FileProviderError } from "./file-provider-error";

/** One live application whose catalog manifest offers files, reduced to what choosing a file needs. */
export type FileProviderSource = {
  appId: string;
  name: string;
  icon: string;
  list: string;
  context: boolean;
  /** Whether a name filter can also search every folder below the open one (`scope: "tree"`). */
  tree: boolean;
  /** Whether it lists the files the person used last (`recent: true`). */
  recent: boolean;
  /** The optional parts of an entry that the provider declares; the others are left out of its entries. */
  parts: readonly FileProviderEntryPart[];
  read: string;
  /** The provider's read limit; a consumer combines it with its own. */
  maxBytes: number;
  /** The provider's `save` Action and its write limit, when it stores new files. */
  save?: { id: string; maxBytes: number };
};

export type FileProviderCaller = Pick<CapabilityHttpOptions, "fetch" | "baseUrl"> & { locale: string };

/** The page size the chooser asks for; the contract allows 1 to 100. */
export const FILE_PROVIDER_PAGE_SIZE = 50;
/** At most this many provider reads run at the same time. */
export const FILE_PROVIDER_PARALLEL_READS = 3;

/**
 * Control characters, path separators, and the bidi marks, embeddings, overrides, and isolates (U+061C, U+200E, U+200F,
 * U+202A–U+202E, U+2066–U+2069) that make a name such as `invoice\u202Efdp.exe` look like `invoiceexe.pdf`.
 */
const UNSAFE_NAME_CHARACTERS = /[\u0000-\u001f\u007f-\u009f/\\\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const utf8 = new TextEncoder();
const byteLength = (value: string) => utf8.encode(value).byteLength;

/**
 * A provider's file name as the chooser shows and returns it: without control characters, path separators, and bidi
 * controls, at most 255 UTF-8 bytes with its extension kept, and `file` when nothing is left. Show it as text only.
 */
export const safeFileName = (name: string): string => {
  const cleaned = name.replace(UNSAFE_NAME_CHARACTERS, "").trim();
  if (cleaned === "" || cleaned === "." || cleaned === "..") return "file";
  if (byteLength(cleaned) <= 255) return cleaned;
  const dot = cleaned.lastIndexOf(".");
  const extension = dot > 0 && byteLength(cleaned.slice(dot)) <= 32 ? cleaned.slice(dot) : "";
  let stem = "";
  let used = byteLength(extension);
  // Whole code points only, so a cut never leaves half a character.
  for (const character of cleaned.slice(0, cleaned.length - extension.length)) {
    used += byteLength(character);
    if (used > 255) break;
    stem += character;
  }
  return `${stem.trimEnd()}${extension}`;
};

/** A tree-search hit's location without control characters and bidi controls; `/` stays, it separates the levels. */
const safeLocation = (location: string): string =>
  location.replace(/[\u0000-\u001f\u007f-\u009f\\\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();

/**
 * The address of an entry's picture, or `undefined` for one the page must not load. The address is another application's
 * input: only a path below that application's own `/api/<id>/`, `/app/<id>/` or `/public/<id>/` passes, written as the
 * browser requests it. A path that hides a dot, a slash, a backslash, a percent sign or a control character behind an
 * escape is refused too, because a server may decode it into another path; a query may hold any escape.
 */
export const providerThumbnailHref = (href: unknown, appId: string): string | undefined => {
  const parsed = FileProviderEntryPreviewSchema.shape.thumbnailHref.safeParse(href);
  if (!parsed.data || /[^\x21-\x7e]|[\\#]/.test(parsed.data)) return undefined;
  const url = URL.canParse(parsed.data, "https://cloud.invalid") ? new URL(parsed.data, "https://cloud.invalid") : undefined;
  if (url?.origin !== "https://cloud.invalid" || url.pathname + url.search !== parsed.data) return undefined;
  if (/%(?:[01][0-9a-f]|2[5ef]|5c|7f)/i.test(url.pathname)) return undefined;
  const own = [`/api/${appId}/`, `/app/${appId}/`, `/public/${appId}/`];
  return own.some((prefix) => url.pathname.startsWith(prefix) && url.pathname.length > prefix.length) ? parsed.data : undefined;
};

/** An entry's short line as plain text on one line, without control characters and bidi controls. */
const safeDetail = (detail: unknown): string | undefined => {
  const parsed = FileProviderEntryPreviewSchema.shape.detail.safeParse(detail);
  const line = parsed.data
    ?.replace(/\s+/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .trim();
  return line || undefined;
};

const ICON = /^ti(?: ti-[a-z0-9-]{1,60}){1,2}$/;
/** Icons come from other applications; only a Tabler icon class may reach the DOM, never arbitrary classes. */
export const providerIcon = (icon: string | undefined, fallback: string): string => (icon && ICON.test(icon) ? icon : fallback);

const options = (caller: FileProviderCaller): CapabilityHttpOptions => ({
  fetch: caller.fetch,
  baseUrl: caller.baseUrl,
  headers: { [LOCALE_HEADER]: caller.locale },
});

const failure = (error: CapabilityClientError): FileProviderError =>
  new FileProviderError(error.code, error.message, typeof navigator !== "undefined" && navigator.onLine === false ? 0 : error.status);

/** One unreadable manifest leaves out that application, not the whole list. */
const issuesOf = (app: CapabilityCatalogApp): FileProviderIssue[] | null => {
  try {
    return fileProviderIssues(app.manifest);
  } catch {
    return null;
  }
};

const partsOf = (app: CapabilityCatalogApp): FileProviderEntryPart[] => {
  try {
    return fileProviderEntryParts(app.manifest);
  } catch {
    return [];
  }
};

const optsIn = (app: CapabilityCatalogApp, check: (manifest: CapabilityCatalogApp["manifest"]) => boolean): boolean => {
  try {
    return check(app.manifest);
  } catch {
    return false;
  }
};

/**
 * Keeps the catalog apps that offer files with a usable `list` and `read`. Core already drops invalid declarations;
 * the check repeats here because a manifest from another Cloud release may name an operation this reader left out.
 */
export const fileProviderSources = (apps: readonly CapabilityCatalogApp[], locale: string): FileProviderSource[] =>
  apps
    .flatMap((app) => {
      const declaration = app.manifest.fileProvider;
      const issues = declaration ? issuesOf(app) : null;
      if (!declaration || !issues || issues.some((issue) => issue.function !== "save")) return [];
      const read = app.manifest.queries.find((query) => query.localId === declaration.read);
      if (!read?.stream) return [];
      // A `save` that does not fit leaves a provider to choose from, not one to save into.
      const save = issues.length === 0 ? app.manifest.actions.find((action) => action.localId === declaration.save) : undefined;
      return [
        {
          appId: app.appId,
          // A provider may name its own source, such as "Scanner"; Core already localized it like the app name.
          name: declaration.title ?? app.appName,
          icon: providerIcon(declaration.icon, providerIcon(app.appIcon, "ti ti-folders")),
          list: declaration.list,
          context: optsIn(app, fileProviderAcceptsContext),
          tree: optsIn(app, fileProviderSearchesTree),
          recent: optsIn(app, fileProviderListsRecent),
          parts: partsOf(app),
          read: declaration.read,
          maxBytes: read.stream.maxBytes,
          ...(save?.stream ? { save: { id: save.localId, maxBytes: save.stream.maxBytes } } : {}),
        },
      ];
    })
    .sort((a, b) => a.name.localeCompare(b.name, locale));

/**
 * Reads every catalog page; the catalog is the only discovery, there is no provider route. A refusal keeps its status
 * (401 or 403), so the page's file choosing can tell a visitor without providers from a failed load.
 */
export const loadFileProviders = async (caller: FileProviderCaller, signal?: AbortSignal): Promise<FileProviderSource[]> => {
  const apps: CapabilityCatalogApp[] = [];
  let cursor: string | undefined;
  do {
    const result = await listCapabilityCatalog({ ...options(caller), limit: 25, cursor, signal });
    if (!result.ok) throw failure(result.error);
    apps.push(...result.data.apps);
    const next = result.data.page.hasMore ? result.data.page.nextCursor : undefined;
    if (next && cursor && next <= cursor) throw new FileProviderError("INVALID_APP_RESPONSE", "Invalid catalog cursor", 502);
    cursor = next;
  } while (cursor);
  return fileProviderSources(apps, caller.locale);
};

/** `incomplete`: a tree search left out folders it could not search; see `FileProviderListDataSchema`. */
export type FileProviderPage = {
  items: (FileProviderEntry & FileProviderEntryPreview)[];
  next: string | null;
  writable: boolean;
  incomplete: boolean;
};

/** One folder page. Without `parent` it is the provider's root; `recent` lists the files used last instead of a folder. */
export const listProviderFolder = async (
  provider: FileProviderSource,
  input: { parent?: string; query?: string; cursor?: string; context?: FileProviderContext; tree?: boolean; recent?: boolean },
  caller: FileProviderCaller,
  signal?: AbortSignal,
): Promise<FileProviderPage> => {
  const result = await invokeCapabilityWithDataSchema(
    {
      appId: provider.appId,
      capabilityId: provider.list,
      kind: "query",
      input: {
        ...(input.parent === undefined ? {} : { parent: input.parent }),
        ...(input.query ? { query: input.query } : {}),
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        ...(provider.context === true && input.context !== undefined ? { context: input.context } : {}),
        ...(provider.tree === true && input.tree === true && input.query ? { scope: "tree" } : {}),
        ...(provider.recent === true && input.recent === true ? { recent: true } : {}),
        limit: FILE_PROVIDER_PAGE_SIZE,
      },
      signal,
    },
    FileProviderListDataSchema,
    options(caller),
  );
  if (!result.ok) throw failure(result.error);
  // A location is display text from another application, cleaned like a name but keeping its " / " separators.
  const items = result.data.data.items.map(({ location, thumbnailHref, detail, ...entry }) => {
    const where = location === undefined ? "" : safeLocation(location);
    const picture = provider.parts.includes("thumbnailHref") ? providerThumbnailHref(thumbnailHref, provider.appId) : undefined;
    const line = provider.parts.includes("detail") ? safeDetail(detail) : undefined;
    return {
      ...entry,
      name: safeFileName(entry.name),
      ...(where ? { location: where } : {}),
      ...(picture ? { thumbnailHref: picture } : {}),
      ...(line ? { detail: line } : {}),
    };
  });
  return { items, next: result.data.data.next, writable: result.data.data.writable, incomplete: result.data.data.incomplete === true };
};

export type EntryProblem = "type" | "size";

/** Why a file cannot be chosen: its type does not match `accept`, or it is larger than the effective limit. */
export const entryProblem = (entry: FileProviderEntry, accept: string | undefined, maxBytes: number): EntryProblem | undefined => {
  if (entry.kind === "folder") return undefined;
  if (accept && !checkMimeType(new File([], entry.name, { type: entry.mediaType ?? "" }), accept)) return "type";
  if (entry.size > maxBytes) return "size";
  return undefined;
};

const OCTET_STREAM = "application/octet-stream";
const ascii = (bytes: Uint8Array, from: number, text: string) =>
  [...text].every((char, index) => bytes[from + index] === char.charCodeAt(0));
const brand = (bytes: Uint8Array, ...brands: string[]) => ascii(bytes, 4, "ftyp") && brands.some((value) => ascii(bytes, 8, value));

const OFFICE_ZIP = [
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation",
  "application/epub+zip",
  "application/x-zip-compressed",
];
const OFFICE_LEGACY = ["application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint", "application/vnd.ms-outlook"];

/**
 * Types the first bytes can prove, with the extensions an `accept` may name them by and the declared types the same
 * bytes also fit, such as a Word document in a ZIP container.
 */
const SIGNATURES: { type: string; extensions: string[]; also?: string[]; matches: (bytes: Uint8Array) => boolean }[] = [
  { type: "image/png", extensions: [".png"], matches: (b) => ascii(b, 0, "\x89PNG\r\n\x1a\n") },
  {
    type: "image/jpeg",
    extensions: [".jpg", ".jpeg"],
    also: ["image/jpg", "image/pjpeg"],
    matches: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  { type: "image/gif", extensions: [".gif"], matches: (b) => ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a") },
  { type: "image/webp", extensions: [".webp"], matches: (b) => ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP") },
  { type: "image/avif", extensions: [".avif"], matches: (b) => brand(b, "avif", "avis") },
  {
    type: "image/heic",
    extensions: [".heic", ".heif"],
    also: ["image/heif", "image/heic-sequence", "image/heif-sequence"],
    matches: (b) => brand(b, "heic", "heix", "heim", "heis", "hevc"),
  },
  { type: "image/heif", extensions: [".heif"], also: ["image/heic", "image/heif-sequence"], matches: (b) => brand(b, "mif1", "msf1") },
  { type: "image/tiff", extensions: [".tif", ".tiff"], matches: (b) => ascii(b, 0, "II*\0") || ascii(b, 0, "MM\0*") },
  { type: "image/bmp", extensions: [".bmp"], also: ["image/x-ms-bmp"], matches: (b) => ascii(b, 0, "BM") },
  { type: "image/x-icon", extensions: [".ico"], also: ["image/vnd.microsoft.icon"], matches: (b) => ascii(b, 0, "\0\0\x01\0") },
  { type: "application/pdf", extensions: [".pdf"], matches: (b) => ascii(b, 0, "%PDF-") },
  { type: "application/zip", extensions: [".zip"], also: OFFICE_ZIP, matches: (b) => ascii(b, 0, "PK\x03\x04") },
  {
    type: "application/x-cfb",
    extensions: [".doc", ".xls", ".ppt", ".msg"],
    also: OFFICE_LEGACY,
    matches: (b) => ascii(b, 0, "\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"),
  },
  { type: "video/quicktime", extensions: [".mov"], also: ["video/mp4"], matches: (b) => brand(b, "qt  ") },
  { type: "audio/mp4", extensions: [".m4a"], also: ["audio/x-m4a", "audio/m4a", "video/mp4"], matches: (b) => brand(b, "M4A ") },
  {
    type: "video/mp4",
    extensions: [".mp4", ".m4v"],
    also: ["video/x-m4v", "video/m4v", "audio/mp4", "audio/x-m4a", "video/quicktime", "video/3gpp", "audio/3gpp"],
    matches: (b) => ascii(b, 4, "ftyp"),
  },
  {
    type: "video/webm",
    extensions: [".webm", ".mkv"],
    also: ["audio/webm", "video/x-matroska", "audio/x-matroska"],
    matches: (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3,
  },
  {
    type: "audio/aac",
    extensions: [".aac"],
    also: ["audio/x-aac", "audio/aacp"],
    matches: (b) => b[0] === 0xff && ((b[1] ?? 0) & 0xf6) === 0xf0,
  },
  {
    type: "audio/mpeg",
    extensions: [".mp3"],
    also: ["audio/mp3"],
    matches: (b) => ascii(b, 0, "ID3") || (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0),
  },
  {
    type: "audio/wav",
    extensions: [".wav"],
    also: ["audio/x-wav", "audio/wave", "audio/vnd.wave"],
    matches: (b) => ascii(b, 0, "RIFF") && ascii(b, 8, "WAVE"),
  },
  {
    type: "audio/ogg",
    extensions: [".ogg", ".oga", ".opus"],
    also: ["video/ogg", "application/ogg", "audio/opus"],
    matches: (b) => ascii(b, 0, "OggS"),
  },
  { type: "audio/flac", extensions: [".flac"], also: ["audio/x-flac"], matches: (b) => ascii(b, 0, "fLaC") },
];
/** How many first bytes `verifiedMediaType` reads. */
export const MEDIA_TYPE_HEAD_BYTES = 16;

/** Content a browser may run: markup, XML, and scripts. A provider's claim of it is never trusted. */
const isActive = (type: string | undefined): type is string =>
  !!type &&
  (/^(?:text\/html|application\/xhtml\+xml|text\/xml|application\/xml|text\/xsl|application\/xslt\+xml|image\/svg\+xml)$/.test(type) ||
    type.endsWith("+xml") ||
    /(?:java|ecma)script|^text\/jsx?$|^application\/x-shockwave-flash$/.test(type));
/** The names one kind of active content goes by: its types and its own extensions. */
const ACTIVE_GROUPS: { types: readonly string[]; extensions: readonly string[] }[] = [
  { types: ["text/html"], extensions: [".html", ".htm"] },
  { types: ["application/xhtml+xml"], extensions: [".xhtml", ".xht"] },
  { types: ["image/svg+xml"], extensions: [".svg", ".svgz"] },
  {
    types: ["text/javascript", "application/javascript", "application/x-javascript", "text/ecmascript", "application/ecmascript"],
    extensions: [".js", ".mjs", ".cjs"],
  },
  { types: ["text/xml", "application/xml"], extensions: [".xml"] },
];
/** The group a type or an extension token belongs to; other `+xml` types count as XML. */
const activeGroup = (value: string) =>
  ACTIVE_GROUPS.find((group) => group.types.includes(value) || group.extensions.includes(value)) ??
  (value.endsWith("+xml") ? ACTIVE_GROUPS.at(-1) : undefined);
/** Types a target relies on and the first bytes can prove: images, PDF, audio, video, and ZIP or legacy Office files. */
const isProvable = (type: string | undefined): type is string =>
  !!type &&
  !isActive(type) &&
  (/^(?:image|audio|video)\//.test(type) || SIGNATURES.some((entry) => entry.type === type || entry.also?.includes(type)));
/** `accept` tokens only proving bytes satisfy: images, PDF, audio, and video, by type or extension, not active ones. */
const needsProof = (token: string) => {
  const type = token.startsWith(".") ? (getMimeType(token.slice(1)) ?? "") : token;
  return !isActive(type) && (/^(?:image|audio|video)\//.test(type) || type === "application/pdf");
};
/** A printable media type without parameters, or `undefined`. */
const declared = (value: string | null | undefined): string | undefined => {
  const type = value?.split(";", 1)[0]?.trim().toLowerCase();
  return type && /^[\w.+-]{1,127}\/[\w.+-]{1,127}$/.test(type) ? type : undefined;
};

/**
 * The media type a read file gets; a provider's type, or the name's, is only a hint:
 *
 * - **Provable** (images, PDF, audio, video, ZIP and Office files): the first bytes decide. A claim they fit is kept,
 *   another proven type replaces it, and bytes that prove nothing give `application/octet-stream`.
 * - **Active** (HTML, XML, SVG, scripts), by claim or by name: `application/octet-stream`, unless `accept` names that
 *   type or its extension explicitly.
 * - **Anything else**, such as `text/plain`, `text/csv`, or `application/json`: the declared type stays.
 *
 * With `accept`, the result must fit it: image, PDF, audio, and video tokens only take bytes that prove a matching
 * type, other tokens take a file by its name or type. `undefined` means it does not fit.
 */
export const verifiedMediaType = (head: Uint8Array, name: string, hint: string | undefined, accept?: string): string | undefined => {
  const claim = declared(hint) ?? declared(getMimeType(name));
  const named = declared(getMimeType(name));
  const active = isActive(claim) ? claim : isActive(named) ? named : undefined;
  const proven = SIGNATURES.find((entry) => entry.matches(head));
  const tokens = (accept ?? "")
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  // Only the active type itself, or an extension of that type such as `.svg`, names it; a matching file name never does.
  const explicit = (type: string) => {
    const group = activeGroup(type);
    return tokens.some((token) => token === type || (group !== undefined && activeGroup(token) === group));
  };
  let type: string;
  let byBytes = false;
  if (proven && (isProvable(claim) || active)) {
    byBytes = true;
    type = claim && (claim === proven.type || proven.also?.includes(claim)) && !active ? claim : proven.type;
  } else if (active) type = explicit(active) ? active : OCTET_STREAM;
  else if (isProvable(claim)) type = OCTET_STREAM;
  else type = claim ?? OCTET_STREAM;
  // An active type that `accept` names explicitly already fits it.
  if (tokens.length === 0 || (active !== undefined && type === active)) return type;
  // Bytes that prove a type a token asks for take that type, even under another claim.
  const proves = (token: string) =>
    !!proven &&
    (proven.extensions.some((extension) => checkMimeType(new File([], `file${extension}`, { type: proven.type }), token)) ||
      (proven.also ?? []).some((alias) => checkMimeType(alias, token)));
  if (tokens.some((token) => needsProof(token) && proves(token))) return byBytes ? type : (proven?.type ?? type);
  return tokens.some((token) => !needsProof(token) && checkMimeType(new File([], name, { type }), token)) ? type : undefined;
};

const streamFailure = async (response: Response): Promise<FileProviderError> => {
  const body = CapabilityErrorSchema.safeParse(await response.json().catch(() => null));
  return body.success
    ? new FileProviderError(body.data.code, body.data.message, response.status)
    : new FileProviderError("INVALID_APP_RESPONSE", `Read failed with status ${response.status}`, response.status);
};

/**
 * Reads one file through the provider's read stream into a `File`. Before any byte moves it checks the read's own
 * size and media type against `maxBytes` and `accept` again, since the file may have changed since it was listed.
 * It rejects a body that differs from the announced size and reports received bytes. The file's name is cleaned with
 * `safeFileName`, and its type is what its first bytes prove (`verifiedMediaType`). Aborting the signal cancels the
 * transfer and drops what was read.
 */
export const readProviderFile = async (
  provider: FileProviderSource,
  entry: Extract<FileProviderEntry, { kind: "file" }>,
  caller: FileProviderCaller & {
    maxBytes: number;
    accept?: string;
    signal?: AbortSignal;
    /**
     * Takes the size the read announced from a budget shared with other reads before any byte moves; `false` refuses
     * the file as too large. A provider may announce more than it listed, so a total limit is kept here, not by the list.
     */
    reserve?: (size: number) => boolean;
    onProgress?: (loaded: number, total: number) => void;
  },
): Promise<File> => {
  const result = await invokeCapabilityWithDataSchema(
    { appId: provider.appId, capabilityId: provider.read, kind: "query", input: { id: entry.id }, signal: caller.signal },
    FileProviderReadDataSchema,
    options(caller),
  );
  // An answer that arrives after the reader stopped opens no stream.
  caller.signal?.throwIfAborted();
  if (!result.ok) throw failure(result.error);
  const stream = result.data.stream;
  if (stream?.direction !== "read") throw new FileProviderError("INVALID_APP_RESPONSE", "The provider returned no read stream", 502);
  const problem = entryProblem({ ...entry, size: stream.size, mediaType: stream.mediaType }, caller.accept, caller.maxBytes);
  if (problem === "size") throw new FileProviderError("FILE_TOO_LARGE", "The file is larger than allowed", 413);
  if (problem === "type") throw new FileProviderError("UNSUPPORTED_MEDIA_TYPE", "The file type is not accepted", 415);
  if (caller.reserve && !caller.reserve(stream.size))
    throw new FileProviderError("FILE_TOO_LARGE", "The files are larger than allowed together", 413);
  let response: Response;
  try {
    response = await transferCapabilityStream(stream, "read", { ...options(caller), signal: caller.signal });
  } catch (error) {
    if (caller.signal?.aborted) throw error;
    throw new FileProviderError("APP_UNAVAILABLE", "The file could not be read", navigator.onLine === false ? 0 : 503);
  }
  if (!response.ok || !response.body) throw await streamFailure(response);
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;
  caller.onProgress?.(0, stream.size);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      caller.signal?.throwIfAborted();
      if (done) break;
      loaded += value.byteLength;
      if (loaded > stream.size) throw new FileProviderError("INVALID_APP_RESPONSE", "The file is larger than announced", 502);
      chunks.push(value);
      caller.onProgress?.(loaded, stream.size);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof FileProviderError || caller.signal?.aborted) throw error;
    throw new FileProviderError("APP_UNAVAILABLE", "The file could not be read", navigator.onLine === false ? 0 : 503);
  }
  if (loaded !== stream.size) throw new FileProviderError("INVALID_APP_RESPONSE", "The file ended early", 502);
  const name = safeFileName(entry.name);
  const head = new Uint8Array(Math.min(MEDIA_TYPE_HEAD_BYTES, loaded));
  for (let offset = 0, index = 0; offset < head.length; index++) {
    const part = chunks[index]!.subarray(0, head.length - offset);
    head.set(part, offset);
    offset += part.byteLength;
  }
  const type = verifiedMediaType(head, name, stream.mediaType, caller.accept);
  if (type === undefined) throw new FileProviderError("UNSUPPORTED_MEDIA_TYPE", "The file content does not match the accepted types", 415);
  const lastModified = entry.updatedAt ? Date.parse(entry.updatedAt) : Date.now();
  return new File(chunks, name, { type, lastModified });
};

/** Runs `work` for every item, at most `limit` at once. `work` handles its own failures. */
export const eachLimited = async <T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> => {
  let index = 0;
  const run = async () => {
    while (index < items.length) await work(items[index++]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
};

/** What a consumer offers to save: the bytes, or a same-origin URL the page reads them from with its session. */
export type SaveFileSource = {
  /** The file name to save under. Path separators and control characters become `_`. */
  name: string;
  /** The bytes, or a same-origin URL such as the app's own download route. */
  content: Blob | string;
  /** Defaults to the Blob's or the response's type, then `application/octet-stream`. */
  mediaType?: string;
  /** The size when it is known before reading, so a file above the provider's limit is refused before it downloads. */
  size?: number;
};

/** A file the provider created, with the provider's `open` link when it returned one. */
export type SavedProviderFile = { id: string; name: string; size: number; href?: string };

const nameSchema = FileProviderSaveInputSchema.shape.name;
/** Whether a provider accepts this as a file name: one path segment without control characters, not `.` or `..`. */
export const isSaveableName = (name: string): boolean => nameSchema.safeParse(name).success;

/** A name every provider accepts: separators and control characters become `_`, and an empty name becomes `file`. */
export const saveableName = (name: string): string => {
  const cleaned = name
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[/\\\u0000-\u001f\u007f]/g, "_")
    .trim()
    .slice(0, 255);
  return isSaveableName(cleaned) ? cleaned : "file";
};

/** The name a conflict suggests next: `Report.pdf` becomes `Report (2).pdf`, and `Report (2).pdf` becomes `Report (3).pdf`. */
export const nextFreeName = (name: string): string => {
  const dot = name.lastIndexOf(".");
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  const numbered = /^(.*) \((\d{1,9})\)$/.exec(stem);
  const [base, count] = numbered ? [numbered[1]!, Number(numbered[2]) + 1] : [stem, 2];
  const suffix = ` (${count})${extension}`;
  return `${base.slice(0, Math.max(1, 255 - suffix.length))}${suffix}`;
};

/** The contract takes a printable media type without parameters; anything else is sent as `application/octet-stream`. */
const saveMediaType = (value: string | null | undefined): string => {
  const type = value?.split(";", 1)[0]?.trim().toLowerCase();
  return type && /^[\x21-\x7e]{1,255}$/.test(type) ? type : "application/octet-stream";
};

const tooLarge = () => new FileProviderError("FILE_TOO_LARGE", "The file is larger than allowed", 413);
const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;

/**
 * Reads what a consumer offers into a Blob, never more than `maxBytes`: a known `size` or `content-length` above it
 * fails before any byte moves, and a body that grows past it is cancelled. Aborting the signal cancels the read.
 */
export const readSaveSource = async (
  source: SaveFileSource,
  options: Pick<CapabilityHttpOptions, "fetch"> & {
    maxBytes: number;
    signal?: AbortSignal;
    onProgress?: (loaded: number, total: number) => void;
  },
): Promise<Blob> => {
  if (source.content instanceof Blob) {
    if (source.content.size > options.maxBytes) throw tooLarge();
    const type = saveMediaType(source.mediaType ?? source.content.type);
    return source.content.type === type ? source.content : new Blob([source.content], { type });
  }
  if (source.size !== undefined && source.size > options.maxBytes) throw tooLarge();
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(source.content, { credentials: "same-origin", signal: options.signal });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new FileProviderError("SOURCE_UNAVAILABLE", "The file could not be read", offline() ? 0 : 503);
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    throw new FileProviderError("SOURCE_UNAVAILABLE", `The file could not be read (status ${response.status})`, response.status);
  }
  const announced = Number(response.headers.get("content-length") ?? Number.NaN);
  if (announced > options.maxBytes) {
    await response.body.cancel().catch(() => undefined);
    throw tooLarge();
  }
  const total = Number.isFinite(announced) && announced > 0 ? announced : (source.size ?? 0);
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;
  options.onProgress?.(0, total);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      options.signal?.throwIfAborted();
      if (done) break;
      loaded += value.byteLength;
      if (loaded > options.maxBytes) throw tooLarge();
      chunks.push(value);
      options.onProgress?.(loaded, Math.max(total, loaded));
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof FileProviderError || options.signal?.aborted) throw error;
    throw new FileProviderError("SOURCE_UNAVAILABLE", "The file could not be read", offline() ? 0 : 503);
  }
  return new Blob(chunks, { type: saveMediaType(source.mediaType ?? response.headers.get("content-type")) });
};

const SaveResultSchema = capabilityResultSchema(FileProviderSaveDataSchema, { consumer: true });

/**
 * Sends a write stream's body. Browsers report upload progress only for XMLHttpRequest, so the page uses it; a caller
 * with its own `fetch`, such as a test, sends through that transport instead.
 */
const sendWriteStream = (
  stream: CapabilityStream,
  body: Blob,
  caller: FileProviderCaller,
  signal: AbortSignal | undefined,
  onProgress: (loaded: number) => void,
): Promise<Response> => {
  if (caller.fetch || typeof XMLHttpRequest === "undefined")
    return transferCapabilityStream(stream, "write", { ...options(caller), body, signal });
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const settle = () => signal?.removeEventListener("abort", abort);
    request.open("POST", `${(caller.baseUrl ?? "/api").replace(/\/$/, "")}/capabilities/v1/streams/write`);
    request.setRequestHeader("x-cloud-stream-id", stream.id);
    request.setRequestHeader("content-type", "application/octet-stream");
    request.setRequestHeader(LOCALE_HEADER, caller.locale);
    request.upload.onprogress = (event) => onProgress(event.loaded);
    request.onload = () => {
      settle();
      if (request.status < 200 || request.status > 599) return reject(new TypeError("The write was interrupted"));
      resolve(new Response(request.responseText, { status: request.status, headers: { "content-type": "application/json" } }));
    };
    request.onerror = () => {
      settle();
      reject(new TypeError("The write was interrupted"));
    };
    request.onabort = () => {
      settle();
      reject(signal?.reason ?? new DOMException("The write was cancelled", "AbortError"));
    };
    request.send(body);
  });
};

/** A completed write's receipt: the provider's file and its `open` link. */
const receipt = (data: unknown, name: string, size: number): SavedProviderFile => {
  const parsed = SaveResultSchema.safeParse(data);
  if (!parsed.success) throw new FileProviderError("INVALID_APP_RESPONSE", "The provider returned an invalid receipt", 502);
  const file = parsed.data.data.file;
  const href = parsed.data.links?.find((link) => link.rel === "open")?.href;
  return { id: file?.id ?? "", name: file?.name ?? name, size: file?.size ?? size, ...(href ? { href } : {}) };
};

/** Core and gateways answer a write that broke off with these; whether the provider committed it is unknown. */
const INTERRUPTED_WRITE = [499, 502, 504];

/**
 * Creates one file in a provider folder: the provider's `save` Action opens a write stream, the bytes follow, and the
 * receipt names the file. A taken name fails with `FILE_PROVIDER_NAME_CONFLICT`, from the Action or from the write.
 * `idempotencyKey` belongs to this name and folder: retrying with it never creates a second file. `onStream` reports
 * that the Action opened a stream, so bytes may follow under this key. A write whose answer was lost, or that broke
 * off with 499, 502, or 504, is looked up through the stream's status before it fails; a cancelled one is aborted.
 */
export const saveProviderFile = async (
  provider: FileProviderSource,
  input: { parent: string; name: string; body: Blob; idempotencyKey: string },
  caller: FileProviderCaller & {
    signal?: AbortSignal;
    onStream?: () => void;
    onProgress?: (loaded: number, total: number) => void;
  },
): Promise<SavedProviderFile> => {
  const finishAction = beginAppAction();
  try {
    if (!provider.save) throw new FileProviderError("NOT_FOUND", "This app does not store files", 404);
    if (input.body.size > provider.save.maxBytes) throw tooLarge();
    const opened = await invokeCapabilityWithDataSchema(
      {
        appId: provider.appId,
        capabilityId: provider.save.id,
        kind: "action",
        input: { parent: input.parent, name: input.name, mediaType: saveMediaType(input.body.type), size: input.body.size },
        idempotencyKey: input.idempotencyKey,
        signal: caller.signal,
      },
      FileProviderSaveDataSchema,
      options(caller),
    );
    if (!opened.ok) throw failure(opened.error);
    const stream = opened.data.stream;
    if (stream?.direction !== "write" || stream.size !== input.body.size)
      throw new FileProviderError("INVALID_APP_RESPONSE", "The provider returned no matching write stream", 502);
    caller.onStream?.();
    const control = (verb: "status" | "abort") =>
      transferCapabilityStream(stream, verb, { ...options(caller), signal: verb === "status" ? caller.signal : undefined });
    const abort = () => void control("abort").catch(() => undefined);
    caller.onProgress?.(0, stream.size);
    let response: Response | undefined;
    try {
      response = await sendWriteStream(stream, input.body, caller, caller.signal, (loaded) => caller.onProgress?.(loaded, stream.size));
    } catch (error) {
      if (caller.signal?.aborted) {
        abort();
        throw error;
      }
    }
    let lost = new FileProviderError("APP_UNAVAILABLE", "The file could not be saved", offline() ? 0 : 503);
    if (response) {
      const answer = await readCapabilityResponse(response, SaveResultSchema);
      if (answer.ok) {
        caller.onProgress?.(stream.size, stream.size);
        return receipt(answer.data, input.name, input.body.size);
      }
      if (!INTERRUPTED_WRITE.includes(answer.error.status)) throw failure(answer.error);
      lost = failure(answer.error);
    }
    // The bytes may have arrived and only the answer was lost; the stream's status knows.
    const status = await control("status").then(
      async (answer) => {
        const body: unknown = await answer.json().catch(() => null);
        return { ok: answer.ok, status: answer.status, body };
      },
      () => null,
    );
    const state = status?.ok ? CapabilityStreamStatusSchema.safeParse(status.body) : null;
    if (state?.success && state.data.state === "completed") return receipt(state.data.result, input.name, input.body.size);
    if (caller.signal?.aborted) {
      abort();
      throw caller.signal.reason;
    }
    // The status's own refusal, such as a taken name or a lost permission, says more than the interrupted write.
    const refused = status && !status.ok ? CapabilityErrorSchema.safeParse(status.body) : null;
    if (status && refused?.success) throw failure({ ...refused.data, status: status.status });
    throw lost;
  } finally {
    finishAction();
  }
};
