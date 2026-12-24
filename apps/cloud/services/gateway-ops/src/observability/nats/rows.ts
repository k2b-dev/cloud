import { formatBytes, formatNumber } from "@k2b/cloud/shared";
import { natsMessages } from "./messages";
import { replicaStatus, replicaTone } from "./replica-status";
import type { NatsConsumer, NatsStream } from "./service";

/** A worded state with its tone; no tone is a plain chip. */
export type Worded = { label: string; status: "ok" | "warn" | "bad" | null };
export type NatsNotice = { tone: "note" | "warn"; title: string; text?: string };

export type NatsNodeRow = {
  id: string;
  name: string;
  version: string;
  state: Worded;
  leader: string;
  storage: string;
  memory: string;
  streams: string;
};
export type NatsStreamRow = {
  name: string;
  kind: string;
  owner: { label: string; href: string } | null;
  messages: string;
  /** Messages of a dead-letter stream, worded and toned. */
  deadLetters: Worded | null;
  storage: string;
  retention: string;
  replicas: string;
  replicaState: Worded | null;
  consumers: string;
  problem: boolean;
  href: string;
};
export type NatsConsumerRow = { name: string; numbers: string; leader: string; replicas: Worded | null };

export const toneStatus = { ok: "ok", warning: "warn", error: "bad", neutral: null } as const;

export function natsRows(locale: string) {
  const { t } = natsMessages.resolve([locale]);
  const bytes = (value: number | null) => (value === null ? t.unknown : formatBytes(value, { locale }));
  const count = (value: number | null) => (value === null ? t.unknown : formatNumber(value, { locale }));
  const storage = (used: number | null, limit: number | null) => {
    const capacity = limit === null ? t.unknown : limit <= 0 ? t.unlimited : bytes(limit);
    if (used === null || limit === null || limit <= 0) return `${bytes(used)} / ${capacity}`;
    const percent = (used / limit) * 100;
    const percentLabel =
      percent > 0 && percent < 0.01 ? `< ${formatNumber(0.01, { locale, decimals: 2 })}` : formatNumber(percent, { locale, decimals: 2 });
    return `${bytes(used)} / ${capacity} (${percentLabel} %)`;
  };
  const replica = (value: Parameters<typeof replicaStatus>[0], expected: number | null): Worded | null => {
    const status = replicaStatus(value, expected);
    return status === null ? null : { label: t[status], status: toneStatus[replicaTone(status)] };
  };
  const stream = (row: NatsStream, href: string): NatsStreamRow => ({
    name: row.name,
    kind: row.kind,
    owner: row.sync
      ? {
          label: `${row.sync.namespace} / ${row.sync.owner} / ${row.sync.id}`,
          href: `/admin/observability/nats/sync?q=${encodeURIComponent(row.sync.id)}`,
        }
      : null,
    messages: count(row.messages),
    deadLetters: row.deadLetter ? { label: `${count(row.messages)} ${t.deadLetters}`, status: row.messages > 0 ? "warn" : null } : null,
    storage: storage(row.bytes, row.maxBytes),
    retention: row.maxAgeMs === null ? t.unknown : row.maxAgeMs === 0 ? t.unlimited : `${count(row.maxAgeMs / 1_000)} s`,
    replicas: String(row.replicas),
    replicaState: replica(row.cluster, row.replicas),
    consumers: count(row.consumers),
    problem: row.deadLetter && row.messages > 0,
    href,
  });

  const consumer = (row: NatsConsumer): NatsConsumerRow => ({
    name: row.name,
    numbers: t.consumerNumbers({
      pending: count(row.pending),
      ack: count(row.ackPending),
      redelivered: count(row.redelivered),
    }),
    leader: row.cluster?.leader ?? "",
    replicas: replica(row.cluster, null),
  });
  return { bytes, count, storage, stream, consumer };
}
