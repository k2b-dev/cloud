import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { pinPageClock } from "../pin-page-clock.browser-fixture";
import type { DetailPanelHarness } from "./detail-panel.browser-harness";

// Each fixture types its browser window locally; other harnesses use the same property.
declare const window: {
  harness: DetailPanelHarness;
  axe?: {
    run: (
      context: unknown,
      options: unknown,
    ) => Promise<{ violations: { id: string; impact: string | null; nodes: { target: string[] }[] }[] }>;
  };
};

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const axeSource = await Bun.file(
  Bun.resolveSync("axe-core/axe.min.js", `${resolve(import.meta.dir, "../../../../../../../../../packages/ui")}/`),
).text();
/** What axe finds against WCAG 2.2 AA on the page, one line per rule. */
const axeViolations = async (page: Page) => {
  await page.addScriptTag({ content: axeSource });
  return page.evaluate(async () => {
    const result = await window.axe!.run(document, {
      resultTypes: ["violations"],
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      // the harness page has no title of its own; the app's Layout gives every page one
      rules: { "document-title": { enabled: false } },
    });
    return result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`);
  });
};
beforeAll(async () => {
  const ui = `${resolve(import.meta.dir, "../../../../../../../../../packages/ui")}/`;
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "detail-panel.browser-harness.tsx")],
    target: "browser",
    conditions: ["browser"],
    // The PDF dialog includes MapLibre's import.meta worker URLs.
    format: "esm",
    plugins: [
      {
        name: "solid-detail-panel-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the detail-panel harness.");
  const bundle = await build.outputs[0]!.text();
  // Use the shipped page-head order and cascade, including the responsive switch rule.
  const outputs = await Promise.all(
    [
      resolve(import.meta.dir, "../../../../styles/app.css"),
      resolve(import.meta.dir, "../../../../../../../../../packages/cloud/src/styles/global.css"),
    ].map(async (entry) => {
      const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
      if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}.`);
      return build.outputs[0]!.text();
    }),
  );
  const v2Css = await Bun.file(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css"))).text();
  const css = ["@layer properties, theme, base, components, utilities;", ...outputs, v2Css].join("\n");

  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (/^\/api\/accounts\/users\/[^/]+\/avatar$/.test(path))
        return new Response(
          '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="#247b92"/><circle cx="12" cy="9" r="4" fill="#fff"/></svg>',
          { headers: { "content-type": "image/svg+xml" } },
        );
      if (/^\/(fonts\/)?[a-zA-Z0-9._-]+\.(woff2|css)$/.test(path)) return new Response(Bun.file(resolve(ui, "dist", path.slice(1))));
      if (path.startsWith("/api/")) return new Response("Unexpected harness API", { status: 404 });
      if (path === "/harness.js") return new Response(bundle, { headers: { "content-type": "application/javascript; charset=utf-8" } });
      return new Response(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style></head><body class="k2b-ui" style="margin:0"><div id="root" class="k2-ui" data-k2-host-navigation style="position:fixed;inset:0;display:flex"></div><script type="module" src="/harness.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  });
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

/** The fixture's "now": the harness dates its edits and versions from it. */
const FIXTURE_NOW = Date.parse("2026-10-16T19:30:00.000Z");
const settle = async (page: Page) => {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
};
const open = async (width: number, state = "many") => {
  const page = await browser.newPage({
    viewport: { width, height: width < 600 ? 844 : 900 },
    isMobile: width < 600,
    hasTouch: width < 1024,
  });
  await page.addInitScript(pinPageClock, FIXTURE_NOW);
  await page.goto(`${server.url}?state=${state}`);
  await page.waitForFunction(() => Boolean(window.harness));
  await settle(page);
  return page;
};
const section = (title: string) => `[data-k2-part="Section"]:has(h3:text-is("${title}"))`;
const box = async (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    });
for (const way of ["Escape", "×"] as const)
  test(`390: the details are a sheet over the note, and ${way} closes it`, async () => {
    const page = await open(390);
    try {
      const sheet = page.locator('[data-k2-part="Pane"][data-detail]');
      // a modal dialog over the note, whose sheet starts 14 px below the window's top (the pane itself fills the window)
      await page.waitForFunction(() => document.querySelector('[data-k2-part="Pane"][data-detail]')?.getAttribute("aria-modal") === "true");
      expect(await sheet.evaluate((pane) => getComputedStyle(pane, "::after").top)).toBe("14px");
      if (way === "Escape") await page.keyboard.press("Escape");
      else await page.locator('.nb-dhead button[aria-label="Notizdetails schließen"], .nb-dhead .nb-x [data-closes]').first().click();
      await sheet.waitFor({ state: "detached" });
    } finally {
      await page.close();
    }
  }, 60_000);

for (const width of [1440, 390]) {
  test(`${width}: "+ Tag" stands behind the tags and hands over to the editor, which keeps the focus`, async () => {
    const page = await open(width);
    try {
      const add = page.getByRole("button", { name: "+ Tag", exact: true });
      await add.waitFor();
      const chips = await page.locator(".nb-chips > *").allTextContents();
      expect(chips.map((chip) => chip.trim())).toEqual(["#wareneingang", "#rampe", "+ Tag"]);
      // the editor takes the focus when it is asked to start a tag
      await page.evaluate(() => {
        const editor = document.body.appendChild(document.createElement("textarea"));
        editor.id = "editor";
        document.defaultView?.addEventListener("notebooks.editor.addTag", () => editor.focus());
      });
      await add.click();
      if (width === 390) await page.locator('[data-k2-part="Pane"][data-detail]').waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.id === "editor");
      await settle(page);
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("editor");
      expect(await page.locator('[data-k2-part="Pane"][data-detail]').count()).toBe(width === 390 ? 0 : 1);
    } finally {
      await page.close();
    }
  }, 60_000);
}

