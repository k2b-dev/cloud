import { z } from "zod";
import { DOCUMENT_FORMATS, DOCUMENT_KINDS, type DocumentFormat } from "./documents";
import type { MachineOwner } from "./machine-contracts";

/** Largest content one capability stream or `cld filesv2 cat` moves through Cloud or memory. */
export const CONTENT_STREAM_LIMIT = 50 * 1024 * 1024;
export const AreaSchema = z.enum(["cloud", "freeipa"]);
export type Area = z.infer<typeof AreaSchema>;
export const KindSchema = z.enum(["users", "groups"]);
export type BaseKind = z.infer<typeof KindSchema>;
export const AreaConfigurationSchema = z.object({
  enabled: z.boolean(),
  root: z.string().min(1).max(128),
  prefix: z.string().max(1024),
  homes: z.string().min(1).max(1024),
  groups: z.string().min(1).max(1024),
  archive: z.string().min(1).max(1024),
});
export const DocumentFormatSchema = z.enum(DOCUMENT_FORMATS);
export const DocumentKindSchema = z.enum(DOCUMENT_KINDS);
/** Collabora Online: `url` is what browsers load; `internalUrl` and `wopiOrigin` only matter when servers reach each other differently. */
export const CollaboraConfigurationSchema = z.object({
  url: z.string().url().or(z.literal("")).default(""),
  internalUrl: z.string().url().or(z.literal("")).default(""),
  wopiOrigin: z.string().url().or(z.literal("")).default(""),
  documentFormat: DocumentFormatSchema.default("odf"),
});
export const ConfigurationSchema = z.object({
  activityRetentionDays: z.number().int().min(30).max(3650).default(365),
  url: z.string().url().or(z.literal("")),
  cloud: AreaConfigurationSchema.extend({
    autoCreate: z.boolean().default(false),
    autoArchive: z.boolean().default(true),
    /** Where new storage goes while Filegate is connected; `filegate` when absent. Existing storage stays where it is. */
    newStorage: z.enum(["filegate", "s3"]).optional(),
  }),
  freeipa: AreaConfigurationSchema.extend({ autoCreate: z.boolean().default(false) }),
  collabora: CollaboraConfigurationSchema.default({ url: "", internalUrl: "", wopiOrigin: "", documentFormat: "odf" }),
});
/**
 * How many versions of a file in object storage stay: the `last` ones, and the newest of each of the newest `days`,
 * `weeks` and `months` that have one (UTC, weeks from Monday). The four add up. The newest version always stays.
 */
export type VersionRetention = { last: number; days: number; weeks: number; months: number };
export const DEFAULT_VERSION_RETENTION: VersionRetention = { last: 10, days: 30, weeks: 0, months: 12 };
/**
 * The upper limits cover a year of days, five years of weeks and ten years of months. All four at their limit keep 845
 * versions of a file, so the version list, which reads all of them at once, stays below 1000 rows.
 */
export const VERSION_RETENTION_LIMITS = {
  last: { min: 1, max: 100 },
  days: { min: 0, max: 365 },
  weeks: { min: 0, max: 260 },
  months: { min: 0, max: 120 },
} as const satisfies Record<keyof VersionRetention, { min: number; max: number }>;
export const VERSION_RETENTION_FIELDS = ["last", "days", "weeks", "months"] as const satisfies readonly (keyof VersionRetention)[];
export const validVersionNumber = (field: keyof VersionRetention, value: number): boolean =>
  Number.isInteger(value) && value >= VERSION_RETENTION_LIMITS[field].min && value <= VERSION_RETENTION_LIMITS[field].max;
