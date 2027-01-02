// A process of its own that stops its Sync while a handler ignores the abort, and then has to end without `process.exit()`.
import { initializeTestPlatform } from "../../../../scripts/fixtures/platform";
import { closePlatformClients } from "../runtime/clients";
import { startProcessSync } from "./process-sync";

/** `drain`: the owner stops and drains its worker. `stop`: it only stops it, and the drain of Sync ends it. */
const mode = process.argv[2];
await initializeTestPlatform();
const runtime = await startProcessSync({ application: "exit-test" });
const begun = Promise.withResolvers<void>();
const job = runtime.sync.job<string>({ id: `never-ends-${mode}` });
const worker = await job.process({}, async () => {
  begun.resolve();
  await new Promise(() => {});
});
await job.submit({ key: "one", input: "one" });
await begun.promise;
worker.stop();
if (mode === "drain") await worker.drain({ timeoutMs: 200 });
else await runtime.sync.drain({ timeoutMs: 200 });
await runtime.stop();
await closePlatformClients();
console.log("stopped");
