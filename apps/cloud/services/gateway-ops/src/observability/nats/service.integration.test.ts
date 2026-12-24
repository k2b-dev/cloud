import { expect, test } from "bun:test";
import { connectTestNats, testFor, testSyncNamespace } from "../../../../../../../scripts/fixtures/test-infra";
import { natsMetricSamples } from "./metrics";
import { nodeReplicaStatus } from "./replica-status";
import {
  getNatsClusterDiagnostics,
  getNatsDiagnostics,
  getNatsInventorySummary,
  natsAccountDiagnosticsConfig,
  natsDiagnosticsConfig,
} from "./service";

// A dedicated NATS system account is not part of the shared test infrastructure.
test.skip("dedicated system identity sees the cluster while the application identity cannot", async () => {
  const config = await natsDiagnosticsConfig();
  const cluster = await getNatsClusterDiagnostics(config);
  expect(cluster.status).toBe("available");
  expect(cluster.nodes.every((node) => node.processMemory !== null && node.processMemory > 0)).toBe(true);
  expect(cluster.nodes.length).toBeGreaterThanOrEqual(3);
  expect(cluster.nodes.every((node) => node.jetstreamEnabled && node.meta?.leader)).toBe(true);
  expect(cluster.nodes.map((node) => nodeReplicaStatus(node, cluster.nodes))).toEqual(Array(cluster.nodes.length).fill("synchronized"));
  const metrics = natsMetricSamples(cluster, { status: "not_configured", streams: [], total: null, sampledAt: new Date().toISOString() });
  const replicaMetrics = metrics.filter((metric) => metric.name === "cloud_nats_meta_replicas_unhealthy");
  expect(replicaMetrics).toHaveLength(cluster.nodes.length);
  expect(replicaMetrics.every((metric) => metric.value === 0)).toBe(true);
  const unprivileged = await getNatsClusterDiagnostics({ ...config, admin: config.application });
  expect(unprivileged.status).toBe("unavailable");
  expect(unprivileged.nodes).toEqual([]);
}, 10_000);

const integration = testFor("nats");
integration(
  "real account inventory exposes only metadata and consumer counters, preserving existing streams",
  async () => {
    const namespace = testSyncNamespace("nats-diagnostics");
    const name = `S6_QD_${crypto.randomUUID().replaceAll("-", "")}`;
    const subject = `${namespace}.work`;
    const connection = await connectTestNats({ timeout: 1500, reconnect: false });
    const config = { admin: { servers: [] }, application: natsAccountDiagnosticsConfig().application };
    let created = false;
    try {
      // Exercise up to three replicas on the advertised cluster, regardless of how this test was selected.
      const replicas = Math.min(3, new Set(connection.info?.connect_urls).size || 1);
      const create = await connection.request(
        `$JS.API.STREAM.CREATE.${name}`,
        JSON.stringify({
          name,
          subjects: [subject],
          storage: "file",
          num_replicas: replicas,
          metadata: { "sync.namespace": namespace, "sync.owner": "diagnostics-test", "sync.kind": "queue", "sync.id": "work" },
        }),
      );
      expect(create.json<{ error?: unknown }>().error).toBeUndefined();
      created = true;
      const consumer = await connection.request(
        `$JS.API.CONSUMER.DURABLE.CREATE.${name}.fixture`,
        JSON.stringify({
          stream_name: name,
          config: { durable_name: "fixture", ack_policy: "explicit", deliver_policy: "all" },
        }),
      );
      expect(consumer.json<{ error?: unknown }>().error).toBeUndefined();
      await connection.request(subject, JSON.stringify({ sensitive: "never returned by diagnostics" }));
      const summary = await getNatsInventorySummary(config);
      expect(summary.status).toBe("available");
      expect(summary.streams.find((stream) => stream.name === name)).toMatchObject({
        messages: 1,
        consumers: 1,
        replicas,
        deadLetter: true,
        sync: { namespace, owner: "diagnostics-test" },
      });
      const result = await getNatsDiagnostics({ consumerStream: name }, config);
      expect(result.inventory.status).toBe("available");
      expect(result.inventory.consumers).toMatchObject([{ name: "fixture", pending: 1, ackPending: 0 }]);
      expect(JSON.stringify(result)).not.toContain("never returned by diagnostics");
    } finally {
      if (created) {
        const deleted = await connection.request(`$JS.API.STREAM.DELETE.${name}`);
        expect(deleted.json<{ success: boolean }>().success).toBe(true);
      }
      await connection.close();
    }
  },
  15_000,
);