/** Which rule decides about the versions of a file: the numbers, nothing at the moment (`paused`), or its file server. */
export type VersionRule = VersionRetention | "paused" | "server";
const VersionNumbersSchema = z.object({ last: z.number(), days: z.number(), weeks: z.number(), months: z.number() });
export const ConfigurationInputSchema = ConfigurationSchema.extend({
  token: z.string().max(4096).optional(),
  /** Absent or null keeps the saved numbers. The server checks the limits and names the number it refuses. */
  versions: VersionNumbersSchema.nullish(),
  /**
   * The numbers `versions` was made from, as they were read, null when they could not be read. If others are saved by
   * now, the whole request is refused, so nobody lowers numbers without having seen them. Absent, nothing is compared.
   */
  versionsBefore: VersionNumbersSchema.nullable().optional(),
});
export type Configuration = z.infer<typeof ConfigurationSchema>;
export type ConfigurationInput = z.infer<typeof ConfigurationInputSchema>;
export type StoredConfiguration = Configuration & { tokenConfigured: boolean; unreadable: boolean };
/** `versions` is null while the stored settings cannot be read; no version is removed then. */
export type PublicConfiguration = StoredConfiguration & { versions: VersionRetention | null };
export type Availability = { localLinuxEnabled: boolean; freeipaEnabled: boolean };
export const InventoryStateSchema = z.enum(["existing", "missing", "unassigned", "conflict", "unknown", "orphaned", "retired", "legacy"]);
export type InventoryState = z.infer<typeof InventoryStateSchema>;
export type BaseSummary = {
  owner?: MachineOwner;
  id: string;
  /** Opaque identity of the current backend, root, path and durable binding. */
  locationKey?: string;
  managed?: boolean;
  executionEnabled?: boolean;
  area: Area;
  kind: BaseKind;
  name: string;
  status: InventoryState;
  reason: string | null;
  indexEnabled: boolean;
  versioningEnabled: boolean;
  /** The root offers Filegate stable IDs (`index` and `managed`); entries then carry stable refs. */
  stableIds?: boolean;
};
export type FileEntry = {
  revision?: string;
  /** Stable `filesv2.entry` ref (`n:<baseId>:<fileId>`) that survives rename and move; absent where only path refs exist. */
  resourceId?: string;
  name: string;
  path: string;
  directory: boolean;
  size: number;
  modified: string;
  actions?: { write: boolean; move: boolean; share: boolean };
  /**
   * Listing facts, where a listing asks for them (`facts`): who last changed the content, where the history shows it to
   * this reader, and how many of the reader's own active download links share the entry.
   */
  facts?: { author: { userId: string; name: string } | null; links: number };
};
/** Present when an administrator configured Collabora; the browser then offers editing and new documents. */
export type EditorInfo = { documentFormat: DocumentFormat };
/** `issues` lists failures of enabled areas the account can use; a disabled area or one without storage for this provider is omitted entirely. */
export type BasesResult = { items: BaseSummary[]; issues: { area: Area; code: string }[]; editor: EditorInfo | null };
export type DirectoryResult = {
  /** Canonical folder identity, including persisted refs for long paths. */
  resourceId?: string;
  readme?: FileEntry | null;
  base: BaseSummary;
  path: string;
  items: FileEntry[];
  next: string | null;
  actions?: { create: boolean };
};
export type DownloadLease = { url: string; method: "GET"; expires: string };
export type EntryResult = {
  base: BaseSummary;
  entry: FileEntry;
  favorite?: boolean;
  resourceId?: string;
  /** Shared labels on this stable entry. Absent for a storage root or a backend without durable IDs. */
  tags?: string[];
  /** Which versions of this file stay. Only where one file is read by its path, and its storage keeps versions. */
  versionRule?: VersionRule;
};
/** Use the same entry budget as Contacts and the same label budget as a Notebooks tag. */
export const ENTRY_TAG_LIMIT = 100;
export const ENTRY_TAG_LENGTH = 200;
export const tagLabel = (label: string) => label.trim().replace(/\s+/gu, " ").normalize("NFC");
export const tagKey = (label: string) => tagLabel(label).toLowerCase().normalize("NFC");
const TagNameSchema = z
  .string()
  .max(ENTRY_TAG_LENGTH)
  .refine((value) => !/\p{Cc}/u.test(value) && tagLabel(value).length > 0);
