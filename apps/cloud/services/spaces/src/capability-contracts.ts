import {
  CapabilitySemanticLinkSchema,
  CloudResourceReaderViewSchema,
  CloudResourceRefSchema,
  CloudResourceViewSchema,
  DiscussionActivityInputSchema,
  ResourceActivityEventSchema,
  ServiceAccountKindSchema,
  ServiceAccountOwnerWordSchema,
} from "@k2b/cloud/contracts";
import { z } from "zod";
import {
  AssignedToInputSchema,
  AssigneeDeltaShape,
  CreateItemTemplateSchema,
  CreateTaskChecklistEntrySchema,
  DeadlineAllDaySchema,
  DeadlineFilterSchema,
  DeadlineInputSchema,
  EstimatedDurationMinutesSchema,
  ItemTemplateKindSchema,
  LocalDateSchema,
  MAX_ITEM_REACTION_EMOJI,
  MAX_ITEM_TEMPLATES_PER_KIND,
  MAX_TASK_ATTACHMENTS,
  MAX_TASK_CHECKLIST_ENTRIES,
  PrioritySchema,
  ReactionEmojiSchema,
  ResourceShortIdSchema,
  SpaceItemAttachmentSchema,
  SpaceItemReactionSchema,
  SpaceItemReactionsResponseSchema,
  SpaceItemResourceReferenceInputSchema,
  SpaceItemResourceReferenceSchema,
  SpaceItemTemplateSchema,
  SpaceTaskChecklistEntrySchema,
  SpaceTaskDependencySchema,
  SpaceTaskDependentSchema,
  TemplateDateRuleSchema,
  TimeOfDaySchema,
  UpdateItemTemplateSchema,
  UpdateTaskChecklistEntrySchema,
  validAssigneeDelta,
} from "./contracts";
import {
  CalendarAddressSchema,
  CalendarInvitationImportResultSchema,
  CalendarInvitationPreviewSchema,
  CalendarInvitationResponseSchema,
  CalendarInvitationResponseStateSchema,
  CalendarParticipationStatusSchema,
  MAX_PREPARED_EVENT_INVITATION_CALENDAR_LENGTH,
  SpacesMailDestinationSchema,
} from "./integration";
import { hasEscapedLineBreak } from "./lib/escaped-line-break";
import { CompletionInputSchema, ProgressTaskSchema } from "./work-contracts";

const markdownInput = <Schema extends z.ZodType<string | null | undefined>>(schema: Schema) =>
  schema.refine((text) => typeof text !== "string" || !hasEscapedLineBreak(text), {
    message: 'Contains "\\n" as two characters; send real line breaks, and put code or paths in backticks.',
  });

const TimestampSchema = z.string().datetime({ offset: true });
const NullableTextSchema = z.string().nullable();
const CursorSchema = z.string().min(1).max(256).optional().describe("Opaque cursor returned by the previous page.");
const LimitSchema = z.number().int().min(1).max(100).default(25).describe("Maximum number of results to return.");
const QuerySchema = z.string().trim().max(500).optional().describe("Optional text search.");
const UuidSchema = z.uuid();
const ResourceIdListSchema = z.array(ResourceShortIdSchema).max(100);
const UserIdListSchema = z.array(UuidSchema).max(100);
const PageInputShape = { cursor: CursorSchema, limit: LimitSchema };
const ResourceLinksSchema = z.array(CapabilitySemanticLinkSchema).min(1).max(10).optional();
const resourceRef = <Type extends string>(type: Type) => z.object({ type: z.literal(type), id: ResourceShortIdSchema }).strict();
const SpaceIdSchema = ResourceShortIdSchema.describe("Space ID returned by Space search/list/read or a spaces.space ref.");
const ItemIdSchema = ResourceShortIdSchema.describe("Task or event ID returned by item search/list/read or a spaces.item ref.");

export const ItemResourceReferenceInputSchema = SpaceItemResourceReferenceInputSchema;
export const ItemResourceReferenceDataSchema = SpaceItemResourceReferenceSchema;
export const ItemResourceReferenceListInputSchema = z.object({ itemId: ItemIdSchema }).strict();
export const ItemResourceReferenceListDataSchema = z.array(ItemResourceReferenceDataSchema).max(100);
export const ItemResourceReferenceFindInputSchema = z
  .object({
    ref: CloudResourceRefSchema.describe("Cloud resource whose linked Space items should be found."),
    limit: z.number().int().min(1).max(100).default(50).describe("Maximum number of linked items."),
  })
  .strict();
export const ItemResourceReferenceFindDataSchema = z
  .object({ items: z.array(CloudResourceViewSchema).max(100), truncated: z.boolean() })
  .strict();
export const ItemResourceReferenceAddInputSchema = z
  .object({
    itemId: ItemIdSchema,
    reference: ItemResourceReferenceInputSchema.describe("Cloud resource to link."),
  })
  .strict();
