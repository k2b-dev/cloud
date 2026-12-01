import type { AuthContext } from "@k2b/cloud/server";
import { expectUserBackedActor, getDateConfig, getLocale } from "@k2b/cloud/server";
import { logger } from "@k2b/cloud/services";
import { Layout } from "@k2b/cloud/ssr";
import { MY_WORK_ACTIVITY_PAGE } from "@/overview-contracts";
import { spacesService } from "@/service";
import { loadOverviewWork, loadSpacesSidebar } from "@/service/overview";
import { listReachableSpaceIds } from "@/service/reach";
import { ssr } from "../config";
import { spacesPageHelp } from "../help";
import { parseLastSpaceId } from "./[id]/_components/settings/SpaceSettingsStore";
import { spaceMessages } from "./[id]/messages";
import { overviewMessages } from "./overview-messages";
import { toWorkPage } from "./overview-rows";
import SpacesOverview from "./SpacesOverview.island";

const log = logger("spaces:overview");

/**
 * Spaces list page - shows all spaces the user has access to
 */
export default ssr<AuthContext>(async (c) => {
  const { t } = overviewMessages.resolve([getLocale(c)]);
  const user = expectUserBackedActor(c);
  const url = new URL(c.req.raw.url);
  const initialView = url.searchParams.get("view");
  const view = initialView === "today" || initialView === "upcoming" ? initialView : "mine";
  const cookieHeader = c.req.raw.headers.get("Cookie") ?? undefined;

  const subject = { type: "user" as const, userId: user.id };
  // One moment for the day's reads and the page's times, so "next" and "in 15 min" agree.
  const now = new Date();
  // The reachable Spaces' ids are read once: work, activity and the sidebar's Spaces all filter by them.
  const spaceIds = listReachableSpaceIds(subject);
  const work = spaceIds.then((ids) =>
    loadOverviewWork({ userId: user.id, view, kinds: "work", dateConfig: getDateConfig(c), day: { now }, spaceIds: ids }),
  );
  const [sidebar, initialWork, activityResult] = await Promise.all([
    loadSpacesSidebar({
      userId: user.id,
      cookieHeader,
      dateConfig: getDateConfig(c),
      spaceIds,
      myWorkCount: work.then((work) => work.counts.mine),
    }),
    work,
    spaceIds
      .then((ids) => spacesService.activity.list({ subject, limit: MY_WORK_ACTIVITY_PAGE, spaceIds: ids }))
      .then((page) => ({ page, error: null }))
      .catch((error: unknown) => {
        log.warn("Failed to load Spaces activity", { error: error instanceof Error ? error.message : "Unknown error" });
        return { page: { items: [], nextCursor: null }, error: t.activityLoadFailed };
      }),
  ]);
  // Redirect to last opened space if ?recent=true
  if (url.searchParams.get("recent") === "true" && sidebar.spaces.length > 0) {
    const lastId = parseLastSpaceId(cookieHeader);
    if (lastId && sidebar.spaces.some((s) => s.id === lastId)) {
      return c.redirect(`/app/spaces/${lastId}`);
    }
  }

  return () => (
    <Layout
      c={c}
      fullWidth
      ui="v2"
      help={spacesPageHelp.overview}
      title={[{ title: spaceMessages.resolve([getLocale(c)]).t.start, href: "/" }, { title: "Spaces" }]}
    >
      <SpacesOverview
        spaces={sidebar.spaces}
        initialView={view}
        initialPinnedSpaceIds={sidebar.pinnedSpaceIds}
        recentSpaceIds={sidebar.recentSpaceIds}
        unlistedSpaceCount={sidebar.unlistedSpaceCount}
        initialWork={toWorkPage(initialWork)}
        initialActivity={{
          items: activityResult.page.items.map((item) => ({
            ...item,
            space: { id: item.space.shortId, name: item.space.name, color: item.space.color },
            item: item.item ? { id: item.item.shortId, title: item.item.title } : null,
          })),
          nextCursor: activityResult.page.nextCursor,
        }}
        initialActivityError={activityResult.error}
        dateConfig={getDateConfig(c)}
        now={now.toISOString()}
      />
    </Layout>
  );
});
