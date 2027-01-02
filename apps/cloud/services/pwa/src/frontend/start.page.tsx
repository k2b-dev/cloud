import { PWA_AUTH_PATH, PWA_COOKIES, PWA_SCOPE } from "@k2b/cloud/contracts";
import { rememberedPwaAddress } from "@k2b/cloud/contracts/pwa-location";
import { type AuthContext, auth, getLocale } from "@k2b/cloud/server";
import { appIconVersion } from "@k2b/cloud/services/branding/app-icon-source";
import { publicCloudOrigin } from "@k2b/cloud/shared";
import { getDisplayRuntimeContext, PwaLayout, visiblePwaParts } from "@k2b/cloud/ssr";
import { IconButtonLink, Illustration, installationPlatform, Placeholder } from "@k2b/ui";
import { deleteCookie, getCookie } from "hono/cookie";
import { ssr } from "../config";
import { shellMessages } from "../messages";
import PairingNotice from "./_components/PairingNotice.island";
import SignOut from "./_components/SignOut.island";
import StartParts from "./_components/StartParts.island";
import Unavailable from "./_components/Unavailable.island";
import Welcome from "./_components/Welcome.island";

const WELCOME_STATES = ["new", "ended", "expired"] as const;
type WelcomeState = (typeof WELCOME_STATES)[number];
const isWelcomeState = (value: string | undefined): value is WelcomeState => WELCOME_STATES.some((state) => state === value);

/**
 * `/pwa/`, the app's start URL. With an app session it is Start; otherwise it shows the state the launch bounce
 * named, or sends the phone through that bounce first, which renews a paired phone without a visible step.
 */
export default ssr<AuthContext>(async (c) => {
  c.header("Cache-Control", "private, no-store");
  // Without an app session nobody is signed in here.
  const user = c.get("actor") ? auth.getCaller(c).person : null;
  const locale = getLocale(c);
  const { t } = shellMessages.resolve([locale]);
  const cloud = c.get("settings")?.app?.name || "Cloud";

  const remembered = rememberedPwaAddress(getCookie(c, PWA_COOKIES.lastAddress)) ?? PWA_SCOPE;
  if (user && c.req.query("launch") !== undefined) return c.redirect(remembered, 302);

  if (user) {
    const parts = visiblePwaParts(getDisplayRuntimeContext(c).apps, user, locale);
    const starts = parts.map((part) => ({
      id: part.id,
      label: part.name,
      icon: part.icon,
      href: part.pwa.href,
      description: part.description,
      summary: part.pwa.summary,
    }));
    const endpoints = [...new Set(parts.flatMap((part) => [part.pwa.badge, part.pwa.summary].filter((path) => path !== undefined)))];
    return () => (
      <PwaLayout
        c={c}
        title={cloud}
        sidebarTitle={t.start}
        // On the phone Settings sits in the header, as in a phone's own apps, so Start stays one list of parts. The
        // sidebar of a wide screen lists it itself.
        actions={
          <span class="pwa-phone-only">
            <IconButtonLink href={`${PWA_SCOPE}settings`} label={t.settings} tooltip={false}>
              <i class="ti ti-settings" aria-hidden="true" />
            </IconButtonLink>
          </span>
        }
      >
        <div class="pwa-start">
          {parts.length > 0 ? (
            <StartParts parts={starts} label={t.apps} endpoints={endpoints} />
          ) : (
            <Placeholder illustration={<Illustration name="welcome" />} description={t.noAppsDescription} />
          )}
        </div>
        <PairingNotice name={user.displayName || user.uid} />
      </PwaLayout>
    );
  }

  const state = c.req.query("pwa");
  if (state === "blocked") {
    return () => (
      <PwaLayout c={c} title={cloud}>
        <Placeholder
          illustration={<Illustration name="lock" />}
          title={t.blocked}
          description={t.blockedDetail}
          action={<SignOut cloud={cloud} />}
        />
        <PairingNotice />
      </PwaLayout>
    );
  }
  // The launch marker without a session means the bounce could not renew: stop instead of bouncing again.
  if (state === "unavailable" || (!isWelcomeState(state) && c.req.query("pwa_launch") !== undefined)) {
    return () => (
      <PwaLayout c={c} title={cloud}>
        <Placeholder illustration={<Illustration name="offline" />} title={t.unreachable({ cloud })} action={<Unavailable />} />
        <PairingNotice />
      </PwaLayout>
    );
  }
  if (!isWelcomeState(state)) return c.redirect(`${PWA_AUTH_PATH}/session/launch?to=${encodeURIComponent(remembered)}`, 302);

  const icon = `/branding/pwa-icon-192.png?v=${await appIconVersion()}`;
  // iPadOS Safari reports a Mac; Welcome renders both variants and CSS selects by pointer.
  const platform = installationPlatform(c.req.header("User-Agent") ?? "", "", 0);
  // Behind the gateway the request URL names an internal hop; the public address is the configured one.
  const url = `${publicCloudOrigin(c.get("settings")?.app?.url || "localhost:3000")}${PWA_SCOPE}`;
  // The launch marks a pairing it found ended; the address alone never deletes drafts.
  const ended = state === "ended" && getCookie(c, PWA_COOKIES.ended) === "1";
  if (ended) deleteCookie(c, PWA_COOKIES.ended, { path: PWA_SCOPE, secure: true, httpOnly: true, sameSite: "Lax" });
  return () => (
    <PwaLayout c={c} title={cloud}>
      <Welcome state={state} cloud={cloud} icon={icon} platform={platform} url={url} clearDrafts={ended} />
    </PwaLayout>
  );
});
