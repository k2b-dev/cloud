import type { AuthContext } from "@k2b/cloud/server";
import { getDateConfig, getLocale } from "@k2b/cloud/server";
import { AdminLayout, adminNavigation } from "@k2b/cloud/ssr";
import { hexColor } from "@/frontend/lib/color";
import { ssr } from "../config";
import { spacesService } from "../service";
import { listSpaceAccess } from "../service/access";
import { resolvePublicId, spacesPublicResources } from "../service/public-resources";
import type { AdminSpaceDetail } from "./_components/AdminSpacesScreen";
import AdminSpacesScreen from "./_components/AdminSpacesScreen.island";
import { spacesAdminMessages } from "./admin-messages";

const PER_PAGE = 100;
/** How many access entries the open Space shows; the access section counts them all. */
const DETAIL_ACCESS = 50;

/**
 * The open Space (`?open=<short id>`) with what its detail shows: its facts, who has access and who writes in it. The
 * administration's role reads names and figures only, never items; none when the address names no Space.
 */
const loadDetail = async (shortId: string | undefined, now: Date): Promise<AdminSpaceDetail | undefined> => {
  if (!shortId) return undefined;
  const id = await resolvePublicId("spaces", shortId);
  const space = id ? await spacesService.space.get({ id }) : null;
  if (!id || !space) return undefined;
  const [[activity], access, writers] = await Promise.all([
    spacesService.space.admin.activity({ spaceIds: [id], now }),
    listSpaceAccess(id),
    spacesService.space.admin.writers({ spaceId: id, now }),
  ]);
  return {
    id: shortId,
    name: space.name,
    description: space.description,
    color: hexColor(space.color),
    createdAt: space.createdAt,
    openItems: activity?.openItems ?? 0,
    changes: activity?.changes ?? 0,
    lastChangeAt: activity?.lastChangeAt ?? null,
    access: access.slice(0, DETAIL_ACCESS).map((entry) => ({
      principal: {
        kind: entry.principal.type === "public" ? "authenticated" : entry.principal.type,
        id:
          entry.principal.type === "user"
            ? entry.principal.userId
            : entry.principal.type === "group"
              ? entry.principal.groupId
              : entry.principal.type === "service_account"
                ? entry.principal.serviceAccountId
                : null,
        name: entry.displayName ?? "",
        avatarHash: entry.avatarHash ?? null,
      },
      permission: entry.permission,
    })),
    accessTotal: access.length,
    writers,
  };
};

export default ssr<AuthContext>(async (c) => {
  const { t } = spacesAdminMessages.resolve([getLocale(c)]);
  const search = (c.req.query("search") ?? "").trim();
  const pageRaw = Number.parseInt(c.req.query("page") ?? "1", 10);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  // the view of the list: all Spaces, those nobody can reach, or those without a change in 30 days
  const viewRaw = c.req.query("view");
  const view = viewRaw === "noaccess" || viewRaw === "quiet" ? viewRaw : undefined;
  // one moment for the window, the views and the relative times, so the server's page and the browser's agree
  const now = new Date();

  // List + summary in parallel — summary is a single SQL aggregation across the
  // full filtered set, NOT just the visible page.
  const [spaces, summary, detail] = await Promise.all([
    spacesService.space.admin.list({ pagination: { page, perPage: PER_PAGE }, filter: { query: search || undefined, view }, now }),
    spacesService.space.admin.summary({ filter: { query: search || undefined }, now }),
    loadDetail(c.req.query("open"), now),
  ]);
  // the page's Spaces: their open items, their changes, their last change and the first who have access, in one statement
  const [activity, items] = await Promise.all([
    spacesService.space.admin.activity({ spaceIds: spaces.items.map((space) => space.id), now }),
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
            changes: entry?.changes ?? 0,
            lastChangeAt: entry?.lastChangeAt ?? null,
            access: entry?.access ?? [],
          };
        })}
        page={spaces.page}
        pages={Math.max(1, Math.ceil(spaces.total / spaces.perPage))}
        search={search}
        view={view}
        summary={{ total: summary.total, orphaned: summary.orphaned, active: summary.active }}
        detail={detail}
        dateConfig={getDateConfig(c)}
        now={now.toISOString()}
      />
    </AdminLayout>
  );
});
