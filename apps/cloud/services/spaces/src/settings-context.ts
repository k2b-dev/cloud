import { PermissionLevelSchema, ServiceAccountCredentialSchema } from "@k2b/cloud/contracts";
import { z } from "zod";
import { AccessEntrySchema, SpaceDetailSchema, SpaceWormholeDestinationSchema, SpaceWormholeSchema } from "./contracts";

export const SpaceViewSchema = z.enum(["list", "table", "kanban", "calendar"]);
export type ViewType = z.infer<typeof SpaceViewSchema>;
/** The steps of the calendar, from little to much time, and the list beside them. */
export const SpaceCalendarViewSchema = z.enum(["day", "week", "2weeks", "3weeks", "4weeks", "month", "year", "list"]);
export type SpaceCalendarView = z.infer<typeof SpaceCalendarViewSchema>;

/** Kanban columns one person folded away, by board column key; a bounded per-browser preference. */
export const MAX_FOLDED_KANBAN_COLUMNS = 50;

export const SpaceUserSettingsSchema = z.object({
  /** The view the Space opens in: the one it was left in, or the one the settings chose since (#1177). */
  view: SpaceViewSchema,
  /** The calendar's step the Space was left in; without it the calendar opens at the month. */
  calendarView: SpaceCalendarViewSchema.optional(),
  hideSettings: z.boolean(),
  foldedColumns: z.array(z.string().max(64)).max(MAX_FOLDED_KANBAN_COLUMNS).optional(),
});
export type SpaceUserSettings = z.infer<typeof SpaceUserSettingsSchema>;

export const SpaceApiKeySchema = ServiceAccountCredentialSchema.extend({
  permission: PermissionLevelSchema,
});

export const SpaceSettingsContextSchema = z.object({
  space: SpaceDetailSchema,
  settings: SpaceUserSettingsSchema,
  permission: z.enum(["read", "write", "admin"]),
  accessEntries: z.array(AccessEntrySchema),
  apiKeys: z.array(SpaceApiKeySchema),
  wormholes: z.array(SpaceWormholeSchema),
  wormholeDestinations: z.array(SpaceWormholeDestinationSchema).nullable().optional(),
  /** Admin-only: whether a GitHub token for link previews is stored; the token itself is never returned. */
  githubTokenConfigured: z.boolean(),
  /** Admin-only (those who may delete the Space): what deleting it takes away; `null` for everyone else. */
  deletion: z.object({ open: z.number().int(), done: z.number().int(), tags: z.number().int(), templates: z.number().int() }).nullable(),
});
export type SpaceSettingsContext = z.infer<typeof SpaceSettingsContextSchema>;
