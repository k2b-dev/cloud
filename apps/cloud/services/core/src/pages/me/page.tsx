import { type AuthContext, getLocale, isAppSessionActor, loadPendingApprovals } from "@k2b/cloud/server";
import { accountsAppService, coreSettings, readAccountCategoryPolicy, webauthn } from "@k2b/cloud/services";
import { screenPreferences } from "@k2b/cloud/services/screen-preferences";
import { sharedWorkstationIdleSeconds } from "@k2b/cloud/services/session/shared-workstation";
import { groupDisplayName, readThemePreferenceFromCookieHeader } from "@k2b/cloud/shared";
import { Layout } from "@k2b/cloud/ssr";
import { dates } from "@k2b/stdlib";
import { keyboardPlatform } from "@k2b/ui";
import { ssr } from "../../config";
import { accountCategoryWords, accountRoles, accountUserView } from "./account-view";
import { type AccountMessages, accountMessages } from "./messages";
import ProfileScreen from "./ProfileScreen.island";
import { profileActionsUser } from "./profile-actions-user";

// The page shell starts warning about an expiry 14 days ahead; the notice here only turns
// urgent from the same point, so an account with a distant expiry reads as a fact.
const EXPIRY_WARNING_DAYS = 14;

const accountExpiryNotice = (expiresAt: string, t: AccountMessages) => {
  const days = Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 86_400_000);
  if (days < 0) return { title: t.accountExpired, tone: "bad" } as const;
  return {
    title: days === 0 ? t.accountExpiresToday : t.accountExpiresIn({ count: days }),
    tone: days <= EXPIRY_WARNING_DAYS ? "warn" : "note",
  } as const;
};

const formatAddress = (address: {
  street: string | null;
  postalCode: string | null;
  city: string | null;
  state: string | null;
}): string | null => {
  const parts = [address.street, [address.postalCode, address.city].filter(Boolean).join(" "), address.state].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : null;
};

