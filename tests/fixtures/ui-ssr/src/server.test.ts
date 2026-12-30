import { describe, expect, test } from "bun:test";
import { registerSsrTestPlugin } from "../../../../packages/ui/test/ssr-test-plugin";
import * as ssr from "./config";

registerSsrTestPlugin(ssr);

const { app } = await import("./server");

describe("@k2b/ui standalone SSR fixture", () => {
  test("renders without Cloud and exposes the scoped stylesheet", async () => {
    const page = await app.request("/");
    const html = await page.text();

    expect(page.status).toBe(200);
    expect(html).toContain('class="k2b-ui"');
    expect(html).toContain("Host shell outside .k2b-ui");
    expect(html).toContain("Certified package surface");
    expect(html).toContain("Inputs");
    expect(html).toContain("Release date");
    expect(html).toContain("Migration readiness");
    expect(html).toContain("Generic by design");
    expect(html).toContain("Composition");
    expect(html).toContain("Open application settings");
    expect(html).not.toContain("General package settings.");
    expect(html).toContain("Platform health");
    expect(html).toContain("All checks passed");
    expect(html).toMatch(/const p="\/_ssr\/\d+"/);
    expect(html).toContain("<solid-island");

    const styles = await app.request("/styles.css");
    const css = await styles.text();
    expect(styles.status).toBe(200);
    expect(styles.headers.get("content-type")).toContain("text/css");
    expect(css).toContain(".k2b-ui");
    expect(css).toContain(".k2-settings-rail");
    expect(css).toContain(".ti-settings");

    const fonts = [...css.matchAll(/url\(\.\/(tabler-icons-[^)]+\.woff2)\)/g)].map((match) => match[1]!);
    expect(fonts.length).toBeGreaterThan(0);
    for (const name of fonts) {
      const font = await app.request(`/${name}`);
      expect(font.status, name).toBe(200);
      expect(font.headers.get("content-type"), name).toContain("font/");
    }
  });
});
