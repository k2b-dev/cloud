import { expect, test } from "bun:test";
import { mkdtemp, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bindProcessSync, redis, sql, unbindProcessSync } from "@k2b/cloud";
import { formatAppKey } from "@k2b/cloud/app-key";
import { CodeFileRefSchema } from "@k2b/cloud/code";
import { RUNNER_PATHS } from "@k2b/cloud/code/runner";
import { CapabilityStreamSchema } from "@k2b/cloud/contracts";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { type AuthContext, auth, requestCaller } from "@k2b/cloud/server";
import { accounts, decryptSecret } from "@k2b/cloud/services";
import { appKeys } from "@k2b/cloud/services/app-keys";
import { CLOUD_INVOCATION_JWKS_PATH } from "@k2b/cloud/services/identity/constants";
import { initializeIdentityAuthority, listIdentityJwks, prepareIdentitySigner } from "@k2b/cloud/services/identity/key-ring";
import { invalidateIdentityRuntimeConfig } from "@k2b/cloud/services/identity/runtime-config";
import { set as setSetting } from "@k2b/cloud/services/settings";
import { registerSettings, toLegacySettingDefs } from "@k2b/cloud/services/settings/defaults";
import { createSync } from "@k2b/sync";
import { Hono } from "hono";
import { createLocalJWKSet } from "jose";
import { z } from "zod";
import { APP_KEY_FIXTURES } from "../../../../../scripts/fixtures/app-key-fixtures";
import { acceptanceProvider } from "../../../../../scripts/fixtures/code-acceptance-provider";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../../scripts/fixtures/platform";
import { connectTestNats, suiteFor, testSyncNamespace, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { aiCapabilities } from "../src/capabilities";
import type { CodeContext } from "../src/code/access";
import { activateCodeVersion, processCodeActivation, readCodeActivation } from "../src/code/activation";
import { codeAuthoringServices } from "../src/code/authoring";
import { readGeneratedFile } from "../src/code/files/cache";
import { createCodeResourceContext } from "../src/code/permissions";
import { codeRequestVersion, requestCodeRoute } from "../src/code/requests";
import { createCodeBridgeRoutes, createCodeRunnerRoutes } from "../src/code/runner-routes";
import { startCodeRun } from "../src/code/scheduling";
import { codeJobOutbox, codeRunOutbox } from "../src/code/scheduling-runtime";
import { CODE_SETTINGS, codeSettings } from "../src/code/settings";
import { decideCodeVersion, startCodeVersionApprovals } from "../src/code/versions";
import { app as coreApp } from "../src/config";
import { importsApp, publishProvider } from "./code-file-runtime.test-fixture";

// Explicit opt-in probe: this needs Docker and the installed production AppArmor profile.
// It is not part of the infrastructure-only Core integration suite.
if (Bun.argv.includes("--help")) {
  console.log(
    "Usage: bun test ./test/code-file-runtime.acceptance.ts\nRun from apps/cloud/services/core with CLOUD_TEST_DATABASE_URL, CLOUD_TEST_NATS_SERVERS, CLOUD_TEST_VALKEY_URL. Requires Docker and cloud-code-runner AppArmor in enforce mode.",
  );
  process.exit(0);
}
const root = resolve(import.meta.dir, "../../../../..");
const image = "cloud-runner:code-file-runtime-acceptance";
const issuer = "https://cloud.example";
const LARGE_BYTES = 40 * 1024 * 1024;
/** The generator of the script itself, so that the test hashes the same text without keeping it. */
const largePieces = `function* largePieces(): Generator<string> {
  let left = ${LARGE_BYTES};
  for (let index = 0; left > 0; index++) {
    const piece = index + ";Grüße 😀;" + "x".repeat(9973) + "\\r\\n";
    const size = new TextEncoder().encode(piece).length;
    if (size > left) { yield "y".repeat(left); return; }
    left -= size;
    yield piece;
  }
}`;
const largeHash = () => {
  const hash = new Bun.CryptoHasher("sha256");
  const make: () => Generator<string> = new Function(`${largePieces.replace(": Generator<string>", "")}; return largePieces;`)();
  for (const piece of make()) hash.update(piece);
  return hash.digest("hex");
};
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
)("Code text FileRefs in the production sandbox", () => {
  test("creates a UTF-8 FileRef through signed Core calls and refuses unsupported media types", async () => {
    let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
    let connection: Awaited<ReturnType<typeof connectTestNats>> | undefined;
    let sync: ReturnType<typeof createSync> | undefined;
    let boundProcess = false;
    let boundSync = false;
    let jobsStarted = false;
    let runsStarted = false;
    let directory: string | undefined;
    let server: ReturnType<typeof Bun.serve> | undefined;
    let importsServer: ReturnType<typeof Bun.serve> | undefined;
    let container: string | undefined;
    let network: string | undefined;
    let phase = "setup";
    let restoreApprovals: ReturnType<typeof startCodeVersionApprovals> | undefined;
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
        "apps/cloud/services/runner/Dockerfile",
        "-t",
        image,
        ".",
      );
      database = await useMigratedDatabase("code_file_runtime");
      bindProcessApplicationId("core");
      boundProcess = true;
      connection = await connectTestNats();
      sync = createSync({ connection, namespace: testSyncNamespace("code-file-runtime"), application: "core", defaults: { replicas: 1 } });
      bindProcessSync(sync, connection);
      boundSync = true;
      restoreApprovals = startCodeVersionApprovals();
      await sync.ready();
      createAppEventTestHarness("core", aiCapabilities);
      await setSetting("app.url", issuer);
      await setSetting("app.timezone", "UTC");
      await initializeIdentityAuthority();
      const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name,admin)
        VALUES('code-file-runtime-owner','local','user','Runner owner',true) RETURNING id`;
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
        signal: AbortSignal.timeout(200_000),
      };
      const key = APP_KEY_FIXTURES[0];
      const enrollment = await appKeys.register({ actor: user, appId: "runner", publicKey: key.publicKey });
      if (!enrollment.ok) throw new Error(enrollment.error.message);
      // The public RFC fixture is staged through the same file entrypoint as deployment.
      directory = await mkdtemp(join(tmpdir(), "code-file-runtime-"));
      const keyPath = join(directory, "runner-key.fixture");
      await Bun.write(keyPath, formatAppKey({ appId: "runner", seed: key.seed, ...enrollment.data }), { mode: 0o600 });
      network = await docker("network", "create", "--internal", `code-native-${crypto.randomUUID()}`);
      const gateway = z.ipv4().parse(await docker("network", "inspect", "--format", "{{(index .IPAM.Config 0).Gateway}}", network));
      const token = { issuer, key: createLocalJWKSet(await listIdentityJwks("invocation")) };
      const coreProvider = acceptanceProvider("core", aiCapabilities);
      const seen = new Set<string>();
      let generatedAuthority: ReturnType<typeof auth.getAuthority> | undefined;
      const router = new Hono<AuthContext>();
      router.use("*", async (c, next) => {
        seen.add(new URL(c.req.url).pathname);
        await next();
        if (c.req.path.endsWith("/queries/file.text.from-text.v1") && c.res.ok) generatedAuthority = auth.getAuthority(c);
      });
      router.route("/", createCodeRunnerRoutes({ token }));
      router.route("/", createCodeBridgeRoutes({ token }));
      router.get(CLOUD_INVOCATION_JWKS_PATH, async (c) => c.json(await listIdentityJwks("invocation")));
      router.route("/", coreProvider.routes);
      server = Bun.serve({ hostname: gateway, port: 0, idleTimeout: 0, fetch: (request, server) => router.fetch(request, server) });
      process.env.CLOUD_CORE_INTERNAL_ORIGIN = `http://${gateway}:${server.port}`;
      invalidateIdentityRuntimeConfig();
      const imports = importsApp();
      const importsProvider = acceptanceProvider("imports", imports.definitions);
      importsServer = Bun.serve({ hostname: gateway, port: 0, idleTimeout: 0, fetch: (request) => importsProvider.fetch(request) });
      const importsMeta = { ...coreApp.meta, id: "imports", name: "Imports", routes: ["/api/imports"], access: { kind: "signedIn" } };
      const publish = async () => {
        await publishProvider(coreApp.meta, coreProvider, `http://${gateway}:${server!.port}`);
        await publishProvider(importsMeta, importsProvider, `http://${gateway}:${importsServer!.port}`);
      };
      await publish();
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
        `seccomp=${join(root, "apps/cloud/deploy/seccomp.json")}`,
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
      phase = "create and check Code";
      const text = '<invoice note="Grüße 😀">\r\n100.00</invoice>\n';
      const inputLimit = await codeSettings.get("core.code.payload_bytes");
      const source = `import { app, core, imports, CodeError } from "@sdk";
${largePieces}
app.schedule({ cron: "0 0 1 1 *", name: "large" }, async () => {
  const file = await core.file.text.fromPieces.v1({ name: "large.txt", mediaType: "text/plain", pieces: largePieces() });
  await imports.import({ file, idempotencyKey: "large" });
});
app.schedule({ cron: "0 0 1 1 *", name: "refused" }, async () => {
  const seen: string[] = [];
  const attempt = async (rows: Generator<{ text: string }>) => {
    try { await core.file.sheet.rowsToCsv.v1({ name: "refused.csv", rows }); seen.push("created"); }
    catch (error) { seen.push(error instanceof CodeError ? error.code + " " + error.message : String(error)); }
  };
  await attempt((function* () { yield { text: "private-content" }; throw new Error("The source broke."); })());
  await attempt((function* () { while (true) yield { text: "private-content".repeat(5000) }; })());
  console.log(JSON.stringify(seen));
});
app.get("/", async c => {
  const file = await core.file.text.fromText.v1({ name: "invoice.xml", mediaType: "application/xml; charset=utf-8", text: ${JSON.stringify(text)} });
  const rejected: string[] = [];
  for (const mediaType of ["application/octet-stream", "image/svg+xml", "text/html"]) {
    try { await core.file.text.fromText.v1({ name: "unsupported.txt", mediaType, text: "unsupported" }); }
    catch (error) { if (!(error instanceof CodeError)) throw error; rejected.push(error.code); }
  }
  let oversized = "";
  try { await core.file.text.fromText.v1({ name: "too-large.txt", mediaType: "text/plain", text: "x".repeat(${inputLimit}) }); }
  catch (error) { if (!(error instanceof CodeError)) throw error; oversized = error.code; }
  return c.json({ file, rejected, oversized });
});
export default app;`;
      const created = await codeAuthoringServices.init({ title: "Text file runtime acceptance" }, context);
      const codeId = created.config.codeId;
      const submitted = await codeAuthoringServices.submit(
        { codeId, entry: "code.ts", baseVersionId: null, files: { "code.ts": source } },
        createCodeResourceContext(context),
      );
      if (submitted.submission.status === "pending")
        await decideCodeVersion(submitted.submission.binding, { outcome: "approved" }, createCodeResourceContext(context));
      phase = "activate";
      const activation = await activateCodeVersion(
        { codeId, versionId: submitted.submission.version.id, activationId: crypto.randomUUID() },
        createCodeResourceContext(context),
      );
      await processCodeActivation(activation.id);
      expect(await readCodeActivation({ codeId, activationId: activation.id }, createCodeResourceContext(context))).toMatchObject({
        state: "active",
        failure: null,
      });
      phase = "generate in workerd";
      const version = await codeRequestVersion(codeId);
      const answer = await requestCodeRoute({
        codeId,
        versionId: version.versionId,
        entrypoint: "route:GET:/",
        signal: AbortSignal.timeout(30_000),
        request: { codeId, method: "GET", path: "/", query: "", params: {}, contentType: "text/plain", body: "", user: null },
      });
      expect(answer).toMatchObject({ kind: "json", status: 200 });
      if (answer.kind !== "json") throw new Error("Expected a JSON Code response");
      const result = z
        .object({
          file: CodeFileRefSchema,
          rejected: z.array(z.literal("code_file_media_type")).length(3),
          oversized: z.literal("code_input_limit"),
        })
        .parse(JSON.parse(answer.body));
      expect(result.file).toMatchObject({
        name: "invoice.xml",
        mediaType: "application/xml; charset=utf-8",
        size: Buffer.byteLength(text),
      });
      expect(result.file.id).not.toContain(text);
      // Inspect the provider's cache separately from run-bound FileRef redemption.
      // The context was captured after real invocation verification, never supplied by the test.
      if (!generatedAuthority) throw new Error("No signed generator invocation observed");
      const grant = z.object({ stream: CapabilityStreamSchema, requestId: z.string() }).parse(await decryptSecret(result.file.id));
      const generatedContext = {
        authority: generatedAuthority,
        actor: generatedAuthority.actor,
        accessSubject: generatedAuthority.accessSubject,
        user: requestCaller(generatedAuthority).person,
        origin: "app" as const,
        locale: "en",
        requestId: grant.requestId,
        signal: new AbortController().signal,
      };
      expect(
        (
          await readGeneratedFile(grant.stream, {
            ...generatedContext,
            actor: context.authority.actor,
            accessSubject: context.authority.accessSubject,
          })
        ).status,
      ).toBe(403);
      const stored = await readGeneratedFile(grant.stream, generatedContext);
      expect(stored.status).toBe(200);
      expect(new Uint8Array(await stored.arrayBuffer())).toEqual(new TextEncoder().encode(text));
      expect((await readGeneratedFile(grant.stream, generatedContext)).status).toBe(410);
      expect(await sql`SELECT id FROM code.runs WHERE code_id=${codeId} AND state='succeeded'`).toHaveLength(1);
      phase = "write a large file in pieces";
      const finished = async (entrypoint: string) => {
        await publish();
        const { runId } = await startCodeRun({ codeId, entrypoint, idempotencyKey: entrypoint }, createCodeResourceContext(context));
        const before = process.memoryUsage.rss();
        let script = 0;
        let coreMemory = 0;
        while (true) {
          const [run] = await sql<
            { state: string; console_output: unknown }[]
          >`SELECT state,console_output FROM code.runs WHERE id=${runId}::uuid`;
          if (run && !["queued", "running"].includes(run.state)) {
            const calls = await sql<
              { call: { capability: string }; result: unknown }[]
            >`SELECT call,result FROM code.calls WHERE run_id=${runId}::uuid ORDER BY ordinal`;
            return { runId, state: run.state, output: JSON.stringify(run.console_output), calls, script, coreMemory };
          }
          coreMemory = Math.max(coreMemory, process.memoryUsage.rss() - before);
          const processes = await docker("exec", container!, "sh", "-c", "grep -hE '^(Name|VmHWM):' /proc/[0-9]*/status || true");
          for (const [, kilobytes] of processes.matchAll(/^Name:\s+workerd\nVmHWM:\s+(\d+) kB$/gm))
            script = Math.max(script, Number(kilobytes) * 1024);
          await Bun.sleep(100);
        }
      };
      const large = await finished("large");
      const mebibytes = (bytes: number) => Math.round(bytes / 1024 / 1024);
      console.log(
        `40 MiB in a lasting script: script process ${mebibytes(large.script)} MiB at most, Core ${mebibytes(large.coreMemory)} MiB more resident than before`,
      );
      expect(large.state).toBe("succeeded");
      expect(imports.imported).toEqual([{ name: "large.txt", bytes: LARGE_BYTES, sha256: largeHash() }]);
      // The pieces are not calls: the run shows one file with its name and size, what became of it and, as for every file, that it was read.
      expect(large.calls.map(({ call }) => call.capability)).toEqual([
        "core.file.text.from-pieces.v1",
        "imports.import",
        "core.file.text.from-pieces.v1",
      ]);
      expect(JSON.stringify(large.calls)).toContain(`"size":${LARGE_BYTES}`);
      expect(JSON.stringify(large.calls)).not.toContain("Grüße");
      expect(large.script).toBeGreaterThan(0);
      expect(large.script).toBeLessThan(128 * 1024 * 1024);
      phase = "refuse a broken and an endless generator";
      const refused = await finished("refused");
      expect(refused.state).toBe("succeeded");
      expect(refused.output).toContain("The source broke.");
      expect(refused.output).toContain("code_file_size_limit The file is larger than 50 MiB");
      expect(refused.output + JSON.stringify(refused.calls)).not.toContain("private-content");
      expect(refused.calls).toHaveLength(0);
      for (const { runId } of [large, refused]) expect(await redis.send("EXISTS", [`code:generated-pieces:v1:${runId}`])).toBe(0);
      expect(seen.has(RUNNER_PATHS.pieces)).toBe(true);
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
        () => importsServer?.stop(true),
        async () => {
          if (network) await docker("network", "rm", network);
        },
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
  }, 400_000);
});
