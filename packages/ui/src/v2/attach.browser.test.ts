// Contract test for a Workspace the server rendered without an island: `attachWorkspaces` brings its drawer, the
// collapse of its sidebar, the toaster, `Dialog.confirm`, its grips (their place and their columns) and the folds of
// its Nav alive, and nothing moves when it attaches. Runs in Chromium and in WebKit.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { transform } from "../../../ssr/src/transform";
import { transparentIslands } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled, storedCookie } from "../../test/browser";
import { resolveSolidDev } from "../../test/solid-test-plugin";
import type {} from "../../test/v2-behavior/frame.entry";
import type {} from "../../test/v2-behavior/frame-live.entry";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import { measureV2Layout } from "./testing";

let browser: Browser;
let bundle: string;
let live: string;
let markup: string;
let rail: string;
let islandSplit: Split;
const css = `${transparentIslands(readFileSync(resolve(import.meta.dir, "v2.css"), "utf8"))}\n[hidden]{display:none}`;
beforeAll(async () => {
  [bundle, live, markup, rail, split, islandSplit] = await Promise.all([
    demoBundle("frame"),
    demoBundle("frame-live"),
    serverMarkup("frame"),
    serverMarkup("frame-rail"),
    splitBuild("frame", "attach-live.tsx"),
    splitBuild("frame-live", "attach.tsx"),
  ]);
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(split.directory, { recursive: true, force: true });
  rmSync(islandSplit.directory, { recursive: true, force: true });
});

/**
 * A demo entry as a page loads it: modules, with the one that holds `marker` (the live parts, or for an island what
 * brings its frame to life) in a chunk of its own, which a test can hold back.
 */