export const TagChangeSchema = z.object({ tag: TagNameSchema, attached: z.boolean() }).strict();
export const TagQuerySchema = z.object({
  baseId: z.string().min(1).max(512).optional(),
  tag: TagNameSchema.optional(),
  cursor: z.string().min(1).max(8192).optional(),
});
export type TagPage = {
  suggestions: string[];
  items: { base: BaseSummary; entry: FileEntry }[];
  next: string | null;
};
/** A recent or favorite pointer the user may still reach; the base is resolved fresh on every read. */
export type MarkedEntry = {
  base: { id: string; name: string; kind: BaseKind; area: Area; owner?: MachineOwner };
  entry: FileEntry;
  markedAt: string;
  /** Recent entries: whether the person last opened or downloaded it. */
  kind?: "opened" | "downloaded";
};
/** A folder the person marked as a favorite, as the sidebar's quick access names it. */
export type QuickPlace = { baseId: string; path: string; name: string };
export const FavoriteInputSchema = z.object({ path: z.string().min(1).max(4096), favorite: z.boolean() });
/** A file ID: a stable `n:<baseId>:<fileId>` ref, an inline `filesv2.entry` ref, or a persisted `p:<sha256>` one. */
export const EntryIdSchema = z.object({ id: z.string().min(1).max(512) });
export const EntryQuerySchema = z.object({ path: z.string().min(1).max(4096) });
export const ThumbnailInputSchema = EntryQuerySchema.extend({ size: z.enum(["small", "large"]).default("small") });
/** `highlight` holds `[start, end)` Unicode code point ranges into the hit's path relative to the searched folder. */
export type SearchHit = FileEntry & { highlight: [number, number][] };
/** `total` counts every hit of the search; null when Files cannot know it exactly. */
export type SearchResult = Omit<DirectoryResult, "items"> & {
  items: SearchHit[];
  query: string;
  scope: "folder" | "tree";
  total: number | null;
  /** Relevance keeps only Filegate's best hits (1,000 by default); `total` counts more than the pages hold. */
  truncated: boolean;
};
export const DirectoryInputSchema = z.object({ path: z.string().min(1).max(4096) });
export const UploadInputSchema = z.object({
  idempotencyKey: z.string().uuid(),
  expectedRevision: z.string().min(1).max(512).optional(),
  path: z.string().min(1).max(4096),
  size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  onConflict: z.enum(["error", "overwrite"]).default("error"),
});
export const UploadIdSchema = z.object({ id: z.string().min(1).max(256) });
/** Browser and CLI transfer segments to `url`; machine storage uses Cloud to reauthorize each request. */
export type UploadSession = {
  id: string;
  path: string;
  size: number;
  chunkSize: number;
  state: "open" | "committed" | "aborted" | "expired";
  url?: string;
  expires: string;
};
export type UploadLease = { url: string; expires: string };
const PathSchema = z.string().min(1).max(4096);
/** A selection never exceeds two listing pages. */
export const BATCH_LIMIT = 100;
const PathsSchema = z.array(PathSchema).min(1).max(BATCH_LIMIT);
export const FolderBatchInputSchema = z.object({ paths: PathsSchema, dryRun: z.boolean().default(false) });
export type FolderState = "existing" | "created" | "planned" | "failed" | "skipped";
export type FolderResult = { path: string; state: FolderState; entry?: FileEntry; error?: string; message?: string };
export type FolderBatchResult = { base: BaseSummary; results: FolderResult[] };
export const RenameInputSchema = z.object({ path: PathSchema, name: z.string().min(1).max(255) });
export const MoveInputSchema = z.object({ paths: PathsSchema, folder: z.string().max(4096) });
export const CopyInputSchema = z.object({ paths: PathsSchema, targetBaseId: z.string().min(1), folder: z.string().max(4096) });
export const PathsInputSchema = z.object({ paths: PathsSchema });
export const TrashIdSchema = z.object({
  id: z.union([
    z.string().uuid(),
    z
      .string()
      .regex(/^fs:[A-Za-z0-9_-]+$/)
      .max(5500),
  ]),
});
export const CreateDocumentInputSchema = z.object({ path: PathSchema, kind: DocumentKindSchema });
/** Everything the browser needs to load one file into Collabora; the token is bound to this user and file. */
export type OfficeEditorLaunch = {
  kind?: "office";
  managed?: boolean;
  base: BaseSummary;
  entry: FileEntry;
  action: string;
  token: string;
  tokenTtl: number;
  canWrite: boolean;
};
export type MarkdownLaunch = { kind: "markdown"; managed: boolean; base: BaseSummary; entry: FileEntry; canWrite: boolean };
export type EditorLaunch = OfficeEditorLaunch | MarkdownLaunch;
export const VersionRefSchema = z.object({ path: PathSchema, id: z.string().min(1).max(128) });
export const VersionRestoreSchema = VersionRefSchema.extend({ expectedRevision: z.string().min(1).max(4096).optional() });
export const VersionCommentSchema = VersionRefSchema.extend({ comment: z.string().trim().max(2000) });
export const VersionRestoreAsSchema = VersionRefSchema.extend({ name: z.string().min(1).max(255) });
export type FileVersion = { id: string; created: string; size: number; pinned: boolean; comment: string | null; author: string | null };
export type TrashEntry = {
  id: string;
  original: string | null;
  name: string;
  directory: boolean;
  deletedAt: string | null;
  /** The display name of the person who deleted it, where Files recorded the deletion and knows their name. */
  deletedBy?: string;
  state?: "pending" | "trashed" | "restoring";
  error?: string;
};
export type EntriesResult = {
  base: BaseSummary;
  entries: FileEntry[];
  results: ({ path: string; ok: true; entry: FileEntry } | { path: string; ok: false; error: string })[];
};
export type ArchiveDownload = { url: string; method: "POST"; expires: string; manifest: string };
export const ShareValiditySchema = z.enum(["1d", "7d", "30d", "90d", "unlimited"]);
export const CreateShareInputSchema = z.object({
  kind: z.enum(["download", "inbox"]),
  paths: z.array(PathSchema).max(BATCH_LIMIT).default([]),
  folder: z.string().max(4096).default(""),
  title: z.string().trim().min(1).max(200),
  note: z.string().trim().max(500).optional(),
  publicNote: z.string().trim().max(500).optional(),
  password: z.string().min(8).max(256).optional(),
  expiresIn: ShareValiditySchema.default("30d"),
  maxFileSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).default(104857600),
  maxTotalSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).default(1073741824),
  showUploadNames: z.boolean().default(false),
});
export const ShareIdSchema = z.object({ id: z.string().uuid() });
export type ShareView = {
  /** Present on an authorized item management page; never inferred from browser roles. */
  managementMode?: "creator" | "admin";
  passwordProtected: boolean;
  id: string;
  kind: "download" | "inbox";
  /** Only present in the create response; links are never recoverable from stored hashes. */
  url: string | null;
  title: string;
  note: string | null;
  publicNote: string | null;
  /** `kind` is absent once the binding behind a share no longer exists. */
  base: { id: string; name: string; kind?: BaseKind; owner?: MachineOwner };
  scope: string;
  items: string[];
  /**
   * What the link shares as it was recorded when it was made, base-relative, with its kind; absent for links made before
   * kinds were recorded. A thing may have changed since; its current state comes from reading it.
   */
  targets?: { path: string; directory: boolean }[];
  createdBy: string;
  createdByKind?: "standalone" | "agent";
  createdAt: string;
  expiresAt: string | null;
  state: "active" | "expired" | "revoked";
  accessCount: number;
  lastAccessedAt: string | null;
  maxFileSize: number;
  maxTotalSize: number;
  showUploadNames: boolean;
};
export type SharePage = { items: ShareView[]; next: string | null };
export const SharePageQuerySchema = z
  .object({
    after: z.string().uuid().optional(),
    baseId: z.string().max(256).optional(),
    path: z.string().max(4096).optional(),
  })
  .refine((input) => (input.baseId === undefined) === (input.path === undefined), "Expected both baseId and path");
