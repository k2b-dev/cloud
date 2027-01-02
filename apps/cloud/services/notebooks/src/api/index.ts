import { cliAmbiguityText, formatCliCandidates, localizeCloudCliText } from "@k2b/cloud/cli";
import type { MutationResult, PermissionLevel, User } from "@k2b/cloud/contracts";
import {
  AccessEntrySchema,
  AccessMemberSchema,
  createPagination,
  ErrorResponseSchema,
  GrantAccessSchema,
  hasRole,
  MessageResponseSchema,
  PaginationQuerySchema,
  PaginationResponseSchema,
  parsePagination,
  ServiceAccountCredentialSchema,
  toAccessMember,
  UpdateAccessSchema,
} from "@k2b/cloud/contracts";
import { GEO_SNAPSHOT_MAX_BYTES, GEO_SNAPSHOT_MAX_METADATA_BYTES } from "@k2b/cloud/contracts/geo-snapshot";
import {
  type AuthContext,
  auth,
  contentDisposition,
  expectUserBackedActor,
  getDateConfig,
  getLocale,
  getTimeZone,
  hasPermission,
  jsonResponse,
  middleware,
  REQUEST_IDLE_TIMEOUT_MAX_SECONDS,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  rateLimit,
  requiresAuth,
  respond,
  setRequestTimeout,
} from "@k2b/cloud/server";
import { serviceAccountUsesOwnGrants, settings, settingsService } from "@k2b/cloud/services";
import { ImageMetadataError } from "@k2b/cloud/services/image-metadata";
import {
  GeoMapSnapshotAssetError,
  type GotenbergConfig,
  GotenbergRenderError,
  getGotenbergConfig,
  MARKDOWN_PDF_MAX_CUSTOM_CSS_BYTES,
  MARKDOWN_PDF_MAX_MARKDOWN_BYTES,
  MARKDOWN_PDF_TEMPLATE_IDS,
  MarkdownPdfError,
} from "@k2b/cloud/services/pdf";
import { publicCloudOrigin } from "@k2b/cloud/shared";
import { toBase64 } from "@k2b/cloud/shared-text";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { isIconName } from "@k2b/ui/icon-names";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { AnnotationProjectionSchema } from "@/lib/annotation-contracts";
import { noteDocumentSessionSchema, noteGenerationSchema } from "@/lib/document-session";
import { linkExcerpt } from "@/lib/link-excerpt";
import { isNoteCover, isSingleEmoji, NOTE_ICON_MAX_LENGTH, parseNoteIcon } from "@/lib/note-appearance";
import { NOTE_DELETE_ADMIN_ONLY, NOTE_DELETE_PERMISSIONS, NOTE_LOCK_ADMIN_ONLY } from "@/lib/note-delete-permission";
import { LINKED_NOTES_MAX } from "@/lib/note-insights";
import { NOTE_PATH_MAX_LENGTH, NOTE_PATH_MAX_SEGMENTS } from "@/lib/note-path";
import { NOTES_PAGE_MAX, NOTES_PER_PAGE, NOTES_SEARCH_MAX } from "@/lib/notes-list";
import { PAGE_TEMPLATE_LIMIT, PAGE_TEMPLATE_NAME_MAX_LENGTH } from "@/lib/page-templates";
import { encodeNotePdfOmissions, NOTE_PDF_OMISSIONS_HEADER, NOTE_PDF_OMISSIONS_HEADER_MAX_BYTES } from "@/lib/pdf-omissions";
import type { PlaceholderContext } from "@/lib/placeholders";
import { PRESENTATION_MODES } from "@/lib/presentation-mode";
import { QUERY_MAX_BLOCKS } from "@/lib/query-blocks";
import { SIDEBAR_MAX_LEVELS, SIDEBAR_MAX_WINDOW, SIDEBAR_PAGE_SIZE, type SidebarNote } from "@/lib/sidebar-tree";
import {
  decodeTableActionIntent,
  decodeTableFocus,
  NoteTableActionErrorSchema,
  NoteTableActionRequestSchema,
  NoteTableActionResponseSchema,
} from "@/lib/table-actions";
import { TRASH_DAYS } from "@/lib/trash";
import { readAdminActivity } from "../admin-activity";
import { editorText } from "../frontend/[id]/_components/editor/note-preview";
import { type NotebookMinimum, notebookPermissionMiddleware } from "../permissions";
import { notebooksService, reindexRuntime } from "../service";
import { NOTEBOOK_RESOURCE_TYPE, NOTEBOOKS_APP_ID } from "../service/access";
import { InvalidActivityCursorError, NOTEBOOK_ACTIVITY_ACTIONS } from "../service/activity";
import * as annotations from "../service/annotations";
import { loadBookBlockPreview } from "../service/book";
import { loadBookRoute } from "../service/book-route";
import { readEarlyBlocks } from "../service/first-view";
import { localizeNotebookSnapshotField, notebookServiceMessages } from "../service/messages";
import type { NotePathCandidate, NotePathProblem } from "../service/note-paths";
import { notePdfPhaseMs, renderNotePdf } from "../service/note-pdf";
import type { Notebook } from "../service/notebooks";
import type { Note, NotePlacement } from "../service/notes";
import { loadEditableNoteRouteData } from "../service/route-state";
import { resolveNotebookNoteIds } from "../service/tree-levels";
import { annotationResourceRoutes, annotationRoutes } from "./annotations";
import { CalloutLookSchema, calloutRoutes } from "./callouts";
import { notebookApiMessages } from "./messages";
import {
  ResourceShortIdSchema,
  toPublicAttachment,
  toPublicNote,
  toPublicNotebook,
  toPublicNoteComment,
  toPublicSnapshotLog,
} from "./public-resources";
import { trashFailure, trashRoutes } from "./trash";
import { notebookV as v } from "./validator";

// ==========================
// Zod Schemas
// ==========================

const NotebookSchema = z.object({
  id: ResourceShortIdSchema,
  name: z.string(),
  description: z.string().nullable(),
  icon: z.string().nullable(),
  homepageNoteId: ResourceShortIdSchema.nullable(),
  defaultNoteTitleTemplate: z
    .string()
    .describe('Liquid template used to initialize the H1 of new notes. The default "New Document" follows each person\'s language.'),
  defaultPresentationMode: z.enum(PRESENTATION_MODES).describe("Default view for notebook editors and admins; readers always use Book"),
  noteDeletePermission: z
    .enum(NOTE_DELETE_PERMISSIONS)
    .describe(
      "Permission needed to delete or permanently lock notes: `write` (default) or `admin`. Editing note content stays open to writers.",
    ),
  createdBy: z.uuid().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const CreateNotebookSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  icon: z.string().max(50).optional(),
  welcomeNote: z.boolean().optional().describe("Seed the welcome note; defaults to true. The CLI creates empty notebooks."),
});

const UpdateNotebookSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    description: z.string().max(500).nullable().optional(),
    icon: z.string().max(50).nullable().optional(),
    homepageNoteId: ResourceShortIdSchema.nullable().optional().describe("Homepage note ID"),
    defaultNoteTitleTemplate: z.string().min(1).max(2_000).optional(),
    defaultPresentationMode: z.enum(PRESENTATION_MODES).optional(),
    noteDeletePermission: z.enum(NOTE_DELETE_PERMISSIONS).optional(),
  })
  .strict();

const NotebookApiKeySchema = ServiceAccountCredentialSchema.extend({
  permission: z.enum(["none", "read", "write", "admin"]),
});

const CreateNotebookApiKeySchema = z.object({
  name: z.string().trim().min(1).max(120),
  expiresAt: z.string().datetime().nullable().optional(),
  permission: z.enum(["read", "write", "admin"]).default("read"),
});

const CreateNotebookApiKeyResponseSchema = z.object({
  credential: NotebookApiKeySchema,
  token: z.string(),
});

const NoteSchema = z.object({
  id: ResourceShortIdSchema,
  notebookId: ResourceShortIdSchema,
  parentId: ResourceShortIdSchema.nullable(),
  title: z.string().describe("Read-only title derived from note Markdown"),
  position: z.number().int(),
  hasChildren: z.boolean(),
  historyIncomplete: z.boolean(),
  yjsSnapshotAt: z.string().nullable(),
  contentMd: z.string().nullable(),
  createdBy: z.uuid().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lockedAt: z.string().nullable(),
  icon: z.string().nullable().describe("The note's symbol: `emoji:<one emoji>` or `ti:<Tabler sign name>`"),
  cover: z
    .object({ kind: z.enum(["color", "gradient", "image"]), value: z.string() })
    .nullable()
    .describe("The note's cover: a palette colour or gradient by key, or an image attachment by its ID"),
});

const NoteIconSchema = z
  .string()
  .max(NOTE_ICON_MAX_LENGTH)
  .refine((icon) => {
    const symbol = parseNoteIcon(icon);
    return symbol?.kind === "emoji" ? isSingleEmoji(symbol.emoji) : symbol?.kind === "sign" ? isIconName(symbol.name) : false;
  }, "A symbol is `emoji:` with one emoji or `ti:` with a Tabler sign name Cloud ships");

const NoteCoverSchema = z
  .object({
    kind: z.enum(["color", "gradient", "image"]),
    value: z
      .string()
      .min(1)
      .max(64)
      .describe("Palette key (color: gray; gradient: app, sky, green, rose, violet, amber, night) or attachment ID"),
  })
  .refine(isNoteCover, "Unknown cover colour or gradient, or no attachment ID");

const NoteAppearanceSchema = z
  .object({
    icon: NoteIconSchema.nullable().optional().describe("The symbol; null removes it"),
    cover: NoteCoverSchema.nullable()
      .optional()
      .describe("The cover; null removes it. An image must be an image attachment of the notebook"),
  })
  .refine((change) => change.icon !== undefined || change.cover !== undefined, "Set icon, cover or both");

const NoteWithContentSchema = NoteSchema.extend({
  yjsSnapshot: z.string().nullable().describe("Base64-encoded Yjs snapshot"),
  yjsRestoreRevision: z.string(),
});

const NoteCommentSchema = z.object({
  id: ResourceShortIdSchema,
  notebookId: ResourceShortIdSchema,
  noteId: ResourceShortIdSchema,
  authorUserId: z.uuid().nullable(),
  authorDisplayName: z.string(),
  authorAvatarHash: z.string().nullable(),
  content: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  canEdit: z.boolean(),
  canDelete: z.boolean(),
});

const NoteCommentInputSchema = z.object({
  content: z.string().trim().min(1).max(5_000),
});

const NoteCommentPageSchema = z.object({
  items: z.array(NoteCommentSchema),
  page: z.number().int().positive(),
  perPage: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  hasNext: z.boolean(),
});

const NotePdfRequestSchema = z
  .object({
    markdown: z.string().min(1),
    templateId: z.enum(MARKDOWN_PDF_TEMPLATE_IDS).optional(),
    customCss: z.string().optional(),
  })
  .strict();

const NOTE_PDF_MAX_REQUEST_BYTES = 300 * 1024;
const NOTE_PDF_MAX_ACTIVE_CONVERSIONS = 2;
let activeNotePdfConversions = 0;

const NoteSearchSummarySchema = NoteSchema.omit({ contentMd: true });

const NoteSearchHitSchema = z.object({
  note: NoteSearchSummarySchema,
  notebook: z.object({
    id: ResourceShortIdSchema,
    name: z.string(),
    icon: z.string().nullable(),
  }),
  snippet: z.string().nullable().describe("Plain text excerpt with U+E000/U+E001 match markers"),
});

const NamedBlockTypeSchema = z.enum(["table", "list", "data", "section", "unknown"]);

const NoteEditBlockFields = {
  name: z.string().min(1),
  type: NamedBlockTypeSchema.optional(),
  index: z.number().int().nonnegative().optional(),
};

const NoteEditOperationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("set-content"), content: z.string() }),
  z.object({ kind: z.literal("append"), content: z.string(), separator: z.literal("none").optional() }),
  z.object({ kind: z.literal("prepend"), content: z.string() }),
  z.object({ kind: z.literal("insert-before-line"), line: z.number().int().positive(), content: z.string() }),
  z.object({ kind: z.literal("insert-after-line"), line: z.number().int().positive(), content: z.string() }),
  z.object({
    kind: z.literal("replace-lines"),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    content: z.string(),
  }),
  z.object({ kind: z.literal("delete-lines"), startLine: z.number().int().positive(), endLine: z.number().int().positive() }),
  z.object({ kind: z.literal("replace-block"), ...NoteEditBlockFields, includeHandle: z.boolean().optional(), content: z.string() }),
  z.object({ kind: z.literal("append-block"), ...NoteEditBlockFields, content: z.string() }),
  z.object({ kind: z.literal("prepend-block"), ...NoteEditBlockFields, content: z.string() }),
]);

const EditNoteContentSchema = z.object({
  operations: z.array(NoteEditOperationSchema).min(1).max(20),
  ifUpdatedAt: z.string().optional(),
  ifContentHash: z.string().optional(),
  ifBlockHash: z.string().optional(),
});

const NoteEditBlockSummarySchema = z.object({
  name: z.string(),
  type: NamedBlockTypeSchema,
  line: z.number().int().positive(),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  hash: z.string(),
});

const EditNoteContentResponseSchema = z.object({
  note: NoteSchema,
  content: z.string(),
  changed: z.boolean(),
  beforeHash: z.string(),
  afterHash: z.string(),
  blocks: z.array(NoteEditBlockSummarySchema),
});

// Recursive schemas carry an id so each gets its own OpenAPI component. Without
// one, every recursive schema is named __schema0 and they overwrite each other.
const NoteTreeNodeSchema: z.ZodType<unknown> = NoteSchema.extend({
  children: z.lazy(() => z.array(NoteTreeNodeSchema)),
}).meta({ id: "NoteTreeNode" });

const TagSummarySchema = z.object({
  tag: z.string(),
  count: z.number().int(),
});

const SidebarNoteSchema = z
  .object({
    id: ResourceShortIdSchema,
    parentId: ResourceShortIdSchema.nullable(),
    title: z.string(),
    position: z.number().int(),
    hasChildren: z.boolean(),
    favorite: z.boolean().optional().describe("Present when this is a favorite of the requesting user"),
    createdAt: z.string(),
    updatedAt: z.string(),
    lockedAt: z.string().nullable(),
    icon: z.string().nullable().describe("The note's symbol: `emoji:<one emoji>` or `ti:<Tabler sign name>`"),
  })
  .meta({ id: "SidebarNote" });

const SidebarLevelSchema = z.object({
  parentId: ResourceShortIdSchema.nullable().describe("The level's parent note; null is the top level"),
  total: z.number().int().nonnegative().describe("Notes in the level"),
  offset: z.number().int().nonnegative(),
  items: z.array(SidebarNoteSchema),
});

const SIDEBAR_LEVEL_PATTERN = /^([0-9A-Za-z]{6})?:(\d{1,6}):(\d{1,4})$/;

const SidebarLevelsQuerySchema = z.object({
  sort: z.enum(["title", "updated", "created"]).default("title"),
  levels: z.string().max(2000).optional().describe("Comma-separated `<parent>:<offset>:<limit>` windows; an empty parent is the top level"),
  reveal: ResourceShortIdSchema.optional().describe("A note whose way down from the top level is returned as well"),
  book: z.literal("1").optional().describe("Book's reading order: the start page leads the top level wherever it lives"),
});

const NoteListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(NOTES_PAGE_MAX),
  favorite: z.enum(["yes", "no"]).optional(),
  tag: z.string().min(1).max(200).optional(),
  q: z.string().max(NOTES_SEARCH_MAX).optional(),
  sort: z.enum(["updated", "created", "title", "attachments", "editor"]),
  direction: z.enum(["asc", "desc"]),
  total: z.literal("yes").optional().describe("Also count all notes that match"),
});
const NoteListItemSchema = SidebarNoteSchema.omit({ position: true }).extend({
  favorite: z.boolean(),
  preview: z.string().nullable(),
  tags: z.array(z.string()),
  attachmentCount: z.number().int().nonnegative(),
  editors: z.array(
    z.object({ kind: z.enum(["user", "service_account"]), id: z.string(), name: z.string(), avatarHash: z.string().nullable() }),
  ),
});
const SidebarListQuerySchema = z.object({
  view: z.enum(["favorites", "recents", "tag"]),
  tag: z.string().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(SIDEBAR_MAX_WINDOW).default(SIDEBAR_PAGE_SIZE),
});

const PageTemplateIdSchema = z
  .string()
  .regex(/^(?:[0-9A-Za-z]{6}|[a-z]+(?:-[a-z]+)+)$/)
  .describe("Page template ID: a 6-character ID of the notebook's own template, or a built-in ID such as meeting-notes");

const PageTemplateSchema = z.object({
  id: PageTemplateIdSchema,
  name: z.string(),
  description: z.string().nullable().describe("What a built-in template holds; own templates have none"),
  icon: z.string(),
  builtIn: z.boolean(),
  updatedAt: z.string().nullable(),
  isNote: z.boolean().describe("The template is a note of its own, which opens in the editor and has a symbol, a cover and files"),
  target: z
    .object({ id: ResourceShortIdSchema, title: z.string() })
    .nullable()
    .describe("The note its new notes go below unless a request names another place; null for the top level"),
});

const PageTemplateNameSchema = z.string().trim().min(1).max(PAGE_TEMPLATE_NAME_MAX_LENGTH);

const CreatePageTemplateSchema = z.object({
  name: PageTemplateNameSchema.optional().describe("The template's title; without it, the template keeps the page's title"),
  noteId: ResourceShortIdSchema.describe(
    "The page of this notebook whose current text, symbol, cover and files are copied into the template",
  ),
});

const UpdatePageTemplateSchema = z
  .object({
    name: PageTemplateNameSchema.optional(),
    noteId: ResourceShortIdSchema.optional().describe(
      "Replace the template's text, and its symbol, cover and files where it is a note, with those of this page",
    ),
    targetId: ResourceShortIdSchema.nullable()
      .optional()
      .describe("The note new notes go below, or null for the top level. Only for a template that is a note"),
  })
  .refine((value) => value.name !== undefined || value.noteId !== undefined || value.targetId !== undefined, {
    message: "Pass a name, a noteId or a targetId",
  });

const PageTemplateDraftSchema = z.object({
  name: z.string(),
  contentMd: z.string().describe("The template's Markdown with its placeholders filled in for the caller"),
  look: NoteSchema.pick({ icon: true, cover: true }).describe("The template's symbol and cover, for a blank note that becomes its text"),
  target: PageTemplateSchema.shape.target,
});

const WorkspaceStateSchema = z.object({
  notebook: NotebookSchema,
  favoriteNoteIds: z.array(ResourceShortIdSchema),
  tags: z.array(TagSummarySchema),
  noteCount: z.number().int().nonnegative().describe("Notes of the notebook, without those in the trash"),
  attachmentCount: z.number().int().nonnegative(),
  trashCount: z.number().int().nonnegative().nullable().describe("Notes in the trash; null for people who may only read"),
  pageTemplates: z.array(PageTemplateSchema),
  calloutLooks: z.array(CalloutLookSchema).describe("Looks of the kinds of boxes that differ from their default"),
});

const CreateNoteSchema = z
  .object({
    parentId: ResourceShortIdSchema.optional().describe("Parent note ID"),
    parentPath: z
      .string()
      .max(NOTE_PATH_MAX_LENGTH)
      .optional()
      .describe(
        "Parent path, relative to parentId or the notebook root. When present, a title that already exists among the target siblings is refused with 409.",
      ),
    createParents: z.boolean().optional().describe("Create missing parentPath segments as notes titled after the segment"),
    position: z.number().int().min(0).optional().describe("0-based place among siblings; placing switches this level to hand order."),
    contentMd: z.string().optional(),
    templateId: PageTemplateIdSchema.optional().describe(
      "Start from this page template instead of contentMd. Without parentId and parentPath the note goes where the template's notes go",
    ),
  })
  .refine((value) => value.contentMd === undefined || value.templateId === undefined, {
    message: "Pass either contentMd or templateId",
  });

