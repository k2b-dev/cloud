import type { MutationResult as CloudMutationResult } from "@k2b/cloud/contracts";
import {
  AccessEntrySchema as CloudAccessEntrySchema,
  CloudResourceRefSchema,
  ServiceAccountKindSchema,
  ServiceAccountOwnerWordSchema,
} from "@k2b/cloud/contracts";
import { z } from "zod";
import { CompletionInputSchema, WorkActorSchema } from "./work-contracts";

// PostgreSQL uuid text format (accepts PostgreSQL's broader non-RFC version/variant values too).
const UuidSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
export const ResourceShortIdSchema = z.string().regex(/^[0-9A-Za-z]{6}$/);

export const SpaceSchema = z.object({
  id: ResourceShortIdSchema.describe("Space ID"),
  name: z.string().describe("Space name"),
  description: z.string().nullable().describe("Space description"),
  color: z.string().describe("Space color (hex)"),
  icalToken: z.string().nullable().describe("iCal export token. Null unless a person asks, or a program with all rights of its person"),
  createdAt: z.string().describe("Creation timestamp (ISO)"),
  updatedAt: z.string().describe("Last update timestamp (ISO)"),
});
export type Space = z.infer<typeof SpaceSchema>;

export const SpaceColumnSchema = z.object({
  id: ResourceShortIdSchema.describe("Column ID"),
  spaceId: ResourceShortIdSchema.describe("Parent space ID"),
  name: z.string().describe("Column name"),
  color: z.string().nullable().describe("Column color (hex)"),
  rank: z.string().describe("Column ordering rank"),
  isDone: z.boolean().describe("Items in this column are considered done"),
});
export type SpaceColumn = z.infer<typeof SpaceColumnSchema>;

/** Automatic Kanban columns: they gather open tasks by state, hold no items, and are not statuses. */
export const SpaceVirtualColumnKindSchema = z.enum(["blocked", "overdue"]);
export type SpaceVirtualColumnKind = z.infer<typeof SpaceVirtualColumnKindSchema>;

export const SpaceVirtualColumnSchema = z.object({
  kind: SpaceVirtualColumnKindSchema.describe(
    "blocked gathers open tasks with unfinished blockers; overdue gathers open tasks whose deadline lies before today",
  ),
  rank: z.string().describe("Board position, ordered together with the column ranks"),
});
export type SpaceVirtualColumn = z.infer<typeof SpaceVirtualColumnSchema>;

export const SpaceTagSchema = z.object({
  id: ResourceShortIdSchema.describe("Tag ID"),
  spaceId: ResourceShortIdSchema.describe("Parent space ID"),
  name: z.string().describe("Tag name"),
  color: z.string().describe("Tag color (hex)"),
});
export type SpaceTag = z.infer<typeof SpaceTagSchema>;

export const SpaceWormholeTargetSchema = z.object({
  spaceId: ResourceShortIdSchema.describe("Destination space ID"),
  spaceName: z.string().describe("Destination space name"),
  spaceColor: z.string().describe("Destination space color (hex)"),
  columnId: ResourceShortIdSchema.describe("Destination column ID"),
  columnName: z.string().describe("Destination column name"),
  columnIsDone: z.boolean().describe("Whether the destination column completes items"),
});
export type SpaceWormholeTarget = z.infer<typeof SpaceWormholeTargetSchema>;

export const SpaceWormholeSchema = z.object({
  id: ResourceShortIdSchema.describe("Wormhole ID"),
  sourceSpaceId: ResourceShortIdSchema.describe("Source space ID"),
  color: z.string().describe("Wormhole color (hex)"),
  rank: z.string().describe("Wormhole ordering rank"),
  target: SpaceWormholeTargetSchema.nullable().describe("Destination metadata, or null when it is no longer manageable"),
  createdAt: z.string().describe("Creation timestamp (ISO)"),
  updatedAt: z.string().describe("Last update timestamp (ISO)"),
});
export type SpaceWormhole = z.infer<typeof SpaceWormholeSchema>;

export const SpaceWormholeDestinationSchema = z.object({
  spaceId: ResourceShortIdSchema.describe("Destination space ID"),
  spaceName: z.string().describe("Destination space name"),
  spaceColor: z.string().describe("Destination space color (hex)"),
  columns: z.array(SpaceColumnSchema).describe("Columns in the destination space"),
});
export type SpaceWormholeDestination = z.infer<typeof SpaceWormholeDestinationSchema>;

export const PrioritySchema = z.enum(["low", "medium", "high", "urgent"]);
export type Priority = z.infer<typeof PrioritySchema>;

export const MAX_ESTIMATED_DURATION_MINUTES = 2_147_483_647;
/** Task estimates step in quarter hours in the edit form. */
export const ESTIMATE_STEP_MINUTES = 15;
export const EstimatedDurationMinutesSchema = z.number().int().min(1).max(MAX_ESTIMATED_DURATION_MINUTES);

export const RecurrenceSchema = z.object({
  rrule: z.string().min(1).describe("RFC 5545 RRULE string"),
  dtstart: z.string().datetime().nullable().optional().describe("Recurrence series start timestamp (ISO)"),
  exdate: z.array(z.string().datetime()).default([]).describe("Excluded recurrence instance timestamps (ISO)"),
});
export type Recurrence = z.infer<typeof RecurrenceSchema>;

/** The series somebody saw when they chose one of its events by its time. */
export const SeenSeriesSchema = RecurrenceSchema.extend({
  exdate: z.array(z.string().datetime()).optional().describe("Excluded recurrence instance timestamps (ISO), as read"),
}).describe(
  "Recurrence of the series as read together with the time of the event. If the series repeats in another way or starts at another time by now, that time can be another event's: RECURRENCE_CONFLICT (409), and nothing changes. Unlike an item update, this also refuses a series that only moved. Events deleted since do not count. Leave out to skip the check.",
);

/** A changed repetition. The server moves the excluded dates with their series, so a client leaves them out. */
const RecurrenceUpdateSchema = RecurrenceSchema.extend({
  exdate: z
    .array(z.string().datetime())
    .optional()
    .describe("Excluded recurrence instance timestamps (ISO). Left out or sent as stored, they move along with the start of the series."),
});

export const SpaceItemAssigneeSchema = z.object({
  id: UuidSchema.describe("User or service account UUID"),
  kind: z.enum(["user", "service_account"]).describe("Assignee principal kind"),
  serviceAccountOwner: ServiceAccountOwnerWordSchema.optional().describe("Whose account it is, when the assignee is a service account"),
  serviceAccountKind: ServiceAccountKindSchema.optional().describe("Older field; read serviceAccountOwner"),
  displayName: z.string().describe("Person display name or service account name"),
  avatarHash: z.string().nullable().describe("User avatar hash; null for service accounts"),
});
export type SpaceItemAssignee = z.infer<typeof SpaceItemAssigneeSchema>;

