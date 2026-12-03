import { startOfDay } from "@k2b/stdlib";
import type { ActivityEntry, ActivitySide } from "../../activity-contracts";
import type { BaseSummary, FileEntry, MarkedEntry } from "../../contracts";
import { MARK_LIMITS } from "../../data/marks";
import type { requestCall } from "../../files-call";
import { filesService } from "../../service";
import { FAVORITES_ROW, type FilesStartProps, type StartNews, type StartRow } from "./start-model";

/** At most this many changes of others stand beside "Zuletzt"; Activity holds the rest. */
const NEWS_LIMIT = 8;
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
 * changes that way. The link and the preview check access when they are used, as every Files address does.
 */
const reachableSide = (entry: ActivityEntry, own = false) => {
  const side = fullSide(entry);
  return side &&
    (side.source === "current" || own) &&
    side.publicBaseId &&
    typeof side.relativePath === "string" &&
    entry.action !== "item.trash"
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
const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");
const sameActor = (a: ActivityEntry, b: ActivityEntry) =>
  a.actor.kind === b.actor.kind && a.actor.userId === b.actor.userId && a.actor.name === b.actor.name;

/**
 * A change of someone else as the start page says it: who, what, the thing, and where it is now if still reachable.
 * The link names the storage by its public id (`publicBaseId`), the one Files' addresses use, never the binding's.
 */
export function toNews(entry: ActivityEntry): StartNews | null {
  const side = fullSide(entry);
  const named =
    side ?? (entry.after.visibility === "disappearance" ? entry.after : entry.before.visibility === "disappearance" ? entry.before : null);
  if (!named) return null;
  const reached = reachableSide(entry);
  return {
    id: entry.id,
    actor: { kind: entry.actor.kind, name: entry.actor.name },
    action: entry.action,
    name: named.name,
    directory: side?.directory ?? named.directory === true,
    target: reached ? { baseId: reached.baseId, path: reached.path } : null,
    time: entry.time,
  };
}

/**
 * The changes of others as the column says them: uploads one after another by the same person into the same folder
 * are one line ("hat 6 Fotos in Fotos Baustelle hochgeladen") with the pictures of the first three; the rest one line
 * each. The entries come newest first, as Activity reads them.
 */
export function toNewsList(entries: readonly ActivityEntry[]): StartNews[] {
  const news: StartNews[] = [];
  let run: { first: ActivityEntry; baseId: string; folder: string; files: FileEntry[] } | null = null;
  const close = () => {
    if (!run) return;
    if (run.files.length === 1) news.push(toNews(run.first)!);
    else {
      const folder = run.folder;
      news.push({
        id: run.first.id,
        actor: { kind: run.first.actor.kind, name: run.first.actor.name },
        action: run.first.action,
        name: folder.split("/").at(-1) ?? "",
        directory: true,
        target: { baseId: run.baseId, path: folder },
        time: run.first.time,
        upload: { baseId: run.baseId, files: run.files },
      });
    }
    run = null;
  };
  for (const entry of entries) {
    const reached = entry.action === "file.upload" ? reachableSide(entry) : null;
    // a folder of its own: the storage's top level has no folder to name
    const folder = reached ? parentOf(reached.path) : "";
    if (reached && folder && run && run.baseId === reached.baseId && run.folder === folder && sameActor(run.first, entry)) {
      run.files.push(entryOf(entry, reached.side, reached.path));
      continue;
    }
    close();
    if (reached && folder) run = { first: entry, baseId: reached.baseId, folder, files: [entryOf(entry, reached.side, reached.path)] };
    else {
      const one = toNews(entry);
      if (one) news.push(one);
    }
  }
  close();
  return news;
}

/**
 * What this person did lately, by thing: the files they opened (recent marks) and their own changes (Activity, first
 * page), the newer of both per thing, newest first. A row says what was done: "geöffnet" for a mark, the change's deed
 * otherwise. Opening and downloading leave the same mark, so a download reads as "geöffnet".
 */
export function recentRows(marks: readonly MarkedEntry[], own: readonly ActivityEntry[], bases: readonly BaseSummary[]): StartRow[] {
  const rows = new Map<string, StartRow>();
  const keep = (row: StartRow) => {
    const key = `${row.base.id}\u0000${row.entry.path}`;
    const seen = rows.get(key);
    if (!seen || seen.time < row.time) rows.set(key, row);
  };
  for (const mark of marks) keep({ base: mark.base, entry: mark.entry, what: "opened", time: mark.markedAt });
  const byId = new Map(bases.map((base) => [base.id, base]));
  for (const entry of own) {
    if (entry.state !== "done" || !OWN_DEEDS.has(entry.action)) continue;
    const reached = reachableSide(entry, true);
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

/** The start of the calendar day before `now` in the zone, on days of 23 and 25 hours too. */
export const startOfYesterday = (now: Date, timeZone: string) =>
  startOfDay(new Date(startOfDay(now, { timeZone }).getTime() - 1), { timeZone });

type StartService = Pick<typeof filesService, "bases" | "startMarks" | "activity" | "activeShareCount">;

/**
 * What the start page shows, or null when this person has no storage (the old page then says so). Each part fails
 * alone: the favorites become empty and the rows say they could not be read, the changes of others say so too, a
 * count that cannot be read is left out, and storage areas that could not be read say so above the lists. Own changes
 * that cannot be read leave the rows of opened files.
 */
export async function loadStart(
  call: ReturnType<typeof requestCall>,
  options: { now: string; timeZone: string; self: string | null; allFavorites: boolean },
  service: StartService = filesService,
): Promise<FilesStartProps | null> {
  const bases = await service.bases(call);
  if (bases.items.length === 0) return null;
  const since = startOfYesterday(new Date(options.now), options.timeZone).toISOString();
  const [marks, own, news, shares] = await Promise.all([
    service.startMarks(call, options.allFavorites ? {} : { favoritesLimit: FAVORITES_ROW + 1 }).catch(() => null),
    // the first page of one's own changes, newest first: what a row says was done
    service
      .activity(call, { actor: "me" })
      .then((page) => page.items)
      .catch(() => []),
    // every person's changes: Activity reads them without an actor
    service
      .activity(call, { from: since })
      .then((page) =>
        toNewsList(
          page.items.filter((entry) => !(entry.actor.kind === "user" && entry.actor.userId === options.self) && entry.state === "done"),
        ).slice(0, NEWS_LIMIT),
      )
      .catch(() => null),
    service.activeShareCount(call).catch(() => null),
  ]);
  return {
    bases: bases.items,
    issues: bases.issues,
    favorites: marks?.favorites ?? [],
    favoriteCount: marks ? marks.favoriteCount : null,
    allFavorites: options.allFavorites,
    recent: marks ? recentRows(marks.recent, own, bases.items) : null,
    news,
    shareCount: shares,
    now: options.now,
    timeZone: options.timeZone,
  };
}
