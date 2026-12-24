/**
 * The account activity's one declaration: which kind it shows (open approvals by default, the deliveries of
 * notifications, or the sign-in activity), and the filter of each kind. The SSR page and the island read and write the
 * address only through it; the server loads only the kind the address names.
 */
import type { NotificationDeliveryStatus } from "@k2b/cloud/contracts";
import { defineListQuery, field, type ListQuery, type ListQueryState, type ListQueryStateOf } from "@k2b/ui/v2/list-query";
import type { AccountMessages } from "./messages";
import { ACCOUNT_ACTIVITY_PATH } from "./paths";

export { ACCOUNT_ACTIVITY_PATH };

export type ActivityKind = "open" | "deliveries" | "sign-ins";
export type ActivityDays = 7 | 30 | 90;

const activityFields = (t: AccountMessages) => ({
  kind: field.choice({
    label: t.activityKind,
    common: true,
    multiple: false,
    required: "open",
    options: [
      { value: "open", label: t.openApprovals },
      { value: "deliveries", label: t.deliveries },
      { value: "sign-ins", label: t.signInActivity },
    ],
  }),
  status: field.choice({
    label: t.deliveryStatus,
    common: true,
    multiple: false,
    options: [
      { value: "delivered", label: t.delivered },
      { value: "pending", label: t.pending },
      { value: "sending", label: t.sending },
      { value: "deferred", label: t.waiting },
      { value: "failed", label: t.failed },
      { value: "suppressed", label: t.notSent },
    ],
  }),
  activityDays: field.choice({
    label: t.timeRange,
    common: true,
    multiple: false,
    options: [
      { value: "7", label: t.last7Days },
      { value: "30", label: t.last30Days },
      { value: "90", label: t.last90Days },
    ],
  }),
});

const common = (t: AccountMessages) =>
  ({
    key: "account-activity",
    // The services answer newest first; there is no other order.
    sort: { fixed: { field: "time", direction: "desc", label: t.newestFirst } },
    // `page` pages the entries, `app` narrows the open approvals to one app (a link from that app).
    pageParams: ["page", "app", "entry", "find", "list"],
  }) as const;

/** Every field of every kind: the server reads the whole address with it. */
export const activityQuery = (t: AccountMessages) => defineListQuery({ ...common(t), fields: activityFields(t) });

/** Navigation switches between the three sources. Only the chosen source owns the filter bar. */
export const activityQueryFor = (t: AccountMessages, kind: ActivityKind): ListQuery => {
  const { status, activityDays } = activityFields(t);
  const base = { ...common(t), pageParams: [...common(t).pageParams, "kind"] };
  return kind === "deliveries"
    ? defineListQuery({ ...base, fields: { status } })
    : defineListQuery({ ...base, fields: kind === "sign-ins" ? { activityDays } : {} });
};

export const activityStateFor = (t: AccountMessages, kind: ActivityKind, params: URLSearchParams): ListQueryState =>
  activityQueryFor(t, kind).parse(params).state;

export type ActivityState = ListQueryStateOf<ReturnType<typeof activityQuery>>;

export const activityKindOf = (state: ActivityState): ActivityKind => state.filters.kind;
export const activityDaysOf = (state: ActivityState): ActivityDays => {
  const value = state.filters.activityDays;
  return value === "7" ? 7 : value === "90" ? 90 : 30;
};
export const deliveryStatusOf = (state: ActivityState): NotificationDeliveryStatus | undefined => state.filters.status;

/** The address of the activity with `params` (from an old address) and the kind it names. */
export const activityHref = (kind: ActivityKind, params: URLSearchParams) => {
  const next = new URLSearchParams(params);
  next.delete("kind");
  if (kind !== "open") next.set("kind", kind);
  return next.size > 0 ? `${ACCOUNT_ACTIVITY_PATH}?${next}` : ACCOUNT_ACTIVITY_PATH;
};

/** Retain only the selected source's filters, never a selection from another page. */
export const activityParams = (t: AccountMessages, kind: ActivityKind, state: ListQueryState, page: number, app?: string) => {
  const params = activityQueryFor(t, kind).serialize(state);
  if (kind !== "open") params.set("kind", kind);
  if (kind === "open" && app) params.set("app", app);
  if (page > 1) params.set("page", String(page));
  return params;
};
