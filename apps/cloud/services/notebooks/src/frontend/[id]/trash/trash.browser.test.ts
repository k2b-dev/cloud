import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, visibleCount } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { iconFontFile, iconSheet } from "../../../../../../../../packages/ui/test/icon-font";
import { notesContext, sampleNotes } from "../notes/notes-list.fixture";
import { trashedSample } from "./trash.fixture";

// The trash in a real browser: the list with its two actions, a note in it to read, and deleting a note in the tree
// with Undo. The test stands in for the server and its API.
const ui = resolve(import.meta.dir, "../../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_NOTEBOOKS_TRASH_SHOTS;
const PATH = "/app/notebooks/Lager1/trash";

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "trash.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-trash-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Trash harness build failed");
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

const open = async (view: View, options: { address?: string; sample?: string; rule?: "write" | "admin"; refuse?: boolean } = {}) => {
  const sample = options.sample ?? "normal";
  const context = await browser.newContext({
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
  // what the server holds
  let trash = trashedSample(sample);
  const all = sampleNotes();
  let tree = all;
  const calls: string[] = [];
  const pages: string[] = [];
  let refuse = options.refuse ?? false;
  await tab.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    if (url.pathname.startsWith("/app/notebooks/Lager1")) {
      pages.push(url.pathname);
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          `<!doctype html><html lang="de" class="light" data-sample="${sample}" data-rule="${options.rule ?? "write"}"><head><meta charset="utf-8">` +
          `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/tabler-icons.css">` +
          `<style>${css}</style><style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
          `<body class="k2b-ui"><main class="k2-ui" data-k2-host-navigation id="root"></main><script type="module" src="/harness.js"></script></body></html>`,
      });
    }
    const notes = () => trash.reduce((sum, entry) => sum + 1 + entry.subnotes, 0);
    const api = url.pathname.match(/^\/api\/notebooks\/Lager1\/(.*)$/)?.[1];
    if (api && method !== "GET") calls.push(`${method} ${api}`);
    if (api && method !== "GET" && refuse) return route.fulfill({ status: 500, json: { message: "Der Server antwortet nicht." } });
    const restored = api?.match(/^trash\/(\w+)\/restore$/)?.[1];
    if (restored) {
      const title = trash.find((entry) => entry.id === restored)?.title ?? all.find((note) => note.shortId === restored)?.title;
      tree = all;
      trash = trash.filter((entry) => entry.id !== restored);
      return route.fulfill({ json: { id: restored, title, notes: 1, movedToTop: restored === "T00002" } });
    }
    const gone = api?.match(/^trash\/(\w+)$/)?.[1];
    if (gone && method === "DELETE") {
      trash = trash.filter((entry) => entry.id !== gone);
      return route.fulfill({ json: { message: "gone" } });
    }
    const deleted = api?.match(/^notes\/(\w+)$/)?.[1];
    if (deleted && method === "DELETE") {
      tree = all.filter((note) => note.shortId !== deleted);
      return route.fulfill({ json: { message: "trashed", notes: 3 } });
    }
    if (api === "trash") {
      if (refuse) return route.fulfill({ status: 500, json: { message: "Der Server antwortet nicht." } });
      const page = Number(url.searchParams.get("page"));
      const perPage = Number(url.searchParams.get("per_page"));
      return route.fulfill({
        json: {
          data: trash.slice((page - 1) * perPage, page * perPage),
          notes: notes(),
          pagination: {
            page,
            per_page: perPage,
            total: trash.length,
            total_pages: Math.ceil(trash.length / perPage),
            has_next: page * perPage < trash.length,
          },
        },
      });
    }
    if (api === "workspace-state") {
      const { notebook, favoriteNoteIds, tags, pageTemplates, sidebarTree } = notesContext(tree);
      return route.fulfill({
        json: {
          notebook: { ...notebook, noteDeletePermission: options.rule ?? "write" },
          favoriteNoteIds,
          tags,
          pageTemplates,
          noteCount: sidebarTree.total,
          attachmentCount: 12,
          trashCount: notes() + (tree === all ? 0 : 3),
        },
      });
    }
    if (api === "tree/levels") return route.fulfill({ json: notesContext(tree).sidebarTree });
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: iconSheet() });
    if (url.pathname.startsWith("/icon-font/")) return route.fulfill({ path: iconFontFile(url.pathname) });
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await tab.goto(`${origin}${options.address ?? PATH}`);
  await tab
    .locator("#root .notebook-sidebar-frame, #root .k2-pane")
    .first()
    .waitFor({ state: "attached" })
    .catch((reason) => {
      throw new AggregateError([reason, ...errors], `The trash did not render: ${errors.join("; ")}`);
    });
  await tab.evaluate(() => document.fonts.ready);
  await settled(tab);
  return { context, tab, errors, calls, pages, refuse: (value: boolean) => (refuse = value) };
};

const list = (tab: Page) => tab.getByRole("list", { name: "Papierkorb" });
const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `notebooks-trash-${name}.png`) });
};

describe("the trash of a notebook", () => {
  for (const view of [wide, phone]) {
    test(`${view.width}: lists what was deleted, by whom, and until when`, async () => {
      for (const sample of ["normal", "worst", "empty"]) {
        const { context, tab, errors } = await open(view, { sample });
        try {
          if (sample === "empty") await tab.getByText("Der Papierkorb ist leer.").waitFor();
          else {
            const row = list(tab).getByRole("listitem").filter({ hasText: "Inventur" });
            const text = await row.innerText();
            expect(text).toContain("Gelöscht von Ada Renz, 20. Nov. 2026, 10:30");
            expect(text).toContain("endgültig weg am 20. Dez. 2026");
            expect(text).toContain("2 Unternotizen");
            // both facts stand whole in the row, also where the phone gives them a line each
            const cut = await row.locator(".k2-row-l2").evaluate((line) => {
              const end = line.getBoundingClientRect().right + 1;
              return [...line.querySelectorAll(".k2-text")].filter((fact) => fact.getBoundingClientRect().right > end).length;
            });
            expect(cut).toBe(0);
            // a deletion nobody is named for, of a note without a title
            expect(await list(tab).getByRole("listitem").filter({ hasText: "Ohne Titel" }).innerText()).toContain("Gelöscht 2. Nov. 2026");
          }
          await shoot(tab, `${sample}-${view.width}`);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
          await tab.mouse.move(0, 0);
          const outline = await describeV2Page(tab, "#root");
          expect(outline.includes("Problems (") ? outline : "").toBe("");
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    });

    test(`${view.width}: restores a note and says where it went, and deletes one for good after asking`, async () => {
      const { context, tab, errors, calls, refuse } = await open(view);
      try {
        refuse(true);
        await tab.getByRole("button", { name: "Inventur wiederherstellen" }).click();
        await tab.getByText("Der Server antwortet nicht.").waitFor();
        expect(await visibleCount(list(tab).getByRole("listitem"))).toBe(3);
        refuse(false);

        await tab.getByRole("button", { name: "Inventur wiederherstellen" }).click();
        await list(tab).getByRole("listitem").filter({ hasText: "Inventur" }).waitFor({ state: "detached" });
        await tab.getByRole("button", { name: "Messe Leipzig wiederherstellen" }).click();
        await tab.getByText(/„Messe Leipzig“.*obersten Ebene/).waitFor();
        calls.length = 0;

        const remove = tab.getByRole("button", { name: "Ohne Titel endgültig löschen" });
        await remove.click();
        const question = tab.getByRole("alertdialog");
        await question.getByText("Das lässt sich nicht rückgängig machen.").waitFor();
        await shoot(tab, `question-${view.width}`);
        await tab.keyboard.press("Escape");
        await question.waitFor({ state: "detached" });
        expect(calls).toEqual([]);

        await remove.click();
        await question.getByRole("button", { name: "Endgültig löschen" }).click();
        await tab.getByText("Der Papierkorb ist leer.").waitFor();
        expect(calls).toEqual(["DELETE trash/T00003"]);
        expect(errors.filter((error) => !error.includes("500"))).toEqual([]);
      } finally {
        await context.close();
      }
    });

    test(`${view.width}: a note in the trash can be read, and only its deletion as a whole comes back`, async () => {
      const { context, tab, errors, calls, pages } = await open(view, { address: "/app/notebooks/Lager1/notes/T00001" });
      try {
        await tab.getByText("Im Papierkorb", { exact: true }).waitFor();
        await tab.getByText("Zählteams, Zählzettel, Sperrlager.").waitFor();
        expect(await visibleCount(tab.locator('#root [contenteditable="true"], #root textarea'))).toBe(0);
        expect(await tab.getByRole("link", { name: "Halle 2" }).getAttribute("href")).toBe("/app/notebooks/Lager1/notes/T00101");
        await shoot(tab, `note-${view.width}`);
        const opened = tab.waitForRequest((request) => request.url().endsWith("/notes/T00001"));
        await tab.getByRole("button", { name: "Wiederherstellen", exact: true }).click();
        await opened;
        expect(calls).toEqual(["POST trash/T00001/restore"]);
        expect(pages.at(-1)).toBe("/app/notebooks/Lager1/notes/T00001");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
      const below = await open(view, { address: "/app/notebooks/Lager1/notes/T00101" });
      try {
        await below.tab.getByText(/Sie wurde mit „Inventur“ gelöscht/).waitFor();
        expect(await visibleCount(below.tab.getByRole("button", { name: "Wiederherstellen", exact: true }))).toBe(0);
        expect(await below.tab.getByRole("link", { name: "„Inventur“ öffnen" }).getAttribute("href")).toBe(
          "/app/notebooks/Lager1/notes/T00001",
        );
      } finally {
        await below.context.close();
      }
    });
  }

  test("a next page that failed says so below the loaded notes and loads again", async () => {
    const { context, tab, errors, refuse } = await open(wide, { sample: "paged", refuse: true });
    try {
      const rows = list(tab).locator("[data-virtual-key]");
      const again = list(tab).getByRole("button", { name: "Erneut versuchen" });
      await again.waitFor();
      expect(await visibleCount(rows)).toBe(2);
      // the end of the list says it, and no second message above it
      expect(await visibleCount(tab.getByRole("button", { name: "Erneut versuchen" }))).toBe(1);
      refuse(false);
      await again.click();
      await rows.nth(2).waitFor();
      // the loaded pages stay when one of their notes is restored
      await tab.getByRole("button", { name: "Inventur wiederherstellen" }).click();
      await rows.filter({ hasText: "Inventur" }).waitFor({ state: "detached" });
      await settled(tab);
      expect(await visibleCount(rows)).toBe(2);
      expect(errors.filter((error) => !error.includes("500"))).toEqual([]);
    } finally {
      await context.close();
    }
  });

  for (const view of [wide, phone]) {
    test(`${view.width}: a long trash loads the next pages on the way down and draws only the rows in view`, async () => {
      const { context, tab, errors } = await open(view, { sample: "long" });
      try {
        const rows = list(tab).locator("[data-virtual-key]");
        const last = rows.filter({ hasText: /Packliste 120\D/ });
        await rows.first().hover();
        for (let step = 0; step < 40 && !(await last.count()); step++) {
          await list(tab).evaluate((element) => {
            const scroller = element.closest(".k2-scroll")!;
            scroller.scrollTop = scroller.scrollHeight;
          });
          await settled(tab);
        }
        await last.waitFor();
        expect(await last.innerText()).toContain("endgültig weg am 20. Dez. 2026");
        expect(await rows.count()).toBeLessThan(60);
        await shoot(tab, `long-${view.width}`);
        await tab.getByRole("button", { name: "Packliste 120 endgültig löschen" }).click();
        await tab.getByRole("alertdialog").getByRole("button", { name: "Endgültig löschen" }).click();
        await last.waitFor({ state: "detached" });
        await rows.filter({ hasText: /Packliste 119\D/ }).waitFor();
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

  test("where only admins delete, editors read the trash and change nothing", async () => {
    const { context, tab } = await open(wide, { rule: "admin" });
    try {
      await tab.getByText("Wiederherstellen und Löschen ist in diesem Notizbuch Admins vorbehalten.").waitFor();
      expect(await visibleCount(list(tab).getByRole("listitem"))).toBe(3);
      expect(await visibleCount(tab.getByRole("button", { name: /wiederherstellen|endgültig löschen/ }))).toBe(0);
    } finally {
      await context.close();
    }
  });

  test("deleting a note in the tree needs no question, and Undo brings it back", async () => {
    const { context, tab, errors, calls } = await open(wide);
    try {
      await tab.getByRole("link", { name: "Papierkorb" }).waitFor();
      const listed = tab.getByRole("link", { name: "Alle Notizen" });
      const before = Number((await listed.innerText()).replace(/\D/g, ""));
      const counts = (notes: number) => listed.filter({ hasText: new RegExp(`\\D${notes}$`) }).waitFor();
      await tab.locator('[data-k2b-nav-tree-id="N00002"]').hover();
      await tab.getByRole("button", { name: "Aktionen für Onboarding Lager" }).click();
      await tab.getByRole("menuitem", { name: "Löschen", exact: true }).click();
      await tab.getByText("„Onboarding Lager“ und 2 Unternotizen liegen im Papierkorb.").waitFor();
      await tab.locator('[data-k2b-nav-tree-id="N00002"]').waitFor({ state: "detached" });
      await counts(before - 1);
      await settled(tab);
      await shoot(tab, "undo-1440");
      expect(calls).toEqual(["DELETE notes/N00002"]);
      await tab.getByRole("button", { name: "Rückgängig" }).click();
      await tab.getByText("„Onboarding Lager“ liegt wieder am alten Platz.").waitFor();
      await tab.locator('[data-k2b-nav-tree-id="N00002"]').waitFor();
      await counts(before);
      expect(calls).toEqual(["DELETE notes/N00002", "POST trash/N00002/restore"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