export const ItemResourceReferenceRemoveInputSchema = z
  .object({
    itemId: ItemIdSchema,
    ref: CloudResourceRefSchema.describe("Cloud resource to unlink."),
  })
  .strict();
export const ItemResourceReferenceRemoveDataSchema = z
  .object({ itemId: ResourceShortIdSchema, ref: CloudResourceRefSchema, deleted: z.boolean() })
  .strict();

export const TaskDependencyInputSchema = z
  .object({
    itemId: ResourceShortIdSchema.describe("Writable task ID."),
    blockerItemId: ResourceShortIdSchema.describe("Same-Space task that blocks itemId."),
  })
  .strict();
export const TaskDependencyDataSchema = SpaceTaskDependencySchema.extend({
  blocker: SpaceTaskDependencySchema.shape.blocker.extend({ ref: resourceRef("spaces.item") }).strict(),
}).strict();
export const TaskDependencyListInputSchema = z.object({ itemId: ItemIdSchema }).strict();
export const TaskDependencyListDataSchema = z.array(TaskDependencyDataSchema).max(100);
export const TaskDependentDataSchema = SpaceTaskDependentSchema.extend({
  dependent: SpaceTaskDependentSchema.shape.dependent.extend({ ref: resourceRef("spaces.item") }).strict(),
}).strict();
export const TaskDependentListDataSchema = z.array(TaskDependentDataSchema).max(100);
export const TaskDependentListInputSchema = z.object({ itemId: ItemIdSchema, ...PageInputShape, limit: LimitSchema.default(100) }).strict();
export const TaskDependencyRemoveDataSchema = z
  .object({ itemId: ResourceShortIdSchema, blockerItemId: ResourceShortIdSchema, removed: z.literal(true) })
  .strict();

export const TaskChecklistListInputSchema = z.object({ itemId: ItemIdSchema, ...PageInputShape }).strict();
export const TaskChecklistDataSchema = SpaceTaskChecklistEntrySchema.pick({ id: true, label: true, completed: true });
export const TaskChecklistListDataSchema = z.array(TaskChecklistDataSchema).max(MAX_TASK_CHECKLIST_ENTRIES);
export const TaskChecklistCreateInputSchema = CreateTaskChecklistEntrySchema.extend({
  itemId: ItemIdSchema,
  label: CreateTaskChecklistEntrySchema.shape.label.describe("Text of the new checkmark entry."),
  completed: CreateTaskChecklistEntrySchema.shape.completed.describe("Whether the new checkmark starts complete; omitted creates it open."),
});
export const TaskChecklistUpdateInputSchema = UpdateTaskChecklistEntrySchema.safeExtend({
  itemId: ItemIdSchema,
  entryId: ResourceShortIdSchema.describe("Entry ID returned by task.checklist.list."),
  label: UpdateTaskChecklistEntrySchema.shape.label.describe("Replacement label; omitted preserves the existing text."),
  completed: UpdateTaskChecklistEntrySchema.shape.completed.describe(
    "Whether the checkmark is complete; omitted preserves the current state.",
  ),
});
export const TaskChecklistDeleteInputSchema = z
  .object({ itemId: ItemIdSchema, entryId: ResourceShortIdSchema.describe("Entry ID returned by task.checklist.list.") })
  .strict();
export const TaskChecklistDeleteDataSchema = z.object({ id: ResourceShortIdSchema, deleted: z.literal(true) }).strict();

export const ItemTagsSetInputSchema = z
  .object({
    itemId: ItemIdSchema,
    tagIds: ResourceIdListSchema.describe("Complete replacement set of tag IDs returned by Read space."),
  })
  .strict();

const SpaceColumnDataSchema = z
  .object({
    id: ResourceShortIdSchema,
    name: z.string().min(1).max(50),
    color: z.string().max(100).nullable(),
    isDone: z.boolean(),
  })
  .strict();

const SpaceTagDataSchema = z
  .object({
    id: ResourceShortIdSchema,
    name: z.string().min(1).max(30),
    color: z.string().min(1).max(100),
  })
  .strict();

