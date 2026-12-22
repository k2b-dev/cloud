import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent, createSignal } from "solid-js";
import { Dynamic, renderToString } from "solid-js/web";
import { launchBrowser } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import {
  type FixtureOptions,
  uiDirectory,
  workspaceCss,
  workspaceDist,
  workspaceGeometry,
  workspaceTree,
} from "../../test/workspace-host-fixture";

const directory = mkdtempSync(resolve(tmpdir(), "k2b-workspace-host-hydration-"));
registerSsrTestPlugin({ dev: true, rootDir: directory });

process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
const { default: AppWorkspace } = await import("./AppWorkspace");
const css = workspaceCss();
const entry = resolve(uiDirectory, "src/layout/workspace-host.island-fixture.ts");
// Mirror packages/ssr/src/mount.ts: an island replaces the server markup with a client render.
const result = await Bun.build({
  entrypoints: [entry],
  files: {
    [entry]: `
      import { createComponent, Dynamic, render } from "solid-js/web";
      import { createSignal } from "solid-js";
      import { AppWorkspace } from ${JSON.stringify(resolve(workspaceDist, "browser/index.js"))};
      const tree = ${workspaceTree.toString()};
      const measure = ${workspaceGeometry.toString()};
      const island = document.getElementById("island");
      island.innerHTML = "";
      render(() => tree({AppWorkspace, createComponent, createSignal, Dynamic},
        JSON.parse(document.body.dataset.options)), island);
      window.workspaceHostMountedFrame = measure();
      requestAnimationFrame(() => requestAnimationFrame(() => { window.workspaceHostSettledFrame = measure(); }));
    `,
  },
  target: "browser",
  format: "iife",
});
if (!result.success) throw new AggregateError(result.logs, "Could not bundle host hydration fixture");
const script = await result.outputs[0]!.text();
let browser: Browser;
setDefaultTimeout(60_000);
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

for (const { host, viewport, options } of [
  { host: 1024, viewport: 1440, options: { scenario: "open" } },
  { host: 1024, viewport: 1440, options: { scenario: "levels" } },
  { host: 860, viewport: 1440, options: { scenario: "open" } },
  { host: 1185, viewport: 1440, options: { detailMin: 520 } },
  { host: 1186, viewport: 1440, options: { detailMin: 520 } },
  { host: null, viewport: 1194, options: { mainMin: 760, detailWidth: "lg" } },
  { host: null, viewport: 834, options: { mainMin: 760, detailWidth: "lg" } },
  { host: null, viewport: 1440, options: { mainMin: 760, detailWidth: "lg", sidebar: false } },
] satisfies { host: number | null; viewport: number; options: FixtureOptions }[]) {
  test(`server frame, first island frame and settled geometry agree at ${host ?? "default"} host / ${viewport}px (${options.scenario ?? "minimum"}), ten reloads`, async () => {
    for (let attempt = 0; attempt < 10; attempt++) {
      const page = await browser.newPage({ viewport: { width: viewport, height: 900 }, reducedMotion: "reduce" });
      try {
        const html = renderToString(() => workspaceTree({ AppWorkspace, createComponent, createSignal, Dynamic }, options));
        await page.route("http://workspace.test/**", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html><head><style>${css}</style></head>
            <body class="k2b-ui" style="margin:0;display:flex" data-options='${JSON.stringify(options)}'>
              <div style="${host === null ? "width:100%" : `container:k2b-app-area / inline-size;width:${host}px`};flex:none">
                <div id="app" style="height:900px;margin-inline:64px"><solid-island id="island" style="display:contents">${html}</solid-island></div>
              </div><div style="flex:1">Host panel</div>
              <script>requestAnimationFrame(() => { window.workspaceHostServerFrame = (${workspaceGeometry.toString()})(); });</script>
            </body></html>`,
          }),
        );
        await page.goto("http://workspace.test/");
        await page.waitForFunction(() => "workspaceHostServerFrame" in window);
        await page.addScriptTag({ content: script });
        await page.waitForFunction(() => "workspaceHostSettledFrame" in window);
        const frames = await page.evaluate(() => {
          const state = window as Window & {
            workspaceHostServerFrame?: ReturnType<typeof workspaceGeometry>;
            workspaceHostMountedFrame?: ReturnType<typeof workspaceGeometry>;
            workspaceHostSettledFrame?: ReturnType<typeof workspaceGeometry>;
          };
          return [state.workspaceHostServerFrame!, state.workspaceHostMountedFrame!, state.workspaceHostSettledFrame!] as const;
        });
        expect(frames[1], `mount #${attempt + 1}`).toEqual(frames[0]);
        expect(frames[2], `settled #${attempt + 1}`).toEqual(frames[0]);
        // This proves that the server used the host before hydration.
        // Below a 64rem window the shell's phone menu holds the navigation; from there a narrow host makes it an overlay.
        const expectedForm = viewport < 1024 ? "hidden" : (host ?? viewport) < 1024 ? "overlay" : "column";
        if (options.sidebar !== false)
          expect(
            await page
              .locator(".k2b-app-workspace__sidebar")
              .evaluate((element) => getComputedStyle(element).getPropertyValue("--k2b-workspace-sidebar-form").trim()),
          ).toBe(expectedForm);
        // On the phone the open detail is the page; from 1024 px the lg detail waits until the window holds it.
        if (host === null && viewport >= 1024) {
          expect(await page.locator(".k2b-app-workspace__detail").isVisible()).toBe(viewport === 1440);
          expect(await page.locator("[data-app-workspace-detail-toggle]").isVisible()).toBe(viewport !== 1440);
        }
        if (host === 860) expect(await page.locator("[data-app-workspace-detail-toggle]").isVisible()).toBe(true);
        if (options.detailMin) {
          // Two 64 px margins, two border pixels, the 208 px sidebar, Main, Detail and the inset.
          const fits = (host ?? viewport) >= 128 + 2 + 208 + 320 + options.detailMin + 8;
          const { detail, toggle, main } = frames[0];
          expect(detail?.[0]?.width).toBe(fits ? options.detailMin : 0);
          expect(toggle![0]!.width > 0).toBe(!fits);
          if (fits) expect(main![0]!.x + main![0]!.width).toBe(detail![0]!.x);
        }
      } finally {
        await page.close();
      }
    }
  });
}
