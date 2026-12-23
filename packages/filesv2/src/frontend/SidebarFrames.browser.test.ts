import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { launchBrowser, settled } from "../../../ui/test/browser";
import { createFilesShell } from "./v2/files-shell.fixture";

// One sidebar on every page of Files (files-leicht v3): the same entries at the same place on "Zuletzt", the shares, the
// trash, a folder and Activity, on every frame while the person moves through folders, and with a file's details open.
// The folder view once had a sidebar of its own with a tree, so the places changed under the pointer with every click.
// With CLOUD_FILES_PAGES_SHOTS set to a folder, the pictures stay there.
const shots = process.env.CLOUD_FILES_PAGES_SHOTS;
const { default: FilesStart } = await import("./start/FilesStart.island");
const { default: FilesTrash } = await import("./trash/FilesTrash.island");
const { default: FilesShares } = await import("./shares/FilesShares.island");
const { default: Workspace } = await import("./Workspace.island");
const { startStates } = await import("./start/files-start.fixture");
const { sharesStates, trashStates } = await import("./v2/files-pages.fixture");
const { workspaceApi, workspaceStates } = await import("./v2/files-workspace.fixture");

let browser: Browser;
let shell: Awaited<ReturnType<typeof createFilesShell>>;
beforeAll(async () => {
  shell = await createFilesShell({
    harness: resolve(import.meta.dir, "SidebarFrames.browser-harness.tsx"),
    page: (state) => {
      if (state === "zuletzt") return { trail: "Zuletzt", content: () => createComponent(FilesStart, startStates.zuletzt!()) };
      if (state === "papierkorb") return { trail: "Papierkorb", content: () => createComponent(FilesTrash, trashStates.papierkorb!()) };
      if (state === "freigaben") return { trail: "Freigaben", content: () => createComponent(FilesShares, sharesStates.freigaben!()) };
      const page = workspaceStates[state]!();
      const trail = page.initial.directory?.path.split("/").at(-1) || (page.initial.directory ? "Werkstatt" : "Aktivität");
      return { trail, content: () => createComponent(Workspace, page) };
    },
    api: workspaceApi,
  });
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  shell?.close();
});

const nav = '[data-k2-part="Nav"]';
/** What the sidebar shows and where: its box, and each entry's words and place. The count of the shares belongs to the example data of a page. */
const sidebar = (page: Page) =>
  page.locator(nav).evaluate((element) => {
    const box = element.getBoundingClientRect();
    return {
      left: Math.round(box.left),
      width: Math.round(box.width),
      entries: [...element.querySelectorAll<HTMLAnchorElement>("a.k2-ni, .k2-ni a")].map((link) => {
        const place = link.getBoundingClientRect();
        return [link.textContent?.trim().replace(/\d+$/, ""), Math.round(place.left), Math.round(place.top)];
      }),
    };
  });