export default ssr<AuthContext>(async (c) => {
  const user = c.get("user");
  const locale = getLocale(c);
  const { t } = accountMessages.resolve([locale]);
  // Only a browser session can mark its browser as a shared workstation; the mobile app's phone never is one.
  const browserSession = !isAppSessionActor(c.get("actor"));
  // Every read of the first view is independent of the others: one round.
  const [
    categoryPolicy,
    rawAppName,
    freeIpaEnabledRaw,
    requestsEnabled,
    pendingRequest,
    approvals,
    passkeys,
    screen,
    memberships,
    idleSeconds,
    extensionDays,
  ] = await Promise.all([
    readAccountCategoryPolicy(),
    coreSettings.get<string>("app.name"),
    coreSettings.get<boolean>("freeipa.enable"),
    user.provider === "local" ? accountsAppService.accountRequest.isEnabled() : Promise.resolve(false),
    user.provider === "local" ? accountsAppService.accountRequest.getPendingForUser({ userId: user.id }) : Promise.resolve(null),
    loadPendingApprovals(c, {}),
    webauthn.listForUser({ userId: user.id }),
    screenPreferences.get(user.id),
    accountsAppService.user.group.named({ userId: user.id }),
    browserSession ? sharedWorkstationIdleSeconds() : Promise.resolve(null),
    coreSettings.get<number>(
      user.provider === "ipa"
        ? "user.account.ipa_expires_days"
        : user.profile === "guest"
          ? "user.account.local_guest_expires_days"
          : "user.account.local_user_expires_days",
    ),
  ]);
  const appName = rawAppName || "Cloud";
  const freeIpaEnabled = Boolean(freeIpaEnabledRaw);
  const platform = keyboardPlatform(c.req.header("User-Agent") ?? "");
  const sharedWorkstation = idleSeconds === null ? undefined : { userId: user.id, minutes: Math.round(idleSeconds / 60) };
  // A local account may ask for a FreeIPA account while the installation takes requests, and may always withdraw one.
  const freeIpaOffered =
    user.provider === "local" && ((requestsEnabled && freeIpaEnabled && categoryPolicy.freeipa.enabled) || pendingRequest !== null);
  // by name in the person's language; the database orders by its own rules
  const collator = new Intl.Collator(locale, { numeric: true });
  const groups = memberships.map((group) => groupDisplayName(group, locale)).sort(collator.compare);
  const action = c.req.query("action");
  const expiryNotice = user.accountExpires ? accountExpiryNotice(user.accountExpires, t) : null;
  const address = formatAddress(user.ipa?.address ?? { street: null, postalCode: null, city: null, state: null });

  const formatted = (value: string | null | undefined, fallback: string) => (value ? dates.formatDate(value, { locale }) : fallback);
  const now = new Date();
  const lastPasskey = passkeys
    .flatMap(({ name, lastUsedAt }) => (lastUsedAt ? [{ name, lastUsedAt }] : []))
    .sort((a, b) => Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt))[0];
  const theme = readThemePreferenceFromCookieHeader(c.req.header("Cookie"));
  const roles = accountRoles(user, t);

  return () => (
    <Layout c={c} fullWidth ui="v2" title={[{ title: t.start, href: "/" }, { title: t.account, href: "/me" }, { title: t.profile }]}>
      <ProfileScreen
        user={accountUserView(user, t, now)}
        actionsUser={profileActionsUser(user)}
        appName={appName}
        freeIpaEnabled={freeIpaEnabled}
        extendHint={action === "extend"}
        expiry={
          expiryNotice && user.accountExpires
            ? {
                title: expiryNotice.title,
                tone: expiryNotice.tone,
                before: t.extendBefore({ date: dates.formatDate(user.accountExpires, { locale }) }),
              }
            : null
        }
        extension={user.accountExpires && extensionDays > 0 ? { expires: user.accountExpires, days: extensionDays } : null}
        groups={groups}
        freeIpa={
          freeIpaOffered
            ? { pendingSince: pendingRequest ? dates.formatDate(pendingRequest.createdAt.toISOString(), { locale }) : null }
            : null
        }
        limitedAccess={user.provider === "ipa" && user.profile === "guest"}
        personal={[
          { label: t.email, value: user.mail ?? t.notSet },
          { label: t.firstName, value: user.givenname || t.notSet },
          { label: t.lastName, value: user.sn || t.notSet },
          {
            label: t.accountType,
            value: [accountCategoryWords(user, categoryPolicy.login.label, t), ...roles, !user.accountExpires && t.noExpiry]
              .filter(Boolean)
              .join(" · "),
          },
          ...(user.accountExpires ? [{ label: t.validUntil, value: dates.formatDate(user.accountExpires, { locale }) }] : []),
        ]}
        contacts={
          user.provider === "ipa"
            ? [
                { label: t.phone, value: user.ipa?.phone ?? t.notSet },
                ...(user.ipa?.mobile && user.ipa.mobile !== user.ipa.phone ? [{ label: t.mobile, value: user.ipa.mobile }] : []),
                ...(user.ipa?.employeeType ? [{ label: t.employeeType, value: user.ipa.employeeType }] : []),
                { label: t.address, value: address ?? t.notSet },
                ...(user.ipa?.passwordExpires
                  ? [{ label: t.passwordExpiry, value: formatted(user.ipa.passwordExpires, t.notApplicable) }]
                  : []),
                { label: t.sshKeys, value: t.configuredKeys({ count: user.ipa?.sshPublicKeys.length ?? 0 }) },
              ]
            : []
        }
        screen={{ timerSeconds: screen.privacyTimerSeconds, theme, platform, sharedWorkstation }}
        waiting={approvals.count}
        requests={approvals.items.slice(0, 2).map((item) => ({
          id: item.id,
          title: item.requester.title || item.sentence.split("\n")[0] || item.app.name,
          app: item.app.name,
          canApprove: item.canApprove !== false,
        }))}
        passkeys={passkeys.length}
        lastPasskey={
          lastPasskey?.lastUsedAt
            ? { name: lastPasskey.name, when: dates.formatDateTimeRelative(lastPasskey.lastUsedAt, { locale, base: now }) }
            : null
        }
      />
    </Layout>
  );
});
