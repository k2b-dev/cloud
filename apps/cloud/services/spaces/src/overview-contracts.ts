import { z } from "zod";
import { DeadlineAllDaySchema, DeadlineInputSchema, ResourceShortIdSchema } from "./contracts";

export const OverviewViewSchema = z.enum(["mine", "today", "upcoming"]);
const OverviewWorkItemSchema = z.object({
  shortId: ResourceShortIdSchema,
  spaceShortId: ResourceShortIdSchema,
  spaceName: z.string(),
  spaceColor: z.string().nullable(),
  title: z.string(),
  priority: z.enum(["low", "medium", "high", "urgent"]).nullable(),
  startsAt: z.string().nullable(),
  allDay: z.boolean().optional(),
  endsAt: z.string().nullable(),
  deadline: DeadlineInputSchema.nullable(),
  deadlineAllDay: DeadlineAllDaySchema,
  canWrite: z.boolean().describe("The reader may change the item, such as check it off"),
  status: z.string().optional().describe("The name of the item's status (its column)"),
  assigned: z
    .array(z.object({ id: z.string(), name: z.string(), avatarHash: z.string().nullable() }))
    .optional()
    .describe("The first three people assigned, by name"),
  assignedCount: z.number().int().min(0).optional().describe("How many people are assigned; the stack shows +n for the rest"),
  claimed: z
    .object({ id: z.string(), by: z.string().optional() })
    .optional()
    .describe("The claim the row saw: its id to send with a completion, and the holder's name when it is someone else"),
  place: z.string().optional().describe("Where an event takes place"),
  tagNames: z.array(z.string()).optional().describe("The item's first two tags, by name"),
});
export const OverviewWorkSchema = z.object({
  view: OverviewViewSchema,
  items: z.array(OverviewWorkItemSchema),
  nextOffset: z
    .number()
    .int()
    .min(0)
    .nullable()
    .describe("Pass it as `offset` for the view's next page; null when the items hold every row the view's count counts"),
  /** What the web overview groups by; only when the caller asks for the day. */
  day: z
    .object({
      at: z.string().describe("The moment the day was read (ISO): its groups (overdue, today, this week) count from it"),
      overdue: z.number().describe("Open tasks assigned to the reader whose due day has passed"),
    })
    .optional(),
  counts: z.object({ mine: z.number(), today: z.number(), upcoming: z.number() }),
});
/** What the sidebar shows before a search, read again after a change so its counts follow it. */
export const OverviewSidebarSchema = z.object({
  spaces: z
    .array(z.object({ id: ResourceShortIdSchema, name: z.string(), color: z.string(), openItemCount: z.number().int().min(0) }))
    .describe("The pinned, the recent and the open Space, and the first 20 by name, each with its open tasks"),
  unlistedSpaceCount: z.number().int().min(0).describe("The Spaces you reach that the list leaves out"),
  myWorkCount: z.number().int().min(0).describe("What My work lists: your open tasks and your events that have not ended"),
});
export type OverviewView = z.infer<typeof OverviewViewSchema>;
export type OverviewWork = z.infer<typeof OverviewWorkSchema>;

/**
 * How many entries My work's Activity shows at first and loads with each "Show more": what the approved frame shows
 * (mockup v6, frame "home": seven, then "Show more"). The server's first picture and the browser's next pages use it.
 */
export const MY_WORK_ACTIVITY_PAGE = 7;

/**
 * Every kind of entry the activity of a Space records. `activity.record` takes no other, and each has a sentence of its
 * own in the overview, so a new kind cannot reach a person as its raw key. Stored entries of older kinds may still exist.
 */
export const SPACE_ACTIVITY_ACTIONS = [
  "space.created",
  "space.updated",
  "task.created",
  "task.updated",
  "task.completed",
  "task.reopened",
  "task.deleted",
  "task.claimed",
  "task.released",
  "task.taken_over",
  "task.progress",
  "event.created",
  "event.updated",
  "event.completed",
  "event.reopened",
  "event.deleted",
  "item.moved",
  "item.assignees.updated",
  "item.tags.updated",
  "comment.created",
  "comment.updated",
  "comment.deleted",
  "checklist.created",
  "checklist.updated",
  "checklist.completed",
  "checklist.reopened",
  "checklist.deleted",
  "attachment.added",
  "attachment.deleted",
] as const;
export type SpaceActivityAction = (typeof SPACE_ACTIVITY_ACTIONS)[number];
