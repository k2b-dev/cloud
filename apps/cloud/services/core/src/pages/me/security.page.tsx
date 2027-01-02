import { sql } from "@k2b/cloud";
import { cloudMcpResourceUri, publicCloudOrigin } from "@k2b/cloud/api";
import { type AuthContext, auth, getDateConfig, getLocale } from "@k2b/cloud/server";
import { describeBrowser, getGeoIp } from "@k2b/cloud/server/request-context";
import { appApproval, audit, coreSettings, knownBrowsers, pwaDevices, serviceAccountCredentials, webauthn } from "@k2b/cloud/services";
import { readBrowserCookie } from "@k2b/cloud/services/known-browsers";
import { Layout } from "@k2b/cloud/ssr";
import { dates } from "@k2b/stdlib";
import { ssr } from "../../config";
import { approvalAvailability } from "../app-approval/availability";
import { hasApprovalDevices } from "./account-conditions";
import { accountEvent } from "./activity-labels";
import { activityHref } from "./activity-query";
import { pwaAvailable } from "./app-availability";
import { browserRows } from "./browser-sign-ins";
import { accountMessages } from "./messages";
import SecurityScreen from "./SecurityScreen.island";

/** The address selects the account's sign-in settings or its personal API keys before SSR. */
export default ssr<AuthContext>(async (c) => {
  // An old link with the activity's range opens the activity with every parameter.
  const url = new URL(c.req.url);
  if (url.searchParams.has("activityDays")) return c.redirect(activityHref("sign-ins", url.searchParams), 302);
  // The page shows pairing links of the mobile app: it is never framed and sends no referrer, as /me/app did.
  c.header("Content-Security-Policy", "frame-ancestors 'none'");
  c.header("Referrer-Policy", "no-referrer");
  const user = c.get("user");
  const locale = getLocale(c);
  const { t } = accountMessages.resolve([locale]);
  const timeZone = getDateConfig(c).timeZone ?? "UTC";
  // A return from confirming identity may still carry the previous address, without view=keys.
  if (url.searchParams.get("view") !== "keys" && url.searchParams.get("create") === "api-key") {
    url.searchParams.set("view", "keys");
    return c.redirect(url.pathname + url.search, 302);
  }
  if (url.searchParams.get("view") === "keys") {
    const [keys, rawAppUrl, openAiApiEnabled] = await Promise.all([
      serviceAccountCredentials.listForDelegatedUser({ userId: user.id }),
      coreSettings.get<string>("app.url"),
      coreSettings.get<boolean>("ai.openai_api_enabled"),
    ]);
    const cloudUrl = publicCloudOrigin(rawAppUrl);
    const now = new Date();
    return () => (
      <Layout c={c} fullWidth ui="v2" title={[{ title: t.start, href: "/" }, { title: t.account, href: "/me" }, { title: t.apiKeys }]}>
        <SecurityScreen
          view="keys"
          now={now.toISOString()}
          apiKeys={{
            keys,
            openAiBaseUrl: openAiApiEnabled ? `${cloudUrl}/api/ai/openai/v1` : null,
            mcpEndpoint: cloudMcpResourceUri(rawAppUrl),
            cloudUrl,
            timeZone,
          }}
        />
      </Layout>
    );
  }
  const isAdmin = user.roles.includes("admin");
  const token = auth.session.getToken(c);
  const session = token ? await auth.session.authenticateRequest(c, token) : null;
  const phonesAvailable = pwaAvailable(c);
  // Chrome on a paired Android phone shares the app's cookies: mark that phone in the list.
  const appToken = phonesAvailable ? auth.session.getAppToken(c) : undefined;
  const appSession = appToken ? await auth.session.authenticateRequest(c, appToken) : null;
  const currentDeviceId = appSession?.data.kind === "app" && appSession.user.id === user.id ? appSession.data.deviceId : undefined;
  const now = new Date();
  // Where the person signed in is for them alone, in a browser that signed in itself: not for a service account, a
  // program that acts for them, a bearer token or the mobile app. Those see this browser only, as before.
  const signIn = auth.session.usesBrowserCookie(c, c.get("sessionToken")) ? await auth.browserSignIn(c) : null;
  const [approvalConfig, devices, freeIpaEnabledRaw, passkeys, phones, apiKeys, rawAppName, activityPage, signIns] = await Promise.all([
    appApproval.config(false).catch(() => null),
    session
      ? appApproval.listDevices({ userId: session.user.id, sid: session.data.sid, admin: isAdmin }).catch(() => null)
      : Promise.resolve(undefined),
    coreSettings.get<boolean>("freeipa.enable"),
    webauthn.listForUser({ userId: user.id }),
    phonesAvailable ? pwaDevices.list({ userId: user.id }, currentDeviceId) : Promise.resolve(null),
    serviceAccountCredentials.listForDelegatedUser({ userId: user.id }),
    coreSettings.get<string>("app.name"),
    // Match the history's first page so each recent sign-in links to a selectable entry.
    audit.listSelfServiceActivity({ userId: user.id, days: 30, pagination: { page: 1, perPage: 25 } }),
    signIn
      ? knownBrowsers.listBrowsers(sql, { userId: signIn.userId, sid: signIn.sid, cookie: readBrowserCookie(c), now })
      : Promise.resolve([]),
  ]);
  // relative to the time of this answer, so the server and the first paint agree
  const recent = activityPage.items
    .filter((entry) => entry.action === "webauthn_credential.authenticate" || entry.action === "service_account_credential.authenticate")
    .slice(0, 3)
    .map((entry) => ({
      ...accountEvent(entry, t),
      time: dates.formatDateTimeRelative(entry.createdAt, { locale, timeZone, base: now }),
    }));
  const { rows, places } = browserRows(signIns, describeBrowser(c.req.raw.headers), { locale, timeZone });
  const browsers = { rows, listed: signIn !== null, attribution: places ? getGeoIp().country("").attribution : null };
  const passwordExpires = user.ipa?.passwordExpires;
  const availability = approvalAvailability(approvalConfig);
  return () => (
    <Layout
      c={c}
      fullWidth
      ui="v2"
      title={[{ title: t.start, href: "/" }, { title: t.account, href: "/me" }, { title: t.securityAndDevices }]}
    >
      <SecurityScreen
        browsers={browsers}
        sshKeyCount={user.ipa?.sshPublicKeys.length}
        disabledAppSignIn={
          !isAdmin && availability === "disabled"
            ? { noDevices: !!devices && !devices.nextCursor && devices.items.every((device) => !!device.revokedAt) }
            : undefined
        }
        userId={user.id}
        provider={user.provider}
        profile={user.profile}
        freeIpaEnabled={Boolean(freeIpaEnabledRaw)}
        passkeys={passkeys}
        devices={
          hasApprovalDevices(user, availability)
            ? {
                initial: devices,
                availability,
                admin: isAdmin,
                pairing:
                  approvalConfig?.enabled && approvalConfig.appOrigin
                    ? { userId: user.id, name: `${user.displayName || user.uid} (${user.uid})`, appOrigin: approvalConfig.appOrigin }
                    : undefined,
              }
            : null
        }
        phones={
          phones ? { devices: phones, dateConfig: getDateConfig(c), summary: t.pwaDescription({ cloud: rawAppName || "Cloud" }) } : null
        }
        apiKeys={{ keys: apiKeys.map(({ status, expiresAt }) => ({ status, expiresAt })), timeZone }}
        now={now.toISOString()}
        recent={recent}
        password={
          passwordExpires
            ? {
                value: dates.formatDate(passwordExpires, { locale, timeZone }),
                soon: Date.parse(passwordExpires) - now.getTime() < 14 * 86_400_000,
                expired: Date.parse(passwordExpires) <= now.getTime(),
              }
            : null
        }
      />
    </Layout>
  );
});
