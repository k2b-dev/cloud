// biome-ignore assist/source/organizeImports: Resolve test targets before runtime imports.
import { requireDatabaseUrl, requireInfraUrl, suiteFor, testSyncNamespace } from "../../../../scripts/fixtures/test-infra";
import { expect, spyOn, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import * as objectStoreConfig from "../_internal/object-store-config";
import { servePublicStorage } from "../server/public-storage";
import { createSql } from "./clients";

suiteFor(
  "database",
  "nats",
  "valkey",
)("application request pool admission", () => {
  test("the gateway's public-storage entry bounds its SQL without app.start", async () => {
    const previous = process.env.CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS;
    process.env.CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS = "100";
    const pool = createSql({ max: 1 });
    const lease = await pool.reserve();
    // Force a real, exhausted pool wait at the backend lookup seam; external
    // object-store transport must never be reached by this request.
    const backend = spyOn(objectStoreConfig, "objectStoreBackend").mockImplementation(async () => {
      await pool`SELECT 42`;
      throw new Error("An exhausted request must not reach object-store transport");
    });
    try {
      const response = await servePublicStorage(new Request("https://cloud.example.test/public/storage/inventory/probe.png"));
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: "database_pool_busy" });
      expect(backend).toHaveBeenCalled();
    } finally {
      backend.mockRestore();
      lease.release();
      await pool.close({ timeout: 0 });
      if (previous === undefined) delete process.env.CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS;
      else process.env.CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS = previous;
    }
  });

  test("app.start bounds API, CLI-through-API and SSR overload before application error handling", async () => {
    // app.start writes a development island build under cwd. Keep it private to the child.
    using fixture = mkdtempDisposableSync(new URL("../../node_modules/.pool-admission-", import.meta.url).pathname);
    const child = Bun.spawn({
      cwd: fixture.path,
      cmd: [process.execPath, "--no-env-file", new URL("./request-sql-app.test-fixture.ts", import.meta.url).pathname],
      env: {
        ...process.env,
        NODE_ENV: "development",
        CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS: "100",
        DATABASE_URL: requireDatabaseUrl(),
        REDIS_URL: requireInfraUrl("valkey"),
        NATS_SERVERS: requireInfraUrl("nats"),
        SYNC_NAMESPACE: testSyncNamespace("request-pool-app"),
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    let url = "";
    let diagnostic = "";
    const output = (async () => {
      for await (const line of createInterface({ input: Readable.from(child.stdout) })) {
        diagnostic += `${line}\n`;
        if (line.startsWith('{"event":"listening"')) url = JSON.parse(line).url;
      }
    })();
    const stderr = new Response(child.stderr).text();
    let exitTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = performance.now() + 20_000;
      while (!url) {
        if (child.exitCode !== null || performance.now() >= deadline) throw new Error(`Pool fixture did not start: ${diagnostic}`);
        await Bun.sleep(10);
      }
      expect((await fetch(`${url}_cloud/ready`)).status).toBe(200);
      for (const path of ["api/pool-admission", "api/pool-admission/cli"]) {
        const response = await fetch(`${url}${path}`);
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ code: "database_pool_busy" });
        expect(response.headers.has("retry-after")).toBe(false);
      }
      const document = await fetch(`${url}app/pool-admission`, { headers: { accept: "text/html" } });
      expect(document.status).toBe(503);
      expect(document.headers.get("content-type")).toContain("text/html");
      expect(await document.text()).toContain("This page could not open");
      expect((await fetch(`${url}release`)).status).toBe(200);
      const recovered = await fetch(`${url}api/pool-admission`);
      expect(recovered.status).toBe(200);
      expect(await recovered.json()).toEqual([{ answer: 42 }]);
    } finally {
      if (child.exitCode === null) child.kill("SIGTERM");
      exitTimer = setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }, 10_000);
      await child.exited;
      clearTimeout(exitTimer);
      await output;
      const errors = await stderr;
      if (child.exitCode !== 0) console.error(diagnostic, errors);
    }
    expect(child.exitCode).toBe(0);
  }, 40_000);
});