export const SpaceAssignableUserSchema = SpaceItemAssigneeSchema.extend({
  uid: z.string().describe("Username, or the account name of a service account"),
  description: z.string().optional().describe("Short source hint for the picker"),
});
export type SpaceAssignableUser = z.infer<typeof SpaceAssignableUserSchema>;

export const SpaceItemClaimSchema = z.object({
  id: UuidSchema.describe("Claim ID; reuse it to release this exact claim"),
  actor: WorkActorSchema.describe("Whom the claim belongs to: a person, also for a program with all their rights, or a service account"),
  serviceAccountOwner: ServiceAccountOwnerWordSchema.optional(),
  serviceAccountKind: ServiceAccountKindSchema.optional().describe("Older field; read serviceAccountOwner"),
  displayName: z.string().describe("Name of the account that took the task, with its person for a program with all their rights"),
  avatarHash: z.string().nullable().describe("Avatar hash of the person, null for a service account with rights of its own"),
  claimedAt: z.string().describe("Claim timestamp (ISO)"),
});
export type SpaceItemClaim = z.infer<typeof SpaceItemClaimSchema>;

// The detail panel shows every chip in wrapping rows at 26 px; keep card payloads small too.
export const MAX_ITEM_REACTION_EMOJI = 20;
const RGI_EMOJI = /^\p{RGI_Emoji}$/v;
/** A refinement, not a pattern: JSON Schema drops the `v` flag, so a published pattern would reject every emoji. */
export const ReactionEmojiSchema = z
  .string()
  .min(1)
  .refine((value) => RGI_EMOJI.test(value), "Expected one fully-qualified RGI emoji")
  .describe("Exactly one fully-qualified RGI emoji, including any skin tone or presentation selector");
export const SpaceItemReactionSchema = z.object({
  emoji: ReactionEmojiSchema,
  count: z.number().int().min(1),
  own: z.boolean(),
  people: z
    .array(
      z.object({
        kind: z.enum(["user", "service_account"]),
        id: UuidSchema,
        displayName: z.string(),
      }),
    )
    .max(3),
});
export type SpaceItemReaction = z.infer<typeof SpaceItemReactionSchema>;
export const SpaceItemReactionsResponseSchema = z.object({
  reactions: z.array(SpaceItemReactionSchema).max(MAX_ITEM_REACTION_EMOJI),
});

/**
 * A calendar date stays a date at every transport boundary; only timed deadlines are instants. The date-time member
 * comes first so a reader that takes the first format of the union formats both forms (a date stays a date).
 */
export const DeadlineInputSchema = z
  .union([z.string().datetime({ offset: true }), z.iso.date()])
  .describe("Task deadline: a real calendar date YYYY-MM-DD for an all-day deadline (default), or an ISO date-time for a timed deadline");
export const DeadlineAllDaySchema = z
  .boolean()
  .describe("True only when deadline is a date-only all-day deadline; false when timed or absent");

export const SpaceItemSchema = z.object({
  id: ResourceShortIdSchema.describe("Item ID"),
  spaceId: ResourceShortIdSchema.describe("Parent space ID"),
  columnId: ResourceShortIdSchema.describe("Current column ID"),
  title: z.string().describe("Item title"),
  description: z.string().nullable().describe("Item description (markdown)"),
  location: z.string().nullable().describe("Event location"),
  url: z.string().nullable().describe("Event URL"),
  startsAt: z.string().nullable().describe("Event start time (ISO)"),
  endsAt: z.string().nullable().describe("Event end time (ISO)"),
  allDay: z.boolean().default(false).describe("Whether the item is an all-day event"),
  deadline: DeadlineInputSchema.nullable(),
  deadlineAllDay: DeadlineAllDaySchema,
  estimatedDurationMinutes: EstimatedDurationMinutesSchema.nullable().describe("Estimated task duration in minutes"),
  activeBlockerCount: z.number().int().nonnegative().describe("Number of incomplete tasks that currently block this task"),
  priority: PrioritySchema.nullable().describe("Item priority"),
  recurrence: RecurrenceSchema.nullable().describe("Recurring event series data"),
  recurringEventId: ResourceShortIdSchema.nullable().describe("Parent recurring event ID for overrides"),
  recurrenceId: z.string().nullable().describe("Original occurrence timestamp (ISO) for overrides"),
  rank: z.string().describe("Item ordering rank within a column"),
  completedAt: z.string().nullable().describe("Completion timestamp (ISO)"),
  createdBy: UuidSchema.nullable().describe("Creator user UUID"),
  createdByWorkload: z.boolean().optional().describe("Whether durable work such as Code created this item rather than a person directly"),
  createdAt: z.string().describe("Creation timestamp (ISO)"),
  updatedAt: z.string().describe("Last update timestamp (ISO)"),
  lastActivityAt: z.string().optional().describe("Most recent item or checklist activity timestamp (ISO); comments do not count"),
  reactions: z
    .array(SpaceItemReactionSchema)
    .max(MAX_ITEM_REACTION_EMOJI)
    .optional()
    .describe(
      "Emoji reactions in first-reaction order, personalized for the reading account; absent in write responses, empty on generated occurrences",
    ),
  // Optional relations (loaded on demand)
  assignees: z.array(SpaceItemAssigneeSchema).optional().describe("Assigned people or service accounts"),
  tags: z.array(SpaceTagSchema).optional().describe("Attached tags"),
  claim: SpaceItemClaimSchema.nullable().optional().describe("Active work claim and who holds it"),
});
export type SpaceItem = z.infer<typeof SpaceItemSchema>;

export const INACTIVE_ITEM_DAYS = 30;

export const MAX_TASK_CHECKLIST_ENTRIES = 100;
export const SpaceTaskChecklistEntrySchema = z
  .object({
    id: ResourceShortIdSchema.describe("Checklist entry ID"),
    label: z.string().trim().min(1).max(500).describe("Checklist entry label"),
    completed: z.boolean().describe("Whether the checklist entry is complete"),
    createdAt: z.string().datetime().describe("Checklist entry creation timestamp (ISO)"),
    updatedAt: z.string().datetime().describe("Checklist entry update timestamp (ISO)"),
  })
  .strict();
export type SpaceTaskChecklistEntry = z.infer<typeof SpaceTaskChecklistEntrySchema>;

export const CreateTaskChecklistEntrySchema = z
  .object({ label: z.string().trim().min(1).max(500), completed: z.boolean().optional() })
  .strict();
export type CreateTaskChecklistEntry = z.infer<typeof CreateTaskChecklistEntrySchema>;

