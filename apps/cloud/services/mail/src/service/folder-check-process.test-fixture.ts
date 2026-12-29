import { connections, startProcessSync } from "@k2b/cloud";
import { initializeTestPlatform } from "../../../../../../scripts/fixtures/platform";

// A second Mail process for `folder-check-process.integration.test.ts`. It takes one role, says what it
// does over IPC, and then ends as the test decides: killed, or stopped with SIGTERM.
//
// - `checks`: checks all due folders, on mail servers that answer nothing while it runs.
// - `holds`: other work that holds the mailbox for three seconds.
// - `action`: on the message "go", a person's action that takes the whole mailbox. The process ends while the
//   action waits, without a word to the queue: an action that finds the queue stopped leaves the line itself.

const [role, namespace, resourceId = ""] = process.argv.slice(2);
const say = (event: string): void => {
  process.send?.(event);
};

await initializeTestPlatform("mail");
if (connections().nats.namespace !== namespace) throw new Error("This process does not share the queue of the test");
const sync = await startProcessSync({ application: "mail" });
const { imapSmtpConnector } = await import("./connectors");
const leases = await import("./provider-operation-lock");
const runtime = await import("./sync-runtime");

const stopping = Promise.withResolvers<void>();
let stop = async (): Promise<void> => undefined;
process.on("SIGTERM", async () => {
  stopping.resolve();
  await stop();
  await sync.stop();
  process.exit(0);
});

if (role === "checks") {
  imapSmtpConnector.getFolderStatus = async (config) => {
    say(`asked ${config.username}`);
    await stopping.promise;
    throw Object.assign(new Error("Connection timed out"), { code: "CONNECT_TIMEOUT" });
  };
  await runtime.startFolderSyncRuntime();
  stop = runtime.stopFolderSyncRuntime;
  await runtime.submitDueFolderSyncs(100_000);
} else if (role === "holds") {
  const { lock } = await leases.acquireProviderLease({ resource: resourceId, waiter: "command:other", priority: "command", ttlMs: 3_000 });
  if (!lock) throw new Error("The mailbox was not free");
  stop = () => leases.releaseProviderLease(lock);
} else if (role === "action") {
  stop = async () => process.exit(0);
  process.on("message", () => void leases.withProviderOperationBarrier([resourceId], async () => undefined));
}
say("ready");
