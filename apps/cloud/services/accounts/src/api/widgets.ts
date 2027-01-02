import type { DashboardWidgetSize, WidgetBlock, WidgetResponse } from "@k2b/cloud/contracts";
import { hasRole } from "@k2b/cloud/contracts";
import { type AuthContext, auth, getLocale, getWidgetRequest } from "@k2b/cloud/server";
import { accountsAppService } from "@k2b/cloud/services";
import { i18n } from "@k2b/stdlib";
import { type Context, Hono } from "hono";

const widgetMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      allClear: "All clear",
      allClearDescription: "No pending requests and no credentials are about to expire",
      pendingRequest: "Pending request",
      pendingRequests: "Pending requests",
      needsReview: "needs review",
      open: "Open",
      expiring: ({ count }: { count: number }) =>
        i18n.plural(count, "en", { one: "1 account expires within 30 days", other: `${count} accounts expire within 30 days` }),
      expiryBreakdown: ({ ipa, local, guests }: { ipa: number; local: number; guests: number }) =>
        `${ipa} FreeIPA · ${local} local · ${guests} guest`,
      accounts: "Accounts",
      groups: "Groups",
      queue: "Queue",
      adminQueue: "Admin queue",
      review: "Review",
      wantsAccount: ({ when }: { when: string }) => `wants an account · ${when}`,
      pendingHeadline: ({ count }: { count: number }) =>
        i18n.plural(count, "en", { one: "1 account request waits", other: `${count} account requests wait` }),
    },
    de: {
      allClear: "Alles erledigt",
      allClearDescription: "Keine offenen Anfragen und keine Zugangsdaten, die bald ablaufen",
      pendingRequest: "Offene Anfrage",
      pendingRequests: "Offene Anfragen",
      needsReview: "zu prüfen",
      open: "Offen",
      expiring: ({ count }) =>
        i18n.plural(count, "de", {
          one: "1 Konto läuft innerhalb von 30 Tagen ab",
          other: `${count} Konten laufen innerhalb von 30 Tagen ab`,
        }),
      expiryBreakdown: ({ ipa, local, guests }) => `${ipa} FreeIPA · ${local} lokal · ${guests} Gast`,
      accounts: "Konten",
      groups: "Gruppen",
      queue: "Aufgaben",
      adminQueue: "Administrationsaufgaben",
      review: "Prüfen",
      wantsAccount: ({ when }) => `möchte ein Konto · ${when}`,
      pendingHeadline: ({ count }) => i18n.plural(count, "de", { one: "1 Kontoanfrage wartet", other: `${count} Kontoanfragen warten` }),
    },
  },
});

type AdminQueueSummary = Awaited<ReturnType<typeof accountsAppService.dashboard.get>>;

/**
 * The admin queue in one widget size. Small shows what needs action first: the pending requests, else the accounts
 * that expire soon, else the all-clear. Medium adds the totals; large shows both findings with their details.
 */
/** A pending request as the widget shows it: who asks, and when. */
export type AdminQueueRequest = { name: string; createdAt: string };

export const adminQueueWidgetBody = (
  summary: AdminQueueSummary,
  size: DashboardWidgetSize,
  locale: string,
  requests: readonly AdminQueueRequest[] = [],
): WidgetResponse => {
  const { t } = widgetMessages.resolve([locale]);
  const expiring = summary.ipaExpiring30d + summary.localUserExpiring30d + summary.localGuestExpiring30d;
  const large = size === "large";
  const blocks: WidgetBlock[] = [];

  if (summary.openRequests === 0 && expiring === 0) {
    blocks.push({
      kind: "hero",
      icon: "ti ti-circle-check",
      tone: "emerald",
      title: t.allClear,
      subtitle: large ? t.allClearDescription : undefined,
    });
  }
  // who asks, each with "Prüfen", where the widget has the room; the count alone where it has not
  if (summary.openRequests > 0 && requests.length > 0 && size !== "small") {
    const when = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
    blocks.push({
      kind: "list",
      items: requests.map((request) => ({
        label: request.name,
        meta: t.wantsAccount({ when: when.format(new Date(request.createdAt)) }),
        person: { name: request.name },
        action: { label: t.review, href: "/app/accounts/requests" },
      })),
    });
  } else if (summary.openRequests > 0) {
    blocks.push({
      kind: "stat",
      grow: true,
      value: summary.openRequests,
      label: summary.openRequests === 1 ? t.pendingRequest : t.pendingRequests,
      sub: t.needsReview,
      valueClass: "text-amber-600 dark:text-amber-400",
      accent: { tone: "amber", icon: "ti ti-clock", text: t.open },
    });
  }
  if (expiring > 0 && (large || summary.openRequests === 0)) {
    blocks.push({
      kind: "status",
      tone: "warn",
      grow: !large,
      title: t.expiring({ count: expiring }),
      message: large
        ? t.expiryBreakdown({ ipa: summary.ipaExpiring30d, local: summary.localUserExpiring30d, guests: summary.localGuestExpiring30d })
        : undefined,
      icon: "ti ti-calendar-due",
    });
  }
  if (size !== "small") {
    blocks.push({
      kind: "pills",
      pills: [
        { label: t.accounts, value: summary.ipaAccountsTotal + summary.localAccountsTotal },
        { label: t.groups, value: summary.groupsTotal },
        ...(summary.openRequests > 0 ? [{ label: t.queue, value: summary.openRequests, tone: "amber" as const }] : []),
      ],
    });
  }

  return {
    title: t.adminQueue,
    icon: "ti ti-users-group",
    href: "/app/accounts",
    ...(summary.openRequests > 0 ? { headline: t.pendingHeadline({ count: summary.openRequests }) } : {}),
    blocks,
  };
};

/** Admin queue widget — pending account requests and accounts expiring soon; `403` for everyone but admins. */
export const adminQueueWidgetHandler = async (c: Context<AuthContext>) => {
  // The route also answers somebody who did not sign in.
  const user = c.get("actor") ? auth.getCaller(c).person : null;
  if (!user || !hasRole(user, "admin")) return c.body(null, 403);
  const { size } = getWidgetRequest(c);
  const summary = await accountsAppService.dashboard.get();
  // the first few pending requests, only where they are shown: one bounded read
  const requests =
    summary.openRequests > 0 && size !== "small"
      ? (
          await accountsAppService.accountRequest.list({
            access: { userId: user.id, isAdmin: true },
            pagination: { page: 1, perPage: size === "large" ? 6 : 3 },
            filter: { status: "pending" },
          })
        ).items.map((request) => ({
          name: request.displayName || `${request.firstName} ${request.lastName}`.trim() || request.email,
          createdAt: request.createdAt,
        }))
      : [];
  return c.json(adminQueueWidgetBody(summary, size, getLocale(c), requests));
};

const app = new Hono<AuthContext>().use(auth.requireRole("*")).get("/admin-queue", adminQueueWidgetHandler);

export default app;
