import type { requestCall } from "../../files-call";
import { filesService } from "../../service";
import { personalBase } from "../v2/files-places";
import { loadPlaces, type PlacesService } from "../v2/places-loader";
import type { FilesTrashProps } from "./trash-model";

type TrashService = Pick<typeof filesService, "bases" | "trash"> & PlacesService;

/**
 * The trash of one storage the person reaches, as the v2 page shows it: the storage the address names, else their own,
 * else the first that exists. null when there is none (the old page then says why). The first page comes from the
 * storage's own trash listing, with its checks; a page that cannot be read says so, and so does a storage area that
 * could not be read.
 */
export async function loadTrash(
  call: ReturnType<typeof requestCall>,
  options: { baseId: string | null; now: string; timeZone: string },
  service: TrashService = filesService,
): Promise<FilesTrashProps | null> {
  const bases = await service.bases(call);
  const existing = bases.items.filter((base) => base.status === "existing");
  const base = existing.find((item) => item.id === options.baseId) ?? personalBase(existing) ?? existing[0];
  if (!base) return null;
  const [page, places] = await Promise.all([
    service
      .trash(call, { baseId: base.id })
      .then(({ entries, next }) => ({ entries, next }))
      .catch(() => null),
    loadPlaces(call, service),
  ]);
  return { bases: bases.items, issues: bases.issues, base, page, ...places, now: options.now, timeZone: options.timeZone };
}
