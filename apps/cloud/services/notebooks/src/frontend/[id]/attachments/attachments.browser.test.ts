import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { iconFontFile, iconSheet } from "../../../../../../../../packages/ui/test/icon-font";
import { NOTES_NOW, notesContext, sampleNotes } from "../notes/notes-list.fixture";

// The attachments page in a real browser: a row opens the preview, its menu deletes after asking (and names the notes
// that still show the file), the search writes the address, and the phone shows the worst case without sideways
// scrolling. The test stands in for the server and the attachments API.
const ui = resolve(import.meta.dir, "../../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_NOTEBOOKS_ATTACHMENTS_SHOTS;
const PATH = "/app/notebooks/Lager1/attachments";

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "attachments.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-attachments-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Attachments harness build failed");
  return build.outputs[0]!.text();
};

const buildCss = async (entry: string): Promise<string> => {
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", `${resolve(import.meta.dir, "../../../../../../../../packages/cloud")}/`))
  ).default;
  const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}`);
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
beforeAll(async () => {
  harness = await buildHarness();
  // the sidebar body is still v1 (k2b-ui gap: Nav tree), so the page loads Cloud's and the app's stylesheets beside v2
  const [globalCss, appCss] = await Promise.all([
    buildCss(resolve(import.meta.dir, "../../../../../../../../packages/cloud/src/styles/global.css")),
    buildCss(resolve(import.meta.dir, "../../../styles/app.css")),
  ]);
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = ["@layer properties, theme, base, components, utilities;", globalCss, appCss, v2Css].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type View = { width: number; height: number; touch: boolean };
const wide: View = { width: 1440, height: 900, touch: false };
const phone: View = { width: 390, height: 844, touch: true };

const page = (sample: string, permission: string) =>
  `<!doctype html><html lang="de" class="light" data-sample="${sample}" data-permission="${permission}"><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/tabler-icons.css">` +
  `<style>${css}</style><style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
  `<body class="k2b-ui"><main class="k2-ui" data-k2-host-navigation id="root"></main><script src="/harness.js"></script></body></html>`;

const open = async (view: View, address: string, options: { sample?: string; permission?: "read" | "write" } = {}) => {
  const context: BrowserContext = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  const pages: string[] = [];
  const deleted: string[] = [];
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === PATH) {
      pages.push(url.search);
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: page(options.sample ?? "normal", options.permission ?? "write"),
      });
    }
    const usage = url.pathname.match(/^\/api\/notebooks\/Lager1\/attachments\/(\w+)\/usage$/);
    if (usage) return route.fulfill({ json: usage[1] === "Att001" ? { count: 2, trashed: 1 } : { count: 0, trashed: 0 } });
    const one = url.pathname.match(/^\/api\/notebooks\/Lager1\/attachments\/(\w+)$/);
    if (one && route.request().method() === "DELETE") {
      deleted.push(one[1]!);
      return route.fulfill({ json: { success: true } });
    }
    // after a delete the sidebar reads the notebook's snapshot again: the server counts one file fewer
    if (url.pathname === "/api/notebooks/Lager1/workspace-state") {
      const ctx = notesContext(sampleNotes());
      const { notebook, favoriteNoteIds, tags, pageTemplates } = ctx;
      return route.fulfill({ json: { notebook, favoriteNoteIds, tags, pageTemplates, attachmentCount: 14 - deleted.length } });
    }
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: iconSheet() });
    if (url.pathname.startsWith("/icon-font/")) return route.fulfill({ path: iconFontFile(url.pathname) });
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await tab.goto(`${origin}${address}`);
  // time from the start of the navigation until the list stands, measured in the page
  const ready = await tab.evaluate(
    () =>
      new Promise<number>((done) => {
        const check = () =>
          document.querySelector('.nb-files, [data-k2-part="Empty"]') ? done(performance.now()) : requestAnimationFrame(check);
        check();
      }),
  );
  await tab.evaluate(() => document.fonts.ready);
  await settled(tab);
  return { context, tab, errors, pages, deleted, ready };
};

const names = (tab: Page) => tab.locator(".nb-filename").allTextContents();
const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `notebooks-attachments-v2-${name}.png`) });
};
const expectOutlineClean = async (tab: Page) => {
  await tab.mouse.move(0, 0);
  const outline = await describeV2Page(tab, "#root");
  expect(outline.includes("Problems (") ? outline : "").toBe("");
};

describe("the attachments page on v2", () => {
  for (const view of [wide, phone])
    test(`${view.width}: a delete confirmation after the usage request owns Escape and returns focus`, async () => {
      const { context, tab, errors, deleted } = await open(view, PATH);
      try {
        const trigger = tab.getByRole("button", { name: "Aktionen für Lageplan_Halle_2.pdf" });
        await trigger.click();
        await tab.getByRole("menuitem", { name: "Anhang löschen" }).waitFor();
        await tab.evaluate(() => {
          const focus = HTMLElement.prototype.focus;
          HTMLElement.prototype.focus = function (...args) {
            if (this.closest('[role="alertdialog"]')) return;
            focus.apply(this, args);
          };
        });
        await tab.getByRole("menuitem", { name: "Anhang löschen" }).click();
        await tab
          .getByRole("alertdialog")
          .getByText(/2 Notizen/)
          .waitFor();
        expect(await trigger.getAttribute("aria-expanded")).toBe("false");
        await tab.keyboard.press("Escape");
        await tab.getByRole("alertdialog").waitFor({ state: "detached" });
        await tab.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Aktionen für Lageplan_Halle_2.pdf");
        expect(deleted).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("delete: the row's menu asks first, names the notes that show the file, and the row leaves", async () => {
    const { context, tab, errors, deleted } = await open(wide, PATH);
    try {
      expect(await names(tab)).toHaveLength(14);
      await expectOutlineClean(tab);
      await shoot(tab, "light-1440");
      const status = tab.locator('[data-k2-part="StatusRow"]');
      const before = await status.textContent();
      await tab.getByRole("button", { name: "Aktionen für Lageplan_Halle_2.pdf" }).click();
      await tab.getByRole("menuitem", { name: "Anhang löschen" }).click();
      const question = tab.getByRole("alertdialog");
      await question.getByText(/wird in 2 Notizen, davon 1 im Papierkorb, verwendet/).waitFor();
      await question.getByRole("button", { name: "Löschen" }).click();
      await tab.waitForFunction(() => document.querySelectorAll(".nb-file").length === 13);
      expect(deleted).toEqual(["Att001"]);
      expect(await names(tab)).not.toContain("Lageplan_Halle_2.pdf");
      // the status line and the sidebar follow at once: one file and its bytes fewer, and the badge
      await tab.waitForFunction(() => document.querySelector('[data-k2-part="StatusRow"]')?.textContent?.startsWith("13 Anhänge"));
      expect(await status.textContent()).not.toBe(before);
      await tab
        .getByRole("link", { name: /Anhänge/ })
        .getByText("13")
        .waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("search: Enter writes the address and the list shows the matches", async () => {
    const { context, tab, errors, pages } = await open(wide, PATH);
    try {
      const search = tab.getByRole("searchbox", { name: "Anhänge durchsuchen" });
      await search.fill("tourenplan.");
      await search.press("Enter");
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("search") === "tourenplan.");
      await tab.waitForFunction(() => document.querySelectorAll(".nb-file").length === 1);
      expect(await names(tab)).toEqual(["Tourenplan.csv"]);
      expect(pages.at(-1)).toBe("?search=tourenplan.");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an empty list that cannot be read again says so and offers a retry, not that there are none yet", async () => {
    const { context, tab, errors } = await open(wide, PATH, { sample: "empty" });
    try {
      const none = tab.getByText("Lege Dateien in einer Notiz ab oder tippe dort /file.");
      const failed = tab.locator('[data-k2-part="Pane"] [data-k2-part="Failed"]');
      const retry = failed.getByRole("button", { name: "Erneut versuchen", exact: true });
      await none.waitFor();
      let requests = 0;
      const { userId, permission, dateConfig, presentationMode } = notesContext(sampleNotes());
      const plan = {
        id: "Att001",
        kind: "file",
        filename: "Lageplan_Halle_2.pdf",
        notebookId: "Lager1",
        mimeType: "application/pdf",
        sizeBytes: 482_311,
        createdBy: null,
        createdAt: NOTES_NOW,
        source: null,
      };
      // two failures, then the list with a file that came meanwhile
      await tab.route(`${origin}${PATH}`, (route) => {
        if (route.request().headers()["x-notebook-listing"] !== "1") return route.fallback();
        requests++;
        if (requests < 3) return route.fulfill({ status: 503 });
        return route.fulfill({
          json: {
            userId,
            permission,
            dateConfig,
            presentationMode,
            notebookId: "Lager1",
            title: "Anhänge",
            listing: {
              kind: "attachments",
              attachments: [plan],
              total: 1,
              figures: { days: [1], count: 1, bytes: plan.sizeBytes, added: 1 },
              search: "",
              page: 1,
              baseHref: PATH,
              graphBack: PATH,
              now: NOTES_NOW,
            },
          },
        });
      });
      await tab.locator(`.k2-ws-side a[href="${PATH}"]`).click();
      await failed.waitFor();
      expect(await failed.locator(".k2-state-text").textContent()).toBe("Die Anhänge konnten nicht geladen werden. Erneut versuchen");
      await none.waitFor({ state: "detached" });
      // the search and the kinds stay where they are; a second failure keeps the retry
      await tab.getByRole("searchbox", { name: "Anhänge durchsuchen" }).waitFor();
      const again = tab.waitForResponse((response) => response.status() === 503);
      await retry.click();
      await again;
      await retry.waitFor();
      await retry.click();
      await tab.locator(".nb-filename").getByText("Lageplan_Halle_2.pdf").waitFor();
      await failed.waitFor({ state: "detached" });
      expect(requests).toBe(3);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("file type, lazy images and links to the source note", async () => {
    const { context, tab, errors } = await open(wide, PATH);
    try {
      expect(await tab.locator(".nb-file-meta a").getAttribute("href")).toBe("/app/notebooks/Lager1/notes/N00000");
      expect(await tab.locator('.nb-thumb img[loading="lazy"]').count()).toBe(3);
      await tab.getByRole("link", { name: "PDF", exact: true }).click();
      await tab.waitForURL("**/attachments?type=pdf");
      await tab.locator(".nb-file").first().waitFor();
      expect(await names(tab)).toHaveLength(4);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("open on phone: the worst case stays within the phone's width and every row keeps its menu", async () => {
    const { context, tab, errors } = await open(phone, PATH, { sample: "worst" });
    try {
      await expectOutlineClean(tab);
      await shoot(tab, "worst-light-390");
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(await tab.getByRole("button", { name: /^Aktionen für / }).count()).toBe(19);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});

// break-ui: every sample at the phone's and a wide width keeps the v2 rules (lines, type, cuts with "…"), the page never
// scrolls sideways, and nothing throws: worst-case names, non-Latin names (Japanese, Chinese, Arabic, Vietnamese), no
// attachments and 1,200 of them (one page of 200).
describe("the attachments page under worst-case data", () => {
  for (const sample of ["normal", "worst", "intl", "empty", "huge"])
    for (const view of [phone, wide])
      test(`${sample} at ${view.width}: the v2 rules hold and the page fits its width`, async () => {
        const { context, tab, errors } = await open(view, PATH, { sample });
        try {
          // k2b-ui gap: Nav tree – the v1 sidebar body (its fade without "…", v1 type sizes) stands in the slot, so the
          // sidebar's inside is measured once v2 has the tree; the line it draws itself still counts.
          const { problems } = await measureV2Layout(tab, { root: "[data-k2-workspace]", skip: "[data-k2-canvas], .k2-ws-side" });
          expect(problems).toEqual([]);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
});

test("a search counts the remaining matches after a deletion", async () => {
  const { context, tab } = await open(wide, PATH + "?search=plan");
  try {
    const count = tab.locator('[data-k2-part="StatusRow"]');
    expect(await count.textContent()).toContain("4 Anhänge");
    await tab.getByRole("button", { name: "Aktionen für Lageplan_Halle_2.pdf" }).click();
    await tab.getByRole("menuitem", { name: "Anhang löschen" }).click();
    await tab.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
    await count.getByText("3 Anhänge", { exact: true }).waitFor();
  } finally {
    await context.close();
  }
}, 60_000);

test("removing the only file on the second page returns to the first page", async () => {
  const { context, tab } = await open(wide, PATH + "?page=2", { sample: "last" });
  try {
    const row = tab.locator(".nb-file");
    expect(await row.count()).toBe(1);
    await row.getByRole("button", { name: /Aktionen für/ }).click();
    await tab.getByRole("menuitem", { name: "Anhang löschen" }).click();
    await tab.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
    await tab.waitForURL(origin + PATH);
    await row.nth(199).waitFor();
    expect(await row.count()).toBe(200);
  } finally {
    await context.close();
  }
}, 60_000);

test("the files of a deleted note leave the list and come back with it, and a failed reading says so", async () => {
  const { context, tab, errors } = await open(wide, PATH);
  try {
    const { userId, permission, dateConfig, presentationMode } = notesContext(sampleNotes());
    const file = (id: string, filename: string) => ({
      id,
      kind: "file",
      filename,
      notebookId: "Lager1",
      mimeType: "application/pdf",
      sizeBytes: 1024,
      createdBy: null,
      createdAt: NOTES_NOW,
      source: null,
    });
    const plan = file("Att001", "Lageplan_Halle_2.pdf");
    const note = file("Att007", "Lieferschein_Brandt_4471.pdf");
    let attachments: (typeof plan)[] | null = null;
    await tab.route(`${origin}${PATH}`, (route) => {
      if (route.request().headers()["x-notebook-listing"] !== "1") return route.fallback();
      if (!attachments) return route.fulfill({ status: 503 });
      const figures = {
        days: [attachments.length],
        count: attachments.length,
        bytes: attachments.length * 1024,
        added: attachments.length,
      };
      const listing = {
        attachments,
        total: attachments.length,
        figures,
        search: "",
        page: 1,
        baseHref: PATH,
        graphBack: PATH,
        now: NOTES_NOW,
      };
      return route.fulfill({
        json: {
          userId,
          permission,
          dateConfig,
          presentationMode,
          notebookId: "Lager1",
          title: "Anhänge",
          listing: { kind: "attachments", ...listing },
        },
      });
    });
    const announce = (event: Record<string, unknown>) =>
      tab.evaluate(
        (event) =>
          window.dispatchEvent(
            new CustomEvent("notebooks.workspace.event", {
              detail: {
                cursor: null,
                cover: (pending: Promise<void>) => pending.catch(() => undefined),
                event: { v: 1, notebookId: "Lager1", ...event },
              },
            }),
          ),
        event,
      );
    const names = tab.locator(".nb-filename");
    const count = tab.locator('[data-k2-part="StatusRow"]');
    expect(await names.count()).toBe(14);

    await announce({ type: "note.deleted", noteId: "N00000" });
    const failed = tab.locator('[data-k2-part="Pane"] [data-k2-part="Failed"]');
    await failed.getByText("Die Anhänge konnten nicht geladen werden.").waitFor();
    expect(await names.count()).toBe(14);
    attachments = [note];
    await failed.getByRole("button").click();
    await count.getByText(/^1 Anhang/).waitFor();
    expect(await names.allTextContents()).toEqual(["Lieferschein_Brandt_4471.pdf"]);
    expect(await failed.count()).toBe(0);

    attachments = [plan, note];
    await announce({ type: "workspace.invalidated", reason: "bulk", scopes: ["tree", "tags", "references"] });
    await count.getByText(/^2 Anhänge/).waitFor();
    expect(await names.allTextContents()).toEqual(["Lageplan_Halle_2.pdf", "Lieferschein_Brandt_4471.pdf"]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
