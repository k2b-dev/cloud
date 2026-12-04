import { expect, spyOn, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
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
import { set as setSetting } from "@k2b/cloud/services/settings";
import { registerSettings, toLegacySettingDefs } from "@k2b/cloud/services/settings/defaults";
import { createSync } from "@k2b/sync";
import { Hono } from "hono";
import { createLocalJWKSet } from "jose";
import { z } from "zod";
import { APP_KEY_FIXTURES } from "../../../scripts/fixtures/app-key-fixtures";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../scripts/fixtures/platform";
import { connectTestNats, suiteFor, testSyncNamespace, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";
import { aiCapabilities } from "../src/capabilities";
import type { CodeContext } from "../src/code/access";
import { activateCodeVersion, processCodeActivation, readCodeActivation } from "../src/code/activation";
import { codeAuthoringServices } from "../src/code/authoring";
import { codeRequestVersion, requestCodeRoute } from "../src/code/requests";
import { createCodeBridgeRoutes, createCodeRunnerRoutes } from "../src/code/runner-routes";
import { codeJobOutbox, codeRunOutbox } from "../src/code/scheduling-runtime";
import { CODE_SETTINGS } from "../src/code/settings";
import { decideCodeVersion, startCodeVersionApprovals } from "../src/code/versions";

// Explicit opt-in probe: this needs Docker and the installed production AppArmor profile.
// It is not part of the infrastructure-only Core integration suite.
if (Bun.argv.includes("--help")) {
  console.log(
    "Usage: bun test ./test/code-runtime.acceptance.ts\nRun from packages/core with CLOUD_TEST_DATABASE_URL, CLOUD_TEST_NATS_SERVERS and CLOUD_TEST_VALKEY_URL. Requires Docker and cloud-code-runner AppArmor in enforce mode.",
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
)("compiled runner through real Core routes", () => {
  test("checks, activates and executes a page in the production sandbox, then drains", async () => {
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
    const database = await useMigratedDatabase("core_native_runner");
    bindProcessApplicationId("core");
    const connection = await connectTestNats();
    const sync = createSync({ connection, namespace: testSyncNamespace("native-runner"), application: "core", defaults: { replicas: 1 } });
    bindProcessSync(sync, connection);
    let server: ReturnType<typeof Bun.serve> | undefined;
    let container: string | undefined;
    let network: string | undefined;
    let phase = "setup";
    const restoreApprovals = startCodeVersionApprovals();
    // Discovery is empty for this pure page; checker, authoring, scheduling and auth are real.
    const discovery = spyOn(catalog, "listCapabilityCatalog").mockResolvedValue({
      ok: true,
      data: { protocolVersion: 2, apps: [], page: { hasMore: false } },
    });
    try {
      await sync.ready();
      createAppEventTestHarness("core", aiCapabilities);
      await setSetting("app.url", issuer);
      await setSetting("app.timezone", "UTC");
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
      const directory = await mkdtemp(join(tmpdir(), "code-native-runner-"));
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
      codeRunOutbox.start();
      phase = "init";
      const created = await codeAuthoringServices.init({ title: "Native runtime acceptance" }, context);
      const codeId = created.config.codeId;
      phase = "submit";
      const submitted = await codeAuthoringServices.submit(
        {
          codeId,
          entry: "code.ts",
          baseVersionId: null,
          files: { "code.ts": 'import { app } from "@sdk"; app.get("/", c => c.json({ answer: 42 })); export default app;' },
        },
        context,
      );
      if (submitted.submission.status === "pending")
        await decideCodeVersion(submitted.submission.binding, { outcome: "approved" }, context);
      phase = "activate";
      const activation = await activateCodeVersion(
        { codeId, versionId: submitted.submission.version.id, activationId: crypto.randomUUID() },
        context,
      );
      await processCodeActivation(activation.id, { restoreAuthority: async () => context });
      expect(await readCodeActivation({ codeId, activationId: activation.id }, context)).toMatchObject({ state: "active", failure: null });
      const version = await codeRequestVersion(codeId);
      phase = "execute";
      const answer = await requestCodeRoute({
        codeId,
        versionId: version.versionId,
        entrypoint: "route:GET:/",
        signal: context.signal!,
        request: { codeId, method: "GET", path: "/", query: "", params: {}, contentType: "text/plain", body: "", user: null },
      });
      expect(answer).toMatchObject({ kind: "json", status: 200, body: '{"answer":42}', reads: [] });
      expect(await sql`SELECT id FROM code.jobs WHERE state='succeeded' AND kind='check'`).not.toHaveLength(0);
      expect(await sql`SELECT id FROM code.runs WHERE code_id=${codeId} AND state='succeeded'`).toHaveLength(1);
      for (const path of [RUNNER_PATHS.config, RUNNER_PATHS.fetch, RUNNER_PATHS.jobInput, RUNNER_PATHS.bundle, RUNNER_PATHS.complete])
        expect(seen.has(path)).toBe(true);
      await docker("stop", "--time", "10", container);
      expect(await docker("inspect", "--format", "{{.State.ExitCode}}", container)).toBe("0");
      await docker("rm", container);
      container = undefined;
    } catch (error) {
      console.error(`Native runner acceptance failed during ${phase}`);
      console.error(await sql`SELECT kind,state,result FROM code.jobs`);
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
        () => codeJobOutbox.stop(),
        () => codeRunOutbox.stop(),
        () => server?.stop(true),
        async () => {
          if (network) await docker("network", "rm", network);
        },
        () => discovery.mockRestore(),
        () => restoreApprovals(),
        () => unbindProcessSync(),
        () => sync.drain(),
        () => connection.drain(),
        () => clearProcessApplicationId(),
        () => database.drop(),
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
