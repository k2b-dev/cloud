import { startOfDay } from "@k2b/stdlib";
import type { ActivityEntry, ActivitySide } from "../../activity-contracts";
import type { requestCall } from "../../files-call";
import { filesService } from "../../service";
import { FAVORITES_ROW, type FilesStartProps, type StartNews } from "./FilesStart.island";

/** At most this many changes of others stand beside "Zuletzt"; Activity holds the rest. */
const NEWS_LIMIT = 8;

const fullSide = (entry: ActivityEntry): Extract<ActivitySide, { visibility: "full" }> | null =>
  entry.after.visibility === "full" ? entry.after : entry.before.visibility === "full" ? entry.before : null;

/**
 * A change of someone else as the start page says it: who, what, the thing, and where it is now if still reachable.
 * The link names the storage by its public id (`publicBaseId`), the one Files' addresses use, never the binding's.
 */
export function toNews(entry: ActivityEntry): StartNews | null {
  const side = fullSide(entry);
  const named =
    side ?? (entry.after.visibility === "disappearance" ? entry.after : entry.before.visibility === "disappearance" ? entry.before : null);
  if (!named) return null;
  const reachable =
    side?.source === "current" && side.publicBaseId && typeof side.relativePath === "string" && entry.action !== "item.trash";
  return {
    id: entry.id,
    actor: { kind: entry.actor.kind, name: entry.actor.name },
    action: entry.action,
    name: named.name,
    directory: side?.directory ?? named.directory === true,
    target: reachable ? { baseId: side.publicBaseId!, path: side.relativePath! } : null,
    time: entry.time,
  };
}

/** The start of the calendar day before `now` in the zone, on days of 23 and 25 hours too. */
export const startOfYesterday = (now: Date, timeZone: string) =>
  startOfDay(new Date(startOfDay(now, { timeZone }).getTime() - 1), { timeZone });

type StartService = Pick<typeof filesService, "bases" | "startMarks" | "activity">;

/**
 * What the start page shows, or null when this person has no storage (the old page then says so). Each part fails
 * alone: the favorites and the opened files become empty, the changes of others say they could not be read, and
 * storage areas that could not be read say so above the lists.
 */
export async function loadStart(
  call: ReturnType<typeof requestCall>,
  options: { now: string; timeZone: string; self: string | null; allFavorites: boolean },
  service: StartService = filesService,
): Promise<FilesStartProps | null> {
  const bases = await service.bases(call);
  if (bases.items.length === 0) return null;
  const since = startOfYesterday(new Date(options.now), options.timeZone).toISOString();
  const [marks, news] = await Promise.all([
    service.startMarks(call, options.allFavorites ? {} : { favoritesLimit: FAVORITES_ROW + 1 }).catch(() => null),
    // every person's changes: Activity reads them without an actor
    service
      .activity(call, { from: since })
      .then((page) =>
        page.items
          .filter((entry) => !(entry.actor.kind === "user" && entry.actor.userId === options.self) && entry.state === "done")
          .flatMap((entry) => toNews(entry) ?? [])
          .slice(0, NEWS_LIMIT),
      )
      .catch(() => null),
  ]);
  return {
    bases: bases.items,
    issues: bases.issues,
    favorites: marks?.favorites ?? [],
    allFavorites: options.allFavorites,
    recent: marks ? marks.recent : null,
    news,
    now: options.now,
    timeZone: options.timeZone,
  };
}
