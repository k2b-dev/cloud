import type { NotificationDeliveryStatus } from "@k2b/cloud/contracts";
import { ApprovalListQuerySchema } from "@k2b/cloud/contracts/approvals";
import { type AuthContext, auth, getDateConfig, getLocale, loadPendingApprovals, resolveHistoryActors } from "@k2b/cloud/server";
import { audit, logger, notifications } from "@k2b/cloud/services";
import { countPending } from "@k2b/cloud/services/approvals";
import { getLocalizedRuntimeContext, Layout } from "@k2b/cloud/ssr";
import { dates } from "@k2b/stdlib";
import { HTTPException } from "hono/http-exception";
import { ssr } from "../../config";
import ActivityScreen, { type ActivityScreenProps } from "./ActivityScreen.island";
import { accountEvent } from "./activity-labels";
import { activityDaysOf, activityKindOf, activityOutcomeOf, activityQuery, activityStateFor, deliveryStatusOf } from "./activity-query";
import { accountMessages } from "./messages";
import { notificationChannelMeta, notificationErrorText, notificationStatusMeta } from "./notification-ui";

const log = logger("account-activity");

const parsePositiveInt = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

/** A delivery's state as a word with its meaning: delivered is ok, failed is bad, a held or waiting one waits. */
const deliveryTone = (status: NotificationDeliveryStatus): "ok" | "warn" | "bad" | undefined =>
  status === "delivered" ? "ok" : status === "failed" ? "bad" : status === "suppressed" ? undefined : "warn";

/** How many entries a page of the history and of the notifications holds. */
const PER_PAGE = 25;

/**
 * `/me/activity`: the history of the account, the deliveries of its notifications, or its open approvals (the default),
 * as the address names them. Only the entries of the named tab are read, and how many approvals wait.
 */
