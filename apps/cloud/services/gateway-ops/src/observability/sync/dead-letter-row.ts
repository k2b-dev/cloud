import { formatDateTime, formatNumber } from "@k2b/cloud/shared";
import type { DateContext } from "@k2b/stdlib";
import type { DeadLetterTarget } from "./_components/dead-letter-actions";
import type { SyncDeadLetterPage, SyncDeadLetterRow } from "./service";

export const STORE_LIMIT = 20;
export type StoreSelector = Pick<SyncDeadLetterRow, "appId" | "kind" | "store">;
export type SyncDeadLetterView = DeadLetterTarget & {
  key: string;
  appName: string;
  attempts: string;
  failedAt: string;
  reason: string;
  preview: string;
  href: string;
};

export const keyOf = (target: DeadLetterTarget) => `${target.appId}/${target.kind}/${target.store}/${target.messageId}`;

/** The address belongs to the broker page that returned the entry. Its sequence identifies the retained copy. */
export function deadLetterRow(
  entry: SyncDeadLetterPage["store"]["entries"][number],
  store: StoreSelector & { appName: string },
  dateConfig: DateContext,
  base: URLSearchParams,
): SyncDeadLetterView {
  const params = new URLSearchParams(base);
  params.set("storeApp", store.appId);
  params.set("store", store.store);
  params.set("kind", store.kind);
  params.set("message", entry.messageId);
  if (entry.streamSequence === undefined) params.delete("sequence");
  else params.set("sequence", String(entry.streamSequence));
  const target = {
    kind: store.kind,
    appId: store.appId,
    store: store.store,
    messageId: entry.messageId,
    tenantId: entry.tenantId,
    consumer: entry.consumer,
    replayAvailable: entry.replayAvailable,
  };
  return {
    ...target,
    key: keyOf(target),
    appName: store.appName,
    attempts: formatNumber(entry.attempts, { locale: dateConfig.locale }),
    failedAt: entry.failedAt ? formatDateTime(entry.failedAt, dateConfig) : "—",
    reason: entry.error ? `${entry.reason} — ${entry.error}` : entry.reason,
    preview: entry.dataPreview,
    href: `/admin/observability/nats/sync?${params}`,
  };
}
