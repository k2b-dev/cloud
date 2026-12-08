export const schedulerRegistrationCases = [
  ["packages/freeipa/src/backend/sync.ts", "ipaHostsSyncRuntime", "freeipa:sync", "*/5 * * * *"],
  ["packages/notebooks/src/service/backup.ts", "snapshotRuntime", "notebooks:snapshot:s3", "0 3 * * *"],
  ["packages/notebooks/src/service/reindex-scheduler.ts", "reindexRuntime", "notebooks:reindex", "0 */12 * * *"],
  ["packages/cloud/src/services/account-lifecycle/scheduler.ts", "lifecycleJobs", "auth:ipa:sync", "*/5 * * * *"],
  ["packages/cloud/src/ai/maintenance.ts", "aiMaintenanceJobs", "ai:chat:enrich", "*/10 * * * *"],
  ["packages/cloud/src/ai/maintenance.ts", "aiMaintenanceJobs", "ai:memory:learn", "*/10 * * * *"],
] as const;

export async function runSchedulerRegistrationCase(
  [file, name, scheduleId, fallback]: (typeof schedulerRegistrationCases)[number],
  realBroker = false,
) {
  // Isolate module mocks so these real registration entrypoints cannot change
  // another test's platform bindings or accidentally start real workers.
  const root = new URL("../../", import.meta.url).pathname;
  const script = `
      import { mock } from "bun:test";
      import { strict as assert } from "node:assert";
      import { ConflictError, SyncUsageError } from ${JSON.stringify(`${root}packages/cloud/node_modules/@k2b/sync/index.js`)};
      const root = ${JSON.stringify(root)};
      const { JetStreamApiError } = await import(Bun.resolveSync("@nats-io/jetstream", root + "packages/cloud"));
      const warnings = [];
      const logging = await import(root + "packages/cloud/src/services/logging/index.ts");
      mock.module(root + "packages/cloud/src/services/logging/index.ts", () => ({
        ...logging, logger: () => ({ debug() {}, info() {}, warn: (...args) => warnings.push(args), error() {} }),
      }));
      const cloud = await import(root + "packages/cloud/src/index.ts");
      const services = await import(root + "packages/cloud/src/services/index.ts");
      const settings = await import(root + "packages/cloud/src/services/settings/index.ts");
      const scheduleId = ${JSON.stringify(scheduleId)};
      const attempts = [];
      const realBroker = ${JSON.stringify(realBroker)};
      let broker, connection, scheduler;
      if (realBroker) {
        const { createSync } = await import(Bun.resolveSync("@k2b/sync", root + "packages/cloud"));
        const { connectTestNats, testSyncNamespace } = await import(root + "scripts/fixtures/test-infra.ts");
        connection = await connectTestNats();
        broker = createSync({ connection, namespace: testSyncNamespace("cron-pattern"), application: "freeipa", defaults: { replicas: 1 } });
        scheduler = broker.scheduler({ id: "freeipa" });
      }

      let failure;
      const worker = { active: 0, capacity: 1, stop() {}, drain: async () => {}, [Symbol.asyncDispose]: async () => {} };
      const sync = {
        // A runtime may also submit its own catch-up job when it starts (freeipa:core-pending).
        job: () => ({ process: async () => worker, submit: async () => ({ created: true }) }),
        scheduler: () => ({
          process: async () => worker,
          create: async config => {
            if (config.id !== scheduleId) return { created: true, updated: false };
            attempts.push(config.cron);
            if (realBroker) return scheduler.create(config);
            throw attempts.length === 1 ? failure : new ConflictError("stop after fallback");
          },
        }),
      };
      cloud.bindProcessSync(sync);
      const get = async key => key === "app.timezone" ? "UTC" : realBroker ? "0 3 * * 7" : "0 7 * * *";
      mock.module(root + "packages/cloud/src/services/settings/index.ts", () => ({ ...settings, get }));
      mock.module(root + "packages/cloud/src/services/index.ts", () => ({
        ...services, get, coreSettings: { ...services.coreSettings, get },
        logger: () => ({ debug() {}, info() {}, warn: (...args) => warnings.push(args), error() {} }),
      }));
      const runtime = (await import(root + ${JSON.stringify(file)}))[${JSON.stringify(name)}];
      if (realBroker) {
        try {
          await runtime.start({ notificationSender: {} });
          assert.deepEqual(attempts, ["0 3 * * 7"]);
          assert.equal(warnings.length, 0);
          assert.equal((await scheduler.get({ id: scheduleId })).cron, "0 3 * * 7");
        } finally {
          try { await runtime.stop(); await scheduler.delete({ id: scheduleId }); }
          finally { try { await broker.drain(); } finally { await connection.drain(); } }
        }
      } else {
      for (const error of [new ConflictError("creation overtaken"), new Error("broker unavailable"), new JetStreamApiError({ code: 400, err_code: 10071, description: "unrelated broker rejection" })]) {
        failure = error;
        attempts.length = 0;
        try {
          await assert.rejects(runtime.start({ notificationSender: {} }), caught => caught === error);
          assert.deepEqual(attempts, ["0 7 * * *"]);
        } finally { await runtime.stop(); }
      }
      for (const invalid of [new SyncUsageError("invalid cron"), new JetStreamApiError({ code: 400, err_code: 10189, description: "invalid schedule pattern" })]) {
      failure = invalid;
      attempts.length = 0;
      try {
        await assert.rejects(runtime.start({ notificationSender: {} }), /stop after fallback/);
        assert.deepEqual(attempts, ["0 7 * * *", ${JSON.stringify(fallback)}]);
      } finally { await runtime.stop(); }
      }
      }
    `;
  const child = Bun.spawn([process.execPath, "--eval", script], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}