/** A public share's folder page; its `after` is the sealed continuation the previous page returned (`cursor-seal.ts`). */
export const PublicBrowseQuerySchema = z.object({ path: z.string().max(4096).default(""), after: z.string().max(16384).optional() });
export const PublicUploadInputSchema = z.object({
  idempotencyKey: z.string().uuid(),
  name: z.string().min(1).max(255),
  size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});
export type PublicShare = {
  kind: "download" | "inbox";
  title: string;
  /** The display name of the person who shared the link, for the visitor's "Notiz von …"; null when unknown. */
  sharedBy: string | null;
  expiresAt: string | null;
  items: { path: string; name: string; directory: boolean; size: number }[];
  note: string | null;
  path: string;
  next: string | null;
  maxFileSize: number;
  maxTotalSize: number;
  showUploadNames: boolean;
  uploadedNames: string[];
};
export type RootSummary = {
  managed?: boolean;
  /** Filegate reports stable file IDs for this root, so new Files refs survive rename and move. */
  stableIds?: boolean;
  executionEnabled?: boolean;
  observation?: {
    complete: boolean;
    freshness: "observed" | "unknown";
    source: "filesystem" | "index";
    started: string;
    completed: string;
    indexBuilt?: string;
  } | null;
  name: string;
  indexEnabled: boolean;
  versioningEnabled: boolean;
  files: number | null;
  directories: number | null;
  bytes: number | null;
  versions: number;
  versionBytes: number;
  activeUploads: number;
  available: number;
  capacity: number;
};
export type InventoryEntry = {
  /** Storage inspected for this row. An incomplete lookup can leave the backend unknown. */
  backend: "s3" | "filegate" | null;
  identityId: string | null;
  name: string;
  /** Account or group display name; null when no identity exists for `name`. */
  displayName: string | null;
  path: string;
  kind: BaseKind;
  area: Area;
  status: InventoryState;
  reason: string | null;
  baseId: string | null;
  operationId: string | null;
  uid: number | null;
  gid: number | null;
  /** Opaque: this storage's backend, root, path and binding. A lifecycle request that carries it reaches only this storage. */
  locationKey?: string;
  /** The directory shown here, as a deletion for good confirms it. */
  entryId?: string;
  revision?: string;
  actions: DirectoryActions;
};
export type AdminResult = {
  configuration: PublicConfiguration;
  availability: Availability;
  root: RootSummary | null;
  items: InventoryEntry[];
  next: string | null;
  issue: string | null;
  provisioning?: HomeProvisioningOverview;
  /** The installation's "Keep deleted objects" in days, for the settings page. */
  deletedObjectDays?: number;
};
export const BrowseOptionsSchema = z.object({
  sort: z.enum(["name", "modified", "size"]).default("name"),
  order: z.enum(["asc", "desc"]).default("asc"),
  type: z.enum(["all", "files", "directories"]).default("all"),
  groupFolders: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((value) => value === true || value === "true")
    .default(true),
});
export type BrowseOptions = z.infer<typeof BrowseOptionsSchema>;
export const BrowseQuerySchema = BrowseOptionsSchema.extend({
  path: z.string().max(4096).default(""),
  after: z.string().max(16384).optional(),
});
/** The folder listing of the browser: `facts=1` gives each entry its listing facts (one more read per page). */
export const FolderQuerySchema = BrowseQuerySchema.extend({
  facts: z.enum(["1"]).optional().describe("1: each entry carries its listing facts (last content author, own active download links)."),
});
export const DownloadInputSchema = z.object({ path: z.string().min(1).max(4096) });
/**
 * A single-file lease. `intent` says why it is asked for: `open` to show the file (the Lightbox, the browser's viewer,
 * reading it), `download` to save it, `preview` for the small preview beside a list. The person's recent entries
 * remember an open or a download and never a preview; it changes nothing else.
 */
