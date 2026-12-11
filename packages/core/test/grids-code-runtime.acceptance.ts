import { expect, test } from "bun:test";
import { mkdtemp, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bindProcessSync, sql, unbindProcessSync } from "@k2b/cloud";
import { formatAppKey } from "@k2b/cloud/app-key";
import { matchCodeRoute } from "@k2b/cloud/code";
import { RUNNER_PATHS } from "@k2b/cloud/code/runner";
import { CodeProjectSourceSchema } from "@k2b/cloud/contracts";
import { AppAccessRuleSchema } from "@k2b/cloud/contracts/app-access";
import { PlatformPermissionSchema } from "@k2b/cloud/contracts/outgoing-mail";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import type { AuthContext } from "@k2b/cloud/server";
import { accounts } from "@k2b/cloud/services";
import { appEventBroker, startAppEventBroker } from "@k2b/cloud/services/app-events";
import { appKeys } from "@k2b/cloud/services/app-keys";
import { signSessionToken } from "@k2b/cloud/services/identity";
import { CLOUD_INVOCATION_JWKS_PATH, CLOUD_SESSION_JWKS_PATH } from "@k2b/cloud/services/identity/constants";
import {
  clearIdentityKeyCachesForTest,
  initializeIdentityAuthority,
  listIdentityJwks,
  prepareIdentitySigner,
} from "@k2b/cloud/services/identity/key-ring";
import { invalidateIdentityRuntimeConfig } from "@k2b/cloud/services/identity/runtime-config";
import { connectRsql } from "@k2b/cloud/services/rsql";
import { migrateRsqlSchema } from "@k2b/cloud/services/rsql-migration";
import { set as setSetting } from "@k2b/cloud/services/settings";
import { registerSettings, toLegacySettingDefs } from "@k2b/cloud/services/settings/defaults";
import { createSync } from "@k2b/sync";
import { Hono } from "hono";
import { createLocalJWKSet } from "jose";
import { z } from "zod";
import { APP_KEY_FIXTURES } from "../../../scripts/fixtures/app-key-fixtures";
import {
  AcceptanceProviderSchema,
  acceptanceCoreCapabilityRoutes,
  acceptanceProvider,
  startAcceptanceAppWorkload,
  startAppEventDelivery,
} from "../../../scripts/fixtures/code-acceptance-provider";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../scripts/fixtures/platform";
import { connectTestNats, requireInfraUrl, suiteFor, testSyncNamespace, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";
import { loadCodePage } from "../../cloud/src/ssr/code-page/load";
import { createIdentityInvocationRoutes } from "../src/api/identity-invocation";
import { aiCapabilities } from "../src/capabilities";
import type { CodeContext } from "../src/code/access";
import { activateCodeVersion, processCodeActivation, readCodeActivation } from "../src/code/activation";
import { codeAuthoringServices } from "../src/code/authoring";
import { CODE_RSQL_BUDGETS, type CodeDatabaseClient, createCodeDatabaseClient } from "../src/code/database-client";
import { startCodeEventConsumer } from "../src/code/events";
import { awaitCodeFileSettlement, codeFileBody } from "../src/code/file-channel";
import { installCodeOwnerProject } from "../src/code/owner-project";
import { checkCodeRouteReads } from "../src/code/page-reads";
import { resolveCodePermissions } from "../src/code/permissions";
import { codeRequestVersion, finishCodeRequest, readCodeRequestReads, requestCodeRoute } from "../src/code/requests";
import { createCodeBridgeRoutes, createCodeRunnerRoutes } from "../src/code/runner-routes";
import { codeJobOutbox, codeRunOutbox } from "../src/code/scheduling-runtime";
import { CODE_SETTINGS } from "../src/code/settings";
import { findCode } from "../src/code/store";
import { decideCodeVersion, setCodePaused, startCodeVersionApprovals } from "../src/code/versions";
import { app as coreApp } from "../src/config";
import { publishProvider } from "./code-file-runtime.test-fixture";
import { hostedTemplatePage } from "./code-template-page.test-fixture";

// Explicit opt-in probe: this needs Docker and the installed production AppArmor profile.
// It is not part of the infrastructure-only Core integration suite.
if (Bun.argv.includes("--help")) {
  console.log(
    "Usage: bun test ./test/grids-code-runtime.acceptance.ts\nRun from packages/core with CLOUD_TEST_DATABASE_URL, CLOUD_TEST_NATS_SERVERS, CLOUD_TEST_VALKEY_URL, CLOUD_TEST_RSQL_URL and CLOUD_TEST_GOTENBERG_URL. Requires Docker and cloud-code-runner AppArmor in enforce mode.",
  );
  process.exit(0);
}
const root = resolve(import.meta.dir, "../../..");
const issuer = "https://cloud.example";
registerSettings(toLegacySettingDefs(CODE_SETTINGS));

const Row = z.record(z.string(), z.unknown());
const ScenarioSchema = z.object({
  baseId: z.uuid(),
  recordId: z.string(),
  createInvoice: z.function({ input: [], output: z.promise(z.string()) }),
  read: z.function({ input: [z.string()], output: z.promise(Row) }),
  update: z.function({ input: [z.string(), z.number(), Row], output: z.promise(Row) }),
  history: z.function({ input: [z.string()], output: z.promise(z.object({ entries: z.array(Row), next: z.number().nullable() })) }),
  file: z.function({ input: [z.string(), z.string()], output: z.promise(z.object({ type: z.string(), text: z.string() })) }),
  nextNumber: z.function({ input: [], output: z.promise(z.string()) }),
  finalize: z.function({
    input: [z.string(), z.number(), z.string()],
    output: z.promise(z.object({ code: z.string(), record: Row.nullable() })),
  }),
  grant: z.function({ input: [z.uuid()], output: z.promise(z.uuid()) }),
  revoke: z.function({ input: [z.uuid()], output: z.promise(z.void()) }),
  deliver: z.function({ input: [], output: z.promise(z.number()) }),
  cleanup: z.function({ input: [], output: z.promise(z.void()) }),
});
const MetaSchema = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  description: z.string(),
  routes: z.array(z.string()),
  access: AppAccessRuleSchema,
  platformPermissions: z.array(PlatformPermissionSchema).optional(),
});
const GridsFixtureSchema = z.object({
  provider: AcceptanceProviderSchema.extend({ fetch: AcceptanceProviderSchema.shape.fetch.unwrap() }),
  meta: MetaSchema,
  createScenario: z.function({ input: [z.uuid()], output: z.promise(ScenarioSchema) }),
  vatProject: z.record(z.string(), z.string()),
  invoiceProject: z.record(z.string(), z.string()),
  createGanttTemplateScenario: z.function({
    input: [z.uuid(), z.boolean()],
    output: z.promise(
      z.object({
        baseId: z.uuid(),
        name: z.string(),
        source: CodeProjectSourceSchema,
        seed: z.function({ input: [], output: z.promise(z.object({ project: z.string(), first: z.string(), second: z.string() })) }),
        insert: z.function({ input: [z.string(), Row], output: z.promise(z.string()) }),
        install: z.function({ input: [z.string()], output: z.promise(z.boolean()) }),
        grant: z.function({ input: [z.uuid()], output: z.promise(z.uuid()) }),
        revoke: z.function({ input: [z.uuid()], output: z.promise(z.void()) }),
        roundTrip: z.function({ input: [], output: z.promise(z.object({ baseId: z.uuid(), source: CodeProjectSourceSchema })) }),
        cleanup: z.function({ input: [], output: z.promise(z.void()) }),
      }),
    ),
  }),
  createInventoryTemplateScenario: z.function({
    input: [z.uuid(), z.uuid(), z.boolean()],
    output: z.promise(
      z.object({
        baseId: z.uuid(),
        name: z.string(),
        source: CodeProjectSourceSchema,
        ownLoan: z.string(),
        canRead: z.function({ input: [z.uuid()], output: z.promise(z.boolean()) }),
        otherLoan: z.string(),
        install: z.function({ input: [z.string()], output: z.promise(z.boolean()) }),
        readLoan: z.function({ input: [z.string()], output: z.promise(Row) }),
        loans: z.function({ input: [], output: z.promise(z.array(Row)) }),
        grant: z.function({ input: [z.uuid()], output: z.promise(z.uuid()) }),
        revoke: z.function({ input: [z.uuid()], output: z.promise(z.void()) }),
        roundTrip: z.function({ input: [], output: z.promise(z.object({ baseId: z.uuid(), source: CodeProjectSourceSchema })) }),
        cleanup: z.function({ input: [], output: z.promise(z.void()) }),
      }),
    ),
  }),
  createCrmTemplateScenario: z.function({
    input: [z.uuid(), z.boolean()],
    output: z.promise(
      z.object({
        baseId: z.uuid(),
        name: z.string(),
        source: CodeProjectSourceSchema,
        install: z.function({ input: [z.string()], output: z.promise(z.boolean()) }),
        seed: z.function({ input: [], output: z.promise(z.void()) }),
        grant: z.function({ input: [z.uuid()], output: z.promise(z.uuid()) }),
        revoke: z.function({ input: [z.uuid()], output: z.promise(z.void()) }),
        roundTrip: z.function({ input: [], output: z.promise(z.object({ baseId: z.uuid(), source: CodeProjectSourceSchema })) }),
        cleanup: z.function({ input: [], output: z.promise(z.void()) }),
      }),
    ),
  }),
  createBookingTemplateScenario: z.function({
    input: [z.uuid(), z.uuid(), z.boolean()],
    output: z.promise(
      z.object({
        resource: z.string(),
        baseId: z.uuid(),
        name: z.string(),
        canRead: z.function({ input: [z.uuid()], output: z.promise(z.boolean()) }),
        source: CodeProjectSourceSchema,
        install: z.function({ input: [z.string()], output: z.promise(z.boolean()) }),
        bookings: z.function({ input: [], output: z.promise(z.array(Row)) }),
        grant: z.function({ input: [z.uuid()], output: z.promise(z.uuid()) }),
        revoke: z.function({ input: [z.uuid()], output: z.promise(z.void()) }),
        roundTrip: z.function({ input: [], output: z.promise(z.object({ baseId: z.uuid(), source: CodeProjectSourceSchema })) }),
        cleanup: z.function({ input: [], output: z.promise(z.void()) }),
      }),
    ),
  }),
  createTemplateScenario: z.function({
    input: [z.uuid(), z.boolean(), z.enum(["rechnungen", "belege"]).optional()],
    output: z.promise(
      z.object({
        baseId: z.uuid(),
        name: z.string(),
        recordId: z.string(),
        finalize: z.function({ input: [], output: z.promise(z.void()) }),
        seedDunning: z.function({
          input: [],
          output: z.promise(
            z.object({
              partial: z.string(),
              reminder: z.string(),
              paid: z.string(),
              today: z.string(),
              draft: z.string(),
              missing: z.string(),
              reversed: z.string(),
              reversal: z.string(),
            }),
          ),
        }),
        source: CodeProjectSourceSchema,
        install: z.function({ input: [z.string()], output: z.promise(z.boolean()) }),
        deliver: z.function({ input: [], output: z.promise(z.number()) }),
        read: z.function({ input: [], output: z.promise(Row) }),
        update: z.function({ input: [Row], output: z.promise(z.void()) }),
        grant: z.function({ input: [z.uuid()], output: z.promise(z.uuid()) }),
        revoke: z.function({ input: [z.uuid()], output: z.promise(z.void()) }),
        roundTrip: z.function({ input: [], output: z.promise(z.object({ baseId: z.uuid(), source: CodeProjectSourceSchema })) }),
        cleanup: z.function({ input: [], output: z.promise(z.void()) }),
      }),
    ),
  }),
});

async function until(description: string, predicate: () => Promise<boolean>) {
  const deadline = performance.now() + 30_000;
  do {
    if (await predicate()) return;
    await Bun.sleep(50);
  } while (performance.now() < deadline);
  throw new Error(`Timed out: ${description}`);
}

