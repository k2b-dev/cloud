import { sql } from "@k2b/cloud";
import { type AuthContext, auth, getLocale } from "@k2b/cloud/server";
import { requireConfirmedBrowserSignIn } from "@k2b/cloud/services";
import { createLoginRedirectUrl } from "@k2b/cloud/shared";
import { MinimalLayout } from "@k2b/cloud/ssr";
import type { Context } from "hono";
import { requestOf } from "../../backend/requests";
import { requestDeps } from "../../backend/requests/deps";
import { ssr } from "../../config";
import ConfirmScreen from "./ConfirmScreen.port.island";
import { requestMessages } from "./messages";
import { frameOf, type RequestView } from "./RequestScreen.port";
import RequestScreen from "./RequestScreen.port.island";

export const REQUEST_PATH = "/share/freeipa/request";

const STALE = new Error("stale sign-in");

/** A browser sign-in from the last ten minutes; Core checks it again when it issues the request's proof. */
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

/**
 * The login page, which returns to this page once the sign-in is renewed: `reauthenticate=1` asks for the credentials
 * again, where a signed-in visitor would else go straight back.
 */
const reauthenticate = <E extends AuthContext>(c: Context<E>) => {
  const back = new URL(REQUEST_PATH, c.req.url);
  back.searchParams.set("reauthenticate", "1");
  return createLoginRedirectUrl(back.toString());
};

/** What the page shows first: closed, the form, the person's waiting request, or the way to renew the sign-in. */
const viewOf = async <E extends AuthContext>(c: Context<E>): Promise<RequestView> => {
  if (!(await requestDeps.accepting())) return { kind: "closed" };
  const actor = c.get("actor");
  const person = actor?.kind === "user" ? actor.user : null;
  if (!person) return { kind: "form", signedIn: false, givenName: "", familyName: "", displayName: "", reauthenticateHref: null };
  if (person.provider !== "local") return { kind: "have_account" };
  const waiting = await requestOf(person.id);
  if (waiting) return { kind: "waiting", createdAt: waiting.createdAt };
  if (!(await recentlySignedIn(c))) return { kind: "reauthenticate", href: reauthenticate(c) };
  return {
    kind: "form",
    signedIn: true,
    givenName: person.givenname ?? "",
    familyName: person.sn ?? "",
    displayName: person.displayName ?? "",
    reauthenticateHref: reauthenticate(c),
  };
};

/**
 * "Request a FreeIPA account", open to everyone: a person without a Cloud account gives a name and an email, a
 * signed-in person requests for their own account. A page of the Empfang frame (cloud/besucherseiten-verlauf v2).
 */
export const requestPage = ssr<AuthContext>(async (c) => {
  const { t } = requestMessages.resolve([getLocale(c)]);
  const view = await viewOf(c);
  c.header("Cache-Control", "private, no-store");
  c.get("page").title = t.title;
  return () => (
    <MinimalLayout c={c} ui="v2" reception={frameOf(view)}>
      <RequestScreen view={view} />
    </MinimalLayout>
  );
});

/** The link of the confirmation email; the person confirms on the page, the link alone changes nothing. */
export const confirmPage = ssr<AuthContext>(async (c) => {
  const { t } = requestMessages.resolve([getLocale(c)]);
  const token = c.req.query("token")?.trim() || null;
  // the token stays out of every link this page leads to
  c.header("Referrer-Policy", "no-referrer");
  c.header("Cache-Control", "private, no-store");
  c.get("page").title = t.confirmTitle;
  return () => (
    <MinimalLayout c={c} ui="v2" reception={{ width: "share", align: "middle" }}>
      <ConfirmScreen token={token && token.length <= 200 ? token : null} requestHref={REQUEST_PATH} />
    </MinimalLayout>
  );
});