type Split = { directory: string; entry: string; liveChunk: string };
let split: Split;
const splitBuild = async (demo: string, marker: string): Promise<Split> => {
  const directory = mkdtempSync(join(tmpdir(), "k2-v2-frame-split-"));
  const entry = resolve(import.meta.dir, `../../test/v2-behavior/${demo}.entry.tsx`);
  const result = await Bun.build({
    entrypoints: [entry],
    outdir: directory,
    target: "browser",
    conditions: ["browser"],
    splitting: true,
    metafile: true,
    naming: { entry: "[name].js", chunk: "chunk-[hash].js" },
    plugins: [
      {
        name: "frame-split-solid",
        setup(build) {
          resolveSolidDev(build);
          build.onLoad({ filter: /\.tsx$/ }, async ({ path }) => ({
            contents: await transform(await Bun.file(path).text(), path, "dom"),
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!result.success || !result.metafile) throw new AggregateError(result.logs, "split frame build failed");
  const liveChunk = Object.entries(result.metafile.outputs).find(([, output]) =>
    Object.keys(output.inputs).some((input) => input.endsWith(`/${marker}`)),
  )?.[0];
  if (!liveChunk) throw new Error(`${marker} has no chunk of its own`);
  return { directory, entry: `${demo}.entry.js`, liveChunk: basename(liveChunk) };
};

/** The server's page with the split frame entry from https://k2.test/; `live` answers the live parts' chunk. */
const withSplitPage = async (
  live: (fulfil: () => Promise<void>, abort: () => Promise<void>) => Promise<void>,
  run: (page: Page) => Promise<void>,
  body = markup,
) => {
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    await page.route("https://k2.test/**", async (route) => {
      const name = new URL(route.request().url()).pathname.slice(1);
      const file = () => route.fulfill({ contentType: "text/javascript", body: readFileSync(join(split.directory, name), "utf8") });
      if (name === "")
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body>${body}<script type="module" src="/${split.entry}"></script></body></html>`,
        });
      if (name === split.liveChunk) return live(file, () => route.abort());
      return file();
    });
    await page.goto("https://k2.test/");
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The grip on the sidebar's seam. */
const SEAM = ".k2-ws-side + .k2-seam > .k2-grip";

/** The boxes of every part of the page, to compare before and after the frame attached (without its live parts). */
const boxes = (page: Page) =>
  page.$$eval("[data-k2-part]", (parts) =>
    parts
      .filter((part) => !part.closest("[data-k2-ws-live]"))
      .map((part) => {
        const box = part.getBoundingClientRect();
        return `${part.getAttribute("data-k2-part")} ${[box.x, box.y, box.width, box.height].map(Math.round).join(",")}`;
      }),
  );

const withPage = async (width: number, run: (page: Page) => Promise<void>, prepare?: (page: Page) => Promise<void>, body = markup) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  await prepare?.(page);
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`,
    );
    await settled(page);
    const before = await boxes(page);
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    expect(await boxes(page)).toEqual(before);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The frame whose sidebar narrows to its rail. */
const withRail = (width: number, run: (page: Page) => Promise<void>, prepare?: (page: Page) => Promise<void>, body = rail) =>
  withPage(width, run, prepare, body);

/**
 * A column of `px` beside the page (the panel) in a desktop window: the server's frame, which stands fixed over the whole
 * window, gets the room a narrower window gave it before the phone reached to 1024 px.
 */
const beside = (px: number) => `<style>body > .k2-ui { right: ${px}px !important }</style>`;

test("the server's markup is the frame: no toaster, dialog or drawer until the page attaches it", () => {
  expect(markup).toContain("data-k2-workspace ");
  expect(markup).not.toContain("data-k2-toaster");
  expect(markup).not.toContain('data-slot="drawer-trigger"');
});

test("in a narrow window the drawer holds the sidebar's own nodes and gives them back", async () => {
  await withPage(900, async (page) => {
    const toggle = page.locator(".k2-ws-toggle");
    await toggle.waitFor({ state: "visible" });
    // the sidebar is a drawer: its seam is gone with its column
    await page.locator(SEAM).waitFor({ state: "hidden" });
    await toggle.click();
    const drawer = page.locator(".k2-drawer");
    await drawer.waitFor();
    expect(await drawer.locator('[data-k2-part="Nav"]').count()).toBe(1);
    expect(await page.locator('.k2-ws-side [data-k2-part="Nav"]').count()).toBe(0);
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    expect(await page.locator('.k2-ws-side [data-k2-part="Nav"]').count()).toBe(1);
    await page.waitForFunction(() => document.activeElement?.classList.contains("k2-ws-toggle") === true);
    // picking an entry closes the drawer
    await toggle.click();
    await drawer.getByRole("link", { name: "Eingang" }).click();
    await drawer.waitFor({ state: "detached" });
  });
});

test("no button puts the sidebar away: its seam is a separator that says how, and the phone has no seam", async () => {
  await withRail(1024, async (page) => {
    const seam = page.getByRole("separator", { name: "Seitenleiste – ziehen oder Eingabe für die Symbolleiste" });
    await seam.waitFor({ state: "attached" });
    expect(await seam.getAttribute("tabindex")).toBe("0");
    expect(await page.locator(".k2-ws-collapse, .k2-nav-away").count()).toBe(0);
    expect(await page.locator('.k2-nav-title [aria-label*="Seitenleiste"]').count()).toBe(0);
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
  await withPage(390, async (page) => {
    await page.locator('[data-k2-part="Nav"]').first().waitFor({ state: "attached" });
    await page.locator(SEAM).waitFor({ state: "hidden" });
    await page.locator(".k2-ws-toggle").waitFor({ state: "visible" });
  });
});

/** Drags the sidebar's seam from the middle of its grip by `dx` px, in steps, and lets go. */
const drag = async (page: Page, dx: number) => {
  await settled(page);
  const box = await page.locator(SEAM).boundingBox();
  if (!box) throw new Error("no seam of the sidebar");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForFunction((selector) => document.querySelector(selector)?.hasAttribute("data-dragging") === true, SEAM);
  await page.mouse.move(x + dx, y, { steps: 6 });
  await page.mouse.up();
};

test("dragged narrow, the sidebar snaps to its rail; dragged out again, it opens at least at its minimum", async () => {
  await withRail(1440, async (page) => {
    const workspace = page.locator(".k2-ws");
    // narrower than the minimum but not past its half: the sidebar stays at its minimum
    await drag(page, -70);
    await becomes(page, ".k2-ws-side", 200);
    expect(await workspace.getAttribute("data-collapsed")).toBeNull();
    // past half the minimum (200 - 160 = 40 < 100): its rail
    await drag(page, -160);
    await becomes(page, ".k2-ws-side", 56);
    expect(await workspace.getAttribute("data-collapsed")).toBe("");
    await settled(page);
    // the rail stands, and its seam is its edge, where it says how to open it
    const seen = await page.evaluate((selector) => {
      const grip = document.querySelector(selector)!;
      const side = document.querySelector(".k2-ws-side")!.getBoundingClientRect();
      return {
        edge: Math.round(grip.parentElement!.getBoundingClientRect().left - side.right),
        label: grip.getAttribute("aria-label"),
        title: grip.getAttribute("title"),
        now: grip.getAttribute("aria-valuenow"),
        least: grip.getAttribute("aria-valuemin"),
        text: grip.getAttribute("aria-valuetext"),
      };
    }, SEAM);
    expect(seen).toEqual({
      edge: 0,
      label: "Seitenleiste – ziehen oder Eingabe zum Ausklappen",
      title: "Seitenleiste – ziehen oder Eingabe zum Ausklappen",
      now: "56",
      least: "56",
      text: "Nur Symbole",
    });
    expect((await measureV2Layout(page)).problems).toEqual([]);
    // dragged out, but not past half the minimum: still the rail
    await drag(page, 30);
    expect(await workspace.getAttribute("data-collapsed")).toBe("");
    // dragged out past it: open, at its minimum
    await drag(page, 140);
    await becomes(page, ".k2-ws-side", 200);
    expect(await page.locator(SEAM).getAttribute("aria-label")).toBe("Seitenleiste – ziehen oder Eingabe für die Symbolleiste");
    expect(await page.evaluate(() => window.__collapsed)).toEqual([true, false]);
  });
});

test("Escape during a drag that shut the sidebar opens it again as it was", async () => {
  await withRail(1440, async (page) => {
    const box = await page.locator(SEAM).boundingBox();
    if (!box) throw new Error("no seam of the sidebar");
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.waitForFunction((selector) => document.querySelector(selector)?.hasAttribute("data-dragging") === true, SEAM);
    await page.mouse.move(box.x - 200, y, { steps: 6 });
    await becomes(page, ".k2-ws-side", 56);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await becomes(page, ".k2-ws-side", 248);
    expect(await page.evaluate(() => window.__collapsed)).toEqual([true, false]);
  });
});

test("the keys on the seam: Enter shuts and opens, the arrow past the minimum shuts, the other arrow opens, the width stays", async () => {
  await withRail(1440, async (page) => {
    const seam = page.locator(SEAM);
    await seam.focus();
    await page.keyboard.press("ArrowRight");
    await becomes(page, ".k2-ws-side", 256);
    await page.keyboard.press("Enter");
    await becomes(page, ".k2-ws-side", 56);
    // the focus stays on the seam, the one way back
    expect(await page.evaluate((selector) => document.activeElement === document.querySelector(selector), SEAM)).toBe(true);
    // shut, the arrow towards the sidebar does nothing; Enter opens it as wide as it was
    await page.keyboard.press("ArrowLeft");
    expect(await page.locator(".k2-ws").getAttribute("data-collapsed")).toBe("");
    await page.keyboard.press("Enter");
    await becomes(page, ".k2-ws-side", 256);
    // at its minimum the next arrow shuts it, the other arrow opens it again
    await page.keyboard.press("Home");
    await becomes(page, ".k2-ws-side", 200);
    await page.keyboard.press("ArrowLeft");
    await becomes(page, ".k2-ws-side", 56);
    await page.keyboard.press("ArrowRight");
    await becomes(page, ".k2-ws-side", 200);
    expect(await page.evaluate(() => window.__collapsed)).toEqual([true, false, true, false]);
  });
});

test("Mod+Alt+S narrows and opens the sidebar; a focus that the rail still shows stays, one it does not goes to the seam", async () => {
  await withRail(1440, async (page) => {
    const seamHas = () => page.evaluate((selector) => document.activeElement === document.querySelector(selector), SEAM);
    const entry = page.getByRole("link", { name: "Eingang" });
    await entry.focus();
    await page.keyboard.press("Control+Alt+KeyS");
    await becomes(page, ".k2-ws-side", 56);
    expect(await entry.evaluate((element) => element === document.activeElement)).toBe(true);
    await page.keyboard.press("Control+Alt+KeyS");
    await becomes(page, ".k2-ws-side", 248);
    // a fold of the open sidebar is a symbol with a menu in the rail
    await page.getByRole("button", { name: "Archiv" }).first().focus();
    await page.keyboard.press("Control+Alt+KeyS");
    await becomes(page, ".k2-ws-side", 56);
    expect(await seamHas()).toBe(true);
    expect(await page.evaluate(() => window.__collapsed)).toEqual([true, false, true]);
  });
});

// A command of the page (`toggleSidebar`), one test per case: each opens its own pages, and together they took the
// whole 5 s of one test under load (#6034).
test("a command of the page narrows and opens the sidebar as its seam does, and does nothing once detached", async () => {
  await withRail(1440, async (page) => {
    expect(await page.evaluate(() => window.__toggleSidebar())).toBe(true);
    await becomes(page, ".k2-ws-side", 56);
    // the seam of the server's markup comes alive with the change and says it
    await page.waitForFunction(
      (selector) => document.querySelector(selector)?.getAttribute("aria-label") === "Seitenleiste – ziehen oder Eingabe zum Ausklappen",
      SEAM,
    );
    expect(await page.evaluate(() => window.__toggleSidebar())).toBe(true);
    await becomes(page, ".k2-ws-side", 248);
    expect(await page.evaluate(() => window.__collapsed)).toEqual([true, false]);
    await page.evaluate(() => window.__detach());
    expect(await page.evaluate(() => window.__toggleSidebar())).toBe(false);
    expect(await page.evaluate(() => window.__collapsed)).toEqual([true, false]);
  });
});

for (const [width, room] of [
  [1440, 0],
  [1024, 124],
] as const)
  test(`at ${width} px${room ? ` with ${room} px beside the page` : ""} a sidebar without a rail has nothing to hide for a command of the page`, async () => {
    // as a column (1440) and as a drawer (the page as wide as a window of 900 px)
    await withPage(
      width,
      async (page) => {
        expect(await page.evaluate(() => window.__toggleSidebar())).toBe(false);
        expect(await page.evaluate(() => window.__collapsed)).toEqual([]);
      },
      undefined,
      markup + beside(room),
    );
  });

test("where the columns leave it no more room, the rail stays and a command of the page moves nothing", async () => {
  // a desktop window, the page as wide as a window of 900 px
  await withRail(
    1024,
    async (page) => {
      await becomes(page, ".k2-ws-side", 56);
      await page.locator(SEAM).waitFor({ state: "hidden" });
      await page.locator(".k2-ws-toggle").waitFor({ state: "hidden" });
      expect(await page.evaluate(() => window.__toggleSidebar())).toBe(false);
    },
    undefined,
    rail + beside(124),
  );
});

test("on the phone the sidebar is a sheet of the menu button, and a command of the page has nothing to narrow", async () => {
  await withRail(390, async (page) => {
    expect(await page.evaluate(() => window.__toggleSidebar())).toBe(false);
    await page.locator(".k2-ws-toggle").click();
    const sheet = page.locator('.k2-drawer[data-presentation="sheet"]');
    await sheet.waitFor();
    expect(await sheet.locator('[data-k2-part="Nav"]').count()).toBe(1);
    expect(await page.evaluate(() => window.__toggleSidebar())).toBe(false);
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    expect(await page.evaluate(() => window.__collapsed)).toEqual([]);
  });
});

test("a fold of the server's Nav opens and closes", async () => {
  await withPage(1440, async (page) => {
    const fold = page.getByRole("button", { name: "Archiv" });
    expect(await fold.getAttribute("aria-expanded")).toBe("false");
    await page.getByRole("link", { name: "2025" }).waitFor({ state: "hidden" });
    await fold.click();
    expect(await fold.getAttribute("aria-expanded")).toBe("true");
    await page.getByRole("link", { name: "2025" }).waitFor();
  });
});

test("useToast and Dialog.confirm answer from the attached workspace", async () => {
  await withPage(1440, async (page) => {
    await page.evaluate(() => window.__toast("Gespeichert"));
    await page.locator('[data-k2-toaster] [data-slot="toast"]').getByText("Gespeichert").waitFor();
    const answer = page.evaluate(() => window.__confirm());
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "Verwerfen" }).click();
    expect(await answer).toBe(true);
  });
});

test("the grip of a line stands in the middle of the line in sight", async () => {
  await withPage(1440, async (page) => {
    await page.waitForFunction(() =>
      [...document.querySelectorAll<HTMLElement>("[data-k2-grip]")].every((grip) => grip.style.getPropertyValue("--k2-grip-top") !== ""),
    );
  });
});

/** The rendered width of `selector`, whole px. */
const widthOf = (page: Page, selector: string) => page.$eval(selector, (element) => Math.round(element.getBoundingClientRect().width));
/** Waits until `selector` is `px` wide. */
const becomes = (page: Page, selector: string, px: number) =>
  page.waitForFunction(({ selector, px }) => Math.round(document.querySelector(selector)?.getBoundingClientRect().width ?? -1) === px, {
    selector,
    px,
  });

// Guard for a focusable control without behaviour (#4217) on the server's markup: its grips move their columns as an
// island's do, once @ui-sdk/core is there.
test("a grip of the server's markup moves its column by keys and by pointer, and says its values once it has the focus", async () => {
  await withPage(1440, async (page) => {
    const side = page.locator(".k2-ws-side + .k2-seam > .k2-grip");
    const list = page.locator('.k2-grip[aria-label="Liste"]');
    const column = page.locator('.k2-cgrip[aria-label="Artikel"]');
    expect(await side.getAttribute("aria-valuemax")).toBeNull();
    await side.focus();
    await page.waitForFunction(() => document.querySelector(".k2-ws-side + .k2-seam > .k2-grip")?.hasAttribute("aria-valuemax"));
    // the most leaves the list 300 and the reader 400 (the room of 950 px the server wrote, with the lines)
    expect(await page.$eval("[data-k2-workspace]", (element) => element.getAttribute("data-k2-room"))).toBe("950");
    const most = await page.$eval("[data-k2-workspace]", (element) => element.clientWidth - 950 + 248);
    expect(await side.getAttribute("aria-valuemax")).toBe(String(most));
    await page.keyboard.press("ArrowRight");
    await becomes(page, ".k2-ws-side", 256);
    // the grip says the width once it has measured it
    await page.waitForFunction(() => document.querySelector(".k2-ws-side + .k2-seam > .k2-grip")?.getAttribute("aria-valuenow") === "256");
    // a double click puts it back to its default (Enter shuts the sidebar, below)
    await side.dblclick();
    await becomes(page, ".k2-ws-side", 248);
    // a drag of the list's grip: the list grows the way the pointer goes
    const before = await widthOf(page, 'section[aria-label="Liste"]');
    const box = await list.boundingBox();
    if (!box) throw new Error("no grip of the list");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    await becomes(page, 'section[aria-label="Liste"]', before + 40);
    // a column of the table, by its grip in the next column's head
    const head = ".k2-table th:nth-child(1)";
    const first = await widthOf(page, head);
    await column.focus();
    await page.keyboard.press("Shift+ArrowRight");
    await becomes(page, head, first + 64);
  });
});

test("a toast dismissed before the live parts load stays gone and never runs Undo", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await withSplitPage(
      async (fulfil) => {
        await held;
        await fulfil();
      },
      async (page) => {
        await page.evaluate(() => {
          const id = window.__frameToast("Karte entfernt", {
            undo: () => {
              throw new Error("dismiss ran Undo");
            },
          });
          window.__frameToast.dismiss(id);
          window.__frameToast("Bericht gespeichert");
        });
        expect(await page.locator(".k2-toast").count()).toBe(0);
        release();
        await page.locator(".k2-toast", { hasText: "Bericht gespeichert" }).waitFor();
        await settled(page);
        expect(await page.locator(".k2-toast", { hasText: "Karte entfernt" }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "Rückgängig" }).count()).toBe(0);
      },
    );
  } finally {
    release();
  }
});

test("a key on a grip before the live parts are there moves the column once they are", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await withSplitPage(
    async (fulfil) => {
      await held;
      await fulfil();
    },
    async (page) => {
      await page.setViewportSize({ width: 1440, height: 800 });
      const grip = page.locator(SEAM);
      await grip.focus();
      const ignored = await grip.evaluate((element) => {
        const key = (init: KeyboardEventInit, prevent = false) => {
          const event = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true, ...init });
          if (prevent) event.preventDefault();
          return element.dispatchEvent(event);
        };
        return [key({ isComposing: true }), key({ keyCode: 229 }), key({ ctrlKey: true }), key({}, true)];
      });
      await page.keyboard.press("ArrowRight");
      const before = await widthOf(page, ".k2-ws-side");
      release();
      expect(ignored).toEqual([true, true, true, false]);
      expect(before).toBe(248);
      await becomes(page, ".k2-ws-side", 256);
      // once, not again a frame later
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(await widthOf(page, ".k2-ws-side")).toBe(256);
    },
  );
});

test("of two presses on a grip before the live parts are there, only the one that still holds moves the column", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await withSplitPage(
    async (fulfil) => {
      await held;
      await fulfil();
    },
    async (page) => {
      await page.setViewportSize({ width: 1440, height: 800 });
      await settled(page);
      const box = await page.locator(".k2-ws-side + .k2-seam > .k2-grip").boundingBox();
      if (!box) throw new Error("no grip of the sidebar");
      const y = box.y + box.height / 2;
      const left = box.x + 1;
      const right = box.x + box.width - 1;
      // a press let go at the grip's left edge, then a press that holds at its right edge
      await page.mouse.move(left, y);
      await page.mouse.down();
      await page.mouse.up();
      await page.mouse.move(right, y);
      await page.mouse.down();
      release();
      await page.waitForFunction(() => document.querySelector(".k2-grip[data-dragging]") !== null);
      await page.mouse.move(right + 40, y, { steps: 4 });
      await page.mouse.up();
      // the drag counts from where the press that held began: 40 px, not from the press let go
      await becomes(page, ".k2-ws-side", 288);
    },
  );
});

test("a live part that fails to load says so with Retry, and Retry loads it and does what was asked", async () => {
  let tries = 0;
  await withSplitPage(
    (fulfil, abort) => (++tries === 1 ? abort() : fulfil()),
    async (page) => {
      await page.evaluate(() => window.__toast("Gespeichert"));
      const failure = page.getByRole("alert").filter({ hasText: "Dieser Teil der Seite konnte nicht geladen werden." });
      await failure.waitFor();
      await failure.getByRole("button", { name: "Erneut versuchen" }).click();
      await page.locator('[data-k2-toaster] [data-slot="toast"]').getByText("Gespeichert").waitFor();
      expect(await failure.count()).toBe(0);
      // the drawer loads from the chunk that is there now
      await page.locator(".k2-ws-toggle").click();
      await page.locator(".k2-drawer").waitFor();
      expect(tries).toBe(2);
    },
  );
});

test("a question still waiting for the live parts when the workspace goes is answered no, without an error", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await withSplitPage(
    async (fulfil) => {
      await held;
      await fulfil();
    },
    async (page) => {
      await page.evaluate(() => {
        Reflect.set(window, "__answer", window.__confirm());
      });
      await page.evaluate(() => window.__detach());
      release();
      expect(await page.evaluate(() => Reflect.get(window, "__answer"))).toBe(false);
      await page.waitForTimeout(100); // settled: the late chunk runs after the answer; an error from it would show here
      expect(await page.locator(".k2-dialog").count()).toBe(0);
    },
  );
});

test("the sidebar in the open drawer stays reactive, and a sidebar that goes and comes back has a working drawer", async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: live });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    const drawer = page.locator(".k2-drawer");
    const more = drawer.getByRole("navigation", { name: "Mehr" });
    await page.locator(".k2-ws-toggle").click();
    await more.waitFor();
    // what the Workspace stops rendering leaves the open drawer, and what it renders again comes into it
    await page.evaluate(() => window.__more(false));
    await more.waitFor({ state: "detached" });
    await page.evaluate(() => window.__more(true));
    await more.waitFor();
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    expect(await page.locator(".k2-ws-side nav").count()).toBe(2);
    // the whole sidebar goes while the drawer is open: the drawer closes with it
    await page.locator(".k2-ws-toggle").click();
    await more.waitFor();
    await page.evaluate(() => window.__sidebar(false));
    await drawer.waitFor({ state: "detached" });
    expect(await page.locator("nav").count()).toBe(0);
    // and when it comes back, its new button opens a drawer with it
    await page.evaluate(() => window.__sidebar(true));
    await page.locator(".k2-ws-toggle").click();
    await drawer.getByRole("navigation", { name: "Auftrag" }).waitFor();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