export const UpdateTaskChecklistEntrySchema = z
  .object({
    label: z.string().trim().min(1).max(500).optional(),
    completed: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.label !== undefined || value.completed !== undefined, { message: "At least one checklist field is required" });
export type UpdateTaskChecklistEntry = z.infer<typeof UpdateTaskChecklistEntrySchema>;

export const SpaceTaskDependencyItemSchema = z
  .object({
    id: ResourceShortIdSchema.describe("Blocker task ID"),
    spaceId: ResourceShortIdSchema.describe("Parent Space ID"),
    title: z.string().describe("Blocker task title"),
    completedAt: z.string().nullable().describe("Completion timestamp (ISO)"),
  })
  .strict();
export type SpaceTaskDependencyItem = z.infer<typeof SpaceTaskDependencyItemSchema>;

export const SpaceTaskDependencySchema = z
  .object({
    blocker: SpaceTaskDependencyItemSchema,
    createdAt: z.string().describe("Dependency creation timestamp (ISO)"),
  })
  .strict();
export type SpaceTaskDependency = z.infer<typeof SpaceTaskDependencySchema>;

export const SpaceTaskDependentSchema = z
  .object({
    dependent: SpaceTaskDependencyItemSchema.describe("Task blocked by this task"),
    createdAt: z.string().describe("Dependency creation timestamp (ISO)"),
  })
  .strict();
export type SpaceTaskDependent = z.infer<typeof SpaceTaskDependentSchema>;

export const MAX_ITEM_DEPENDENCIES = 100;
export const SpaceTaskDependencyInputSchema = z
  .object({ blockerItemId: ResourceShortIdSchema.describe("Task that blocks this task") })
  .strict();
export type SpaceTaskDependencyInput = z.infer<typeof SpaceTaskDependencyInputSchema>;

export const MAX_ITEM_RESOURCE_REFERENCES = 100;
export const SpaceItemResourceReferenceInputSchema = z
  .object({
    ref: CloudResourceRefSchema.describe("Stable Cloud resource reference"),
    label: z.string().trim().min(1).max(500).describe("Space-owned display label snapshot"),
  })
  .strict();
export type SpaceItemResourceReferenceInput = z.infer<typeof SpaceItemResourceReferenceInputSchema>;

export const SpaceItemResourceReferenceSchema = SpaceItemResourceReferenceInputSchema.extend({
  createdAt: z.string().datetime().describe("Link creation timestamp (ISO)"),
}).strict();
export type SpaceItemResourceReference = z.infer<typeof SpaceItemResourceReferenceSchema>;

export const MAX_ITEM_LINKS = 20;
export const MAX_ITEM_LINK_URL_LENGTH = 512;
const HttpUrlSchema = z
  .string()
  .trim()
  .max(MAX_ITEM_LINK_URL_LENGTH)
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return url.protocol === "https:" || url.protocol === "http:";
      } catch {
        return false;
      }
    },
    { message: "Expected an http(s) URL" },
  )
  .describe("Absolute http(s) URL");
export const SpaceItemLinkInputSchema = z
  .object({
    url: HttpUrlSchema,
    label: z.string().trim().min(1).max(500).nullable().optional().describe("Optional display label"),
  })
  .strict();
export type SpaceItemLinkInput = z.infer<typeof SpaceItemLinkInputSchema>;

export const SpaceItemLinkPreviewSchema = z
  .object({
    kind: z.literal("github"),
    repo: z.string().describe("owner/name"),
    number: z.number().int().positive(),
    type: z.enum(["issue", "pull"]),
    title: z.string(),
    state: z.enum(["open", "closed", "merged"]),
  })
  .strict();
export type SpaceItemLinkPreview = z.infer<typeof SpaceItemLinkPreviewSchema>;

export const SpaceItemLinkSchema = z
  .object({
    url: HttpUrlSchema,
    label: z.string().nullable().describe("Space-owned display label"),
    createdAt: z.string().datetime().describe("Link creation timestamp (ISO)"),
    preview: SpaceItemLinkPreviewSchema.nullable().describe("Cached display preview, or null when none is known"),
  })
  .strict();
export type SpaceItemLink = z.infer<typeof SpaceItemLinkSchema>;

export const SpaceGitHubTokenInputSchema = z.object({ token: z.string().trim().min(1).max(255) }).strict();

export const MAX_TASK_ATTACHMENTS = 20;
export const MAX_TASK_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024;
export const SpaceItemAttachmentSchema = z
  .object({
    id: ResourceShortIdSchema.describe("Attachment ID"),
    filename: z.string().min(1).max(255).describe("Original attachment filename"),
    mimeType: z.string().min(1).max(255).describe("Attachment media type"),
    sizeBytes: z.number().int().nonnegative().max(MAX_TASK_ATTACHMENT_SIZE_BYTES).describe("Attachment size in bytes"),
    kind: z.enum(["image", "file"]).describe("Preview category"),
    createdAt: z.string().datetime().describe("Upload timestamp (ISO)"),
  })
  .strict();
export type SpaceItemAttachment = z.infer<typeof SpaceItemAttachmentSchema>;

/** A worded history row. `origin` names the durable work behind the change, with links only for those who may follow them. */
export const SpaceActivityRowSchema = z.object({
  id: z.string(),
  at: z.string(),
  icon: z.string(),
  sentence: z.string(),
  by: z.string(),
  summary: z.string(),
  count: z.number().int(),
  details: z.array(z.string()).describe("What the summary leaves out: the value before, or every changed field with both values"),
  origin: z.object({ name: z.string(), href: z.string().nullable(), runHref: z.string().nullable() }).optional(),
});

/**
 * Video types that play in a task, by extension: their content answers inline, with its own type and by range. A map,
 * so an extension such as `constructor` finds nothing instead of an object's own members.
 */
const PLAYABLE_VIDEO_TYPES = new Map([
  ["m4v", "video/x-m4v"],
  ["mov", "video/quicktime"],
  ["mp4", "video/mp4"],
  ["ogv", "video/ogg"],
  ["webm", "video/webm"],
]);
const playableVideoTypes = new Set(PLAYABLE_VIDEO_TYPES.values());

export const isPlayableVideoType = (mimeType: string): boolean => playableVideoTypes.has(mimeType.split(";", 1)[0]!.trim().toLowerCase());

/** The stored type of an upload: a video the browser sent without a type gets the type of its extension. */
export const attachmentMediaType = (filename: string, mimeType: string): string => {
  const declared = mimeType.trim();
  if (declared && declared !== "application/octet-stream") return declared;
  const dot = filename.lastIndexOf(".");
  const video = dot > 0 ? PLAYABLE_VIDEO_TYPES.get(filename.slice(dot + 1).toLowerCase()) : undefined;
  return video ?? (declared || "application/octet-stream");
};

export const SpaceCommentSchema = z.object({
  id: ResourceShortIdSchema.describe("Comment ID"),
  itemId: ResourceShortIdSchema.describe("Parent item ID"),
  recurrenceId: z.string().datetime().nullable().describe("Recurring occurrence timestamp, or null for an item or entire series"),
  userId: UuidSchema.nullable().describe("Author user UUID"),
  userName: z.string().nullable().describe("Author display name"),
  userAvatarHash: z.string().nullable().describe("Author avatar hash"),
  content: z.string().describe("Comment content"),
  createdAt: z.string().describe("Creation timestamp (ISO)"),
  updatedAt: z.string().describe("Last update timestamp (ISO)"),
  canEdit: z.boolean().describe("Whether the current viewer may edit this comment"),
  canDelete: z.boolean().describe("Whether the current viewer may delete this comment"),
});
export type SpaceComment = z.infer<typeof SpaceCommentSchema>;

