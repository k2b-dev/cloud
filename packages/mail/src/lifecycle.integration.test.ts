import { expect, mock, spyOn, test } from "bun:test";
import { startProcessSync } from "@k2b/cloud";
import type { CloudLifecycleContext } from "@k2b/cloud/contracts";
import * as events from "@k2b/cloud/events";
import * as services from "@k2b/cloud/services";
import { getProcessNats } from "../../../scripts/fixtures/platform";
import { initializeTestPlatform, testFor, testSyncNamespace } from "../../../scripts/fixtures/test-infra";
import { createMailLifecycle } from "./lifecycle";
import { commandRuntime, mailRuntime } from "./service";
import { applicationAiRuntime } from "./service/application-ai-runtime";
import * as attachmentBackfill from "./service/attachment-file-index";
import * as summaries from "./service/conversation-summary-jobs";
import { draftDocumentSnapshots } from "./service/draft-document-snapshots";
import * as retirement from "./service/draft-retirement";

// Mail's integration preload owns a process Sync. A child gives this startup
// guard a genuinely cold process and keeps worker spies out of domain suites.
if (process.env.MAIL_LOCK_STARTUP_CHILD !== "1") {
  testFor("nats")("Mail startup prepares draft locks before accepting requests", async () => {
    const child = Bun.spawn([process.execPath, "test", "--timeout", "30000", import.meta.path], {
      env: { ...process.env, MAIL_LOCK_STARTUP_CHILD: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ code, output: code === 0 ? "passed" : `${stdout}\n${stderr}` }).toEqual({ code: 0, output: "passed" });
  });
} else {
  const fixture = async () => {
    const namespace = process.env.SYNC_NAMESPACE;
    process.env.SYNC_NAMESPACE = testSyncNamespace("mail-start");
    await initializeTestPlatform("mail");
    const processSync = await startProcessSync({ application: "mail" });
    const connection = getProcessNats();
    const mutexes = new Map<string, ReturnType<typeof processSync.sync.mutex>>();
    const declareMutex = processSync.sync.mutex.bind(processSync.sync);
    const declarations = spyOn(processSync.sync, "mutex").mockImplementation((options) => {
      const handle = declareMutex(options);
      mutexes.set(options.id, handle);
      return handle;
    });
    const mailNotifications = { start: mock(async () => {}), stop: mock(async () => {}) };
    const lifecycle = createMailLifecycle(mailNotifications);
    const snapshots = spyOn(draftDocumentSnapshots, "start").mockResolvedValue();
    const workers = [
      spyOn(events, "requireIdentityAccessEvents").mockResolvedValue(),
      spyOn(services, "startRuntimeInterval").mockReturnValue({ async stop() {} }),
      spyOn(retirement, "finishReplyDraftRetirements").mockResolvedValue(),
      spyOn(mailRuntime, "start").mockResolvedValue(),
      spyOn(commandRuntime, "start").mockResolvedValue(),
      spyOn(applicationAiRuntime, "start").mockResolvedValue(),
      spyOn(summaries, "startConversationSummaryRuntime").mockResolvedValue(),
      spyOn(attachmentBackfill, "startAttachmentFileBackfill").mockImplementation(() => {}),
    ];
    const context: CloudLifecycleContext = {
      sync: processSync.sync,
      logger: services.logger,
      runtime: { apps: [] },
      settings: {
        async get() {
          throw new Error("unexpected_settings_read");
        },
        async set() {
          throw new Error("unexpected_settings_write");
        },
      },
    };
    return {
      connection,
      mutexes,
      lifecycle,
      context,
      snapshots,
      mailNotifications,
      workers,
      async stop() {
        try {
          await lifecycle.stop?.(context);
        } finally {
          declarations.mockRestore();
          snapshots.mockRestore();
          for (const worker of workers) worker.mockRestore();
          try {
            await processSync.stop();
          } finally {
            if (namespace === undefined) delete process.env.SYNC_NAMESPACE;
            else process.env.SYNC_NAMESPACE = namespace;
            await initializeTestPlatform("mail");
          }
        }
      },
    };
  };

  test("startup provisions both draft mutexes before their first acquisition", async () => {
    const f = await fixture();
    const creates: string[] = [];
    const request = f.connection.request.bind(f.connection);
    const meter = spyOn(f.connection, "request").mockImplementation((subject, data, options) => {
      if (subject.startsWith("$JS.API.STREAM.CREATE.")) creates.push(subject);
      return request(subject, data, options);
    });
    try {
      await f.lifecycle.start?.(f.context);
      const startupCreates = [...creates];
      creates.length = 0;
      expect([...f.mutexes.keys()].sort()).toEqual(["mail:draft-lease-state", "mail:draft-leases"]);
      for (const handle of f.mutexes.values()) {
        expect(await handle.withLock({ resource: "first-draft" }, async () => "acquired")).toBe("acquired");
      }
      expect(creates).toEqual([]);
      expect(new Set(startupCreates).size).toBe(2);
    } finally {
      meter.mockRestore();
      await f.stop();
    }
  });

  test("startup rejects draft mutex provisioning failure before starting workers", async () => {
    const f = await fixture();
    const unavailable = new Error("mail_mutex_provisioning_unavailable");
    const request = f.connection.request.bind(f.connection);
    const refuse = spyOn(f.connection, "request").mockImplementation((subject, data, options) => {
      if (subject.startsWith("$JS.API.STREAM.CREATE.")) return Promise.reject(unavailable);
      return request(subject, data, options);
    });
    try {
      await expect(f.lifecycle.start?.(f.context)).rejects.toBe(unavailable);
      expect(f.snapshots).not.toHaveBeenCalled();
      expect(f.mailNotifications.start).not.toHaveBeenCalled();
      for (const worker of f.workers) expect(worker).not.toHaveBeenCalled();
    } finally {
      refuse.mockRestore();
      await f.stop();
    }
  });
}
