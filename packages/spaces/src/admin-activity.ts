import { hexColor } from "./frontend/lib/color";
import { spacesService } from "./service";
import { spacesPublicResources } from "./service/public-resources";
import type { SpaceAdminView } from "./service/spaces";

/** The same bounded metadata for the server and each continuation. Only the detail can read history. */
export async function readAdminActivity({ page, search, view, now }: { page: number; search?: string; view?: SpaceAdminView; now: Date }) {
  const spaces = await spacesService.space.admin.list({
    pagination: { page, perPage: 100 },
    filter: { query: search || undefined, view },
    now,
  });
  // the page's Spaces: their open items, their changes, their last change and the first who have access, in one statement
  const [activity, items] = await Promise.all([
    spacesService.space.admin.activity({ spaceIds: spaces.items.map((space) => space.id), now }),
    spacesPublicResources.projectSpaces(spaces.items),
  ]);
  const bySpace = new Map(activity.map((entry) => [entry.spaceId, entry]));

  return {
    page: spaces.page,
    total: spaces.total,
    hasMore: spaces.hasNext,
    items: items.map((space, index) => {
      const entry = bySpace.get(spaces.items[index]!.id);
      return {
        id: space.id,
        name: space.name,
        description: space.description,
        color: hexColor(space.color),
        permissionCount: space.permissionCount,
        openItems: entry?.openItems ?? 0,
        changes: entry?.changes ?? 0,
        lastChangeAt: entry?.lastChangeAt ?? null,
        access: entry?.access ?? [],
      };
    }),
  };
}