export const DownloadLeaseInputSchema = DownloadInputSchema.extend({ intent: z.enum(["open", "download", "preview"]).default("open") });
export type DownloadIntent = z.infer<typeof DownloadLeaseInputSchema>["intent"];
export const SEARCH_SORTS = ["relevance", "name", "modified", "size"] as const;
export type SearchSort = (typeof SEARCH_SORTS)[number];
/** Filegate rejects queries with more than eight words. */
export const SEARCH_WORD_LIMIT = 8;
const SEARCH_EXTENSION_LIMIT = 32;
const Bytes = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Timestamp = z.iso.datetime({ offset: true });
/** Name and metadata filters of a search; they apply before ranking and paging. */
export const SearchFiltersSchema = z.object({
  /** Comma-separated extensions without dots, such as `pdf,docx`; any extension excludes folders. */
  ext: z
    .string()
    .max(1024)
    .transform((value) => [...new Set(value.split(",").map((item) => item.trim().toLowerCase()))].filter(Boolean))
    .pipe(
      z
        .array(
          z
            .string()
            .max(32)
            .regex(/^[^./\\\s]+$/, "Extensions have no dots, slashes or spaces"),
        )
        .min(1)
        .max(SEARCH_EXTENSION_LIMIT),
    )
    .transform((items) => items.join(","))
    .optional(),
  /** Inclusive byte bounds; any size bound excludes folders. */
  minSize: Bytes.optional(),
  maxSize: Bytes.optional(),
  /** RFC 3339 times: modifiedAfter is inclusive, modifiedBefore exclusive. */
  modifiedAfter: Timestamp.optional(),
  modifiedBefore: Timestamp.optional(),
});
export type SearchFilters = z.infer<typeof SearchFiltersSchema>;
export const SEARCH_FILTER_KEYS = ["ext", "minSize", "maxSize", "modifiedAfter", "modifiedBefore"] as const;
export const hasSearchFilters = (filters: { [key in keyof SearchFilters]?: unknown }) =>
  SEARCH_FILTER_KEYS.some((key) => filters[key] !== undefined && filters[key] !== "");
