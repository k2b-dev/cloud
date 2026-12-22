import type { NotificationBatch, NotificationBatchRecipient } from "@k2b/cloud/services";
import { formatNumber } from "@k2b/cloud/shared";
import { dates } from "@k2b/stdlib";
import type { AccountsMessages } from "../messages";
import type { RecipientRow } from "./NotificationScreen";
import type { BatchRow } from "./NotificationsScreen";

type Format = { locale: string; timeZone: string; t: AccountsMessages };

export const batchRow = (
  entry: Pick<
    NotificationBatch,
    "id" | "subject" | "status" | "lastError" | "deliverableCount" | "targetCount" | "sentCount" | "errorCount" | "createdAt"
  >,
  { locale, timeZone, t }: Format,
): BatchRow => {
  const number = (value: number) => formatNumber(value, { locale });
  return {
    id: entry.id,
    subject: entry.subject,
    note: entry.lastError ?? t.emailBatch,
    status: entry.status,
    recipients: t.deliverableRatio({ deliverable: number(entry.deliverableCount), total: number(entry.targetCount) }),
    sent: number(entry.sentCount),
    sentCount: entry.sentCount,
    deliverableCount: entry.deliverableCount,
    deliverable: number(entry.deliverableCount),
    errors: number(entry.errorCount),
    hasErrors: entry.errorCount > 0,
    created: dates.formatDateTime(entry.createdAt, { locale, timeZone }),
  };
};

export const recipientRow = (entry: NotificationBatchRecipient, { locale, timeZone, t }: Format): RecipientRow => {
  // Recipients count bounced mail as sent; the mail's own state keeps that difference visible.
  const mailLabel = (status: NonNullable<NotificationBatchRecipient["outgoingMailStatus"]>) =>
    ({ queued: t.queued, sending: t.sending, sent: t.sent, failed: t.failed, bounced: t.bounced, cancelled: t.cancelled })[status];

  return {
    userId: entry.userId,
    name: entry.displayName || entry.uid,
    image: entry.avatarHash
      ? `/api/accounts/users/${encodeURIComponent(entry.userId)}/avatar?rev=${encodeURIComponent(entry.avatarHash)}`
      : undefined,
    uid: entry.uid,
    email: entry.recipient ?? "–",
    source: `${entry.provider === "ipa" ? "FreeIPA" : t.local} · ${entry.profile === "guest" ? t.guest : t.user}`,
    status: entry.status,
    mail:
      entry.outgoingMailStatus && entry.outgoingMailStatus !== "sent"
        ? {
            label: t.outgoingMailStatus({ status: mailLabel(entry.outgoingMailStatus) }),
            bad: ["failed", "bounced", "cancelled"].includes(entry.outgoingMailStatus),
          }
        : null,
    attempts: entry.attemptCount,
    sent: entry.sentAt ? dates.formatDateTime(entry.sentAt, { locale, timeZone }) : "–",
    error: entry.error,
  };
};
