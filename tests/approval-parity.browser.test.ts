import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, pageErrors, settled } from "../packages/ui/test/browser";

const root = resolve(import.meta.dir, "..");
const shots = process.env.CAPBLOCKS_SHOTS;
let browser: Browser;
let assets: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  setSystemTime(new Date("2026-11-17T08:49:00.000Z"));
  const ui = resolve(root, "packages/ui");
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "approval-parity.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    minify: true,
    conditions: ["browser"],
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "approval-parity-dom",
        setup(builder) {
          // The cross-app harness has no application package scope; resolve the public browser distribution explicitly.
          builder.onResolve({ filter: /^@k2b\/ui(\/v2)?$/ }, ({ path }) => ({
            path: resolve(ui, path === "@k2b/ui" ? "dist/browser/index.js" : "dist/browser/v2/index.js"),
          }));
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
  if (!build.success) throw new AggregateError(build.logs, "Approval parity harness failed");
  const script = await build.outputs[0]!.text();
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", resolve(root, "packages/cloud")))).default;
  const styles: string[] = [];
  for (const path of [
    "packages/cloud/src/styles/global.css",
    "apps/cloud/services/assistant/src/styles/app.css",
    "apps/cloud/services/core/src/styles/app.css",
  ]) {
    const output = await Bun.build({ entrypoints: [resolve(root, path)], plugins: [tailwind] });
    if (!output.success) throw new AggregateError(output.logs, `Could not compile ${path}`);
    styles.push(await output.outputs[0]!.text());
  }
  const fonts = ["onest.css", "tabler.css"]
    .map((file) => readFileSync(resolve(ui, "dist", file), "utf8").replace(/url\((["']?)(?:\.\/)?(?!data:|https?:)/g, "url($1/ui/"))
    .join("\n");
  const css = [fonts, "@layer properties, theme, base, components, utilities;", ...styles].join("\n");
  assets = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/harness.js") return new Response(script, { headers: { "content-type": "text/javascript" } });
      if (url.pathname === "/style.css") return new Response(css, { headers: { "content-type": "text/css" } });
      if (url.pathname.startsWith("/ui/")) return new Response(Bun.file(resolve(ui, "dist", url.pathname.slice(4))));
      if (url.pathname !== "/") return Response.json({ data: null });
      return new Response(
        `<!doctype html><html lang="de" class="${url.searchParams.get("theme")}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body class="k2b-ui" style="margin:0"><div id="root"></div><script type="module" src="/harness.js"></script></body></html>`,
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  browser = await launchBrowser();
}, 180_000);
afterAll(async () => {
  await browser?.close();
  assets?.stop(true);
  setSystemTime();
});

/**
 * The inline approval surfaces that must look the same everywhere: chat, lists, panels and the Code page's cards all draw
 * Cloud's one ApprovalFrame. Administration › Code › Freigaben is not one of them: it is an administrator's review page
 * (mockup code-admin v13) with the question as its head and the decisions at its foot, tested in CodeArea.browser.test.ts.
 */
const families = {
  capability: ["open", "sending", "done", "declined", "expired", "failed", "unknown"],
  code: [
    "waiting",
    "changes",
    "revising",
    "rejected",
    "expired",
    "ready",
    "switching",
    "activation-failed",
    "on",
    "on-without-page",
    "paused",
    "replaced",
  ],
  page: ["new-version", "approval", "changes-requested", "versions-rejected"],
  mixed: ["open"],
};
for (const theme of ["light", "dark"])
  for (const width of [1440, 390])
    for (const [family, states] of Object.entries(families)) {
      test(`${family}: every approval state at ${width}px in ${theme}`, async () => {
        const page = await browser.newPage({ viewport: { width, height: width === 390 ? 780 : 900 }, reducedMotion: "reduce" });
        const errors = pageErrors(page);
        try {
          await page.addInitScript(() => {
            const at = Date.parse("2026-11-17T08:49:00.000Z");
            const Original = Date;
            globalThis.Date = new Proxy(Original, {
              construct: (target, args) => Reflect.construct(target, args.length ? args : [at]),
              get: (target, key, receiver) => (key === "now" ? () => at : Reflect.get(target, key, receiver)),
            });
          });
          for (const state of states) {
            await page.goto(`${assets.url.origin}/?${new URLSearchParams({ family, state, theme })}`);
            await page.locator("#following").waitFor();
            await page.evaluate(() => document.fonts.ready);
            await settled(page);
            expect(errors).toEqual([]);
            const frames = page.locator(".cloud-approval-frame");
            expect(await frames.count()).toBeGreaterThan(0);
            for (const frame of await frames.all()) {
              const geometry = await frame.evaluate((node) => {
                const title = node.querySelector(".k2b-notice-card__title")!;
                const detail = node.querySelector(".k2b-notice-card__description")!;
                const actions = [...node.querySelectorAll<HTMLElement>(".k2b-notice-card__actions > :is(button, a, .k2b-split-button)")];
                return {
                  height: node.getBoundingClientRect().height,
                  reserve: node.hasAttribute("data-reserve"),
                  // A Code card keeps room for two lines of each text while it can change live.
                  lines: node.getAttribute("data-reserve") === "lines",
                  tail: node.getBoundingClientRect().bottom - detail.getBoundingClientRect().bottom,
                  space: actions.length ? actions[0]!.getBoundingClientRect().top - detail.getBoundingClientRect().bottom : 12,
                  gap: detail.getBoundingClientRect().top - title.getBoundingClientRect().bottom,
                  icons: node.querySelectorAll(".k2b-notice-card__icon").length,
                  // Cloud's ApprovalCard heads itself with "Freigabe · App"; a Code version keeps the pause row's form
                  head: node.querySelector(".k2b-notice-card__eyebrow") ? 18 : 0,
                  actions: actions.map((action) => ({
                    width: action.getBoundingClientRect().width,
                    top: action.getBoundingClientRect().top,
                    bottom: action.getBoundingClientRect().bottom,
                    inset: node.getBoundingClientRect().bottom - action.getBoundingClientRect().bottom,
                  })),
                };
              });
              expect(geometry.icons).toBe(1);
              expect(geometry.gap).toBeGreaterThanOrEqual(0);
              expect(geometry.gap).toBeLessThanOrEqual(4);
              expect(geometry.actions.length).toBeLessThanOrEqual(2);
              if (family === "capability") expect(geometry.head).toBe(18);
              // Two actions share the phone's row in equal halves (approved, gustav-pause-freigabe v10). Only a label that does
              // not fit its half stacks them, in their order, and the card grows by that.
              const [first, main] = geometry.actions;
              const stacked = width === 390 && Boolean(first && main && main.top > first.top);
              if (width === 1440) expect(geometry.height).toBe(64 + geometry.head);
              // On the phone an approval is as high as its content: no empty band between its text and its actions.
              else if (geometry.lines) {
                if (stacked) expect(geometry.height).toBeGreaterThanOrEqual(156 + geometry.head);
                else expect(geometry.height).toBe(156 + geometry.head);
              } else if (geometry.reserve) expect(geometry.space).toBeCloseTo(12, 0);
              // A receipt without actions ends right below its text.
              else if (!geometry.actions.length) expect(geometry.tail).toBeCloseTo(11, 0);
              if (width === 390) expect(geometry.actions.at(-1)?.inset ?? 11).toBeCloseTo(11, 0);
              if (width === 390 && !stacked) for (const action of geometry.actions) expect(action.inset).toBeCloseTo(11, 0);
              if (width === 390 && first && main) {
                expect(Math.abs(first.width - main.width)).toBeLessThan(1);
                expect(main.top - (stacked ? first.bottom + 8 : first.top)).toBeCloseTo(0, 0);
              }
            }
            if (family === "mixed") {
              const edges = await frames
                .locator(".k2b-notice-card__title")
                .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().left));
              expect(new Set(edges).size).toBe(1);
            }
            expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({ path: resolve(shots, `${family}-${state}-${theme}-${width}.png`), fullPage: true });
              if (
                (family === "capability" && state === "open") ||
                (family === "code" && state === "ready") ||
                (family === "page" && state === "new-version")
              ) {
                const primary = frames.first().locator("[data-approval-primary], [data-code-version-primary]").first();
                if (await primary.count()) {
                  await primary.focus();
                  await page.screenshot({ path: resolve(shots, `${family}-focus-${theme}-${width}.png`), fullPage: true });
                }
              }
            }
          }
        } finally {
          await page.close();
        }
      }, 180_000);
    }

for (const theme of ["light", "dark"])
  for (const width of [1440, 390]) {
    test(`a real capability answer keeps the card while it runs, and its receipt is compact at once at ${width}px in ${theme}`, async () => {
      const page = await browser.newPage({ viewport: { width, height: width === 390 ? 780 : 900 }, reducedMotion: "reduce" });
      try {
        await page.goto(`${assets.url.origin}/?${new URLSearchParams({ family: "capability", state: "open", theme })}`);
        const frame = page.locator(".cloud-approval-frame");
        await frame.waitFor();
        await settled(page);
        const boxes = () =>
          page.evaluate(() =>
            [".cloud-approval-frame", "#following"].map((selector) => {
              const box = document.querySelector(selector)!.getBoundingClientRect();
              return { x: box.x, y: box.y, width: box.width, height: box.height };
            }),
          );
        const before = await boxes();
        const primary = frame.locator("[data-approval-primary]");
        await primary.focus();
        if (shots) await page.screenshot({ path: resolve(shots, `transition-before-${theme}-${width}.png`) });
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.querySelector(".cloud-approval-frame")?.getAttribute("data-state") === "sending");
        await settled(page);
        expect(await boxes()).toEqual(before);
        await page.evaluate(() => (window as unknown as { approvalParity: { show(state: string): void } }).approvalParity.show("done"));
        await settled(page);
        // The person's own answer is final: the phone's card takes its content's height, and the next section moves up by it.
        const [card, following] = await boxes();
        const given = before[0]!.height - card!.height;
        if (width === 1440) expect(given).toBe(0);
        else expect(given).toBeGreaterThan(40);
        expect({ ...card!, height: 0 }).toEqual({ ...before[0]!, height: 0 });
        expect({ ...following!, y: 0 }).toEqual({ ...before[1]!, y: 0 });
        expect(before[1]!.y - following!.y).toBeCloseTo(given, 1);
        // The focus stays on the receipt, never on the page.
        expect(await frame.evaluate((node) => node.contains(document.activeElement))).toBe(true);
        if (shots) await page.screenshot({ path: resolve(shots, `transition-after-${theme}-${width}.png`) });
      } finally {
        await page.close();
      }
    });
  }