export default ssr<AuthContext>(async (c) => {
  const user = c.get("user");
  const locale = getLocale(c);
  const { t } = accountMessages.resolve([locale]);
  const { state } = activityQuery(t).parse(new URL(c.req.url).searchParams);
  const kind = activityKindOf(state);
  // An unknown or malformed app filter shows every app instead of an error page.
  const app = ApprovalListQuerySchema.shape.app.safeParse(c.req.query("app")).data;
  const page = parsePositiveInt(c.req.query("page"), 1);
  const all = c.req.query("list") === "all";
  const dateConfig = getDateConfig(c);
  const now = new Date();
  const today = dates.formatDateKey(now, dateConfig);
  const yesterday = dates.formatDateKey(dates.addDays(now, -1, dateConfig), dateConfig);
  const stamp = (instant: string) => {
    const dayKey = dates.formatDateKey(instant, dateConfig);
    return {
      dayKey,
      day: dayKey === today ? t.todayLabel : dayKey === yesterday ? t.yesterdayLabel : dates.formatDate(instant, dateConfig),
      time: dates.formatTime(instant, dateConfig),
    };
  };
  const appsById = () => new Map(getLocalizedRuntimeContext(c).apps.map((entry) => [entry.id, entry]));
  /** The page of the address, or the last one when the list has become shorter than the address. */
  const readPage = async <T extends { total: number }>(read: (page: number) => Promise<T>) => {
    const found = await read(page);
    const pages = Math.max(1, Math.ceil(found.total / PER_PAGE));
    return page > pages ? { ...(await read(pages)), page: pages, pages } : { ...found, page, pages };
  };

  const loadContent = async (): Promise<ActivityScreenProps["content"]> => {
    if (kind === "open") {
      const approvals = await loadPendingApprovals(c, app ? { app } : {});
      return {
        kind,
        app,
        approvals,
        all,
        rows: approvals.items.map((item) => ({
          id: item.id,
          at: item.createdAt,
          ...stamp(item.createdAt),
          title: item.requester.title || item.sentence.split("\n")[0] || item.app.name,
          source: item.app.name,
          outcome: { label: item.canApprove === false ? t.otherReviewer : t.reviewRequest },
          icon: item.canApprove === false ? "clock" : "file-check",
          color: item.canApprove === false ? undefined : "#b45309",
          detail: null,
          href: null,
        })),
      };
    }
    if (kind === "deliveries") {
      const history = await readPage((page) =>
        notifications.user.history.list({ userId: user.id, page, perPage: PER_PAGE, status: deliveryStatusOf(state), locale }),
      );
      const apps = appsById();
      return {
        kind,
        problems: { failed: history.failed, denied: 0 },
        total: history.total,
        page: history.page,
        pages: history.pages,
        rows: history.items.map((item) => ({
          id: item.id,
          at: item.createdAt,
          ...stamp(item.createdAt),
          title: item.title,
          href: item.targetHref,
          source: `${apps.get(item.appId)?.name ?? item.appId} · ${item.label} · ${notificationChannelMeta(item.channel, locale).label}`,
          icon: (apps.get(item.appId)?.icon ?? "ti ti-bell").replace(/^ti ti-/, ""),
          color: apps.get(item.appId)?.appearance?.accent,
          outcome: { label: notificationStatusMeta(item.status, locale).label, tone: deliveryTone(item.status) },
          // the reason of a failure only; where a delivery went is not news to the person
          detail:
            item.status === "failed"
              ? (notificationErrorText(item.errorCode, item.errorMessage, locale) ?? t.deliveryFailedReasonUnknown)
              : item.channel === "none"
                ? t.noDeliveryChannel
                : null,
        })),
      };
    }
    const activity = await readPage((page) =>
      audit.listSelfServiceActivity({
        userId: user.id,
        days: activityDaysOf(state),
        outcome: activityOutcomeOf(state),
        pagination: { page, perPage: PER_PAGE },
      }),
    );
    const actors = await resolveHistoryActors(
      activity.items.map(({ account }) => (account ? { account, personId: user.id } : {})),
      { locale },
    );
    return {
      kind,
      problems: activity.outcomes,
      total: activity.total,
      page: activity.page,
      pages: activity.pages,
      rows: activity.items.map((entry, index) => ({
        ...accountEvent(entry, t),
        via: actors[index] ?? undefined,
        ...stamp(entry.createdAt),
        profile: entry.action.startsWith("accounts.") && entry.action !== "accounts.user.change_own_password",
      })),
    };
  };
  /** How many approvals wait, for the tab of the approvals; a hint, so the page shows the rest without it. */
  const countWaiting = async (): Promise<number | undefined> => {
    try {
      const authority = auth.getAuthority(c);
      return (await countPending({ approverUserId: user.id, roleContext: { kind: "request", authority } })).total;
    } catch (error) {
      log.warn("Open approvals could not be counted", { error });
      return undefined;
    }
  };
  // A list that cannot be read keeps the page: its tabs and filters stay, and the list says so with a way to try again.
  const [content, counted] = await Promise.all([
    loadContent().catch((error: unknown): ActivityScreenProps["content"] => {
      if (error instanceof HTTPException) throw error;
      log.error("Account activity could not be read", { kind, error });
      return { kind, failed: true, rows: [], page, app, all };
    }),
    kind === "open" ? undefined : countWaiting(),
  ]);
  const waiting = content.kind === "open" && !content.failed ? content.approvals.count + content.approvals.elsewhere : counted;

  return () => (
    <Layout c={c} fullWidth ui="v2" title={[{ title: t.start, href: "/" }, { title: t.account, href: "/me" }, { title: t.activity }]}>
      <ActivityScreen
        state={activityStateFor(t, kind, new URL(c.req.url).searchParams)}
        content={content}
        waiting={waiting}
        entry={c.req.query("entry") || undefined}
        find={c.req.query("find") ?? ""}
      />
    </Layout>
  );
});