// === Item templates ===

/** Templates per Space and kind; the same order of magnitude as the other per-Space bounds. */
export const MAX_ITEM_TEMPLATES_PER_KIND = 100;
export const MAX_TEMPLATE_OFFSET_DAYS = 365;
export const ItemTemplateKindSchema = z.enum(["task", "event"]);
export type ItemTemplateKind = z.infer<typeof ItemTemplateKindSchema>;
/** RFC 5545 weekday codes, as in a recurrence rule. */
export const TemplateWeekdaySchema = z.enum(["MO", "TU", "WE", "TH", "FR", "SA", "SU"]);
export type TemplateWeekday = z.infer<typeof TemplateWeekdaySchema>;
export const TimeOfDaySchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .describe("Local wall-clock time as HH:MM");

export const TemplateDateRuleSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("none").describe("No proposed date") }).strict(),
  z
    .object({
      type: z.literal("weekdays").describe("Propose the next matching weekdays"),
      weekdays: z
        .array(TemplateWeekdaySchema)
        .min(1)
        .max(7)
        .describe("Weekdays a new item may fall on; the next matching days are proposed"),
    })
    .strict(),
  z
    .object({
      type: z.literal("offset").describe("Propose today plus a number of days"),
      days: z.number().int().min(0).max(MAX_TEMPLATE_OFFSET_DAYS).describe("Days after today; 0 proposes today"),
    })
    .strict(),
]);
export type TemplateDateRule = z.infer<typeof TemplateDateRuleSchema>;

const ItemTemplateIconSchema = z
  .string()
  .max(80)
  .regex(/^ti ti-[a-z0-9]+(-[a-z0-9]+)*$/)
  .nullable()
  .describe("Tabler icon class shown next to the name, for example `ti ti-report`; null uses the kind's default");

export const SpaceItemTemplateSchema = z.object({
  id: ResourceShortIdSchema.describe("Template ID"),
  spaceId: ResourceShortIdSchema.describe("Parent space ID"),
  kind: ItemTemplateKindSchema.describe("Whether the template creates tasks or events"),
  name: z.string().describe("Template name, unique per Space and kind"),
  icon: ItemTemplateIconSchema,
  title: z.string().describe("Default title; may contain {{date}}, {{weekday}}, and {{week}}"),
  description: z.string().nullable().describe("Default description (markdown); may contain the same placeholders"),
  priority: PrioritySchema.nullable().describe("Default priority"),
  tags: z.array(SpaceTagSchema).describe("Default tags"),
  assignees: z
    .array(SpaceItemAssigneeSchema)
    .describe("Default assignees who can access the Space; one who loses access drops out until it returns"),
  assignCreator: z.boolean().describe("Also assign the person who creates the item"),
  checklist: z.array(z.string()).describe("Checklist entries of a new task"),
  estimatedDurationMinutes: EstimatedDurationMinutesSchema.nullable().describe("Task estimate in minutes"),
  location: z.string().nullable().describe("Event location"),
  url: z.string().nullable().describe("Event URL"),
  allDay: z.boolean().describe("Whether a new event is all-day"),
  durationMinutes: EstimatedDurationMinutesSchema.nullable().describe("Event duration in minutes; 60 when unset"),
  timeOfDay: TimeOfDaySchema.nullable().describe(
    "Optional task due time or event start time; unset means all-day for tasks and 09:00 for events",
  ),
  dateRule: TemplateDateRuleSchema.describe("Which dates a new item proposes"),
  createdAt: z.string().describe("Creation timestamp (ISO)"),
  updatedAt: z.string().describe("Last update timestamp (ISO)"),
});
export type SpaceItemTemplate = z.infer<typeof SpaceItemTemplateSchema>;

// Space with columns and tags (for detail view)
export const SpaceDetailSchema = SpaceSchema.extend({
  columns: z.array(SpaceColumnSchema).describe("Space columns"),
  virtualColumns: z
    .array(SpaceVirtualColumnSchema)
    .describe("Enabled automatic Kanban columns; items are never stored in them and they are not statuses"),
  tags: z.array(SpaceTagSchema).describe("Space tags"),
  templates: z.array(SpaceItemTemplateSchema).describe("Task and event templates, ordered by kind and name"),
});
export type SpaceDetail = z.infer<typeof SpaceDetailSchema>;

// Calendar item (for calendar view)
export const CalendarItemSchema = z.object({
  id: z.string().describe("Calendar item ID; recurring instances use a stable virtual ID"),
  spaceId: ResourceShortIdSchema.describe("Parent space ID"),
  spaceName: z.string().describe("Space name"),
  spaceColor: z.string().describe("Space color"),
  title: z.string().describe("Item title"),
  descriptionPreview: z.string().nullable().describe("Plain-text description preview for calendar cards"),
  location: z.string().nullable().describe("Event location"),
  url: z.string().nullable().describe("Event URL"),
  startsAt: z.string().nullable().describe("Event start time (ISO)"),
  endsAt: z.string().nullable().describe("Event end time (ISO)"),
  allDay: z.boolean().default(false).describe("Whether the item is an all-day event"),
  deadline: DeadlineInputSchema.nullable(),
  deadlineAllDay: DeadlineAllDaySchema,
  priority: PrioritySchema.nullable().describe("Item priority"),
  recurrence: RecurrenceSchema.nullable().describe("Recurring event series data"),
  recurringEventId: ResourceShortIdSchema.nullable().describe("Parent recurring event ID for overrides"),
  recurrenceId: z.string().nullable().describe("Original occurrence timestamp (ISO) for overrides"),
  completedAt: z
    .string()
    .nullable()
    .optional()
    .describe("When the item was completed (ISO); a Space's calendar also lists what was completed in its range"),
  isRecurringInstance: z.boolean().optional().describe("Whether this calendar item is an expanded recurring instance"),
  tags: z.array(SpaceTagSchema).optional().describe("Attached tags"),
  columnId: ResourceShortIdSchema.describe("Current column ID; the column's color colors the item when it has no tag"),
  assignees: z.array(SpaceItemAssigneeSchema).describe("Assigned people or service accounts"),
  activeBlockerCount: z
    .number()
    .int()
    .nonnegative()
    .describe("Number of incomplete tasks that currently block this task; a blocked task cannot be completed"),
});
export type CalendarItem = z.infer<typeof CalendarItemSchema>;

// Overlap result
export const OverlapItemSchema = z.object({
  itemId: ResourceShortIdSchema.describe("Overlapping item ID"),
  spaceId: ResourceShortIdSchema.describe("Space ID"),
  spaceName: z.string().describe("Space name"),
  title: z.string().describe("Item title"),
  startsAt: z.string().describe("Event start time (ISO)"),
  endsAt: z.string().describe("Event end time (ISO)"),
});
export type OverlapItem = z.infer<typeof OverlapItemSchema>;

