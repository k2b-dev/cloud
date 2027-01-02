import { z } from "zod";
import {
  CAPABILITY_ASK_REASONS,
  CapabilitySearchTagManifestSchema,
  CLOUD_RESOURCE_ACTIONS_MAX,
  CloudResourceActionSchema,
} from "../../contracts/capability-calls";
import { CloudResourceReferenceSchema, CloudResourceRefSchema } from "../../contracts/resource-reference";

const TAG_PATTERN = /^[^\s#]+$/;
const SEARCH_BASE_URL = "https://cloud.invalid";

const isSameOriginPath = (value: string): boolean => {
  if (!value.startsWith("/")) return false;
  try {
    return new URL(value, SEARCH_BASE_URL).origin === SEARCH_BASE_URL;
  } catch {
    return false;
  }
};

const SameOriginPathSchema = z.string().refine(isSameOriginPath, {
  message: "Expected a root-relative same-origin path",
});

const TagArraySchema = z.preprocess(
  (value) => {
    if (Array.isArray(value)) return value;
    if (typeof value === "string") return [value];
    return [];
  },
  z
    .array(z.string().trim().min(1).max(64).regex(TAG_PATTERN))
    .max(20)
    .transform((tags) => [...new Set(tags.map((tag) => tag.toLowerCase()))]),
);

/** Rows one app adds to a search at a time: its first page, and each "load more". */
export const SEARCH_PAGE_SIZE = 30;
/**
 * The most rows a search lists from one app: three pages. Core asks for one row more to learn whether there are
 * more, and an app answers at most 100 Universal Search rows.
 */
export const SEARCH_APP_RESULT_LIMIT = 3 * SEARCH_PAGE_SIZE;

export const SearchQuerySchema = z
  .object({
    q: z
      .string()
      .max(500)
      .optional()
      .default("")
      .transform((query) => query.trim()),
    tag: TagArraySchema.optional().default([]),
    app: z.string().trim().min(1).max(120).optional(),
    scope_tag: z.string().trim().min(1).max(64).regex(TAG_PATTERN).toLowerCase().optional(),
    scope_type: CloudResourceRefSchema.shape.type.optional(),
    scope_id: CloudResourceRefSchema.shape.id.optional(),
    require_reader: z
      .enum(["true"])
      .optional()
      .transform((value) => value === "true"),
    provider_limit: z.coerce.number().int().min(1).max(30).optional().default(10),
    /** Rows of a search that reaches one app, for loading more; without it the app lists a first page. */
    limit: z.coerce.number().int().min(1).max(SEARCH_APP_RESULT_LIMIT).optional(),
  })
  .refine((value) => Boolean(value.scope_type) === Boolean(value.scope_id), { message: "Both scope_type and scope_id are required" })
  .refine((value) => !value.scope_tag || (Boolean(value.app) && !value.scope_type), {
    message: "A tag context requires an app and cannot include a resource scope",
  });

export const SearchAppSchema = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  /** The app's colour (`#rrggbb`), for the marks of its rows. */
  accent: z.string().optional(),
  tags: z.array(CapabilitySearchTagManifestSchema).optional(),
});

export const SearchItemSchema = z.object({
  appId: z.string(),
  appName: z.string(),
  group: z.string().min(1).max(120).optional(),
  appIcon: z.string(),
  /** The app's colour (`#rrggbb`), for the row's mark. */
  appAccent: z.string().optional(),
  /** The row's canonical tag, or its Query's first tag: the type filter it belongs to. */
  tag: z.string().optional(),
  /** The name of the row's type in the reader's language, such as "Note". */
  typeName: z.string().optional(),
  readable: z.boolean(),
  ref: CloudResourceRefSchema,
  title: z.string(),
  href: SameOriginPathSchema,
  context: CloudResourceReferenceSchema.shape.context,
  status: CloudResourceReferenceSchema.shape.status,
  /** Where the result lives, such as a mailbox or a base; the preview's head says "in <location>". */
  location: z.string().min(1).max(200).optional(),
  preview: z.string().optional(),
  icon: z.string().optional(),
  priority: z.number().int().min(0).max(9).optional(),
  metadata: z.array(z.object({ label: z.string(), value: z.string(), format: z.enum(["date", "date-time"]).optional() })).optional(),
  /**
   * The app's own Actions on the result, checked against its manifest: the words (its label, else the Action's title)
   * and `ask`, the reason Cloud asks before it runs one for the person.
   */
  actions: z
    .array(
      CloudResourceActionSchema.extend({
        label: z.string().min(1).max(120),
        ask: z.enum(CAPABILITY_ASK_REASONS).optional(),
      }),
    )
    .max(CLOUD_RESOURCE_ACTIONS_MAX)
    .optional(),
  previewUrl: SameOriginPathSchema.optional(),
});

/** A result with priority 0 asks to stand below what every other app found, such as a setting below the person's own notes. */
export const standsLast = (item: Pick<z.infer<typeof SearchItemSchema>, "priority">) => item.priority === 0;

export const SearchResponseSchema = z.object({
  query: z.string(),
  count: z.number().int().nonnegative(),
  items: z.array(SearchItemSchema),
  apps: z.array(SearchAppSchema),
  unsupportedTags: z.array(z.string()).optional(),
  failedApps: z.array(z.string()).optional(),
});

/** Media type a client sends in `Accept` to receive one NDJSON line per app as soon as it finishes. */
export const SEARCH_STREAM_CONTENT_TYPE = "application/x-ndjson";

export const SearchProviderStatusSchema = z.enum(["ok", "empty", "timeout", "error"]);

/**
 * One line of a streamed search: `start` names the apps that search, one `provider` line follows per app in the
 * order the apps finish, and `done` closes the search. Apps without a line before `done` do not exist: every app
 * named in `start` gets exactly one line.
 */
export const SearchStreamLineSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("start"),
    query: z.string(),
    apps: z.array(SearchAppSchema),
    providers: z.array(z.string()),
    unsupportedTags: z.array(z.string()).optional(),
  }),
  z.object({
    type: z.literal("provider"),
    provider: z.string(),
    status: SearchProviderStatusSchema,
    results: z.array(SearchItemSchema),
    /** The app found more rows than it listed; a search with a larger `limit` lists them. */
    more: z.boolean().optional(),
    ms: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("done"),
    status: z.enum(["complete", "partial"]),
    count: z.number().int().nonnegative(),
  }),
]);

export type SearchApp = z.infer<typeof SearchAppSchema>;
export type SearchItem = z.infer<typeof SearchItemSchema>;
export type SearchResponse = z.infer<typeof SearchResponseSchema>;
export type SearchProviderStatus = z.infer<typeof SearchProviderStatusSchema>;
export type SearchStreamLine = z.infer<typeof SearchStreamLineSchema>;
