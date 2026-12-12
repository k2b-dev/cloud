/**
 * Space Settings Store
 *
 * Manages user preferences for spaces stored in cookies.
 * These are personal defaults that can be overridden via query params.
 */

import { cookies } from "@k2b/stdlib/browser";
import type { Priority } from "@/contracts";
import { MAX_FOLDED_KANBAN_COLUMNS, SpaceCalendarViewSchema, type SpaceUserSettings, type ViewType } from "@/settings-context";

export type { SpaceUserSettings, ViewType } from "@/settings-context";

/** Cookie name for space settings */
const COOKIE_NAME = "settings-app-spaces";

/** Cookie name for global widget settings (applies across all spaces) */
const WIDGET_SETTINGS_COOKIE = "settings-widgets";

/** Wrapper that holds per-space settings + global last-opened id */
export type AllSpacesSettings = {
  lastSpaceId: string | null;
  pinnedSpaceIds: string[];
  /** The Spaces opened last, newest first: they lead the sidebar's unpinned Spaces. */
  recentSpaceIds: string[];
  spaces: Record<string, SpaceUserSettings>;
};

/** As many recent Spaces as the sidebar shows before a search; more would never show. */
export const MAX_RECENT_SPACES = 20;

/** Default settings for a single space */
export const DEFAULT_SPACE_SETTINGS: SpaceUserSettings = {
  view: "list",
  hideSettings: false,
};

/** Check if a string is a valid view type */
export const isValidView = (view: string | undefined): view is ViewType =>
  view === "list" || view === "table" || view === "kanban" || view === "calendar";

const DEFAULT_ALL: AllSpacesSettings = {
  lastSpaceId: null,
  pinnedSpaceIds: [],
  recentSpaceIds: [],
  spaces: {},
};

/** Keeps only well-formed short IDs, each once; the cookie is user-controlled input. */
const normalizeSpaceIds = (value: unknown, limit: number): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((id): id is string => typeof id === "string" && /^[0-9A-Za-z]{6}$/.test(id)))].slice(0, limit)
    : [];
const normalizePinnedSpaceIds = (value: unknown) => normalizeSpaceIds(value, 200);

/** Keeps only well-formed board column keys; the cookie is user-controlled input. */
const normalizeFoldedColumns = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((key): key is string => typeof key === "string" && /^[a-z]+:[0-9A-Za-z_-]{1,48}$/.test(key)))].slice(
        0,
        MAX_FOLDED_KANBAN_COLUMNS,
      )
    : [];

/**
 * A folded list, even an empty one, is the person's choice; without one the board folds its done columns by default
 * (spaces-v2-mockup v6), so an empty list stays.
 */
const withDefaults = (stored: Partial<SpaceUserSettings> | undefined): SpaceUserSettings => {
  const { foldedColumns, view, calendarView, ...settings } = { ...DEFAULT_SPACE_SETTINGS, ...(stored ?? {}) };
  // The cookie is user-controlled input: a view it does not know opens the default, and an unknown calendar view the month.
  const known = {
    ...settings,
    view: isValidView(view) ? view : DEFAULT_SPACE_SETTINGS.view,
    ...(SpaceCalendarViewSchema.safeParse(calendarView).success ? { calendarView } : {}),
  };
  return Array.isArray(foldedColumns) ? { ...known, foldedColumns: normalizeFoldedColumns(foldedColumns) } : known;
};

/** Migrate old flat Record format to new wrapper format */
const migrateSettings = (raw: unknown): AllSpacesSettings => {
  if (!raw || typeof raw !== "object") return DEFAULT_ALL;
  const obj = raw as Record<string, unknown>;
  // New format has "spaces" key
  if ("spaces" in obj) {
    const parsed = obj as Partial<AllSpacesSettings>;
    return {
      ...DEFAULT_ALL,
      ...parsed,
      pinnedSpaceIds: normalizePinnedSpaceIds(parsed.pinnedSpaceIds),
      recentSpaceIds: normalizeSpaceIds(parsed.recentSpaceIds, MAX_RECENT_SPACES),
    };
  }
  // Old format: flat Record<string, SpaceUserSettings> — migrate
  return {
    lastSpaceId: null,
    pinnedSpaceIds: [],
    recentSpaceIds: [],
    spaces: obj as Record<string, SpaceUserSettings>,
  };
};

/**
 * Browsers ignore a cookie write whose name and value exceed about 4096 bytes, and then every setting
 * here stops saving without an error. The margin covers browsers that count a little more.
 */
const SETTINGS_COOKIE_VALUE_BUDGET = 4000;

const isDefaultSpaceSettings = (settings: SpaceUserSettings) =>
  settings.view === DEFAULT_SPACE_SETTINGS.view &&
  settings.hideSettings === DEFAULT_SPACE_SETTINGS.hideSettings &&
  settings.calendarView === undefined &&
  settings.foldedColumns === undefined;

/**
 * Keeps the cookie within its budget: Spaces at their defaults carry no entry, and when it is still
 * too large, the Spaces written longest ago lose theirs first. Entries are kept in write order.
 */
export const fitSettingsCookie = (settings: AllSpacesSettings): AllSpacesSettings => {
  const entries = Object.entries(settings.spaces).filter(([, space]) => !isDefaultSpaceSettings(withDefaults(space)));
  const size = (spaces: [string, SpaceUserSettings][]) =>
    encodeURIComponent(JSON.stringify({ ...settings, spaces: Object.fromEntries(spaces) })).length;
  while (entries.length > 0 && size(entries) > SETTINGS_COOKIE_VALUE_BUDGET) entries.shift();
  return { ...settings, spaces: Object.fromEntries(entries) };
};

