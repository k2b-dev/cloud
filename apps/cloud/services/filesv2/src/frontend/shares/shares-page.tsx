import type { FileEntry } from "../../contracts";
import type { requestCall } from "../../files-call";
import { filesService } from "../../service";
import { loadPlaces, type PlacesService } from "../v2/places-loader";
import { ACCESS_DAYS, CONTENT_SHOWN, type FilesSharesProps, hasShareStorage, type SharesTab } from "./shares-model";

type SharesService = Pick<typeof filesService, "bases" | "listShares" | "ownShare" | "shareAccess" | "entry"> & PlacesService;

/** A UTC calendar date, `YYYY-MM-DD`, as the access counts take it. */
const utcDate = (at: Date) => at.toISOString().slice(0, 10);

/** Link management belongs to the account. Only file details depend on access to the storage. */
export async function loadShares(
  call: ReturnType<typeof requestCall>,
  options: { tab: SharesTab; open: string | null; q: string; now: string; timeZone: string },
  service: SharesService = filesService,
): Promise<FilesSharesProps> {
  const [storage, page, places] = await Promise.all([
    service.bases(call).catch(() => null),
    service.listShares(call).catch(() => null),
    loadPlaces(call, service),
  ]);
  // a link from a later page of the list, or beside a list that failed, is read by itself
  const open = options.open
    ? (page?.items.find((share) => share.id === options.open) ?? (await service.ownShare(call, options.open).catch(() => null)))
    : null;
  const bases = storage?.items ?? null;
  const now = new Date(options.now);
  const paths = open && hasShareStorage(bases, open) ? (open.kind === "inbox" ? [open.scope] : open.items) : [];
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
          paths.slice(0, CONTENT_SHOWN).map((path) =>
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
    bases,
    issues: storage?.issues ?? [],
    page,
    ...places,
    tab: options.tab,
    open,
    openFailed: options.open !== null && !open,
    access,
    openEntries,
    q: options.q,
    now: options.now,
    timeZone: options.timeZone,
  };
}