const mount = async (page: Page, state: string) => {
  await page.addScriptTag({ url: "https://files.test/harness/entry.js", type: "module" });
  await page.waitForFunction(() => typeof window.mountFilesWorkspace === "function");
  await page.evaluate((name) => {
    const workspace = document.querySelector<HTMLElement>("[data-k2-workspace]")!;
    window.mountFilesWorkspace(workspace.parentElement!, name);
  }, state);
  await settled(page);
};
const shoot = async (page: Page, name: string, width: number) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}-light-${width}.png`) });
};
const pages = [
  "zuletzt",
  "freigaben",
  "papierkorb",
  "ordner",
  "ordner-ablage",
  "ordner-detail",
  "ordner-leer",
  "aktivitaet",
  "aktivitaet-ablage",
];
const words = [
  "Zuletzt",
  "Favoriten",
  "Freigaben",
  "Aktivität",
  "Persönlich",
  "Werkstatt",
  "Büro",
  "Fotoarchiv",
  "Bad Oswald",
  "Küche Lindqvist",
  "Vorlagen",
  "Papierkorb",
];
/** The one place each page marks. */
const places: Record<string, string> = {
  zuletzt: "Zuletzt",
  freigaben: "Freigaben",
  papierkorb: "Papierkorb",
  ordner: "Küche Lindqvist",
  "ordner-detail": "Küche Lindqvist",
  "ordner-ablage": "Werkstatt",
  "ordner-leer": "Werkstatt",
  aktivitaet: "Aktivität",
  "aktivitaet-ablage": "Aktivität",
};

test("every page of Files shows the same sidebar at the same place, and marks where the person is", async () => {
  const seen: Record<string, Awaited<ReturnType<typeof sidebar>>> = {};
  for (const state of pages) {
    const { page, context, errors } = await shell.open(browser, state, 1440, 900);
    try {
      if (workspaceStates[state]) await mount(page, state);
      seen[state] = await sidebar(page);
      expect({ state, words: seen[state].entries.map(([label]) => label) }).toEqual({ state, words });
      expect({ state, tree: await page.locator('[role="tree"]').count() }).toEqual({ state, tree: 0 });
      const current = page.locator(`${nav} [aria-current="page"]`);
      expect({ state, current: await current.allTextContents() }).toEqual({ state, current: [expect.stringContaining(places[state]!)] });
      await shoot(page, state, 1440);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }
  for (const state of pages) expect({ state, ...seen[state] }).toEqual({ state, ...seen.zuletzt! });
}, 120_000);

test("moving through folders and opening a file keep the sidebar still on every frame", async () => {
  const { page, context, errors } = await shell.open(browser, "ordner-ablage", 1440, 900);
  try {
    await mount(page, "ordner-ablage");
    const before = await sidebar(page);
    await page.evaluate((selector) => {
      const frames: string[] = [];
      Object.assign(window, { sidebarFrames: frames });
      const tick = () => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        frames.push(box ? `${Math.round(box.left)}+${Math.round(box.width)}` : "gone");
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, nav);
    const at = (path: string) =>
      page.waitForFunction(
        (path) => (new URLSearchParams(location.search).get("path") ?? "") === path && !document.querySelector('[aria-busy="true"]'),
        path,
      );
    const row = (name: string) => page.locator(".filesv2-list__row", { hasText: name }).first();
    await row("Projekte").dblclick();
    await at("Projekte");
    await row("Küche Lindqvist").dblclick();
    await at("Projekte/Küche Lindqvist");
    await row("Ansicht Front Eiche.jpg").click();
    await page.locator(".k2-pane[data-detail] .filesv2-inspector-column").waitFor();
    await page.locator(nav).getByRole("link", { name: "Bad Oswald" }).click();
    await at("Projekte/Bad Oswald");
    await page.locator(nav).getByRole("link", { name: "Werkstatt" }).click();
    await at("");
    await settled(page);
    const frames = await page.evaluate(() => (window as unknown as { sidebarFrames: string[] }).sidebarFrames);
    expect(new Set(frames)).toEqual(new Set([`${before.left}+${before.width}`]));
    expect((await sidebar(page)).entries).toEqual(before.entries);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`the frame of a folder and of Activity keeps the v2 rules at ${width} px`, async () => {
    for (const state of ["ordner", "aktivitaet"]) {
      const { page, context, errors } = await shell.open(browser, state, width, height);
      try {
        await mount(page, state);
        await shoot(page, state, width);
        const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
        expect({ state, width, problems: layout.problems }).toEqual({ state, width, problems: [] });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        if (state === "aktivitaet") {
          // the name in the head, the days and the signs of the rows start on one edge
          const edges = await page.evaluate(() =>
            [".filesv2-history-search", ".filesv2-history-head__title", ".filesv2-history-day__title", ".k2-event .k2-row-lead"].flatMap(
              (selector) => {
                const box = [...document.querySelectorAll(selector)]
                  .map((element) => element.getBoundingClientRect())
                  .find((rect) => rect.width);
                return box ? [[selector, Math.round(box.left)] as const] : [];
              },
            ),
          );
          const left = Object.fromEntries(edges);
          const edge = width < 600 ? left[".filesv2-history-search"] : left[".filesv2-history-head__title"];
          expect(left[".filesv2-history-day__title"]).toBe(edge);
          expect(left[".k2-event .k2-row-lead"]).toBe(edge);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);