test("Mod+Alt+S is no shortcut while typing: not in a field, not with AltGr, not while composing", async () => {
  await withRail(1440, async (page) => {
    await page.getByRole("textbox", { name: "Notiz" }).focus();
    await page.keyboard.press("Control+Alt+KeyS");
    await page.evaluate(() => {
      const press = (init: KeyboardEventInit) =>
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { code: "KeyS", ctrlKey: true, altKey: true, bubbles: true, cancelable: true, ...init }),
        );
      // AltGr+S writes "ś" on a Polish keyboard; a composition is text on its way
      press({ key: "ś", modifierAltGraph: true });
      press({ key: "s", isComposing: true });
    });
    expect(await page.evaluate(() => window.__collapsed)).toEqual([]);
    expect(await page.locator(".k2-ws").getAttribute("data-collapsed")).toBeNull();
    // outside a field, the keys still work
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await page.keyboard.press("Control+Alt+KeyS");
    expect(await page.evaluate(() => window.__collapsed)).toEqual([true]);
  });
});

test("two uses waiting on one failed load share one notice, and Retry loads once and runs both", async () => {
  let tries = 0;
  await withSplitPage(
    (fulfil, abort) => (++tries === 1 ? abort() : fulfil()),
    async (page) => {
      await page.evaluate(() => {
        Reflect.set(window, "__answer", window.__confirm());
        window.__toast("Gespeichert");
      });
      const failure = page.getByRole("alert").filter({ hasText: "Dieser Teil der Seite konnte nicht geladen werden." });
      await failure.waitFor();
      expect(await failure.count()).toBe(1);
      await failure.getByRole("button", { name: "Erneut versuchen" }).click();
      // both run: the toast shows and the question opens, and it answers
      await page.locator('[data-k2-toaster] [data-slot="toast"]').getByText("Gespeichert").waitFor();
      const dialog = page.getByRole("alertdialog");
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Verwerfen" }).click();
      expect(await page.evaluate(() => Reflect.get(window, "__answer"))).toBe(true);
      expect(tries).toBe(2);
    },
  );
});

