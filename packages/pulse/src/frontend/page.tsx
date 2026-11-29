import type { AuthContext } from "@k2b/cloud/server";
import { expectUserBackedActor, getLocale } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { ssr } from "../config";
import { pulseMessages } from "../messages";
import { baseNav } from "../service/base-nav";
import { baseHref } from "./screens/base-nav";
import StartScreen from "./screens/StartScreen.island";

/**
 * Pulse has no list of bases (headless concept v3): the sidebar reaches every base. `/app/pulse` (old `?q=` links too)
 * opens the newest base the person can read, in the sidebar's one bounded statement; only before the first base it
 * shows the start.
 */
export default ssr<AuthContext>(async (c) => {
  const nav = await baseNav(expectUserBackedActor(c));
  const newest = nav.bases[0];
  if (newest) return c.redirect(baseHref(newest.id), 302);
  const { t } = pulseMessages.resolve([getLocale(c)]);
  return () => (
    <Layout c={c} fullWidth ui="v2" title={[{ title: t.start, href: "/" }, { title: t.appName }]}>
      <StartScreen />
    </Layout>
  );
});
