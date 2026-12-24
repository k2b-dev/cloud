import type { ActivityEntry, ActivitySide } from "../../activity-contracts";
import type { BaseSummary, FileEntry, MarkedEntry } from "../../contracts";
import { MARK_LIMITS } from "../../data/marks";
import type { requestCall } from "../../files-call";
import { filesService } from "../../service";
import { loadPlaces, type PlacesService } from "../v2/places-loader";
import { FAVORITES_ROW, type FilesStartProps, type StartRow } from "./start-model";

/** A change of one's own names what was done in the row of the thing; these are the ones a row can say. */
const OWN_DEEDS = new Set<string>([
  "file.create",
  "file.upload",
  "file.overwrite",
  "file.edit",
  "folder.create",
  "item.rename",
  "item.move",
  "item.copy",
  "item.restore",
  "version.restore",
  "share.create",
]);

type FullSide = Extract<ActivitySide, { visibility: "full" }>;
const fullSide = (entry: ActivityEntry): FullSide | null =>
  entry.after.visibility === "full" ? entry.after : entry.before.visibility === "full" ? entry.before : null;
/**
 * The side of a change that still stands where Files' addresses reach it, or null (moved away, deleted, hidden). A
 * change of one's own also counts as a snapshot that names its storage: Activity gives an administrator their own
 * changes that way. One whose place the reader found empty stays out: it was trashed or moved since, by whomever. The link
 * and the preview check access when they are used, as every Files address does.
 */
const reachableSide = (entry: ActivityEntry) => {
  const side = fullSide(entry);
  return side && !side.gone && side.publicBaseId && typeof side.relativePath === "string" && entry.action !== "item.trash"
    ? { side, baseId: side.publicBaseId, path: side.relativePath }
    : null;
};
/** The thing of a change as a file entry, enough for its link and its preview. */
const entryOf = (entry: ActivityEntry, side: FullSide, path: string): FileEntry => ({
  name: side.name,
  path,
  directory: side.directory,
  size: side.size ?? 0,
  modified: entry.time,
  // the preview's address carries a version; a change without one gets its own, so the picture is asked afresh
  revision: side.revision ?? `activity:${entry.id}`,
});
/**
 * What this person did lately, by thing: the files they opened (recent marks) and their own changes (Activity, first
 * page), the newer of both per thing, newest first. A row says what was done: "geöffnet" or "heruntergeladen" for a mark
 * (only saving a file marks it downloaded), the change's deed otherwise.
 */
export function recentRows(marks: readonly MarkedEntry[], own: readonly ActivityEntry[], bases: readonly BaseSummary[]): StartRow[] {
  const rows = new Map<string, StartRow>();
  const keep = (row: StartRow) => {
    const key = `${row.base.id}\u0000${row.entry.path}`;
    const seen = rows.get(key);
    if (!seen || seen.time < row.time) rows.set(key, row);
  };
  for (const mark of marks) keep({ base: mark.base, entry: mark.entry, what: mark.kind ?? "opened", time: mark.markedAt });
  const byId = new Map(bases.map((base) => [base.id, base]));
  for (const entry of own) {
    if (entry.state !== "done" || !OWN_DEEDS.has(entry.action)) continue;
    const reached = reachableSide(entry);
    const base = reached && byId.get(reached.baseId);
    if (!reached || !base) continue;
    keep({
      base: { id: base.id, name: base.name, kind: base.kind, area: base.area, ...(base.owner ? { owner: base.owner } : {}) },
      entry: entryOf(entry, reached.side, reached.path),
      what: entry.action,
      time: entry.time,
    });
  }
  return [...rows.values()].sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0)).slice(0, MARK_LIMITS.recent);
}

type StartService = Pick<typeof filesService, "bases" | "startMarks" | "activity"> & PlacesService;

// A failed activity read still leaves the user's own opened files available.
export async function loadStart(
  call: ReturnType<typeof requestCall>,
  options: { now: string; timeZone: string; allFavorites: boolean },
  service: StartService = filesService,
): Promise<FilesStartProps | null> {
  const bases = await service.bases(call);
  if (bases.items.length === 0) return null;
  const [marks, own, places] = await Promise.all([
    service.startMarks(call, options.allFavorites ? {} : { favoritesLimit: FAVORITES_ROW + 1 }).catch(() => null),
    // the first page of one's own changes, newest first: what a row says was done
    service
      .activity(call, { actor: "me" })
      .then((page) => page.items)
      .catch(() => null),
    loadPlaces(call, service),
  ]);
  return {
    bases: bases.items,
    issues: bases.issues,
    favorites: marks ? marks.favorites : null,
    favoriteCount: marks ? marks.favoriteCount : null,
    allFavorites: options.allFavorites,
    recent: marks ? recentRows(marks.recent, own ?? [], bases.items) : null,
    changesFailed: own === null,
    ...places,
    now: options.now,
    timeZone: options.timeZone,
  };
}