const NoteOutlineEntrySchema = z.object({
  id: ResourceShortIdSchema,
  position: z.number().int(),
  parentId: ResourceShortIdSchema.nullable(),
  title: z.string(),
  hasChildren: z.boolean(),
  updatedAt: z.string(),
});

const NoteOutlineQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional().default(1),
  per_page: z.coerce.number().int().min(1).max(1_000).optional().default(1_000),
});

const ResolveNotePathQuerySchema = z.object({
  path: z.string().max(NOTE_PATH_MAX_LENGTH).describe("Notebook-relative address path such as `operations/backup`"),
});

/** Title matches offered at once; the person narrows them by typing. */
const NOTE_TITLES_MAX = 50;

const NoteTitlesQuerySchema = z.object({
  q: z.string().max(500).optional().describe("Text the title contains; without it the last changed notes"),
  limit: z.coerce.number().int().min(1).max(NOTE_TITLES_MAX).optional().describe(`At most ${NOTE_TITLES_MAX}, the default`),
});

const NoteTitlesSchema = z.object({
  data: z.array(z.object({ id: z.string(), title: z.string() })),
  hasMore: z.boolean().describe("More titles match than the response holds"),
});

const ResolvedNoteSchema = NoteSchema.extend({
  path: z.string().describe("Address path: title slugs joined by `/`"),
});

const UpdateNoteSchema = z.object({
  parentId: ResourceShortIdSchema.nullable().optional(),
  position: z.number().int().min(0).optional().describe("0-based place among siblings; placing switches this level to hand order."),
});

const MoveNoteSchema = z
  .object({
    parentId: ResourceShortIdSchema.nullable().optional(),
    position: z.union([z.number().int().min(0), z.enum(["first", "last"])]).optional(),
    before: ResourceShortIdSchema.optional(),
    after: ResourceShortIdSchema.optional(),
  })
  .refine(
    (data) => [data.position, data.before, data.after].filter((value) => value !== undefined).length <= 1,
    "Specify at most one placement: position, before, or after",
  );

const ResetNoteOrderSchema = z.object({ parentId: ResourceShortIdSchema.nullable() });

const CopyNoteSchema = z.object({
  targetNotebookId: ResourceShortIdSchema,
  targetParentId: ResourceShortIdSchema.nullable().optional(),
});

const NoteVersionSchema = z.object({
  id: z.uuid(),
  noteId: ResourceShortIdSchema,
  createdBy: z.uuid().nullable(),
  createdAt: z.string(),
  contributors: z.array(
    z.object({
      kind: z.enum(["user", "service_account"]),
      id: z.uuid(),
      displayName: z.string(),
      avatarHash: z.string().nullable(),
    }),
  ),
});

const NotebookActivitySchema = z.object({
  id: z.string(),
  notebook: z.object({
    id: ResourceShortIdSchema,
    name: z.string(),
    icon: z.string().nullable(),
  }),
  note: z
    .object({
      id: ResourceShortIdSchema,
      title: z.string(),
    })
    .nullable(),
  noteVersionId: z.uuid().nullable(),
  actor: z.object({
    kind: z.enum(["user", "service_account", "system"]),
    id: z.uuid().nullable(),
    displayName: z.string(),
    avatarHash: z.string().nullable(),
  }),
  action: z.enum(NOTEBOOK_ACTIVITY_ACTIONS),
  metadata: z.record(z.string(), z.unknown()),
  occurrenceCount: z.number().int().positive(),
  createdAt: z.string(),
  lastOccurredAt: z.string(),
});

const BacklinkSchema = z.object({
  noteId: ResourceShortIdSchema,
  title: z.string(),
  notebookId: ResourceShortIdSchema,
  notebookName: z.string(),
  updatedAt: z.string(),
  icon: z.string().nullable().optional().describe("The note's symbol"),
  sentence: z.string().nullable().optional().describe("In a page of backlinks: the words around the link, or null where it stands alone"),
  notebookTotal: z.number().int().nonnegative().optional().describe("In a page of backlinks: the backlinks from this notebook"),
});

const GraphNodeSchema = z.object({
  id: ResourceShortIdSchema,
  title: z.string(),
  inDegree: z.number().int().min(0),
  parentId: ResourceShortIdSchema.nullable(),
  position: z.number().int(),
  updatedAt: z.string(),
  icon: z.string().nullable().describe("The note's symbol: `emoji:<one emoji>` or `ti:<Tabler sign name>`"),
});

const GraphEdgeSchema = z.object({
  source: ResourceShortIdSchema,
  target: ResourceShortIdSchema,
});

const NoteGraphSchema = z.object({
  nodes: z.array(GraphNodeSchema),
  edges: z.array(GraphEdgeSchema),
  scope: z
    .object({ around: ResourceShortIdSchema, total: z.number().int().nonnegative() })
    .optional()
    .describe("Present when the graph holds only the notes around one note of a large notebook"),
});

const FavoriteNoteSchema = z.object({
  noteId: ResourceShortIdSchema,
  createdAt: z.string(),
});

const SetFavoriteSchema = z.object({
  favorite: z.boolean(),
});

const FavoriteStateSchema = z.object({
  favorite: z.boolean(),
});

const SnapshotLogsQuerySchema = z.object({
  _: z.string().optional().describe("Client cache-buster"),
});

const AttachmentSchema = z.object({
  id: ResourceShortIdSchema,
  notebookId: ResourceShortIdSchema,
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int(),
  kind: z.enum(["image", "file"]),
  createdBy: z.uuid().nullable(),
  createdAt: z.string(),
});

const AttachmentUsageSchema = z.object({
  count: z.number().int().describe("Notes that use the attachment, in their text or as their cover, including those in the trash"),
  trashed: z
    .number()
    .int()
    .describe("How many of them are in the trash. Always 0 without write permission, and then count leaves them out"),
});

const NotebookSnapshotConfigSchema = z.object({
  enabled: z.boolean(),
  endpoint: z.string(),
  region: z.string(),
  bucket: z.string(),
  scheduleCron: z.string(),
  accessKeyIdSet: z.boolean(),
  secretAccessKeySet: z.boolean(),
  configured: z.boolean(),
  missing: z.array(z.string()),
  target: z.string().nullable(),
});

const UpdateNotebookSnapshotConfigSchema = z.object({
  enabled: z.boolean(),
  endpoint: z.string().max(500).optional(),
  region: z.string().min(1).max(100).optional(),
  bucket: z.string().min(1).max(255).optional(),
  accessKeyId: z.string().max(500).optional(),
  secretAccessKey: z.string().max(1000).optional(),
});

const LogEntrySchema = z.object({
  id: z.union([z.number(), z.string()]),
  level: z.string(),
  source: z.string(),
  message: z.string(),
  metadata: z.record(z.string(), z.unknown()).nullable(),
  createdAt: z.string(),
});

const NotebookBackupRunSchema = z.object({
  message: z.string(),
  exportedAt: z.string(),
  filename: z.string(),
  bytes: z.number().int().nonnegative(),
  sha256: z.string(),
  paths: z.object({
    latestZip: z.string(),
    snapshotZip: z.string(),
    manifest: z.string(),
  }),
  uploaded: z.array(
    z.object({
      path: z.string(),
      bytes: z.number().int().nonnegative(),
    }),
  ),
});

const TaskProgressSchema = z.object({
  done: z.number().int(),
  total: z.number().int(),
});

const TocItemSchema = z.object({
  level: z.number().int(),
  text: z.string(),
  id: z.string(),
  /** The tasks directly under the heading. */
  tasks: TaskProgressSchema.optional(),
  /** A fingerprint of the text directly under the heading: equal text, equal digest. */
  digest: z.string().optional(),
  title: z.boolean().optional().describe("This heading is the note's title: its first line, a heading of the highest level"),
  /** The heading's place in Book's page. */
  anchor: z.string().optional(),
});

const NoteHeadActorSchema = NotebookActivitySchema.shape.actor.nullable();
const NoteHeadSchema = z.object({
  noteId: ResourceShortIdSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  noteAuthors: z.object({ createdBy: NoteHeadActorSchema, lastEditedBy: NoteHeadActorSchema }),
  initialActivity: z
    .object({
      data: z.array(
        NotebookActivitySchema.pick({ id: true, actor: true, action: true, metadata: true, occurrenceCount: true, lastOccurredAt: true }),
      ),
      nextCursor: z.string().nullable(),
    })
    .nullable(),
  tocItems: z.array(TocItemSchema),
  titled: z.boolean().describe("The note begins with its title"),
  ownContents: z.boolean().describe("The text draws its own contents"),
  tasks: z.array(z.object({ line: z.number().int().positive(), text: z.string(), done: z.boolean() })),
  tags: z.array(z.string()).describe("The tags of the text, lowercased"),
  words: z.number().int().nonnegative(),
  textBytes: z.number().int().nonnegative().describe("The size of the text in bytes"),
  fileIds: z.array(ResourceShortIdSchema).describe("The files the text names, also those that do not exist in this notebook"),
  attachments: z.array(AttachmentSchema),
  backlinks: z.array(BacklinkSchema),
  /** All readable backlinks; `backlinks` holds the first page of them. */
  backlinksTotal: z.number().int().nonnegative(),
  linkedIds: z.array(ResourceShortIdSchema).describe("The notes the text names, also those the reader cannot open"),
  outgoing: z.array(BacklinkSchema),
  versions: z
    .object({
      items: z.array(NoteVersionSchema.pick({ id: true, createdAt: true, contributors: true })),
      total: z.number().int().nonnegative(),
    })
    .nullable()
    .describe("The newest versions, for those who may write"),
  yesterday: z
    .union([z.array(z.object({ id: z.string(), digest: z.string() })), z.literal("failed")])
    .nullable()
    .describe("The sections of the newest version older than a day"),
});

const EditableNoteRouteStateSchema = z.object({
  href: z.string(),
  note: z.object({
    id: ResourceShortIdSchema,
    title: z.string(),
    historyIncomplete: z.boolean(),
    contentMd: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    lockedAt: z.string().nullable(),
    parentId: ResourceShortIdSchema.nullable(),
  }),
  detail: z.object({
    noteId: ResourceShortIdSchema,
    noteTitle: z.string(),
    contentMd: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    lockedAt: z.string().nullable(),
    historyIncomplete: z.boolean(),
    isLocked: z.boolean(),
    template: PageTemplateSchema.nullable().describe("The template this note is, or null for a note"),
    head: NoteHeadSchema.describe("What stands under the title: last change, links, files, tasks, tags and contents"),
  }),
});

const RouteStateQuerySchema = z.object({
  href: z.string().min(1).max(500),
  draw: z
    .enum(["top", "whole", "headings"])
    .optional()
    .describe(
      "Draws the blocks of the note's first screen, or of the whole note when it opens further down, with the places of its headings when it opens at one; omitted, it draws none",
    ),
});
/** The open note stays until the next one is complete, so its blocks may take longer than those of a page that is still empty. */
const NEXT_NOTE_BLOCKS_WAIT_MS = 3_000;

const BookSnapshotSchema = z.object({
  href: z.string(),
  html: z.string().nullable(),
  title: z.string().nullable(),
  notebookName: z.string(),
  selectedNoteId: ResourceShortIdSchema.nullable(),
  hasNotes: z.boolean().describe("Whether the notebook has any page; the navigation reads its levels from /tree/levels"),
  tags: z.array(TagSummarySchema),
  canWrite: z.boolean(),
  locked: z.boolean(),
  historyIncomplete: z.boolean(),
  cursor: z.string().nullable(),
  head: NoteHeadSchema.nullable().describe("What stands under the title of the open note"),
  calloutLooks: z.array(CalloutLookSchema).describe("Looks of the kinds of boxes that differ from their default"),
});
// Same request envelope budget as a collaboration sync payload. Preview never
// persists the draft; query block/row work is further bounded by its parser.
const BLOCK_PREVIEW_MAX_REQUEST_BYTES = 8_000_000;
const BlockPreviewInputSchema = z
  .object({
    markdown: z.string().max(BLOCK_PREVIEW_MAX_REQUEST_BYTES).optional(),
    pages: z
      .record(z.string().regex(/^\d{1,7}$/), z.number().int().min(1).max(1_000_000))
      .refine((pages) => Object.keys(pages).length <= QUERY_MAX_BLOCKS)
      .optional()
      .describe("The page each query shows, by the query's one-based source line; other queries show their first page"),
  })
  .strict();
const BlockPreviewSchema = z.object({
  markdown: z.string(),
  blocks: z.array(z.object({ line: z.number().int().positive(), html: z.string() })),
  headings: z.array(z.object({ id: z.string(), line: z.number().int().positive() })),
  diagnostics: z.array(z.object({ line: z.number().int().positive(), message: z.string() })),
});

const RouteStateResponseSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("ok"),
    state: EditableNoteRouteStateSchema.extend({
      firstView: z.object({
        early: z
          .object({
            blocks: BlockPreviewSchema.nullable(),
            complete: z.boolean(),
            imageSizes: z.record(z.string(), z.object({ width: z.number(), height: z.number() })),
          })
          .nullable(),
        annotations: AnnotationProjectionSchema.extend({ text: z.string().optional() }).nullable(),
      }),
    }),
  }),
  z.object({
    kind: z.literal("fallback"),
    reason: z.enum(["invalid-target", "not-found", "readonly"]),
  }),
]);

/** Per-file upload cap. Default 10 MB, configurable at runtime via
 *  `notebooks.max_attachment_size_mb` (admin settings modal). The
 *  default mirrors the frontend's hardcoded `MAX_ATTACHMENT_SIZE_BYTES`
 *  in attachments-client.ts so a fresh install matches client-side
 *  expectations. Larger files → 413. */
const DEFAULT_MAX_ATTACHMENT_SIZE_MB = 10;
const DEFAULT_MAX_IMAGE_DIMENSION_PX = 2048;

const getMaxAttachmentSizeMb = async (): Promise<number> => {
  const mb = await settings.get<number>("notebooks.max_attachment_size_mb");
  return typeof mb === "number" && Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_MAX_ATTACHMENT_SIZE_MB;
};

const getMaxImageDimensionPx = async (): Promise<number> => {
  const px = await settings.get<number>("notebooks.max_image_dimension_px");
  return typeof px === "number" && Number.isFinite(px) && px > 0 ? px : DEFAULT_MAX_IMAGE_DIMENSION_PX;
};

const getMaxAttachmentSizeBytes = async (): Promise<number> => {
  return (await getMaxAttachmentSizeMb()) * 1024 * 1024;
};

const ListNotebooksQuerySchema = z.object({
  ...PaginationQuerySchema.shape,
  q: z.string().optional(),
});

const ListNotesQuerySchema = z.object({
  ...PaginationQuerySchema.shape,
  q: z.string().optional(),
  parentId: ResourceShortIdSchema.optional(),
});

const BacklinksQuerySchema = z.object({
  ...PaginationQuerySchema.shape,
  q: z.string().max(200).optional().describe("Part of a title: only the linking notes whose title contains it, in any case"),
});

const LinkedNotesQuerySchema = z.object({
  ids: z
    .string()
    .max(LINKED_NOTES_MAX * 7)
    .transform((ids) => ids.split(","))
    .pipe(z.array(ResourceShortIdSchema).max(LINKED_NOTES_MAX))
    .describe("Comma-separated note ids, as the text names them in `note://<id>`"),
});

const VersionBeforeQuerySchema = z.object({
  before: z.string().datetime({ offset: true }).describe("The newest version saved before this time"),
});

const NoteSearchQuerySchema = z.object({
  ...PaginationQuerySchema.shape,
  q: z.string().max(500).optional(),
  tags: z.string().max(1000).optional().describe("Comma-separated tags; every tag must match"),
  created_after: z.string().datetime({ offset: true }).optional(),
  created_before: z.string().datetime({ offset: true }).optional(),
  updated_after: z.string().datetime({ offset: true }).optional(),
  updated_before: z.string().datetime({ offset: true }).optional(),
});

const GlobalNoteSearchQuerySchema = NoteSearchQuerySchema.extend({
  notebook: ResourceShortIdSchema.optional().describe("Notebook ID"),
});

const NotebookActivityQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  notebook: ResourceShortIdSchema.optional(),
  note: ResourceShortIdSchema.optional(),
});

const parseSearchFilters = (query: z.infer<typeof NoteSearchQuerySchema>) => ({
  query: query.q,
  tags: query.tags?.split(","),
  createdAfter: query.created_after,
  createdBefore: query.created_before,
  updatedAfter: query.updated_after,
  updatedBefore: query.updated_before,
});

// ==========================
// Helpers
// ==========================

/** Decorate only the returned windows, in one query even when several branches open at once. */
const markFavorites = async (notebookId: string, userId: string, notes: Pick<SidebarNote, "id" | "favorite">[]) => {
  const rows = await notebooksService.note.favorites.listIds({ notebookId, userId, shortIds: notes.map((note) => note.id) });
  const favorites = new Set(rows.map((row) => row.noteId));
  for (const note of notes) if (favorites.has(note.id)) note.favorite = true;
};

const getUserBackedActor = (c: Context<AuthContext>): User | null => {
  const actor = c.get("actor");
  return actor.kind === "user" ? actor.user : actor.delegatedUser;
};
const messages = (c: Context<AuthContext>) => notebookApiMessages.resolve([getLocale(c)]).t;
const notFoundMessage = (message: string) => ({ code: "NOT_FOUND" as const, message, status: 404 as const });

const fallbackServiceMessage = (locale: string, status: number, current: string): string => {
  if (!locale.toLowerCase().startsWith("de")) return current;
  const { t } = notebookApiMessages.resolve([locale]);
  switch (status) {
    case 400:
      return t.requestInvalid;
    case 401:
      return t.authenticationRequired;
    case 403:
      return t.accessDenied;
    case 404:
      return t.resourceNotFound;
    case 409:
      return t.conflict;
    case 429:
      return t.rateLimited;
    default:
      return t.operationFailed;
  }
};

const localizeResult = <T>(result: Result<T>, locale: string): Result<T> => {
  if (result.ok || result.error.code === "LAST_MANAGER") return result;
  if (result.error.code === "NOTEBOOK_SNAPSHOT_TARGET_BLOCKED") {
    return fail({ ...result.error, message: notebookServiceMessages.resolve([locale]).t.snapshotTargetBlocked });
  }
  return fail({ ...result.error, message: fallbackServiceMessage(locale, result.error.status, result.error.message) });
};

const localizeMutationResult = <T>(result: MutationResult<T>, locale: string): MutationResult<T> => {
  if (result.ok) return result;
  return { ...result, error: fallbackServiceMessage(locale, result.status, result.error) };
};

const localizeMessageResult = <T extends { message: string }>(
  result: Result<T>,
  locale: string,
  messageKey: "apiKeyRevoked" | "snapshotUploaded",
): Result<T> => {
  const localized = localizeResult(result, locale);
  return localized.ok ? ok({ ...localized.data, message: notebookServiceMessages.resolve([locale]).t[messageKey] }) : localized;
};

const localizeSnapshotConfig = <T extends { missing: string[] }>(config: T, locale: string): T => ({
  ...config,
  missing: config.missing.map((field) => localizeNotebookSnapshotField(field, locale)),
});

