import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, settled } from "../../../ui/test/browser";
import { FIXTURE_AT } from "../ai/chat/action-question.fixtures";

// The approval in each of its states and places, painted by a real layout engine at desktop and phone width.
const ui = resolve(import.meta.dir, "../../../ui");
/**
 * The harness's files by name: its entry `entry.js` and the chunks it imports. Split like an app's own build, so the code
 * that loads only on use (diagrams, maps, formulas, PDF) stays out of the page unless a scene uses it: in one file the
 * page read 9.3 MB of script before its first frame, about two of a test's five seconds in WebKit (#5382).
 */
const buildHarness = async (
  entrypoint = resolve(import.meta.dir, "approval-scenes.browser-harness.tsx"),
): Promise<Map<string, ArrayBuffer>> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [entrypoint],
    target: "browser",
    format: "esm",
    conditions: ["browser"],
    // Every test opens the page anew through a route: a minified bundle reaches and runs in the page in a fraction of
    // the time, so opening a scene stays well inside a test's five seconds on a busy machine.
    minify: true,
    splitting: true,
    naming: { entry: "entry.js" },
    plugins: [
      {
        name: "solid-approval-scenes-test",
        setup(builder) {
          // Root fixtures have no application package scope; use the public browser distribution.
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
  if (!build.success) throw new AggregateError(build.logs, "Approval scenes harness build failed");
  return new Map(await Promise.all(build.outputs.map(async (output) => [basename(output.path), await output.arrayBuffer()] as const)));
};

let browser: Browser;
let harness = new Map<string, ArrayBuffer>();
let adminHarness = new Map<string, ArrayBuffer>();
let css = "";
let icons: { css: string; font: string };
beforeAll(async () => {
  const [bundle, adminBundle, styles, coreStyles] = await Promise.all([
    buildHarness(),
    buildHarness(resolve(import.meta.dir, "../../../../tests/approval-review-admin.browser-harness.tsx")),
    Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../styles.css")], plugins: [tailwind] }),
    Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../core/src/styles/app.css")], plugins: [tailwind] }),
  ]);
  if (!styles.success) throw new AggregateError(styles.logs, "Could not compile the global stylesheet.");
  if (!coreStyles.success) throw new AggregateError(coreStyles.logs, "Could not compile Core styles.");
  css = `${await styles.outputs[0]!.text()}\n${await coreStyles.outputs[0]!.text()}`;
  harness = bundle;
  adminHarness = adminBundle;
  const iconCss = fileURLToPath(import.meta.resolve("@k2b/ui/icons/tabler.css"));
  const source = await Bun.file(iconCss).text();
  const font = source.match(/url\((\.\/[^)"']+\.woff2)[^)]*\)/)?.[1];
  if (!font) throw new Error("The Tabler preset references no WOFF2 file.");
  icons = { css: source.replace(font, "/tabler.woff2"), font: resolve(dirname(iconCss), font) };
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

const SCENE_CSS = `
  body { margin: 0; background: var(--k2b-surface); }
  .scene { box-sizing: border-box; width: min(100%, 796px); margin: 0 auto; padding: 24px 16px; }
  .scene-label { margin: 18px 0 0; font: 600 13px/1.4 var(--font-sans, sans-serif); color: var(--k2b-text-secondary); }
  .scene--everywhere { width: min(100%, 1400px); }
  /* the v2 review is a pane of the app's page: the page gives its edges, not the scene */
  .scene--review-admin { padding: 0; }
  .scene-places { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 24px 28px; align-items: start; }
  .scene-places [data-place="page"] { grid-column: 1 / -1; }
  .scene-places [data-place="panel"] { max-width: 420px; }
  @media (max-width: 720px) { .scene-places { grid-template-columns: 1fr; } }
`;

const open = async (scene: string, width: number, theme: "light" | "dark" = "light"): Promise<Page> => {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: "reduce", colorScheme: theme });
  const page = await context.newPage();
  await page.addInitScript((at) => {
    const RealDate = Date;
    globalThis.Date = new Proxy(RealDate, {
      construct(target, args) {
        return Reflect.construct(target, args.length ? args : [at]);
      },
      get(target, key, receiver) {
        return key === "now" ? () => at : Reflect.get(target, key, receiver);
      },
    });
  }, Date.parse(FIXTURE_AT));
  const origin = "https://cloud.example.test";
  await page.route(`${origin}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    // each harness in its own folder, so its chunks never meet the other's
    const [, folder, file = ""] = path.split("/");
    const part = folder === "harness" ? harness.get(file) : folder === "admin-harness" ? adminHarness.get(file) : undefined;
    if (part) return route.fulfill({ contentType: file.endsWith(".js") ? "text/javascript" : undefined, body: Buffer.from(part) });
    if (path === "/tabler.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (path === "/tabler.woff2") return route.fulfill({ path: icons.font });
    if (path === "/api/approvals/counts") return route.fulfill({ json: { total: 1, apps: { spaces: 1 } } });
    if (path !== "/") return route.fulfill({ status: 404 });
    const script =
      new URL(route.request().url()).searchParams.get("scene") === "review-admin" ? "/admin-harness/entry.js" : "/harness/entry.js";
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de" class="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>${SCENE_CSS}</style></head><body class="k2b-ui${theme === "dark" ? " k2b-dark dark" : ""}"><script type="module" src="${script}"></script></body></html>`,
    });
  });
  await page.goto(`${origin}/?scene=${scene}`);
  await page.locator(".cloud-approval-frame, .cloud-blocks__choice, .cloud-capability-view").first().waitFor();
  await settled(page);
  return page;
};

/**
 * A clipboard the page writes and the test reads. Chromium grants the real one. WebKit's Playwright knows no clipboard
 * permission, so there, as in the message row tests, a recorder takes the page's writes: `writeText`,
 * and `write` with the text of its item, which Copy writes beside the HTML table.
 */
const useClipboard = async (page: Page) => {
  if (browserName === "chromium") {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    return;
  }
  await page.evaluate(() => {
    let text = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          text = value;
        },
        write: async (items: ClipboardItem[]) => {
          const item = items[0];
          text = item?.types.includes("text/plain") ? await (await item.getType("text/plain")).text() : "";
        },
        readText: async () => text,
      },
    });
  });
};

