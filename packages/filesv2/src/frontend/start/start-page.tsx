import { startOfDay } from "@k2b/stdlib";
import type { ActivityEntry, ActivitySide } from "../../activity-contracts";
import type { requestCall } from "../../files-call";
import { filesService } from "../../service";
import { FAVORITES_ROW, type FilesStartProps, type StartNews } from "./FilesStart.island";

/** At most this many changes of others stand beside "Zuletzt"; Activity holds the rest. */
const NEWS_LIMIT = 8;

const fullSide = (entry: ActivityEntry): Extract<ActivitySide, { visibility: "full" }> | null =>
  entry.after.visibility === "full" ? entry.after : entry.before.visibility === "full" ? entry.before : null;

/** A change of someone else as the start page says it: who, what, the thing, and where it is now if still reachable. */
export function toNews(entry: ActivityEntry): StartNews | null {
  const side = fullSide(entry);
  const named =
    side ?? (entry.after.visibility === "disappearance" ? entry.after : entry.before.visibility === "disappearance" ? entry.before : null);
  if (!named) return null;
  const reachable = side?.source === "current" && side.baseId && typeof side.relativePath === "string" && entry.action !== "item.trash";
  return {
    id: entry.id,
    actor: { kind: entry.actor.kind, name: entry.actor.name },
    action: entry.action,
    name: named.name,
    directory: side?.directory ?? named.directory === true,
    target: reachable ? { baseId: side.baseId!, path: side.relativePath! } : null,
    time: entry.time,
  };
}

/**
 * What the start page shows, or null when this person has no storage (the old page then says so). Each part fails
 * alone: the favorites and the opened files become empty, the changes of others say they could not be read.
 */
export async function loadStart(
  call: ReturnType<typeof requestCall>,
  options: { timeZone: string; self: string | null; allFavorites: boolean },
): Promise<FilesStartProps | null> {
  const bases = await filesService.bases(call);
  if (bases.items.length === 0) return null;
  const now = new Date().toISOString();
  const since = startOfDay(new Date(Date.parse(now) - 86_400_000), { timeZone: options.timeZone }).toISOString();
  const [favorites, recent, news] = await Promise.all([
    filesService.favorites(call, options.allFavorites ? {} : { limit: FAVORITES_ROW + 1 }).catch(() => []),
    filesService.recent(call).catch(() => null),
    filesService
      .activity(call, { actor: "all", from: since })
      .then((page) =>
        page.items
          .filter((entry) => !(entry.actor.kind === "user" && entry.actor.userId === options.self) && entry.state === "done")
          .flatMap((entry) => toNews(entry) ?? [])
          .slice(0, NEWS_LIMIT),
      )
      .catch(() => null),
  ]);
  return { bases: bases.items, favorites, allFavorites: options.allFavorites, recent, news, now, timeZone: options.timeZone };
}
