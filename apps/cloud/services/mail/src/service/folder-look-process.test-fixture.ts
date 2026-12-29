import { connections, startProcessSync } from "@k2b/cloud";
import { initializeTestPlatform } from "../../../../../../scripts/fixtures/platform";

// A second Mail process for `folder-look-process.integration.test.ts`. It looks into all due folders of
// mail servers that answer for the Inbox and then nothing more, and says over IPC how far it is. The test
// ends it: killed, or stopped with SIGTERM.

const [namespace] = process.argv.slice(2);

await initializeTestPlatform("mail");
if (connections().nats.namespace !== namespace) throw new Error("This process does not share the queue of the test");
const sync = await startProcessSync({ application: "mail" });
const { imapSmtpConnector } = await import("./connectors");
const { startFolderSyncRuntime, stopFolderSyncRuntime, submitDueFolderSyncs } = await import("./sync-runtime");

process.on("SIGTERM", async () => {
  await stopFolderSyncRuntime();
  await sync.stop();
  process.exit(0);
});

imapSmtpConnector.getFolderStatuses = async (config, paths, consume, { signal }) => {
  await consume(new Map([[paths[0]!, { uidValidity: "10", uidNext: 1, highestModseq: "1", messages: 0 }]]));
  process.send?.(`asked ${config.username}`);
  const closed = Promise.withResolvers<never>();
  signal?.addEventListener("abort", () => closed.reject(signal.reason), { once: true });
  await closed.promise;
};
await startFolderSyncRuntime();
await submitDueFolderSyncs(100_000);