const getNotebookActivityActor = (c: Context<AuthContext>) => {
  const actor = c.get("actor");
  return actor.kind === "user"
    ? ({ kind: "user", id: actor.user.id } as const)
    : ({ kind: "service_account", id: actor.serviceAccount.id } as const);
};

/** What fills in a template for the caller: now, in their time zone and language, and their name. */
const placeholderContext = (c: Context<AuthContext>): PlaceholderContext => {
  const actor = c.get("actor");
  const person = getUserBackedActor(c);
  return {
    now: new Date(),
    timeZone: getTimeZone(c),
    locale: getLocale(c),
    author: person ? person.displayName || person.uid : actor.kind === "service_account" ? actor.serviceAccount.name : "",
  };
};

const requireUserBackedActor = (c: Context<AuthContext>): Result<User> => {
  const user = getUserBackedActor(c);
  if (!user) {
    return fail(err.forbidden(messages(c).userRequired));
  }
  return ok(user);
};

const permissionFromScopes = (scopes: string[]): PermissionLevel => {
  if (scopes.includes("admin")) return "admin";
  if (scopes.includes("write")) return "write";
  if (scopes.includes("read")) return "read";
  return "none";
};

const getNotebookAccessSubject = (c: Context<AuthContext>) => {
  const user = getUserBackedActor(c);
  const accessSubject = c.get("accessSubject");
  const actor = c.get("actor");
  const serviceAccount = actor.kind === "service_account" ? actor.serviceAccount : null;
  return {
    user,
    userId: accessSubject.type === "user" ? accessSubject.userId : null,
    serviceAccountId: accessSubject.type === "service_account" ? accessSubject.serviceAccountId : null,
    serviceAccount,
    serviceAccountScopes: actor.kind === "service_account" ? actor.scopes : [],
  };
};

const getCollectionNotebookBinding = (subject: ReturnType<typeof getNotebookAccessSubject>, locale?: string): Result<string | null> => {
  if (!subject.serviceAccountId) return ok(null);
  // A standalone or agent account acts under its own grants, capped by its credential scopes.
  if (subject.serviceAccount && serviceAccountUsesOwnGrants(subject.serviceAccount.kind)) {
    return subject.serviceAccount.id === subject.serviceAccountId &&
      hasPermission(permissionFromScopes(subject.serviceAccountScopes), "read")
      ? ok(null)
      : fail(err.forbidden(notebookApiMessages.resolve(locale ? [locale] : []).t.accessDenied));
  }
  if (
    subject.serviceAccount?.kind !== "resource_bound" ||
    subject.serviceAccount.appId !== NOTEBOOKS_APP_ID ||
    subject.serviceAccount.resourceType !== NOTEBOOK_RESOURCE_TYPE ||
    !subject.serviceAccount.resourceId ||
    !z.uuid().safeParse(subject.serviceAccount.resourceId).success ||
    !hasPermission(permissionFromScopes(subject.serviceAccountScopes), "read")
  ) {
    return fail(err.forbidden(notebookApiMessages.resolve(locale ? [locale] : []).t.accessDenied));
  }
  return ok(subject.serviceAccount.resourceId);
};

/** Resolve the public notebook ID once, then authorize and operate on its UUID. */
const checkNotebookAccess = async (c: Context<AuthContext>, shortId: string, requiredLevel: NotebookMinimum = "read") => {
  const subject = getNotebookAccessSubject(c);
  const notebook = await notebooksService.notebook.getByShortId({ shortId });

  if (!notebook) {
    return {
      notebook: null,
      permission: "none" as PermissionLevel,
      error: await respond(c, fail(notFoundMessage(messages(c).notebookNotFound))),
    };
  }

  const permission = await notebooksService.notebook.permission.get({
    notebookId: notebook.id,
    permissions: c.get("notebookPermissions"),
    requiredLevel,
  });
  if (!hasPermission(permission, requiredLevel)) {
    return {
      notebook: null,
      permission: "none" as PermissionLevel,
      error: await respond(c, fail(err.forbidden(messages(c).accessDenied))),
    };
  }

  return { notebook, permission, user: subject.user };
};

/**
 * Wraps mutation results and returns a standardized message payload for API handlers.
 */
const respondMessage = async (c: Context, resultPromise: Promise<Result<void> | MutationResult<void>>, message: string) => {
  return respond(c, async () => {
    const result = await resultPromise;
    if (!result.ok) {
      return "status" in result ? localizeMutationResult(result, getLocale(c)) : localizeResult(result, getLocale(c));
    }
    return ok({ message });
  });
};

/** Resolve a public note ID and enforce notebook ownership before using its UUID. */
const requireNoteInNotebook = async (notebookId: string, noteShortId: string, locale?: string) => {
  const note = await notebooksService.note.getByShortId({ shortId: noteShortId });
  if (!note || note.notebookId !== notebookId) {
    const { t } = notebookApiMessages.resolve(locale ? [locale] : []);
    return fail(notFoundMessage(t.noteNotFound));
  }
  return ok(note);
};

/**
 * The note an editor route works on: also a template, for people who may write. Everybody else gets the answer for a note
 * that does not exist.
 */
const requireOpenNote = async (permission: PermissionLevel, notebookId: string, noteShortId: string, locale?: string) => {
  const template =
    hasPermission(permission, "write") && (await notebooksService.note.getByShortId({ shortId: noteShortId, template: true }));
  return template && template.isTemplate && template.notebookId === notebookId
    ? ok(template)
    : requireNoteInNotebook(notebookId, noteShortId, locale);
};

const pathCandidates = (candidates: NotePathCandidate[]) =>
  candidates.map((candidate) => ({ path: candidate.path, id: candidate.shortId }));

/** Render a path problem with its candidates in the request locale. */
const notePathProblemResult = (
  c: Context<AuthContext>,
  problem:
    | NotePathProblem
    | { kind: "title-exists"; title: string; candidates: NotePathCandidate[] }
    | { kind: "failed"; error: string; status: Extract<MutationResult<never>, { ok: false }>["status"] },
) => {
  const t = messages(c);
  switch (problem.kind) {
    case "invalid":
      return fail(err.badInput(t.notePathInvalid({ maxLength: NOTE_PATH_MAX_LENGTH, maxSegments: NOTE_PATH_MAX_SEGMENTS })));
    case "missing":
      return fail(notFoundMessage(t.notePathMissing({ segment: problem.segment, parentPath: problem.parentPath })));
    case "ambiguous":
      return fail({
        code: "CONFLICT" as const,
        message: localizeCloudCliText(
          getLocale(c),
          cliAmbiguityText({
            value: problem.segment,
            resources: { en: "notes", de: "Notizen" },
            candidates: pathCandidates(problem.candidates),
          }),
        ),
        status: 409 as const,
      });
    case "title-exists":
      return fail({
        code: "CONFLICT" as const,
        message: t.noteTitleExists({ title: problem.title, candidates: formatCliCandidates(pathCandidates(problem.candidates)) }),
        status: 409 as const,
      });
    case "failed":
      return localizeMutationResult<never>({ ok: false, error: problem.error, status: problem.status }, getLocale(c));
  }
};

const resolveParentShortIds = async (notes: Array<{ parentId: string | null }>) =>
  notebooksService.note.resolveIdsToShortIds({ ids: notes.flatMap((note) => (note.parentId ? [note.parentId] : [])) });

const toPublicNotes = async (notes: Parameters<typeof toPublicNote>[0][], notebookShortId: string) => {
  const parentShortIds = await resolveParentShortIds(notes);
  return notes.map((note) => toPublicNote(note, notebookShortId, note.parentId ? (parentShortIds.get(note.parentId) ?? null) : null));
};

const toPublicNoteResult = async (
  resultPromise: Promise<MutationResult<Parameters<typeof toPublicNote>[0]>>,
  notebookShortId: string,
  locale?: string,
) => {
  const result = localizeMutationResult(await resultPromise, locale ?? "en");
  if (!result.ok) return result;
  const [note] = await toPublicNotes([result.data], notebookShortId);
  return { ...result, data: note! };
};

const toPublicNotebookResult = async (resultPromise: Promise<MutationResult<Parameters<typeof toPublicNotebook>[0]>>, locale?: string) => {
  const result = localizeMutationResult(await resultPromise, locale ?? "en");
  return result.ok ? { ...result, data: toPublicNotebook(result.data) } : result;
};

type InternalNoteTreeNode = Parameters<typeof toPublicNote>[0] & { children: InternalNoteTreeNode[] };
type PublicNoteTreeNode = ReturnType<typeof toPublicNote> & { children: PublicNoteTreeNode[] };

const flattenNoteTree = (nodes: InternalNoteTreeNode[]): InternalNoteTreeNode[] =>
  nodes.flatMap((node) => [node, ...flattenNoteTree(node.children)]);

const toPublicNoteTree = async (nodes: InternalNoteTreeNode[], notebookShortId: string) => {
  const parentShortIds = await resolveParentShortIds(flattenNoteTree(nodes));
  const project = (node: InternalNoteTreeNode): PublicNoteTreeNode => ({
    ...toPublicNote(node, notebookShortId, node.parentId ? (parentShortIds.get(node.parentId) ?? null) : null),
    children: node.children.map(project),
  });
  return nodes.map(project);
};

const fileTooLarge = (c: Context, maxBytes: number) =>
  respond(c, {
    ok: false,
    error: notebookApiMessages.resolve([getLocale(c)]).t.fileTooLarge({ max: Math.round(maxBytes / 1024 / 1024) }),
    status: 413,
  });

const byteLength = (value: string): number => new TextEncoder().encode(value).byteLength;