const shot = async (page: Page, name: string) => {
  const dir = process.env.CAPBLOCKS_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  // The whole page in one viewport: a full-page capture would pin an answer row that sticks to the bottom of the view.
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height });
  await settled(page);
  await page.screenshot({ path: resolve(dir, `${name}.png`) });
  await page.setViewportSize(size);
};

const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** The bytes of script a page reads before it runs: the entry and the chunks it imports, not those it loads on use. */
const startingScript = (files: Map<string, ArrayBuffer>) => {
  const seen = new Set<string>();
  const visit = (name: string) => {
    const file = files.get(name);
    if (!file || seen.has(name)) return;
    seen.add(name);
    const text = new TextDecoder().decode(file);
    for (const [, chunk] of text.matchAll(/(?:^|[;\n}])\s*import\s*(?:[^("'`]*?from\s*)?["']\.\/([\w.-]+\.js)["']/g)) visit(chunk!);
  };
  visit("entry.js");
  return [...seen].reduce((sum, name) => sum + files.get(name)!.byteLength, 0);
};

// One file of 9.3 MB took about two of a test's five seconds in WebKit before the scene's first frame (#5382); 3 MB
// keeps that under one second. Diagrams, maps, formulas and PDF come only with a scene that uses them.
test("each scene starts with its harness's own code, at most 3 MB; the rest loads on use", () => {
  for (const files of [harness, adminHarness]) {
    expect(files.size).toBeGreaterThan(1);
    expect(startingScript(files)).toBeLessThan(3_000_000);
  }
});

describe("Approval scenes", () => {
  for (const theme of ["light", "dark"] as const)
    for (const width of [1440, 390])
      test(`review fixes: honest receipts, attached details, admin decisions and stable error at ${width}px in ${theme}`, async () => {
        const page = await open("review-fixes", width, theme);
        try {
          const frames = page.locator(".cloud-approval-frame");
          await frames.first().getByRole("button", { name: "Seite lesen", exact: true }).waitFor();
          expect(await frames.first().getByRole("button", { name: "Nicht lesen", exact: true }).count()).toBe(1);
          expect(await frames.nth(1).locator(".k2b-notice-card__detail-text").textContent()).toBe("14:52");
          expect(await frames.nth(3).locator(".k2b-notice-card__detail-text").textContent()).toBe("14:52");
          expect(await frames.nth(4).locator(".k2b-notice-card__detail-text").textContent()).toBe("14:53");
          expect(await page.getByText("Die Nachricht wurde gesendet", { exact: false }).count()).toBe(0);
          expect(await page.getByText("Der Stand wird geprüft.", { exact: true }).count()).toBe(0);
          const attached = await frames
            .first()
            .locator(".k2b-notice-card__description")
            .evaluate((node) => {
              const text = node.querySelector(".k2b-notice-card__detail-text")!.getBoundingClientRect();
              const link = node.querySelector(".k2b-notice-card__detail-action")!.getBoundingClientRect();
              return { gap: link.left - text.right, looseSeparator: [...node.children].some((child) => child.textContent?.trim() === "·") };
            });
          expect(attached.gap).toBeLessThanOrEqual(6);
          expect(attached.looseSeparator).toBe(false);
          expect(await noOverflow(page)).toBe(0);
          await shot(page, `review-facts-${theme}-${width}`);
          await page.goto("https://cloud.example.test/?scene=review-admin");
          // Administration's review is a page for administrators (mockup code-admin v13), not an inline approval card:
          // the question is its head and both decisions stand at its foot. Inline cards in chat, lists and panels keep
          // Cloud's one ApprovalFrame (approval-parity.browser.test.ts).
          await page.getByRole("heading", { name: "Eingänge ordnen", exact: true }).waitFor();
          expect(await page.locator(".scene--review-admin .cloud-approval-frame").count()).toBe(0);
          const admin = page.locator(".ca-deck");
          const secondary = admin.getByRole("button", { name: "Änderungen anfordern …", exact: true });
          await secondary.waitFor();
          const approve = admin.getByRole("button", { name: "Version 5 freigeben", exact: true });
          await approve.waitFor();
          expect(await page.locator(".scene--review-admin").getByRole("button", { name: "Version 5 freigeben" }).count()).toBe(1);
          expect(await noOverflow(page)).toBe(0);
          await shot(page, `review-admin-${theme}-${width}`);
          await secondary.click();
          await page.getByRole("dialog").waitFor();
          // While the decision dialog is open the approval waits for it: approve is off, and not busy.
          expect(await approve.getAttribute("aria-busy")).toBeNull();
          expect(await approve.isDisabled()).toBe(true);
          await shot(page, `review-admin-decision-${theme}-${width}`);
          await page.keyboard.press("Escape");
          await page.getByRole("dialog").waitFor({ state: "detached" });
          await page.goto("https://cloud.example.test/?scene=review-error");
          await page.getByRole("button", { name: "Alles ansehen", exact: true }).click();
          const dialog = page.getByRole("dialog");
          const error = dialog.locator('.cloud-approval-details > [role="alert"]');
          await error.waitFor({ state: "attached" });
          const before = await dialog.boundingBox();
          const errorBefore = await error.boundingBox();
          await shot(page, `review-error-before-${theme}-${width}`);
          await dialog.getByRole("button", { name: "Zurückziehen", exact: true }).click();
          await error.getByText("Die Antwort konnte nicht gespeichert werden. Bitte erneut versuchen.", { exact: true }).waitFor();
          const after = await dialog.boundingBox();
          expect(Math.abs(after!.height - before!.height)).toBeLessThanOrEqual(1);
          expect(Math.abs((await error.boundingBox())!.height - errorBefore!.height)).toBeLessThanOrEqual(1);
          await shot(page, `review-error-after-${theme}-${width}`);
        } finally {
          await page.context().close();
        }
      }, 60_000);

  test("declining from the card never requires a proposal; remembering remains in its dialog", async () => {
    const page = await open("large", 390);
    let reads = 0;
    try {
      await page.route("**/api/approvals/*/content?*", (route) => {
        reads++;
        return route.fulfill({ status: 503 });
      });
      const frame = page.locator(".cloud-approval-frame");
      expect(await frame.locator("[data-approval-primary]").isDisabled()).toBe(true);
      await frame.getByRole("button", { name: "Nicht senden", exact: true }).click();
      expect(await page.getByRole("dialog").count()).toBe(0);
      expect(reads).toBe(0);
      expect(
        await page.evaluate(() => (window as unknown as { approvalSceneAnswers: { declined: number } }).approvalSceneAnswers.declined),
      ).toBe(1);
      await page.goto("https://cloud.example.test/?scene=states");
      await settled(page);
      const remembered = page.locator(".cloud-approval-frame").first();
      expect(await remembered.getByRole("checkbox").count()).toBe(0);
      await remembered.getByRole("button", { name: "Alles ansehen", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("checkbox", { name: "In diesem Chat nicht mehr fragen" }).check();
      await dialog.locator('.k2b-button[data-variant="ai"]').click();
      expect(
        await page.evaluate(() => (window as unknown as { approvalSceneAnswers: { remembered: number } }).approvalSceneAnswers.remembered),
      ).toBe(1);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  for (const theme of ["light", "dark"] as const)
    for (const width of [1440, 390])
      test(`the complete proposal loads only in details, recovers after a read failure, and then permits approval at ${width}px in ${theme}`, async () => {
        const page = await open("large", width, theme);
        let reads = 0;
        try {
          await page.route("**/api/approvals/*/content?*", (route) => {
            reads++;
            return reads === 1
              ? route.fulfill({ status: 503 })
              : route.fulfill({ json: { version: 1, blocks: [{ kind: "Text", text: "Wartungsfenster: Dienstag von 20 bis 21 Uhr." }] } });
          });
          const frame = page.locator(".cloud-approval-frame");
          expect(reads).toBe(0);
          expect(await frame.locator("[data-approval-primary]").isDisabled()).toBe(true);
          await frame.getByRole("button", { name: "Alles ansehen" }).click();
          const dialog = page.getByRole("dialog");
          await dialog.getByText("Der vollständige Vorschlag konnte nicht geladen werden.", { exact: false }).waitFor();
          expect(reads).toBe(1);
          await shot(page, `preview-failed-${theme}-${width}`);
          await dialog.getByRole("button", { name: "Noch einmal versuchen" }).click();
          await dialog.getByText("Wartungsfenster: Dienstag von 20 bis 21 Uhr.", { exact: true }).waitFor();
          expect(reads).toBe(2);
          expect(await dialog.locator('.k2b-button[data-variant="ai"]').isEnabled()).toBe(true);
          await shot(page, `preview-ready-${theme}-${width}`);
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "detached" });
          expect(await frame.locator("[data-approval-primary]").isEnabled()).toBe(true);
        } finally {
          await page.context().close();
        }
      }, 60_000);

  for (const width of [1440, 390])
    test(`Gustav's chart at ${width} px is an island with its own head: title, Copy and Maximize, no origin line`, async () => {
      const page = await open("gustav", width);
      try {
        expect(await noOverflow(page)).toBe(0);
        await page.locator('.cloud-blocks__cell[data-kind="Chart"] .k2b-dashboard-frame').first().waitFor();
        await settled(page);
        const look = await page.evaluate(() => {
          const frame = document.querySelector<HTMLElement>('.cloud-blocks__cell[data-kind="Chart"] .k2b-dashboard-frame');
          const head = frame?.querySelector(".k2b-chart-explorer__header");
          return {
            origin: document.querySelectorAll(".cloud-capability-view__head").length,
            title: head?.querySelector(".k2b-chart-explorer__title")?.textContent?.trim(),
            tools: [...(head?.querySelectorAll(".k2b-chart-explorer__actions button") ?? [])].map((button) =>
              button.getAttribute("aria-label"),
            ),
            buttons: [...(head?.querySelectorAll(".cloud-block-actions button") ?? [])].map((button) =>
              Math.round(button.getBoundingClientRect().height),
            ),
            island: frame ? getComputedStyle(frame).boxShadow !== "none" || getComputedStyle(frame).borderTopWidth !== "0px" : false,
          };
        });
        await shot(page, `06-gustav-diagramm-light-${width}`);
        expect(look.origin).toBe(0);
        expect(look.title).toBe("Gesamtsaldo");
        // Feinschliff v3: Copy as a picture and Maximize, 30 px, no view switcher of the explorer's own.
        expect(look.tools).toEqual(["Diagramm als Bild kopieren", "Maximieren"]);
        for (const height of look.buttons) expect(height).toBe(30);
        expect(look.island).toBe(true);
      } finally {
        await page.close();
      }
    });

  for (const width of [1440, 390])
    test(`Gustav's key figures at ${width} px stand in one framed strip under one head, his chart as an island`, async () => {
      const page = await open("konten", width);
      try {
        expect(await noOverflow(page)).toBe(0);
        await page.locator(".cb-stat").first().waitFor();
        await settled(page);
        const look = await page.evaluate(() => ({
          heads: document.querySelectorAll(".cloud-capability-view__head").length,
          figureActions: [...document.querySelectorAll(".cloud-block-figures .cloud-block-actions button")].map((button) =>
            button.getAttribute("aria-label"),
          ),
          stats: document.querySelectorAll('.cloud-blocks__cell[data-kind="Stats"]').length,
          negative: getComputedStyle(document.querySelectorAll(".cb-stat .v")[3]!).color,
          positive: getComputedStyle(document.querySelectorAll(".cb-stat .v")[0]!).color,
          strip: ((strip) => [getComputedStyle(strip).borderTopWidth, getComputedStyle(strip).borderTopLeftRadius])(
            document.querySelector(".cb-stats")!,
          ),
          cells: [...document.querySelectorAll(".cb-stat")].map((cell) => [
            cell.textContent?.replace(/\s+/g, " ").trim(),
            getComputedStyle(cell).boxShadow,
            getComputedStyle(cell).borderLeftWidth,
          ]),
          // Every key figure Gustav sends has its sign before its name, on a chip tinted in its colour (v24).
          signs: [...document.querySelectorAll(".cb-stat .l")].map((label) => {
            const sign = label.querySelector<HTMLElement>(":scope > .chip");
            if (!sign) return null;
            const box = sign.getBoundingClientRect();
            const words = label.lastChild!;
            const range = document.createRange();
            range.selectNodeContents(words);
            return {
              before: box.right <= range.getBoundingClientRect().left,
              fill: getComputedStyle(sign).backgroundColor,
              size: Math.round(box.height),
            };
          }),
        }));
        await shot(page, `06-gustav-konten-light-${width}`);
        // No origin lines; the figures keep Copy and Maximize at the end of their flat row.
        expect(look.heads).toBe(0);
        expect(look.figureActions).toEqual(["Kennzahlen kopieren", "Maximieren"]);
        expect(look.stats).toBe(1);
        expect(look.cells.map(([text]) => text)).toEqual([
          expect.stringContaining("2.481,20 €"),
          expect.stringContaining("12.050,00 €"),
          expect.stringContaining("640,00 €"),
          expect.stringContaining("−312,45 €"),
        ]);
        expect(look.signs).toHaveLength(4);
        for (const sign of look.signs) {
          expect(sign).toMatchObject({ before: true, size: 20 });
          expect(sign?.fill).not.toBe("rgba(0, 0, 0, 0)");
        }
        // A negative figure reads red, given as text with its minus sign.
        expect(look.negative).not.toBe(look.positive);
        // One framed strip (v24, which replaces the flat row of v12): a frame with the card's corners, a hairline between
        // the figures, no tile shadow.
        expect(look.strip).toEqual(["1px", "14px"]);
        expect(look.cells.map(([, , divider]) => divider)).toEqual(["0px", "1px", "1px", "1px"]);
        for (const [, shadow] of look.cells) expect(["none", "rgba(0, 0, 0, 0) 0px 0px 0px 0px"]).toContain(shadow ?? "");
      } finally {
        await page.close();
      }
    });

  for (const width of [1440, 390])
    test(`key figures Gustav drew as stat charts or as cards stand as one framed strip under his head at ${width} px`, async () => {
      const page = await open("kennzahlen", width);
      try {
        expect(await noOverflow(page)).toBe(0);
        await page.locator(".cb-stat").first().waitFor();
        await settled(page);
        const look = await page.evaluate(() => ({
          heads: document.querySelectorAll(".cloud-capability-view__head").length,
          rows: document.querySelectorAll('.cloud-blocks__cell[data-kind="Stats"]').length,
          charts: document.querySelectorAll('.cloud-blocks__cell[data-kind="Chart"]').length,
          cells: document.querySelectorAll(".cb-stat").length,
          signs: document.querySelectorAll(".cb-stat .l > .chip").length,
          neutral: document.querySelectorAll(".cb-stat .l > .chip .ti-hash").length,
        }));
        await shot(page, `78-kennzahlen-light-${width}`);
        expect(look.heads).toBe(0);
        // Both rows carry the sign before each name, the stat charts through their icon like the cards.
        // A figure that names no icon has the neutral sign: every key figure has one.
        expect(look).toMatchObject({ rows: 2, charts: 0, cells: 6, signs: 6, neutral: 1 });
      } finally {
        await page.close();
      }
    });

  // "Open large" shows the same view in the Lightbox from the data the chat holds; closing returns to the button.
  for (const [scene, content] of [
    ["gustav", ".k2b-chart svg path"],
    ["kennzahlen", ".cb-stat"],
  ] as const)
    test(`"Open large" shows the ${scene} view itself in the Lightbox, and closing gives the focus back`, async () => {
      const page = await open(scene, 1440);
      try {
        const opener = page.getByRole("button", { name: "Maximieren" }).first();
        await opener.click();
        const lightbox = page.locator(".k2-lightbox[open]");
        await lightbox.locator(`.k2-lightbox-view ${content}`).first().waitFor();
        await settled(page);
        expect(await lightbox.textContent()).not.toContain("nicht mehr verfügbar");
        if (scene === "gustav" && process.env.CAPBLOCKS_SHOTS)
          await page.screenshot({ path: resolve(process.env.CAPBLOCKS_SHOTS, "lightbox-diagramm-light-1440.png") });
        await page.keyboard.press("Escape");
        await lightbox.waitFor({ state: "detached" });
        expect(await opener.evaluate((button) => button === document.activeElement)).toBe(true);
      } finally {
        await page.close();
      }
    });

  // Feinschliff v3, section 5: each block's own head with Copy and Maximize, no origin line, and one Lightbox per answer.
  for (const width of [1440, 390])
    test(`every block of an answer has its head actions and no origin line, at ${width} px`, async () => {
      const page = await open("baustein", width);
      try {
        expect(await noOverflow(page)).toBe(0);
        await page.locator(".cloud-capability-view .k2b-dashboard-frame__content table").first().waitFor();
        await settled(page);
        const look = await page.evaluate(() => ({
          origin: document.querySelectorAll(".cloud-capability-view__head").length,
          amounts: [...document.querySelectorAll(".cloud-capability-view .k2b-dashboard-frame__content tbody tr")].map((row) =>
            (row.lastElementChild?.textContent ?? "").replace(/\s+/g, " ").replace("\u2212", "-").trim(),
          ),
          actions: [...document.querySelectorAll(".cloud-block-actions")].map((group) =>
            [...group.querySelectorAll("button")].map((button) => button.getAttribute("aria-label")),
          ),
        }));
        await shot(page, `5-baustein-light-${width}`);
        expect(look.origin).toBe(0);
        // The table keeps the money format its column declares.
        expect(look.amounts).toEqual(["-48,90 €", "-112,00 €", "450,00 €", "-386,40 €", "-29,50 €"]);
        expect(look.actions).toEqual([
          ["Kennzahlen kopieren", "Maximieren"],
          ["Tabelle kopieren", "Maximieren"],
          ["Diagramm als Bild kopieren", "Maximieren"],
        ]);
      } finally {
        await page.close();
      }
    });

  test("Copy puts the table on the clipboard, shows a check in place for 1.5 s and moves nothing", async () => {
    const page = await open("baustein", 1440);
    try {
      await useClipboard(page);
      await page.locator(".cloud-capability-view .k2b-dashboard-frame__content table").first().waitFor();
      await settled(page);
      const button = page.getByRole("button", { name: "Tabelle kopieren" });
      const frame = page.locator(".cloud-capability-view .k2b-dashboard-frame").first();
      const before = { button: await button.boundingBox(), frame: await frame.boundingBox() };
      await button.click();
      const copied = page.getByRole("button", { name: "Kopiert" });
      await copied.waitFor();
      expect(await copied.boundingBox()).toEqual(before.button);
      expect(await frame.boundingBox()).toEqual(before.frame);
      expect(await page.locator(".cloud-block-actions", { has: copied }).locator("[role=status]").textContent()).toBe("Kopiert");
      const text = await page.evaluate(() => navigator.clipboard.readText());
      expect(text.split("\n")[0]).toBe("Datum\tEmpfänger\tVerwendung\tBetrag");
      expect(text).toContain("Schraubenwelt\tBeschläge, 200 Stück");
      await page.getByRole("button", { name: "Tabelle kopieren" }).waitFor({ timeout: 3_000 });
    } finally {
      await page.close();
    }
  });

  test("a refused clipboard shows a toast with Try again, and trying again copies the table", async () => {
    const page = await open("baustein", 1440);
    try {
      await useClipboard(page);
      await page.locator(".cloud-capability-view .k2b-dashboard-frame__content table").first().waitFor();
      await settled(page);
      // The clipboard refuses the first write, as a browser does without permission, and takes the next one.
      await page.evaluate(() => {
        const clipboard = navigator.clipboard;
        const write = clipboard.write.bind(clipboard);
        const writeText = clipboard.writeText.bind(clipboard);
        let refuse = true;
        const once =
          <T>(real: (value: T) => Promise<void>) =>
          (value: T) => {
            if (!refuse) return real(value);
            refuse = false;
            return Promise.reject(new DOMException("Write permission denied.", "NotAllowedError"));
          };
        clipboard.write = once(write);
        clipboard.writeText = once(writeText);
      });
      const button = page.getByRole("button", { name: "Tabelle kopieren" });
      const before = await button.boundingBox();
      await button.click();
      const retry = page.getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor();
      expect(await page.getByText("Kopieren ging nicht.").count()).toBe(1);
      // A failure never shows the check: the button keeps its name and its place.
      expect(await page.getByRole("button", { name: "Kopiert" }).count()).toBe(0);
      expect(await button.boundingBox()).toEqual(before);
      await retry.click();
      await page.getByRole("button", { name: "Kopiert" }).waitFor();
      const text = await page.evaluate(() => navigator.clipboard.readText());
      expect(text.split("\n")[0]).toBe("Datum\tEmpfänger\tVerwendung\tBetrag");
      expect(text).toContain("Schraubenwelt\tBeschläge, 200 Stück");
    } finally {
      await page.close();
    }
  });

  test("Copy takes the whole table even while a search narrows what the reader sees", async () => {
    const page = await open("baustein", 1440);
    try {
      await useClipboard(page);
      await page.locator(".cloud-capability-view .k2b-dashboard-frame__content table").first().waitFor();
      await settled(page);
      const frame = page.locator(".cloud-capability-view .k2b-dashboard-frame").first();
      await frame.getByRole("searchbox").fill("Schrauben");
      await settled(page);
      await frame.getByRole("button", { name: "Tabelle kopieren" }).click();
      await page.getByRole("button", { name: "Kopiert" }).waitFor();
      const lines = (await page.evaluate(() => navigator.clipboard.readText())).split("\n");
      // The header and all five rows, not the one match: "Copied" never means a part.
      expect(lines).toHaveLength(6);
      expect(lines.join("\n")).toContain("Holzhandel Nord");
    } finally {
      await page.close();
    }
  });

  test("searching the table keeps its island's height", async () => {
    const page = await open("baustein", 1440);
    try {
      await page.locator(".cloud-capability-view .k2b-dashboard-frame__content table").first().waitFor();
      await settled(page);
      const frame = page.locator(".cloud-capability-view .k2b-dashboard-frame").first();
      const before = await frame.boundingBox();
      const foot = frame.locator(".k2b-dashboard-frame__footer");
      expect(await foot.textContent()).toBe("5 Zeilen");
      await frame.getByRole("searchbox").fill("Schrauben");
      await settled(page);
      expect(await frame.locator(".k2b-dashboard-frame__content tbody tr").count()).toBe(1);
      expect(await frame.boundingBox()).toEqual(before);
      // The foot names what the search finds, in the same line.
      expect(await foot.textContent()).toBe("1 Treffer");
      await frame.getByRole("searchbox").fill("Gibt es nicht");
      await settled(page);
      expect(await foot.textContent()).toBe("Keine Treffer für diese Suche");
      expect(await frame.boundingBox()).toEqual(before);
      await frame.getByRole("searchbox").fill("");
      await settled(page);
      expect(await foot.textContent()).toBe("5 Zeilen");
      expect(await frame.locator(".k2b-dashboard-frame__content tbody tr").count()).toBe(5);
      expect(await frame.boundingBox()).toEqual(before);
    } finally {
      await page.close();
    }
  });

  test("on a phone the table's search is a sign that opens over the title and keeps the head's height", async () => {
    const page = await open("baustein", 390);
    try {
      await page.locator(".cloud-capability-view .k2b-dashboard-frame__content table").first().waitFor();
      await settled(page);
      const frame = page.locator(".cloud-capability-view .k2b-dashboard-frame").first();
      const head = frame.locator(".k2b-dashboard-frame__header");
      const title = head.getByRole("heading", { name: "PayPal-Buchungen im November" });
      const before = { head: await head.boundingBox(), frame: await frame.boundingBox() };
      expect(await frame.getByRole("searchbox").isVisible()).toBe(false);
      const sign = frame.getByRole("button", { name: "Tabelle durchsuchen" });
      await sign.click();
      const search = frame.getByRole("searchbox");
      await search.waitFor();
      expect(await search.evaluate((input) => input === document.activeElement)).toBe(true);
      await search.fill("Schrauben");
      await settled(page);
      // The search lies over the title, which keeps its room and stays the island's heading: neither the head nor the
      // island moves.
      expect(await title.evaluate((node) => getComputedStyle(node.parentElement as Element).opacity)).toBe("0");
      expect(await head.boundingBox()).toEqual(before.head);
      expect(await frame.boundingBox()).toEqual(before.frame);
      const box = await search.boundingBox();
      expect(box && before.head && box.x >= before.head.x && box.x + box.width <= before.head.x + before.head.width).toBe(true);
      expect(await frame.locator(".k2b-dashboard-frame__footer").textContent()).toBe("1 Treffer");
      expect(await noOverflow(page)).toBe(0);
      await shot(page, "5-baustein-suche-light-390");
      // An emptied search closes again when it loses the focus.
      await search.fill("");
      await page.getByRole("button", { name: "Tabelle kopieren" }).focus();
      await settled(page);
      expect(await frame.getByRole("searchbox").isVisible()).toBe(false);
      expect(await title.evaluate((node) => getComputedStyle(node.parentElement as Element).opacity)).toBe("1");
      expect(await head.boundingBox()).toEqual(before.head);
    } finally {
      await page.close();
    }
  });

  test("the Lightbox steps through an answer's blocks in the order they stand, also when the first one arrives last", async () => {
    const page = await open("baustein&late", 1440);
    try {
      await page.locator(".cloud-capability-view .k2b-dashboard-frame__content table").first().waitFor();
      await page.locator(".cloud-block-figures").waitFor();
      await settled(page);
      await page.locator(".cloud-capability-view .k2b-dashboard-frame").first().getByRole("button", { name: "Maximieren" }).click();
      const lightbox = page.locator(".k2-lightbox[open]");
      await lightbox.locator(".k2-lightbox-name", { hasText: "PayPal-Buchungen im November" }).waitFor();
      // The film strip names the blocks as they stand: figures, table, chart; never in the order they arrived.
      const strip = await lightbox
        .locator("button[aria-label]")
        .evaluateAll((buttons) =>
          buttons.map((button) => button.getAttribute("aria-label") ?? "").filter((label) => /Kennzahlen|PayPal-/.test(label)),
        );
      expect(strip).toEqual(["Kennzahlen", "PayPal-Buchungen im November, aktuell", "PayPal-Umsatz"]);
      await lightbox.locator(".k2-lightbox-stage").focus();
      await page.waitForFunction(() => document.activeElement?.classList.contains("k2-lightbox-stage") === true);
      await page.keyboard.press("ArrowLeft");
      await lightbox.locator(".k2-lightbox-name", { hasText: "Kennzahlen" }).waitFor();
    } finally {
      await page.close();
    }
  });

  test("Maximize opens the Lightbox on that block with its name and origin and steps through the answer", async () => {
    const page = await open("baustein", 1440);
    try {
      await page.locator(".cloud-capability-view .k2b-dashboard-frame__content table").first().waitFor();
      await settled(page);
      const opener = page.locator(".cloud-capability-view .k2b-dashboard-frame").first().getByRole("button", { name: "Maximieren" });
      await opener.click();
      const lightbox = page.locator(".k2-lightbox[open]");
      await lightbox.locator(".k2-lightbox-view .k2b-dashboard-frame__content table").first().waitFor();
      const name = () => lightbox.locator(".k2-lightbox-name").textContent();
      // the origin is the hint of the name
      const origin = () => lightbox.locator(".k2-lightbox-name").getAttribute("title");
      expect(await name()).toContain("PayPal-Buchungen im November");
      expect(await origin()).toContain("Mail · Tabelle · Stand");
      // Only a picture needs the Lightbox at rest: under its blur a frame takes about two seconds in WebKit without a GPU.
      if (process.env.CAPBLOCKS_SHOTS) {
        await settled(page);
        await page.screenshot({ path: resolve(process.env.CAPBLOCKS_SHOTS, "5-lightbox-light-1440.png") });
      }
      // Typing in the table's search belongs to the field: the arrows move the caret, never to the next block.
      const search = lightbox.locator(".k2-lightbox-view").getByRole("searchbox");
      await search.fill("Holz");
      await search.press("ArrowRight");
      await search.press("ArrowLeft");
      expect(await name()).toContain("PayPal-Buchungen im November");
      // From the stage the arrows step through the blocks of this answer: figures, table, chart. WebKit delivers a key
      // to the page after `press` returns, so each step waits for the name it shows, and the keys wait for the focus.
      await lightbox.locator(".k2-lightbox-stage").focus();
      await page.waitForFunction(() => document.activeElement?.classList.contains("k2-lightbox-stage") === true);
      const shows = (text: string) => lightbox.locator(".k2-lightbox-name", { hasText: text }).waitFor();
      await page.keyboard.press("ArrowRight");
      await shows("PayPal-Umsatz");
      expect(await origin()).toContain("Gustav · Diagramm");
      await page.keyboard.press("ArrowLeft");
      await shows("PayPal-Buchungen im November");
      await page.keyboard.press("ArrowLeft");
      await shows("Kennzahlen");
    } finally {
      await page.close();
    }
  });

  test("Copy in the Lightbox answers in place, there are no tools, and Escape gives the focus back to Maximize", async () => {
    const page = await open("baustein", 1440);
    try {
      await page.locator(".cloud-capability-view .k2b-dashboard-frame__content table").first().waitFor();
      const opener = page.locator(".cloud-capability-view .k2b-dashboard-frame").first().getByRole("button", { name: "Maximieren" });
      await opener.click();
      const lightbox = page.locator(".k2-lightbox[open]");
      await lightbox.locator(".k2-lightbox-name", { hasText: "PayPal-Buchungen im November" }).waitFor();
      // As in the block's head: its sign turns into a check, its width stays.
      await useClipboard(page);
      const copy = lightbox.locator(".k2-lightbox-actions").getByRole("button", { name: "Kopieren" });
      await settled(page);
      const before = await copy.boundingBox();
      await copy.click();
      await copy.locator("i.ti-check").waitFor();
      expect(await copy.boundingBox()).toEqual(before);
      expect(await lightbox.locator(".k2-lightbox-view [role=status]").first().textContent()).toBe("Kopiert");
      // A block has no scale, so it has no tools.
      expect(await lightbox.locator(".k2-lightbox-tools").count()).toBe(0);
      await page.keyboard.press("Escape");
      await lightbox.waitFor({ state: "detached" });
      expect(await opener.evaluate((button) => button === document.activeElement)).toBe(true);
    } finally {
      await page.close();
    }
  });

  for (const width of [1440, 390])
    test(`Gustav's survey at ${width} px is a flat choice: no hull, flat cards, the chosen one tinted`, async () => {
      const page = await open("survey", width);
      try {
        expect(await noOverflow(page)).toBe(0);
        await page.getByRole("radio", { name: "Jana Berger" }).click();
        await settled(page);
        const look = await page.evaluate(() => {
          const root = document.querySelector<HTMLElement>(".cloud-blocks__choice")!;
          const options = [...root.querySelectorAll<HTMLElement>(".k2b-choice-list__option")];
          const style = getComputedStyle(root);
          return {
            hull: [style.borderTopWidth, style.backgroundColor],
            ai: root.getAttribute("data-k2b-primary"),
            edges: options.map((option) =>
              [getComputedStyle(option).borderTopWidth, getComputedStyle(option).boxShadow, getComputedStyle(option).outlineWidth].join(
                "|",
              ),
            ),
            chosen: options.map((option) => getComputedStyle(option).backgroundColor),
            state: root.querySelector(".cloud-blocks__choice-state")?.textContent,
            answer: root.querySelector(".cloud-blocks__choice-foot .k2b-button")?.getAttribute("data-variant"),
          };
        });
        await shot(page, `07-auswahl-light-${width}`);
        expect(look.hull).toEqual(["0px", "rgba(0, 0, 0, 0)"]);
        // Main #3681: 1 px at rest, the chosen Jana Berger has 2 px inside; no outer border.
        // Only the shared, fully transparent 3 px focus-ring layer may follow the inset edge.
        for (const [index, edge] of look.edges.entries())
          expect(edge).toMatch(
            new RegExp(
              String.raw`^0px\|(?:color|rgba?)\([^)]*\) 0px 0px 0px ${index === 0 ? 2 : 1}px inset(?:, rgba\(0, 0, 0, 0\) 0px 0px 0px 3px)?\|`,
            ),
          );
        expect(look.ai).toBe("ai");
        expect(look.chosen[0]).not.toBe(look.chosen[1]);
        expect(look.state).toBe("1 gewählt");
        expect(look.answer).toBe("secondary");
      } finally {
        await page.close();
      }
    });

  for (const width of [1440, 390])
    test(`the approval frame a Code version fills at ${width} px draws the same compact card from data`, async () => {
      const page = await open("frame", width);
      try {
        expect(await noOverflow(page)).toBe(0);
        const frames = page.locator(".cloud-approval-frame");
        expect(await frames.count()).toBe(5);
        const looks = await frames.evaluateAll((nodes) =>
          nodes.map((node) => ({
            height: node.getBoundingClientRect().height,
            // The space between the text and the highest button.
            space:
              Math.min(
                ...[...node.querySelectorAll(".k2b-notice-card__actions .k2b-button")].map((button) => button.getBoundingClientRect().top),
              ) - node.querySelector(".k2b-notice-card__description")!.getBoundingClientRect().bottom,
            // How far the lowest button stands above the card's end, and the lines of the tallest one.
            inset:
              node.getBoundingClientRect().bottom -
              Math.max(
                ...[...node.querySelectorAll(".k2b-notice-card__actions .k2b-button")].map(
                  (button) => button.getBoundingClientRect().bottom,
                ),
              ),
            stacked: new Set(
              [...node.querySelectorAll(".k2b-notice-card__actions .k2b-button")].map((button) =>
                Math.round(button.getBoundingClientRect().top),
              ),
            ).size,
            radius: getComputedStyle(node).borderTopLeftRadius,
            shadow: getComputedStyle(node).boxShadow,
            sentence: getComputedStyle(node.querySelector(".k2b-notice-card__title")!).fontSize,
            actions: node.querySelectorAll(".k2b-notice-card__actions .k2b-button").length,
            boxes: node.querySelectorAll(".k2b-chat-decision__details").length,
          })),
        );
        for (const look of looks) {
          expect(look).toMatchObject({ radius: "12px", shadow: "none", sentence: "14px", boxes: 0 });
          // On the phone the card is as high as its content: the actions stand right below the text and are never cut.
          if (width === 1440) expect(look.height).toBe(64);
          else {
            if (look.actions) expect(look.space).toBeCloseTo(12, 0);
            if (look.actions) expect(look.inset).toBeCloseTo(11, 0);
          }
          expect(look.actions).toBeLessThanOrEqual(2);
        }
        expect(await frames.first().getByRole("link", { name: "Alles ansehen" }).getAttribute("href")).toBe("/app/code/info");
        // The full facts and assurance are still available, behind the same details control.
        await frames.nth(2).getByRole("button", { name: "Alles ansehen" }).click();
        const details = page.getByRole("dialog");
        await details.waitFor();
        expect(await details.textContent()).toContain("Cloud prüft Zugriffe und Auslöser, nicht das Verhalten.");
        expect(await details.textContent()).toContain("Keine Beispiele: Niemand hat ausprobiert, was sie tut");
        expect(await details.getByRole("button", { name: "Erst Beispiele ausprobieren" }).count()).toBe(1);
        await page.keyboard.press("Escape");
        await details.waitFor({ state: "detached" });
        await shot(page, `40-freigabe-rahmen-light-${width}`);
      } finally {
        await page.context().close();
      }
    }, 60_000);

  for (const width of [1440, 390])
    test(`every state at ${width} px keeps its tinted ground and head, and says its state`, async () => {
      const page = await open("states", width);
      try {
        expect(await noOverflow(page)).toBe(0);
        const cards = await page.locator(".cloud-approval-frame").evaluateAll((nodes) =>
          nodes.map((node) => ({
            ground: getComputedStyle(node).backgroundColor,
            sentence: node.querySelector(".k2b-notice-card__title")?.textContent,
            status: node.getAttribute("data-outcome-tone"),
            icons: node.querySelectorAll(".k2b-notice-card__icon").length,
          })),
        );
        expect(cards.map((card) => card.status)).toEqual([null, "running", "done", "off", "expired", "error", "warning"]);
        expect(new Set(cards.map((card) => card.ground)).size).toBe(1);
        expect(cards.every((card) => card.sentence && card.icons === 1)).toBe(true);
        await shot(page, `08-zustaende-alle-light-${width}`);
      } finally {
        await page.context().close();
      }
    }, 60_000);

  for (const theme of ["light", "dark"] as const)
    for (const width of [1440, 390])
      test(`a mail draft at ${width} px in ${theme} turns into its approval in place`, async () => {
        const page = await open("mail", width, theme);
        try {
          const card = page.locator(".cloud-approval-frame").first();
          expect(await card.getAttribute("data-mode")).toBe("edit");
          expect(await card.locator("textarea").count()).toBe(0);
          await shot(page, `05-mail-entwurf-${theme}-${width}`);
          await card.getByRole("button", { name: "Alles ansehen" }).click();
          const dialog = page.getByRole("dialog");
          await dialog.locator("textarea").waitFor();
          expect(await dialog.locator("textarea").evaluate((field) => (field as HTMLTextAreaElement).readOnly)).toBe(false);
          await shot(page, `mail-edit-details-${theme}-${width}`);
          await dialog.getByRole("button", { name: /An Lea Berg senden/ }).click();
          await page.waitForFunction(() => document.querySelector(".cloud-approval-frame")?.getAttribute("data-mode") === "approve");
          await settled(page);
          expect(await card.locator("textarea").count()).toBe(0);
          expect(await dialog.locator("textarea").evaluate((field) => (field as HTMLTextAreaElement).readOnly)).toBe(true);
          expect(await noOverflow(page)).toBe(0);
          await shot(page, `06-mail-freigabe-${theme}-${width}`);
        } finally {
          await page.context().close();
        }
      }, 60_000);

  for (const theme of ["light", "dark"] as const)
    for (const width of [1440, 390])
      test(`drafts of three apps at ${width} px in ${theme} share one form with labels above the fields`, async () => {
        const page = await open("drafts", width, theme);
        try {
          const labels: boolean[] = [];
          let draftNumber = 0;
          for (const card of await page.locator(".cloud-approval-frame").all()) {
            await card.getByRole("button", { name: "Alles ansehen" }).click();
            const dialog = page.getByRole("dialog");
            await dialog.locator(".cloud-blocks__field").first().waitFor();
            await shot(page, `draft-${++draftNumber}-details-${theme}-${width}`);
            await settled(page);
            labels.push(
              ...(await dialog.locator(".cloud-blocks__field").evaluateAll((fields) =>
                fields.map((field) => {
                  const label = field.querySelector("label")?.getBoundingClientRect();
                  const input = field.querySelector("input, textarea")?.getBoundingClientRect();
                  return label && input ? label.bottom <= input.top + 1 : false;
                }),
              )),
            );
            await page.keyboard.press("Escape");
            await dialog.waitFor({ state: "detached" });
          }
          expect(labels.length).toBe(7);
          expect(labels.every(Boolean)).toBe(true);
          expect(await noOverflow(page)).toBe(0);
          await shot(page, `21-entwuerfe-${theme}-${width}`);
        } finally {
          await page.context().close();
        }
      }, 60_000);

  for (const [width, theme] of [
    [1440, "light"],
    [390, "light"],
    [1440, "dark"],
    [390, "dark"],
  ] as const)
    test(`one approval looks the same in the chat, a flat panel and the approvals page (${width} px, ${theme})`, async () => {
      const page = await open("everywhere", width, theme);
      try {
        const looks = await page.locator(".cloud-approval-frame").evaluateAll((nodes) =>
          nodes.map((node) => {
            const css = getComputedStyle(node);
            const approve = node.querySelector<HTMLElement>("[data-approval-primary]");
            return [
              css.backgroundColor,
              css.borderRadius,
              css.paddingTop,
              css.boxShadow,
              approve ? getComputedStyle(approve).backgroundColor : "",
            ].join(" ");
          }),
        );
        expect(looks.length).toBe(3);
        expect(new Set(looks).size).toBe(1);
        // every place heads the card with the kind and the app, and says when the request expires at its end
        const heads = await page.locator(".cloud-approval-frame .k2b-notice-card__eyebrow").allTextContents();
        expect(heads.length).toBe(3);
        for (const head of heads) expect(head).toMatch(/^Freigabe · \S.*Läuft ab in 9 Min\.$/);
        expect(await noOverflow(page)).toBe(0);
        await shot(page, `24-freigabe-ueberall-${theme}-${width}`);
      } finally {
        await page.context().close();
      }
    }, 60_000);
});
