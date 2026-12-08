import { sql } from "@k2b/cloud";
import { getCapabilityCatalogApp } from "@k2b/cloud/capabilities/server";
import { type AuthContext, auth, getLocale } from "@k2b/cloud/server";
import { requireConfirmedBrowserSignIn } from "@k2b/cloud/services";
import { issueSourceSwitchTicket, returnSourceToCore } from "@k2b/cloud/services/accounts/admin-sources";
import { createLoginRedirectUrl } from "@k2b/cloud/shared";
import { MinimalLayout } from "@k2b/cloud/ssr";
import type { Context } from "hono";
import { ssr } from "../../../../config";
import { sourceSwitchMessages } from "./messages";
import { SourceSwitch, type SourceSwitchNotice, type SourceSwitchView } from "./SourceSwitch";

const FINGERPRINT = /^[0-9a-f]{64}$/;

/** The source and its name for people, from the address `/admin/sources/:source/confirm?fp=<fingerprint>`. */
const sourceOf = async <E extends AuthContext>(c: Context<E>) => {
  const source = c.req.param("source");
  if (!source || source === "core") return null;
  const [row] = await sql<{ app_owned: boolean }[]>`SELECT app_owned FROM auth.sources WHERE id = ${source}`;
  if (!row) return null;
  const app = await getCapabilityCatalogApp(source, getLocale(c), auth.getAuthority(c));
  const title = app.ok ? app.data?.manifest.accountSource?.title : undefined;
  if (!title) return null;
  const fingerprint = c.req.query("fp") ?? "";
  const self = new URL(c.req.url);
  // this page without what an earlier visit added: the forms post here, the login returns here
  self.searchParams.delete("notice");
  return { source, title, switched: row.app_owned, fingerprint: FINGERPRINT.test(fingerprint) ? fingerprint : null, self };
};

const STALE = new Error("stale sign-in");

/** A browser sign-in from the last ten minutes; Core checks it again when it issues the ticket or gives back. */
const recentlySignedIn = async <E extends AuthContext>(c: Context<E>) => {
  const signIn = await auth.browserSignIn(c);
  if (!signIn) return false;
  try {
    await requireConfirmedBrowserSignIn(sql, signIn, () => {
      throw STALE;
    });
    return true;
  } catch (error) {
    if (error === STALE) return false;
    throw error;
  }
};

/** The login page, which returns to this page once the sign-in is renewed. */
const reauthenticate = (page: URL) => createLoginRedirectUrl(page.toString());

const pathOf = (url: URL) => `${url.pathname}${url.search}`;

/** A page of the Empfang frame (cloud-dev/core-besucherseiten-v2): one decision, a share's width. */
const Page = <E extends AuthContext>(props: { c: Context<E>; view: SourceSwitchView }) => (
  <MinimalLayout c={props.c} ui="v2" reception={{ width: "share" }}>
    <SourceSwitch view={props.view} />
  </MinimalLayout>
);

const notices: readonly SourceSwitchNotice[] = ["returned", "busy", "invalid", "unavailable"];

/** What the page shows, and its title; the address names the source only, the ticket is in one answer alone. */
const viewOf = async <E extends AuthContext>(
  c: Context<E>,
  page: NonNullable<Awaited<ReturnType<typeof sourceOf>>>,
  extra: Pick<SourceSwitchView, "issued" | "notice">,
) => {
  const { t } = sourceSwitchMessages.resolve([getLocale(c)]);
  // Never stored by a browser or proxy, and links send no referrer.
  c.header("Referrer-Policy", "no-referrer");
  c.header("Cache-Control", "no-store");
  const fresh = extra.issued ? true : await recentlySignedIn(c);
  const returnAction = `/admin/sources/${encodeURIComponent(page.source)}/return`;
  const view: SourceSwitchView = {
    source: page.title,
    switched: page.switched,
    fingerprint: page.fingerprint?.slice(0, 12) ?? null,
    action: pathOf(page.self),
    returnAction,
    reauthenticateHref: fresh ? null : reauthenticate(page.self),
    ...extra,
  };
  return { view, title: page.switched ? t.switchedTitle({ source: page.title }) : t.title({ source: page.title }) };
};

/**
 * An administrator confirms a takeover of an account source by its application, for the preview whose fingerprint the
 * application's CLI printed with this link; once switched, the page gives the accounts back to Core.
 */
export default ssr<AuthContext>(async (c) => {
  const page = await sourceOf(c);
  if (!page) return ssr.error(c, 404);
  const asked = c.req.query("notice");
  const notice = notices.find((value) => value === asked) ?? (!page.switched && !page.fingerprint ? "invalid" : null);
  const { view, title } = await viewOf(c, page, { issued: null, notice });
  c.get("page").title = title;
  return () => <Page c={c} view={view} />;
});

/** The confirmation: Core issues the ticket and this answer shows it once. */
export const confirmSourceSwitch = ssr<AuthContext>(async (c) => {
  const found = await sourceOf(c);
  if (!found) return ssr.error(c, 404);
  let page = found;
  let extra: Pick<SourceSwitchView, "issued" | "notice"> = { issued: null, notice: "invalid" };
  if (page.fingerprint) {
    const issued = await issueSourceSwitchTicket(auth.getAuthority(c), page.source, page.fingerprint);
    // Only a stale sign-in sends to the login; an account that is no administrator sees the refusal.
    if (!issued.ok && issued.code === "REAUTHENTICATE") return c.redirect(reauthenticate(page.self), 303);
    if (!issued.ok && issued.status === 403) return ssr.error(c, 403);
    if (issued.ok) extra = { issued: issued.data, notice: null };
    else if (issued.code === "ALREADY_SWITCHED") {
      page = { ...page, switched: true };
      extra = { issued: null, notice: null };
    } else extra = { issued: null, notice: "unavailable" };
  }
  const { view, title } = await viewOf(c, page, extra);
  c.get("page").title = title;
  return () => <Page c={c} view={view} />;
});

/** Gives the accounts back to Core and returns to the page with what happened. */
export const returnSource = async (c: Context<AuthContext>) => {
  const source = c.req.param("source");
  if (!source) return c.notFound();
  const back = `/admin/sources/${encodeURIComponent(source)}/confirm`;
  const returned = await returnSourceToCore(auth.getAuthority(c), source);
  if (returned.ok) return c.redirect(returned.data.returned ? `${back}?notice=returned` : back, 303);
  if (returned.status === 404) return c.notFound();
  if (returned.code === "SOURCE_BUSY") return c.redirect(`${back}?notice=busy`, 303);
  if (returned.code === "REAUTHENTICATE") return c.redirect(createLoginRedirectUrl(new URL(back, c.req.url).toString()), 303);
  if (returned.status === 403) return ssr.error(c, 403);
  return c.redirect(`${back}?notice=unavailable`, 303);
};