const notePdfFilename = (title: string): string => {
  const cleaned =
    title
      .replace(/[\r\n/:*?"<>|\\]/gu, "-")
      .replace(/\s+/gu, " ")
      .trim() || "note";
  return `${cleaned.slice(0, 251)}.pdf`;
};

const notePdfError = (error: unknown, locale?: string): { message: string; status: 413 | 422 | 502 | 503 | 504 } => {
  const { t } = notebookApiMessages.resolve(locale ? [locale] : []);
  if (error instanceof GeoMapSnapshotAssetError) return { message: t.pdfFailed, status: error.code === "too_large" ? 413 : 422 };
  if (error instanceof MarkdownPdfError) {
    const message =
      error.reason === "css_too_large"
        ? t.cssTooLarge
        : error.reason === "markdown_empty"
          ? t.pdfMarkdownEmpty
          : error.reason === "unknown_template"
            ? t.pdfTemplateUnknown
            : error.code === "invalid_css"
              ? t.pdfCssInvalid
              : error.code === "external_asset_unsupported"
                ? t.pdfExternalAsset
                : t.pdfMarkdownInvalid;
    return { message, status: 422 };
  }
  if (error instanceof GotenbergRenderError) {
    switch (error.code) {
      case "busy":
        return { message: t.pdfBusy, status: 503 };
      // The rendered note, not its Markdown, exceeds the operator's render budget.
      case "html_too_large":
      case "pdf_too_large":
        return { message: t.pdfNoteTooLarge, status: 413 };
      case "not_configured":
        return { message: t.pdfNotConfigured, status: 503 };
      case "timeout":
        return { message: t.pdfTimeout, status: 504 };
      default:
        return { message: t.pdfFailed, status: 502 };
    }
  }
  return { message: t.pdfFailed, status: 502 };
};

// ==========================
// Routes
// ==========================
//
// This Hono is mounted at `/api/notebooks`, so its sub-routes become:
//   /api/notebooks/ws/*      — Yjs realtime collab WebSocket (own auth)
//   /api/notebooks/...       — CRUD endpoints (auth.requireRole("authenticated"))
//
// The WebSocket mounts BEFORE the auth middleware so it keeps its own
// permission gating instead of inheriting `requireRole("authenticated")`.

import wsRoutes from "../ws";
import templatesRoutes from "./templates";

// Keyed by the Hono context: bodyLimit replaces c.req.raw before the handler runs.
const notePdfAdmissions = new WeakMap<
  Context,
  { notebook: Notebook; note: Note; raw: Request; config: GotenbergConfig; maxAttachmentBytes: number }
>();

const renderNotePdfResponse = async (c: Context<AuthContext>, input: z.infer<typeof NotePdfRequestSchema>, mapSnapshots?: FormData) => {
  const { notebook, note, raw, config, maxAttachmentBytes } = notePdfAdmissions.get(c)!;
  const notebookId = notebook.id;

  if (byteLength(input.markdown) > MARKDOWN_PDF_MAX_MARKDOWN_BYTES) {
    return respond(c, { ok: false, error: messages(c).markdownTooLarge, status: 413 });
  }
  if (input.customCss && byteLength(input.customCss) > MARKDOWN_PDF_MAX_CUSTOM_CSS_BYTES) {
    return respond(c, { ok: false, error: messages(c).cssTooLarge, status: 413 });
  }
  if (activeNotePdfConversions >= NOTE_PDF_MAX_ACTIVE_CONVERSIONS) {
    return respond(c, { ok: false, error: messages(c).pdfBusy, status: 503 });
  }

  activeNotePdfConversions += 1;
  // The body was read under the default idle timeout, so a slow upload cannot keep the socket open longer.
  // Preparation and rendering each get one phase, plus 10 s for assembly and cleanup.
  c.req.raw = raw;
  try {
    setRequestTimeout(c, Math.min(REQUEST_IDLE_TIMEOUT_MAX_SECONDS, Math.ceil((2 * notePdfPhaseMs(config) + 10_000) / 1000)));
    const filename = notePdfFilename(note.title);
    // Query blocks resolve for the same access subject checkNotebookAccess authorized.
    const subject = getNotebookAccessSubject(c);
    const rendered = await renderNotePdf(
      {
        markdown: input.markdown,
        publicOrigin: publicCloudOrigin(await settings.get<string>("app.url")),
        title: note.title.trim() || filename.slice(0, -".pdf".length),
        template: note.isTemplate,
        templateId: input.templateId,
        customCss: input.customCss,
        notebookId,
        notebookShortId: notebook.shortId,
        noteId: note.id,
        noteShortId: note.shortId,
        userId: subject.userId,
        serviceAccountId: subject.serviceAccountId,
        // checkNotebookAccess admitted a resource-bound account only for this notebook.
        boundNotebookId: subject.serviceAccount?.kind === "resource_bound" ? notebookId : null,
        bypassAccess: subject.user ? hasRole(subject.user, "admin") : false,
        locale: getLocale(c),
      },
      { config, maxAttachmentBytes, signal: raw.signal, mapSnapshots },
    );
    const omissionsHeader = encodeNotePdfOmissions(rendered.omissions);
    const buffer = new Uint8Array(rendered.pdf);
    return new Response(new Blob([buffer], { type: "application/pdf" }), {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Disposition": contentDisposition(filename, "attachment"),
        "Content-Type": "application/pdf",
        "X-Content-Type-Options": "nosniff",
        ...(omissionsHeader ? { [NOTE_PDF_OMISSIONS_HEADER]: omissionsHeader } : {}),
      },
    });
  } catch (cause) {
    const projected = notePdfError(cause, getLocale(c));
    return respond(c, { ok: false, error: projected.message, status: projected.status });
  } finally {
    activeNotePdfConversions -= 1;
    setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
  }
};

const app = new Hono<AuthContext>()
  .use("/", middleware.noTransform())
  .use("/search", middleware.noTransform())
  .use("/search/*", middleware.noTransform())
  .use("/:id/route-state", middleware.noTransform())
  .use("/:id/route-state/*", middleware.noTransform())
  .route("/ws", wsRoutes)
  .use(rateLimit())
  .use(auth.requireRole("authenticated"))
  .use(notebookPermissionMiddleware)
  .route("/templates", templatesRoutes)
  .route("/annotations", annotationResourceRoutes)
  .route("/notes/:noteId/annotations", annotationRoutes)
  .route("/:id/callouts", calloutRoutes)
  .route("/:id/trash", trashRoutes)

  // ==========================
  // NOTEBOOKS
  // ==========================

  // List Notebooks
  .get(
    "/",
    describeRoute({
      tags: ["Notebooks"],
      summary: "List notebooks",
      description: "List all notebooks accessible to the current user.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.object({
            data: z.array(NotebookSchema),
            pagination: PaginationResponseSchema,
          }),
          "Paginated list of notebooks",
        ),
      },
    }),
    v("query", ListNotebooksQuerySchema),
    async (c) => {
      const subject = getNotebookAccessSubject(c);
      const binding = getCollectionNotebookBinding(subject, getLocale(c));
      if (!binding.ok) return respond(c, binding);
      const query = c.req.valid("query");
      const pagination = parsePagination(query);
      const result = await notebooksService.notebook.list({
        userId: subject.userId,
        serviceAccountId: subject.serviceAccountId,
        boundNotebookId: binding.data,
        pagination,
        filter: { query: query.q },
      });
      return respond(
        c,
        ok({
          data: result.items.map(toPublicNotebook),
          pagination: createPagination(pagination, result.total),
        }),
      );
    },
  )

  // Create Notebook
  .post(
    "/",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Create notebook",
      description: "Create a new notebook. Creator automatically gets admin access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NotebookSchema, "Created notebook"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
      },
    }),
    v("json", CreateNotebookSchema),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const user = userResult.data;
      const { welcomeNote, ...data } = c.req.valid("json");
      return respond(
        c,
        toPublicNotebookResult(
          notebooksService.notebook.create({ data, creatorId: user.id, seedWelcome: welcomeNote ?? true, locale: getLocale(c) }),
          getLocale(c),
        ),
      );
    },
  )

  // Search accessible notes across notebooks. This static route must stay
  // before `/:id` so Hono does not interpret "search" as a notebook id.
  .get(
    "/search",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Search accessible notes",
      description: "Full-text search across accessible notebooks with optional notebook, tag, and timestamp filters.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.object({ data: z.array(NoteSearchHitSchema), pagination: PaginationResponseSchema }), "Search results"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
      },
    }),
    v("query", GlobalNoteSearchQuerySchema),
    async (c) => {
      const subject = getNotebookAccessSubject(c);
      const binding = getCollectionNotebookBinding(subject, getLocale(c));
      if (!binding.ok) return respond(c, binding);
      const query = c.req.valid("query");
      const pagination = parsePagination(query);

      let notebookId: string | undefined = binding.data ?? undefined;
      if (query.notebook) {
        const checked = await checkNotebookAccess(c, query.notebook);
        if (checked.error) return checked.error;
        notebookId = checked.notebook!.id;
      }

      const result = await notebooksService.note.searchAcross({
        userId: subject.userId,
        serviceAccountId: subject.serviceAccountId,
        boundNotebookId: binding.data,
        notebookId,
        filters: parseSearchFilters(query),
        pagination,
      });
      const parentShortIds = await resolveParentShortIds(result.hits.map((hit) => hit.note));
      return respond(
        c,
        ok({
          data: result.hits.map(({ note, ...hit }) => {
            const projected = toPublicNote(note, hit.notebook.shortId, note.parentId ? (parentShortIds.get(note.parentId) ?? null) : null);
            const { contentMd: _contentMd, ...summary } = projected;
            return {
              ...hit,
              note: summary,
              notebook: { id: hit.notebook.shortId, name: hit.notebook.name, icon: hit.notebook.icon },
            };
          }),
          pagination: createPagination(pagination, result.total),
        }),
      );
    },
  )

  // Resolve a note by its globally unique ID. This static route must stay
  // before `/:id` so Hono does not interpret "notes" as a notebook id.
  .get(
    "/notes/:noteId",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Get note by ID",
      description: "Get note details without content by note ID alone. The response names the note's notebook.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NoteSchema, "Note details"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
      },
    }),
    async (c) => {
      const found = await notebooksService.note.getByShortId({ shortId: c.req.param("noteId")! });
      const notebook = found ? await notebooksService.notebook.get({ id: found.notebookId }) : null;
      if (!found || !notebook) return respond(c, fail(notFoundMessage(messages(c).noteNotFound)));
      const { error } = await checkNotebookAccess(c, notebook.shortId);
      if (error) return error;
      const [data] = await toPublicNotes([found], notebook.shortId);
      return respond(c, ok(data!));
    },
  )

  .get(
    "/overview/activity",
    describeRoute({
      tags: ["Notebooks"],
      summary: "List notebook activity",
      description: "List durable activity across accessible notebooks, optionally filtered to one notebook or note.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.object({ data: z.array(NotebookActivitySchema), nextCursor: z.string().nullable() }), "Notebook activity"),
        400: jsonResponse(ErrorResponseSchema, "Invalid cursor or filter"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook or note not found"),
      },
    }),
    v("query", NotebookActivityQuerySchema),
    async (c) => {
      const subject = getNotebookAccessSubject(c);
      const binding = getCollectionNotebookBinding(subject, getLocale(c));
      if (!binding.ok) return respond(c, binding);
      const query = c.req.valid("query");
      let notebookId: string | null = binding.data;
      let noteId: string | null = null;

      if (query.notebook) {
        const checked = await checkNotebookAccess(c, query.notebook);
        if (checked.error) return checked.error;
        notebookId = checked.notebook!.id;
      }

      if (query.note) {
        const found = await notebooksService.note.getByShortId({ shortId: query.note, template: true });
        // A template is there only for people who may write in its notebook.
        const hidden =
          found?.isTemplate &&
          !hasPermission(
            await notebooksService.notebook.permission.get({ notebookId: found.notebookId, permissions: c.get("notebookPermissions") }),
            "write",
          );
        const note = hidden ? null : found;
        if (!note) return respond(c, fail(notFoundMessage(messages(c).noteNotFound)));
        const notebook = await notebooksService.notebook.get({ id: note.notebookId });
        if (!notebook) return respond(c, fail(notFoundMessage(messages(c).notebookNotFound)));
        const checked = await checkNotebookAccess(c, notebook.shortId);
        if (checked.error) return checked.error;
        if (notebookId && notebookId !== note.notebookId) {
          return respond(c, fail(err.badInput(messages(c).noteNotebookMismatch)));
        }
        notebookId = note.notebookId;
        noteId = note.id;
      }

      try {
        const page = await notebooksService.activity.list({
          userId: subject.userId,
          serviceAccountId: subject.serviceAccountId,
          bypassAccess: Boolean(subject.user && hasRole(subject.user, "admin")),
          notebookId,
          noteId,
          cursor: query.cursor,
          limit: query.limit,
        });
        return respond(
          c,
          ok({
            data: page.items.map((item) => ({
              ...item,
              notebook: {
                id: item.notebook.shortId,
                name: item.notebook.name,
                icon: item.notebook.icon,
              },
              note: item.note ? { id: item.note.shortId, title: item.note.title } : null,
            })),
            nextCursor: page.nextCursor,
          }),
        );
      } catch (error) {
        if (error instanceof InvalidActivityCursorError) {
          return respond(c, fail(err.badInput(messages(c).invalidActivityCursor)));
        }
        throw error;
      }
    },
  )

  // Get Notebook
  .get(
    "/:id",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Get notebook",
      description: "Get notebook details.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NotebookSchema, "Notebook details"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    async (c) => {
      const id = c.req.param("id")!;

      const { notebook, error } = await checkNotebookAccess(c, id);
      if (error) return error;

      return respond(c, ok(toPublicNotebook(notebook!)));
    },
  )

  // Update Notebook
  .patch(
    "/:id",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Update notebook",
      description:
        "Update notebook settings. Requires write permission; the default presentation mode and `noteDeletePermission` require admin permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NotebookSchema, "Updated notebook"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    v("json", UpdateNotebookSchema),
    async (c) => {
      const data = c.req.valid("json");

      const requiredLevel = data.defaultPresentationMode !== undefined || data.noteDeletePermission !== undefined ? "admin" : "write";
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!, requiredLevel);
      if (error) return error;

      let homepageNoteId = data.homepageNoteId;
      if (homepageNoteId) {
        const homepage = await requireNoteInNotebook(notebook!.id, homepageNoteId, getLocale(c));
        if (!homepage.ok) return respond(c, homepage);
        homepageNoteId = homepage.data.id;
      }

      return respond(
        c,
        toPublicNotebookResult(
          notebooksService.notebook.update({
            id: notebook!.id,
            data: { ...data, homepageNoteId },
            dateConfig: getDateConfig(c),
          }),
          getLocale(c),
        ),
      );
    },
  )

  // Delete Notebook
  .delete(
    "/:id",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Delete notebook",
      description: "Delete a notebook and all its notes. Requires admin permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Notebook deleted"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    async (c) => {
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!, "admin");
      if (error) return error;
      return respondMessage(c, notebooksService.notebook.remove({ id: notebook!.id }), messages(c).notebookDeleted);
    },
  )

  // ==========================
  // NOTES
  // ==========================

  // Get Note Tree
  .get(
    "/:id/tree",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Get note tree",
      description: "Get the complete hierarchical tree of notes in a notebook.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.array(NoteTreeNodeSchema), "Note tree"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;

      const { notebook, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;

      const tree = await notebooksService.note.getTree({ notebookId, locale: getLocale(c) });
      return respond(c, ok(await toPublicNoteTree(tree, notebook!.shortId)));
    },
  )

  // Canonical browser snapshot for the mounted notebook workspace
  .get(
    "/:id/workspace-state",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Get notebook workspace state",
      description: "Returns the authorized durable state rendered by the mounted notebook workspace.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(WorkspaceStateSchema, "Notebook workspace state"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const { notebook, permission, error } = await checkNotebookAccess(c, c.req.param("id")!);
      if (error) return error;

      const permissions = c.get("notebookPermissions");
      const [favoriteRows, tags, counts, attachmentCount, pageTemplates, calloutLooks] = await Promise.all([
        notebooksService.note.favorites.listIds({ notebookId: notebook!.id, userId: userResult.data.id }),
        notebooksService.tag.listForNotebook({ notebookId: notebook!.id }),
        notebooksService.note.trash.counts({ notebookId: notebook!.id }),
        notebooksService.attachment.count({ notebookId: notebook!.id }),
        notebooksService.pageTemplate.list({ notebookId: notebook!.id, permissions, locale: getLocale(c) }),
        notebooksService.calloutLook.list({ notebookId: notebook!.id, permissions, locale: getLocale(c) }),
      ]);
      if (!pageTemplates.ok) return respond(c, pageTemplates);
      if (!calloutLooks.ok) return respond(c, calloutLooks);
      return respond(
        c,
        ok({
          notebook: toPublicNotebook(notebook!),
          favoriteNoteIds: favoriteRows.map((row) => row.noteId),
          tags,
          noteCount: counts.notes,
          attachmentCount,
          trashCount: hasPermission(permission, "write") ? counts.trashed : null,
          pageTemplates: pageTemplates.data,
          calloutLooks: calloutLooks.data,
        }),
      );
    },
  )

  // The sidebar's open levels, a window of rows each, without Markdown
  .get(
    "/:id/tree/levels",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Get sidebar tree levels",
      description:
        "Returns windows of note rows for the requested levels, in the order on screen, and optionally the levels that lead to one note. Each request is bounded by the levels it names.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.object({ levels: z.array(SidebarLevelSchema), expandedIds: z.array(ResourceShortIdSchema) }), "Tree levels"),
        400: jsonResponse(ErrorResponseSchema, "Invalid levels"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    v("query", SidebarLevelsQuerySchema),
    async (c) => {
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!);
      if (error) return error;
      const query = c.req.valid("query");
      const requested = (query.levels ? query.levels.split(",") : []).map((entry) => SIDEBAR_LEVEL_PATTERN.exec(entry));
      if (requested.length > SIDEBAR_MAX_LEVELS || requested.some((match) => !match || Number(match[3]) > SIDEBAR_MAX_WINDOW)) {
        return respond(c, fail(err.badInput(messages(c).requestInvalid)));
      }
      const parentShortIds = requested.map((match) => match![1]).filter((id): id is string => !!id);
      const parents = await resolveNotebookNoteIds(notebook!.id, [...parentShortIds, ...(query.reveal ? [query.reveal] : [])]);
      const scope = {
        notebookId: notebook!.id,
        sort: query.sort,
        locale: getLocale(c),
        homepageId: notebook!.homepageNoteId,
        book: query.book === "1",
      };
      const known = requested.filter((match) => !match![1] || parents.has(match![1]));
      const [levels, revealed] = await Promise.all([
        notebooksService.note.sidebar.levels({
          ...scope,
          levels: known.map((match) => ({
            parentId: match![1] ? parents.get(match![1])! : null,
            offset: Number(match![2]),
            limit: Number(match![3]),
          })),
        }),
        query.reveal && parents.has(query.reveal)
          ? notebooksService.note.sidebar.reveal({ ...scope, noteId: parents.get(query.reveal)! })
          : Promise.resolve(null),
      ]);
      // A parent that left the notebook answers as an empty level, so the sidebar drops it.
      const gone = requested
        .filter((match) => match![1] && !parents.has(match![1]))
        .map((match) => ({ parentId: match![1]!, total: 0, offset: 0, items: [] }));
      const windows = [...levels, ...gone, ...(revealed?.levels ?? [])];
      const user = getUserBackedActor(c);
      if (user && !scope.book)
        await markFavorites(
          notebook!.id,
          user.id,
          windows.flatMap((level) => level.items),
        );
      return respond(c, ok({ levels: windows, expandedIds: revealed?.expandedIds ?? [] }));
    },
  )

  // Same rows and ordering as the notes table. The first page already supplied the total.
  .get(
    "/:id/note-list",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Read a page of the notes table",
      description: "Returns up to 50 notes with previews and favorite status, filtered and sorted across this notebook.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.object({
            page: z.number().int().positive(),
            items: z.array(NoteListItemSchema),
            hasMore: z.boolean(),
            total: z.number().int().nonnegative().optional().describe("All notes that match, only when the request asks for it"),
          }),
          "Notes table rows",
        ),
        400: jsonResponse(ErrorResponseSchema, "Invalid query"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    v("query", NoteListQuerySchema),
    async (c) => {
      const actor = requireUserBackedActor(c);
      if (!actor.ok) return respond(c, actor);
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!);
      if (error) return error;
      const { page, favorite, q, tag, sort, direction, total } = c.req.valid("query");
      const notebookId = notebook!.id;
      const params = {
        notebookId,
        userId: actor.data.id,
        offset: (page - 1) * NOTES_PER_PAGE,
        limit: NOTES_PER_PAGE,
        favorite: favorite === undefined ? undefined : favorite === "yes",
        search: q ?? null,
        tag: tag ?? null,
        sort,
        direction,
      };
      const counted = total ? await notebooksService.pages.list(params) : null;
      const result = counted
        ? { items: counted.items, hasMore: page * NOTES_PER_PAGE < counted.total }
        : await notebooksService.pages.next(params);
      const items = result.items.map(({ shortId, ...row }) => ({ id: shortId, ...row, favorite: favorite === "yes" }));
      if (favorite === undefined) await markFavorites(notebookId, actor.data.id, items);
      c.header("Cache-Control", "private, no-store");
      return respond(
        c,
        ok({ page, items, hasMore: page < NOTES_PAGE_MAX && result.hasMore, ...(counted ? { total: counted.total } : {}) }),
      );
    },
  )
  // The notes of a sidebar filter, newest first
  .get(
    "/:id/tree/list",
    describeRoute({
      tags: ["Notebooks"],
      summary: "List notes of a sidebar filter",
      description: "Returns a page of the person's favorites, the most recently changed notes, or the notes with one tag, newest first.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.object({
            total: z.number().int().nonnegative(),
            offset: z.number().int().nonnegative(),
            items: z.array(SidebarNoteSchema.extend({ tags: z.array(z.string()) })),
          }),
          "Filtered notes",
        ),
        400: jsonResponse(ErrorResponseSchema, "Invalid filter"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    v("query", SidebarListQuerySchema),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!);
      if (error) return error;
      const query = c.req.valid("query");
      if (query.view === "tag" && !query.tag) return respond(c, fail(err.badInput(messages(c).requestInvalid)));
      const list = await notebooksService.note.sidebar.list({ notebookId: notebook!.id, userId: userResult.data.id, ...query });
      await markFavorites(notebook!.id, userResult.data.id, list.items);
      return respond(c, ok(list));
    },
  )

  // Server-computed route state for enhanced note navigation
  .get(
    "/:id/book",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Load a Book page",
      ...requiresAuth,
      description:
        "Returns server-rendered Book content and reading navigation for a note or tag in this notebook. Never includes collaboration state.",
      responses: {
        200: jsonResponse(BookSnapshotSchema, "Book page"),
        400: jsonResponse(ErrorResponseSchema, "Invalid Book target"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Page not found"),
      },
    }),
    v("query", RouteStateQuerySchema),
    async (c) => {
      const actor = requireUserBackedActor(c);
      if (!actor.ok) return respond(c, actor);
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!);
      if (error) return error;
      const result = await loadBookRoute({
        permissions: c.get("notebookPermissions"),
        notebookId: notebook!.id,
        notebookShortId: notebook!.shortId,
        requestId: c.req.header("x-request-id")?.slice(0, 200) ?? crypto.randomUUID(),
        userId: actor.data.id,
        bypassAccess: hasRole(actor.data, "admin"),
        locale: getLocale(c),
        origin: new URL(c.req.url).origin,
        href: c.req.valid("query").href,
        geoCaller: {
          cookie: c.req.header("Cookie"),
          authorization: c.req.header("Authorization"),
          locale: getLocale(c),
          signal: c.req.raw.signal,
        },
      });
      c.header("Cache-Control", "private, no-store");
      if (result.kind === "denied") return respond(c, fail(err.forbidden(messages(c).accessDenied)));
      if (result.kind === "not_found") return respond(c, fail(notFoundMessage(messages(c).noteNotFound)));
      if (result.kind === "invalid") return respond(c, fail(err.badInput(messages(c).invalidBookTarget)));
      return respond(c, ok(result.snapshot));
    },
  )
  .post(
    "/:id/notes/:noteId/block-preview",
    auth.readOnly,
    describeRoute({
      tags: ["Notebooks"],
      summary: "Preview query and contents blocks",
      ...requiresAuth,
      description:
        "Omit markdown to preview the saved note with read access. Supplying a draft requires write access and an unlocked note; nothing is saved.",
      responses: {
        200: jsonResponse(BlockPreviewSchema, "Rendered blocks and source diagnostics"),
        403: jsonResponse(ErrorResponseSchema, "Access denied or note locked"),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
        413: jsonResponse(ErrorResponseSchema, "Preview request too large"),
      },
    }),
    bodyLimit({ maxSize: BLOCK_PREVIEW_MAX_REQUEST_BYTES }),
    v("json", BlockPreviewInputSchema),
    async (c) => {
      const actor = requireUserBackedActor(c);
      if (!actor.ok) return respond(c, actor);
      const { markdown, pages } = c.req.valid("json");
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!, markdown === undefined ? "read" : "write");
      if (error) return error;
      const result = await loadBookBlockPreview({
        permissions: c.get("notebookPermissions"),
        notebookId: notebook!.id,
        notebookShortId: notebook!.shortId,
        noteShortId: c.req.param("noteId")!,
        userId: actor.data.id,
        bypassAccess: hasRole(actor.data, "admin"),
        locale: getLocale(c),
        ...(markdown === undefined ? {} : { markdown }),
        geoCaller: {
          cookie: c.req.header("Cookie"),
          authorization: c.req.header("Authorization"),
          locale: getLocale(c),
          signal: c.req.raw.signal,
        },
        pages: new Map(Object.entries(pages ?? {}).map(([line, page]) => [Number(line), page])),
      });
      c.header("Cache-Control", "private, no-store");
      if (result.kind === "denied") return respond(c, fail(err.forbidden(messages(c).accessDenied)));
      if (result.kind === "not_found") return respond(c, fail(notFoundMessage(messages(c).noteNotFound)));
      return respond(c, ok(result.preview));
    },
  )
  .get(
    "/:id/route-state",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Resolve notebook route state",
      description:
        "Returns server-computed route state for enhanced navigation inside a mounted notebook workspace. Non-handleable targets return kind=fallback.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(RouteStateResponseSchema, "Route state"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    v("query", RouteStateQuerySchema),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const user = userResult.data;
      const { notebook, permission, error } = await checkNotebookAccess(c, c.req.param("id")!);
      if (error) return error;

      const requestId = c.req.header("x-request-id")?.slice(0, 200) ?? crypto.randomUUID();
      const { href, draw } = c.req.valid("query");
      const bypassAccess = hasRole(user, "admin");
      const locale = getLocale(c);
      const permissions = c.get("notebookPermissions");
      const signal = c.req.raw.signal;
      const data = await loadEditableNoteRouteData({
        requestId,
        notebookId: notebook!.id,
        notebookShortId: notebook!.shortId,
        href,
        origin: new URL(c.req.url).origin,
        canWrite: permission === "write" || permission === "admin",
        defaultPresentationMode: notebook!.defaultPresentationMode,
        userId: user.id,
        bypassAccess,
        readFirstView: async (note) => {
          const admitted = await permissions.context.require(permissions.rule, notebook!.id, "read");
          if (!admitted.ok) return { early: null, annotations: null };
          const [early, comments] = await Promise.all([
            draw
              ? readEarlyBlocks({
                  proof: admitted.data,
                  rule: permissions.rule,
                  notebookId: notebook!.id,
                  notebookShortId: notebook!.shortId,
                  noteId: note.id,
                  noteShortId: note.shortId,
                  userId: user.id,
                  locale,
                  text: editorText(note.contentMd ?? "", false),
                  part: draw,
                  waitMs: NEXT_NOTE_BLOCKS_WAIT_MS,
                  linkMode: "write",
                  bypassAccess,
                  geoCaller: { cookie: c.req.header("Cookie"), authorization: c.req.header("Authorization"), locale, signal },
                })
              : null,
            // Comments that cannot be read now are read by the editor, which says so if it fails.
            annotations
              .list(
                note.shortId,
                {},
                { permissions, actor: c.get("actor"), accessSubject: c.get("accessSubject"), locale, requestId, signal },
              )
              .catch(() => null),
          ]);
          if (!comments?.ok) return { early, annotations: null };
          const { text, ...projection } = comments.data;
          return { early, annotations: { ...projection, text: text === note.contentMd ? undefined : text } };
        },
      });

      return respond(c, ok(data));
    },
  )

  // List current user's favorite note ids
  .get(
    "/:id/favorites",
    describeRoute({
      tags: ["Notebooks"],
      summary: "List favorite notes",
      description: "List the current user's favorite notes in a notebook.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.array(FavoriteNoteSchema), "Favorite note ids"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const user = userResult.data;
      let notebookId = c.req.param("id")!;
      const { notebook, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;
      const favorites = await notebooksService.note.favorites.listIds({ notebookId, userId: user.id });
      return respond(c, ok(favorites));
    },
  )

  // List Notes (flat)
  .get(
    "/:id/notes",
    describeRoute({
      tags: ["Notebooks"],
      summary: "List notes",
      description: "List all notes in a notebook (flat list).",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.object({
            data: z.array(NoteSchema),
            pagination: PaginationResponseSchema,
          }),
          "Paginated list of notes",
        ),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    v("query", ListNotesQuerySchema),
    async (c) => {
      let notebookId = c.req.param("id")!;
      const query = c.req.valid("query");
      const pagination = parsePagination(query);

      const { notebook, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;

      let parentId: string | undefined;
      if (query.parentId) {
        const parent = await requireNoteInNotebook(notebookId, query.parentId, getLocale(c));
        if (!parent.ok) return respond(c, parent);
        parentId = parent.data.id;
      }

      const result = await notebooksService.note.list({
        notebookId,
        pagination,
        filter: {
          query: query.q,
          parentId,
        },
      });
      return respond(
        c,
        ok({
          data: await toPublicNotes(result.items, notebook!.shortId),
          pagination: createPagination(pagination, result.total),
        }),
      );
    },
  )

  // Content-free outline for path addressing and the CLI mirror
  .get(
    "/:id/outline",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Get note outline",
      description: "List every note of a notebook without content, in stable ID order and bounded pages.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.object({
            data: z.array(NoteOutlineEntrySchema),
            pagination: PaginationResponseSchema,
          }),
          "Paginated note outline",
        ),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    v("query", NoteOutlineQuerySchema),
    async (c) => {
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!);
      if (error) return error;
      const query = c.req.valid("query");
      const offset = (query.page - 1) * query.per_page;
      const result = await notebooksService.note.paths.outline({
        notebookId: notebook!.id,
        pagination: { limit: query.per_page, offset },
      });
      return respond(
        c,
        ok({
          data: result.items.map((entry) => ({
            id: entry.shortId,
            parentId: entry.parentShortId,
            title: entry.title,
            position: entry.position,
            hasChildren: entry.hasChildren,
            updatedAt: entry.updatedAt,
          })),
          pagination: createPagination({ page: query.page, perPage: query.per_page, offset }, result.total),
        }),
      );
    },
  )

  // Notes by title, for pickers
  .get(
    "/:id/titles",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Find notes by title",
      description:
        "List the notes whose title contains the text, without content: the exact title first, then titles that start with it. Without text, the last changed notes.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NoteTitlesSchema, "Matching notes"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    v("query", NoteTitlesQuerySchema),
    async (c) => {
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!);
      if (error) return error;
      const query = c.req.valid("query");
      const result = await notebooksService.note.findByTitle({
        notebookId: notebook!.id,
        query: query.q ?? "",
        limit: query.limit ?? NOTE_TITLES_MAX,
      });
      return respond(c, ok({ data: result.notes.map((note) => ({ id: note.shortId, title: note.title })), hasMore: result.hasMore }));
    },
  )

  // Resolve an address path to one note
  .get(
    "/:id/resolve",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Resolve note path",
      description:
        "Resolve a notebook-relative address path. Each segment matches the child notes whose title has the same slug; a segment that matches several notes fails with the candidates.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(ResolvedNoteSchema, "Resolved note"),
        400: jsonResponse(ErrorResponseSchema, "Invalid path"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "No note matches the path"),
        409: jsonResponse(ErrorResponseSchema, "The path matches several notes"),
      },
    }),
    v("query", ResolveNotePathQuerySchema),
    async (c) => {
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!);
      if (error) return error;
      const result = await notebooksService.note.paths.resolve({ notebookId: notebook!.id, path: c.req.valid("query").path });
      if (!result.ok) return respond(c, notePathProblemResult(c, result.problem));
      const [data] = await toPublicNotes([result.note], notebook!.shortId);
      return respond(c, ok({ ...data!, path: result.path }));
    },
  )

  // Create Note
  .get(
    "/:id/page-templates",
    describeRoute({
      tags: ["Notebooks:Page templates"],
      summary: "List page templates",
      description: `The notebook's own templates by name (at most ${PAGE_TEMPLATE_LIMIT}), then the built-in ones, in the caller's language.`,
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.array(PageTemplateSchema), "Page templates"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    async (c) => {
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!);
      if (error) return error;
      return respond(
        c,
        notebooksService.pageTemplate.list({ notebookId: notebook!.id, permissions: c.get("notebookPermissions"), locale: getLocale(c) }),
      );
    },
  )

  .post(
    "/:id/page-templates",
    describeRoute({
      tags: ["Notebooks:Page templates"],
      summary: "Save a page as a template",
      description:
        "Copies the page's current text, symbol, cover and files into a new template of its notebook. New notes from it go below the page's parent. A name must be free in the notebook, ignoring case.",
      ...requiresAuth,
      responses: {
        201: jsonResponse(PageTemplateSchema, "Saved template"),
        400: jsonResponse(ErrorResponseSchema, "Invalid name or page too long"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook or page not found"),
        409: jsonResponse(ErrorResponseSchema, "Name taken or template limit reached"),
      },
    }),
    v("json", CreatePageTemplateSchema),
    async (c) => {
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!, "write");
      if (error) return error;
      const body = c.req.valid("json");
      const note = await requireNoteInNotebook(notebook!.id, body.noteId, getLocale(c));
      if (!note.ok) return respond(c, note);
      return respond(
        c,
        notebooksService.pageTemplate.create({
          notebookId: notebook!.id,
          permissions: c.get("notebookPermissions"),
          name: body.name,
          noteId: note.data.id,
          createdBy: getUserBackedActor(c)?.id ?? null,
          actor: getNotebookActivityActor(c),
          locale: getLocale(c),
        }),
        201,
      );
    },
  )

  .patch(
    "/:id/page-templates/:templateId",
    describeRoute({
      tags: ["Notebooks:Page templates"],
      summary: "Rename a page template, replace its content or set where its notes go",
      ...requiresAuth,
      responses: {
        200: jsonResponse(PageTemplateSchema, "Changed template"),
        400: jsonResponse(ErrorResponseSchema, "Invalid name, page too long, or a built-in template"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook, template or page not found"),
        409: jsonResponse(ErrorResponseSchema, "Name taken"),
      },
    }),
    v("param", z.object({ id: z.string(), templateId: PageTemplateIdSchema })),
    v("json", UpdatePageTemplateSchema),
    async (c) => {
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!, "write");
      if (error) return error;
      const body = c.req.valid("json");
      let noteId: string | undefined;
      if (body.noteId) {
        const note = await requireNoteInNotebook(notebook!.id, body.noteId, getLocale(c));
        if (!note.ok) return respond(c, note);
        noteId = note.data.id;
      }
      let targetId = body.targetId;
      if (targetId) {
        const target = await requireNoteInNotebook(notebook!.id, targetId, getLocale(c));
        if (!target.ok) return respond(c, target);
        targetId = target.data.id;
      }
      return respond(
        c,
        notebooksService.pageTemplate.update({
          notebookId: notebook!.id,
          templateId: c.req.valid("param").templateId,
          permissions: c.get("notebookPermissions"),
          name: body.name,
          noteId,
          targetId,
          actor: getNotebookActivityActor(c),
          createdBy: getUserBackedActor(c)?.id ?? null,
          locale: getLocale(c),
        }),
      );
    },
  )

  .delete(
    "/:id/page-templates/:templateId",
    describeRoute({
      tags: ["Notebooks:Page templates"],
      summary: "Delete a page template",
      description: "Deletes the template for good, with the files only it shows. Pages made from it stay as they are.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Deleted"),
        400: jsonResponse(ErrorResponseSchema, "A built-in template"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook or template not found"),
      },
    }),
    v("param", z.object({ id: z.string(), templateId: PageTemplateIdSchema })),
    async (c) => {
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!, "write");
      if (error) return error;
      return respondMessage(
        c,
        notebooksService.pageTemplate.remove({
          notebookId: notebook!.id,
          templateId: c.req.valid("param").templateId,
          permissions: c.get("notebookPermissions"),
          locale: getLocale(c),
        }),
        messages(c).pageTemplateDeleted,
      );
    },
  )

  .post(
    "/:id/page-templates/:templateId/note",
    describeRoute({
      tags: ["Notebooks:Page templates"],
      summary: "Turn a page template into a normal note",
      description:
        "The template becomes a note below the note its new notes went to, with its text, files, versions and comments. Only for a template that is a note.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.object({ id: ResourceShortIdSchema }), "The note, under the template's ID"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook or template not found"),
      },
    }),
    v("param", z.object({ id: z.string(), templateId: PageTemplateIdSchema })),
    async (c) => {
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!, "write");
      if (error) return error;
      return respond(
        c,
        notebooksService.pageTemplate.turnIntoNote({
          notebookId: notebook!.id,
          templateId: c.req.valid("param").templateId,
          permissions: c.get("notebookPermissions"),
          actor: getNotebookActivityActor(c),
          locale: getLocale(c),
        }),
      );
    },
  )

  .get(
    "/:id/page-templates/:templateId/draft",
    describeRoute({
      tags: ["Notebooks:Page templates"],
      summary: "Fill in a page template",
      description:
        "The template's Markdown with its placeholders ({{date}}, {{date+14}}, {{date-7}}, {{time}}, {{week}}, {{month}}, {{year}} and {{author}}) filled in, in the caller's language and time zone, as a new page from it would start. Needs write access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(PageTemplateDraftSchema, "Filled-in template"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook or template not found"),
      },
    }),
    v("param", z.object({ id: z.string(), templateId: PageTemplateIdSchema })),
    async (c) => {
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!, "write");
      if (error) return error;
      return respond(
        c,
        notebooksService.pageTemplate.draft({
          notebookId: notebook!.id,
          templateId: c.req.valid("param").templateId,
          permissions: c.get("notebookPermissions"),
          placeholders: placeholderContext(c),
          locale: getLocale(c),
        }),
      );
    },
  )

  .post(
    "/:id/notes",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Create note",
      description:
        "Create a new note in a notebook. With parentPath, the parent is resolved by address path and a title that already exists among the new siblings is refused.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NoteSchema, "Created note"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook or parent path not found"),
        409: jsonResponse(ErrorResponseSchema, "Parent path is ambiguous or the title already exists there"),
      },
    }),
    v("json", CreateNoteSchema),
    async (c) => {
      let notebookId = c.req.param("id")!;
      const data = c.req.valid("json");

      const { notebook, user, error } = await checkNotebookAccess(c, notebookId, "write");
      if (error) return error;
      notebookId = notebook!.id;
      let contentMd = data.contentMd;
      let template: Extract<Awaited<ReturnType<typeof notebooksService.pageTemplate.prepareNote>>, { ok: true }>["data"] | undefined;
      if (data.templateId) {
        const prepared = await notebooksService.pageTemplate.prepareNote({
          notebookId,
          templateId: data.templateId,
          permissions: c.get("notebookPermissions"),
          placeholders: placeholderContext(c),
          creatorId: user?.id ?? null,
          locale: getLocale(c),
        });
        if (!prepared.ok) return respond(c, prepared);
        template = prepared.data;
        contentMd = template.contentMd;
      }
      let parentId = data.parentId;
      if (parentId) {
        const parentResult = await requireNoteInNotebook(notebookId, parentId, getLocale(c));
        if (!parentResult.ok) return respond(c, parentResult);
        parentId = parentResult.data.id;
      }
      // Nobody named a place, so the note goes where the template's notes go.
      if (data.parentId === undefined && data.parentPath === undefined) parentId = template?.targetId ?? undefined;
      if (data.parentPath !== undefined) {
        const created = await notebooksService.note.paths.create({
          notebookId,
          parentId: parentId ?? null,
          parentPath: data.parentPath,
          createParents: data.createParents ?? false,
          contentMd,
          position: data.position,
          creatorId: user?.id ?? null,
          actor: getNotebookActivityActor(c),
          dateConfig: getDateConfig(c),
          ...template?.from,
        });
        if (!created.ok) return respond(c, notePathProblemResult(c, created.problem));
        const [note] = await toPublicNotes([created.note], notebook!.shortId);
        return respond(c, ok(note!));
      }
      return respond(
        c,
        toPublicNoteResult(
          notebooksService.note.create({
            data: { contentMd, position: data.position, notebookId, parentId },
            creatorId: user?.id ?? null,
            actor: getNotebookActivityActor(c),
            dateConfig: getDateConfig(c),
            ...template?.from,
          }),
          notebook!.shortId,
          getLocale(c),
        ),
      );
    },
  )

  .get(
    "/:id/notes/:noteId/document",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Authorize device input and read the committed note snapshot",
      description:
        "Checks the rendered account, current write access and document generation. Older device generations may only be opened for explicit recovery.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(noteDocumentSessionSchema, "Committed Yjs snapshot and current generation"),
        403: jsonResponse(ErrorResponseSchema, "Account or access changed"),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
      },
    }),
    v("query", z.object({ expectedUserId: z.uuid(), generation: noteGenerationSchema.optional() })),
    async (c) => {
      c.header("Cache-Control", "no-store");
      const actor = c.get("actor");
      if (actor?.kind !== "user" || actor.user.id !== c.req.valid("query").expectedUserId)
        return respond(c, fail(err.forbidden(messages(c).accessDenied)));
      const { notebook, permission, error } = await checkNotebookAccess(c, c.req.param("id")!, "write");
      if (error) return error;
      const note = await requireOpenNote(permission, notebook!.id, c.req.param("noteId")!, getLocale(c));
      if (!note.ok) return respond(c, note);
      const stored = await notebooksService.note.getAnchoredYjsState({ noteId: note.data.id, signal: c.req.raw.signal });
      if (!stored?.yjsState) return respond(c, fail(err.notFound(messages(c).noteNotFound)));
      return respond(
        c,
        ok({
          generation: stored.restoreRevision,
          mode:
            c.req.valid("query").generation && c.req.valid("query").generation !== stored.restoreRevision
              ? ("recovery" as const)
              : ("current" as const),
          historyIncomplete: stored.historyIncomplete,
          locked: !!note.data.lockedAt,
          durable: { state: toBase64(stored.yjsState), cursor: stored.streamCursor },
        }),
      );
    },
  )

  // Get Note
  .get(
    "/:id/notes/:noteId",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Get note",
      description: "Get note details without content.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NoteSchema, "Note details"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;
      let noteId = c.req.param("noteId")!;

      const { notebook, permission, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;

      const note = await requireOpenNote(permission, notebookId, noteId, getLocale(c));
      if (!note.ok) return respond(c, note);
      const [data] = await toPublicNotes([note.data], notebook!.shortId);
      return respond(c, ok(data!));
    },
  )

  .get(
    "/:id/notes/:noteId/comments/page",
    describeRoute({
      tags: ["Notebooks"],
      summary: "List note comments",
      description: "List one bounded page of comments attached to a note, newest first.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NoteCommentPageSchema, "Paginated note discussion"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
      },
    }),
    v("query", PaginationQuerySchema),
    async (c) => {
      let notebookId = c.req.param("id")!;
      const noteShortId = c.req.param("noteId")!;
      const { notebook, permission, user, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;
      const note = await requireOpenNote(permission, notebookId, noteShortId, getLocale(c));
      if (!note.ok) return respond(c, note);

      const page = await notebooksService.note.comments.listPage({
        notebookId,
        noteId: note.data.id,
        viewerUserId: user?.id ?? null,
        pagination: parsePagination(c.req.valid("query")),
      });
      return respond(
        c,
        ok({ ...page, items: page.items.map((comment) => toPublicNoteComment(comment, notebook!.shortId, note.data.shortId)) }),
      );
    },
  )

  .post(
    "/:id/notes/:noteId/comments",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Add a note comment",
      description: "Add Markdown discussion context to one note. Requires notebook write permission and a user-backed actor.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NoteCommentSchema, "Created comment"),
        400: jsonResponse(ErrorResponseSchema, "Invalid comment"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
      },
    }),
    v("json", NoteCommentInputSchema),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const user = userResult.data;
      let notebookId = c.req.param("id")!;
      const noteShortId = c.req.param("noteId")!;
      const { notebook, permission, error } = await checkNotebookAccess(c, notebookId, "write");
      if (error) return error;
      notebookId = notebook!.id;
      const note = await requireOpenNote(permission, notebookId, noteShortId, getLocale(c));
      if (!note.ok) return respond(c, note);

      const result = localizeResult(
        await notebooksService.note.comments.create({
          notebookId,
          noteId: note.data.id,
          authorUserId: user.id,
          authorDisplayName: user.displayName ?? user.uid,
          content: c.req.valid("json").content,
        }),
        getLocale(c),
      );
      return respond(c, result.ok ? ok(toPublicNoteComment(result.data, notebook!.shortId, note.data.shortId)) : result);
    },
  )

  .patch(
    "/:id/notes/:noteId/comments/:commentId",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Update a note comment",
      description: "Only the original author may edit a comment within 10 minutes. Requires notebook write permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NoteCommentSchema, "Updated comment"),
        403: jsonResponse(ErrorResponseSchema, "Not authorized"),
        404: jsonResponse(ErrorResponseSchema, "Comment not found"),
      },
    }),
    v("json", NoteCommentInputSchema),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const user = userResult.data;
      let notebookId = c.req.param("id")!;
      const noteShortId = c.req.param("noteId")!;
      const { notebook, permission, error } = await checkNotebookAccess(c, notebookId, "write");
      if (error) return error;
      notebookId = notebook!.id;
      const note = await requireOpenNote(permission, notebookId, noteShortId, getLocale(c));
      if (!note.ok) return respond(c, note);

      const result = localizeResult(
        await notebooksService.note.comments.update({
          notebookId,
          noteId: note.data.id,
          commentId: c.req.param("commentId")!,
          authorUserId: user.id,
          content: c.req.valid("json").content,
        }),
        getLocale(c),
      );
      return respond(c, result.ok ? ok(toPublicNoteComment(result.data, notebook!.shortId, note.data.shortId)) : result);
    },
  )

  .delete(
    "/:id/notes/:noteId/comments/:commentId",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Delete a note comment",
      description: "Only the original author may delete a comment within 10 minutes. Requires notebook write permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Comment deleted"),
        403: jsonResponse(ErrorResponseSchema, "Not authorized"),
        404: jsonResponse(ErrorResponseSchema, "Comment not found"),
      },
    }),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const user = userResult.data;
      let notebookId = c.req.param("id")!;
      const noteShortId = c.req.param("noteId")!;
      const { notebook, permission, error } = await checkNotebookAccess(c, notebookId, "write");
      if (error) return error;
      notebookId = notebook!.id;
      const note = await requireOpenNote(permission, notebookId, noteShortId, getLocale(c));
      if (!note.ok) return respond(c, note);

      return respondMessage(
        c,
        notebooksService.note.comments.remove({
          notebookId,
          noteId: note.data.id,
          commentId: c.req.param("commentId")!,
          authorUserId: user.id,
        }),
        messages(c).commentDeleted,
      );
    },
  )

  // Set current user's favorite state for one note
  .put(
    "/:id/notes/:noteId/favorite",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Set note favorite",
      description: "Set whether the current user has favorited a note.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(FavoriteStateSchema, "Favorite state"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
      },
    }),
    v("json", SetFavoriteSchema),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const user = userResult.data;
      let notebookId = c.req.param("id")!;
      let noteId = c.req.param("noteId")!;
      const data = c.req.valid("json");

      const { notebook, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;
      const noteCheck = await requireNoteInNotebook(notebookId, noteId, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      noteId = noteCheck.data.id;

      return respond(
        c,
        localizeMutationResult(
          await notebooksService.note.favorites.set({ notebookId, noteId, userId: user.id, favorite: data.favorite }),
          getLocale(c),
        ),
      );
    },
  )

  // A saved excerpt for the current link only
  .get(
    "/:id/notes/:noteId/excerpt",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Preview a saved note or heading",
      description: "Returns a short plain text excerpt without loading the collaboration state or executing blocks.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.object({ title: z.string(), section: z.string().nullable(), text: z.string() }), "Note excerpt"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note or heading not found"),
      },
    }),
    v("query", z.object({ anchor: z.string().optional() })),
    async (c) => {
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!);
      if (error) return error;
      const note = await requireNoteInNotebook(notebook!.id, c.req.param("noteId")!, getLocale(c));
      if (!note.ok) return respond(c, note);
      const excerpt = linkExcerpt(note.data.title, note.data.contentMd, c.req.valid("query").anchor);
      if (!excerpt) return respond(c, fail(notFoundMessage(messages(c).noteNotFound)));
      c.header("Cache-Control", "private, no-store");
      return respond(c, ok(excerpt));
    },
  )

  .get(
    "/:id/notes/:noteId/content",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Get note with content",
      description: "Get note details with current content, including live edits not yet snapshotted, and its Yjs state (base64 encoded).",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NoteWithContentSchema, "Note with content"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;
      let noteId = c.req.param("noteId")!;

      const { notebook, permission, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;

      const noteCheck = await requireOpenNote(permission, notebookId, noteId, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      // Include live edits the open editor has not snapshotted yet: edits and
      // their preconditions apply to this content, not to the stored snapshot.
      const note = await notebooksService.note.getCurrentWithContent({ id: noteCheck.data.id });
      if (!note) return respond(c, fail(notFoundMessage(messages(c).noteNotFound)));
      const [data] = await toPublicNotes([note], notebook!.shortId);
      return respond(c, ok({ ...data!, yjsSnapshot: note.yjsSnapshot, yjsRestoreRevision: note.yjsRestoreRevision }));
    },
  )

  // Render the current browser-side Markdown snapshot without persisting it.
  .post(
    "/:id/notes/:noteId/pdf",
    auth.readOnly,
    describeRoute({
      tags: ["Notebooks"],
      summary: "Download note as PDF",
      description:
        "Render a bounded Markdown snapshot of the note as PDF, with the reader's note blocks and the caller's query results, including attached images. Omitted images are marked in the PDF and listed in X-Notebooks-Pdf-Omissions. The input and generated file are not stored.",
      ...requiresAuth,
      responses: {
        200: {
          description: "Generated PDF",
          headers: {
            [NOTE_PDF_OMISSIONS_HEADER]: {
              required: false,
              description:
                "Optional base64url (no padding) of UTF-8 JSON {items:[{code,kind,label}],more}, at most 2048 bytes. Items list what the PDF could not include. Map images fall back to linked, attributed pin and route lists; other omitted content is marked in place. The more count is the number of items that did not fit in the header. Absent when nothing is omitted.",
              schema: { type: "string", maxLength: NOTE_PDF_OMISSIONS_HEADER_MAX_BYTES, pattern: "^[A-Za-z0-9_-]+$" },
            },
          },
          content: { "application/pdf": { schema: { type: "string", format: "binary" } } },
        },
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
        413: jsonResponse(ErrorResponseSchema, "Input or output too large"),
        422: jsonResponse(ErrorResponseSchema, "Markdown or CSS could not be rendered"),
        502: jsonResponse(ErrorResponseSchema, "PDF renderer failed"),
        503: jsonResponse(ErrorResponseSchema, "PDF renderer unavailable or busy"),
        504: jsonResponse(ErrorResponseSchema, "PDF renderer timed out"),
      },
    }),
    // Admit the caller before reading the body. The conversion slot is taken only after parsing,
    // so a slowly streamed body cannot hold a slot that no conversion uses.
    async (c, next) => {
      const { notebook, permission, error } = await checkNotebookAccess(c, c.req.param("id")!);
      if (error) return error;
      const note = await requireOpenNote(permission, notebook!.id, c.req.param("noteId")!, getLocale(c));
      if (!note.ok) return respond(c, note);
      const [config, maxAttachmentBytes] = await Promise.all([getGotenbergConfig(), getMaxAttachmentSizeBytes()]);
      // bodyLimit replaces c.req.raw for a chunked body. Bun's idle timer and the client's abort signal
      // belong to the original, socket-backed request, so the handler uses it for both.
      notePdfAdmissions.set(c, { notebook: notebook!, note: note.data, raw: c.req.raw, config, maxAttachmentBytes });
      try {
        await next();
      } finally {
        notePdfAdmissions.delete(c);
      }
    },
    bodyLimit({
      maxSize: NOTE_PDF_MAX_REQUEST_BYTES,
      onError: (c) => respond(c, { ok: false, error: messages(c).requestTooLarge, status: 413 }),
    }),
    v("json", NotePdfRequestSchema),
    async (c) => {
      return renderNotePdfResponse(c, c.req.valid("json"));
    },
  )

  .post(
    "/:id/notes/:noteId/pdf/maps",
    auth.readOnly,
    describeRoute({
      tags: ["Notebooks"],
      summary: "Download note PDF with browser map images",
      requestBody: {
        required: true,
        content: {
          "multipart/form-data": {
            schema: {
              type: "object",
              required: ["input", "mapSnapshots"],
              properties: {
                input: {
                  type: "string",
                  description: "JSON PDF input: markdown, optional templateId and customCss. Exports the current caller snapshot.",
                },
                mapSnapshots: {
                  type: "string",
                  description: "JSON manifest bound to the Markdown revision and each complete GeoDocument fingerprint.",
                },
              },
              additionalProperties: {
                type: "string",
                format: "binary",
                description: "PNG part named map-snapshot-line-N for each validated map block.",
              },
            },
          },
        },
      },
      ...requiresAuth,
      description:
        "Export the caller's current Markdown snapshot with validated binary map images. Images are presentation input for this caller only and are never stored. The same note read permission and PDF conversion limits apply.",
      responses: {
        200: { description: "Generated PDF", content: { "application/pdf": { schema: { type: "string", format: "binary" } } } },
        400: jsonResponse(ErrorResponseSchema, "Invalid map upload"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        413: jsonResponse(ErrorResponseSchema, "Input too large"),
      },
    }),
    // Admit the caller before reading the body. The conversion slot is taken only after parsing,
    // so a slowly streamed body cannot hold a slot that no conversion uses.
    async (c, next) => {
      const { notebook, permission, error } = await checkNotebookAccess(c, c.req.param("id")!);
      if (error) return error;
      const note = await requireOpenNote(permission, notebook!.id, c.req.param("noteId")!, getLocale(c));
      if (!note.ok) return respond(c, note);
      const [config, maxAttachmentBytes] = await Promise.all([getGotenbergConfig(), getMaxAttachmentSizeBytes()]);
      // bodyLimit replaces c.req.raw for a chunked body. Bun's idle timer and the client's abort signal
      // belong to the original, socket-backed request, so the handler uses it for both.
      notePdfAdmissions.set(c, { notebook: notebook!, note: note.data, raw: c.req.raw, config, maxAttachmentBytes });
      try {
        await next();
      } finally {
        notePdfAdmissions.delete(c);
      }
    },
    bodyLimit({
      maxSize: GEO_SNAPSHOT_MAX_BYTES + NOTE_PDF_MAX_REQUEST_BYTES + GEO_SNAPSHOT_MAX_METADATA_BYTES,
      onError: (c) => respond(c, { ok: false, error: messages(c).requestTooLarge, status: 413 }),
    }),
    async (c) => {
      let form: FormData;
      try {
        form = await c.req.raw.formData();
      } catch {
        return respond(c, { ok: false, error: messages(c).pdfMarkdownInvalid, status: 400 });
      }
      const fields = form.getAll("input");
      if (fields.length !== 1 || typeof fields[0] !== "string" || byteLength(fields[0]) > NOTE_PDF_MAX_REQUEST_BYTES)
        return respond(c, { ok: false, error: messages(c).pdfMarkdownInvalid, status: 400 });
      let input: z.infer<typeof NotePdfRequestSchema>;
      try {
        input = NotePdfRequestSchema.parse(JSON.parse(fields[0]));
      } catch {
        return respond(c, { ok: false, error: messages(c).pdfMarkdownInvalid, status: 400 });
      }
      return renderNotePdfResponse(c, input, form);
    },
  )

  // Edit Note Content
  .patch(
    "/:id/notes/:noteId/content",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Edit note content",
      description: "Apply structured line or named-block markdown edits to a note.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(EditNoteContentResponseSchema, "Edited note content"),
        400: jsonResponse(ErrorResponseSchema, "Invalid edit"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
        409: jsonResponse(ErrorResponseSchema, "Edit conflict"),
      },
    }),
    v("json", EditNoteContentSchema),
    async (c) => {
      let notebookId = c.req.param("id")!;
      let noteId = c.req.param("noteId")!;
      const data = c.req.valid("json");

      const { notebook, permission, user, error } = await checkNotebookAccess(c, notebookId, "write");
      if (error) return error;
      notebookId = notebook!.id;
      const noteCheck = await requireOpenNote(permission, notebookId, noteId, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      noteId = noteCheck.data.id;

      const result = await notebooksService.note.editContent({
        noteId,
        data,
        createdBy: user?.id ?? null,
        actor: getNotebookActivityActor(c),
      });
      if (!result.ok) return respond(c, localizeMutationResult(result, getLocale(c)));
      const [note] = await toPublicNotes([result.data.note], notebook!.shortId);
      return respond(c, ok({ ...result.data, note: note! }));
    },
  )

  // Apply an anchored table action; the live stream carries the resulting text.
  .post(
    "/:id/notes/:noteId/table-action",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Apply a table action",
      description:
        "Capture character anchors synchronously, then flush all unconfirmed edits before sending. The restore revision must match the current note. Rejected actions preserve text. Never automatically retry a conflict or an unknown publication outcome. An accepted persistence failure includes the published cursor and undo receipt; recover through the live stream rather than resubmitting. actionId correlates undo; it is not an idempotency key.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NoteTableActionResponseSchema, "Applied or unchanged; current text arrives through the live stream"),
        400: jsonResponse(ErrorResponseSchema, "Invalid action transport"),
        403: jsonResponse(z.union([ErrorResponseSchema, NoteTableActionErrorSchema]), "Access denied or locked"),
        404: jsonResponse(z.union([ErrorResponseSchema, NoteTableActionErrorSchema]), "Note not found in this notebook"),
        409: jsonResponse(NoteTableActionErrorSchema, "Rejected action; inspect current state before another action"),
        413: jsonResponse(NoteTableActionErrorSchema, "Content limit exceeded; existing text preserved"),
        500: jsonResponse(NoteTableActionErrorSchema, "Accepted persistence failure or unknown publication outcome; do not resubmit"),
      },
    }),
    v("json", NoteTableActionRequestSchema),
    async (c) => {
      const { notebook, permission, user, error } = await checkNotebookAccess(c, c.req.param("id")!, "write");
      if (error) return error;
      const noteCheck = await requireOpenNote(permission, notebook!.id, c.req.param("noteId")!, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      const data = c.req.valid("json");
      const result = await notebooksService.note.tableAction({
        notebookId: notebook!.id,
        noteId: noteCheck.data.id,
        permissions: c.get("notebookPermissions"),
        intent: decodeTableActionIntent(data.intent),
        focus: data.focus ? decodeTableFocus(data.focus) : undefined,
        caret: data.caret,
        restoreRevision: data.restoreRevision,
        actionId: data.actionId,
        createdBy: user?.id ?? null,
        actor: getNotebookActivityActor(c),
        signal: c.req.raw.signal,
      });
      if (result.ok) return respond(c, ok(result.data));
      const t = messages(c);
      const copy = {
        table_action_access_denied: t.accessDenied,
        table_action_note_not_found: t.noteNotFound,
        table_action_locked: t.tableActionLocked,
        table_action_history_incomplete: t.tableActionHistoryIncomplete,
        table_action_restore_conflict: t.tableActionRestoreConflict,
        table_target_rejected: t.tableTargetRejected,
        table_action_conflict: t.tableActionConflict,
        table_action_too_large: t.tableActionTooLarge,
        table_action_sync_failed: t.tableActionSyncFailed,
        table_action_persist_failed: t.tableActionPersistFailed,
        table_action_outcome_unknown: t.tableActionOutcomeUnknown,
      };
      return respond(
        c,
        { ok: false, error: copy[result.code], code: result.code, status: result.status },
        {
          errorDetails: {
            accepted: result.accepted,
            cursor: result.cursor,
            receipt: result.receipt,
            focus: result.focus,
          },
        },
      );
    },
  )

  // Update Note
  .patch(
    "/:id/notes/:noteId",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Update note",
      description: "Update note position or parent. The title is derived from Markdown content.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NoteSchema, "Updated note"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
      },
    }),
    v("json", UpdateNoteSchema),
    async (c) => {
      let notebookId = c.req.param("id")!;
      let noteId = c.req.param("noteId")!;
      const data = c.req.valid("json");

      const { notebook, error } = await checkNotebookAccess(c, notebookId, "write");
      if (error) return error;
      notebookId = notebook!.id;
      const noteCheck = await requireNoteInNotebook(notebookId, noteId, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      noteId = noteCheck.data.id;
      let parentId = data.parentId;
      if (parentId) {
        const parent = await requireNoteInNotebook(notebookId, parentId, getLocale(c));
        if (!parent.ok) return respond(c, parent);
        parentId = parent.data.id;
      }
      return respond(
        c,
        toPublicNoteResult(
          notebooksService.note.update({ id: noteId, data: { ...data, parentId }, locale: getLocale(c) }),
          notebook!.shortId,
          getLocale(c),
        ),
      );
    },
  )

  .post(
    "/:id/note-order/reset",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Sort notes alphabetically",
      description: "Reset one level to alphabetical order by setting all its note positions to zero. Requires write access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Notes sorted alphabetically"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook or parent note not found"),
      },
    }),
    v("json", ResetNoteOrderSchema),
    async (c) => {
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!, "write");
      if (error) return error;
      let { parentId } = c.req.valid("json");
      if (parentId) {
        const parent = await requireNoteInNotebook(notebook!.id, parentId, getLocale(c));
        if (!parent.ok) return respond(c, parent);
        parentId = parent.data.id;
      }
      return respondMessage(
        c,
        notebooksService.note.resetOrder({ notebookId: notebook!.id, parentId }),
        messages(c).notesSortedAlphabetically,
      );
    },
  )

  // Move Note
  .post(
    "/:id/notes/:noteId/move",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Move note",
      description:
        "Move a note to another parent and/or place it among siblings. Placing switches the target level to hand order and renumbers all its notes. Without a placement, a reparented note joins the end of a hand-ordered level or the title order of an alphabetical level. `before` or `after` without `parentId` places the note in that neighbour's level; with `parentId`, a neighbour outside that level is refused with 400, so a client can reorder only the level it shows.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NoteSchema, "Moved note"),
        400: jsonResponse(ErrorResponseSchema, "Invalid move (e.g., to own descendant)"),
        409: jsonResponse(ErrorResponseSchema, "Note moved concurrently; retry from its current level"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
      },
    }),
    v("json", MoveNoteSchema),
    async (c) => {
      let notebookId = c.req.param("id")!;
      let noteId = c.req.param("noteId")!;
      const { parentId, position, before, after } = c.req.valid("json");

      const { notebook, error } = await checkNotebookAccess(c, notebookId, "write");
      if (error) return error;
      notebookId = notebook!.id;
      const noteCheck = await requireNoteInNotebook(notebookId, noteId, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      noteId = noteCheck.data.id;
      let resolvedParentId: string | null | undefined = parentId;
      if (parentId) {
        const parent = await requireNoteInNotebook(notebookId, parentId, getLocale(c));
        if (!parent.ok) return respond(c, parent);
        resolvedParentId = parent.data.id;
      }
      const anchorId = before ?? after;
      let placement: NotePlacement | undefined = position === undefined ? undefined : { position };
      if (anchorId) {
        const anchor = await requireNoteInNotebook(notebookId, anchorId, getLocale(c));
        if (!anchor.ok) return respond(c, anchor);
        placement = before ? { before: anchor.data.id } : { after: anchor.data.id };
      }
      return respond(
        c,
        toPublicNoteResult(
          notebooksService.note.move({ id: noteId, parentId: resolvedParentId, placement, locale: getLocale(c) }),
          notebook!.shortId,
          getLocale(c),
        ),
      );
    },
  )

  // Delete Note
  .delete(
    "/:id/notes/:noteId",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Move note to the trash",
      description: `Move a note and all notes below it to the trash of the notebook. They stay there for ${TRASH_DAYS} days and can be restored. Requires write permission, or admin permission when the notebook's \`noteDeletePermission\` is \`admin\`; that case returns 403 with code \`${NOTE_DELETE_ADMIN_ONLY}\`.`,
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          MessageResponseSchema.extend({ notes: z.number().int().positive().describe("Notes moved, the note itself included") }),
          "Note moved to the trash",
        ),
        403: jsonResponse(ErrorResponseSchema, `Access denied, or code \`${NOTE_DELETE_ADMIN_ONLY}\` when only admins may delete notes`),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;
      let noteId = c.req.param("noteId")!;

      const { notebook, error } = await checkNotebookAccess(c, notebookId, "write");
      if (error) return error;
      notebookId = notebook!.id;
      const noteCheck = await requireNoteInNotebook(notebookId, noteId, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      noteId = noteCheck.data.id;
      const deleted = await notebooksService.note.trash.put({
        id: noteId,
        notebookId,
        permissions: c.get("notebookPermissions"),
        actor: getNotebookActivityActor(c),
      });
      if (!deleted.ok) return respond(c, trashFailure(c, deleted.error));
      return respond(c, ok({ message: messages(c).noteDeleted({ count: deleted.data.notes }), notes: deleted.data.notes }));
    },
  )

  // Lock Note
  .post(
    "/:id/notes/:noteId/lock",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Lock note",
      description: `Lock a note permanently. Locked notes cannot be edited or restored in place. Their versions can still be restored as copies. This action cannot be undone. Requires write permission, or admin permission when the notebook's \`noteDeletePermission\` is \`admin\`; that case returns 403 with code \`${NOTE_LOCK_ADMIN_ONLY}\`.`,
      ...requiresAuth,
      responses: {
        200: jsonResponse(NoteSchema, "Locked note"),
        400: jsonResponse(ErrorResponseSchema, "Note already locked"),
        403: jsonResponse(ErrorResponseSchema, `Access denied, or code \`${NOTE_LOCK_ADMIN_ONLY}\` when only admins may lock notes`),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;
      let noteId = c.req.param("noteId")!;

      const { notebook, error } = await checkNotebookAccess(c, notebookId, "write");
      if (error) return error;
      notebookId = notebook!.id;
      const noteCheck = await requireNoteInNotebook(notebookId, noteId, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      noteId = noteCheck.data.id;
      const locked = await notebooksService.note.lock({ id: noteId, notebookId, permissions: c.get("notebookPermissions") });
      if (!locked.ok && "code" in locked && locked.code === NOTE_LOCK_ADMIN_ONLY) {
        return respond(c, fail({ code: locked.code, message: messages(c).noteLockAdminOnly, status: locked.status }));
      }
      return respond(c, toPublicNoteResult(Promise.resolve(locked), notebook!.shortId, getLocale(c)));
    },
  )

  // Set a note's symbol and cover
  .patch(
    "/:id/notes/:noteId/appearance",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Set note symbol and cover",
      description:
        "Set the symbol and the cover shown above a note's title. Omitted fields stay, `null` removes one. Requires the permission that edits the note's content; a locked note refuses the change. A cover image must be an image attachment of the notebook; once that attachment is deleted the note reads without a cover.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NoteSchema, "Note with its new look"),
        400: jsonResponse(ErrorResponseSchema, "Invalid symbol or cover, or the cover image is no image attachment of this notebook"),
        403: jsonResponse(ErrorResponseSchema, "Access denied, or the note is locked"),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
      },
    }),
    v("json", NoteAppearanceSchema),
    async (c) => {
      const { notebook, permission, error } = await checkNotebookAccess(c, c.req.param("id")!, "write");
      if (error) return error;
      const noteCheck = await requireOpenNote(permission, notebook!.id, c.req.param("noteId")!, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      return respond(
        c,
        toPublicNoteResult(
          notebooksService.note.setAppearance({ id: noteCheck.data.id, change: c.req.valid("json") }),
          notebook!.shortId,
          getLocale(c),
        ),
      );
    },
  )

  // Copy Note to Another Notebook
  .post(
    "/:id/notes/:noteId/copy",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Copy note",
      description: "Copy a note to another notebook.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NoteSchema, "Copied note"),
        403: jsonResponse(ErrorResponseSchema, "Access denied to source or target"),
        404: jsonResponse(ErrorResponseSchema, "Note or target notebook not found"),
      },
    }),
    v("json", CopyNoteSchema),
    async (c) => {
      let notebookId = c.req.param("id")!;
      let noteId = c.req.param("noteId")!;
      const { targetNotebookId, targetParentId } = c.req.valid("json");

      // Check source notebook access (read)
      const { notebook: sourceNotebook, user, error: sourceError } = await checkNotebookAccess(c, notebookId);
      if (sourceError) return sourceError;
      notebookId = sourceNotebook!.id;

      // Check target notebook access (write)
      const { notebook: targetNotebook, error: targetError } = await checkNotebookAccess(c, targetNotebookId, "write");
      if (targetError) return targetError;

      let resolvedTargetParentId: string | null | undefined = targetParentId;
      if (targetParentId) {
        const targetParent = await requireNoteInNotebook(targetNotebook!.id, targetParentId, getLocale(c));
        if (!targetParent.ok) return respond(c, targetParent);
        resolvedTargetParentId = targetParent.data.id;
      }

      const noteCheck = await requireNoteInNotebook(notebookId, noteId, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      noteId = noteCheck.data.id;
      return respond(
        c,
        toPublicNoteResult(
          notebooksService.note.copyToNotebook({
            noteId,
            targetNotebookId: targetNotebook!.id,
            targetParentId: resolvedTargetParentId,
            creatorId: user?.id ?? null,
          }),
          targetNotebook!.shortId,
          getLocale(c),
        ),
      );
    },
  )

  // ==========================
  // VERSIONS
  // ==========================

  // List Note Versions
  .get(
    "/:id/notes/:noteId/versions",
    describeRoute({
      tags: ["Notebooks"],
      summary: "List note versions",
      description: "List version history of a note with pagination.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.object({
            data: z.array(NoteVersionSchema),
            pagination: PaginationResponseSchema,
          }),
          "Version history",
        ),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
      },
    }),
    v("query", PaginationQuerySchema),
    async (c) => {
      let notebookId = c.req.param("id")!;
      let noteId = c.req.param("noteId")!;
      const pagination = parsePagination(c.req.valid("query"));

      const { notebook, permission, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;
      const noteCheck = await requireOpenNote(permission, notebookId, noteId, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      noteId = noteCheck.data.id;

      const { versions, total } = await notebooksService.note.versions.list({
        noteId,
        pagination,
      });
      return respond(
        c,
        ok({
          data: versions.map((version) => ({ ...version, noteId: noteCheck.data.shortId })),
          pagination: createPagination(pagination, total),
        }),
      );
    },
  )

  // Get Version Snapshot
  .get(
    "/:id/notes/:noteId/versions/:versionId",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Get version snapshot",
      description: "Get the Yjs snapshot for a specific version (base64 encoded).",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.object({ yjsSnapshot: z.string() }), "Version snapshot"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Version not found"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;
      let noteId = c.req.param("noteId")!;
      const versionId = c.req.param("versionId")!;

      const { notebook, permission, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;
      const noteCheck = await requireOpenNote(permission, notebookId, noteId, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      noteId = noteCheck.data.id;

      const snapshot = await notebooksService.note.versions.getSnapshot({
        noteId,
        versionId,
      });
      if (!snapshot) {
        return respond(c, fail(notFoundMessage(messages(c).versionNotFound)));
      }

      return respond(c, ok({ yjsSnapshot: Buffer.from(snapshot).toString("base64") }));
    },
  )

  // ==========================
  // RESTORE & SEARCH
  // ==========================

  // Restore Note from Snapshot
  .post(
    "/:id/notes/:noteId/restore",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Restore note from snapshot",
      description:
        "Restore snapshot data into an empty target note, as used by the CLI’s `versions restore --into`. To restore a saved version in place or as a new note, use the `versions/:versionId/restore` or `versions/:versionId/copy` route.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NoteSchema, "Restored note"),
        400: jsonResponse(ErrorResponseSchema, "Target note must be empty"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note not found"),
      },
    }),
    v("json", z.object({ yjsSnapshot: z.string() })),
    async (c) => {
      let notebookId = c.req.param("id")!;
      let noteId = c.req.param("noteId")!;
      const { yjsSnapshot } = c.req.valid("json");

      const { notebook, permission, user, error } = await checkNotebookAccess(c, notebookId, "write");
      if (error) return error;
      notebookId = notebook!.id;
      const noteCheck = await requireOpenNote(permission, notebookId, noteId, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      noteId = noteCheck.data.id;
      return respond(
        c,
        toPublicNoteResult(
          notebooksService.note.versions.restore({ noteId, yjsSnapshot, createdBy: user?.id ?? null, signal: c.req.raw.signal }),
          notebook!.shortId,
          getLocale(c),
        ),
      );
    },
  )

  .post(
    "/:id/notes/:noteId/versions/:versionId/restore",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Restore a version as the current note content",
      description:
        "Make this version the current content as an ordinary edit through the live document. The previous live content is kept as a version first. Restore previousVersionId through this same route to undo the change.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.object({ note: NoteSchema, changed: z.boolean(), previousVersionId: z.string().nullable(), versionId: z.string().nullable() }),
          "Restored note and undo version",
        ),
        403: jsonResponse(ErrorResponseSchema, "No write access or note is locked"),
        404: jsonResponse(ErrorResponseSchema, "Note or version not found"),
        409: jsonResponse(ErrorResponseSchema, "Note stream conflict, or another restore of this note is still running"),
      },
    }),
    async (c) => {
      const { notebook, permission, user, error } = await checkNotebookAccess(c, c.req.param("id")!, "write");
      if (error) return error;
      const noteCheck = await requireOpenNote(permission, notebook!.id, c.req.param("noteId")!, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      const result = await notebooksService.note.versions.restoreInPlace({
        noteId: noteCheck.data.id,
        versionId: c.req.param("versionId")!,
        createdBy: user?.id ?? null,
        actor: getNotebookActivityActor(c),
      });
      if (!result.ok) {
        if (result.error === "Version not found") return respond(c, fail(notFoundMessage(messages(c).versionNotFound)));
        return respond(c, localizeMutationResult(result, getLocale(c)));
      }
      const [note] = await toPublicNotes([result.data.note], notebook!.shortId);
      return respond(c, ok({ ...result.data, note: note! }));
    },
  )
  .post(
    "/:id/notes/:noteId/versions/:versionId/copy",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Restore a version as a new note",
      description:
        "Create a new note with exactly the version's content, directly after the original under the same parent. The original stays unchanged. A locked source note is allowed. Requires write access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NoteSchema, "Created note"),
        403: jsonResponse(ErrorResponseSchema, "No write access"),
        404: jsonResponse(ErrorResponseSchema, "Note or version not found"),
      },
    }),
    async (c) => {
      const { notebook, permission, user, error } = await checkNotebookAccess(c, c.req.param("id")!, "write");
      if (error) return error;
      const noteCheck = await requireOpenNote(permission, notebook!.id, c.req.param("noteId")!, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      const result = await notebooksService.note.versions.restoreAsCopy({
        noteId: noteCheck.data.id,
        versionId: c.req.param("versionId")!,
        creatorId: user?.id ?? null,
        actor: getNotebookActivityActor(c),
        locale: getLocale(c),
      });
      if (!result.ok && result.error === "Version not found") return respond(c, fail(notFoundMessage(messages(c).versionNotFound)));
      return respond(c, toPublicNoteResult(Promise.resolve(result), notebook!.shortId, getLocale(c)));
    },
  )

  // Search Notes
  .get(
    "/:id/search",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Search notes",
      description: "Full-text search within a notebook with optional tag and timestamp filters.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.object({
            data: z.array(NoteSchema),
            pagination: PaginationResponseSchema,
          }),
          "Search results",
        ),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    v("query", NoteSearchQuerySchema),
    async (c) => {
      let notebookId = c.req.param("id")!;
      const query = c.req.valid("query");
      const pagination = parsePagination(query);

      const { notebook, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;

      const result = await notebooksService.note.search({
        notebookId,
        filters: parseSearchFilters(query),
        pagination,
      });
      const notes = result.hits.map((hit) => hit.note);
      return respond(
        c,
        ok({
          // Keep the long-standing scoped response compatible. Consumers that
          // need snippets and notebook identity use the global `/search` route.
          data: await toPublicNotes(notes, notebook!.shortId),
          pagination: createPagination(pagination, result.total),
        }),
      );
    },
  )

  // Get Version with Content
  .get(
    "/:id/notes/:noteId/versions/:versionId/content",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Get version with content",
      description: "Get the save time, Yjs snapshot and markdown content for a specific version.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.object({
            createdAt: z.string(),
            yjsSnapshot: z.string(),
            contentMd: z.string().nullable(),
          }),
          "Version with content",
        ),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Version not found"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;
      let noteId = c.req.param("noteId")!;
      const versionId = c.req.param("versionId")!;

      const { notebook, permission, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;
      const noteCheck = await requireOpenNote(permission, notebookId, noteId, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      noteId = noteCheck.data.id;

      const version = await notebooksService.note.versions.getWithContent({
        noteId,
        versionId,
      });
      if (!version) {
        return respond(c, fail(notFoundMessage(messages(c).versionNotFound)));
      }

      return respond(
        c,
        ok({
          createdAt: version.createdAt,
          yjsSnapshot: Buffer.from(version.yjsSnapshot).toString("base64"),
          contentMd: version.contentMd,
        }),
      );
    },
  )

  // ==========================
  // BACKLINKS
  // ==========================

  // List Backlinks
  .get(
    "/:id/notes/:noteId/backlinks",
    describeRoute({
      tags: ["Notebooks"],
      summary: "List backlinks",
      description:
        "List one page of the notes that link to this note, grouped by notebook (this note's own first, then by name) and newest change first in each, with the total and each notebook's count. `q` keeps the notes whose title contains it. Filtered by access on the source notebook.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.object({ data: z.array(BacklinkSchema), pagination: PaginationResponseSchema }), "Backlinks"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note or notebook not found"),
      },
    }),
    v("query", BacklinksQuerySchema),
    async (c) => {
      let notebookId = c.req.param("id")!;
      let noteId = c.req.param("noteId")!;
      const { q, ...paging } = c.req.valid("query");
      const pagination = parsePagination(paging);

      const { notebook, permission, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;
      const noteCheck = await requireOpenNote(permission, notebookId, noteId, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);
      noteId = noteCheck.data.id;

      const subject = getNotebookAccessSubject(c);
      const binding = getCollectionNotebookBinding(subject, getLocale(c));
      if (!binding.ok) return respond(c, binding);
      const page = await notebooksService.note.backlinks.list({
        noteId,
        userId: subject.userId,
        serviceAccountId: subject.serviceAccountId,
        boundNotebookId: binding.data,
        bypassAccess: Boolean(subject.user && hasRole(subject.user, "admin")),
        query: q,
        limit: pagination.perPage,
        offset: pagination.offset,
      });

      return respond(c, ok({ data: page.items, pagination: createPagination(pagination, page.total) }));
    },
  )

  // The notes a text names while it is written, for the links under its title
  .get(
    "/:id/notes/:noteId/links",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Look up linked notes",
      description:
        "The notes among `ids` that the reader can open, newest change first, without this note itself. The open note asks when its text names a note it did not name before. Filtered by access on the linked note's notebook.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.array(BacklinkSchema), "Linked notes"),
        400: jsonResponse(ErrorResponseSchema, "Invalid ids"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note or notebook not found"),
      },
    }),
    v("query", LinkedNotesQuerySchema),
    async (c) => {
      const { notebook, permission, error } = await checkNotebookAccess(c, c.req.param("id")!);
      if (error) return error;
      const noteCheck = await requireOpenNote(permission, notebook!.id, c.req.param("noteId")!, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);

      const subject = getNotebookAccessSubject(c);
      const binding = getCollectionNotebookBinding(subject, getLocale(c));
      if (!binding.ok) return respond(c, binding);
      const linked = await notebooksService.note.outgoingLinks.list({
        noteId: noteCheck.data.id,
        shortIds: c.req.valid("query").ids,
        userId: subject.userId,
        serviceAccountId: subject.serviceAccountId,
        boundNotebookId: binding.data,
        bypassAccess: Boolean(subject.user && hasRole(subject.user, "admin")),
        limit: LINKED_NOTES_MAX,
      });
      return respond(c, ok(linked));
    },
  )

  // The text of a note before a time, for "changed since yesterday" in its contents
  .get(
    "/:id/notes/:noteId/version-before",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Get the text before a time",
      description:
        "The newest saved version of the note from before `before`, with its Markdown, or `version: null` when the note has none that old. The contents of the note compare it with the current text, heading by heading.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.object({ version: z.object({ createdAt: z.string(), contentMd: z.string() }).nullable() }),
          "The version before the time",
        ),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Note or notebook not found"),
      },
    }),
    v("query", VersionBeforeQuerySchema),
    async (c) => {
      let notebookId = c.req.param("id")!;
      const { notebook, permission, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;
      const noteCheck = await requireOpenNote(permission, notebookId, c.req.param("noteId")!, getLocale(c));
      if (!noteCheck.ok) return respond(c, noteCheck);

      const version = await notebooksService.note.versions.latestBefore({
        noteId: noteCheck.data.id,
        before: new Date(c.req.valid("query").before),
      });
      return respond(c, ok({ version }));
    },
  )

  // ==========================
  // GRAPH
  // ==========================

  // Get notebook link graph
  .get(
    "/:id/graph",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Get link graph",
      description:
        "Return all notes (nodes) and all internal note-links (edges) for the notebook. With `around`, a notebook of more than 500 notes returns only the bounded graph around that note, with `scope`.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.object({ data: NoteGraphSchema }), "Graph data"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    v("query", z.object({ around: ResourceShortIdSchema.optional().describe("The note the Links page draws around") })),
    async (c) => {
      let notebookId = c.req.param("id")!;
      const { notebook, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;
      const { around } = c.req.valid("query");
      if (around) {
        const note = await requireNoteInNotebook(notebookId, around, getLocale(c));
        if (!note.ok) return respond(c, note);
        return respond(c, ok({ data: await notebooksService.notebook.graphView({ notebookId, noteId: note.data.id }) }));
      }
      const graph = await notebooksService.notebook.graph({ notebookId });
      return respond(c, ok({ data: graph }));
    },
  )

  // ==========================
  // RESOURCE API KEYS
  // ==========================

  .get(
    "/:id/api-keys",
    describeRoute({
      tags: ["Notebooks"],
      summary: "List notebook API keys",
      description: "List active resource-bound API keys for this notebook. Requires admin permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.object({ items: z.array(NotebookApiKeySchema) }), "Notebook API keys"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);

      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!, "admin");
      if (error) return error;

      return respond(c, async () => ok({ items: await notebooksService.notebook.access.apiKeys.list({ notebookId: notebook!.id }) }));
    },
  )

  .post(
    "/:id/api-keys",
    // A resource API key outlives the phone: the mobile app cannot create one.
    auth.rejectAppSession,
    describeRoute({
      tags: ["Notebooks"],
      summary: "Create notebook API key",
      description: "Create a resource-bound API key for this notebook. The raw token is returned once. Requires admin permission.",
      ...requiresAuth,
      responses: {
        201: jsonResponse(CreateNotebookApiKeyResponseSchema, "Notebook API key created"),
        400: jsonResponse(ErrorResponseSchema, "Failed to create API key"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    v("json", CreateNotebookApiKeySchema),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const user = userResult.data;
      const data = c.req.valid("json");
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!, "admin");
      if (error) return error;

      return respond(
        c,
        localizeResult(
          await notebooksService.notebook.access.apiKeys.create({
            notebookId: notebook!.id,
            actor: user,
            notebookName: notebook!.name,
            data: {
              name: data.name,
              expiresAt: data.expiresAt,
              permission: data.permission,
            },
          }),
          getLocale(c),
        ),
        201,
      );
    },
  )

  .delete(
    "/:id/api-keys/:credentialId",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Revoke notebook API key",
      description: "Revoke a resource-bound API key for this notebook. Requires admin permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Notebook API key revoked"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "API key not found"),
      },
    }),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const user = userResult.data;
      const credentialId = c.req.param("credentialId")!;
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!, "admin");
      if (error) return error;

      const result = localizeMessageResult(
        await notebooksService.notebook.access.apiKeys.revoke({ notebookId: notebook!.id, credentialId, actor: user }),
        getLocale(c),
        "apiKeyRevoked",
      );
      return respond(c, result);
    },
  )

  // ==========================
  // ACCESS CONTROL
  // ==========================

  // List Access Entries
  .get(
    "/:id/access",
    describeRoute({
      tags: ["Notebooks"],
      summary: "List access entries",
      description: "List all access entries for a notebook. Requires admin permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.array(AccessEntrySchema), "Access entries"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;

      const { notebook, error } = await checkNotebookAccess(c, notebookId, "admin");
      if (error) return error;
      notebookId = notebook!.id;

      const viewer = getNotebookAccessSubject(c).user;
      const entries = await notebooksService.notebook.access.list({
        notebookId,
        display: { canManageTarget: true, cloudAdmin: Boolean(viewer && hasRole(viewer, "admin")), locale: getLocale(c) },
      });
      return respond(c, ok(entries.items));
    },
  )

  // List who has access, read-only
  .get(
    "/:id/access/members",
    describeRoute({
      tags: ["Notebooks"],
      summary: "List who has access",
      description:
        "Names and roles of everyone with access to a notebook, read-only. Requires read permission as a member: public access alone does not show who else has access.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.array(AccessMemberSchema), "Who has access"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    async (c) => {
      const { notebook, permission, error } = await checkNotebookAccess(c, c.req.param("id")!, "read");
      if (error) return error;
      const subject = getNotebookAccessSubject(c);
      // A global admin already holds `admin`; everyone else needs a grant of their own, a group's, or all signed-in users'.
      if (!(subject.user && hasRole(subject.user, "admin"))) {
        const member = await notebooksService.notebook.access.memberPermission({
          notebookId: notebook!.id,
          permissions: c.get("notebookPermissions"),
        });
        if (!hasPermission(member, "read")) return respond(c, fail(err.forbidden(messages(c).accessDenied)));
      }
      const entries = await notebooksService.notebook.access.list({
        notebookId: notebook!.id,
        display: { permission, locale: getLocale(c) },
      });
      return respond(c, ok(entries.items.map(toAccessMember)));
    },
  )

  // Grant Access
  .post(
    "/:id/access",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Grant access",
      description: "Grant access to a user, group, service account, all signed-in users, or public. Requires admin permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(AccessEntrySchema, "Created access entry"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook, user, or group not found"),
        409: jsonResponse(ErrorResponseSchema, "Principal already has access"),
      },
    }),
    v("json", GrantAccessSchema),
    async (c) => {
      let notebookId = c.req.param("id")!;
      const { principal, permission } = c.req.valid("json");

      const { notebook, error } = await checkNotebookAccess(c, notebookId, "admin");
      if (error) return error;
      notebookId = notebook!.id;
      return respond(
        c,
        localizeResult(
          await notebooksService.notebook.access.grant({
            notebookId,
            principal,
            permission,
            caller: { ...auth.getAuthority(c), locale: getLocale(c) },
          }),
          getLocale(c),
        ),
      );
    },
  )

  // Update Access
  .patch(
    "/:id/access/:accessId",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Update access permission",
      description: "Update the permission level for an access entry. Requires admin permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Access updated"),
        409: jsonResponse(ErrorResponseSchema, "Cannot remove the last manager"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Access entry not found"),
      },
    }),
    v("json", UpdateAccessSchema),
    async (c) => {
      let notebookId = c.req.param("id")!;
      const accessId = c.req.param("accessId")!;
      const { permission } = c.req.valid("json");

      const { notebook, error } = await checkNotebookAccess(c, notebookId, "admin");
      if (error) return error;
      notebookId = notebook!.id;

      return respondMessage(
        c,
        notebooksService.notebook.access.update({
          notebookId,
          accessId,
          permission,
          caller: { ...auth.getAuthority(c), locale: getLocale(c) },
        }),
        messages(c).accessUpdated,
      );
    },
  )

  // Revoke Access
  .delete(
    "/:id/access/:accessId",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Revoke access",
      description: "Remove an access entry. Cannot remove the last manager. Requires admin permission.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Access revoked"),
        400: jsonResponse(ErrorResponseSchema, "Cannot remove last access entry"),
        409: jsonResponse(ErrorResponseSchema, "Cannot remove the last manager"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Access entry not found"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;
      const accessId = c.req.param("accessId")!;

      const { notebook, error } = await checkNotebookAccess(c, notebookId, "admin");
      if (error) return error;
      notebookId = notebook!.id;

      return respondMessage(
        c,
        notebooksService.notebook.access.remove({
          notebookId,
          accessId,
          caller: { ...auth.getAuthority(c), locale: getLocale(c) },
        }),
        messages(c).accessRevoked,
      );
    },
  );

