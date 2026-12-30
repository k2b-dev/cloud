import { cloudMcpResourceUri, publicCloudOrigin } from "@k2b/cloud/api";
import { parsePagination } from "@k2b/cloud/contracts";
import { type AuthContext, auth, getDateConfig, getLocale } from "@k2b/cloud/server";
import { describeBrowser } from "@k2b/cloud/server/request-context";
import { appApproval, audit, coreSettings, pwaDevices, webauthn } from "@k2b/cloud/services";
import { personServiceAccounts } from "@k2b/cloud/services/person-service-accounts";
import { Layout } from "@k2b/cloud/ssr";
import { dates } from "@k2b/stdlib";
import { ssr } from "../../config";
import { approvalAvailability } from "../app-approval/availability";
import { accountUserView } from "./account-view";
import { accountEvent } from "./activity-labels";
import { activityHref } from "./activity-query";
import { pwaAvailable } from "./app-availability";
import { accountMessages } from "./messages";
import { toServiceAccounts } from "./old-addresses";
import SecurityScreen from "./SecurityScreen.island";

/** From here on the page says that the key of a service account ends soon. */
const KEY_ENDS_SOON_MS = 30 * 86_400_000;

export default ssr<AuthContext>(async (c) => {
  // An old link with the activity's range opens the activity with every parameter.
  const url = new URL(c.req.url);
  if (url.searchParams.has("activityDays")) return c.redirect(activityHref("sign-ins", url.searchParams), 302);
  // The personal API keys stood here, and somebody who confirms their identity may still come back to them.
  if (url.searchParams.get("view") === "keys" || url.searchParams.get("create") === "api-key") return toServiceAccounts(c);
  // The page shows pairing links of the mobile app: it is never framed and sends no referrer, as /me/app did.
  c.header("Content-Security-Policy", "frame-ancestors 'none'");
  c.header("Referrer-Policy", "no-referrer");
  const user = c.get("user");
  const locale = getLocale(c);
  const { t } = accountMessages.resolve([locale]);
  const timeZone = getDateConfig(c).timeZone ?? "UTC";
  const isAdmin = user.roles.includes("admin");
  const token = auth.session.getToken(c);
  const session = token ? await auth.session.authenticateRequest(c, token) : null;
  const phonesAvailable = pwaAvailable(c);
  // Chrome on a paired Android phone shares the app's cookies: mark that phone in the list.
  const appToken = phonesAvailable ? auth.session.getAppToken(c) : undefined;
  const appSession = appToken ? await auth.session.authenticateRequest(c, appToken) : null;
  const currentDeviceId = appSession?.data.kind === "app" && appSession.user.id === user.id ? appSession.data.deviceId : undefined;
  const [approvalConfig, devices, freeIpaEnabledRaw, passkeys, phones, serviceAccounts, rawAppName, rawAppUrl, activityPage] =
    await Promise.all([
      appApproval.config(false).catch(() => null),
      session
        ? appApproval.listDevices({ userId: session.user.id, sid: session.data.sid, admin: isAdmin }).catch(() => null)
        : Promise.resolve(undefined),
      coreSettings.get<boolean>("freeipa.enable"),
      webauthn.listForUser({ userId: user.id }),
      phonesAvailable ? pwaDevices.list({ userId: user.id }, currentDeviceId) : Promise.resolve(null),
      personServiceAccounts.list({ userId: user.id, page: parsePagination({ page: 1, per_page: 100 }) }),
      coreSettings.get<string>("app.name"),
      coreSettings.get<string>("app.url"),
      // Match the history's first page so each recent sign-in links to a selectable entry.
      audit.listSelfServiceActivity({ userId: user.id, days: 30, pagination: { page: 1, perPage: 25 } }),
    ]);
  const now = new Date();
  // relative to the time of this answer, so the server and the first paint agree
  const recent = activityPage.items
    .filter((entry) => entry.action === "webauthn_credential.authenticate" || entry.action === "service_account_credential.authenticate")
    .slice(0, 3)
    .map((entry) => ({
      ...accountEvent(entry, t),
      time: dates.formatDateTimeRelative(entry.createdAt, { locale, timeZone, base: now }),
    }));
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
        user={accountUserView(user, t, now)}
        browser={describeBrowser(c.req.raw.headers)}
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
          isAdmin || availability === "configured"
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
        serviceAccounts={{
          count: serviceAccounts.total,
          expiring: serviceAccounts.items.some(
            ({ status, key }) =>
              status === "active" &&
              key?.state === "active" &&
              key.expiresAt &&
              Date.parse(key.expiresAt) - now.getTime() < KEY_ENDS_SOON_MS,
          ),
        }}
        connect={{ mcpEndpoint: cloudMcpResourceUri(rawAppUrl), cloudUrl: publicCloudOrigin(rawAppUrl) }}
        timeZone={timeZone}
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
