import { sql } from "@k2b/cloud";
import { getCapabilityCatalogApp } from "@k2b/cloud/capabilities/server";
import { type AuthContext, auth, getLocale } from "@k2b/cloud/server";
import { accountSourceTickets, accounts, appRoutes, requireConfirmedBrowserSignIn } from "@k2b/cloud/services";
import { createLoginRedirectUrl } from "@k2b/cloud/shared";
import { MinimalLayout } from "@k2b/cloud/ssr";
import type { Context } from "hono";
import { z } from "zod";
import { ssr } from "../../../../config";
import { takeoverMessages } from "./messages";
import { Takeover, type TakeoverRefusal } from "./Takeover";

/**
 * A return path the browser requests exactly as written, so the path Core checks is the path the gateway routes: no
 * empty, dot or encoded dot segment, no backslash, no fragment, nothing the URL parser would rewrite.
 */
const exactPath = (back: string | undefined, origin: string) => {
  if (!back?.startsWith("/") || back.includes("\\") || back.includes("#")) return null;
  let target: URL;
  try {
    target = new URL(back, origin);
  } catch {
    return null;
  }
  const segments = target.pathname.split("/").slice(1);
  if (target.origin !== origin || `${target.pathname}${target.search}` !== back) return null;
  return segments.every((segment) => segment !== "" && !/^(\.|%2e){1,2}$/i.test(segment)) ? target : null;
};

/**
 * The account, the source and the page of the source application to return to, from the address
 * `/admin/people/:id/takeover?source=<app>&return=<path>`. In the observed registry snapshot the gateway must route the
 * return path to the source's own application alone, so the ticket goes back to the application that asked for it. A
 * later registration can still change the route; what guards the ticket is that only the source can redeem it.
 */
const takeoverOf = async <E extends AuthContext>(c: Context<E>) => {
  const account = c.req.param("id");
  const source = c.req.query("source");
  if (!account || !z.uuid().safeParse(account).success || !source) return null;
  const self = new URL(c.req.url);
  const target = exactPath(c.req.query("return"), self.origin);
  if (!target || (await appRoutes.ownerOf(target.pathname)) !== source) return null;
  const app = await getCapabilityCatalogApp(source, getLocale(c), auth.getAuthority(c));
  const title = app.ok ? app.data?.manifest.accountSource?.title : undefined;
  if (!title) return null;
  // this page without what an earlier visit added: the form posts here, the login returns here
  self.searchParams.delete("refused");
  self.searchParams.delete("reauthenticate");
  return { account, source, title, target, self };
};

const STALE = new Error("stale sign-in");

/** A browser sign-in from the last ten minutes; Core checks it again when it issues the ticket. */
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

/** Core's refusal codes as the page shows them; any other failure is `unavailable`. */
const refusals: Record<string, TakeoverRefusal> = {
  account_conflict: "administrator",
  ticket_invalid: "not_core",
  local_linux_identity: "linux_identity",
  account_source_not_owner: "not_owner",
  account_source_unavailable: "unavailable",
};

/** The login page, which returns to this page once the sign-in is renewed. */
const reauthenticate = (page: URL) => {
  const back = new URL(page);
  back.searchParams.set("reauthenticate", "1");
  return createLoginRedirectUrl(back.toString());
};

const pathOf = (url: URL) => `${url.pathname}${url.search}`;

/**
 * An administrator confirms moving a Core account into an account source. The source application sends them here; the
 * confirmation returns to it with `ticket`, which the application uses once with `accountSource.changeSource()`.
 */
export default ssr<AuthContext>(async (c) => {
  const takeover = await takeoverOf(c);
  if (!takeover) return ssr.error(c, 404);
  const user = await accounts.users.get({ id: takeover.account });
  if (!user) return ssr.error(c, 404);
  const { t } = takeoverMessages.resolve([getLocale(c)]);
  const name = user.displayName || user.uid;
  const asked = c.req.query("refused");
  const refusal = user.roles.includes("admin") ? "administrator" : (Object.values(refusals).find((reason) => reason === asked) ?? null);
  // Links on this page do not tell other sites which account the administrator is moving.
  c.header("Referrer-Policy", "no-referrer");
  c.get("page").title = t.title({ name, source: takeover.title });
  const fresh = refusal === null || refusal === "unavailable" ? await recentlySignedIn(c) : true;
  return () => (
    // a page of the Empfang frame (cloud-dev/core-besucherseiten-v2): one decision, a share's width
    <MinimalLayout c={c} ui="v2" reception={{ width: "share" }}>
      <Takeover
        view={{
          name,
          uid: user.uid,
          source: takeover.title,
          action: pathOf(takeover.self),
          back: pathOf(takeover.target),
          reauthenticateHref: fresh ? null : reauthenticate(takeover.self),
          refusal,
        }}
      />
    </MinimalLayout>
  );
});

/**
 * The confirmation: Core issues the ticket and returns to the source application with it. A sign-in that is too old
 * leads through the login page back to the confirmation; any other refusal shows on the page again.
 */
export const confirmTakeover = async (c: Context<AuthContext>) => {
  const takeover = await takeoverOf(c);
  if (!takeover) return c.notFound();
  c.header("Referrer-Policy", "no-referrer");
  const signIn = await auth.browserSignIn(c);
  if (!signIn) return c.redirect(reauthenticate(takeover.self), 303);
  const issued = await accountSourceTickets.issueForAdministrator({ signIn, account: takeover.account, source: takeover.source });
  if (issued.ok) {
    takeover.target.searchParams.set("ticket", issued.data.ticket);
    return c.redirect(pathOf(takeover.target), 303);
  }
  if (issued.error.code === "reauthenticate") return c.redirect(reauthenticate(takeover.self), 303);
  takeover.self.searchParams.set("refused", refusals[issued.error.code] ?? "unavailable");
  return c.redirect(pathOf(takeover.self), 303);
};