// === Input Schemas ===

export const CreateSpaceSchema = z.object({
  name: z.string().min(1).max(100).describe("Space name"),
  description: z.string().max(500).optional().describe("Space description"),
  starter: z.enum(["blank", "tasks", "calendar", "project"]).optional().describe("Initial workflow template"),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default("#3b82f6")
    .describe("Space color (hex)"),
});
export type CreateSpace = z.infer<typeof CreateSpaceSchema>;

export const UpdateSpaceSchema = z.object({
  name: z.string().min(1).max(100).optional().describe("Space name"),
  description: z.string().max(500).nullable().optional().describe("Space description"),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional()
    .describe("Space color (hex)"),
});
export type UpdateSpace = z.infer<typeof UpdateSpaceSchema>;

export const CreateColumnSchema = z.object({
  name: z.string().min(1).max(50).describe("Column name"),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional()
    .describe("Column color (hex)"),
  isDone: z.boolean().default(false).describe("Items in this column are considered done"),
});
export type CreateColumn = z.infer<typeof CreateColumnSchema>;

export const UpdateColumnSchema = z.object({
  name: z.string().min(1).max(50).optional().describe("Column name"),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .optional()
    .describe("Column color (hex)"),
  isDone: z.boolean().optional().describe("Items in this column are considered done"),
});
export type UpdateColumn = z.infer<typeof UpdateColumnSchema>;

export const ReorderColumnsSchema = z.object({
  columnIds: z
    .array(z.union([ResourceShortIdSchema, SpaceVirtualColumnKindSchema]))
    .max(100 + SpaceVirtualColumnKindSchema.options.length)
    .describe(
      "Every column ID in the new order. Enabled automatic columns are named by kind (blocked, overdue); one left out keeps its place on the board",
    ),
});
export type ReorderColumns = z.infer<typeof ReorderColumnsSchema>;

export const CreateTagSchema = z.object({
  name: z.string().min(1).max(30).describe("Tag name"),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .describe("Tag color (hex)"),
});
export type CreateTag = z.infer<typeof CreateTagSchema>;

export const UpdateTagSchema = z.object({
  name: z.string().min(1).max(30).optional().describe("Tag name"),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional()
    .describe("Tag color (hex)"),
});
export type UpdateTag = z.infer<typeof UpdateTagSchema>;

/** The longest title and description of an item; text a template fills in stops there too. */
export const MAX_ITEM_TITLE_LENGTH = 200;
export const MAX_ITEM_DESCRIPTION_LENGTH = 5000;

const ItemTemplateFieldsShape = {
  icon: ItemTemplateIconSchema.optional(),
  name: z.string().trim().min(1).max(100).describe("Template name, unique per Space and kind"),
  title: z.string().max(MAX_ITEM_TITLE_LENGTH).describe("Default title; may contain {{date}}, {{weekday}}, and {{week}}"),
  description: z.string().max(MAX_ITEM_DESCRIPTION_LENGTH).nullable().describe("Default description (markdown)"),
  priority: PrioritySchema.nullable().describe("Default priority"),
  tagIds: z.array(ResourceShortIdSchema).max(100).describe("Default tag IDs"),
  assigneeIds: z.array(UuidSchema).max(100).describe("Default assignee person or service account UUIDs with access to the Space"),
  assignCreator: z.boolean().describe("Also assign the person who creates the item"),
  checklist: z
    .array(z.string().trim().min(1).max(500))
    .max(MAX_TASK_CHECKLIST_ENTRIES)
    .describe("Checklist entries of a new task (tasks only)"),
  estimatedDurationMinutes: EstimatedDurationMinutesSchema.nullable().describe("Task estimate in minutes (tasks only)"),
  location: z.string().max(500).nullable().describe("Event location (events only)"),
  url: z.string().url().max(2000).nullable().describe("Event URL (events only)"),
  allDay: z.boolean().describe("Whether a new event is all-day (events only)"),
  durationMinutes: EstimatedDurationMinutesSchema.nullable().describe("Event duration in minutes (events only)"),
  timeOfDay: TimeOfDaySchema.nullable().describe("Optional task due time (unset means all-day) or event start time"),
  dateRule: TemplateDateRuleSchema.describe("Which dates a new item proposes"),
};

type ItemTemplateKindFields = {
  checklist?: string[];
  estimatedDurationMinutes?: number | null;
  location?: string | null;
  url?: string | null;
  allDay?: boolean;
  durationMinutes?: number | null;
};

/** The field that does not belong to a template of `kind`, or null when every set field fits. */
export const itemTemplateKindMismatch = (kind: ItemTemplateKind, fields: ItemTemplateKindFields): string | null => {
  if (kind === "task") {
    if (fields.location) return "location";
    if (fields.url) return "url";
    if (fields.allDay) return "allDay";
    if (fields.durationMinutes != null) return "durationMinutes";
    return null;
  }
  if (fields.checklist?.length) return "checklist";
  if (fields.estimatedDurationMinutes != null) return "estimatedDurationMinutes";
  return null;
};

export const CreateItemTemplateSchema = z
  .object({
    kind: ItemTemplateKindSchema.describe("Whether the template creates tasks or events"),
    ...ItemTemplateFieldsShape,
    title: ItemTemplateFieldsShape.title.default(""),
    description: ItemTemplateFieldsShape.description.optional(),
    priority: ItemTemplateFieldsShape.priority.optional(),
    tagIds: ItemTemplateFieldsShape.tagIds.optional(),
    assigneeIds: ItemTemplateFieldsShape.assigneeIds.optional(),
    assignCreator: ItemTemplateFieldsShape.assignCreator.default(false),
    checklist: ItemTemplateFieldsShape.checklist.optional(),
    estimatedDurationMinutes: ItemTemplateFieldsShape.estimatedDurationMinutes.optional(),
    location: ItemTemplateFieldsShape.location.optional(),
    url: ItemTemplateFieldsShape.url.optional(),
    allDay: ItemTemplateFieldsShape.allDay.default(false),
    durationMinutes: ItemTemplateFieldsShape.durationMinutes.optional(),
    timeOfDay: ItemTemplateFieldsShape.timeOfDay.optional(),
    dateRule: ItemTemplateFieldsShape.dateRule.default({ type: "none" }),
  })
  .strict()
  .superRefine((value, ctx) => {
    const field = itemTemplateKindMismatch(value.kind, value);
    if (field) ctx.addIssue({ code: "custom", message: `${field} is not available for ${value.kind} templates`, path: [field] });
  });
export type CreateItemTemplate = z.infer<typeof CreateItemTemplateSchema>;