test("when Retry fails too, the notice offers to reload the page and to close it, which answers waiting questions no", async () => {
  let tries = 0;
  await withSplitPage(
    async (_fulfil, abort) => {
      tries++;
      await abort();
    },
    async (page) => {
      await page.evaluate(() => {
        Reflect.set(window, "__answer", window.__confirm());
      });
      const failure = page.getByRole("alert").filter({ hasText: "Dieser Teil der Seite konnte nicht geladen werden." });
      await failure.getByRole("button", { name: "Erneut versuchen" }).click();
      await failure.getByRole("button", { name: "Seite neu laden" }).waitFor();
      await failure.getByRole("button", { name: "Schließen" }).click();
      await failure.waitFor({ state: "detached" });
      expect(await page.evaluate(() => Reflect.get(window, "__answer"))).toBe(false);
      expect(tries).toBe(2);
    },
  );
});

test("the notice stands above an open modal dialog and can be pressed there", async () => {
  let tries = 0;
  await withSplitPage(
    (fulfil, abort) => (++tries === 1 ? abort() : fulfil()),
    async (page) => {
      await page.evaluate(() => window.__openDialog());
      await page.getByRole("dialog", { name: "Auftrag" }).waitFor();
      await page.evaluate(() => window.__toast("Gespeichert"));
      const retry = page.getByRole("alert").getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor();
      // the notice is a lasting layer once the registry has loaded
      await page.locator("[data-k2-ws-failed] [data-lasting]").waitFor({ state: "attached" });
      // what a press there would reach is the button itself, not the dialog's backdrop
      expect(
        await retry.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        }),
      ).toBe(true);
      await retry.click();
      await page.locator('[data-k2-toaster] [data-slot="toast"]').getByText("Gespeichert").waitFor();
    },
  );
});