// =============================================================================
// Attachments — file/image blobs stored as bytea, FK to notebook (CASCADE)
// =============================================================================

const appWithAttachments = app
  // Upload — multipart with `file` field
  .post(
    "/:id/attachments",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Upload attachment",
      description: `Upload a file blob (image or any other type) to a notebook. Max size is configurable via the \`notebooks.max_attachment_size_mb\` admin setting (default ${DEFAULT_MAX_ATTACHMENT_SIZE_MB} MB).`,
      ...requiresAuth,
      responses: {
        200: jsonResponse(AttachmentSchema, "Uploaded attachment metadata"),
        400: jsonResponse(ErrorResponseSchema, "No file or invalid form"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        413: jsonResponse(ErrorResponseSchema, "File too large"),
        422: jsonResponse(ErrorResponseSchema, "Malformed image container or EXIF"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;

      const { notebook, user, error } = await checkNotebookAccess(c, notebookId, "write");
      if (error) return error;
      notebookId = notebook!.id;

      const maxBytes = await getMaxAttachmentSizeBytes();
      const contentLength = Number(c.req.header("content-length") ?? 0);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        return fileTooLarge(c, maxBytes);
      }

      const form = await c.req.formData().catch(() => null);
      const file = form?.get("file");
      if (!(file instanceof File)) return respond(c, fail(err.badInput(messages(c).missingFile)));
      if (file.size > maxBytes) {
        return fileTooLarge(c, maxBytes);
      }

      const content = new Uint8Array(await file.arrayBuffer());
      try {
        const attachment = await notebooksService.attachment.upload({
          notebookId,
          filename: file.name || "untitled",
          mimeType: file.type || "application/octet-stream",
          content,
          userId: user?.id ?? null,
        });
        return respond(c, ok(toPublicAttachment(attachment, notebook!.shortId)));
      } catch (error) {
        if (error instanceof ImageMetadataError)
          return respond(c, { ok: false, error: messages(c).malformedImage, status: 422, code: error.code });
        throw error;
      }
    },
  )

  // List
  .get(
    "/:id/attachments",
    describeRoute({
      tags: ["Notebooks"],
      summary: "List attachments",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.array(AttachmentSchema), "All attachments in this notebook"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;
      const { notebook, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;
      const attachments = await notebooksService.attachment.list({ notebookId });
      return respond(c, ok(attachments.map((attachment) => toPublicAttachment(attachment, notebook!.shortId))));
    },
  )

  // Stream content — used by image widgets, file downloads, read-mode renderer
  .get(
    "/:id/attachments/:attId/content",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Download attachment content",
      ...requiresAuth,
      responses: {
        200: { description: "File content stream" },
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Attachment not found"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;
      const attId = c.req.param("attId")!;

      const { notebook, permission, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;

      const att = await notebooksService.attachment.getContentByShortId({ shortId: attId, trash: hasPermission(permission, "write") });
      if (!att || att.notebookId !== notebookId) return respond(c, fail(notFoundMessage(messages(c).attachmentNotFound)));

      const isSafeInline =
        att.mimeType === "application/pdf" ||
        att.mimeType === "text/plain" ||
        (att.mimeType.startsWith("image/") && att.mimeType !== "image/svg+xml");
      // `inline` query → render-in-browser only for inert media; else download.
      const inline = isSafeInline && (c.req.query("inline") === "true" || att.kind === "image");
      const disposition = contentDisposition(att.filename, inline ? "inline" : "attachment");
      // Wrap bytea in a fresh ArrayBuffer slice — Postgres' returned
      // Uint8Array is typed `<ArrayBufferLike>` which TS rejects for `BlobPart`.
      const buffer = att.content.buffer.slice(att.content.byteOffset, att.content.byteOffset + att.content.byteLength) as ArrayBuffer;
      const contentType = inline ? att.mimeType : "application/octet-stream";
      return new Response(new Blob([buffer], { type: contentType }), {
        headers: {
          "Content-Type": contentType,
          "Content-Disposition": disposition,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        },
      });
    },
  )

  // Usage count — used by destructive-delete confirmation
  .get(
    "/:id/attachments/:attId/usage",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Count notes that use an attachment",
      ...requiresAuth,
      responses: {
        200: jsonResponse(AttachmentUsageSchema, "Usage count"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;
      const attachmentShortId = c.req.param("attId")!;
      const { notebook, permission, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;
      const trash = hasPermission(permission, "write");
      const att = await notebooksService.attachment.getByShortId({ shortId: attachmentShortId, trash });
      if (!att || att.notebookId !== notebookId) return respond(c, ok({ count: 0, trashed: 0 }));
      return respond(c, ok(await notebooksService.attachment.usageCount({ notebookId, attachmentId: att.id, trash })));
    },
  )

  // Single-attachment metadata also serves CLI inspect/download.
  // Keep the specific `/content` and `/usage` routes ahead of this route.
  .get(
    "/:id/attachments/:attId",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Get attachment metadata",
      ...requiresAuth,
      responses: {
        200: jsonResponse(AttachmentSchema, "Attachment metadata"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Attachment not found"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;
      const attachmentShortId = c.req.param("attId")!;
      const { notebook, permission, error } = await checkNotebookAccess(c, notebookId);
      if (error) return error;
      notebookId = notebook!.id;
      const att = await notebooksService.attachment.getByShortId({
        shortId: attachmentShortId,
        trash: hasPermission(permission, "write"),
      });
      if (!att || att.notebookId !== notebookId) return respond(c, fail(notFoundMessage(messages(c).attachmentNotFound)));
      return respond(c, ok(toPublicAttachment(att, notebook!.shortId)));
    },
  )

  // Delete
  .delete(
    "/:id/attachments/:attId",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Delete attachment",
      description: "Removes the blob. Markdown links pointing to it become broken — by design (KISS, no auto-cleanup).",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Deleted"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Attachment not found"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;
      const attachmentShortId = c.req.param("attId")!;
      const { notebook, error } = await checkNotebookAccess(c, notebookId, "write");
      if (error) return error;
      notebookId = notebook!.id;
      const att = await notebooksService.attachment.getByShortId({ shortId: attachmentShortId, trash: true });
      if (!att || att.notebookId !== notebookId) return respond(c, fail(notFoundMessage(messages(c).attachmentNotFound)));
      await notebooksService.attachment.remove({ id: att.id });
      return respond(c, ok({ message: messages(c).attachmentDeleted }));
    },
  );

// =============================================================================
// Export — portable ZIP archive for lock-in-free backups
// =============================================================================

const appWithExport = appWithAttachments
  .get(
    "/:id/export.zip",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Export notebook",
      description: "Download a portable ZIP archive with Markdown notes, raw attachments, and JSON metadata.",
      ...requiresAuth,
      responses: {
        200: { description: "Notebook ZIP archive" },
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;
      const { notebook, error } = await checkNotebookAccess(c, notebookId, "admin");
      if (error) return error;
      notebookId = notebook!.id;

      const exported = await notebooksService.exporter.exportNotebookZip({ notebookId });
      if (!exported) return respond(c, fail(notFoundMessage(messages(c).notebookNotFound)));

      const buffer = exported.zip.buffer.slice(exported.zip.byteOffset, exported.zip.byteOffset + exported.zip.byteLength) as ArrayBuffer;
      return new Response(new Blob([buffer], { type: "application/zip" }), {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": contentDisposition(exported.filename, "attachment"),
          "Cache-Control": "no-store",
        },
      });
    },
  )
  .get(
    "/:id/snapshots/config",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Get notebook S3 snapshot config",
      description: "Returns redacted S3 snapshot configuration for this notebook. Admin access is required.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NotebookSnapshotConfigSchema, "Snapshot config"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    async (c) => {
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!, "admin");
      if (error) return error;
      return respond(c, ok(localizeSnapshotConfig(await notebooksService.backup.getConfig({ notebookId: notebook!.id }), getLocale(c))));
    },
  )
  .put(
    "/:id/snapshots/config",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Update notebook S3 snapshot config",
      description: "Update this notebook's S3 snapshot configuration. Secrets are encrypted and never returned. Admin access is required.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NotebookSnapshotConfigSchema, "Snapshot config"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    v("json", UpdateNotebookSnapshotConfigSchema),
    async (c) => {
      const userResult = requireUserBackedActor(c);
      if (!userResult.ok) return respond(c, userResult);
      const user = userResult.data;
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!, "admin");
      if (error) return error;
      const result = localizeResult(
        await notebooksService.backup.updateConfig({
          notebookId: notebook!.id,
          userId: user.id,
          data: c.req.valid("json"),
        }),
        getLocale(c),
      );
      return respond(c, result.ok ? ok(localizeSnapshotConfig(result.data, getLocale(c))) : result);
    },
  )
  .get(
    "/:id/snapshots/logs",
    describeRoute({
      tags: ["Notebooks"],
      summary: "List notebook S3 snapshot logs",
      description: "Returns recent core logging entries for this notebook's S3 snapshot runs.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.array(LogEntrySchema), "Snapshot logs"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    v("query", SnapshotLogsQuerySchema),
    async (c) => {
      const { notebook, error } = await checkNotebookAccess(c, c.req.param("id")!, "admin");
      if (error) return error;
      c.header("Cache-Control", "no-store");
      return respond(
        c,
        ok(
          (await notebooksService.backup.listLogs({ notebookId: notebook!.id })).map((entry) =>
            toPublicSnapshotLog(entry, notebook!.shortId),
          ),
        ),
      );
    },
  )
  .post(
    "/:id/snapshots/run",
    describeRoute({
      tags: ["Notebooks"],
      summary: "Run notebook S3 snapshot",
      description: "Uploads latest.zip, a timestamped snapshot ZIP, and latest-manifest.json to the configured S3 bucket.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(NotebookBackupRunSchema, "Backup uploaded"),
        400: jsonResponse(ErrorResponseSchema, "Backup disabled, incomplete, or target blocked"),
        403: jsonResponse(ErrorResponseSchema, "Access denied"),
        404: jsonResponse(ErrorResponseSchema, "Notebook not found"),
      },
    }),
    async (c) => {
      let notebookId = c.req.param("id")!;
      const { notebook, error } = await checkNotebookAccess(c, notebookId, "admin");
      if (error) return error;
      notebookId = notebook!.id;
      return respond(c, localizeMessageResult(await notebooksService.backup.runS3({ notebookId }), getLocale(c), "snapshotUploaded"));
    },
  );

// =============================================================================
// Tags — list endpoint used by the `/tag` slash-command picker
// =============================================================================

const appWithTags = appWithExport.get(
  "/:id/tags",
  describeRoute({
    tags: ["Notebooks"],
    summary: "List notebook tags with usage counts",
    ...requiresAuth,
    responses: {
      200: jsonResponse(z.array(TagSummarySchema), "Tags"),
      403: jsonResponse(ErrorResponseSchema, "Access denied"),
    },
  }),
  async (c) => {
    let notebookId = c.req.param("id")!;
    // Resolve the public ID once before the UUID-backed tag query.
    const { notebook, error } = await checkNotebookAccess(c, notebookId);
    if (error) return error;
    notebookId = notebook!.id;
    return respond(c, ok(await notebooksService.tag.listForNotebook({ notebookId })));
  },
);

// =============================================================================
// Client-facing limits — read-only echo of the user-visible parts of the
// settings so the Help modal / editor frontend can render the current
// numbers instead of hardcoding mirrors of the defaults. Authenticated
// but not admin-gated: these numbers are non-sensitive and visible to
// every user the moment they try an upload anyway.
// =============================================================================

const LimitsSchema = z.object({
  maxAttachmentSizeMb: z.number().int().positive(),
  maxImageDimensionPx: z.number().int().positive(),
});

const appWithLimits = appWithTags.get(
  "/limits",
  describeRoute({
    tags: ["Notebooks"],
    summary: "Current user-facing limits",
    description:
      "Live values of `notebooks.max_attachment_size_mb` and `notebooks.max_image_dimension_px`. Used by the Help modal and the client-side image shrink pipeline so they stay in sync when an admin tweaks the settings.",
    ...requiresAuth,
    responses: {
      200: jsonResponse(LimitsSchema, "Limits"),
    },
  }),
  async (c) => {
    const [maxAttachmentSizeMb, maxImageDimensionPx] = await Promise.all([getMaxAttachmentSizeMb(), getMaxImageDimensionPx()]);
    return respond(c, ok({ maxAttachmentSizeMb, maxImageDimensionPx }));
  },
);

// =============================================================================
// Admin — notebooks-app-level settings (extensible: any setting whose key
// is in the `notebooks` group is exposed here, so future settings just
// need a `defaults.ts` entry to show up in the admin UI without API
// changes). Scheduled maintenance is controlled from Gateway Ops Jobs.
// =============================================================================

const NOTEBOOKS_SETTING_GROUP = "notebooks";
const NOTEBOOKS_SETTING_PREFIX = "notebooks.";

const SettingEntrySchema = z.object({
  key: z.string(),
  label: z.string(),
  kind: z.string(),
  description: z.string(),
  default: z.unknown(),
  value: z.unknown(),
  isCustom: z.boolean(),
  unreadable: z.boolean(),
});

const UpdateSettingSchema = z.object({
  value: z.unknown(),
  replaceUnreadable: z.boolean().optional(),
});

const requireAdmin = (c: Context<AuthContext>) => {
  const user = getUserBackedActor(c);
  if (!user || !hasRole(user, "admin")) {
    return respond(c, fail(err.forbidden(messages(c).adminRequired)));
  }
  return null;
};

const appWithAdmin = appWithLimits
  .use("/admin/*", auth.requireRole("admin"))
  .get(
    "/admin/activity",
    auth.requireOAuthScope("read", "admin"),
    describeRoute({
      tags: ["Notebooks", "Admin"],
      summary: "Read notebooks administration activity",
      description: "Returns up to 100 notebook records with access previews and activity counts, without content. Requires Cloud admin.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(
          z.object({
            page: z.number(),
            total: z.number(),
            hasMore: z.boolean(),
            items: z.array(
              z.object({
                id: z.string(),
                name: z.string(),
                icon: z.string().nullable(),
                noteCount: z.number(),
                lastActivityAt: z.string().nullable(),
                permissionCount: z.number(),
                changes: z.number(),
                access: z.array(
                  z.object({
                    kind: z.enum(["user", "group", "service_account", "authenticated"]),
                    id: z.string().nullable(),
                    name: z.string(),
                    avatarHash: z.string().nullable(),
                  }),
                ),
              }),
            ),
          }),
          "Administration rows",
        ),
        400: jsonResponse(ErrorResponseSchema, "Invalid query"),
        403: jsonResponse(ErrorResponseSchema, "Cloud admin required"),
      },
    }),
    v(
      "query",
      z.object({
        page: PaginationQuerySchema.shape.page,
        search: z.string().trim().optional(),
        view: z.enum(["noaccess", "quiet"]).optional(),
      }),
    ),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      return respond(c, ok(await readAdminActivity({ ...c.req.valid("query"), now: new Date(), timeZone: getTimeZone(c) })));
    },
  )
  // List all notebooks-namespaced settings
  .get(
    "/admin/settings",
    describeRoute({
      tags: ["Notebooks", "Admin"],
      summary: "List notebooks-app settings",
      description: "Returns every setting whose key starts with `notebooks.` Admins can update any of them via PUT /admin/settings/:key.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(z.array(SettingEntrySchema), "Notebook settings"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
      },
    }),
    async (c) => {
      const denied = requireAdmin(c);
      if (denied) return denied;
      const result = await settingsService.entry.list({ filter: { group: NOTEBOOKS_SETTING_GROUP }, locale: getLocale(c) });
      return respond(c, ok(result.items));
    },
  )

  // Update one setting — key validated to belong to the notebooks namespace
  .put(
    "/admin/settings/:key",
    describeRoute({
      tags: ["Notebooks", "Admin"],
      summary: "Update a notebooks-app setting",
      ...requiresAuth,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Updated"),
        400: jsonResponse(ErrorResponseSchema, "Invalid key or value"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
        409: jsonResponse(ErrorResponseSchema, "Stored setting unreadable"),
      },
    }),
    v("json", UpdateSettingSchema),
    async (c) => {
      const denied = requireAdmin(c);
      if (denied) return denied;
      const key = c.req.param("key")!;
      if (!key.startsWith(NOTEBOOKS_SETTING_PREFIX)) {
        return respond(c, fail(err.badInput(messages(c).settingOutsideNamespace({ key }))));
      }
      const { value, replaceUnreadable } = c.req.valid("json");
      const result =
        key === "notebooks.snapshot_cron" && typeof value === "string"
          ? await notebooksService.backup.updateCron(value, { replaceUnreadable, actorId: expectUserBackedActor(c).id })
          : await settingsService.entry.update({
              key,
              value,
              replaceUnreadable,
              audit: {
                action: "settings.update",
                outcome: "allowed",
                actor: { userId: expectUserBackedActor(c).id },
                target: { type: "setting", id: key },
              },
            });
      if (!result.ok) {
        // A refused value names its reason, which the settings dialog shows at the field.
        const message =
          key === "notebooks.snapshot_cron"
            ? fallbackServiceMessage(getLocale(c), result.error.status, result.error.message)
            : result.error.status === 400
              ? result.error.message
              : messages(c).settingUpdateFailed;
        return respond(c, fail({ ...result.error, message }));
      }
      // If the user changed the reindex cron, reschedule live (no restart
      // needed). Logs go to `notebooks:reindex` for observability.
      if (key === "notebooks.reindex_cron" && typeof value === "string") {
        try {
          await reindexRuntime.updateCron(value);
        } catch {
          return respond(c, fail(err.badInput(messages(c).settingRescheduleFailed)));
        }
      }
      return respond(c, ok({ message: messages(c).settingUpdated }));
    },
  );

export default appWithAdmin;
export type ApiType = typeof appWithAdmin;
