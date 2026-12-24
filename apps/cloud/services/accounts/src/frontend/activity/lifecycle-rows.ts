import { dates } from "@k2b/stdlib";
import type { DeletedAccountEntry, ReminderEntry } from "@/api/audit";
import type { DeletedRow } from "../deleted-accounts/DeletedAccountsScreen";
import type { ReminderRow } from "../reminders/RemindersScreen";

type Format = { locale: string; timeZone: string };

export const deletedRow = (entry: DeletedAccountEntry, page: number, format: Format): DeletedRow => ({
  id: entry.id,
  page,
  name: entry.displayName || entry.uid,
  uid: entry.uid,
  mail: entry.mail,
  provider: entry.previousProvider,
  profile: entry.previousProfile,
  reason: entry.reason,
  deleted: dates.formatDateTime(entry.deletedAt, format),
});

export const reminderRow = (entry: ReminderEntry, format: Format): ReminderRow => ({
  id: entry.id,
  name: entry.displayName || entry.uid || null,
  image:
    entry.userId && entry.avatarHash
      ? `/api/accounts/users/${encodeURIComponent(entry.userId)}/avatar?rev=${encodeURIComponent(entry.avatarHash)}`
      : undefined,
  status: entry.status,
  target: dates.formatDateTime(entry.targetExpiryAt, format),
  days: entry.thresholdDays,
  attempts: entry.attemptCount,
  lastAttempt: entry.lastAttemptAt ? dates.formatDateTime(entry.lastAttemptAt, format) : null,
  error: entry.lastError,
});