type SearchRuleInput = SearchFilters & { q: string; sort?: SearchSort; type?: BrowseOptions["type"] };
/** What a search needs before Filegate sees it; the API and the capability share these rules. */
export function checkSearch(value: SearchRuleInput, ctx: z.RefinementCtx) {
  // A query, a filter or one entry type; an unnarrowed search would list the whole subtree.
  if (!value.q && !hasSearchFilters(value) && (value.type ?? "all") === "all")
    ctx.addIssue({ code: "custom", message: "Search needs a query, a filter or a type", path: ["q"] });
  if (!value.q && value.sort === "relevance") ctx.addIssue({ code: "custom", message: "Relevance needs a query", path: ["sort"] });
  if (value.minSize !== undefined && value.maxSize !== undefined && value.minSize > value.maxSize)
    ctx.addIssue({ code: "custom", message: "minSize must not exceed maxSize", path: ["minSize"] });
  if (value.modifiedAfter && value.modifiedBefore && Date.parse(value.modifiedAfter) >= Date.parse(value.modifiedBefore))
    ctx.addIssue({ code: "custom", message: "modifiedAfter must be before modifiedBefore", path: ["modifiedAfter"] });
}
/** The fields of a search, before its cross-field checks; the browser's search adds its own to them. */
const SearchQueryFields = BrowseQuerySchema.extend({
  q: z
    .string()
    .trim()
    .max(256)
    .refine((value) => value.split(/\s+/).filter(Boolean).length <= SEARCH_WORD_LIMIT, `At most ${SEARCH_WORD_LIMIT} words`)
    .default(""),
  /** Filegate always searches the subtree; "folder" keeps only direct children of the searched folder. */
  scope: z.enum(["folder", "tree"]).default("tree"),
  /** `fuzzy` also finds typos and abbreviations, after every exact hit when sorted by relevance. */
  match: z.enum(["fuzzy", "exact"]).default("fuzzy"),
  /** `path` also matches folder names below the searched folder; `name` only the entry's own name. */
  in: z.enum(["path", "name"]).default("path"),
  /** Defaults to relevance with a query and to name without one; relevance ignores order and folder grouping. */
  sort: z.enum(SEARCH_SORTS).optional(),
}).extend(SearchFiltersSchema.shape);
export const SearchQuerySchema = SearchQueryFields.superRefine(checkSearch);
export type SearchQuery = z.infer<typeof SearchQuerySchema>;
/** The browser's search below a folder: `facts=1` gives each hit its listing facts, as the folder listing does. */
export const FolderSearchQuerySchema = SearchQueryFields.extend({
  facts: z.enum(["1"]).optional().describe("1: each hit carries its listing facts (last content author, own active download links)."),
}).superRefine(checkSearch);
export const searchSort = (input: { q?: string; sort?: SearchSort }): SearchSort => input.sort ?? (input.q ? "relevance" : "name");
export const AdminQuerySchema = z.object({
  view: z.enum(["overview", "directories", "archive", "settings", "shares", "templates"]).optional(),
  area: AreaSchema.default("cloud"),
  kind: KindSchema.default("users"),
  includeEntries: z.enum(["true", "false"]).default("true"),
  after: z.string().max(8192).optional(),
  q: z.string().max(200).optional(),
  status: InventoryStateSchema.optional(),
});
export const HomeProvisioningStateSchema = z.enum(["not_configured", "auto_create_off", "posix_incomplete", "done", "failed", "inactive"]);
export type HomeProvisioningState = z.infer<typeof HomeProvisioningStateSchema>;
export const HomeProvisioningQuerySchema = z.object({
  area: AreaSchema.optional(),
  after: z.uuid().optional(),
  state: HomeProvisioningStateSchema.optional(),
});
export const HomeProvisioningStatusSchema = z.object({
  userId: z.uuid(),
  username: z.string().nullable(),
  area: AreaSchema,
  state: HomeProvisioningStateSchema,
  operationId: z.uuid().nullable(),
  eventId: z.uuid().nullable(),
  errorCode: z.string().nullable(),
  updatedAt: z.iso.datetime(),
});
export type HomeProvisioningStatus = z.infer<typeof HomeProvisioningStatusSchema>;
export const HomeReconciliationResultSchema = z.object({
  processed: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
});
export type HomeReconciliationResult = z.infer<typeof HomeReconciliationResultSchema>;
export const HomeProvisioningResultSchema = z.object({
  items: z.array(HomeProvisioningStatusSchema).max(50),
  nextCursor: z.uuid().nullable(),
  counts: z.object({
    cloud: z.partialRecord(HomeProvisioningStateSchema, z.number().int().nonnegative()),
    freeipa: z.partialRecord(HomeProvisioningStateSchema, z.number().int().nonnegative()),
  }),
  reconcile: z.object({
    lastRunAt: z.iso.datetime().nullable(),
    lastResult: HomeReconciliationResultSchema.nullable(),
    running: z.boolean(),
  }),
});
export type HomeProvisioningResult = z.infer<typeof HomeProvisioningResultSchema>;
export const HomeProvisioningOverviewSchema = HomeProvisioningResultSchema.extend({
  area: AreaSchema,
  counts: z.partialRecord(HomeProvisioningStateSchema, z.number().int().nonnegative()),
});
export type HomeProvisioningOverview = z.infer<typeof HomeProvisioningOverviewSchema>;
export const AdoptInputSchema = z.object({ area: AreaSchema, kind: KindSchema, identityId: z.string().uuid() });
export const ErrorSchema = z.object({ code: z.string(), message: z.string() });

