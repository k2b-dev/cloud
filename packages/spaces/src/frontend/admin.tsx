import type { AuthContext } from "@k2b/cloud/server";
import { getDateConfig, getLocale } from "@k2b/cloud/server";
import { AdminLayout, adminNavigation } from "@k2b/cloud/ssr";
import { hexColor } from "@/frontend/lib/color";
import { ssr } from "../config";
import { spacesService } from "../service";
import { spacesPublicResources } from "../service/public-resources";
import AdminSpacesScreen from "./_components/AdminSpacesScreen.island";
import { spacesAdminMessages } from "./admin-messages";

const PER_PAGE = 100;

export default ssr<AuthContext>(async (c) => {
  const { t } = spacesAdminMessages.resolve([getLocale(c)]);
  const search = (c.req.query("search") ?? "").trim();
  const pageRaw = Number.parseInt(c.req.query("page") ?? "1", 10);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  // the view of the list: all Spaces, or those nobody can reach
  const view = c.req.query("view") === "noaccess" ? "noaccess" : undefined;
  const now = new Date();

  // List + summary in parallel — summary is a single SQL aggregation across the
  // full filtered set, NOT just the visible page.
  const [spaces, summary] = await Promise.all([
    spacesService.space.admin.list({ pagination: { page, perPage: PER_PAGE }, filter: { query: search || undefined, view } }),
    spacesService.space.admin.summary({ filter: { query: search || undefined } }),
  ]);
  // the page's Spaces: their open items, their last change and the first who have access, in one statement
  const [activity, items] = await Promise.all([
    spacesService.space.admin.activity({ spaceIds: spaces.items.map((space) => space.id) }),
    spacesPublicResources.projectSpaces(spaces.items),
  ]);
  const bySpace = new Map(activity.map((entry) => [entry.spaceId, entry]));

  return () => (
    <AdminLayout c={c} ui="v2" title={t.spaces}>
      <AdminSpacesScreen
        nav={adminNavigation(c)}
        rows={items.map((space, index) => {
          const entry = bySpace.get(spaces.items[index]!.id);
          return {
            id: space.id,
            name: space.name,
            description: space.description,
            color: hexColor(space.color),
            permissionCount: space.permissionCount,
            openItems: entry?.openItems ?? 0,
            lastChangeAt: entry?.lastChangeAt ?? null,
            access: entry?.access ?? [],
          };
        })}
        page={spaces.page}
        pages={Math.max(1, Math.ceil(spaces.total / spaces.perPage))}
        search={search}
        view={view}
        summary={{ total: summary.total, orphaned: summary.orphaned }}
        dateConfig={getDateConfig(c)}
        now={now.toISOString()}
      />
    </AdminLayout>
  );
});
