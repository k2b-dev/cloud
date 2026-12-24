import type { QuickPlace } from "../../contracts";
import type { requestCall } from "../../files-call";
import { filesService } from "../../service";

export type PlacesService = Pick<typeof filesService, "activeShareCount" | "quickAccess">;

/** What the sidebar of every Files page shows besides the storages. A part that cannot be read is left out, never the page. */
export async function loadPlaces(
  call: ReturnType<typeof requestCall>,
  service: PlacesService = filesService,
): Promise<{ shareCount: number | null; quick: QuickPlace[] }> {
  const [shareCount, quick] = await Promise.all([
    service.activeShareCount(call).catch(() => null),
    service.quickAccess(call).catch(() => []),
  ]);
  return { shareCount, quick };
}
