import { type AuthContext, getLocale } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import type { Context } from "hono";
import { requestAccessScope } from "../api/shared";
import { ssr } from "../config";
import { pulseMessages } from "../messages";
import { baseNav } from "../service/base-nav";
import NoAccessScreen from "./screens/NoAccessScreen.island";

/**
 * A page of a base that cannot be shown. Without access (403) it is Pulse's own page in its frame (headless concept
 * v3, image 04): the sidebar with the bases the person can open, "Kein Zugriff" and "Link kopieren". It names no one,
 * no admin, owner or member, and nothing about the base beyond its address; the status stays 403. Any other status
 * is the platform's shared error page with the way back to Pulse.
 */
export const baseError = async <T extends AuthContext>(c: Context<T>, status: Parameters<typeof ssr.error>[1]) => {
  const { t } = pulseMessages.resolve([getLocale(c)]);
  if (status !== 403) return ssr.error(c, status, { action: { label: t.backToPulse, href: "/app/pulse" } });
  // the bases the person can open, in the sidebar's one bounded statement; the refused base is not among them
  const nav = await baseNav(requestAccessScope(c));
  c.status(403);
  return () => (
    <Layout
      c={c}
      fullWidth
      ui="v2"
      title={[{ title: t.start, href: "/" }, { title: t.appName, href: "/app/pulse" }, { title: t.noBaseAccessTitle }]}
    >
      <NoAccessScreen nav={nav} />
    </Layout>
  );
};
