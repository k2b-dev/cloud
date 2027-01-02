import { type AuthContext, auth, getDateConfig, getLocale } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { spaceRequest } from "@/permissions";
import { ssr } from "../../config";
import { ResourceShortIdSchema } from "../../contracts";
import { loadSpacesSidebar } from "../../service/overview";
import { spacesPublicResources } from "../../service/public-resources";
import SettingsScreen from "./_components/edit/SettingsScreen.island";
import { loadSpaceSettingsContext } from "./_components/edit/settings-state";
import { movedSettingsHref, settingsTabOf, visibleTabs } from "./_components/edit/settings-tabs";
import { parseSpaceSettings } from "./_components/settings/SpaceSettingsStore";
import { spaceMessages } from "./messages";

/** The settings of a Space on v2, a page of its own: the server loads what the person may see and change. */
export default ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const { t } = spaceMessages.resolve([locale]);
  const spaceShortId = c.req.param("id") ?? "";
  const spaceId = ResourceShortIdSchema.safeParse(spaceShortId).success
    ? await spacesPublicResources.resolvePublicId("spaces", spaceShortId)
    : null;
  const back = { action: { label: t.allSpaces, href: "/app/spaces" } };
  if (!spaceId) return ssr.error(c, 404, back);
  // An address from before the four tabs (`?tab=tags`) opens its tab at the section (`?tab=workflow#tags`).
  const moved = movedSettingsHref(new URL(c.req.url));
  if (moved) return c.redirect(moved, 302);
  const { person: user } = auth.getCaller(c);
  if (!user) return ssr.error(c, 403);
  const cookie = c.req.header("Cookie");
  const dateConfig = getDateConfig(c);
  const [context, sidebar] = await Promise.all([
    loadSpaceSettingsContext({
      request: spaceRequest(c),
      locale,
      user,
      spaceId,
      settings: parseSpaceSettings(cookie, spaceShortId),
      includeWormholeDestinations: settingsTabOf(c.req.query("tab")) === "integrations",
    }),
    loadSpacesSidebar({ reader: { kind: "user", id: user.id }, cookieHeader: cookie, dateConfig, openSpaceId: spaceShortId }),
  ]);
  if (!context.ok) return ssr.error(c, context.error.status === 403 ? 403 : 404, back);
  const tabs = visibleTabs(context.data.permission);
  const asked = settingsTabOf(c.req.query("tab"));
  // A tab the person may not open (or none) opens the first one they may.
  const tab = asked && tabs.includes(asked) ? asked : (tabs[0] ?? "workflow");
  const url = new URL(c.req.url);

  return () => (
    <Layout
      context={{ scope: { type: "spaces.space", id: context.data.space.id } }}
      c={c}
      fullWidth
      ui="v2"
      title={[
        { title: t.start, href: "/" },
        { title: "Spaces", href: "/app/spaces" },
        { title: context.data.space.name, href: `/app/spaces/${spaceShortId}` },
        { title: t.spaceSettings },
      ]}
    >
      <SettingsScreen
        sidebar={sidebar}
        settings={context.data}
        tab={tab}
        baseUrl={`${url.protocol}//${url.host}`}
        dateConfig={dateConfig}
      />
    </Layout>
  );
});