for (const state of ["readonly", "locked"]) {
  test(`a ${state} note offers no "+ Tag"`, async () => {
    const page = await open(1440, state);
    try {
      await page.locator(".nb-chips .nb-tag").first().waitFor();
      expect(await page.locator(".nb-chip-add").count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);
}

for (const width of [1440, 390]) {
  test(`${width}: the details are a clean v2 detail pane`, async () => {
    const page = await open(width);
    try {
      await page.mouse.move(0, 0);
      await page.evaluate(() => window.harness.presence(2));
      const outline = await describeV2Page(page, "#root");
      expect(outline.includes("Problems (") ? outline : "").toBe("");
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect(layout.problems).toEqual([]);
      // the tinted head names the note one level below the page (h2), never as a second h1, and axe finds nothing
      const pane = page.locator('[data-k2-part="Pane"][data-detail]');
      expect(await pane.locator(".nb-dhead h2").textContent()).toBe("Wareneingang");
      expect(await pane.locator("h1").count()).toBe(0);
      expect(await axeViolations(page)).toEqual([]);
      // nothing in the details is wider than the phone
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);

  test(`${width}: people coming, going, and the connection failing never move what is below`, async () => {
    const page = await open(width);
    try {
      const below = section("Tags");
      await page.evaluate(() => window.harness.presence(0));
      await page.waitForTimeout(50);
      const alone = await box(page, below);
      for (const step of [() => window.harness.presence(5), () => window.harness.presence(1), () => window.harness.offline(true)]) {
        await page.evaluate(step);
        await page.waitForTimeout(50);
        const now = await box(page, below);
        const heights = await page.evaluate(() =>
          [...document.querySelectorAll(".nb-dhead, [data-k2-part=Section]")].map(
            (element) => `${element.querySelector("h3, h2")?.textContent}:${Math.round(element.getBoundingClientRect().height)}`,
          ),
        );
        expect(Math.abs(now.y - alone.y), heights.join(" ")).toBeLessThanOrEqual(0.5);
      }
    } finally {
      await page.close();
    }
  }, 60_000);
}

test("the column holds tags, references and properties; the rest of the note's details stand under its title", async () => {
  for (const state of ["many", "readonly"] as const) {
    const page = await open(1440, state);
    try {
      await page.locator(section("Eigenschaften")).waitFor();
      expect(await page.locator(".nb-details-body h3, [data-detail] [data-k2-part=Section] h3").allTextContents()).toEqual(
        state === "many" ? ["Tags", "Referenzen", "Eigenschaften"] : ["Tags", "Eigenschaften"],
      );
    } finally {
      await page.close();
    }
  }
}, 60000);
