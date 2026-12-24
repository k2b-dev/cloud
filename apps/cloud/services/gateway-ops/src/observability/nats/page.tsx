import { type AuthContext, getDateConfig, getLocale } from "@k2b/cloud/server";
import { formatDateTime } from "@k2b/cloud/shared";
import { AdminLayout } from "@k2b/cloud/ssr";
import { ssr } from "../../config";
import { observabilityAdminNav } from "../_components/admin-nav";
import { readAttention } from "../_components/ObservabilityArea";
import { legacySyncNatsHref, natsQuery, selectedFacets } from "../_components/sync-nats-query";
import NatsScreen from "./_components/NatsScreen.island";
import { NatsQuerySchema, readNatsDiagnostics } from "./diagnostics";
import { natsMessages } from "./messages";
import { nodeReplicaStatus, replicaTone } from "./replica-status";
import { type NatsNotice, natsRows, toneStatus } from "./rows";

const PATH = "/admin/observability/infrastructure/nats";

/** NATS diagnostics on v2. The address holds the filters, the stream page and the open stream. */
export default ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const dateConfig = getDateConfig(c);
  const { t } = natsMessages.resolve([locale]);
  const url = new URL(c.req.url);
  const legacy = legacySyncNatsHref(PATH, url.searchParams);
  if (legacy) return c.redirect(legacy);

  // The filters' values come from the snapshot; read it with the filters the address names, then declare the list.
  const raw = selectedFacets(url.searchParams);
  const first = natsQuery(locale, { apps: [], namespaces: [] }, raw).parse(url.searchParams).state;
  const parsed = NatsQuerySchema.safeParse({
    app: first.filters.app,
    namespace: first.filters.namespace,
    resource: first.search,
    problems: first.filters.state === "problems" ? "true" : undefined,
    offset: url.searchParams.get("offset") ?? undefined,
    consumerOffset: url.searchParams.get("consumerOffset") ?? undefined,
    stream: url.searchParams.get("stream") || undefined,
  });
  const nats = parsed.success ? parsed.data : NatsQuerySchema.parse({});
  const [diagnostics, attention] = await Promise.all([readNatsDiagnostics(nats), readAttention()]);
  const { cluster, inventory } = diagnostics;
  const query = natsQuery(locale, inventory.facets, raw);
  const address = query.parse(url.searchParams);

  const { bytes, count, storage, stream: streamRow, consumer } = natsRows(locale);
  // Pages and the open stream keep the filters; a new filter drops them (see `listHref`).
  const href = (changes: Record<string, string | number | null>) => {
    const params = new URLSearchParams(url.searchParams);
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) params.delete(key);
      else params.set(key, String(value));
    }
    return `${PATH}${params.size ? `?${params}` : ""}`;
  };
  const known = (value: number | null) => (inventory.accountTotal === null ? null : value);

  const streams = inventory.streams.map((row) => streamRow(row, href({ stream: row.name, consumerOffset: null })));

  const clusterNotice: NatsNotice | null =
    cluster.status === "not_configured"
      ? { tone: "note", title: t.cluster, text: cluster.accessRequired ? t.accessEndpointHelp : t.notConfigured }
      : cluster.status !== "available"
        ? { tone: "warn", title: cluster.status === "partial" ? t.partial : t.unavailable, text: t.clusterIssue }
        : null;
  const inventoryNotice: NatsNotice | null =
    inventory.status !== "available"
      ? {
          tone: "warn",
          title: inventory.status === "partial" ? t.partial : t.unavailable,
          text: inventory.status === "not_configured" ? t.inventoryMissing : t.inventoryIssue,
        }
      : null;
  const issues = [...address.issues, ...(parsed.success ? [] : [{ param: "", value: parsed.error.issues[0]?.path.join(".") ?? "" }])];
  const ignored =
    issues.length > 0 ? issues.map((issue) => (issue.param ? `${issue.param}=${issue.value}` : issue.value)).join(", ") : null;
  const stream = nats.stream ?? null;

  return () => (
    <AdminLayout c={c} ui="v2" title={"NATS"}>
      <NatsScreen
        nav={observabilityAdminNav(c, locale, attention, "infrastructure")}
        facets={inventory.facets}
        state={address.state}
        ignored={ignored}
        sampledAt={formatDateTime(diagnostics.sampledAt, dateConfig)}
        refreshHref={href({})}
        clusterNotice={clusterNotice}
        nodes={cluster.nodes.map((row) => {
          const status = nodeReplicaStatus(row, cluster.nodes);
          return {
            id: row.id,
            name: row.name,
            version: row.version,
            state: { label: t[status], status: toneStatus[replicaTone(status)] },
            leader: row.meta?.leader ?? t.unknown,
            storage: storage(row.storage, row.maxStorage),
            memory: bytes(row.processMemory),
            streams: count(row.streams),
          };
        })}
        inventoryNotice={inventoryNotice}
        streams={streams}
        streamsTotal={`${count(known(inventory.total))}${inventory.accountTotal !== null && inventory.matchedTotal === null ? "+" : ""}`}
        facts={{
          problems: count(known(inventory.summary.problemStreams)),
          deadLetters: count(known(inventory.summary.deadLetterStreams)),
          replication: count(known(inventory.summary.replicationProblems)),
          partial: inventory.matchedTotal === null,
        }}
        offset={inventory.offset}
        nextOffset={inventory.nextOffset}
        firstHref={inventory.offset > 0 ? href({ offset: null, stream: null, consumerOffset: null }) : null}
        stream={
          stream
            ? {
                name: stream,
                row: streams.find((row) => row.name === stream) ?? null,
                consumers: inventory.consumers.map(consumer),
                firstHref: inventory.consumerOffset > 0 ? href({ consumerOffset: null }) : null,
                offset: inventory.consumerOffset,
                nextOffset: inventory.consumerNextOffset,
                closeHref: href({ stream: null, consumerOffset: null }),
              }
            : null
        }
      />
    </AdminLayout>
  );
});