export const UpdateItemTemplateSchema = z
  .object({
    name: ItemTemplateFieldsShape.name.optional(),
    icon: ItemTemplateFieldsShape.icon,
    title: ItemTemplateFieldsShape.title.optional(),
    description: ItemTemplateFieldsShape.description.optional(),
    priority: ItemTemplateFieldsShape.priority.optional(),
    tagIds: ItemTemplateFieldsShape.tagIds.optional(),
    assigneeIds: ItemTemplateFieldsShape.assigneeIds.optional(),
    assignCreator: ItemTemplateFieldsShape.assignCreator.optional(),
    checklist: ItemTemplateFieldsShape.checklist.optional(),
    estimatedDurationMinutes: ItemTemplateFieldsShape.estimatedDurationMinutes.optional(),
    location: ItemTemplateFieldsShape.location.optional(),
    url: ItemTemplateFieldsShape.url.optional(),
    allDay: ItemTemplateFieldsShape.allDay.optional(),
    durationMinutes: ItemTemplateFieldsShape.durationMinutes.optional(),
    timeOfDay: ItemTemplateFieldsShape.timeOfDay.optional(),
    dateRule: ItemTemplateFieldsShape.dateRule.optional(),
  })
  .strict()
  .refine((value) => Object.values(value).some((field) => field !== undefined), { message: "At least one template field is required" });
export type UpdateItemTemplate = z.infer<typeof UpdateItemTemplateSchema>;

export const LocalDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const day = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
  }, "Expected a calendar date")
  .describe("Local calendar date as YYYY-MM-DD");

export const ItemTemplateDraftQuerySchema = z.object({
  date: LocalDateSchema.optional().describe("Date to fill in; the first proposal when omitted"),
  noDate: z.enum(["true", "false"]).optional().describe("true creates a task without a due date"),
  timeZone: z.string().min(1).max(100).optional().describe("IANA time zone of the person; the installation zone when omitted"),
});

/** A new item filled from a template: the create request plus the dates the template proposes. */
export const ItemTemplateDraftSchema = z.object({
  templateId: ResourceShortIdSchema.describe("Template ID"),
  kind: ItemTemplateKindSchema,
  proposals: z.array(LocalDateSchema).describe("Proposed local dates, earliest first"),
  date: LocalDateSchema.nullable().describe("Date the draft uses, or null for a task without a due date"),
  timeZone: z.string().describe("Time zone the dates were resolved in"),
  item: z.object({
    title: z.string().describe("Title with resolved placeholders; may be empty"),
    description: z.string().optional(),
    priority: PrioritySchema.optional(),
    tagIds: z.array(ResourceShortIdSchema),
    assigneeIds: z.array(UuidSchema).describe("Default assignees that still have access to the Space"),
    assignCreator: z.boolean(),
    checklist: z.array(z.string()),
    deadline: DeadlineInputSchema.optional(),
    estimatedDurationMinutes: EstimatedDurationMinutesSchema.optional(),
    startsAt: z.string().datetime().optional(),
    endsAt: z.string().datetime().optional(),
    allDay: z.boolean().optional(),
    location: z.string().optional(),
    url: z.string().optional(),
  }),
});
export type ItemTemplateDraft = z.infer<typeof ItemTemplateDraftSchema>;

export const ItemRequestKeySchema = z.string().trim().min(1).max(200);

export const AssigneeDeltaShape = {
  addAssigneeIds: z.array(UuidSchema).max(100).optional().describe("Add these assignees without replacing others"),
  removeAssigneeIds: z.array(UuidSchema).max(100).optional().describe("Remove only these assignees"),
};

export const validAssigneeDelta = (data: { assigneeIds?: string[]; addAssigneeIds?: string[]; removeAssigneeIds?: string[] }) =>
  !(data.assigneeIds !== undefined && (data.addAssigneeIds !== undefined || data.removeAssigneeIds !== undefined)) &&
  !data.addAssigneeIds?.some((id) => data.removeAssigneeIds?.some((removed) => removed.toLowerCase() === id.toLowerCase()));

export const CreateItemSchema = z
  .object({
    columnId: ResourceShortIdSchema.describe("Target column ID"),
    title: z.string().min(1).max(MAX_ITEM_TITLE_LENGTH).describe("Item title"),
    description: z.string().max(MAX_ITEM_DESCRIPTION_LENGTH).optional().describe("Item description (markdown)"),
    location: z.string().max(500).optional().describe("Event location"),
    url: z.string().url().max(2000).optional().describe("Event URL"),
    startsAt: z.string().datetime().optional().describe("Event start time (ISO)"),
    endsAt: z.string().datetime().optional().describe("Event end time (ISO)"),
    allDay: z.boolean().optional().describe("Whether the item is an all-day event"),
    deadline: DeadlineInputSchema.optional().describe("Task deadline: YYYY-MM-DD (all-day) or ISO date-time (timed)"),
    estimatedDurationMinutes: EstimatedDurationMinutesSchema.optional().describe("Estimated task duration in minutes"),
    priority: PrioritySchema.optional().describe("Item priority"),
    recurrence: RecurrenceSchema.optional().describe("Recurring event series data"),
    recurringEventId: ResourceShortIdSchema.optional().describe("Parent recurring event ID for overrides"),
    recurrenceId: z.string().datetime().optional().describe("Original occurrence timestamp (ISO) for overrides"),
    expectedRecurrence: SeenSeriesSchema.optional(),
    assigneeIds: z.array(UuidSchema).max(100).optional().describe("Assigned person or service account UUIDs"),
    tagIds: z.array(ResourceShortIdSchema).max(100).optional().describe("Tag IDs"),
    references: z
      .array(SpaceItemResourceReferenceInputSchema)
      .max(MAX_ITEM_RESOURCE_REFERENCES)
      .optional()
      .describe("Cloud resources linked to the item"),
    checklist: z
      .array(z.string().trim().min(1).max(500))
      .max(MAX_TASK_CHECKLIST_ENTRIES)
      .optional()
      .describe("Checklist entries of the new task, created with it (tasks only)"),
    requestKey: ItemRequestKeySchema.optional().describe("Reuse the same key and body for a retry within 24 hours"),
    assignCreator: z
      .boolean()
      .optional()
      .describe(
        "Also assign the person who creates the item, also with a personal API key; ignored for a service account with rights of its own",
      ),
  })
  .refine((data) => !data.startsAt || !data.endsAt || new Date(data.endsAt) > new Date(data.startsAt), {
    message: "End time must be after start time",
    path: ["endsAt"],
  })
  .refine((data) => data.estimatedDurationMinutes === undefined || (!data.startsAt && !data.endsAt), {
    message: "Estimated duration is only available for tasks",
    path: ["estimatedDurationMinutes"],
  })
  .refine((data) => !data.checklist?.length || (!data.startsAt && !data.endsAt), {
    message: "A checklist is only available for tasks",
    path: ["checklist"],
  })
  .refine((data) => data.expectedRecurrence === undefined || data.recurringEventId !== undefined, {
    message: "expectedRecurrence describes the series of recurringEventId",
    path: ["expectedRecurrence"],
  });