export type DirectoryActions = { create: boolean; adopt: boolean; archive: boolean; browse: boolean; delete: boolean; retire: boolean };
export const DirectoryIdentitySchema = z.object({ area: AreaSchema, kind: KindSchema, identityId: z.string().uuid() });
/** A name can come to mean another storage while someone confirms; the key of the shown row or page refuses that. */
const LocationKeySchema = z
  .string()
  .max(64)
  .optional()
  .describe("locationKey of the inventory row or directory page; the request fails when the name means another storage now.");
export const DirectoryTargetSchema = z.object({
  area: AreaSchema,
  kind: KindSchema,
  name: z.string().min(1).max(255),
  locationKey: LocationKeySchema,
});
/** What a deletion for good confirms. The service refuses one by name without `locationKey` when the storage is in object storage. */
export const DeletionConfirmationSchema = z.object({
  confirmPath: z.string().min(1).max(4096),
  locationKey: LocationKeySchema.describe(
    "locationKey of the inventory row or directory page. Required when kind and name lead to a storage in object storage; the request fails when the name means another storage now.",
  ),
});
/** The entry an administrator saw. Without it a repeated request never deletes what changed after an interrupted deletion. */
const EntryConfirmationSchema = z.object({
  entryId: z
    .string()
    .max(256)
    .optional()
    .describe("entryId of the shown row or entry; with revision it confirms exactly this entry, and another one refuses the request."),
  revision: z
    .string()
    .max(256)
    .optional()
    .describe("revision of the shown row or entry, where it has one; an entry changed since refuses."),
});
export const ArchiveInputSchema = DirectoryTargetSchema.extend({ archivePath: z.string().min(1).max(1024).optional() });
export const DeleteDirectorySchema = DirectoryTargetSchema.extend(DeletionConfirmationSchema.shape).extend(EntryConfirmationSchema.shape);
export const ConfirmPathSchema = z.object({ confirmPath: z.string().min(1).max(4096) });
export const ArchiveQuerySchema = z.object({ area: AreaSchema, after: z.string().uuid().optional(), q: z.string().max(200).optional() });
export const AdminLocatorSchema = z.object({
  area: AreaSchema,
  kind: KindSchema.optional(),
  name: z.string().min(1).max(255).optional(),
  archiveId: z.string().uuid().optional(),
  path: z.string().max(4096).default(""),
  locationKey: LocationKeySchema,
});
export const AdminBrowseSchema = AdminLocatorSchema.extend({
  after: z.string().max(4096).optional(),
  /** Entries per page, 50 without it. A continuation needs the same number. */
  limit: z.coerce.number().int().min(1).max(1000).optional(),
});
export const AdminDeleteSchema = AdminLocatorSchema.extend(DeletionConfirmationSchema.shape).extend(EntryConfirmationSchema.shape);
export const RootActionSchema = z.object({ area: AreaSchema });
export type DirectoryTarget = z.infer<typeof DirectoryTargetSchema>;
export type AdminLocator = z.infer<typeof AdminLocatorSchema>;
export type EntryConfirmation = z.infer<typeof EntryConfirmationSchema>;
export type AdminEntry = FileEntry & { entryId?: string };
export type AdminBrowseResult = {
  /** Opaque: the browsed storage, as on an inventory row. */
  locationKey?: string;
  area: Area;
  kind: BaseKind;
  name: string;
  archiveId: string | null;
  basePath: string;
  path: string;
  items: AdminEntry[];
  next: string | null;
  versioningEnabled?: boolean;
  /** Which versions of the files here stay, where the storage keeps versions. */
  versionRule?: VersionRule;
};
export type OperationResult = { id: string; state: "complete" | "pending"; path: string };
export type ArchiveEntry = {
  id: string;
  area: Area;
  kind: BaseKind;
  name: string;
  originalPath: string;
  path: string;
  state: "pending" | "archived";
  createdAt: string;
  operationId: string | null;
  canRetry: boolean;
  canRestore: boolean;
  canDelete: boolean;
};
export type ArchivePage = { items: ArchiveEntry[]; next: string | null };
export type DirectoryMaintenanceResult = { processed: number; archived: number; pending: number };
export type MaintenanceResult = DirectoryMaintenanceResult & {
  activityChecked: number;
  activityPurged: number;
  shareAccessRolledUp: number;
  shareAccessPurged: number;
};