test("on a Mac, Cmd+Option+S works also where Gecko reports Option as AltGr, and in a field; a textbox role is a field", async () => {
  await withRail(
    1440,
    async (page) => {
      await page.evaluate(() => {
        const press = (target: EventTarget, init: KeyboardEventInit) =>
          target.dispatchEvent(
            new KeyboardEvent("keydown", { code: "KeyS", key: "s", altKey: true, bubbles: true, cancelable: true, ...init }),
          );
        press(document.body, { metaKey: true, modifierAltGraph: true });
        const field = document.querySelector('input[aria-label="Notiz"]');
        if (field) press(field, { metaKey: true });
        // Ctrl+Alt in a textbox could type a letter there: no shortcut
        const box = document.createElement("div");
        box.setAttribute("role", "textbox");
        document.body.append(box);
        press(box, { ctrlKey: true });
      });
      expect(await page.evaluate(() => window.__collapsed)).toEqual([true, false]);
    },
    async (page) => {
      // a navigation runs the script, and the page's content then stands in that window
      await page.addInitScript(() => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" }));
      await page.goto("about:blank");
    },
  );
});

test("an island whose frame chunk does not load says so and offers to reload the page", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    await page.route("https://k2.test/**", async (route) => {
      const name = new URL(route.request().url()).pathname.slice(1);
      if (name === "")
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/${islandSplit.entry}"></script></body></html>`,
        });
      // the page is from an older release: the chunk that brings the frame to life is gone
      if (name === islandSplit.liveChunk) return route.abort();
      return route.fulfill({ contentType: "text/javascript", body: readFileSync(join(islandSplit.directory, name), "utf8") });
    });
    await page.goto("https://k2.test/");
    await page.waitForFunction(() => window.__mounted === true);
    const failure = page.getByRole("alert").filter({ hasText: "Dieser Teil der Seite konnte nicht geladen werden." });
    await failure.waitFor();
    await failure.getByRole("button", { name: "Seite neu laden" }).waitFor({ state: "visible" });
    // the refused chunk is the page's own report, as a failed island chunk is
    expect(errors.filter((error) => !error.includes(islandSplit.liveChunk))).toEqual([]);
  } finally {
    await page.close();
  }
});