export type CreateItem = z.infer<typeof CreateItemSchema>;

export const UpdateItemSchema = z
  .object({
    columnId: ResourceShortIdSchema.optional().describe("Target column ID"),
    title: z.string().min(1).max(200).optional().describe("Item title"),
    expectedTitle: z.string().max(200).optional().describe("Exact title read before editing; mismatch returns TITLE_CONFLICT (409)"),
    expectedDescription: z
      .string()
      .max(5000)
      .nullable()
      .optional()
      .describe("Exact description before editing, including null. A mismatch returns DESCRIPTION_CONFLICT (409)."),
    expectedRecurrence: RecurrenceUpdateSchema.nullable()
      .optional()
      .describe(
        "Repetition read before editing, null for none. If it is another one by now, RECURRENCE_CONFLICT (409). Excluded dates and the way the rule is written do not count.",
      ),
    ...AssigneeDeltaShape,
    description: z.string().max(5000).nullable().optional().describe("Item description (markdown)"),
    location: z.string().max(500).nullable().optional().describe("Event location"),
    url: z.string().url().max(2000).nullable().optional().describe("Event URL"),
    startsAt: z.string().datetime().nullable().optional().describe("Event start time (ISO)"),
    endsAt: z.string().datetime().nullable().optional().describe("Event end time (ISO)"),
    allDay: z.boolean().optional().describe("Whether the item is an all-day event"),
    deadline: DeadlineInputSchema.nullable().optional().describe("Task deadline: YYYY-MM-DD (all-day) or ISO date-time (timed)"),
    estimatedDurationMinutes: EstimatedDurationMinutesSchema.nullable().optional().describe("Estimated task duration in minutes"),
    priority: PrioritySchema.nullable().optional().describe("Item priority"),
    recurrence: RecurrenceUpdateSchema.nullable().optional().describe("Recurring event series data"),
    recurringEventId: ResourceShortIdSchema.nullable().optional().describe("Parent recurring event ID for overrides"),
    recurrenceId: z.string().datetime().nullable().optional().describe("Original occurrence timestamp (ISO) for overrides"),
    assigneeIds: z.array(UuidSchema).max(100).optional().describe("Assigned person or service account UUIDs"),
    claimId: UuidSchema.optional().describe(
      "Current worker claim ID; required when assigneeIds drops the account holding the claim, or when columnId completes or reopens a claimed task",
    ),
    force: z.boolean().optional().describe("Take over another actor's claim given as its exact claimId; any writer may"),
    tagIds: z.array(ResourceShortIdSchema).max(100).optional().describe("Tag IDs"),
  })
  .refine(validAssigneeDelta, {
    message: "Do not mix assignee replacement with deltas or add and remove the same assignee",
    path: ["assigneeIds"],
  })
  .refine((data) => !data.startsAt || !data.endsAt || new Date(data.endsAt) > new Date(data.startsAt), {
    message: "End time must be after start time",
    path: ["endsAt"],
  })
  .refine((data) => data.estimatedDurationMinutes == null || (!data.startsAt && !data.endsAt), {
    message: "Estimated duration is only available for tasks",
    path: ["estimatedDurationMinutes"],
  });
export type UpdateItem = z.infer<typeof UpdateItemSchema>;

export const SplitRecurringItemSchema = z
  .object({
    recurrenceId: z.string().datetime().describe("Original timestamp of the first occurrence in the new series"),
    startsAt: z.string().datetime().describe("New start time for the first occurrence"),
    endsAt: z.string().datetime().describe("New end time for the first occurrence"),
    allDay: z.boolean().describe("Whether the new series is all-day"),
    expectedRecurrence: SeenSeriesSchema.optional(),
  })
  .refine((data) => new Date(data.endsAt) > new Date(data.startsAt), {
    message: "End time must be after start time",
    path: ["endsAt"],
  });
export type SplitRecurringItem = z.infer<typeof SplitRecurringItemSchema>;

export const MoveItemSchema = z
  .object({
    columnId: ResourceShortIdSchema.describe("Target column ID"),
    afterItemId: ResourceShortIdSchema.optional().describe(
      "Place the item directly after this item of the target column; the server computes the rank",
    ),
    beforeItemId: ResourceShortIdSchema.optional().describe(
      "Place the item directly before this item of the target column; the server computes the rank",
    ),
    rank: z
      .string()
      .regex(/^-?\d+$/)
      .optional()
      .describe("Absolute rank stored as given; ignored when afterItemId or beforeItemId is set"),
    completed: z
      .boolean()
      .optional()
      .describe(
        "Completion state after the move; defaults to whether the target column is a done status. Claims and blockers are checked only when the move changes the current state",
      ),
    claimId: UuidSchema.optional().describe("Current worker claim ID; required when the move completes or reopens a claimed task"),
    force: z.boolean().optional().describe("Take over another actor's claim given as its exact claimId; any writer may"),
  })
  .refine((data) => data.afterItemId === undefined || data.beforeItemId === undefined, {
    message: "Pass either afterItemId or beforeItemId, not both",
    path: ["beforeItemId"],
  });
export type MoveItem = z.infer<typeof MoveItemSchema>;

/** A transfer ends the item's claim, so it names that claim as completion does. */
export const TransferItemSchema = z.object({
  claimId: UuidSchema.optional().describe("Current worker claim ID; required to transfer a claimed task, which ends the claim"),
  force: z.boolean().optional().describe("Take over another actor's claim given as its exact claimId; any writer may"),
});

export const CreateWormholeSchema = z.object({
  targetColumnId: ResourceShortIdSchema.describe("Destination column ID"),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default("#6366f1")
    .describe("Wormhole color (hex)"),
});
export type CreateWormhole = z.infer<typeof CreateWormholeSchema>;

export const UpdateWormholeSchema = z
  .object({
    targetColumnId: ResourceShortIdSchema.optional().describe("Destination column ID"),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional()
      .describe("Wormhole color (hex)"),
  })
  .refine((data) => data.targetColumnId !== undefined || data.color !== undefined, {
    message: "At least one wormhole field must be provided",
  });
export type UpdateWormhole = z.infer<typeof UpdateWormholeSchema>;

export const ReorderWormholesSchema = z.object({
  wormholeIds: z.array(ResourceShortIdSchema).max(100).describe("Wormhole IDs in new order"),
});
export type ReorderWormholes = z.infer<typeof ReorderWormholesSchema>;

export const WormholeTransferResultSchema = z.object({
  item: SpaceItemSchema.describe("Transferred item in its destination space"),
  destination: SpaceWormholeTargetSchema.describe("Resolved destination"),
  removedTagCount: z.number().int().nonnegative().describe("Removed source-space tag count"),
  removedAssigneeCount: z.number().int().nonnegative().describe("Removed assignee count"),
  removedDependencyCount: z.number().int().nonnegative().describe("Removed task dependency count"),
});
export type WormholeTransferResult = z.infer<typeof WormholeTransferResultSchema>;

