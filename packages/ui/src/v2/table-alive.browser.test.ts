import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Css } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-alive.client";
import type { AliveScene } from "../../test/v2-table-alive.fixture";

// A page with tables comes alive (#7625). An island of @k2b/ssr draws the server's markup again, and a `Table` builds the
// rows of its narrow form only where that form shows (#4942). It asks for that in the step that mounts it, so nobody
// sees or scrolls a page without them. Real islands and the real page swap, in Chromium and WebKit.

// the shipped sheet looks through the islands
const css = shippedV2Css(readFileSync(resolve(import.meta.dir, "v2.css"), "utf8"));
const testCss =
  "html, body { margin: 0; height: 100%; } [data-nav-root] { position: fixed; inset: 0; display: flex; } solid-island { display: contents; }";
const origin = "http://table-alive.test";
const directory = mkdtempSync(join(tmpdir(), "k2-table-alive-"));
process.once("exit", () => rmSync(directory, { recursive: true, force: true }));

let browser: Browser;
let client: string;
let render: (scene: AliveScene) => string;
let toJSON: (value: unknown) => unknown;
beforeAll(async () => {
  const file = join(directory, "server.js");
  await Bun.write(file, await bundleV2Entry("v2-table-alive.server.tsx", "ssr"));
  [{ render }, { toJSON }, client, browser] = await Promise.all([
    import(file),
    // the version that `mount` reads the props with
    import(Bun.resolveSync("seroval", resolve(import.meta.dir, "../../../ssr/src"))),
    bundleV2Entry("v2-table-alive.client.tsx", "dom"),
    launchBrowser(),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** The page as @k2b/ssr sends it: each island with its props, inside the shell of a page swap. */
const documentOf = (content: string, script: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Orders</title><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div data-nav-shell="orders" data-nav-scope="/"><main data-nav-root>${content}</main></div><script data-ssr-assets="/_ssr">${script.replaceAll("</script", "<\\/script")}</script></body></html>`;
const sent = (scene: AliveScene) => {
  let at = 0;
  return render(scene).replace(/<solid-island[^>]*data-id="(\w+)"[^>]*>/g, (tag, of) => {
    const props = of === "screen" ? scene : { rows: scene.rows, at: ++at, deeds: scene.deeds };
    return `${tag}<!--ssr-props:${JSON.stringify(toJSON(props))}-->`;
  });
};

const withPage = async (scene: AliveScene, run: (page: Page) => Promise<void>, { width = 390, hash = "" } = {}) => {
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    await page.route(`${origin}/**`, (route) => {
      const other = new URL(route.request().url()).pathname !== "/";
      route.fulfill({ contentType: "text/html", body: documentOf(other ? "<h1>Other page</h1>" : sent(scene), client) });
    });
    await page.goto(`${origin}/${hash}`);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const column = '[data-scroll-preserve="orders"]';
const scrolled = (page: Page) => page.evaluate((column) => Math.round(document.querySelector(column)!.scrollTop), column);
const scrollTo = async (page: Page, top: number) => {
  await page.evaluate(({ column, top }) => document.querySelector(column)!.scrollTo(0, top), { column, top });
  await settled(page);
};

/**
 * The page comes alive. What a person sees of it (the place of every text and of the column, and the focus) before that,
 * in the same step, and after each of the next frames was painted.
 */
const alive = (page: Page) =>
  page.evaluate(async (column) => {
    const look = () => {
      const texts: string[] = [];
      for (const part of document.querySelectorAll<HTMLElement>(".k2-row-title, .k2-row-l2, .k2-sh, tbody td, thead th, .k2-btn")) {
        const box = part.getBoundingClientRect();
        if (box.width && box.height) texts.push(`${part.textContent} ${[box.x, box.y, box.width, box.height].map(Math.round)}`);
      }
      const active = document.activeElement;
      return {
        texts,
        scrolled: Math.round(document.querySelector(column)!.scrollTop),
        focus:
          active === document.body
            ? undefined
            : `${active?.tagName} ${active?.getAttribute("aria-label")} ${(active?.closest("tr, .k2-row") ?? active)?.textContent}`,
      };
    };
    let shift = 0;
    if (PerformanceObserver.supportedEntryTypes.includes("layout-shift"))
      new PerformanceObserver((entries) => {
        for (const entry of entries.getEntries()) if ("value" in entry && typeof entry.value === "number") shift += entry.value;
      }).observe({ type: "layout-shift" });
    const before = look();
    window.__k2Alive?.();
    const after = [look()];
    for (let frame = 0; frame < 3; frame++) {
      // a message that is sent in a frame arrives after its paint
      await new Promise<void>((done) => {
        requestAnimationFrame(() => {
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = () => done();
          port2.postMessage(undefined);
        });
      });
      after.push(look());
    }
    return { before, after, shift };
  }, column);
const nothingMoved = ({ before, after, shift }: Awaited<ReturnType<typeof alive>>) => {
  for (const look of after) expect(look).toEqual(before);
  expect(shift).toBe(0);
};
/** The rows that the browser built for the narrow form, in any state, and whether the form shows. */
const narrow = (page: Page) =>
  page.evaluate(() => ({
    // all-forms: the test is about which phone rows the browser builds, also while the phone form is hidden
    rows: document.querySelectorAll(".k2-table-phone .k2-row").length,
    shows: document.querySelector(".k2-table-phone")!.getClientRects().length > 0,
  }));

// the whole screen in one island, and a table alone in a page that stays as the server sent it
for (const island of ["screen", "table"] as const)
  describe(`an island of the ${island}`, () => {
    test("a table of two rows with a section below it: nothing moves", async () => {
      await withPage({ island, rows: 2 }, async (page) => {
        const seen = await alive(page);
        expect(seen.before.texts.some((text) => text.startsWith("Order 1-2"))).toBe(true);
        nothingMoved(seen);
      });
    });

    test("ten tables: nothing moves", async () => {
      await withPage({ island, rows: 3, tables: 10 }, async (page) => nothingMoved(await alive(page)));
    });

    test("a narrow column in a wide window: nothing moves", async () => {
      await withPage(
        { island, rows: 2, column: 340 },
        async (page) => {
          nothingMoved(await alive(page));
          expect(await narrow(page)).toEqual({ rows: 2, shows: true });
        },
        { width: 1440 },
      );
    });

    test("a wide table builds no rows for the narrow form, and nothing moves", async () => {
      await withPage(
        { island, rows: 40 },
        async (page) => {
          nothingMoved(await alive(page));
          expect(await narrow(page)).toEqual({ rows: 0, shows: false });
        },
        { width: 1440 },
      );
    });

    test("a reload in the middle of 40 rows, another page and back: the column stands where it stood", async () => {
      await withPage({ island, rows: 40 }, async (page) => {
        await alive(page);
        await scrollTo(page, 900);
        await page.reload();
        await settled(page);
        nothingMoved(await alive(page));
        expect(await scrolled(page)).toBe(900);

        await page.evaluate(() => Object.assign(window, { stays: true }));
        await page.getByRole("link", { name: "Other page" }).evaluate((link: HTMLElement) => link.click());
        await page.getByRole("heading", { name: "Other page" }).waitFor();
        await page.goBack();
        await page.locator(column).waitFor();
        expect(await scrolled(page)).toBe(900);
        await settled(page);
        expect(await scrolled(page)).toBe(900);
        // the page swap brought it back, not a new document
        expect(await page.evaluate(() => "stays" in window)).toBe(true);
      });
    });

    // in the rows, and in what stands below the table
    for (const width of [390, 1440])
      for (const by of [700, 2300])
        test(`somebody scrolled by ${by} px before the page came alive: the column stays there, ${width} px`, async () => {
          await withPage(
            { island, rows: 40 },
            async (page) => {
              await page.mouse.move(150, 400);
              await page.mouse.wheel(0, by);
              await page.waitForFunction(({ column, by }) => document.querySelector(column)!.scrollTop === by, { column, by });
              await settled(page);
              nothingMoved(await alive(page));
            },
            { width },
          );
        });

    for (const width of [390, 1440])
      for (const rows of [2, 12, 40]) {
        test(`somebody reads below a table of ${rows} rows: nothing moves, ${width} px`, async () => {
          await withPage(
            { island, rows },
            async (page) => {
              // the first entries of the section stand at the upper edge, and most of it is still to come
              const by = await page.evaluate(() => {
                const column = document.querySelector<HTMLElement>('[data-scroll-preserve="orders"]')!;
                const section = document.getElementById("history")!.getBoundingClientRect().top;
                return Math.round(section - column.getBoundingClientRect().top + column.scrollTop) + 130;
              });
              await page.mouse.move(150, 400);
              await page.mouse.wheel(0, by);
              await page.waitForFunction(({ column, by }) => document.querySelector(column)!.scrollTop === by, { column, by });
              await settled(page);
              nothingMoved(await alive(page));
            },
            { width },
          );
        });

        test(`an address with the part below a table of ${rows} rows: the part stays at the top, ${width} px`, async () => {
          await withPage(
            { island, rows },
            async (page) => {
              expect(await scrolled(page)).toBeGreaterThan(0);
              nothingMoved(await alive(page));
            },
            { width, hash: "#history" },
          );
        });
      }

    for (const width of [390, 1440])
      for (const control of ["link", "shortcut", "menu", "details"] as const)
        test(`the focus on the ${control} of a row stays, and the page with it, ${width} px`, async () => {
          await withPage(
            { island, rows: 40, deeds: true },
            async (page) => {
              const row = page.locator(width < 480 ? ".k2-table-phone .k2-row" : "tbody tr", { hasText: "Order 1-18" });
              const found = {
                link: row.getByRole("link"),
                shortcut: row.getByRole("button", { name: "Mark 1-18" }),
                // it is hidden from a screen reader, which has the keys of the menu
                menu: row.locator("[data-row-deeds]"),
                details: row.locator("[data-expand-key]"),
              }[control];
              const by = width < 480 ? 700 : 500;
              await page.mouse.move(150, 400);
              await page.mouse.wheel(0, by);
              await page.waitForFunction(({ column, by }) => document.querySelector(column)!.scrollTop === by, { column, by });
              await found.evaluate((element: HTMLElement) => element.focus({ preventScroll: true }));
              await settled(page);
              const seen = await alive(page);
              expect(seen.before.focus).toContain("Order 1-18");
              expect(seen.before.scrolled).toBe(by);
              nothingMoved(seen);
            },
            { width },
          );
        });

    for (const name of ["Order 1-20", "Other page"])
      test(`the focus on "${name}" stays, and the page with it`, async () => {
        await withPage({ island, rows: 40 }, async (page) => {
          await page.getByRole("link", { name }).focus();
          await settled(page);
          const seen = await alive(page);
          expect(seen.before.focus).toContain(name);
          expect(seen.before.scrolled).toBeGreaterThan(0);
          nothingMoved(seen);
        });
      });

    test("the search above a table: nothing moves", async () => {
      await withPage({ island, rows: 40, search: true }, async (page) => nothingMoved(await alive(page)));
    });

    for (const hidden of ["tab", "dialog"] as const)
      test(`a table in a ${hidden} that is not in view has its rows in the first frame that shows it`, async () => {
        await withPage({ island, rows: 5, hidden }, async (page) => {
          nothingMoved(await alive(page));
          expect(await narrow(page)).toEqual({ rows: 0, shows: false });
          const first = await page.evaluate(async () => {
            const part = document.querySelector<HTMLElement>("[data-hidden]")!;
            if (part instanceof HTMLDialogElement) part.showModal();
            else part.style.display = "";
            await new Promise<void>((done) => {
              requestAnimationFrame(() => {
                const { port1, port2 } = new MessageChannel();
                port1.onmessage = () => done();
                port2.postMessage(undefined);
              });
            });
            return [...part.querySelectorAll(".k2-table-phone .k2-row")].filter((row) => row.getClientRects().length > 0).length;
          });
          expect(first).toBe(5);
        });
      });
  });
