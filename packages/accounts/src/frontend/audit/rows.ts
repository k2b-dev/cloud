import type { AuditEvent, AuditOutcome } from "@k2b/cloud/services";
import { principalLabel } from "@k2b/cloud/shared";
import { dates } from "@k2b/stdlib";
import type { AccountsMessages } from "../messages";
import { actionLabel } from "./audit-labels";

/** One audit event as the list shows it, worded and dated on the server, so the first picture and the live page agree. */
export type AuditRow = {
  id: string;
  /** The day the event belongs to ("Heute", "Gestern", "18. Nov. 2026") and its time on that day. */
  day: string;
  time: string;
  actor: { label: string; userId: string | null; provider: string | null };
  action: { label: string; code: string };
  target: { label: string; kind: string; type: string | null; href: string | null };
  outcome: AuditOutcome;
  reason: string | null;
};

/** A user whose name the server looked up, because the event recorded only the user's ID. */
export type NamedUser = { userId: string; name: string };

export const auditRows = (
  events: readonly AuditEvent[],
  context: {
    t: AccountsMessages;
    locale: string;
    timeZone: string;
    names: readonly NamedUser[];
    now: Date;
    today: string;
    yesterday: string;
  },
): AuditRow[] => {
  const { t, locale, timeZone } = context;
  const nameOf = (userId: string) => context.names.find((entry) => entry.userId === userId)?.name;
  const actorLabel = (actor: AuditEvent["actor"]) => {
    if (!actor.userId) return actor.uid ?? t.system;
    const displayName = actor.uid ?? nameOf(actor.userId);
    return principalLabel({ principal: { type: "user", userId: actor.userId }, displayName }, locale);
  };
  const targetLabel = (target: AuditEvent["target"]) =>
    target.type === "user"
      ? principalLabel({ principal: { type: "user", userId: target.id ?? "" }, displayName: target.label }, locale)
      : target.type === "group"
        ? principalLabel({ principal: { type: "group", groupId: target.id ?? "" }, displayName: target.label }, locale)
        : target.type === "service_account"
          ? principalLabel({ principal: { type: "service_account", serviceAccountId: target.id ?? "" }, displayName: target.label }, locale)
          : (target.label ?? target.id ?? "–");
  const targetKind = (type: string | null) =>
    type === "user" ? t.userTarget : type === "group" ? t.groupTarget : type === "ai_approval" ? t.approvalTarget : (type ?? t.targetType);
  // Reuse the two formatters for the page. A calendar day can be 23 or 25 hours in the reader's zone.
  const day = new Intl.DateTimeFormat(locale, { timeZone, year: "numeric", month: "short", day: "numeric" });
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" });
  const today = day.format(context.now);
  const yesterday = day.format(dates.addDays(context.now, -1, { timeZone }));
  return events.map((event) => {
    const instant = new Date(event.createdAt);
    const date = day.format(instant);
    return {
      id: String(event.id),
      day: date === today ? context.today : date === yesterday ? context.yesterday : date,
      time: clock.format(instant),
      actor: {
        label: actorLabel(event.actor),
        userId: event.actor.userId,
        provider: event.actor.provider === "ipa" ? "FreeIPA" : event.actor.provider === "local" ? t.local : event.actor.provider,
      },
      action: { label: actionLabel(event.action, t), code: event.action },
      target: {
        label: targetLabel(event.target),
        kind: targetKind(event.target.type),
        type: event.target.type,
        href:
          event.target.type === "user" && event.target.id
            ? `/app/accounts/users/${event.target.id}`
            : event.target.type === "group" && event.target.id
              ? `/app/accounts/groups/${event.target.id}`
              : null,
      },
      outcome: event.outcome,
      reason: event.reason ?? event.errorMessage,
    };
  });
};

/** The mark of what an event was done to, in the colour of its kind: a person, a group, an agent, an approval. */
export const targetMark = (type: string | null): { icon: string; color?: string } =>
  type === "user"
    ? { icon: "user", color: "#2563eb" }
    : type === "group"
      ? { icon: "users-group", color: "#7c3aed" }
      : type === "service_account" || type === "service_account_credential"
        ? { icon: "robot", color: "#0e7490" }
        : type === "ai_approval"
          ? { icon: "checks", color: "#8e1b6f" }
          : { icon: "target" };