test("an island's sidebar that becomes collapsible collapses by its seam: the Workspace attaches again", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: live });
    await page.waitForFunction(() => window.__mounted === true);
    // `collapsible={false}`: the seam only moves the width, and Enter puts it back to its default
    expect(await page.locator(SEAM).getAttribute("aria-label")).toBe("Sidebar");
    await page.evaluate(() => window.__collapsible(true));
    const seam = page.getByRole("separator", { name: "Seitenleiste – ziehen oder Eingabe für die Symbolleiste" });
    await seam.waitFor({ state: "attached" });
    await seam.focus();
    await page.keyboard.press("Enter");
    await becomes(page, ".k2-ws-side", 56);
    expect(await page.locator(SEAM).getAttribute("aria-label")).toBe("Seitenleiste – ziehen oder Eingabe zum Ausklappen");
    // the island's grip opens it by a drag too
    await drag(page, 120);
    await becomes(page, ".k2-ws-side", 200);
    await drag(page, -200);
    await becomes(page, ".k2-ws-side", 56);
    // the first Nav of the sidebar goes: the one that stays can be the rail as well
    await page.evaluate(() => window.__first(false));
    await settled(page);
    expect(await page.locator(".k2-ws").getAttribute("data-collapsible")).toBe("");
    await becomes(page, ".k2-ws-side", 56);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

