import { expect } from "bun:test";
import { createSync, type JobContext } from "@k2b/sync";
import { jetstreamManager } from "@nats-io/jetstream";
import type { NatsConnection } from "@nats-io/transport-node";
import { connectTestNats, testFor, testSyncNamespace } from "../../../../../scripts/fixtures/test-infra";
import { withJobClaim } from "./job-claim";

const integration = testFor("nats");
const ackWaitMs = 2_000;
const STEP_MS = 3 * ackWaitMs;

/** How often the claims of a job were written, from the sequence of their bucket. */
const claimWrites = async (connection: NatsConnection, namespace: string): Promise<number> => {
  const manager = await jetstreamManager(connection);
  for await (const { config, state } of manager.streams.list()) {
    if (config.name.startsWith("KV_") && config.metadata?.["sync.namespace"] === namespace) return state.last_seq;
  }
  throw new Error("The claims bucket is missing");
};

type Run = { worker: string; attempt: number };

/** One scheduled run, a worker that takes it, and a second process that waits for it. */
const withTwoWorkers = async (
  label: string,
  handler: (context: JobContext<null>) => Promise<void>,
  check: (seen: {
    runs: Run[];
    most: () => number;
    settled: (count: number) => Promise<void>;
    writes: () => Promise<number>;
  }) => Promise<void>,
) => {
  const namespace = testSyncNamespace(label);
  const connections = await Promise.all([1, 2].map(() => connectTestNats({ ignoreClusterUpdates: true })));
  const processes = connections.map((connection) =>
    createSync({ connection, namespace, application: "claim-test", defaults: { replicas: 1 } }),
  );
  const runs: Run[] = [];
  let running = 0;
  let most = 0;
  let settled = 0;
  try {
    const jobs = processes.map((sync) => sync.job<null>({ id: "slow", delivery: { ackWaitMs, maxAttempts: 3, backoffMs: [200] } }));
    for (const [index, job] of jobs.entries()) {
      await job.process({}, async (context) => {
        runs.push({ worker: `worker-${index}`, attempt: context.attempt });
        most = Math.max(most, ++running);
        try {
          await handler(context);
        } finally {
          running--;
          settled++;
        }
      });
    }
    await jobs[0]!.submit({ key: "scheduled", input: null, coalesce: true });
    await check({
      runs,
      most: () => most,
      settled: async (count) => {
        const deadline = performance.now() + 25_000;
        while (settled < count) {
          if (performance.now() > deadline) throw new Error(`${settled} of ${count} runs settled`);
          await Bun.sleep(50);
        }
      },
      writes: () => claimWrites(connections[0]!, namespace),
    });
  } finally {
    for (const sync of processes) await sync.drain({ timeoutMs: 5_000 });
    for (const connection of connections) await connection.drain();
  }
};

integration(
  "a second worker does not get a run whose single step takes three times its claim",
  async () => {
    // Without reports the broker hands the same run to the waiting worker: this setup can see a takeover.
    await withTwoWorkers(
      "claim-lost",
      () => Bun.sleep(STEP_MS),
      async ({ settled, most }) => {
        await settled(2);
        expect(most()).toBe(2);
      },
    );
    await withTwoWorkers(
      "claim-kept",
      (context) => withJobClaim(context, { ackWaitMs, onError: (error) => expect.unreachable(String(error)) }, () => Bun.sleep(STEP_MS)),
      async ({ settled, runs, writes }) => {
        await settled(1);
        // A redelivery would arrive within one more claim.
        await Bun.sleep(ackWaitMs);
        expect(runs).toHaveLength(1);
        // Submit (2), delivery, release, and one report per half second.
        expect(await writes()).toBeLessThanOrEqual(4 + STEP_MS / (ackWaitMs / 4));
      },
    );
  },
  60_000,
);

integration(
  "a run that cannot report ends before the waiting worker continues it",
  async () => {
    let failures = 0;
    await withTwoWorkers(
      "claim-outage",
      (context) =>
        withJobClaim(
          context.attempt > 1
            ? context
            : {
                signal: context.signal,
                heartbeat: async () => {
                  throw new Error("broker unavailable");
                },
              },
          { ackWaitMs, onError: () => failures++ },
          async (signal) => {
            if (context.attempt > 1) return;
            for (let step = 0; step < STEP_MS / 50; step++) {
              signal.throwIfAborted();
              await Bun.sleep(50);
            }
          },
        ),
      async ({ settled, runs, most }) => {
        await settled(2);
        expect(failures).toBeGreaterThan(0);
        expect(runs.map((run) => run.attempt)).toEqual([1, 2]);
        expect(most()).toBe(1);
      },
    );
  },
  40_000,
);
