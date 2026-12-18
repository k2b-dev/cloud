import type { FileEntry } from "../../contracts";
import type { requestCall } from "../../files-call";
import { filesService } from "../../service";
import { ACCESS_DAYS, CONTENT_SHOWN, type FilesSharesProps, type SharesTab } from "./shares-model";

type SharesService = Pick<typeof filesService, "bases" | "listShares" | "ownShare" | "activeShareCount" | "shareAccess" | "entry">;

/** A UTC calendar date, `YYYY-MM-DD`, as the access counts take it. */
const utcDate = (at: Date) => at.toISOString().slice(0, 10);

/**
 * The person's links and upload inboxes as the v2 page shows them: the first page (newest first), the open link from
 * the address with its accesses of the last 30 days, and the count of active links beside "Freigaben". null when the
 * person has no storage (the old page then says why). Each part fails alone.
 */
export async function loadShares(
  call: ReturnType<typeof requestCall>,
  options: { tab: SharesTab; open: string | null; q: string; now: string; timeZone: string },
  service: SharesService = filesService,
): Promise<FilesSharesProps | null> {
  const bases = await service.bases(call);
  if (bases.items.length === 0) return null;
  const [page, shareCount] = await Promise.all([
    service.listShares(call).catch(() => null),
    service.activeShareCount(call).catch(() => null),
  ]);
  const open = options.open
    ? (page?.items.find((share) => share.id === options.open) ?? (await service.ownShare(call, options.open).catch(() => null)))
    : null;
  const now = new Date(options.now);
  // the open link's accesses and its first things as they are now, each read with the person's own rights
  const [access, entries] = open
    ? await Promise.all([
        service
          .shareAccess(call, {
            shareId: open.id,
            from: utcDate(new Date(now.getTime() - (ACCESS_DAYS - 1) * 86_400_000)),
            to: utcDate(now),
          })
          .catch(() => null),
        Promise.all(
          (open.kind === "inbox" ? [open.scope] : open.items).slice(0, CONTENT_SHOWN).map((path) =>
            service
              .entry(call, { baseId: open.base.id, path })
              .then((result) => result.entry)
              .catch(() => null),
          ),
        ),
      ])
    : [null, []];
  const openEntries: FileEntry[] = entries.flatMap((found) => (found ? [found] : []));
  return {
    bases: bases.items,
    issues: bases.issues,
    page,
    shareCount,
    tab: options.tab,
    open,
    openFailed: !!options.open && !open,
    access,
    openEntries,
    q: options.q,
    now: options.now,
    timeZone: options.timeZone,
  };
}
