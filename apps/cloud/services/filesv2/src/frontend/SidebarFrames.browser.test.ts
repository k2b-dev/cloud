import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { readWidthCookie } from "@k2b/ui/v2";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { launchBrowser, settled, storedCookie } from "../../../../../../packages/ui/test/browser";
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
const { FRAME_WIDTHS } = await import("./v2/FilesFrame");

let browser: Browser;
let shell: Awaited<ReturnType<typeof createFilesShell>>;
beforeAll(async () => {
  shell = await createFilesShell({
    harness: resolve(import.meta.dir, "SidebarFrames.browser-harness.tsx"),
    page: (state, cookie) => {
      const start = startStates[state];
      if (start) return { trail: state === "alle" ? "Favoriten" : "Zuletzt", content: () => createComponent(FilesStart, start()) };
      if (state === "papierkorb") return { trail: "Papierkorb", content: () => createComponent(FilesTrash, trashStates.papierkorb!()) };
      if (state === "freigaben") return { trail: "Freigaben", content: () => createComponent(FilesShares, sharesStates.freigaben!()) };
      const page = workspaceStates[state]!();
      const trail = page.initial.directory?.path.split("/").at(-1) || (page.initial.directory ? "Werkstatt" : "Aktivität");
      return { trail, content: () => createComponent(Workspace, { ...page, widths: readWidthCookie(cookie, FRAME_WIDTHS) }) };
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
  "alle",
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
  alle: "Favoriten",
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
    await page.locator("#filesv2-inspector").waitFor();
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

const railCookie = { cloud_workspace_filesv2: encodeURIComponent(JSON.stringify({ version: 2, sidebarCollapsed: true })) };
test("a sidebar narrowed to its signs stays narrow on every page, from the server's first picture on", async () => {
  const width = (page: Page) => page.locator(".k2-ws-side").evaluate((side) => Math.round(side.getBoundingClientRect().width));
  for (const state of ["zuletzt", "freigaben", "papierkorb", "ordner", "aktivitaet"]) {
    const { page, context, errors } = await shell.open(browser, state, 1440, 900, railCookie);
    try {
      expect({ state, server: await width(page) }).toEqual({ state, server: 56 });
      if (workspaceStates[state]) {
        await mount(page, state);
        expect({ state, live: await width(page) }).toEqual({ state, live: 56 });
      }
      if (state === "ordner") {
        // its edge opens it again, and the next page gets it so
        await page.locator(".k2-ws-side + .k2-seam > .k2-grip").press("Enter");
        await settled(page);
        expect(await width(page)).toBe(248);
        const kept = await storedCookie(page, "cloud_workspace_filesv2");
        expect(JSON.parse(decodeURIComponent(kept!.value))).toMatchObject({ sidebarCollapsed: false });
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }
}, 60_000);

test("the details stand at the width the person gave them: on the server's page, after a drag and each time they open", async () => {
  const cookie = { [`k2_widths_${FRAME_WIDTHS}`]: encodeURIComponent("[520]") };
  const { page, context, errors } = await shell.open(browser, "ordner-detail", 1440, 900, cookie);
  try {
    const details = page.locator(".k2-pane[data-detail]");
    const width = () => details.evaluate((pane) => Math.round(pane.getBoundingClientRect().width));
    // 520 px with the line beside it
    const given = await width();
    expect(given).toBeWithin(519, 521);
    await mount(page, "ordner-detail");
    expect(await width()).toBe(given);

    const edge = (await details.boundingBox())!;
    await page.mouse.move(edge.x, edge.y + edge.height / 2);
    await page.mouse.down();
    await page.mouse.move(edge.x - 64, edge.y + edge.height / 2, { steps: 6 });
    await page.mouse.up();
    await settled(page);
    const dragged = await width();
    expect(dragged).toBeGreaterThan(given + 40);
    const kept = await storedCookie(page, `k2_widths_${FRAME_WIDTHS}`);
    expect(readWidthCookie(`${kept!.name}=${kept!.value}`, FRAME_WIDTHS)?.[0]).toBeWithin(dragged, dragged + 2);

    await page.locator(".filesv2-inspector").getByRole("button", { name: "Schließen" }).click();
    await details.waitFor({ state: "detached" });
    await page.locator(".filesv2-list__row", { hasText: "Materialliste.xlsx" }).first().click();
    await details.waitFor();
    await settled(page);
    expect(await width()).toBe(dragged);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

/** The head of Activity: where its parts stand, and the middle of the words and signs of its first line. */
const activityHead = (page: Page) =>
  page.locator(".filesv2-history-head").evaluate((head) => {
    const box = (selector: string) => head.querySelector(selector)!.getBoundingClientRect();
    const shown = (element: Element) => element.getClientRects().length > 0;
    const middle = ({ top, height }: DOMRect) => Math.round(top + height / 2);
    /** The box of the words alone: a tab's own box also holds the line below them. */
    const words = (element: Element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect();
    };
    const scope = box(".filesv2-history-head__scope");
    const search = box(".filesv2-history-search");
    const title = head.querySelector(".filesv2-history-head__title")!;
    const signs = [...head.querySelectorAll("button")].filter(
      (button) => !button.closest(".filesv2-history-head__scope, .filesv2-history-search") && shown(button),
    );
    const named = shown(title);
    const centers = [
      ...[...head.querySelectorAll(".filesv2-history-head__scope .k2-tab"), title].filter(shown).map((element) => middle(words(element))),
      ...signs.map((sign) => middle(sign.getBoundingClientRect())),
    ];
    const left = (element: Element) => element.getBoundingClientRect().left;
    return {
      named,
      signs: signs.length,
      spread: Math.max(...centers) - Math.min(...centers),
      air: Math.round(search.top - scope.bottom),
      searchBelow: search.top >= scope.bottom,
      order: [
        ...(named ? [["name", left(title)] as const] : []),
        ["signs", Math.min(...signs.map(left))] as const,
        ["scope", scope.left] as const,
      ]
        .sort(([, a], [, b]) => a - b)
        .map(([part]) => part),
      line: Number.parseFloat(getComputedStyle(head).borderBottomWidth),
    };
  });

/** The sign or the person of every entry stands on the edge of its day's name. */
const expectOneEdge = async (page: Page) => {
  const offsets = await page.locator(".filesv2-history-list--feed").evaluate((list) => {
    const day = list.querySelector(".filesv2-history-day__title")!.getBoundingClientRect().left;
    return [...list.querySelectorAll(".filesv2-history-rows .k2-row")].map(
      (row) => row.firstElementChild!.getBoundingClientRect().left - day,
    );
  });
  expect(offsets.length).toBeGreaterThan(2);
  for (const offset of offsets) expect(Math.abs(offset)).toBeLessThanOrEqual(1);
};

test("the head of Activity is one line on the phone, with air above the search, no line under it and Neu at hand", async () => {
  const { page, context, errors } = await shell.open(browser, "aktivitaet", 390, 844);
  try {
    await mount(page, "aktivitaet");
    const head = await activityHead(page);
    expect(head).toMatchObject({ named: false, signs: 2, order: ["scope", "signs"], searchBelow: true, line: 0 });
    expect(head.spread).toBeLessThanOrEqual(1);
    expect(head.air).toBeGreaterThanOrEqual(12);
    await expectOneEdge(page);
    const create = page.locator(".k2-fab");
    expect(await create.innerText()).toContain("Neu");
    expect(await create.getAttribute("href")).toBe("/app/filesv2?base=home");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30_000);

test("beside an open side panel the name of Activity stays first, and the filter offers what the administration opened", async () => {
  const { page, context, errors } = await shell.open(browser, "aktivitaet-alle", 1440, 900);
  try {
    await mount(page, "aktivitaet-alle");
    const wide = await activityHead(page);
    expect(wide).toMatchObject({ named: true, order: ["name", "signs", "scope"], searchBelow: false, line: 1 });
    expect(wide.spread).toBeLessThanOrEqual(1);
    await expectOneEdge(page);
    await page.locator(".filesv2-history").evaluate((area) => {
      area.style.width = "640px";
    });
    await settled(page);
    const narrow = await activityHead(page);
    expect(narrow).toMatchObject({ named: true, order: ["name", "signs", "scope"], searchBelow: true, line: 1 });
    expect(narrow.spread).toBeLessThanOrEqual(1);

    await page.locator(".filesv2-history-head").getByRole("button", { name: "Filter" }).click();
    await page.getByRole("menuitemradio", { name: "Von der Administration geöffnet" }).click();
    await page.waitForURL((url) => url.searchParams.get("what") === "admin.read");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30_000);

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`Activity names a whole storage by its label, never by the account's identifier, at ${width} px`, async () => {
    const { page, context, errors } = await shell.open(browser, "aktivitaet-verwaltung", width, height);
    try {
      const said = async () => {
        const text = (await page.locator(".filesv2-history").innerText()).replace(/\s+/g, " ");
        return {
          // three looks into it one after another are one line with their number
          foreign: [...(text.match(/Felix Thal hat eine Ablage als Administration geöffnet(?: 3)?/g) ?? [])],
          own: text.includes("Jonas Kern hat die Ablage Persönlich als Administration geöffnet"),
          group: text.includes("Felix Thal hat die Ablage Einkauf als Administration geöffnet"),
          setUp: text.includes("Sami Yilmaz hat eine Ablage eingerichtet"),
          identifiers: text.match(/xk7qp|mso4z/g),
        };
      };
      const expected = {
        foreign: ["Felix Thal hat eine Ablage als Administration geöffnet 3"],
        own: true,
        group: true,
        setUp: true,
        identifiers: null,
      };
      expect(await said()).toEqual(expected);
      await mount(page, "aktivitaet-verwaltung");
      await shoot(page, "aktivitaet-verwaltung", width);
      expect(await said()).toEqual(expected);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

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