export const SetCompletedSchema = CompletionInputSchema;
export type SetCompleted = z.infer<typeof SetCompletedSchema>;

export const CreateCommentSchema = z.object({
  requestId: z.uuid().optional().describe("Stable request UUID; reuse it when retrying the same comment"),
  content: z.string().min(1).max(5000).describe("Comment content"),
});
export type CreateComment = z.infer<typeof CreateCommentSchema>;

export const UpdateCommentSchema = z.object({
  content: z.string().min(1).max(5000).describe("Comment content"),
});
export type UpdateComment = z.infer<typeof UpdateCommentSchema>;

export const CalendarQuerySchema = z
  .object({
    from: z.string().datetime().describe("Start of date range (ISO)"),
    to: z.string().datetime().describe("End of date range (ISO)"),
  })
  .refine((data) => new Date(data.to) > new Date(data.from), {
    message: "End time must be after start time",
    path: ["to"],
  });
export type CalendarQuery = z.infer<typeof CalendarQuerySchema>;

export const OverlapQuerySchema = z
  .object({
    from: z.string().datetime().describe("Start of time range (ISO)"),
    to: z.string().datetime().describe("End of time range (ISO)"),
    excludeItemId: ResourceShortIdSchema.optional().describe("Item to exclude from check"),
  })
  .refine((data) => new Date(data.to) > new Date(data.from), {
    message: "End time must be after start time",
    path: ["to"],
  });
export type OverlapQuery = z.infer<typeof OverlapQuerySchema>;

// === Item Filter/Sort/Pagination ===

export const ItemTypeSchema = z.enum(["all", "task", "event"]);
export type ItemType = z.infer<typeof ItemTypeSchema>;

export const ItemStatusSchema = z.enum(["active", "completed", "all"]);
export type ItemStatus = z.infer<typeof ItemStatusSchema>;

export const ItemActivityFilterSchema = z.enum(["all", "inactive", "claimed"]);
export type ItemActivityFilter = z.infer<typeof ItemActivityFilterSchema>;

export const DeadlineFilterSchema = z.enum(["all", "overdue", "today", "week", "none"]);
export type DeadlineFilter = z.infer<typeof DeadlineFilterSchema>;

export const ItemSortSchema = z.enum(["column", "priority", "deadline", "created", "updated", "title", "urgency"]);
export type ItemSort = z.infer<typeof ItemSortSchema>;

export const ItemGroupBySchema = z.enum(["column", "priority", "tag", "deadline", "none"]);
export type ItemGroupBy = z.infer<typeof ItemGroupBySchema>;

export const AssignedToFilterSchema = z.enum(["all", "assigned", "me", "unassigned"]);
export type AssignedToFilter = z.infer<typeof AssignedToFilterSchema>;
/** The assignment filter of every list that programs read, so all of them say the same about `me`. */
export const AssignedToInputSchema = AssignedToFilterSchema.default("all").describe(
  "Assignment filter; me means the person, or the service account that has rights of its own.",
);

export const ItemFilterSchema = z.object({
  // Filter options
  itemIds: z.array(ResourceShortIdSchema).max(100).optional().describe("Only these items"),
  blocked: z.boolean().optional().describe("Whether unfinished blocker tasks exist"),
  overdue: z.boolean().optional().describe("Whether it is a task due before today, as the deadline filter overdue counts it"),
  type: ItemTypeSchema.default("all").describe("Filter by item type"),
  status: ItemStatusSchema.default("active").describe("Filter by completion status"),
  activity: ItemActivityFilterSchema.default("all").describe("Filter open tasks by recent activity or an active claim"),
  priority: z.array(PrioritySchema).max(4).optional().describe("Filter by priorities"),
  tagIds: z.array(ResourceShortIdSchema).max(100).optional().describe("Filter by tag IDs"),
  assigneeIds: z.array(UuidSchema).max(100).optional().describe("Filter by assignee IDs"),
  assignedTo: AssignedToInputSchema,
  columnIds: z.array(ResourceShortIdSchema).max(100).optional().describe("Filter by column IDs"),
  deadlineFilter: DeadlineFilterSchema.default("all").describe("Filter by deadline range"),
  deadlineBefore: z.string().datetime({ offset: true }).optional().describe("Only items with a deadline before this instant"),
  search: z.string().optional().describe("Search in title and description"),

  // Sort options
  sort: ItemSortSchema.default("deadline").describe(
    "Sort field. urgency orders by priority (urgent first), then due date, then the manual order, as the board's Overdue column; sortDesc reverses it",
  ),
  sortDesc: z.boolean().default(false).describe("Sort descending"),

  // Grouping
  groupBy: ItemGroupBySchema.default("deadline").describe(
    "Order by group before pagination, then by the selected sort within groups. Tag pages follow each item's first tag by name and return their rows in the selected sort",
  ),

  // Pagination
  page: z.number().int().min(1).default(1).describe("Page number (1-indexed)"),
  pageSize: z.number().int().min(1).max(100).default(50).describe("Items per page"),
});
export type ItemFilter = z.infer<typeof ItemFilterSchema>;

export const ItemListResultSchema = z.object({
  items: z.array(SpaceItemSchema).describe("Items matching the filter"),
  total: z.number().int().describe("Total number of matching items"),
  page: z.number().int().describe("Current page"),
  pageSize: z.number().int().describe("Items per page"),
  totalPages: z.number().int().describe("Total number of pages"),
  groupCounts: z
    .record(z.string(), z.number().int().nonnegative())
    .optional()
    .describe(
      "Counts across all matching items, absent for groupBy none. Keys: column or tag IDs, priority or none, or overdue, past-events, date:YYYY-MM-DD, none for schedule groups. Multi-tag items count in each tag.",
    ),
});
export type ItemListResult = z.infer<typeof ItemListResultSchema>;

export const ItemFilterResponseSchema = ItemListResultSchema.extend({
  items: z
    .array(
      SpaceItemSchema.extend({
        overdue: z
          .boolean()
          .describe("True only for an open task whose deadline is before today in the viewer's timezone; false for events."),
      }),
    )
    .describe("Items matching the filter"),
});

export type {
  MessageResponse,
  PermissionLevel,
  Principal,
  User,
} from "@k2b/cloud/contracts";
export {
  ErrorResponseSchema,
  GrantAccessSchema,
  hasRole,
  MessageResponseSchema,
  PermissionLevelSchema,
  PrincipalSchema,
  UpdateAccessSchema,
} from "@k2b/cloud/contracts";

/** Ordinary resource access entries, including Code service accounts. */
export const AccessEntrySchema = CloudAccessEntrySchema;
export type AccessEntry = z.infer<typeof AccessEntrySchema>;

/** Item mutation conflicts retain their stable transport code. */
export type MutationResult<T = void> = CloudMutationResult<T> & { code?: string };
