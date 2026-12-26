import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { Hono } from "hono";
import { tmpdir } from "os";
import { join } from "path";
import { routes as bunRoutes } from "../../src/adapter/bun";
import { routes as elysiaRoutes } from "../../src/adapter/elysia";
import { routes as honoRoutes } from "../../src/adapter/hono";
import type { SsrConfig } from "../../src/index";

const makeTempRoot = (): string => {
  const rootDir = mkdtempSync(join(tmpdir(), "ssr-elysia-"));
  mkdirSync(join(rootDir, "_ssr"), { recursive: true });
  return rootDir;
};

const adapters: Record<string, (config: SsrConfig, request: Request) => Response | Promise<Response>> = {
  bun: (config, request) => bunRoutes(config)[new URL(request.url).pathname]?.(request) ?? new Response("No route", { status: 404 }),
  elysia: (config, request) => elysiaRoutes(config).fetch(request),
  hono: (config, request) => new Hono().route(config.ssrPath, honoRoutes(config)).fetch(request),
};

describe.each(Object.keys(adapters))("%s dev endpoints", (name) => {
  const request = adapters[name]!;

  test("end the reload stream with its request, so its heartbeat stops", async () => {
    const connection = new AbortController();
    const response = await request(
      { dev: true, basePath: "/docs", ssrPath: "/docs/_ssr" },
      new Request("http://localhost/docs/_ssr/_reload", { signal: connection.signal }),
    );
    // A "not found" answer has a body that ends as well.
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    connection.abort();
    // Without the signal the next read waits for a heartbeat instead.
    expect((await reader.read()).done).toBe(true);
  });

  test("do not exist in production", async () => {
    for (const endpoint of ["_reload", "_ping"]) {
      const config = { dev: false, basePath: "/docs", ssrPath: "/docs/_ssr" };
      expect((await request(config, new Request(`http://localhost/docs/_ssr/${endpoint}`))).status).toBe(404);
    }
  });
});

describe("adapter SSR paths", () => {
  test("bun adapter uses configured SSR path", () => {
    const routeMap = bunRoutes({ dev: true, basePath: "/docs", ssrPath: "/docs/_ssr" });

    expect(Object.keys(routeMap)).toEqual(
      expect.arrayContaining(["/docs/_ssr/*.js", "/docs/_ssr/*.js.map", "/docs/_ssr/_ping", "/docs/_ssr/_reload"]),
    );
  });

  test("bun adapter keeps the root SSR path by default", () => {
    const routeMap = bunRoutes({ dev: true, basePath: "", ssrPath: "/_ssr" });

    expect(Object.keys(routeMap)).toEqual(expect.arrayContaining(["/_ssr/*.js", "/_ssr/*.js.map", "/_ssr/_ping", "/_ssr/_reload"]));
  });

  test("bun adapter serves source maps through the shared asset policy", async () => {
    const rootDir = makeTempRoot();
    try {
      writeFileSync(join(rootDir, "_ssr", "island.js.map"), '{"version":3}');
      const routeMap = bunRoutes({ dev: true, rootDir, basePath: "", ssrPath: "/_ssr" });
      const response = await routeMap["/_ssr/*.js.map"]!(new Request("http://localhost/_ssr/island.js.map"));

      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
      expect(response.headers.get("Cache-Control")).toBe("no-cache");
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test("elysia adapter exposes dev endpoints under the configured SSR path", async () => {
    const rootDir = makeTempRoot();
    try {
      const app = elysiaRoutes({ dev: true, rootDir, basePath: "/docs", ssrPath: "/docs/_ssr" });
      const response = await app.fetch(new Request("http://localhost/docs/_ssr/_ping"));

      expect(response.status).toBe(200);
      expect(await response.text()).toBe("ok");
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test("elysia adapter keeps the root SSR path by default", async () => {
    const rootDir = makeTempRoot();
    try {
      const app = elysiaRoutes({ dev: true, rootDir, basePath: "", ssrPath: "/_ssr" });
      const response = await app.fetch(new Request("http://localhost/_ssr/_ping"));

      expect(response.status).toBe(200);
      expect(await response.text()).toBe("ok");
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test("elysia adapter serves source maps through the shared asset policy", async () => {
    const rootDir = makeTempRoot();
    try {
      writeFileSync(join(rootDir, "_ssr", "island.js.map"), '{"version":3}');
      const app = elysiaRoutes({ dev: true, rootDir, basePath: "", ssrPath: "/_ssr" });
      const response = await app.fetch(new Request("http://localhost/_ssr/island.js.map"));

      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
      expect(response.headers.get("Cache-Control")).toBe("no-cache");
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });
});