export const SpaceSummaryDataSchema = z
  .object({
    id: ResourceShortIdSchema,
    name: z.string().min(1).max(100),
    description: z.string().max(500).nullable(),
    descriptionTruncated: z
      .boolean()
      .optional()
      .describe("True when the list description was shortened to fit the response budget; space.read returns the full description."),
    color: z.string().min(1).max(100),
    permission: z.enum(["read", "write", "admin"]),
    links: ResourceLinksSchema,
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict();

export const SpaceDetailDataSchema = SpaceSummaryDataSchema.extend({
  view: CloudResourceReaderViewSchema,
  columns: z.array(SpaceColumnDataSchema).max(100),
  columnsTruncated: z.boolean(),
  tags: z.array(SpaceTagDataSchema).max(100),
  tagsTruncated: z.boolean(),
}).strict();

export const SpaceListInputSchema = z
  .object({
    query: QuerySchema,
    minimumPermission: z
      .enum(["read", "write", "admin"])
      .default("read")
      .describe("Minimum effective permission required for every returned Space."),
    ...PageInputShape,
  })
  .strict();

const SpaceListItemDataSchema = SpaceSummaryDataSchema.extend({ ref: resourceRef("spaces.space") }).strict();
export const SpaceListDataSchema = z.array(SpaceListItemDataSchema).max(100);
export const SpaceBrowseDataSchema = z
  .array(
    SpaceListItemDataSchema.pick({
      id: true,
      ref: true,
      name: true,
      description: true,
      descriptionTruncated: true,
      permission: true,
      links: true,
    }),
  )
  .max(100);
export const SpaceReadInputSchema = z.object({ id: SpaceIdSchema }).strict();

const ItemAssigneeDataSchema = z
  .object({
    id: UuidSchema,
    kind: z.enum(["user", "service_account"]).describe("Assignee principal kind"),
    serviceAccountOwner: ServiceAccountOwnerWordSchema.optional(),
    serviceAccountKind: ServiceAccountKindSchema.optional().describe("Older field; read serviceAccountOwner"),
    displayName: z.string().min(1).max(200),
  })
  .strict();
const ItemTagDataSchema = z
  .object({ id: ResourceShortIdSchema, name: z.string().min(1).max(100), color: z.string().min(1).max(100) })
  .strict();
const ItemAttachmentDataSchema = SpaceItemAttachmentSchema.extend({
  links: z.array(CapabilitySemanticLinkSchema).min(1).max(2),
}).strict();

export const ReactionInputSchema = z.object({ itemId: ItemIdSchema, emoji: ReactionEmojiSchema }).strict();
export const ReactionDataSchema = SpaceItemReactionsResponseSchema;

const ItemBaseDataShape = {
  id: ResourceShortIdSchema,
  spaceId: ResourceShortIdSchema,
  columnId: ResourceShortIdSchema,
  title: z.string().min(1).max(200),
  titleTruncated: z.boolean(),
  description: z.string().max(5000).nullable(),
  descriptionTruncated: z.boolean(),
  completedAt: TimestampSchema.nullable(),
  assignees: z.array(ItemAssigneeDataSchema).max(100),
  tags: z.array(ItemTagDataSchema).max(100),
  relationsTruncated: z.boolean(),
  reactions: SpaceItemReactionsResponseSchema.shape.reactions.optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
};

export const TaskDataSchema = z
  .object({
    kind: z.literal("task"),
    ...ItemBaseDataShape,
    deadline: DeadlineInputSchema.nullable(),
    deadlineAllDay: DeadlineAllDaySchema,
    estimatedDurationMinutes: EstimatedDurationMinutesSchema.nullable(),
    activeBlockerCount: z.number().int().nonnegative(),
    priority: PrioritySchema.nullable(),
    attachments: z
      .array(ItemAttachmentDataSchema)
      .max(MAX_TASK_ATTACHMENTS)
      .optional()
      .describe("Bounded attachment metadata and authenticated links included by item.read."),
  })
  .strict();

const RecurrenceDataSchema = z
  .object({
    rrule: z.string().min(1).max(2000).describe("RFC 5545 recurrence rule without the RRULE prefix."),
    dtstart: TimestampSchema.nullable().optional().describe("Optional recurrence anchor timestamp."),
    exdate: z.array(TimestampSchema).max(1000).default([]).describe("Excluded recurrence timestamps."),
  })
  .strict();

const RecurrenceUpdateSchema = RecurrenceDataSchema.extend({
  exdate: z
    .array(TimestampSchema)
    .max(1000)
    .default([])
    .describe("Excluded recurrence timestamps. Send the stored list to keep removed events; it moves along with the start of the series."),
});

export const EventDataSchema = z
  .object({
    kind: z.literal("event"),
    ...ItemBaseDataShape,
    location: z.string().max(500).nullable(),
    locationTruncated: z.boolean(),
    url: z.string().max(2000).nullable(),
    urlTruncated: z.boolean(),
    startsAt: TimestampSchema,
    endsAt: TimestampSchema,
    allDay: z.boolean(),
    recurrence: RecurrenceDataSchema.nullable(),
    recurrenceTruncated: z.boolean(),
    recurrenceExceptionsTruncated: z.boolean(),
  })
  .strict();

export const ItemDataSchema = z.discriminatedUnion("kind", [TaskDataSchema, EventDataSchema]);
const ItemContainerSchema = z.strictObject({
  ref: resourceRef("spaces.space"),
  name: z.string().min(1).max(200),
  permission: z.enum(["read", "write", "admin"]),
});
export const ItemReadDataSchema = z.discriminatedUnion("kind", [
  TaskDataSchema.extend({ container: ItemContainerSchema, view: CloudResourceReaderViewSchema.required({ container: true }) }),
  EventDataSchema.extend({ container: ItemContainerSchema, view: CloudResourceReaderViewSchema.required({ container: true }) }),
]);
const ItemListBaseDataShape = {
  id: ResourceShortIdSchema,
  ref: resourceRef("spaces.item"),
  columnName: z
    .string()
    .max(50)
    .nullable()
    .optional()
    .describe("Human-readable workflow column; columnId remains the stable action target."),
  spaceId: ResourceShortIdSchema,
  columnId: ResourceShortIdSchema,
  title: z.string().min(1).max(200),
  descriptionPreview: z.string().max(1000).nullable(),
  descriptionTruncated: z.boolean(),
  completedAt: TimestampSchema.nullable(),
  assignees: z
    .array(
      z
        .object({
          id: UuidSchema,
          kind: z.enum(["user", "service_account"]).describe("Assignee principal kind"),
          serviceAccountOwner: ServiceAccountOwnerWordSchema.optional(),
          serviceAccountKind: ServiceAccountKindSchema.optional().describe("Older field; read serviceAccountOwner"),
          displayName: z.string().min(1).max(100),
        })
        .strict(),
    )
    .max(3),
  assigneeCount: z.number().int().nonnegative().describe("Total number of assignees; assignees may contain fewer entries."),
  tags: z.array(z.object({ id: ResourceShortIdSchema, name: z.string().min(1).max(50), color: z.string().min(1).max(20) }).strict()).max(3),
  relationsTruncated: z.boolean(),
  reactions: z
    .array(SpaceItemReactionSchema.pick({ emoji: true, count: true, own: true }).strict())
    .max(MAX_ITEM_REACTION_EMOJI)
    .optional()
    .describe("Reaction counts in first-reaction order; item.read names the people. relationsTruncated marks a shortened list."),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  links: ResourceLinksSchema,
};
export const TaskListItemDataSchema = z
  .object({
    kind: z.literal("task"),
    ...ItemListBaseDataShape,
    deadline: DeadlineInputSchema.nullable(),
    deadlineAllDay: DeadlineAllDaySchema,
    overdue: z.boolean().describe("True only for an open task whose deadline is before today in the configured application timezone."),
    estimatedDurationMinutes: EstimatedDurationMinutesSchema.nullable(),
    activeBlockerCount: z.number().int().nonnegative(),
    priority: PrioritySchema.nullable(),
  })
  .strict();
export const EventListItemDataSchema = z
  .object({
    kind: z.literal("event"),
    ...ItemListBaseDataShape,
    location: z.string().max(200).nullable(),
    locationTruncated: z.boolean(),
    url: z.string().max(500).nullable(),
    urlTruncated: z.boolean(),
    startsAt: TimestampSchema,
    endsAt: TimestampSchema,
    allDay: z.boolean(),
    hasRecurrence: z.boolean(),
  })
  .strict();
export const TaskListDataSchema = z.array(TaskListItemDataSchema).max(100);
export const EventListDataSchema = z.array(EventListItemDataSchema).max(100);

const ItemListBaseShape = {
  spaceId: SpaceIdSchema,
  query: QuerySchema,
  activity: z.enum(["all", "inactive"]).default("all").describe("Inactive means open tasks without activity for 30 days."),
  deadlineFilter: DeadlineFilterSchema.default("all").describe("Deadline window in the configured application timezone."),
  status: z.enum(["active", "completed", "all"]).default("active").describe("Completion-state filter."),
  priority: z.array(PrioritySchema).max(4).optional().describe("Optional priority filter."),
  columnIds: ResourceIdListSchema.optional().describe("Optional column IDs returned by Read space."),
  tagIds: ResourceIdListSchema.optional().describe("Optional tag IDs returned by Read space."),
  assigneeIds: UserIdListSchema.optional().describe("Optional person or service account UUIDs returned by List assignable Space members."),
  assignedTo: AssignedToInputSchema,
  sort: z.enum(["column", "priority", "deadline", "created", "updated", "title"]).default("updated").describe("Stable item sort key."),
  sortDesc: z.boolean().default(true).describe("Sort descending when true."),
  ...PageInputShape,
};

export const TaskListInputSchema = z
  .object({
    ...ItemListBaseShape,
    claimed: z.boolean().optional().describe("Only tasks with an active work claim; takes precedence over activity."),
  })
  .strict();
export const EventListInputSchema = z.object(ItemListBaseShape).strict();
export const ItemReadInputSchema = z.object({ id: ItemIdSchema }).strict();
export const ItemLinkCandidateSearchInputSchema = z
  .object({
    query: z.string().trim().max(500).default("").describe("Optional item title or content search."),
    limit: z.number().int().min(1).max(100).default(50).describe("Maximum number of writable items."),
  })
  .strict();

export const SpaceAssigneeListInputSchema = z
  .object({
    spaceId: SpaceIdSchema,
    query: QuerySchema,
    limit: LimitSchema,
  })
  .strict();
export const SpaceAssigneeDataSchema = z
  .object({
    id: UuidSchema,
    kind: z.enum(["user", "service_account"]).describe("Assignee principal kind"),
    serviceAccountOwner: ServiceAccountOwnerWordSchema.optional(),
    serviceAccountKind: ServiceAccountKindSchema.optional().describe("Older field; read serviceAccountOwner"),
    displayName: z.string().min(1).max(200),
    description: z.string().max(300),
  })
  .strict();
export const SpaceAssigneeListDataSchema = z.array(SpaceAssigneeDataSchema).max(100);

const ItemRelationInputShape = {
  ...AssigneeDeltaShape,
  assigneeIds: UserIdListSchema.optional().describe(
    "Complete replacement set of person or service account UUIDs returned by List assignable Space members. Dropping the account holding an active claim is refused; release it first with task.release.",
  ),
  tagIds: ResourceIdListSchema.optional().describe("Complete replacement set of tag IDs returned by Read space."),
};

const TaskFieldsInputShape = {
  title: z.string().trim().min(1).max(200).optional().describe("Optional task title."),
  expectedTitle: z
    .string()
    .max(200)
    .optional()
    .describe("Exact previously read title; mismatch returns TITLE_CONFLICT. Required with title."),
  description: markdownInput(z.string().max(5000).nullable().optional().describe("Optional task description; null clears it.")),
  deadline: DeadlineInputSchema.nullable()
    .optional()
    .describe("Task deadline: YYYY-MM-DD (all-day) or ISO date-time (timed); null clears it."),
  estimatedDurationMinutes: EstimatedDurationMinutesSchema.nullable().optional().describe("Optional estimate in minutes; null clears it."),
  priority: PrioritySchema.nullable().optional().describe("Optional task priority; null clears it."),
};

// ---------- Templates ----------

const TemplateIdSchema = ResourceShortIdSchema.describe("Template ID returned by template.list.");
const TimeZoneInputSchema = z
  .string()
  .min(1)
  .max(100)
  .optional()
  .describe("IANA time zone of the person, such as Europe/Berlin; proposals and dates use it. The installation zone when omitted.");
const TemplateDateInputSchema = LocalDateSchema.optional().describe(
  "Local date for the new item as YYYY-MM-DD, usually one of the template's proposals; the first proposal when omitted. Do not guess a date from a vague request.",
);

export const TemplateListInputSchema = z
  .object({
    spaceId: SpaceIdSchema,
    kind: ItemTemplateKindSchema.optional().describe("Only task or only event templates."),
    timeZone: TimeZoneInputSchema,
  })
  .strict();
const TemplateSummaryDataShape = {
  id: ResourceShortIdSchema,
  spaceId: ResourceShortIdSchema,
  kind: ItemTemplateKindSchema,
  name: z.string().min(1).max(100),
  icon: SpaceItemTemplateSchema.shape.icon,
  dateRule: TemplateDateRuleSchema,
  timeOfDay: TimeOfDaySchema.nullable(),
  rule: z.string().max(200).describe("The date rule as people read it, e.g. Wed or Thu · all day."),
  proposals: z.array(LocalDateSchema).max(3).describe("Next proposed local dates in timeZone, earliest first."),
  timeZone: z.string().max(100),
};
export const TemplateListDataSchema = z.array(z.object(TemplateSummaryDataShape).strict()).max(MAX_ITEM_TEMPLATES_PER_KIND * 2);
export const TemplateReadInputSchema = z.object({ templateId: TemplateIdSchema, timeZone: TimeZoneInputSchema }).strict();
export const TemplateDataSchema = z
  .object({
    ...TemplateSummaryDataShape,
    title: z.string().max(200),
    description: z.string().max(5000).nullable(),
    priority: PrioritySchema.nullable(),
    tags: z.array(ItemTagDataSchema).max(100),
    assignees: z.array(ItemAssigneeDataSchema).max(100),
    assignCreator: z.boolean(),
    checklist: z.array(z.string().max(500)).max(MAX_TASK_CHECKLIST_ENTRIES),
    estimatedDurationMinutes: EstimatedDurationMinutesSchema.nullable(),
    location: z.string().max(500).nullable(),
    url: z.string().max(2000).nullable(),
    allDay: z.boolean(),
    durationMinutes: EstimatedDurationMinutesSchema.nullable(),
  })
  .strict();
export const TemplateCreateInputSchema = CreateItemTemplateSchema.safeExtend({
  description: markdownInput(CreateItemTemplateSchema.shape.description),
});
export const TemplateUpdateInputSchema = UpdateItemTemplateSchema.safeExtend({
  templateId: TemplateIdSchema,
  description: markdownInput(UpdateItemTemplateSchema.shape.description),
});
export const TemplateDeleteInputSchema = z.object({ templateId: TemplateIdSchema }).strict();
export const TemplateDeleteDataSchema = z.object({ templateId: ResourceShortIdSchema, deleted: z.literal(true) }).strict();

const TemplateUseInputShape = {
  templateId: ResourceShortIdSchema.optional().describe(
    "Template ID returned by template.list; its defaults fill every field you leave out, and given fields override them.",
  ),
  date: TemplateDateInputSchema,
  timeZone: TimeZoneInputSchema,
};

export const TaskCreateInputSchema = z
  .object({
    columnId: ResourceShortIdSchema.optional().describe(
      "Optional target column ID returned by Read space. When omitted, the task goes to the Space's first open column, the first one in board order that is not marked done.",
    ),
    title: z.string().trim().min(1).max(200).optional().describe("Task title; required unless the template has one."),
    description: markdownInput(z.string().max(5000).optional().describe("Optional task description.")),
    deadline: DeadlineInputSchema.optional(),
    estimatedDurationMinutes: EstimatedDurationMinutesSchema.optional().describe("Optional estimate in minutes."),
    priority: PrioritySchema.optional().describe("Optional task priority."),
    assigneeIds: UserIdListSchema.optional().describe("Optional assignee person or service account UUIDs from this Space."),
    tagIds: ResourceIdListSchema.optional().describe("Optional tag IDs from this Space."),
    references: z.array(ItemResourceReferenceInputSchema).max(10).optional().describe("Cloud resources linked to the new task."),
    ...TemplateUseInputShape,
    noDate: z.boolean().optional().describe("With templateId: create the task without the template's due date."),
  })
  .strict()
  .refine((value) => value.title !== undefined || value.templateId !== undefined, { message: "title is required", path: ["title"] })
  .refine((value) => value.templateId !== undefined || (value.date === undefined && value.timeZone === undefined && !value.noDate), {
    message: "date, timeZone, and noDate need a templateId",
    path: ["templateId"],
  })
  .refine((value) => [value.date, value.deadline, value.noDate || undefined].filter((field) => field !== undefined).length <= 1, {
    message: "Pass only one of date, deadline, or noDate",
    path: ["date"],
  });

export const TaskUpdateInputSchema = z
  .object({ itemId: ItemIdSchema, ...ItemRelationInputShape, ...TaskFieldsInputShape })
  .strict()
  .refine(validAssigneeDelta, { message: "Do not mix replacement and assignee deltas or add and remove the same assignee" })
  .refine((data) => data.title === undefined || data.expectedTitle !== undefined, {
    message: "expectedTitle is required with title",
    path: ["expectedTitle"],
  })
  .refine(({ itemId: _itemId, ...changes }) => Object.values(changes).some((value) => value !== undefined), {
    message: "At least one task field must be provided",
  });

const EventFieldsInputShape = {
  title: z.string().trim().min(1).max(200).optional().describe("Optional event title."),
  description: markdownInput(z.string().max(5000).nullable().optional().describe("Optional event description; null clears it.")),
  location: z.string().max(500).nullable().optional().describe("Optional event location; null clears it."),
  url: z.string().url().max(2000).nullable().optional().describe("Optional event URL; null clears it."),
  startsAt: TimestampSchema.optional().describe("Replacement event start; provide together with endsAt."),
  endsAt: TimestampSchema.optional().describe("Replacement event end; provide together with startsAt."),
  allDay: z.boolean().optional().describe("Whether the event uses all-day presentation."),
  recurrence: RecurrenceUpdateSchema.nullable().optional().describe("Optional recurrence series; null removes recurrence."),
  expectedRecurrence: RecurrenceUpdateSchema.nullable()
    .optional()
    .describe(
      "Previously read recurrence, null for none. Send it with recurrence, or with a new time of a series; another repetition by now returns RECURRENCE_CONFLICT.",
    ),
};

const validTimeRange = (value: { startsAt?: string; endsAt?: string }) =>
  value.startsAt === undefined || value.endsAt === undefined || new Date(value.endsAt) > new Date(value.startsAt);

export const EventCreateInputSchema = z
  .object({
    columnId: ResourceShortIdSchema.describe("Target column ID returned by Read space for the selected Space."),
    title: z.string().trim().min(1).max(200).optional().describe("Event title; required unless the template has one."),
    description: markdownInput(z.string().max(5000).optional().describe("Optional event description.")),
    location: z.string().max(500).optional().describe("Optional event location."),
    url: z.string().url().max(2000).optional().describe("Optional event URL."),
    startsAt: TimestampSchema.optional().describe("Event start timestamp; required unless a template sets the time."),
    endsAt: TimestampSchema.optional().describe("Event end timestamp after startsAt; give it together with startsAt."),
    allDay: z.boolean().optional().describe("Whether the event uses all-day presentation."),
    recurrence: RecurrenceDataSchema.optional().describe("Optional recurrence series."),
    assigneeIds: UserIdListSchema.optional().describe("Optional assignee person or service account UUIDs from this Space."),
    tagIds: ResourceIdListSchema.optional().describe("Optional tag IDs from this Space."),
    references: z.array(ItemResourceReferenceInputSchema).max(10).optional().describe("Cloud resources linked to the new event."),
    ...TemplateUseInputShape,
  })
  .strict()
  .refine(validTimeRange, { message: "End time must be after start time", path: ["endsAt"] })
  .refine((value) => value.title !== undefined || value.templateId !== undefined, { message: "title is required", path: ["title"] })
  .refine((value) => (value.startsAt === undefined) === (value.endsAt === undefined), {
    message: "startsAt and endsAt go together",
    path: ["endsAt"],
  })
  .refine((value) => value.startsAt !== undefined || value.templateId !== undefined, {
    message: "startsAt and endsAt are required",
    path: ["startsAt"],
  })
  .refine((value) => value.templateId !== undefined || (value.date === undefined && value.timeZone === undefined), {
    message: "date and timeZone need a templateId",
    path: ["templateId"],
  })
  .refine((value) => value.date === undefined || value.startsAt === undefined, {
    message: "Pass either date or startsAt and endsAt",
    path: ["date"],
  });

export const EventUpdateInputSchema = z
  .object({ itemId: ItemIdSchema, ...ItemRelationInputShape, ...EventFieldsInputShape })
  .strict()
  .refine(validAssigneeDelta, { message: "Do not mix replacement and assignee deltas or add and remove the same assignee" })
  .refine(({ itemId: _itemId, ...changes }) => Object.values(changes).some((value) => value !== undefined), {
    message: "At least one event field must be provided",
  })
  .refine((value) => (value.startsAt === undefined) === (value.endsAt === undefined), {
    message: "startsAt and endsAt must be updated together",
    path: ["endsAt"],
  })
  .refine(validTimeRange, { message: "End time must be after start time", path: ["endsAt"] });

export const TaskProgressInputSchema = ProgressTaskSchema.extend({
  itemId: ItemIdSchema,
  content: markdownInput(ProgressTaskSchema.shape.content),
});
export const TaskSetCompletedInputSchema = CompletionInputSchema.safeExtend({
  itemId: ItemIdSchema,
  result: markdownInput(CompletionInputSchema.shape.result),
}).strict();
export const ItemDeleteInputSchema = z
  .object({
    itemId: ItemIdSchema,
    occurrence: z
      .object({
        recurrenceId: TimestampSchema.describe("recurrenceId of the event as spaces.event.agenda returns it."),
        scope: z.enum(["this", "following"]).describe("this deletes only that event; following deletes it and all later ones."),
        expectedRecurrence: RecurrenceDataSchema.extend({
          exdate: z.array(TimestampSchema).max(1000).optional().describe("Excluded recurrence timestamps, as read."),
        })
          .optional()
          .describe(
            "Recurrence of the series, unchanged as spaces.event.agenda returned it with the event, or as spaces.item.read returns it for the series. If the series repeats in another way or starts at another time by now, also when it only moved, nothing is deleted: RECURRENCE_CONFLICT. Then read the events again and review.",
          ),
      })
      .strict()
      .optional()
      .describe("Events of a repeating series to delete. Omit for a task, a single event, or the whole series."),
  })
  .strict();
export const ItemDeleteDataSchema = z.object({ itemId: ResourceShortIdSchema, deleted: z.literal(true) }).strict();

export const CommentDataSchema = z
  .object({
    id: ResourceShortIdSchema,
    itemId: ResourceShortIdSchema,
    recurrenceId: TimestampSchema.nullable(),
    userId: UuidSchema.nullable(),
    userName: NullableTextSchema,
    content: z.string().min(1).max(5000),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
    canEdit: z.boolean(),
    canDelete: z.boolean(),
  })
  .strict();

export const CommentListInputSchema = z
  .object({
    itemId: ItemIdSchema,
    recurrenceId: TimestampSchema.optional().describe("Optional recurring occurrence timestamp; omit for the item or whole series."),
    query: QuerySchema,
    ...PageInputShape,
  })
  .strict();

export const CommentListItemDataSchema = CommentDataSchema.omit({ content: true }).extend({
  ref: resourceRef("spaces.comment"),
  content: z.string().min(1).max(1000),
  contentTruncated: z.boolean(),
});
export const CommentListDataSchema = z.array(CommentListItemDataSchema).max(100);
export const CommentReadInputSchema = z
  .object({ id: ResourceShortIdSchema.describe("Comment ID returned by List comments or a spaces.comment ref.") })
  .strict();
export const CommentCreateInputSchema = z
  .object({
    itemId: ItemIdSchema,
    recurrenceId: TimestampSchema.optional().describe("Optional recurring occurrence timestamp."),
    content: markdownInput(z.string().trim().min(1).max(5000).describe("Comment content.")),
  })
  .strict();
export const CommentUpdateInputSchema = z
  .object({
    commentId: ResourceShortIdSchema.describe("Stable public ID of your own comment."),
    content: markdownInput(z.string().trim().min(1).max(5000).describe("Replacement comment content.")),
  })
  .strict();
export const CommentDeleteInputSchema = z
  .object({ commentId: ResourceShortIdSchema.describe("Stable public ID of your own recent comment.") })
  .strict();

export const CalendarInvitationPreviewCapabilityInputSchema = z
  .object({
    mailboxId: ResourceShortIdSchema.describe("Source Mail mailbox ID."),
    messageId: ResourceShortIdSchema.describe("Source Mail message ID."),
    calendar: z
      .string()
      .min(1)
      .max(96 * 1024)
      .describe("Raw iCalendar invitation content, limited to 96 KiB."),
  })
  .strict();
export const CalendarInvitationPreviewCapabilityDataSchema = CalendarInvitationPreviewSchema;
export const CalendarInvitationResponsePrepareInputSchema = CalendarInvitationPreviewCapabilityInputSchema.extend({
  attendee: CalendarAddressSchema.describe("Mailbox identity responding to the invitation."),
  participationStatus: CalendarParticipationStatusSchema.describe("Invitation response to prepare."),
}).strict();
export const CalendarInvitationResponsePrepareDataSchema = CalendarInvitationResponseSchema;
export const CalendarInvitationImportCapabilityInputSchema = CalendarInvitationPreviewCapabilityInputSchema.extend({
  conversation: ItemResourceReferenceInputSchema.describe("Source Mail conversation linked to the imported event."),
}).strict();
export const CalendarInvitationImportCapabilityDataSchema = CalendarInvitationImportResultSchema;
export const CalendarInvitationResponseCommitCapabilityInputSchema = z
  .object({
    mailboxId: ResourceShortIdSchema.describe("Source Mail mailbox ID."),
    messageId: ResourceShortIdSchema.describe("Source Mail message ID."),
    participationStatus: CalendarParticipationStatusSchema.describe("Response saved in Spaces."),
    draftId: ResourceShortIdSchema.describe("Mail draft ID created from the prepared response."),
  })
  .strict();
export const CalendarInvitationResponseCommitCapabilityDataSchema = CalendarInvitationResponseStateSchema;
export const CalendarDestinationListInputSchema = z.object({ cursor: CursorSchema, limit: LimitSchema.default(100) }).strict();
export const CalendarDestinationListDataSchema = z
  .array(SpacesMailDestinationSchema.extend({ ref: resourceRef("spaces.space"), links: ResourceLinksSchema }).strict())
  .max(500);
export const EventInvitationPrepareInputSchema = z
  .object({
    itemId: ResourceShortIdSchema.describe("Writable event item ID."),
    mailboxId: ResourceShortIdSchema.describe("Mail mailbox owning the target draft."),
    draftId: ResourceShortIdSchema.describe("Existing Mail draft that will receive the invitation."),
    senderIdentityId: ResourceShortIdSchema.describe("Verified Mail sender identity used as organizer."),
    organizer: CalendarAddressSchema.describe("Organizer derived from the verified Mail sender identity."),
    attendees: z.array(CalendarAddressSchema).min(1).max(200).describe("Visible To and Cc recipients derived from the current Mail draft."),
  })
  .strict();
export const EventInvitationPrepareDataSchema = z
  .object({
    deliveryId: UuidSchema,
    itemId: ResourceShortIdSchema,
    mailboxId: ResourceShortIdSchema,
    draftId: ResourceShortIdSchema,
    sequence: z.number().int().nonnegative(),
    filename: z.string().min(1).max(255),
    contentType: z.string().min(1).max(255),
    calendar: z.string().min(1).max(MAX_PREPARED_EVENT_INVITATION_CALENDAR_LENGTH),
  })
  .strict();
export const EventInvitationCommitInputSchema = z
  .object({ deliveryId: UuidSchema.describe("Prepared invitation delivery UUID.") })
  .strict();
export const EventInvitationCommitDataSchema = z
  .object({ deliveryId: UuidSchema, itemId: ResourceShortIdSchema, draftId: ResourceShortIdSchema, state: z.literal("drafted") })
  .strict();
export const CommentDeleteDataSchema = z.object({ commentId: ResourceShortIdSchema, deleted: z.literal(true) }).strict();

export const ActivityInputSchema = DiscussionActivityInputSchema.extend({
  container: DiscussionActivityInputSchema.shape.container.optional(),
  timeZone: DiscussionActivityInputSchema.shape.timeZone.refine((zone) => {
    if (!zone) return true;
    try {
      new Intl.DateTimeFormat("en", { timeZone: zone });
      return true;
    } catch {
      return false;
    }
  }, "Expected an IANA time zone"),
  space: ResourceShortIdSchema.optional().describe("Published alias for container; use either field, or the same ID in both."),
})
  .refine((input) => Boolean(input.container ?? input.space), "A container is required")
  .refine((input) => !input.container || !input.space || input.container === input.space, "Container aliases must agree");
export const ActivityDataSchema = z
  .array(
    ResourceActivityEventSchema.extend({
      title: z.string().max(500).nullable(),
      ref: resourceRef("spaces.item")
        .extend({ id: ResourceShortIdSchema.min(6).max(6) })
        .nullable(),
    }),
  )
  .max(100);
