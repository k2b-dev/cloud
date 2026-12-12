import type { requestCall } from "../../files-call";
import { filesService } from "../../service";
import { FAVORITES_ROW, type FilesStartProps } from "./start-model";
import { NEWS_LIMIT, recentRows, startOfYesterday, toNewsList } from "./start-rows";

type StartService = Pick<typeof filesService, "bases" | "startMarks" | "activity" | "activeShareCount">;

/**
 * What the start page shows, or null when this person has no storage (the old page then says so). Each part fails
 * alone: the favorites and recent rows report a failed read, the changes of others say so too, a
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
    self: options.self,
    favorites: marks?.favorites ?? null,
    favoriteCount: marks ? marks.favoriteCount : null,
    allFavorites: options.allFavorites,
    recent: marks ? recentRows(marks.recent, own, bases.items) : null,
    news,
    shareCount: shares,
    now: options.now,
    timeZone: options.timeZone,
  };
}