test("an island's Workspace starts as the page's layout says and keeps its collapse through the page's frame entry", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    // the mark `WorkspaceLayout` writes on the server: the sidebar was left collapsed
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body><solid-island><div id="root"></div></solid-island><span hidden data-k2-workspace-layout data-sidebar-collapsed></span></body></html>`,
    );
    await page.addScriptTag({ content: live });
    await page.waitForFunction(() => window.__mounted === true);
    await page.evaluate(() => window.__attachPage());
    await page.evaluate(() => window.__collapsible(true));
    await becomes(page, ".k2-ws-side", 56);
    await settled(page);
    await page.locator(SEAM).focus();
    await page.keyboard.press("Enter");
    await becomes(page, ".k2-ws-side", 248);
    // the island hands its change to the page's frame entry, and the page's mark follows for the next island
    expect(await page.evaluate(() => window.__pageCollapsed)).toEqual([false]);
    expect(await page.locator("[data-k2-workspace-layout]").getAttribute("data-sidebar-collapsed")).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

for (const cookie of [true, false])
  test(`the seam of an island works before its frame has loaded: ${cookie ? "the cookie has it at once, with another tab's width, and once" : "the page hears it once both are there, in any order"}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
    page.setDefaultTimeout(4000);
    const errors = pageErrors(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await page.route("https://k2.test/**", async (route) => {
        const name = new URL(route.request().url()).pathname.slice(1);
        if (name === "")
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body><solid-island><div id="root"></div></solid-island><span hidden data-k2-workspace-layout${cookie ? ' data-cookie="sidebar"' : ""}></span><script type="module" src="/${islandSplit.entry}"></script></body></html>`,
          });
        // the chunk that brings the frame to life is slow
        if (name === islandSplit.liveChunk) await held;
        return route.fulfill({ contentType: "text/javascript", body: readFileSync(join(islandSplit.directory, name), "utf8") });
      });
      // WebKit holds the load event back for the slow chunk
      await page.goto("https://k2.test/", { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__mounted === true);
      await page.evaluate(() => window.__collapsible(true));
      await page.locator(".k2-ws[data-collapsible]").waitFor({ state: "attached" });
      // another tab keeps a width of its own after this page came from the server
      const write = (state: object) =>
        page.evaluate((value) => {
          document.cookie = `sidebar=${encodeURIComponent(JSON.stringify(value))}; Path=/`;
        }, state);
      const read = () =>
        page.evaluate(() => {
          const raw = document.cookie.split("; ").find((each) => each.startsWith("sidebar="));
          return raw && JSON.parse(decodeURIComponent(raw.slice("sidebar=".length)));
        });
      await write({ version: 2, sidebarWidth: 320 });
      await page.locator(SEAM).focus();
      await page.keyboard.press("Enter");
      await becomes(page, ".k2-ws-side", 56);
      // the next page would know it already, though the chunk is still on its way, and the other tab keeps its width
      expect(await read()).toEqual({ version: 2, sidebarWidth: 320, ...(cookie ? { sidebarCollapsed: true } : {}) });
      // meanwhile another tab opens its sidebar: the frame that loads now does not keep the old change a second time
      if (cookie) await write({ version: 2, sidebarWidth: 320, sidebarCollapsed: false });
      release();
      // the island's frame comes first, the page's entry after it
      await page.locator("[data-k2-workspace-layout][data-sidebar-collapsed]").waitFor({ state: "attached" });
      await page.evaluate(() => window.__attachPage());
      await settled(page);
      if (cookie) expect(await read()).toEqual({ version: 2, sidebarWidth: 320, sidebarCollapsed: false });
      else expect(await page.evaluate(() => window.__pageCollapsed)).toEqual([true]);
      await becomes(page, ".k2-ws-side", 56);
      await page.locator(SEAM).focus();
      await page.keyboard.press("Enter");
      await becomes(page, ".k2-ws-side", 248);
      expect(await page.evaluate(() => window.__pageCollapsed)).toEqual(cookie ? [false] : [true, false]);
      expect(errors).toEqual([]);
    } finally {
      release();
      await page.close();
    }
  });

for (const part of ["rail-hints.tsx", "rail-base.ts"])
  test(`without ${part} a server's rail still shows its names as titles${part === "rail-base.ts" ? ", also where the room makes it" : ", and hands its focus on to the phone"}`, async () => {
    // where the room makes the rail: a desktop window, the page as wide as a window of 800 px
    const page = await browser.newPage({ viewport: { width: part === "rail-base.ts" ? 1024 : 1440, height: 800 } });
    page.setDefaultTimeout(4000);
    const errors = pageErrors(page);
    const built = await splitBuild("frame", part);
    try {
      await page.route("https://k2.test/**", async (route) => {
        const name = new URL(route.request().url()).pathname.slice(1);
        if (name === "")
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body data-k2-host-navigation><button class="host" style="position:fixed;left:8px;top:8px;z-index:9">Auftrag</button>${rail}<span hidden data-k2-workspace-layout data-navigation=".host"></span>${part === "rail-base.ts" ? beside(224) : ""}<script type="module" src="/${built.entry}"></script></body></html>`,
          });
        if (name === built.liveChunk) return route.abort();
        return route.fulfill({ contentType: "text/javascript", body: readFileSync(join(built.directory, name), "utf8") });
      });
      await page.goto("https://k2.test/");
      await page.waitForFunction(() => window.__mounted === true);
      await settled(page);
      if (part === "rail-hints.tsx") await page.keyboard.press("Control+Alt+KeyS");
      await becomes(page, ".k2-ws-side", 56);
      const entry = page.locator(".k2-ws-side a.k2-ni", { hasText: "Eingang" });
      expect(await entry.getAttribute("data-k2-tip")).toBe("Eingang");
      if (part === "rail-hints.tsx") {
        await entry.focus();
        await page.setViewportSize({ width: 390, height: 800 });
        await page.waitForFunction(() => document.activeElement?.matches(".host") === true);
      }
      // the refused chunk is the page's own report
      expect(errors.filter((error) => !error.includes(built.liveChunk))).toEqual([]);
    } finally {
      await page.close();
      rmSync(built.directory, { recursive: true, force: true });
    }
  });

for (const next of ["retry", "page"] as const)
  test(`a rail whose module failed to load keeps its state at once and says so; ${next === "retry" ? "Retry brings the module, which hands the focus on" : "the next page comes as it was left"}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
    page.setDefaultTimeout(4000);
    const errors = pageErrors(page);
    const built = await splitBuild("frame", "rail-base.ts");
    let blocked = true;
    try {
      await page.route("https://k2.test/**", async (route) => {
        const name = new URL(route.request().url()).pathname.slice(1);
        if (name === "")
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body data-k2-host-navigation><button class="host" style="position:fixed;left:8px;top:8px;z-index:9">Auftrag</button>${rail}<span hidden data-k2-workspace-layout data-navigation=".host" data-cookie="ws"></span><script type="module" src="/${built.entry}"></script></body></html>`,
          });
        if (blocked && name === built.liveChunk) return route.abort();
        return route.fulfill({ contentType: "text/javascript", body: readFileSync(join(built.directory, name), "utf8") });
      });
      await page.goto("https://k2.test/");
      await page.waitForFunction(() => window.__mounted === true);
      await settled(page);
      // the module is missing: the sidebar narrows all the same, the change is kept at once, and the page says what failed
      await page.keyboard.press("Control+Alt+KeyS");
      await becomes(page, ".k2-ws-side", 56);
      expect(decodeURIComponent(await page.evaluate(() => document.cookie))).toContain('"sidebarCollapsed":true');
      const notice = page.getByRole("alert").filter({ hasText: "Dieser Teil der Seite konnte nicht geladen werden." });
      await notice.waitFor({ state: "visible" });
      if (next === "retry") {
        blocked = false;
        // the notice leaves at the press; the module arrives after it, and only from then on does the rail hold a focus
        const loaded = page.waitForResponse((response) => response.url().endsWith(`/${built.liveChunk}`));
        await notice.getByRole("button", { name: "Erneut versuchen" }).click();
        await notice.waitFor({ state: "detached" });
        await loaded;
        await settled(page);
        // the module is there: the focus the rail holds is handed on to the host as the phone takes the rail
        await page.locator(".k2-ws-side a.k2-ni", { hasText: "Eingang" }).focus();
        await page.setViewportSize({ width: 390, height: 800 });
        await page.waitForFunction(() => document.activeElement?.matches(".host") === true);
      } else {
        // the browser sends it with the next page (a server renders the rail from it)
        await page.reload();
        await page.waitForFunction(() => window.__mounted === true);
        expect(decodeURIComponent((await storedCookie(page, "ws"))?.value ?? "")).toContain('"sidebarCollapsed":true');
      }
      // the refused chunk is the page's own report
      expect(errors.filter((error) => !error.includes(built.liveChunk))).toEqual([]);
    } finally {
      await page.close();
      rmSync(built.directory, { recursive: true, force: true });
    }
  });

for (const moved of [false, true])
  test(`a focus the phone takes while the rail's module still loads is handed on once it is there${moved ? "; one the person moved away is not" : ""}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
    page.setDefaultTimeout(4000);
    const errors = pageErrors(page);
    const built = await splitBuild("frame", "rail-base.ts");
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await page.route("https://k2.test/**", async (route) => {
        const name = new URL(route.request().url()).pathname.slice(1);
        if (name === "")
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body data-k2-host-navigation><button class="host" style="position:fixed;left:8px;top:8px;z-index:9">Auftrag</button>${rail}<span hidden data-k2-workspace-layout data-navigation=".host" data-cookie="ws"></span><script type="module" src="/${built.entry}"></script></body></html>`,
          });
        // the rail's module is slow: it arrives only after the phone took the rail
        if (name === built.liveChunk) await held;
        return route.fulfill({ contentType: "text/javascript", body: readFileSync(join(built.directory, name), "utf8") });
      });
      // WebKit counts a module still loading against the page's load
      await page.goto("https://k2.test/", { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__mounted === true);
      // no `settled` before the module arrives: WebKit holds the fonts' readiness until the page's load, which waits for it
      const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      await frames();
      await page.keyboard.press("Control+Alt+KeyS");
      await becomes(page, ".k2-ws-side", 56);
      await page.locator(".k2-ws-side a.k2-ni", { hasText: "Eingang" }).focus();
      // the person goes on into the content: the focus leaves the sidebar while it still shows
      if (moved) await page.getByText("Zeilen", { exact: true }).click();
      await page.setViewportSize({ width: 390, height: 800 });
      await frames();
      const loaded = page.waitForResponse((response) => response.url().endsWith(`/${built.liveChunk}`));
      release();
      await loaded;
      if (moved) {
        // the module had its frames to hand a focus on; the person's place stays theirs
        await frames();
        await frames();
        expect(await page.evaluate(() => document.activeElement?.matches(".host"))).toBe(false);
      } else await page.waitForFunction(() => document.activeElement?.matches(".host") === true);
      // nothing failed, so nothing says so
      expect(await page.getByText("Dieser Teil der Seite konnte nicht geladen werden.").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      release();
      await page.close();
      rmSync(built.directory, { recursive: true, force: true });
    }
  });

test("an entry's title follows its name, and a new entry has its own, also without the chunk of the hints", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  const built = await splitBuild("frame-live", "rail-hints.tsx");
  try {
    await page.route("https://k2.test/**", async (route) => {
      const name = new URL(route.request().url()).pathname.slice(1);
      if (name === "")
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/${built.entry}"></script></body></html>`,
        });
      if (name === built.liveChunk) return route.abort();
      return route.fulfill({ contentType: "text/javascript", body: readFileSync(join(built.directory, name), "utf8") });
    });
    await page.goto("https://k2.test/");
    await page.waitForFunction(() => window.__mounted === true);
    // the entries of a sidebar that cannot narrow have no tip
    expect(await page.locator(".k2-ni[data-k2-tip]").count()).toBe(0);
    await page.evaluate(() => window.__collapsible(true));
    await page.locator('.k2-ni[data-k2-tip="Eingang"]').waitFor({ state: "attached" });
    await page.evaluate(() => window.__entries(["Posteingang", "Entwürfe"]));
    await page.locator('.k2-ni[data-k2-tip="Posteingang"]').waitFor({ state: "attached" });
    await page.locator('.k2-ni[data-k2-tip="Entwürfe"]').waitFor({ state: "attached" });
    expect(errors.filter((error) => !error.includes(built.liveChunk))).toEqual([]);
  } finally {
    await page.close();
    rmSync(built.directory, { recursive: true, force: true });
  }
});

test("two workspaces that fail to load share one notice, which leaves with the workspaces that wait", async () => {
  await withSplitPage(
    (_fulfil, abort) => abort(),
    async (page) => {
      // at 900 px both sidebars are drawers: a press on each button waits for the drawer that does not load
      const toggles = page.locator(".k2-ws-toggle");
      expect(await toggles.count()).toBe(2);
      await toggles.nth(0).click();
      await page.locator("[data-k2-ws-failed]").waitFor({ state: "attached" });
      await toggles.nth(1).click();
      await page.waitForTimeout(300); // settled: the second failure must not add a notice, which shows only by its count
      expect(await page.locator("[data-k2-ws-failed]").count()).toBe(1);
      // one alert of a notice; each Workspace's live region for urgent news (`Announcer`) is no notice
      expect(await page.locator('[role="alert"]:not([data-k2-news])').count()).toBe(1);
      // the workspaces go (a page swap): what waits for them is dropped, and the notice with it
      await page.evaluate(() => window.__detach());
      await page.locator("[data-k2-ws-failed]").waitFor({ state: "detached" });
    },
    // two workspaces one under the other: each demo frame stands in a box of its own instead of filling the window
    [markup, markup].map((frame) => frame.replace("position:fixed;inset:0", "position:relative;height:400px")).join(""),
  );
});

// Known gap of @ui-sdk/core 0.1.0-beta.14 (issue drafted in #4230): an open modal's focus trap keeps Tab inside the
// dialog, also from a lasting layer (`bindPersistentLayer`) such as the toaster or this notice; the pointer reaches it.
// `failing` until core lets Tab reach lasting layers: this test turns red then, and becomes a plain test.
test.failing("Tab reaches the notice's button over an open modal dialog", async () => {
  await withSplitPage(
    (_fulfil, abort) => abort(),
    async (page) => {
      await page.evaluate(() => window.__openDialog());
      await page.getByRole("dialog", { name: "Auftrag" }).waitFor();
      await page.evaluate(() => window.__toast("Gespeichert"));
      await page.locator("[data-k2-ws-failed] [data-lasting]").waitFor({ state: "attached" });
      const onRetry = () => page.evaluate(() => document.activeElement?.closest("[data-k2-ws-failed]") !== null);
      let reached = false;
      for (let step = 0; step < 8 && !reached; step++) {
        await page.keyboard.press("Tab");
        reached = await onRetry();
      }
      expect(reached).toBe(true);
    },
  );
});
