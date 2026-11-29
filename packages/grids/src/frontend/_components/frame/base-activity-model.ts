import type { BaseActivity } from "../../../service/base-activity";

/** A record that changed last, as the base home shows it: public ids, the person with the address of their picture. */
export type HomeRecentChange = {
  tableId: string;
  recordShortId: string;
  title: string | null;
  updatedAt: string;
  person: { name: string; image?: string } | null;
};

/** The activity of a base for its home, with public table ids only. */
export type HomeActivity = {
  total: number;
  /** New records per day, oldest first, today last. */
  points: number[];
  /** Per public table id: live records and, for the first tables, new ones per day. */
  tables: Record<string, { total: number; points: number[] | null }>;
  pendingFinalizations: number;
  failedRuns24h: number;
  recent: HomeRecentChange[];
  /** Per public table id with records: who changed its newest record, and when. */
  last: Record<string, { updatedAt: string; person: HomeRecentChange["person"] }>;
  /** The base's documents, when the viewer may browse them: how many, how many since Monday, the newest and who made it. */
  documents?: {
    total: number;
    sinceMonday: number;
    last: { createdAt: string; person: HomeRecentChange["person"]; workflow: string | null } | null;
  } | null;
  /** Per public workflow id: its runs that failed in the last 24 hours, and when it last ran. */
  workflows?: Record<string, { failed24h: number; lastRunAt: string | null }>;
};

/**
 * The server's activity for the browser: internal table ids become their public ones (a table the map does not name
 * leaves), a person becomes a name and a picture address.
 */
/** A person as the home shows them: a name and the address of their picture; no name, no person. */
const personOf = (user: BaseActivity["recent"][number]["user"]): HomeRecentChange["person"] =>
  user?.name
    ? {
        name: user.name,
        ...(user.avatarHash
          ? { image: `/api/accounts/users/${encodeURIComponent(user.id)}/avatar?rev=${encodeURIComponent(user.avatarHash)}` }
          : {}),
      }
    : null;

export const toHomeActivity = (
  activity: BaseActivity,
  publicTableIds: ReadonlyMap<string, string>,
  publicWorkflowIds: ReadonlyMap<string, string> = new Map(),
): HomeActivity => ({
  documents: activity.documents
    ? {
        total: activity.documents.total,
        sinceMonday: activity.documents.sinceMonday,
        last: activity.documents.last
          ? {
              createdAt: activity.documents.last.createdAt,
              person: personOf(activity.documents.last.user),
              workflow: activity.documents.last.workflow,
            }
          : null,
      }
    : null,
  workflows: Object.fromEntries(
    Object.entries(activity.workflows).flatMap(([id, runs]) => {
      const publicId = publicWorkflowIds.get(id);
      return publicId ? [[publicId, runs]] : [];
    }),
  ),
  total: activity.total,
  points: activity.points,
  tables: Object.fromEntries(
    Object.entries(activity.tables).flatMap(([id, table]) => {
      const publicId = publicTableIds.get(id);
      return publicId ? [[publicId, table]] : [];
    }),
  ),
  pendingFinalizations: activity.pendingFinalizations,
  failedRuns24h: activity.failedRuns24h,
  recent: activity.recent.flatMap((change) => {
    const tableId = publicTableIds.get(change.tableId);
    if (!tableId) return [];
    const user = change.user;
    return [
      {
        tableId,
        recordShortId: change.recordShortId,
        title: change.title,
        updatedAt: change.updatedAt,
        person: personOf(user),
      },
    ];
  }),
  last: Object.fromEntries(
    Object.entries(activity.last).flatMap(([id, change]) => {
      const publicId = publicTableIds.get(id);
      return publicId ? [[publicId, { updatedAt: change.updatedAt, person: personOf(change.user) }]] : [];
    }),
  ),
});
