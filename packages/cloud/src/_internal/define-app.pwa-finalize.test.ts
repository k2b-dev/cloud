import { expect, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";

test("Cloud app pages skip the web layout's announcements and rail reads; Core's pages below /pwa/_auth keep them, and a page without the shell reads none", async () => {
  const module = (path: string) => JSON.stringify(new URL(path, import.meta.url).pathname);
  const script = `
    import { mock } from "bun:test";
    import { strict as assert } from "node:assert";
    import { createConfig } from "@k2b/ssr";
    import { Hono } from "hono";

    const reads = [];
    const settings = await import(${module("../server/middleware/settings.ts")});
    mock.module(${module("../server/middleware/settings.ts")}, () => ({
      ...settings,
      preloadLayoutAnnouncements: async (c) => { reads.push("announcements " + c.req.path); },
    }));
    const rail = await import(${module("../services/rail-snapshot.ts")});
    mock.module(${module("../services/rail-snapshot.ts")}, () => ({
      ...rail,
      readRailSnapshot: async () => { reads.push("rail"); return undefined; },
    }));

    const { plugin } = createConfig({ dev: true, rootDir: process.cwd() });
    Bun.plugin(plugin());
    const { defineApp } = await import(${module("./define-app.ts")});
    const app = defineApp({
      id: "finalize-probe",
      name: "Finalize Probe",
      icon: "ti ti-stack",
      description: "Page finalization probe",
      baseUrl: "http://finalize-probe:3000",
      routes: ["/app/finalize-probe"],
      pwa: {},
    });
    const { requireShellData } = await import(${module("../ssr/shell-preload.ts")});
    // a page in the shell asks for its data as Layout does (#4889); one without the shell never asks
    const page = app.ssr((c) => () => { requireShellData(c); return "body"; });
    const bare = app.ssr(() => () => "body");
    const server = new Hono()
      .use("*", async (c, next) => { c.set("user", { id: "user-1" }); await next(); })
      .get("/app/finalize-probe", ...page)
      .get("/pwa/finalize-probe", ...page)
      .get("/pwa/_auth/missing", ...page)
      .get("/auth/bare-probe", ...bare);
    const read = async (path) => {
      reads.length = 0;
      assert.equal((await server.request(path)).status, 200);
      return reads.sort();
    };
    assert.deepEqual(await read("/pwa/finalize-probe"), []);
    assert.deepEqual(await read("/app/finalize-probe"), ["announcements /app/finalize-probe", "rail"]);
    // Core's not-found page there renders in the web layout.
    assert.deepEqual(await read("/pwa/_auth/missing"), ["announcements /pwa/_auth/missing", "rail"]);
    assert.deepEqual(await read("/auth/bare-probe"), []);
  `;
  // A production render loads assets beside Bun.main, which for -e lives in the working directory.
  using fixture = mkdtempDisposableSync(new URL("../../node_modules/.pwa-finalize-", import.meta.url).pathname);
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e", script], {
    cwd: fixture.path,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  // The output is part of the comparison, so a failure shows the child's assertion.
  expect({ exitCode, output: exitCode === 0 ? "" : `${stdout}${stderr}` }).toEqual({ exitCode: 0, output: "" });
}, 30_000);
