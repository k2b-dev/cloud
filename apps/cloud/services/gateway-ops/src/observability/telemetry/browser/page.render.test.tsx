import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as cloud from "@k2b/cloud";
import type { AuthContext } from "@k2b/cloud/server";
import { coreSettings, logging, type WebVitalsOverview } from "@k2b/cloud/services";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../../../../packages/ui/test/ssr-test-plugin";

const root = mkdtempSync(join(tmpdir(), "browser-vitals-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { browserTelemetryPage } = await import("./page");
const empty: WebVitalsOverview = { summary: [], series: [], routes: [], totalRoutes: 0, page: 1, perPage: 50 };
const app = cloud.defineApp({
  id: "vitals-render",
  name: "Vitals",
  icon: "ti ti-chart",
  description: "Render fixture",
  baseUrl: "http://localhost:3000",
  routes: ["/"],
});
const server = new Hono<AuthContext & { Variables: { runtime: { apps: [] } } }>()
  .use("*", async (c, next) => {
    c.set("runtime", { apps: [] });
    await next();
  })
  .get("/", ...app.ssr(browserTelemetryPage));
test("Browser SSR distinguishes retained, empty and failed reads and localizes the initial controls", async () => {
  const read = spyOn(logging, "webVitals").mockResolvedValue(empty);
  const settings = spyOn(coreSettings, "get").mockResolvedValue(false);
  const apps = spyOn(cloud, "listAppsDetailed").mockResolvedValue([]);
  try {
    for (const [locale, label] of [
      ["de", "Web-Vitals erfassen"],
      ["en", "Collect Web Vitals"],
    ]) {
      const response = await server.request("/?view=browser", { headers: { "Accept-Language": locale! } });
      const html = await response.text();
      expect(response.status).toBe(200);
      expect(html).toContain(label!);
      // the page's announcer always holds an empty alert region; a failed read would show its own words
      expect(html).not.toContain(
        locale === "de" ? "Browser-Messungen konnten nicht geladen werden." : "Could not load browser measurements.",
      );
    }
    // the list of routes says it with its way back; no chart above it repeats it
    const unmatched = await (await server.request("/?view=browser&route=/nowhere", { headers: { "Accept-Language": "en" } })).text();
    expect(unmatched.split("No measurement matches this filter.").length - 1).toBe(1);
    read.mockRejectedValueOnce(new Error("query unavailable"));
    const failed = await (await server.request("/?view=browser")).text();
    expect(failed).toContain("Could not load browser measurements");
    expect(failed).not.toContain("No measurements in this time window");
    read.mockResolvedValue({
      ...empty,
      summary: [{ name: "CLS", count: 1, p75: 0 }],
      series: [{ name: "CLS", count: 1, p75: 0, bucket: Date.now() - 60 * 60 * 1000 }],
    });
    const retained = await (await server.request("/?view=browser")).text();
    expect(retained).toContain("Previously recorded measurements remain visible");
    expect(retained).toContain("CLS · p75");
    expect(retained).toContain(`data-chart-kind="line"`);
  } finally {
    read.mockRestore();
    settings.mockRestore();
    apps.mockRestore();
  }
});
