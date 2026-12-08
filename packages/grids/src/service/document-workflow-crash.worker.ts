/** Disposable child of the crash acceptance test; never an application worker entry point. */
import { spyOn } from "bun:test";
import { request } from "node:http";
import { bindProcessSync, connections, sql } from "@k2b/cloud";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { createSync } from "@k2b/sync";
import { connectNats, initializeTestPlatform } from "../../../../scripts/fixtures/platform";
import { localVerificationUrl } from "../../scripts/verification";
import { gridsCapabilities } from "../capabilities";
import { DocumentTemplateRendererSchema } from "../contracts";
import { gridsWorkflows } from "../workflows/module";
import * as rendering from "./document-rendering";
import * as http from "./workflow-http-client";
import { runGridsWorkflowRun } from "./workflow-runtime";

const [runId, checkpoint, namespace, receiverPort] = process.argv.slice(2);
process.env.SYNC_NAMESPACE = namespace;
await initializeTestPlatform("grids");
const database = localVerificationUrl("PostgreSQL", connections().database.url);
if (
  !/^\/grids_verify_[a-f0-9]{16}_test$/.test(database.pathname) ||
  !runId ||
  !namespace ||
  !/^test-[0-9a-f]{8}-grids-crash-/.test(namespace)
) {
  throw new Error("Crash worker requires an isolated verification database and namespace");
}
createAppEventTestHarness("grids", gridsCapabilities);
localVerificationUrl("NATS", connections().nats.servers[0]);
const connection = await connectNats({ name: "grids-crash-worker" });
const sync = createSync({ connection, namespace, application: "grids", defaults: { replicas: 1 } });
bindProcessSync(sync);

const pause = async (point: string) => {
  if (checkpoint !== point) return;
  console.info(`Paused at ${point}`);
  process.send?.({ checkpoint: point });
  await new Promise<void>((resolve) => process.once("message", () => resolve()));
};

// Use the real renderer with the dedicated test endpoint. Only the pause is injected.
spyOn(rendering, "renderDocumentPdf").mockImplementation(async (document, locale) => {
  await pause("receipt-reserved");
  const content = DocumentTemplateRendererSchema.parse(document.templateSnapshot.renderer);
  if (content.kind !== "html") throw new Error("Crash fixture requires an HTML document");
  return rendering.renderDocumentHtmlPdf({ content, data: document.renderData, filename: document.filename }, locale, {
    config: {
      url: localVerificationUrl("Gotenberg", process.env.GOTENBERG_URL).toString(),
      timeoutMs: 30_000,
      maxHtmlBytes: 1_000_000,
      maxPdfBytes: 10_000_000,
    },
  });
});
const generate = gridsWorkflows.actions.generateDocument.run;
spyOn(gridsWorkflows.actions.generateDocument, "run").mockImplementation(async (ctx, config) => {
  const result = await generate(ctx, config);
  if (result.state === "succeeded") await pause("document-committed");
  return result;
});

// Route only this test's HTTP transport to its local receiver. The production
// request lifecycle, response parsing, effect key and reconciliation still run.
const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
const preflight = http.preflightWorkflowHttp;
const send = http.requestWorkflowHttp;
spyOn(http, "preflightWorkflowHttp").mockImplementation((input) => preflight(input, { lookup }));
spyOn(http, "requestWorkflowHttp").mockImplementation((input) =>
  send(input, {
    lookup,
    request: (options, callback) => request({ ...options, hostname: "127.0.0.1", port: Number(receiverPort), lookup: undefined }, callback),
  }),
);

try {
  process.send?.({ ready: true });
  await new Promise<void>((resolve) => process.once("message", () => resolve()));
  console.info(JSON.stringify(await runGridsWorkflowRun(runId)));
} finally {
  const drainResult = await sync.drain({ timeoutMs: 5_000 });
  if (drainResult.timedOut) {
    console.error("Sync drain exceeded its shutdown budget", drainResult);
    process.exitCode = 1;
  }
  await connection.drain();
  await sql.close({ timeout: 5 });
}
