import { expect, spyOn, test } from "bun:test";
import { mkdtemp, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bindProcessSync, sql, unbindProcessSync } from "@k2b/cloud";
import { formatAppKey } from "@k2b/cloud/app-key";
import * as catalog from "@k2b/cloud/capabilities/server";
import { RUNNER_PATHS } from "@k2b/cloud/code/runner";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { accounts } from "@k2b/cloud/services";
import { appKeys } from "@k2b/cloud/services/app-keys";
import { initializeIdentityAuthority, listIdentityJwks } from "@k2b/cloud/services/identity/key-ring";
import { connectRsql } from "@k2b/cloud/services/rsql";
import { migrateRsqlSchema } from "@k2b/cloud/services/rsql-migration";
import { set as setSetting } from "@k2b/cloud/services/settings";
import { registerSettings, toLegacySettingDefs } from "@k2b/cloud/services/settings/defaults";
import { createSync } from "@k2b/sync";
import { Hono } from "hono";
import { createLocalJWKSet } from "jose";
import { z } from "zod";
import { APP_KEY_FIXTURES } from "../../../scripts/fixtures/app-key-fixtures";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../scripts/fixtures/platform";
import { connectTestNats, requireInfraUrl, suiteFor, testSyncNamespace, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";
import { aiCapabilities } from "../src/capabilities";
import type { CodeContext } from "../src/code/access";
import { activateCodeVersion, processCodeActivation, readCodeActivation } from "../src/code/activation";
import { codeAuthoringServices } from "../src/code/authoring";
import { CODE_RSQL_BUDGETS, type CodeDatabaseClient, createCodeDatabaseClient } from "../src/code/database-client";
import { resolveCodePermissions } from "../src/code/permissions";
import { codeRequestVersion, requestCodeRoute } from "../src/code/requests";
import { createCodeBridgeRoutes, createCodeRunnerRoutes } from "../src/code/runner-routes";
import { codeJobOutbox, codeRunOutbox } from "../src/code/scheduling-runtime";
import { CODE_SETTINGS } from "../src/code/settings";
import { decideCodeVersion, startCodeVersionApprovals } from "../src/code/versions";

// Explicit opt-in probe: this needs Docker and the installed production AppArmor profile.
// It is not part of the infrastructure-only Core integration suite.
if (Bun.argv.includes("--help")) {
  console.log(
    "Usage: bun test ./test/code-runtime.acceptance.ts\nRun from packages/core with CLOUD_TEST_DATABASE_URL, CLOUD_TEST_NATS_SERVERS, CLOUD_TEST_VALKEY_URL and CLOUD_TEST_RSQL_URL. Requires Docker and cloud-code-runner AppArmor in enforce mode.",
  );
  process.exit(0);
}
const root = resolve(import.meta.dir, "../../..");
const image = "cloud-runner:code-runtime-acceptance";
const issuer = "https://cloud.example";
registerSettings(toLegacySettingDefs(CODE_SETTINGS));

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
)("compiled runner through real Core routes", () => {
  test("checks, activates and executes a page in the production sandbox, then drains", async () => {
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
    let restoreDiscovery: (() => void) | undefined;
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
      database = await useMigratedDatabase("core_native_runner");
      bindProcessApplicationId("core");
      boundProcess = true;
      connection = await connectTestNats();
      sync = createSync({ connection, namespace: testSyncNamespace("native-runner"), application: "core", defaults: { replicas: 1 } });
      bindProcessSync(sync, connection);
      boundSync = true;
      restoreApprovals = startCodeVersionApprovals();
      // Discovery is empty for this pure page; checker, authoring, scheduling and auth are real.
      const discovery = spyOn(catalog, "listCapabilityCatalog").mockResolvedValue({
        ok: true,
        data: { protocolVersion: 2, apps: [], page: { hasMore: false } },
      });
      restoreDiscovery = () => discovery.mockRestore();
      await sync.ready();
      createAppEventTestHarness("core", aiCapabilities);
      await setSetting("app.url", issuer);
      await setSetting("app.timezone", "UTC");
      await sql.begin(migrateRsqlSchema);
      const rsqlUrl = new URL(requireInfraUrl("rsql"));
      await setSetting("rsql.url", rsqlUrl.toString());
      await setSetting("rsql.allowed_targets", [rsqlUrl.hostname]);
      await setSetting("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
      databaseClient = createCodeDatabaseClient(await connectRsql(CODE_RSQL_BUDGETS).snapshot());
      await initializeIdentityAuthority();
      const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name,admin)
        VALUES('native-runner-owner','local','user','Runner owner',true) RETURNING id`;
      const user = await accounts.users.get({ id: person!.id });
      if (!user) throw new Error("Missing runner owner");
      const context: CodeContext = {
        authority: {
          actor: { kind: "user", user },
          accessSubject: { type: "user", userId: user.id },
          credentialKind: "session",
          scopes: [],
          credentialProof: {
            kind: "session",
            userId: user.id,
            sid: crypto.randomUUID(),
            authEpoch: 0,
            expiresAt: new Date(Date.now() + 300_000).toISOString(),
          },
        },
        locale: "en",
        signal: AbortSignal.timeout(90_000),
      };
      const key = APP_KEY_FIXTURES[0];
      const enrollment = await appKeys.register({ actor: user, appId: "runner", publicKey: key.publicKey });
      if (!enrollment.ok) throw new Error(enrollment.error.message);
      // The public RFC fixture is staged through the same file entrypoint as deployment.
      directory = await mkdtemp(join(tmpdir(), "code-native-runner-"));
      const keyPath = join(directory, "runner-key.fixture");
      await Bun.write(keyPath, formatAppKey({ appId: "runner", seed: key.seed, ...enrollment.data }), { mode: 0o600 });
      network = await docker("network", "create", "--internal", `code-native-${crypto.randomUUID()}`);
      const gateway = z.ipv4().parse(await docker("network", "inspect", "--format", "{{(index .IPAM.Config 0).Gateway}}", network));
      const token = { issuer, key: createLocalJWKSet(await listIdentityJwks("invocation")) };
      const seen = new Set<string>();
      const router = new Hono();
      router.use("*", async (c, next) => {
        seen.add(new URL(c.req.url).pathname);
        await next();
      });
      router.route("/", createCodeRunnerRoutes({ token }));
      router.route("/", createCodeBridgeRoutes({ token }));
      server = Bun.serve({ hostname: gateway, port: 0, idleTimeout: 0, fetch: (request, server) => router.fetch(request, server) });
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
      phase = "init";
      const created = await codeAuthoringServices.init({ title: "Native runtime acceptance" }, context);
      const codeId = created.config.codeId;
      for (const suffix of ["finance/validate", "browser"]) {
        phase = `reject ${suffix}`;
        const checked = await codeAuthoringServices.check(
          {
            codeId,
            entry: "code.ts",
            files: {
              "code.ts": `import { app } from "@sdk"; import * as forbidden from "@k2b/stdlib/${suffix}"; app.get("/", c => c.json(forbidden)); export default app;`,
            },
          },
          await resolveCodePermissions(codeId, context, "write"),
        );
        expect(checked.result).toMatchObject({
          ok: false,
          diagnostics: expect.arrayContaining([
            expect.objectContaining({
              code: "code_import_forbidden",
              message: expect.stringContaining("Only @sdk, @k2b/stdlib, @k2b/stdlib/finance"),
            }),
          ]),
        });
      }
      const rootSource = `import { app, db } from "@sdk";
import { money } from "@k2b/stdlib";
app.get("/", async c => c.json({ tax: money.taxFromNet(money.fromMinor(10000, "EUR"), { percent: "19", rounding: "half-up" }), rows: await db.query("SELECT 42 AS answer") })); export default app;`;
      const financeSource = rootSource
        .replace("import { money }", 'import { einvoice } from "@k2b/stdlib/finance"; import { money }')
        .replace(
          "rows: await",
          'invoice: einvoice.calculate([{ id: "1", name: "Service", quantity: "1", unitCode: "C62", unitPrice: "100.00", taxRate: "19" }]), rows: await',
        );
      const measured: Record<string, number> = {};
      for (const [name, source] of [
        ["root", rootSource],
        ["finance", financeSource],
      ]) {
        phase = `check ${name}`;
        const checked = await codeAuthoringServices.check(
          { codeId, entry: "code.ts", files: { "code.ts": source! } },
          await resolveCodePermissions(codeId, context, "write"),
        );
        if (!checked.result.ok) throw new Error(JSON.stringify(checked.result.diagnostics));
        measured[name!] = Buffer.byteLength(checked.result.bundle);
      }
      console.log("Production checker bundle bytes", measured);
      phase = "submit";
      const submitted = await codeAuthoringServices.submit(
        {
          codeId,
          entry: "code.ts",
          baseVersionId: null,
          files: { "code.ts": financeSource },
        },
        await resolveCodePermissions(codeId, context, "write"),
      );
      if (submitted.submission.status === "pending")
        await decideCodeVersion(
          submitted.submission.binding,
          { outcome: "approved" },
          await resolveCodePermissions(submitted.submission.binding.codeId, context, "read"),
        );
      phase = "activate";
      const activation = await activateCodeVersion(
        { codeId, versionId: submitted.submission.version.id, activationId: crypto.randomUUID() },
        await resolveCodePermissions(codeId, context, "activation"),
      );
      await processCodeActivation(activation.id, { restoreAuthority: async () => context });
      expect(
        await readCodeActivation({ codeId, activationId: activation.id }, await resolveCodePermissions(codeId, context, "read")),
      ).toMatchObject({ state: "active", failure: null });
      const version = await codeRequestVersion(codeId);
      phase = "execute";
      const answer = await requestCodeRoute({
        codeId,
        versionId: version.versionId,
        entrypoint: "route:GET:/",
        signal: context.signal!,
        request: { codeId, method: "GET", path: "/", query: "", params: {}, contentType: "text/plain", body: "", user: null },
      });
      expect(answer).toMatchObject({ kind: "json", status: 200 });
      if (answer.kind !== "json") throw new Error("Expected a JSON Code response");
      expect(JSON.parse(answer.body)).toMatchObject({
        tax: { tax: { amount: 1900, currency: "EUR" } },
        invoice: { ok: true, data: { netAmount: "100.00", taxAmount: "19.00", grossAmount: "119.00" } },
        rows: [{ answer: 42 }],
      });
      expect(await sql`SELECT id FROM code.jobs WHERE state='succeeded' AND kind='check'`).not.toHaveLength(0);
      expect(await sql`SELECT id FROM code.runs WHERE code_id=${codeId} AND state='succeeded'`).toHaveLength(1);
      for (const path of [
        RUNNER_PATHS.config,
        RUNNER_PATHS.fetch,
        RUNNER_PATHS.jobInput,
        RUNNER_PATHS.bundle,
        RUNNER_PATHS.call,
        RUNNER_PATHS.complete,
      ])
        expect(seen.has(path)).toBe(true);
      await docker("stop", "--time", "10", container);
      expect(await docker("inspect", "--format", "{{.State.ExitCode}}", container)).toBe("0");
      await docker("rm", container);
      container = undefined;
    } catch (error) {
      console.error(`Native runner acceptance failed during ${phase}`);
      try {
        if (database) console.error(await sql`SELECT kind,state,result FROM code.jobs`);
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
        () => restoreDiscovery?.(),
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
  }, 240_000);
});