async function docker(...args: string[]) {
  const child = Bun.spawn(["docker", ...args], { cwd: root, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (exit !== 0) throw new Error(`docker ${args[0]} failed (${exit}): ${stderr.slice(-8000)}`);
  return stdout.trim();
}

suiteFor(
  "database",
  "nats",
  "valkey",
  "rsql",
  "gotenberg",
)("Grids Code in the production sandbox", () => {
  test.each(["invoice", "inventory", "receipts", "bookings", "gantt", "crm"] as const)("runs %s Code", runTemplate, 240_000);

  async function runTemplate(templateKind: "invoice" | "inventory" | "receipts" | "bookings" | "gantt" | "crm") {
    // Parallel worktrees may build different contracts on the shared test daemon.
    const image = "cloud-runner:grids-code-runtime-acceptance-" + crypto.randomUUID();
    let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
    let connection: Awaited<ReturnType<typeof connectTestNats>> | undefined;
    let sync: ReturnType<typeof createSync> | undefined;
    let boundProcess = false;
    let boundSync = false;
    let jobsStarted = false;
    let runsStarted = false;
    let directory: string | undefined;
    let server: ReturnType<typeof Bun.serve> | undefined;
    let container: string | undefined;
    let network: string | undefined;
    let phase = "setup";
    let databaseClient: CodeDatabaseClient | undefined;
    let restoreApprovals: ReturnType<typeof startCodeVersionApprovals> | undefined;
    let scenario: z.infer<typeof ScenarioSchema> | undefined;
    let gridsServer: ReturnType<typeof Bun.serve> | undefined;
    let gridsUnavailable = false;
    const unavailable = async <T>(run: () => Promise<T>) => {
      gridsUnavailable = true;
      try {
        return await run();
      } finally {
        gridsUnavailable = false;
      }
    };
    const stops: Array<() => unknown | Promise<unknown>> = [];
    const oldOrigin = process.env.CLOUD_CORE_INTERNAL_ORIGIN;
    try {
      // Build the exact checkout; no mutable registry tag or prebuilt fixture bundle is accepted.
      await docker(
        "build",
        "--target",
        "production",
        "--build-arg",
        "INSTALL_LIMIT_SECONDS=120",
        "-f",
        "packages/runner/Dockerfile",
        "-t",
        image,
        ".",
      );
      database = await useMigratedDatabase("grids_code_runtime");
      bindProcessApplicationId("core");
      boundProcess = true;
      connection = await connectTestNats();
      sync = createSync({
        connection,
        namespace: testSyncNamespace("grids-code-runtime"),
        application: "core",
        defaults: { replicas: 1 },
      });
      bindProcessSync(sync, connection);
      boundSync = true;
      restoreApprovals = startCodeVersionApprovals();
      await sync.ready();
      createAppEventTestHarness("core", aiCapabilities);
      await setSetting("app.url", issuer);
      await setSetting("app.timezone", "UTC");
      if (templateKind === "bookings") await setSetting("core.code.concurrency_per_code", 2);
      await sql.begin(migrateRsqlSchema);
      const rsqlUrl = new URL(requireInfraUrl("rsql"));
      await setSetting("rsql.url", rsqlUrl.toString());
      await setSetting("rsql.allowed_targets", [rsqlUrl.hostname]);
      await setSetting("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
      databaseClient = createCodeDatabaseClient(await connectRsql(CODE_RSQL_BUDGETS).snapshot());
      const gridsModule: unknown = await import(new URL("../../grids/src/code-acceptance.test-fixture.ts", import.meta.url).href);
      const grids = GridsFixtureSchema.parse(gridsModule);
      await setSetting("gotenberg.url", requireInfraUrl("gotenberg"));
      // Each template uses a new database and therefore an independent identity authority.
      clearIdentityKeyCachesForTest();
      await initializeIdentityAuthority();
      expect((await listIdentityJwks("invocation")).keys.map((key) => key.kid)).toContain((await prepareIdentitySigner("invocation")).kid);
      const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name,admin)
        VALUES('grids-code-runtime-owner','local','user','Runner owner',true) RETURNING id`;
      const user = await accounts.users.get({ id: person!.id });
      if (!user) throw new Error("Missing runner owner");
      const sessionId = crypto.randomUUID();
      const sessionExpiry = new Date(Date.now() + 300_000);
      const sessionSigner = await prepareIdentitySigner("session");
      await sql`INSERT INTO auth.session_families(sid,user_id,auth_epoch,signing_kid,issued_at,expires_at,legal_pending)
        VALUES(${sessionId}::uuid,${user.id}::uuid,0,${sessionSigner.kid},clock_timestamp(),${sessionExpiry},false)`;
      const context: CodeContext = {
        authority: {
          actor: { kind: "user", user },
          accessSubject: { type: "user", userId: user.id },
          credentialKind: "session",
          scopes: [],
          credentialProof: {
            kind: "session",
            userId: user.id,
            sid: sessionId,
            authEpoch: 0,
            expiresAt: sessionExpiry.toISOString(),
          },
        },
        locale: "en",
        signal: AbortSignal.timeout(180_000),
      };
      const key = APP_KEY_FIXTURES[0];
      const enrollment = await appKeys.register({ actor: user, appId: "runner", publicKey: key.publicKey });
      if (!enrollment.ok) throw new Error(enrollment.error.message);
      // The public RFC fixture is staged through the same file entrypoint as deployment.
      directory = await mkdtemp(join(tmpdir(), "code-grids-code-runtime-"));
      const keyPath = join(directory, "runner-key.fixture");
      await Bun.write(keyPath, formatAppKey({ appId: "runner", seed: key.seed, ...enrollment.data }), { mode: 0o600 });
      network = await docker("network", "create", "--internal", `code-native-${crypto.randomUUID()}`);
      const gateway = z.ipv4().parse(await docker("network", "inspect", "--format", "{{(index .IPAM.Config 0).Gateway}}", network));
      const token = { issuer, key: createLocalJWKSet(await listIdentityJwks("invocation")) };
      const coreProvider = acceptanceProvider("core", aiCapabilities);
      const seen = new Set<string>();
      const router = new Hono();
      router.use("*", async (c, next) => {
        seen.add(new URL(c.req.url).pathname);
        await next();
      });
      router.route("/", createCodeRunnerRoutes({ token }));
      router.route("/", createCodeBridgeRoutes({ token }));
      router.route("/api/_internal/identity/v1", createIdentityInvocationRoutes());
      router.get(CLOUD_SESSION_JWKS_PATH, async (c) => c.json(await listIdentityJwks("session")));
      router.get(CLOUD_INVOCATION_JWKS_PATH, async (c) => c.json(await listIdentityJwks("invocation")));
      router.route("/api", acceptanceCoreCapabilityRoutes());
      router.all("*", (c) => coreProvider.fetch(c.req.raw));
      gridsServer = Bun.serve({
        hostname: gateway,
        port: 0,
        idleTimeout: 0,
        fetch: (request) =>
          // Fail only the page's record reads; owner-title reads must still allow the runner lease.
          gridsUnavailable && new URL(request.url).pathname.startsWith("/api/_internal/capabilities/v1/queries/record")
            ? Response.json({ code: "fixture_unavailable", message: "Internal fixture failure" }, { status: 503 })
            : grids.provider.fetch!(request),
      });
      server = Bun.serve({ hostname: gateway, port: 0, idleTimeout: 0, fetch: (request, server) => router.fetch(request, server) });
      process.env.CLOUD_CORE_INTERNAL_ORIGIN = `http://${gateway}:${server.port}`;
      invalidateIdentityRuntimeConfig();
      await publishProvider(grids.meta, grids.provider, `http://${gateway}:${gridsServer.port}`);
      await publishProvider(MetaSchema.parse(coreApp.meta), coreProvider, process.env.CLOUD_CORE_INTERNAL_ORIGIN);
      stops.push(await startAcceptanceAppWorkload("core"));
      expect((await router.request(`http://core.test${RUNNER_PATHS.config}`, { method: "POST", body: "{}" })).status).toBe(401);
      container = await docker(
        "run",
        "--detach",
        "--init",
        "--network",
        network,
        "--read-only",
        "--cap-drop",
        "ALL",
        "--cap-add",
        "SETUID",
        "--cap-add",
        "SETGID",
        "--cap-add",
        "KILL",
        "--cap-add",
        "CHOWN",
        "--cap-add",
        "DAC_OVERRIDE",
        "--security-opt",
        "no-new-privileges",
        "--security-opt",
        `seccomp=${join(root, "packages/runner/seccomp.json")}`,
        "--security-opt",
        "apparmor=cloud-code-runner",
        "--security-opt",
        "systempaths=unconfined",
        "--memory",
        "1g",
        "--pids-limit",
        "256",
        "--tmpfs",
        "/tmp:rw,nosuid,nodev,noexec,size=16m,mode=1777",
        "--volume",
        `${keyPath}:/run/runner-key/source:ro`,
        "--env",
        "CLOUD_APP_KEY_FILE=/run/runner-key/source",
        "--env",
        `CLOUD_CORE_INTERNAL_ORIGIN=http://${gateway}:${server.port}`,
        image,
      );
      codeJobOutbox.start();
      jobsStarted = true;
      codeRunOutbox.start();
      runsStarted = true;
      stops.push(startCodeEventConsumer());
      stops.push(await startAppEventBroker());
      const stopPublisher = await startAppEventDelivery("grids");
      if (stopPublisher) stops.push(stopPublisher);
      if (templateKind === "invoice") {
        scenario = await grids.createScenario(user.id);
        phase = "create owned Code";
        const created = await codeAuthoringServices.init(
          { title: "Rechnung ausstellen", owner: { kind: "resource", ref: { type: "grids.base", id: scenario.baseId } } },
          context,
        );
        const codeId = created.config.codeId;
        const code = await findCode(codeId);
        if (!code?.serviceAccountId) throw new Error("Owned Code has no execution account");
        let baseVersionId: string | null = null;
        const activate = async (files: Record<string, string>) => {
          // Renew the actual discovery leases before another bounded authoring operation.
          await publishProvider(grids.meta, grids.provider, `http://${gateway}:${gridsServer!.port}`);
          await publishProvider(MetaSchema.parse(coreApp.meta), coreProvider, process.env.CLOUD_CORE_INTERNAL_ORIGIN!);
          const submission = await codeAuthoringServices.submit(
            { codeId, entry: "code.ts", baseVersionId, files },
            await resolveCodePermissions(codeId, context, "write"),
          );
          if (submission.submission.status === "pending")
            await decideCodeVersion(
              submission.submission.binding,
              { outcome: "approved" },
              await resolveCodePermissions(submission.submission.binding.codeId, context, "read"),
            );
          const activation = await activateCodeVersion(
            { codeId, versionId: submission.submission.version.id, activationId: crypto.randomUUID() },
            await resolveCodePermissions(codeId, context, "activation"),
          );
          await processCodeActivation(activation.id);
          expect(
            await readCodeActivation({ codeId, activationId: activation.id }, await resolveCodePermissions(codeId, context, "read")),
          ).toMatchObject({
            state: "active",
            failure: null,
          });
          baseVersionId = submission.submission.version.id;
        };
        const page = async (method: "GET" | "POST" = "GET") => {
          const version = await codeRequestVersion(codeId);
          return requestCodeRoute({
            codeId,
            versionId: version.versionId,
            entrypoint: `route:${method}:/invoices/:record`,
            signal: AbortSignal.timeout(30_000),
            request: {
              codeId,
              method,
              path: `/invoices/${scenario!.recordId}`,
              query: "",
              params: { record: scenario!.recordId },
              contentType: "text/plain",
              body: "",
              user: null,
            },
          });
        };
        phase = "no implicit target grant";
        await activate({
          "code.ts": `import { app, owner } from "@sdk"; app.get("/invoices/:record", async c => c.json(await owner.record.read({ table: "invoice", record: c.req.param("record") }))); export default app;`,
        });
        await expect(page()).rejects.toMatchObject({ code: "code_request_failed", status: 503 });
        phase = "direct Code grant";
        const grantId = await scenario.grant(code.serviceAccountId);
        expect(await page()).toMatchObject({ kind: "json", status: 200 });
        phase = "activate VAT automation";
        // Discard setup writes through the real delivery cursor before subscribing Code.
        let acceptedChanges = 0;
        const publishChanges = async () => {
          acceptedChanges += await scenario!.deliver();
          await until(
            "committed Grids changes accepted by Core",
            async () =>
              (
                await sql`SELECT id FROM events.app_events WHERE source='grids' AND state='accepted' AND envelope->'place'->>'id'=${scenario!.baseId}`
              ).length === acceptedChanges,
          );
        };
        await publishChanges();
        await activate(grids.vatProject);
        const before = await scenario.read(scenario.recordId);
        await scenario.update(scenario.recordId, z.number().parse(before.revision), { order_ref: "VAT-acceptance" });
        await publishChanges();
        phase = "VAT write and terminating follow-up";
        await until("VAT amounts", async () => (await scenario!.read(scenario!.recordId)).vat_total === 4055);
        await publishChanges();
        await until(
          "two completed VAT event runs",
          async () => (await sql`SELECT id FROM code.runs WHERE code_id=${codeId} AND trigger='event' AND state='succeeded'`).length === 2,
        );
        await appEventBroker.work();
        await until(
          "event deliveries settled",
          async () =>
            (
              await sql`SELECT d.id FROM events.app_deliveries d JOIN events.app_events e ON e.id=d.event_id
          WHERE e.source='grids' AND e.envelope->'place'->>'id'=${scenario!.baseId} AND d.state IN ('pending','retrying')`
            ).length === 0,
        );
        const after = await scenario.read(scenario.recordId);
        expect(after).toMatchObject({
          net_total: 21732,
          vat_total: 4055,
          gross_total: 25787,
          revision: z.number().parse(before.revision) + 2,
        });
        expect(await scenario.deliver()).toBe(0);
        expect(
          await sql`SELECT id FROM code.runs WHERE code_id=${codeId} AND trigger='event' AND state IN ('queued','running')`,
        ).toHaveLength(0);
        expect((await scenario.history(scenario.recordId)).entries.at(-1)).toMatchObject({
          by: { id: `service_account:${code.serviceAccountId}`, kind: "code" },
        });
        phase = "manual pause preserves page reads";
        expect(await setCodePaused(codeId, true, await resolveCodePermissions(codeId, context, "execution"))).toEqual({ state: "paused" });
        await scenario.update(scenario.recordId, z.number().parse(after.revision), { order_ref: "paused" });
        await publishChanges();
        await appEventBroker.work();
        expect(await page()).toMatchObject({ kind: "json", status: 200 });
        expect(await sql`SELECT id FROM code.runs WHERE code_id=${codeId} AND trigger='event'`).toHaveLength(2);
        phase = "grant revocation";
        const revokedSnapshot = await scenario.read(scenario.recordId);
        const revokedHistory = await scenario.history(scenario.recordId);
        await scenario.revoke(grantId);
        await expect(page()).rejects.toMatchObject({ code: "code_request_failed", status: 503 });
        // Resume checks the event place afresh and cannot recreate the revoked share.
        await expect(
          (async () => setCodePaused(codeId, false, await resolveCodePermissions(codeId, context, "execution")))(),
        ).rejects.toThrow();
        expect(await scenario.read(scenario.recordId)).toEqual(revokedSnapshot);
        expect(await scenario.history(scenario.recordId)).toEqual(revokedHistory);
        phase = "prepare invoice PDF and XML through Code";
        const invoiceGrant = await scenario.grant(code.serviceAccountId);
        await activate(grids.invoiceProject);
        const prepared = await page("POST");
        expect(prepared).toMatchObject({ kind: "json", status: 200 });
        const draft = await scenario.read(scenario.recordId);
        expect(draft).toMatchObject({ state: "draft", vat_total: 4055, gross_total: 25787 });
        expect(draft.pdf).toMatch(/^file:[a-f0-9]{64}:invoice\.pdf$/);
        expect(draft.einvoice).toMatch(/^file:[a-f0-9]{64}:invoice\.xml$/);
        const storedPdf = await scenario.file(scenario.recordId, "pdf");
        expect(storedPdf.type).toBe("application/pdf");
        expect(storedPdf.text.startsWith("%PDF-")).toBe(true);
        const storedXml = await scenario.file(scenario.recordId, "einvoice");
        expect(storedXml.type).toBe("application/xml");
        expect(storedXml.text).toContain("CrossIndustryInvoice");
        expect(storedXml.text).toContain(await scenario.nextNumber());
        phase = "revoked invoice preparation cannot write";
        const refusalHistory = await scenario.history(scenario.recordId);
        await scenario.revoke(invoiceGrant);
        expect(await page("POST")).toMatchObject({ kind: "json", status: 403, body: JSON.stringify({ code: "not_found" }) });
        expect(await scenario.read(scenario.recordId)).toEqual(draft);
        expect(await scenario.history(scenario.recordId)).toEqual(refusalHistory);
        phase = "asking finalisation is refused without writes";
        const historyBefore = await scenario.history(scenario.recordId);
        const versionsBefore = await sql`SELECT id FROM code.versions WHERE code_id=${codeId}`;
        const activeBefore = await findCode(codeId);
        await expect(
          (async () =>
            codeAuthoringServices.submit(
              {
                codeId,
                entry: "code.ts",
                baseVersionId,
                files: {
                  "code.ts": `import { app, owner } from "@sdk"; app.post("/invoices/:record", async c => c.json(await owner.record.finalize({ table: "invoice", record: c.req.param("record"), revision: 0, idempotencyKey: "forbidden" }))); export default app;`,
                },
              },
              await resolveCodePermissions(codeId, context, "write"),
            ))(),
        ).rejects.toMatchObject({ code: "code_unattended_forbidden" });
        expect(await sql`SELECT id FROM code.versions WHERE code_id=${codeId}`).toEqual(versionsBefore);
        expect(await findCode(codeId)).toEqual(activeBefore);
        expect(await scenario.read(scenario.recordId)).toEqual(draft);
        expect(await scenario.history(scenario.recordId)).toEqual(historyBefore);
        phase = "person finalises with number_changed protection";
        const number = await scenario.nextNumber();
        expect(await scenario.finalize(scenario.recordId, z.number().parse(draft.revision), "RE-STALE")).toMatchObject({
          code: "NUMBER_CHANGED",
          record: null,
        });
        expect(await scenario.read(scenario.recordId)).toEqual(draft);
        expect(await scenario.history(scenario.recordId)).toEqual(historyBefore);
        expect(await scenario.nextNumber()).toBe(number);
        expect(await scenario.finalize(scenario.recordId, z.number().parse(draft.revision), number)).toMatchObject({
          code: "OK",
          record: { state: "final", number, pdf: draft.pdf, einvoice: draft.einvoice },
        });
        for (const examples of [false, true]) {
          phase = `invoice template Code, examples=${examples}`;
          const template = await grids.createTemplateScenario(user.id, examples);
          try {
            const input = { ...template.source, owner: { type: "grids.base", id: template.baseId }, title: template.name };
            await publishProvider(grids.meta, grids.provider, `http://${gateway}:${gridsServer.port}`);
            await publishProvider(MetaSchema.parse(coreApp.meta), coreProvider, process.env.CLOUD_CORE_INTERNAL_ORIGIN!);
            const signed = await signSessionToken({
              userId: user.id,
              sid: sessionId,
              authEpoch: 0,
              issuedAt: new Date(),
              expiresAt: sessionExpiry,
              signer: sessionSigner,
            });
            expect(await template.install("session_token=" + signed.token)).toBe(true);
            const installed = await installCodeOwnerProject(input, context);
            expect(await installCodeOwnerProject(input, context)).toEqual(installed);
            expect(template.source.files["README.md"]).toContain(examples ? "Bereitet Rechnungen" : "Prepares invoices");
            const installedCode = await findCode(installed.codeId);
            expect(installedCode).toMatchObject({ state: "draft", activeVersionId: null });
            if (!installedCode?.serviceAccountId) throw new Error("Template account missing");
            const dunning = await template.seedDunning();
            phase = `invoice template export/import, examples=${examples}`;
            const imported = await template.roundTrip();
            expect(imported.source).toEqual(template.source);
            const rebound = await installCodeOwnerProject({ ...input, owner: { ...input.owner, id: imported.baseId } }, context);
            expect(rebound.codeId).not.toBe(installed.codeId);
            expect(await findCode(rebound.codeId)).toMatchObject({
              owner: { kind: "resource", ref: { id: imported.baseId } },
              state: "draft",
              activeVersionId: null,
            });
            // A person explicitly chooses the page's audience; the shipped source defaults to deny.
            phase = `invoice template configured-audience submission, examples=${examples}`;
            const files = {
              ...template.source.files,
              "code.ts": template.source.files["code.ts"]!.replaceAll("new Date()", 'new Date("2026-12-09T12:00:00Z")').replace(
                "const allowedGroupIds: string[] = [];",
                'const allowedGroupIds: string[] = ["invoice-preparers"];',
              ),
            };
            if (process.env.CODE_TEMPLATE_ARTIFACTS)
              await Bun.write(
                join(process.env.CODE_TEMPLATE_ARTIFACTS, `configured-source-${examples ? "de" : "en"}.json`),
                JSON.stringify(files),
              );
            const saved = await codeAuthoringServices.submit(
              { codeId: installed.codeId, entry: "code.ts", files, baseVersionId: installed.versionId },
              await resolveCodePermissions(installed.codeId, context, "write"),
            );
            if (saved.submission.status === "pending")
              await decideCodeVersion(
                saved.submission.binding,
                { outcome: "approved" },
                await resolveCodePermissions(saved.submission.binding.codeId, context, "read"),
              );
            const refused = await activateCodeVersion(
              { codeId: installed.codeId, versionId: saved.submission.version.id, activationId: crypto.randomUUID() },
              await resolveCodePermissions(installed.codeId, context, "activation"),
            );
            await processCodeActivation(refused.id);
            expect(
              await readCodeActivation(
                { codeId: installed.codeId, activationId: refused.id },
                await resolveCodePermissions(installed.codeId, context, "read"),
              ),
            ).toMatchObject({
              state: "failed",
              failure: { code: "FORBIDDEN" },
            });
            const grant = await template.grant(installedCode.serviceAccountId);
            phase = `invoice template activation and execution, examples=${examples}`;
            const switched = await activateCodeVersion(
              { codeId: installed.codeId, versionId: saved.submission.version.id, activationId: crypto.randomUUID() },
              await resolveCodePermissions(installed.codeId, context, "activation"),
            );
            await processCodeActivation(switched.id);
            expect(
              await readCodeActivation(
                { codeId: installed.codeId, activationId: switched.id },
                await resolveCodePermissions(installed.codeId, context, "read"),
              ),
            ).toMatchObject({
              state: "active",
            });
            const invoke = async (method: "GET" | "POST", groupIds: string[], home: boolean | "dunning" = false) => {
              await until("template event runs finish before interactive admission", async () => {
                const [row] = await sql<
                  { count: number }[]
                >`SELECT count(*)::int AS count FROM code.runs WHERE code_id=${installed.codeId} AND state IN('queued','running')`;
                return row?.count === 0;
              });
              return requestCodeRoute({
                codeId: installed.codeId,
                versionId: saved.submission.version.id,
                entrypoint: home === "dunning" ? "route:GET:/mahnliste" : home ? "route:GET:/" : `route:${method}:/invoices/:record`,
                signal: AbortSignal.timeout(30_000),
                request: {
                  codeId: installed.codeId,
                  method,
                  path: home === "dunning" ? "/mahnliste" : home ? "/" : "/invoices/1",
                  locale: examples ? "de" : "en",
                  query: "",
                  params: { record: "1" },
                  contentType: "application/x-www-form-urlencoded",
                  body: "",
                  user: { id: user.id, username: user.uid, kind: "user", name: "Template manager", groupNames: [], groupIds },
                },
              });
            };
            expect(await invoke("POST", [])).toMatchObject({ kind: "json", status: 403 });
            await template.update({ ust: 0, brutto: 0 });
            const invoicePage = await invoke("GET", ["invoice-preparers"]);
            expect(invoicePage).toMatchObject({ kind: "html", status: 200 });
            if (invoicePage.kind === "html") {
              expect(invoicePage.body).toContain(examples ? "Beträge vorbereiten" : "Prepare amounts");
              expect(invoicePage.body).toContain(examples ? "119,00" : "119.00");
            }
            if (process.env.CODE_TEMPLATE_ARTIFACTS && invoicePage.kind === "html")
              await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "invoice.html"), invoicePage.body);
            const invoiceList = await invoke("GET", ["invoice-preparers"], true);
            expect(invoiceList).toMatchObject({ kind: "html", status: 200 });
            if (invoiceList.kind === "html") expect(invoiceList.body).toContain(examples ? "Rechnungen vorbereiten" : "Prepare invoices");
            if (process.env.CODE_TEMPLATE_ARTIFACTS && invoiceList.kind === "html")
              await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "invoices.html"), invoiceList.body);
            {
              expect(await invoke("GET", [], "dunning")).toMatchObject({ status: 403 });
              const overdue = await invoke("GET", ["invoice-preparers"], "dunning");
              expect(overdue).toMatchObject({ kind: "html", status: 200 });
              if (overdue.kind !== "html") throw new Error("Expected overdue HTML");
              for (const id of [dunning.partial, dunning.reminder]) expect(overdue.body).toContain(`href="/invoices/${id}"`);
              for (const id of [dunning.paid, dunning.today, dunning.draft, dunning.missing, dunning.reversed, dunning.reversal])
                expect(overdue.body).not.toContain(`href="/invoices/${id}"`);
              expect(overdue.body).toContain(examples ? "69,00" : "69.00");
              expect(overdue.body).toContain("<span>8</span>");
              expect(overdue.body).toContain("<span>11</span>");
              expect(overdue.body).toContain(examples ? "Noch keine Mahnung" : "No reminder yet");
              expect(overdue.body).toContain(examples ? "1. Mahnung" : "First dunning notice");
              expect(overdue.body).toContain(examples ? "Zahlung mit dem Kunden klären." : "Discuss payment with the customer.");
              if (process.env.CODE_TEMPLATE_ARTIFACTS)
                await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "dunning.html"), overdue.body);
            }
            expect(await invoke("POST", ["invoice-preparers"])).toMatchObject({ kind: "redirect" });
            expect(await template.read()).toMatchObject({ ust: 1900, brutto: 11900, state: "draft" });
            await template.deliver();
            await template.update({ ust: 0, brutto: 0 });
            await template.deliver();
            await until("shipped template VAT event", async () => (await template.read()).ust === 1900);
            await template.deliver();
            const preparedTemplate = await template.read();
            expect(await invoke("POST", ["invoice-preparers"])).toMatchObject({ kind: "redirect" });
            expect(await template.read()).toEqual(preparedTemplate);
            // A saved draft may have incomplete line items; preparing it must be a quiet no-op.
            const completeLines = preparedTemplate.positionen;
            await template.update({ positionen: null });
            const incompleteTemplate = await template.read();
            const incompletePage = await invoke("GET", ["invoice-preparers"]);
            expect(incompletePage).toMatchObject({ kind: "html", status: 200 });
            if (incompletePage.kind === "html") {
              expect(incompletePage.body).toContain(examples ? "Vervollständige die Rechnungsangaben" : "Complete the invoice details");
              expect(incompletePage.body).toMatch(/<button[^>]*disabled/);
              if (process.env.CODE_TEMPLATE_ARTIFACTS)
                await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "invoice-incomplete.html"), incompletePage.body);
            }
            expect(await invoke("POST", ["invoice-preparers"])).toMatchObject({ kind: "redirect" });
            expect(await template.read()).toEqual(incompleteTemplate);
            await template.update({ positionen: completeLines });
            const restoredTemplate = await template.read();
            if (process.env.CODE_TEMPLATE_ARTIFACTS) {
              const pageApp = new Hono<AuthContext & { Variables: { runtime: { apps: [] } } }>();
              pageApp.get("/page", async (c) => {
                c.set("actor", { kind: "user", user });
                c.set("user", user);
                c.set("accessSubject", { type: "user", userId: user.id });
                c.set("credentialKind", "session");
                c.set("runtime", { apps: [] });
                return c.json(
                  await loadCodePage(c, {
                    owner: { ref: input.owner, title: "Rechnungen" },
                    href: `/app/grids/${template.baseId}/-/automationen`,
                    canManageOwner: true,
                    ui: "v2",
                  }),
                );
              });
              const response = await pageApp.request("http://grids.test/page", {
                headers: { cookie: "session_token=" + signed.token, "x-cloud-locale": examples ? "de" : "en" },
              });
              const model = await response.text();
              expect(JSON.parse(model)).toMatchObject({
                state: {
                  kind: "ready",
                  code: { state: "active" },
                  pages: {
                    pages: [
                      { title: examples ? "Rechnungen vorbereiten" : "Prepare invoices" },
                      { title: examples ? "Mahnliste" : "Overdue invoices" },
                    ],
                  },
                  words: {
                    current: {
                      description: {
                        state: "visible",
                        modelLabel: examples ? "aus README.md · nicht von Cloud geprüft" : "from README.md · not checked by Cloud",
                      },
                    },
                  },
                },
              });
              expect(model).toContain(examples ? "USt berechnen" : "Calculate VAT");
              if (examples) expect(model).toContain("Datensatz gespeichert");
              await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "code-page.json"), model);
            }
            await template.revoke(grant);
            expect([403, 404]).toContain((await invoke("POST", ["invoice-preparers"])).status);
            expect(await invoke("GET", ["invoice-preparers"], "dunning")).toMatchObject({ status: 500 });
            expect(await template.read()).toEqual(restoredTemplate);
            await expect(installCodeOwnerProject(input, context)).rejects.toMatchObject({ code: "CONFLICT" });
            console.info(
              `Invoice template Code examples=${examples}: checked install, idempotent receipt, real workerd GET/POST, explicit audience and grant, no save loop, revocation, real event, source export/import and owner rebinding, edited-source protection`,
            );
          } finally {
            await template.cleanup();
          }
        }
      }
      if (templateKind === "inventory") {
        const visitors = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name)
        VALUES('inventory-other','local','user','Example borrower'),('inventory-newcomer','local','user','Example newcomer') RETURNING id`;
        const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups(cn,provider,name)
          VALUES('inventory-borrowers','local','Borrowers') RETURNING id`;
        await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${visitors[0]!.id}::uuid,${group!.id}::uuid)`;
        const [deskGroup] = await sql<{ id: string }[]>`INSERT INTO auth.groups(cn,provider,name)
          VALUES('inventory-desk','local','Return desk') RETURNING id`;
        await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${visitors[1]!.id}::uuid,${deskGroup!.id}::uuid)`;
        for (const examples of [false, true]) {
          phase = `inventory template Code, examples=${examples}`;
          const template = await grids.createInventoryTemplateScenario(user.id, visitors[0]!.id, examples);
          try {
            const input = { ...template.source, owner: { type: "grids.base", id: template.baseId }, title: template.name };
            const signed = await signSessionToken({
              userId: user.id,
              sid: sessionId,
              authEpoch: 0,
              issuedAt: new Date(),
              expiresAt: sessionExpiry,
              signer: sessionSigner,
            });
            expect(await template.install("session_token=" + signed.token)).toBe(true);
            const installed = await installCodeOwnerProject(input, context);
            const code = await findCode(installed.codeId);
            expect(code).toMatchObject({ state: "draft", activeVersionId: null });
            if (!code?.serviceAccountId) throw new Error("Missing inventory Code account");
            expect(template.source.files["code.ts"]).toContain("const borrowerGroupIds: string[] = [];");
            expect(template.source.files["code.ts"]).toContain("const deskGroupIds: string[] = [];");
            const imported = await template.roundTrip();
            expect(imported.source).toEqual(template.source);
            const rebound = await installCodeOwnerProject({ ...input, owner: { ...input.owner, id: imported.baseId } }, context);
            expect(rebound.codeId).not.toBe(installed.codeId);
            expect(await findCode(rebound.codeId)).toMatchObject({
              owner: { kind: "resource", ref: { id: imported.baseId } },
              activeVersionId: null,
            });
            const files = {
              ...template.source.files,
              "code.ts": template.source.files["code.ts"]!.replace(
                "const borrowerGroupIds: string[] = [];",
                `const borrowerGroupIds: string[] = ["borrowers", ${JSON.stringify(group!.id)}];`,
              ).replace(
                "const deskGroupIds: string[] = [];",
                `const deskGroupIds: string[] = ["return-desk", ${JSON.stringify(deskGroup!.id)}];`,
              ),
            };
            const saved = await codeAuthoringServices.submit(
              { codeId: installed.codeId, entry: "code.ts", files, baseVersionId: installed.versionId },
              await resolveCodePermissions(installed.codeId, context, "write"),
            );
            if (saved.submission.status === "pending")
              await decideCodeVersion(
                saved.submission.binding,
                { outcome: "approved" },
                await resolveCodePermissions(saved.submission.binding.codeId, context, "read"),
              );
            const missingGrant = await activateCodeVersion(
              { codeId: installed.codeId, versionId: saved.submission.version.id, activationId: crypto.randomUUID() },
              await resolveCodePermissions(installed.codeId, context, "activation"),
            );
            await processCodeActivation(missingGrant.id);
            // Page-only Code can be active without a target grant; SDK calls still check its live access.
            expect(
              await readCodeActivation(
                { codeId: installed.codeId, activationId: missingGrant.id },
                await resolveCodePermissions(installed.codeId, context, "read"),
              ),
            ).toMatchObject({
              state: "active",
            });
            const { manifest } = await codeRequestVersion(installed.codeId);
            const invoke = async (method: "GET" | "POST", path: string, groups: string[], body = "", visitor = user.id, query = "") => {
              phase = `inventory template examples=${examples}, ${method} ${path}`;
              await until("inventory requests settle before the next admission", async () => {
                const [row] = await sql<
                  { count: number }[]
                >`SELECT count(*)::int AS count FROM code.runs WHERE code_id=${installed.codeId} AND state IN('queued','running')`;
                return row?.count === 0;
              });
              const entry = manifest.entrypoints.find(
                (entry) => entry.kind === "route" && entry.route && matchCodeRoute(entry.route, method, path),
              );
              if (!entry?.route) throw new Error("Missing inventory route");
              return requestCodeRoute({
                codeId: installed.codeId,
                versionId: saved.submission.version.id,
                entrypoint: entry.entrypoint,
                signal: AbortSignal.timeout(30_000),
                request: {
                  codeId: installed.codeId,
                  method,
                  path,
                  query: query ? "?" + query : "",
                  params: matchCodeRoute(entry.route, method, path)!,
                  contentType: "application/x-www-form-urlencoded",
                  body,
                  user: {
                    id: visitor,
                    username: "inventory-visitor",
                    name: "Inventory visitor",
                    kind: "user",
                    groupNames: [],
                    groupIds: groups,
                  },
                },
              });
            };
            expect([403, 404]).toContain((await invoke("GET", "/", ["borrowers"])).status);
            const grant = await template.grant(code.serviceAccountId);
            expect(await template.canRead(visitors[0]!.id)).toBe(false);
            const hosted = await hostedTemplatePage(installed.codeId, visitors[0]!.id);
            expect(hosted.status).toBe(200);
            const hostedBody = await hosted.text();
            expect(hostedBody).toContain(examples ? "Beispielprojektor" : "Example projector");
            expect(hostedBody).not.toContain(examples ? "Beispielbohrmaschine" : "Example drill");
            expect(await template.canRead(visitors[1]!.id)).toBe(false);
            const hostedDesk = await hostedTemplatePage(installed.codeId, visitors[1]!.id, { path: "/returns" });
            expect(hostedDesk.status).toBe(403);
            expect(await hostedDesk.json()).toEqual({ code: "code_page_access_denied" });
            for (const [path, groups] of [
              ["/", ["borrowers"]],
              ["/returns", ["return-desk"]],
            ] as const) {
              const failed = await unavailable(() => invoke("GET", path, [...groups]));
              expect(failed).toMatchObject({ kind: "html", status: 500 });
              if (failed.kind === "html") {
                expect(failed.body).toContain(
                  examples ? "Die Änderung konnte nicht bestätigt werden" : "The change could not be confirmed",
                );
                expect(failed.body).toContain(`href="${path}"`);
                expect(failed.body).not.toContain("Internal fixture failure");
              }
              expect(failed.reads.some((read) => read.kind === "query")).toBe(true);
            }
            expect(
              await sql`SELECT id FROM code.runs WHERE code_id=${installed.codeId} AND state='failed' AND input='null'::jsonb AND output IS NULL`,
            ).toHaveLength(2);
            expect(await invoke("GET", "/", [])).toMatchObject({ kind: "json", status: 403 });
            expect(await invoke("GET", "/returns", ["borrowers"])).toMatchObject({ kind: "json", status: 403 });
            expect(manifest.entrypoints.some((entry) => entry.route && matchCodeRoute(entry.route, "GET", "/%72eturns"))).toBe(false);
            expect(await invoke("GET", "/", ["return-desk"])).toMatchObject({ kind: "json", status: 403 });
            expect(await invoke("POST", "/borrow", ["return-desk"])).toMatchObject({ kind: "json", status: 403 });
            const mine = await invoke("GET", "/", ["borrowers"]);
            expect(mine).toMatchObject({ kind: "html", status: 200 });
            if (mine.kind === "html") {
              expect(mine.body).toContain(examples ? "Meine Ausleihen" : "My loans");
              expect(mine.body).toContain(examples ? "Beispielbohrmaschine" : "Example drill");
              expect(mine.body).not.toContain(examples ? "Beispielprojektor" : "Example projector");
              expect(mine.body).not.toContain("Example borrower");
            }
            const empty = await invoke("GET", "/", ["borrowers"], "", visitors[1]!.id);
            if (empty.kind === "html") {
              expect(empty.body).toContain(examples ? "Du hast noch keine Ausleihen" : "You have no loans yet");
              if (process.env.CODE_TEMPLATE_ARTIFACTS && examples)
                await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "inventory-empty.html"), empty.body);
            }
            const originalLoans = await template.loans();
            const otherLoan = await template.readLoan(template.otherLoan);
            expect(
              await invoke("POST", "/returns/" + template.otherLoan, ["borrowers"], "returned=2026-12-15&revision=" + otherLoan.revision),
            ).toMatchObject({ kind: "json", status: 403 });
            expect(
              manifest.entrypoints.some((entry) => entry.route && matchCodeRoute(entry.route, "POST", "/%72eturns/" + template.otherLoan)),
            ).toBe(false);
            expect(await template.loans()).toEqual(originalLoans);
            const key = "11111111-2222-4333-8444-555555555555";
            const borrow = new URLSearchParams({
              item: "3",
              from: "2026-12-14",
              until: "2026-12-15",
              key,
              person: "account:" + visitors[0]!.id,
            }).toString();
            expect(JSON.stringify(await invoke("POST", "/borrow", ["borrowers"], borrow.replace("2026-12-15", "2026-12-13")))).toContain(
              "error=INVALID",
            );
            expect(await template.loans()).toEqual(originalLoans);
            const invalid = await invoke(
              "GET",
              "/",
              ["borrowers"],
              "",
              user.id,
              "error=INVALID&item=3&from=2026-12-14&until=2026-12-13&key=" + key,
            );
            if (invalid.kind === "html") {
              expect(invalid.body).toContain('value="2026-12-13"');
              if (process.env.CODE_TEMPLATE_ARTIFACTS && examples)
                await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "inventory-invalid.html"), invalid.body);
            }
            expect(await invoke("POST", "/borrow", ["borrowers"], borrow)).toMatchObject({ kind: "redirect" });
            const borrowed = await template.loans();
            expect(borrowed).toHaveLength(originalLoans.length + 1);
            const loan = borrowed.find((row) => row.gegenstand === 3 && row.zurueck_am === null);
            expect(loan).toMatchObject({ person: "account:" + user.id, von: "2026-12-14", bis: "2026-12-15" });
            if (!loan) throw new Error("Missing borrowed item");
            expect(await invoke("POST", "/borrow", ["borrowers"], borrow)).toMatchObject({ kind: "redirect" });
            expect(await template.loans()).toEqual(borrowed);
            const competing = borrow.replace(key, "66666666-7777-4888-8999-000000000000");
            expect(JSON.stringify(await invoke("POST", "/borrow", ["borrowers"], competing, visitors[0]!.id))).toContain("error=unique");
            const conflict = await invoke("GET", "/", ["borrowers"], "", user.id, "error=unique");
            expect(conflict.kind).toBe("html");
            if (conflict.kind === "html") expect(conflict.body).toContain(examples ? "bereits ausgeliehen" : "already on loan");
            expect(await template.loans()).toEqual(borrowed);
            const personal = await invoke("GET", "/", ["borrowers"]);
            if (personal.kind === "html") {
              expect(personal.body).toContain(examples ? "Noch nicht zurückgegeben." : "Not returned yet.");
              expect(personal.body).toContain(examples ? ">Zeitraum</th>" : ">Period</th>");
              expect(personal.body).toContain(examples ? "Es sind keine Gegenstände verfügbar." : "No items are available.");
              expect(personal.body).not.toContain(examples ? "Blättere weiter" : "Check the next page");
            }
            const desk = await invoke("GET", "/returns", ["return-desk"]);
            expect(desk).toMatchObject({ kind: "html", status: 200 });
            if (desk.kind === "html") {
              expect(desk.body).toContain("Example borrower");
              expect(desk.body).toContain(examples ? "Von Example borrower ausgeliehen, " : "Borrowed by Example borrower, ");
              expect(desk.body).not.toContain(examples ? "Ausgeliehen von:" : "Borrower:");
            }
            if (process.env.CODE_TEMPLATE_ARTIFACTS && examples) {
              if (personal.kind === "html")
                await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "inventory-mine.html"), personal.body);
              if (desk.kind === "html") await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "inventory-returns.html"), desk.body);
            }
            const record = String(loan.id);
            expect(
              await invoke("POST", "/returns/" + record, ["borrowers"], "returned=2026-12-15&revision=" + loan.revision),
            ).toMatchObject({
              kind: "json",
              status: 403,
            });
            expect(
              JSON.stringify(await invoke("POST", "/returns/" + record, ["return-desk"], "returned=2026-12-15&revision=999")),
            ).toContain("error=record_changed");
            expect(
              JSON.stringify(await invoke("POST", "/returns/" + record, ["return-desk"], "returned=2026-12-13&revision=" + loan.revision)),
            ).toContain("error=INVALID");
            expect(await template.loans()).toEqual(borrowed);
            const returned = "returned=2026-12-15&revision=" + loan.revision;
            expect(await invoke("POST", "/returns/" + record, ["return-desk"], returned)).toMatchObject({ kind: "redirect" });
            const confirmed = await template.readLoan(record);
            expect(confirmed).toMatchObject({ zurueck_am: "2026-12-15" });
            const afterReturn = await invoke("GET", "/", ["borrowers"]);
            expect(afterReturn.kind).toBe("html");
            if (afterReturn.kind === "html")
              expect(afterReturn.body).toContain(examples ? "Am 15.12.2026 zurückgegeben." : "Returned on Dec 15, 2026.");
            await invoke("POST", "/returns/" + record, ["return-desk"], returned);
            expect(await template.readLoan(record)).toEqual(confirmed);
            if (process.env.CODE_TEMPLATE_ARTIFACTS && examples) {
              const pageApp = new Hono<AuthContext & { Variables: { runtime: { apps: [] } } }>();
              pageApp.get("/page", async (c) => {
                c.set("actor", { kind: "user", user });
                c.set("user", user);
                c.set("accessSubject", { type: "user", userId: user.id });
                c.set("credentialKind", "session");
                c.set("runtime", { apps: [] });
                return c.json(
                  await loadCodePage(c, {
                    owner: { ref: input.owner, title: "Inventar" },
                    href: `/app/grids/${template.baseId}/-/automationen`,
                    canManageOwner: true,
                    ui: "v2",
                  }),
                );
              });
              const model = await pageApp.request("http://grids.test/page", {
                headers: { cookie: "session_token=" + signed.token, "x-cloud-locale": "de" },
              });
              const text = await model.text();
              expect(JSON.parse(text)).toMatchObject({
                state: {
                  kind: "ready",
                  code: { state: "active" },
                  pages: { pages: [{ title: "Meine Ausleihen" }, { title: "Rückgabe an der Theke" }] },
                  words: { current: { description: { state: "visible", modelLabel: "aus README.md · nicht von Cloud geprüft" } } },
                },
              });
              await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "inventory-code-page.json"), text);
            }
            const beforeRevoke = await template.loans();
            await template.revoke(grant);
            expect([403, 404]).toContain((await invoke("GET", "/", ["borrowers"])).status);
            expect([403, 404]).toContain((await invoke("POST", "/borrow", ["borrowers"], competing)).status);
            expect([403, 404]).toContain(
              (await invoke("POST", "/returns/" + template.ownLoan, ["return-desk"], "returned=2026-12-15&revision=0")).status,
            );
            expect(await template.loans()).toEqual(beforeRevoke);
            console.info(
              `Inventory template examples=${examples}: real install, separate audiences, own loans, lend/replay/conflict, return/revision, revoked grants, archive owner rebinding`,
            );
          } finally {
            await template.cleanup();
          }
        }
      }
      if (templateKind === "receipts") {
        for (const examples of [false, true]) {
          phase = `receipt template examples=${examples}`;
          const template = await grids.createTemplateScenario(user.id, examples, "belege");
          try {
            const input = { ...template.source, owner: { type: "grids.base", id: template.baseId }, title: template.name };
            const signed = await signSessionToken({
              userId: user.id,
              sid: sessionId,
              authEpoch: 0,
              issuedAt: new Date(),
              expiresAt: sessionExpiry,
              signer: sessionSigner,
            });
            await publishProvider(grids.meta, grids.provider, `http://${gateway}:${gridsServer.port}`);
            await publishProvider(MetaSchema.parse(coreApp.meta), coreProvider, process.env.CLOUD_CORE_INTERNAL_ORIGIN!);
            expect(await template.install("session_token=" + signed.token)).toBe(true);
            const installed = await installCodeOwnerProject(input, context);
            expect(await installCodeOwnerProject(input, context)).toEqual(installed);
            const code = await findCode(installed.codeId);
            expect(code).toMatchObject({ state: "draft", activeVersionId: null });
            if (!code?.serviceAccountId) throw new Error("Missing receipt Code account");
            expect(template.source.files["code.ts"]).toContain("const allowedGroupIds: string[] = [];");
            const imported = await template.roundTrip();
            expect(imported.source).toEqual(template.source);
            const rebound = await installCodeOwnerProject({ ...input, owner: { ...input.owner, id: imported.baseId } }, context);
            expect(rebound.codeId).not.toBe(installed.codeId);
            expect(await findCode(rebound.codeId)).toMatchObject({
              owner: { kind: "resource", ref: { id: imported.baseId } },
              activeVersionId: null,
            });
            const files = {
              ...template.source.files,
              "code.ts": template.source.files["code.ts"]!.replace(
                "const allowedGroupIds: string[] = [];",
                'const allowedGroupIds: string[] = ["bookkeepers"];',
              ),
            };
            const saved = await codeAuthoringServices.submit(
              { codeId: installed.codeId, entry: "code.ts", files, baseVersionId: installed.versionId },
              await resolveCodePermissions(installed.codeId, context, "write"),
            );
            if (saved.submission.status === "pending")
              await decideCodeVersion(
                saved.submission.binding,
                { outcome: "approved" },
                await resolveCodePermissions(saved.submission.binding.codeId, context, "read"),
              );
            const switched = await activateCodeVersion(
              { codeId: installed.codeId, versionId: saved.submission.version.id, activationId: crypto.randomUUID() },
              await resolveCodePermissions(installed.codeId, context, "activation"),
            );
            await processCodeActivation(switched.id);
            expect(
              await readCodeActivation(
                { codeId: installed.codeId, activationId: switched.id },
                await resolveCodePermissions(installed.codeId, context, "read"),
              ),
            ).toMatchObject({
              state: "active",
            });
            const { manifest } = await codeRequestVersion(installed.codeId);
            const invoke = async (method: "GET" | "POST", path: string, groupIds = ["bookkeepers"], body = "", query = "") => {
              phase = `receipt examples=${examples}: ${method} ${path}`;
              await until(
                "receipt request settled",
                async () =>
                  (await sql`SELECT id FROM code.runs WHERE code_id=${installed.codeId} AND state IN('queued','running')`).length === 0,
              );
              const entry = manifest.entrypoints.find(
                (entry) => entry.kind === "route" && entry.route && matchCodeRoute(entry.route, method, path),
              );
              if (!entry?.route) throw new Error("Missing receipt route");
              return requestCodeRoute({
                codeId: installed.codeId,
                versionId: saved.submission.version.id,
                entrypoint: entry.entrypoint,
                signal: AbortSignal.timeout(30_000),
                request: {
                  codeId: installed.codeId,
                  method,
                  path,
                  query,
                  params: matchCodeRoute(entry.route, method, path)!,
                  contentType: "application/x-www-form-urlencoded",
                  body,
                  user: { id: user.id, username: user.uid, kind: "user", name: "Example accountant", groupNames: [], groupIds },
                },
              });
            };
            expect(await invoke("GET", "/", [])).toMatchObject({ kind: "json", status: 403 });
            expect(await invoke("GET", "/")).toMatchObject({ kind: "json", status: 404 });
            const grant = await template.grant(code.serviceAccountId);
            const failed = await unavailable(() => invoke("GET", "/receipts/" + template.recordId));
            expect(failed).toMatchObject({ kind: "html", status: 500 });
            if (failed.kind === "html") {
              expect(failed.body).toContain(examples ? "Der Beleg konnte nicht geladen werden" : "The receipt could not be loaded");
              expect(failed.body).toContain('href="/"');
              expect(failed.body).not.toContain("Internal fixture failure");
            }
            expect(failed.reads.some((read) => read.kind === "query")).toBe(true);
            expect(await invoke("GET", "/receipts/999")).toMatchObject({
              kind: "json",
              status: 404,
              body: JSON.stringify({
                error: examples
                  ? "Dieser Beleg ist nicht mehr vorhanden. Kehre zur Belegliste zurück."
                  : "This receipt no longer exists. Return to the receipt list.",
              }),
            });
            const detail = "/receipts/" + template.recordId;
            await until(
              "receipt not-found run settled",
              async () =>
                (await sql`SELECT id FROM code.runs WHERE code_id=${installed.codeId} AND state IN('queued','running')`).length === 0,
            );
            expect(
              await sql`SELECT id FROM code.runs WHERE code_id=${installed.codeId} AND state='failed' AND input='null'::jsonb AND output IS NULL`,
            ).toHaveLength(1);
            const csvPath = detail + "/export.csv";
            const draft = await template.read();
            const draftPage = await invoke("GET", detail);
            expect(draftPage).toMatchObject({ kind: "html" });
            if (draftPage.kind === "html")
              expect(draftPage.body).toContain(examples ? "Finalisiere diesen Beleg" : "Finalize this receipt");
            expect(await invoke("POST", csvPath)).toMatchObject({ kind: "html" });
            expect(await template.read()).toEqual(draft);
            await template.finalize();
            const finalized = await template.read();
            expect(finalized.state).toBe("final");
            const list = await invoke("GET", "/");
            const ready = await invoke("GET", detail);
            expect(list).toMatchObject({ kind: "html" });
            expect(ready).toMatchObject({ kind: "html" });
            if (ready.kind === "html") {
              expect(ready.body).toContain(examples ? "Buchung vorbereiten" : "Prepare posting");
              expect(ready.body).toContain(examples ? "70,20" : "119.00");
              expect(ready.body).toContain('name="a0"');
              expect(ready.body).not.toContain('name="a0" inputmode="numeric" pattern="[0-9]{1,9}" maxlength="9" required value="4400"');
            }
            const fields = {
              revision: String(finalized.revision),
              consultant: "1001",
              client: "1",
              fiscal: "2026-01-01",
              length: "4",
              document: examples ? "EXAMPLE-001" : "CREDIT-001",
              text: examples ? "Beispielbeleg" : "Example credit",
              a0: "4400",
              c0: "70000",
              k0: "0009",
              ...(examples ? { a1: "4300", c1: "70000", k1: "0008" } : {}),
            };
            const submit = (change = {}) =>
              invoke("POST", csvPath, ["bookkeepers"], new URLSearchParams({ ...fields, ...change }).toString());
            const invalid = await submit({ a0: "0" });
            expect(invalid).toMatchObject({ kind: "html" });
            if (invalid.kind === "html") {
              expect(invalid.body).toContain('role="alert"');
              expect(invalid.body).toContain('value="1001"');
              expect(invalid.body).toContain(examples ? "Prüfe die Kontierung" : "Check the accounting details");
            }
            for (const invalidFields of [
              { fiscal: "2027-01-01" },
              { document: "bad;number" },
              { k0: "9" },
              { a0: "123456" },
              { consultant: "1000" },
              { revision: "-1" },
            ]) {
              const invalidResult = await submit(invalidFields);
              expect(invalidResult).toMatchObject({ kind: "html" });
              if (invalidResult.kind !== "html") throw new Error("Missing validation page");
              expect(invalidResult.body).toContain('role="alert"');
              expect(invalidResult.body).toContain(
                "revision" in invalidFields
                  ? examples
                    ? "Der Beleg wurde geändert"
                    : "The receipt changed"
                  : examples
                    ? "Prüfe die Kontierung"
                    : "Check the accounting details",
              );
            }
            expect(await invoke("POST", csvPath, [], new URLSearchParams(fields).toString())).toMatchObject({ kind: "json", status: 403 });
            const download = await submit();
            expect(download).toMatchObject({
              kind: "file",
              status: 200,
              name: (examples ? "beleg-" : "receipt-") + template.recordId + ".csv",
            });
            if (download.kind !== "file") throw new Error("No receipt file");
            const file = download.file;
            const bytes = file
              ? await new Response(
                  codeFileBody({
                    file,
                    signal: AbortSignal.timeout(30_000),
                    authorize: async () => {
                      expect(
                        await checkCodeRouteReads({
                          reads: await readCodeRequestReads(file.runId),
                          route: { public: false },
                          visitor: context.authority,
                          locale: context.locale ?? "en",
                          signal: context.signal ?? AbortSignal.timeout(30_000),
                        }),
                      ).toBe("deliver");
                    },
                    settled: () => awaitCodeFileSettlement(file.runId, AbortSignal.timeout(30_000)),
                    finish: (status, code) => finishCodeRequest(file.runId, status, code),
                  }),
                ).text()
              : Buffer.from(download.body, "base64").toString("utf8");
            expect(bytes).toContain('"EXTF";700;21;"Buchungsstapel";13;');
            const csvLines = bytes.trimEnd().split("\r\n");
            expect(csvLines).toHaveLength(examples ? 4 : 3);
            const date = String(finalized.datum).replaceAll("-", "");
            expect(csvLines[0]!.split(";").slice(10, 16)).toEqual(["1001", "1", "20260101", "4", date, date]);
            for (const csvLine of csvLines.slice(2)) {
              const columns = csvLine.split(";");
              expect(columns[9]).toBe(date.slice(6, 8) + date.slice(4, 6));
              expect(columns[10]).toBe('"' + fields.document + '"');
              expect(columns[13]).toBe('"' + fields.text + '"');
            }
            expect(csvLines[2]!.split(";").slice(0, 9)).toEqual([
              examples ? "59,50" : "119,00",
              examples ? '"S"' : '"H"',
              '"EUR"',
              "",
              "",
              "",
              "4400",
              "70000",
              '"0009"',
            ]);
            if (examples) expect(csvLines[3]).toContain('10,70;"S";"EUR";;;;4300;70000;"0008"');
            expect(await template.read()).toEqual(finalized);
            expect(await invoke("GET", "/", ["bookkeepers"], "", "?offset=-1")).toMatchObject({ kind: "json", status: 400 });
            if (process.env.CODE_TEMPLATE_ARTIFACTS && examples) {
              for (const [name, result] of [
                ["receipts", list],
                ["receipt", ready],
                ["receipt-draft", draftPage],
                ["receipt-invalid", invalid],
              ] as const)
                if (result.kind === "html") await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, name + ".html"), result.body);
              await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "receipt.csv"), bytes);
              const pageApp = new Hono<AuthContext & { Variables: { runtime: { apps: [] } } }>();
              pageApp.get("/page", async (c) => {
                c.set("actor", { kind: "user", user });
                c.set("user", user);
                c.set("accessSubject", { type: "user", userId: user.id });
                c.set("credentialKind", "session");
                c.set("runtime", { apps: [] });
                return c.json(
                  await loadCodePage(c, {
                    owner: { ref: input.owner, title: "Belege" },
                    href: `/app/grids/${template.baseId}/-/automationen`,
                    canManageOwner: true,
                    ui: "v2",
                  }),
                );
              });
              const model = await (
                await pageApp.request("http://grids.test/page", {
                  headers: { cookie: "session_token=" + signed.token, "x-cloud-locale": "de" },
                })
              ).text();
              expect(JSON.parse(model)).toMatchObject({ state: { kind: "ready", pages: { pages: [{ title: "Belege exportieren" }] } } });
              await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "receipts-code-page.json"), model);
            }
            await template.revoke(grant);
            expect(await submit()).toMatchObject({ kind: "json", status: 404 });
            expect(await template.read()).toEqual(finalized);
          } finally {
            await template.cleanup();
          }
        }
      }
      if (templateKind === "bookings") {
        for (const examples of [false, true]) {
          phase = `booking template examples=${examples}`;
          const [other] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name)
            VALUES(${"booking-other-" + examples},'local','user','Another booker') RETURNING id`;
          const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups(cn,provider,name)
            VALUES(${"booking-group-" + examples},'local',${"Bookers " + examples}) RETURNING id`;
          await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${other!.id}::uuid,${group!.id}::uuid)`;
          const template = await grids.createBookingTemplateScenario(user.id, other!.id, examples);
          try {
            const input = { ...template.source, owner: { type: "grids.base", id: template.baseId }, title: template.name };
            const signed = await signSessionToken({
              userId: user.id,
              sid: sessionId,
              authEpoch: 0,
              issuedAt: new Date(),
              expiresAt: sessionExpiry,
              signer: sessionSigner,
            });
            await publishProvider(grids.meta, grids.provider, `http://${gateway}:${gridsServer.port}`);
            await publishProvider(MetaSchema.parse(coreApp.meta), coreProvider, process.env.CLOUD_CORE_INTERNAL_ORIGIN!);
            expect(await template.install("session_token=" + signed.token)).toBe(true);
            const installed = await installCodeOwnerProject(input, context);
            expect(await installCodeOwnerProject(input, context)).toEqual(installed);
            const code = await findCode(installed.codeId);
            expect(code).toMatchObject({ state: "draft", activeVersionId: null });
            if (!code?.serviceAccountId) throw new Error("Missing booking Code account");
            expect(template.source.files["code.ts"]).toContain("const allowedGroupIds: string[] = [];");
            const imported = await template.roundTrip();
            expect(imported.source).toEqual(template.source);
            const rebound = await installCodeOwnerProject({ ...input, owner: { ...input.owner, id: imported.baseId } }, context);
            expect(rebound.codeId).not.toBe(installed.codeId);
            expect(await findCode(rebound.codeId)).toMatchObject({
              owner: { kind: "resource", ref: { id: imported.baseId } },
              activeVersionId: null,
            });
            const files = {
              ...template.source.files,
              "code.ts": template.source.files["code.ts"]!.replace(
                "const allowedGroupIds: string[] = [];",
                `const allowedGroupIds: string[] = ["bookers", ${JSON.stringify(group!.id)}];`,
              ),
            };
            const saved = await codeAuthoringServices.submit(
              { codeId: installed.codeId, entry: "code.ts", files, baseVersionId: installed.versionId },
              await resolveCodePermissions(installed.codeId, context, "write"),
            );
            if (saved.submission.status === "pending")
              await decideCodeVersion(
                saved.submission.binding,
                { outcome: "approved" },
                await resolveCodePermissions(saved.submission.binding.codeId, context, "read"),
              );
            const switched = await activateCodeVersion(
              { codeId: installed.codeId, versionId: saved.submission.version.id, activationId: crypto.randomUUID() },
              await resolveCodePermissions(installed.codeId, context, "activation"),
            );
            await processCodeActivation(switched.id);
            expect(
              await readCodeActivation(
                { codeId: installed.codeId, activationId: switched.id },
                await resolveCodePermissions(installed.codeId, context, "read"),
              ),
            ).toMatchObject({
              state: "active",
            });
            const { manifest } = await codeRequestVersion(installed.codeId);
            expect(manifest.entrypoints.filter((entry) => entry.kind === "route").map((entry) => entry.title)).toEqual(
              examples ? ["Meine Buchungen", "Ressource buchen"] : ["My bookings", "Book a resource"],
            );
            const invoke = async (
              method: "GET" | "POST",
              body = "",
              groupIds = ["bookers"],
              query = "",
              visitor = user.id,
              wait = true,
            ) => {
              phase = `bookings examples=${examples}: ${method}`;
              if (wait)
                await until(
                  "booking request settled",
                  async () =>
                    (await sql`SELECT id FROM code.runs WHERE code_id=${installed.codeId} AND state IN('queued','running')`).length === 0,
                );
              const path = method === "GET" ? "/" : "/book";
              const entry = manifest.entrypoints.find((entry) => entry.route && matchCodeRoute(entry.route, method, path));
              if (!entry?.route) throw new Error("Missing booking route");
              return requestCodeRoute({
                codeId: installed.codeId,
                versionId: saved.submission.version.id,
                entrypoint: entry.entrypoint,
                signal: AbortSignal.timeout(30_000),
                request: {
                  codeId: installed.codeId,
                  method,
                  path,
                  query: query ? "?" + query : "",
                  params: {},
                  contentType: "application/x-www-form-urlencoded",
                  body,
                  user: { id: visitor, username: "booker", name: "Alex Beispiel", kind: "user", groupNames: [], groupIds },
                },
              });
            };
            expect(await invoke("GET", "", [])).toMatchObject({ kind: "json", status: 403 });
            expect([403, 404]).toContain((await invoke("GET")).status);
            const grant = await template.grant(code.serviceAccountId);
            expect(await template.canRead(other!.id)).toBe(false);
            const hosted = await hostedTemplatePage(installed.codeId, other!.id);
            expect(hosted.status).toBe(200);
            const hostedBody = await hosted.text();
            expect(hostedBody).toContain("Private other booking");
            expect(hostedBody).not.toContain("Own planning");
            const csrf = hosted.headers.get("X-Code-CSRF");
            if (!csrf) throw new Error("Missing visitor session CSRF value");
            const beforeHosted = await template.bookings();
            const hostedForm = new URLSearchParams({
              resource: template.resource,
              purpose: "Hosted planning",
              start: "2027-03-01T09:00",
              end: "2027-03-01T10:00",
              kind: examples ? "Besprechung" : "Meeting",
              key: "11111111-2222-4333-8444-888888888888",
            });
            const refusedPost = await hostedTemplatePage(installed.codeId, other!.id, {
              path: "/book",
              method: "POST",
              body: hostedForm,
            });
            expect(refusedPost.status).toBe(403);
            expect(await refusedPost.json()).toEqual({ code: "code_csrf_required" });
            expect(await template.bookings()).toEqual(beforeHosted);
            hostedForm.set("_csrf", csrf);
            const hostedPost = await hostedTemplatePage(installed.codeId, other!.id, {
              path: "/book",
              method: "POST",
              body: hostedForm,
            });
            expect(hostedPost.status).toBe(303);
            expect(hostedPost.headers.get("Location")).toBe(`/code/${installed.codeId}/?saved=1`);
            const afterHosted = await template.bookings();
            expect(afterHosted).toHaveLength(beforeHosted.length + 1);
            expect(afterHosted.filter((row) => row.zweck === "Hosted planning")).toHaveLength(1);
            expect(afterHosted.find((row) => row.zweck === "Hosted planning")).toMatchObject({ person: "account:" + other!.id });
            const failure = await unavailable(() => invoke("GET"));
            expect(failure).toMatchObject({ kind: "html", status: 500 });
            if (failure.kind === "html") {
              expect(failure.body).toContain('role="alert"');
              expect(failure.body).not.toContain("Internal fixture failure");
            }
            const mine = await invoke("GET");
            expect(mine).toMatchObject({ kind: "html", status: 200 });
            if (mine.kind === "html") {
              expect(mine.body).toContain("Own planning");
              expect(mine.body).not.toContain("Private other booking");
              expect(mine.body).toContain(examples ? "Meine Buchungen" : "My bookings");
            }
            const original = await template.bookings();
            const key = "11111111-2222-4333-8444-555555555555";
            const form = new URLSearchParams({
              resource: template.resource,
              purpose: "Team planning",
              start: "2027-02-01T09:00",
              end: "2027-02-01T10:00",
              kind: examples ? "Besprechung" : "Meeting",
              key,
              person: "account:" + other!.id,
            });
            const invalidForm = new URLSearchParams(form);
            const staleResource = new URLSearchParams(form);
            staleResource.set("resource", "999999");
            expect(await invoke("POST", staleResource.toString())).toMatchObject({
              kind: "redirect",
              location: expect.stringContaining("error=INVALID"),
            });
            invalidForm.set("end", "2027-02-01T08:00");
            expect(JSON.stringify(await invoke("POST", invalidForm.toString()))).toContain("error=INVALID");
            expect(await template.bookings()).toEqual(original);
            const invalid = await invoke("GET", "", ["bookers"], invalidForm.toString() + "&error=INVALID");
            if (invalid.kind === "html") {
              expect(invalid.body).toContain('role="alert"');
              expect(invalid.body).toContain('value="2027-02-01T08:00"');
            }
            expect(await invoke("POST", form.toString(), [])).toMatchObject({ kind: "json", status: 403 });
            expect(await invoke("POST", form.toString())).toMatchObject({ kind: "redirect", status: 303, location: "/?saved=1" });
            const booked = await template.bookings();
            expect(booked).toHaveLength(original.length + 1);
            expect(booked.find((row) => row.zweck === "Team planning")).toMatchObject({
              ressource: Number(template.resource),
              person: "account:" + user.id,
            });
            expect(await invoke("POST", form.toString())).toMatchObject({ kind: "redirect" });
            expect(await template.bookings()).toEqual(booked);
            const competing = new URLSearchParams(form);
            competing.set("key", "66666666-7777-4888-8999-000000000000");
            expect(JSON.stringify(await invoke("POST", competing.toString(), ["bookers"], "", other!.id))).toContain("error=overlap");
            expect(await template.bookings()).toEqual(booked);
            const conflict = await invoke("GET", "", ["bookers"], form.toString() + "&error=overlap");
            if (conflict.kind === "html") {
              expect(conflict.body).toContain('role="alert"');
              expect(conflict.body).toContain(examples ? "bereits gebucht" : "already booked");
            }
            const adjacent = new URLSearchParams(competing);
            adjacent.set("start", "2027-02-01T10:00");
            adjacent.set("end", "2027-02-01T11:00");
            expect(await invoke("POST", adjacent.toString())).toMatchObject({ kind: "redirect" });
            expect(await template.bookings()).toHaveLength(booked.length + 1);
            const race = new URLSearchParams(form);
            race.set("start", "2027-02-02T09:00");
            race.set("end", "2027-02-02T10:00");
            const raceOther = new URLSearchParams(race);
            race.set("key", "11111111-2222-4333-8444-666666666666");
            raceOther.set("key", "11111111-2222-4333-8444-777777777777");
            const beforeRace = await template.bookings();
            await until(
              "booking runs settled before concurrent submissions",
              async () =>
                (await sql`SELECT id FROM code.runs WHERE code_id=${installed.codeId} AND state IN('queued','running')`).length === 0,
            );
            const raced = await Promise.all([
              invoke("POST", race.toString(), ["bookers"], "", user.id, false),
              invoke("POST", raceOther.toString(), ["bookers"], "", other!.id, false),
            ]);
            expect(raced.filter((result) => result.kind === "redirect" && result.location === "/?saved=1")).toHaveLength(1);
            expect(raced.filter((result) => result.kind === "redirect" && result.location.includes("error=overlap"))).toHaveLength(1);
            expect(await template.bookings()).toHaveLength(beforeRace.length + 1);
            const ready = await invoke("GET", "", ["bookers"], "saved=1");
            if (process.env.CODE_TEMPLATE_ARTIFACTS && examples) {
              for (const [name, result] of [
                ["bookings", ready],
                ["bookings-invalid", invalid],
                ["bookings-conflict", conflict],
              ] as const)
                if (result.kind === "html") await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, name + ".html"), result.body);
              const pageApp = new Hono<AuthContext & { Variables: { runtime: { apps: [] } } }>();
              pageApp.get("/page", async (c) => {
                c.set("actor", { kind: "user", user });
                c.set("user", user);
                c.set("accessSubject", { type: "user", userId: user.id });
                c.set("credentialKind", "session");
                c.set("runtime", { apps: [] });
                return c.json(
                  await loadCodePage(c, {
                    owner: { ref: input.owner, title: "Buchungen" },
                    href: `/app/grids/${template.baseId}/-/automationen`,
                    canManageOwner: true,
                    ui: "v2",
                  }),
                );
              });
              const model = await pageApp.request("http://grids.test/page", {
                headers: { cookie: "session_token=" + signed.token, "x-cloud-locale": "de" },
              });
              const text = await model.text();
              expect(JSON.parse(text)).toMatchObject({ state: { kind: "ready", pages: { pages: [{ title: "Meine Buchungen" }] } } });
              await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "bookings-code-page.json"), text);
            }
            const beforeRevoke = await template.bookings();
            await template.revoke(grant);
            expect([403, 404]).toContain((await invoke("GET")).status);
            const revokedForm = new URLSearchParams(competing);
            revokedForm.set("key", "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
            expect([403, 404]).toContain((await invoke("POST", revokedForm.toString())).status);
            expect(await template.bookings()).toEqual(beforeRevoke);
            console.info(
              `Bookings examples=${examples}: install, approval, activation, self-only, dates, replay, overlap, adjacent periods, revoked grants and archive rebinding`,
            );
          } finally {
            await template.cleanup();
          }
        }
      }
      if (templateKind === "gantt") {
        const [visitor] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name)
          VALUES('gantt-visitor','local','user','Alex Beispiel') RETURNING id`;
        const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups(cn,provider,name)
          VALUES('gantt-readers','local','Projektteam') RETURNING id`;
        await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${user.id}::uuid,${group!.id}::uuid),(${visitor!.id}::uuid,${group!.id}::uuid)`;
        for (const examples of [false, true]) {
          phase = `Gantt template examples=${examples}`;
          const template = await grids.createGanttTemplateScenario(user.id, examples);
          try {
            const input = { ...template.source, owner: { type: "grids.base", id: template.baseId }, title: template.name };
            const signed = await signSessionToken({
              userId: user.id,
              sid: sessionId,
              authEpoch: 0,
              issuedAt: new Date(),
              expiresAt: sessionExpiry,
              signer: sessionSigner,
            });
            expect(await template.install("session_token=" + signed.token)).toBe(true);
            const installed = await installCodeOwnerProject(input, context);
            expect(await installCodeOwnerProject(input, context)).toEqual(installed);
            const code = await findCode(installed.codeId);
            expect(code).toMatchObject({ state: "draft", activeVersionId: null });
            if (!code?.serviceAccountId) throw new Error("Missing Gantt Code account");
            const imported = await template.roundTrip();
            expect(imported.source).toEqual(template.source);
            const rebound = await installCodeOwnerProject({ ...input, owner: { ...input.owner, id: imported.baseId } }, context);
            expect(rebound.codeId).not.toBe(installed.codeId);
            expect(await findCode(rebound.codeId)).toMatchObject({
              owner: { kind: "resource", ref: { id: imported.baseId } },
              activeVersionId: null,
            });
            expect(template.source.files["code.ts"]).toContain("const allowedGroupIds: string[] = [];");
            const files = {
              ...template.source.files,
              "code.ts": template.source.files["code.ts"]!.replace(
                "const allowedGroupIds: string[] = [];",
                `const allowedGroupIds: string[] = [${JSON.stringify(group!.id)}];`,
              ),
            };
            const saved = await codeAuthoringServices.submit(
              { codeId: installed.codeId, entry: "code.ts", files, baseVersionId: installed.versionId },
              await resolveCodePermissions(installed.codeId, context, "write"),
            );
            if (saved.submission.status === "pending")
              await decideCodeVersion(
                saved.submission.binding,
                { outcome: "approved" },
                await resolveCodePermissions(saved.submission.binding.codeId, context, "read"),
              );
            const activation = await activateCodeVersion(
              { codeId: installed.codeId, versionId: saved.submission.version.id, activationId: crypto.randomUUID() },
              await resolveCodePermissions(installed.codeId, context, "activation"),
            );
            await processCodeActivation(activation.id);
            expect(
              await readCodeActivation(
                { codeId: installed.codeId, activationId: activation.id },
                await resolveCodePermissions(installed.codeId, context, "read"),
              ),
            ).toMatchObject({
              state: "active",
            });
            const { manifest } = await codeRequestVersion(installed.codeId);
            expect(
              manifest.entrypoints
                .filter((entry) => entry.route)
                .map((entry) => ({ title: entry.title, method: entry.route?.method, audience: entry.route?.audience })),
            ).toEqual([{ title: examples ? "Projektplan" : "Project timeline", method: "GET", audience: undefined }]);
            expect(manifest.permissions.every((permission) => permission.operation === "grids.records.list")).toBe(true);
            const invoke = async (query = "", groups = [group!.id]) =>
              requestCodeRoute({
                codeId: installed.codeId,
                versionId: saved.submission.version.id,
                entrypoint: "route:GET:/",
                signal: AbortSignal.timeout(30_000),
                request: {
                  codeId: installed.codeId,
                  method: "GET",
                  path: "/",
                  query,
                  params: {},
                  body: "",
                  contentType: "text/plain",
                  user: { id: user.id, username: "project-reader", name: "Alex Beispiel", kind: "user", groupIds: groups, groupNames: [] },
                },
              });
            expect((await invoke("", [])).status).toBe(403);
            expect([403, 404]).toContain((await invoke()).status);
            const grant = await template.grant(code.serviceAccountId);
            const initial = await invoke();
            expect(initial).toMatchObject({ kind: "html", status: 200 });
            if (initial.kind === "html") expect(initial.body).toContain(examples ? "Büroumzug" : "There are no projects");
            if (process.env.CODE_TEMPLATE_ARTIFACTS && !examples && initial.kind === "html")
              await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "gantt-empty.html"), initial.body);
            const seeded = await template.seed();
            const ready = await invoke("?project=" + seeded.project);
            expect(ready).toMatchObject({ kind: "html", status: 200 });
            if (ready.kind === "html") {
              expect(ready.body).toContain("Planung abstimmen");
              expect(ready.body).toContain("Umsetzung vorbereiten");
              expect(ready.body).toContain("Noch ohne Termine");
              expect(ready.body).not.toContain("Aufgabe im anderen Projekt");
              expect(ready.body.match(/class="gantt-bar"/g)).toHaveLength(3);
              expect(ready.reads.filter((read) => read.kind === "query")).toEqual([{ kind: "query", capability: "grids.records.list" }]);
            }
            await template.insert("abhaengigkeiten", { vorgaenger: Number(seeded.first), nachfolger: Number(seeded.second) });
            const withDependencies = await invoke("?project=" + seeded.project);
            expect(withDependencies).toMatchObject({ kind: "html", status: 200 });
            if (withDependencies.kind === "html") {
              expect(withDependencies.body).toContain(examples ? "hängt von Planung abstimmen ab." : "depends on Planung abstimmen.");
              expect(withDependencies.body).toContain(examples ? "nach: Planung abstimmen" : "after: Planung abstimmen");
            }
            expect((await invoke("?offset=-1")).status).toBe(400);
            expect((await invoke("?projects=100001")).status).toBe(400);
            expect((await invoke("?project=999999")).status).toBe(404);
            // Actual hosting applies the visitor read check to the shared project, beyond the handler's group check.
            expect((await hostedTemplatePage(installed.codeId, visitor!.id)).status).toBe(403);
            expect((await hostedTemplatePage(installed.codeId, user.id)).status).toBe(200);
            if (process.env.CODE_TEMPLATE_ARTIFACTS && examples && ready.kind === "html") {
              await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "gantt.html"), ready.body);
              if (withDependencies.kind === "html")
                await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "gantt-dependencies.html"), withDependencies.body);
              const pageApp = new Hono<AuthContext & { Variables: { runtime: { apps: [] } } }>();
              pageApp.get("/page", async (c) => {
                c.set("actor", { kind: "user", user });
                c.set("user", user);
                c.set("accessSubject", { type: "user", userId: user.id });
                c.set("credentialKind", "session");
                c.set("runtime", { apps: [] });
                return c.json(
                  await loadCodePage(c, {
                    owner: { ref: input.owner, title: "Projektplanung" },
                    href: `/app/grids/${template.baseId}/-/automationen`,
                    canManageOwner: true,
                    ui: "v2",
                  }),
                );
              });
              const model = await pageApp.request("http://grids.test/page", {
                headers: { cookie: "session_token=" + signed.token, "x-cloud-locale": "de" },
              });
              const text = await model.text();
              expect(JSON.parse(text)).toMatchObject({
                state: { kind: "ready", failures: { count: 0 }, pages: { pages: [{ title: "Projektplan" }] } },
              });
              await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "gantt-code-page.json"), text);
            }
            const failed = await unavailable(() => invoke());
            expect(failed).toMatchObject({ kind: "html", status: 500 });
            if (failed.kind === "html") {
              expect(failed.body).toContain('role="alert"');
              expect(failed.body).not.toContain("Internal fixture failure");
            }
            await template.revoke(grant);
            expect([403, 404]).toContain((await invoke()).status);
          } finally {
            await template.cleanup();
          }
        }
      }
      if (templateKind === "crm") {
        const [visitor] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name)
          VALUES('crm-visitor','local','user','Alex Beispiel') RETURNING id`;
        const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups(cn,provider,name)
          VALUES('crm-readers','local','Vertrieb') RETURNING id`;
        await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${user.id}::uuid,${group!.id}::uuid),(${visitor!.id}::uuid,${group!.id}::uuid)`;
        for (const examples of [false, true]) {
          phase = `CRM template examples=${examples}`;
          const template = await grids.createCrmTemplateScenario(user.id, examples);
          try {
            const input = { ...template.source, owner: { type: "grids.base", id: template.baseId }, title: template.name };
            const signed = await signSessionToken({
              userId: user.id,
              sid: sessionId,
              authEpoch: 0,
              issuedAt: new Date(),
              expiresAt: sessionExpiry,
              signer: sessionSigner,
            });
            expect(await template.install("session_token=" + signed.token)).toBe(true);
            const installed = await installCodeOwnerProject(input, context);
            expect(await installCodeOwnerProject(input, context)).toEqual(installed);
            const code = await findCode(installed.codeId);
            expect(code).toMatchObject({ state: "draft", activeVersionId: null });
            if (!code?.serviceAccountId) throw new Error("Missing CRM Code account");
            const imported = await template.roundTrip();
            expect(imported.source).toEqual(template.source);
            const rebound = await installCodeOwnerProject({ ...input, owner: { ...input.owner, id: imported.baseId } }, context);
            expect(rebound.codeId).not.toBe(installed.codeId);
            expect(await findCode(rebound.codeId)).toMatchObject({
              owner: { kind: "resource", ref: { id: imported.baseId } },
              activeVersionId: null,
            });
            expect(template.source.files["code.ts"]).toContain("const allowedGroupIds: string[] = [];");
            const files = {
              ...template.source.files,
              "code.ts": template.source.files["code.ts"]!.replace(
                "const allowedGroupIds: string[] = [];",
                `const allowedGroupIds: string[] = [${JSON.stringify(group!.id)}];`,
              ),
            };
            const saved = await codeAuthoringServices.submit(
              { codeId: installed.codeId, entry: "code.ts", files, baseVersionId: installed.versionId },
              await resolveCodePermissions(installed.codeId, context, "write"),
            );
            if (saved.submission.status === "pending")
              await decideCodeVersion(
                saved.submission.binding,
                { outcome: "approved" },
                await resolveCodePermissions(saved.submission.binding.codeId, context, "read"),
              );
            const activation = await activateCodeVersion(
              { codeId: installed.codeId, versionId: saved.submission.version.id, activationId: crypto.randomUUID() },
              await resolveCodePermissions(installed.codeId, context, "activation"),
            );
            await processCodeActivation(activation.id);
            expect(
              await readCodeActivation(
                { codeId: installed.codeId, activationId: activation.id },
                await resolveCodePermissions(installed.codeId, context, "read"),
              ),
            ).toMatchObject({
              state: "active",
            });
            const { manifest } = await codeRequestVersion(installed.codeId);
            expect(
              manifest.entrypoints
                .filter((entry) => entry.route)
                .map((entry) => ({ title: entry.title, method: entry.route?.method, audience: entry.route?.audience })),
            ).toEqual([{ title: examples ? "Pipeline-Bericht" : "Pipeline report", method: "GET", audience: undefined }]);
            expect(manifest.permissions.every((permission) => permission.operation === "grids.records.list")).toBe(true);
            const invoke = async (query = "", groups = [group!.id]) =>
              requestCodeRoute({
                codeId: installed.codeId,
                versionId: saved.submission.version.id,
                entrypoint: "route:GET:/",
                signal: AbortSignal.timeout(30_000),
                request: {
                  codeId: installed.codeId,
                  method: "GET",
                  path: "/",
                  query,
                  params: {},
                  body: "",
                  contentType: "text/plain",
                  user: { id: user.id, username: "pipeline-reader", name: "Alex Beispiel", kind: "user", groupIds: groups, groupNames: [] },
                },
              });
            expect((await invoke("", [])).status).toBe(403);
            expect([403, 404]).toContain((await invoke()).status);
            const grant = await template.grant(code.serviceAccountId);
            const initial = await invoke();
            expect(initial).toMatchObject({ kind: "html", status: 200 });
            if (initial.kind === "html") {
              expect(initial.body).toContain(examples ? "Büroeinrichtung" : "There are no deals");
              if (examples) {
                expect(initial.body).toContain("8.500,00");
                expect(initial.body).toContain("2.950,00");
              }
            }
            if (process.env.CODE_TEMPLATE_ARTIFACTS && !examples && initial.kind === "html")
              await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "crm-empty.html"), initial.body);
            const ready = initial;
            const selected = await invoke("?" + new URLSearchParams({ phase: examples ? "Angebot" : "Proposal" }));
            expect(selected).toMatchObject({ kind: "html", status: 200 });
            expect((await invoke("?offset=-1")).status).toBe(400);
            expect((await invoke("?offset=100001")).status).toBe(400);
            expect((await invoke("?phase=invalid")).status).toBe(400);
            // Actual hosting applies the visitor read check to the shared pipeline, beyond the handler's group check.
            expect((await hostedTemplatePage(installed.codeId, visitor!.id)).status).toBe(403);
            expect((await hostedTemplatePage(installed.codeId, user.id)).status).toBe(200);
            if (process.env.CODE_TEMPLATE_ARTIFACTS && examples && ready.kind === "html") {
              await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "crm.html"), ready.body);
              if (selected.kind === "html") await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "crm-filtered.html"), selected.body);
              const pageApp = new Hono<AuthContext & { Variables: { runtime: { apps: [] } } }>();
              pageApp.get("/page", async (c) => {
                c.set("actor", { kind: "user", user });
                c.set("user", user);
                c.set("accessSubject", { type: "user", userId: user.id });
                c.set("credentialKind", "session");
                c.set("runtime", { apps: [] });
                return c.json(
                  await loadCodePage(c, {
                    owner: { ref: input.owner, title: "Kontakte und Deals" },
                    href: `/app/grids/${template.baseId}/-/automationen`,
                    canManageOwner: true,
                    ui: "v2",
                  }),
                );
              });
              const model = await pageApp.request("http://grids.test/page", {
                headers: { cookie: "session_token=" + signed.token, "x-cloud-locale": "de" },
              });
              const text = await model.text();
              expect(JSON.parse(text)).toMatchObject({
                state: { kind: "ready", failures: { count: 0 }, pages: { pages: [{ title: "Pipeline-Bericht" }] } },
              });
              await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, "crm-code-page.json"), text);
            }
            await template.seed();
            const phaseName = examples ? "Angebot" : "Proposal";
            const filtered = await invoke("?" + new URLSearchParams({ phase: phaseName }));
            expect(filtered).toMatchObject({ kind: "html", status: 200 });
            if (filtered.kind === "html") {
              expect(filtered.body).toContain(examples ? "50 von 52 Deals" : "50 of 51 deals");
              expect(filtered.body).toContain("offset=50");
              expect(filtered.body).toContain(examples ? "9.700,49" : "5,000.50");
              expect(filtered.body).toContain(examples ? "4.850,49" : "2,500.50");
              expect(filtered.body).not.toContain(examples ? "Werkstattausstattung" : "Workshop equipment");
              expect(filtered.body).toContain(examples ? "Werte auf dieser Seite" : "Values on this page");
            }
            const last = await invoke("?" + new URLSearchParams({ phase: phaseName, offset: "50" }));
            expect(last).toMatchObject({ kind: "html", status: 200 });
            if (last.kind === "html") {
              expect(last.body).toContain(examples ? "2 von 52 Deals" : "1 of 51 deals");
              expect(last.body).not.toContain("offset=100");
              expect(last.body).toContain(examples ? "200,02" : "100.01");
            }
            const failed = await unavailable(() => invoke());
            expect(failed).toMatchObject({ kind: "html", status: 500 });
            if (failed.kind === "html") {
              expect(failed.body).toContain('role="alert"');
              expect(failed.body).not.toContain("Internal fixture failure");
            }
            await template.revoke(grant);
            expect([403, 404]).toContain((await invoke()).status);
          } finally {
            await template.cleanup();
          }
        }
      }
      await docker("stop", "--time", "10", container);
      expect(await docker("inspect", "--format", "{{.State.ExitCode}}", container)).toBe("0");
      await docker("rm", container);
      container = undefined;
    } catch (error) {
      console.error(`Native runner acceptance failed during ${phase}`, error);
      try {
        if (database)
          console.error(
            JSON.stringify(await sql`SELECT entrypoint,state,generation,outcome,console_output,output FROM code.runs ORDER BY created_at`),
          );
        if (database)
          console.error(JSON.stringify(await sql`SELECT kind,state,result->'result'->'diagnostics' AS diagnostics FROM code.jobs`));
        if (database)
          console.error(
            JSON.stringify(await sql`SELECT call->>'capability' AS capability,state,result FROM code.calls WHERE state='failed'`),
          );
      } catch {
        console.error("Could not read runner failure diagnostics");
      }
      throw error;
    } finally {
      const cleanup: (() => unknown | Promise<unknown>)[] = [
        async () => {
          if (container) console.error(await docker("logs", "--tail", "50", container));
        },
        async () => {
          if (container) await docker("stop", "--time", "10", container);
        },
        async () => {
          if (container) await docker("rm", container);
        },
        () => docker("image", "rm", image),
        async () => {
          if (jobsStarted) await codeJobOutbox.stop();
        },
        async () => {
          if (runsStarted) await codeRunOutbox.stop();
        },
        () => server?.stop(true),
        async () => {
          if (network) await docker("network", "rm", network);
        },
        ...stops.reverse(),
        () => scenario?.cleanup(),
        () => gridsServer?.stop(true),
        () => {
          if (oldOrigin === undefined) delete process.env.CLOUD_CORE_INTERNAL_ORIGIN;
          else process.env.CLOUD_CORE_INTERNAL_ORIGIN = oldOrigin;
          invalidateIdentityRuntimeConfig();
        },
        () => restoreApprovals?.(),
        () => {
          if (boundSync) unbindProcessSync();
        },
        () => sync?.drain(),
        () => connection?.drain(),
        async () => {
          if (databaseClient)
            for (const row of await sql<{ namespace: string }[]>`SELECT namespace FROM code.databases`)
              await databaseClient.remove(row.namespace);
        },
        () => {
          if (boundProcess) clearProcessApplicationId();
        },
        () => database?.drop(),
        async () => {
          if (directory) {
            const keyPath = join(directory, "runner-key.fixture");
            if (await Bun.file(keyPath).exists()) await unlink(keyPath);
            await rmdir(directory);
          }
        },
      ];
      const errors: unknown[] = [];
      for (const close of cleanup) {
        try {
          await close();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length) throw new AggregateError(errors, "Native runner cleanup failed");
    }
  }
});
