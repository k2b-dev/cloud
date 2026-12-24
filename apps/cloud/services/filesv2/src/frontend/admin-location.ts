import { z } from "zod";
import type { ActivityBasesPage, ActivityPage } from "../activity-contracts";
import { type AdminBrowseResult, AdminQuerySchema, type AdminResult, type ArchivePage, type SharePage } from "../contracts";
import type { AdminActivityBase, AdminActivityFilters } from "./admin-history";

/**
 * The address of the Files administration. Five views in the admin bar: storages (`directories`, with the tabs
 * people, groups, machines and archive), shares, activity, templates and settings. The overview of earlier versions is
 * the head of the storages now: `?view=overview` opens them, with every other parameter kept.
 */
export const AdminLocationSchema = AdminQuerySchema.extend({
  view: z
    .enum(["overview", "directories", "machines", "archive", "settings", "shares", "activity", "templates"])
    .default("directories")
    .transform((view) => (view === "overview" ? "directories" : view)),
  name: z.string().max(255).optional(),
  archiveId: z.string().uuid().optional(),
  path: z.string().max(4096).default(""),
  /** Directory name/backend (a name may have 255 characters), machine storage or share. */
  open: z
    .string()
    .max(255 + "/filegate".length)
    .optional(),
  /** A column beside the storages: the personal directories still to be made. */
  pane: z.enum(["homes"]).optional(),
  /** The second tab of the shares: uploads whose outcome is unknown. */
  tab: z.enum(["uploads"]).optional(),
});
export type AdminLocation = z.infer<typeof AdminLocationSchema>;
export type AdminView = AdminLocation["view"];
export type AdminSnapshot = {
  source: string;
  result: AdminResult;
  archives: ArchivePage | null;
  browse: AdminBrowseResult | null;
  shares?: SharePage;
  uploads?: {
    items: { id: string; shareId: string | null; path: string; size: number; state: string; error: string | null; updatedAt: string }[];
    next: string | null;
  };
  /** Instant the history view was loaded; its dates and ranges count from it on server and client alike. */
  now?: string;
  /** First bounded metadata page, with the same shape on SSR and the client. */
  activityBases?: ActivityBasesPage | null;
  /** Exact metadata for the initial history page and selection, including bindings outside the first page. */
  activityBaseLabels?: AdminActivityBase[] | null;
  /** Authorized first history page for these filters; null preserves a failed server read until retry. */
  activity?: { filters: AdminActivityFilters; page: ActivityPage } | null;
};
export function adminHref(location: AdminLocation, patch: Partial<AdminLocation> = {}) {
  const next = { ...location, ...patch };
  const search = new URLSearchParams();
  for (const key of ["view", "area", "kind", "after", "q", "status", "name", "archiveId", "path", "open", "pane", "tab"] as const) {
    const value = next[key];
    // the defaults stay out of the address, so the admin bar's entries match it
    if (
      !value ||
      (key === "view" && value === "directories") ||
      (key === "area" && value === "cloud") ||
      (key === "kind" && value === "users")
    )
      continue;
    search.set(key, value);
  }
  const query = search.toString();
  return `/admin/filesv2${query ? `?${query}` : ""}`;
}
export function parseAdminLocation(source: string) {
  return AdminLocationSchema.parse(Object.fromEntries(new URL(source, "https://files.invalid").searchParams));
}