/** Read all settings from cookie (client-side) */
export const readAllSettings = (): AllSpacesSettings => migrateSettings(cookies.readJsonCookie(COOKIE_NAME, DEFAULT_ALL));

/** Write all settings to cookie (1 year expiry) */
export const writeAllSettings = (settings: AllSpacesSettings) => cookies.writeJsonCookie(COOKIE_NAME, fitSettingsCookie(settings));

/** Read settings for a specific space (client-side) */
export const readSpaceSettings = (spaceId: string): SpaceUserSettings => withDefaults(readAllSettings().spaces[spaceId]);

/** Write settings for a specific space (client-side); the Space moves to the newest end of the cookie. */
export const writeSpaceSettings = (spaceId: string, settings: Partial<SpaceUserSettings>) => {
  const all = readAllSettings();
  const { [spaceId]: previous, ...others } = all.spaces;
  writeAllSettings({ ...all, spaces: { ...others, [spaceId]: withDefaults({ ...previous, ...settings }) } });
};

/** Set the last opened space id (client-side); it also leads the recent Spaces. */
export const setLastSpaceId = (id: string) => {
  const all = readAllSettings();
  const recentSpaceIds = normalizeSpaceIds([id, ...all.recentSpaceIds], MAX_RECENT_SPACES);
  writeAllSettings({ ...all, lastSpaceId: id, recentSpaceIds });
};

export const setPinnedSpaceIds = (ids: string[]) => {
  writeAllSettings({ ...readAllSettings(), pinnedSpaceIds: normalizePinnedSpaceIds(ids) });
};

/** Parse raw cookie into AllSpacesSettings (server-side helper) */
const parseCookie = (cookieHeader: string | undefined): AllSpacesSettings => {
  if (!cookieHeader) return DEFAULT_ALL;
  try {
    const match = cookieHeader.match(new RegExp(`${COOKIE_NAME}=([^;]+)`));
    if (match) {
      return migrateSettings(JSON.parse(decodeURIComponent(match[1]!)));
    }
  } catch {
    // Ignore parse errors
  }
  return DEFAULT_ALL;
};

/** Parse settings for a specific space from cookie string (for server-side use) */
export const parseSpaceSettings = (cookieHeader: string | undefined, spaceId: string): SpaceUserSettings => {
  return withDefaults(parseCookie(cookieHeader).spaces[spaceId]);
};

/** Parse the last opened space id from cookie string (for server-side use) */
export const parseLastSpaceId = (cookieHeader: string | undefined): string | null => parseCookie(cookieHeader).lastSpaceId;

export const parsePinnedSpaceIds = (cookieHeader: string | undefined): string[] => parseCookie(cookieHeader).pinnedSpaceIds;

export const parseRecentSpaceIds = (cookieHeader: string | undefined): string[] => parseCookie(cookieHeader).recentSpaceIds;

// =============================================================================
// Global Widget Settings (applies across all spaces)
// =============================================================================

/** Days ahead options for events widget */
export type EventsDaysAhead = 1 | 3 | 7 | 14;

/** Global widget settings */
export type WidgetSettings = {
  /** Events widget: days to look ahead */
  eventsDaysAhead: EventsDaysAhead;
  /** Tasks widget: minimum priority to show (null = all) */
  tasksMinPriority: Priority | null;
};

/** Default widget settings */
export const DEFAULT_WIDGET_SETTINGS: WidgetSettings = {
  eventsDaysAhead: 7,
  tasksMinPriority: null,
};

/** Check if a value is a valid EventsDaysAhead */
export const isValidEventsDaysAhead = (value: number): value is EventsDaysAhead =>
  value === 1 || value === 3 || value === 7 || value === 14;

/** Check if a value is a valid Priority */
export const isValidPriority = (value: string | null): value is Priority | null =>
  value === null || value === "urgent" || value === "high" || value === "medium" || value === "low";

/** Read widget settings from cookie (client-side) */
export const readWidgetSettings = (): WidgetSettings => {
  const parsed = cookies.readJsonCookie(WIDGET_SETTINGS_COOKIE, DEFAULT_WIDGET_SETTINGS);
  return {
    eventsDaysAhead: isValidEventsDaysAhead(parsed.eventsDaysAhead) ? parsed.eventsDaysAhead : DEFAULT_WIDGET_SETTINGS.eventsDaysAhead,
    tasksMinPriority: isValidPriority(parsed.tasksMinPriority) ? parsed.tasksMinPriority : DEFAULT_WIDGET_SETTINGS.tasksMinPriority,
  };
};

/** Write widget settings to cookie (1 year expiry) */
export const writeWidgetSettings = (settings: Partial<WidgetSettings>) => {
  const current = readWidgetSettings();
  const updated = { ...current, ...settings };
  cookies.writeJsonCookie(WIDGET_SETTINGS_COOKIE, updated);
};

/** Parse widget settings from cookie string (for server-side use) */
export const parseWidgetSettings = (cookieHeader: string | undefined): WidgetSettings => {
  if (!cookieHeader) return DEFAULT_WIDGET_SETTINGS;
  try {
    const match = cookieHeader.match(new RegExp(`${WIDGET_SETTINGS_COOKIE}=([^;]+)`));
    if (match) {
      const parsed = JSON.parse(decodeURIComponent(match[1]!));
      return {
        eventsDaysAhead: isValidEventsDaysAhead(parsed.eventsDaysAhead) ? parsed.eventsDaysAhead : DEFAULT_WIDGET_SETTINGS.eventsDaysAhead,
        tasksMinPriority: isValidPriority(parsed.tasksMinPriority) ? parsed.tasksMinPriority : DEFAULT_WIDGET_SETTINGS.tasksMinPriority,
      };
    }
  } catch {
    // Ignore parse errors
  }
  return DEFAULT_WIDGET_SETTINGS;
};
