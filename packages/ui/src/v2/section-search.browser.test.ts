import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { sentVsLive } from "../../test/sent-vs-live";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-section-search.client";
import type {} from "../../test/v2-section-search.fixture";
import type {} from "../../test/v2-section-search.hydrate.client";
import { measureV2Layout } from "./testing";

// The search of a section's head (Section search, test/v2-section-search.client.tsx): the magnifier opens the field in
// the head's row itself, so the head, its first row and the next section keep their place; the field takes the focus,
// and Escape, "Leeren" or leaving it empty closes it and hands the focus back to the magnifier. Words keep it open, also
// words the app sets and those of the server's page, which the browser hydrates to the same picture. The value reaches
// the search through a condition, so a read without an owner fails the page (the ownerless guard of v2-bundle).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
let hydrating: string;
let server: { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-v2-section-search-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-section-search.server.tsx", "ssr"));
  const { render }: { render: () => { html: string; script: string } } = await import(serverFile);
  server = render();
  [client, hydrating, browser] = await Promise.all([
    bundleV2Entry("v2-section-search.client.tsx", "dom"),
    bundleV2Entry("v2-section-search.hydrate.client.tsx", "dom"),
    launchBrowser(),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

const withPage = async (width: number, run: (page: Page) => Promise<void>, query?: string) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    if (query !== undefined) await page.evaluate((value) => Object.assign(window, { __k2Query: value }), query);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const magnifier = (page: Page) => page.locator(".k2-sh-search > .k2-btn");
const field = (page: Page) => page.getByRole("searchbox", { name: "Mitglieder suchen" });

/** Where the members' head, its first row and the next section's head stand, and where the open field lies. */
const places = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element | null | undefined) => {
      if (!element) return null;
      const { top, left, width, height } = element.getBoundingClientRect();
      return { top, left, width, height };
    };
    const [members, files] = [...document.querySelectorAll(".k2-sec")];
    return {
      head: box(members?.querySelector(".k2-sh")),
      firstRow: box(members?.querySelector(".k2-sh ~ * .k2-row, .k2-sh ~ .k2-row")),
      next: box(files?.querySelector(".k2-sh")),
      field: box(members?.querySelector(".k2-sh-search-field")),
      active: document.activeElement?.closest(".k2-sh-search-field")
        ? "field"
        : document.activeElement === members?.querySelector(".k2-sh-search > .k2-btn")
          ? "magnifier"
          : (document.activeElement?.tagName ?? null),
      rows: [...(members?.querySelectorAll(".k2-row") ?? [])].length,
    };
  });

for (const width of [1440, 390]) {
  test(`${width} px: the field opens in the head's row, nothing moves, and takes the focus`, async () => {
    await withPage(width, async (page) => {
      const before = await places(page);
      expect(before.field).toBeNull();
      expect(before.firstRow).not.toBeNull();
      await magnifier(page).click();
      await field(page).waitFor({ state: "visible" });
      await settled(page);
      const open = await places(page);
      // the head, its first row and the next section keep their place
      expect({ head: open.head, firstRow: open.firstRow, next: open.next }).toEqual({
        head: before.head,
        firstRow: before.firstRow,
        next: before.next,
      });
      expect(open.active).toBe("field");
      // the field lies within the head's row
      const head = open.head!;
      const lies = open.field!;
      expect(lies.top).toBeGreaterThanOrEqual(head.top - 0.5);
      expect(lies.top + lies.height).toBeLessThanOrEqual(head.top + head.height + 0.5);
      expect(lies.left).toBeGreaterThanOrEqual(head.left - 0.5);
      expect(lies.left + lies.width).toBeLessThanOrEqual(head.left + head.width + 0.5);
      // what it covers is out of sight and out of the keyboard's way
      await page.getByRole("heading", { name: "Mitglieder" }).waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "Hinzufügen" }).waitFor({ state: "hidden" });
      expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
      // typed words filter the rows and do not move the head
      await field(page).fill("no");
      await settled(page);
      const typed = await places(page);
      expect(typed.rows).toBe(1);
      expect(typed.head).toEqual(before.head);
    });
  });

  test(`${width} px: Escape empties and closes the field and hands the focus to the magnifier`, async () => {
    await withPage(width, async (page) => {
      await magnifier(page).focus();
      await page.keyboard.press("Enter");
      await field(page).waitFor({ state: "visible" });
      expect((await places(page)).active).toBe("field");
      await page.keyboard.type("Lena");
      await page.keyboard.press("Escape");
      await field(page).waitFor({ state: "detached" });
      await settled(page);
      const closed = await places(page);
      expect(closed.active).toBe("magnifier");
      expect(closed.rows).toBe(5);
      expect(await page.evaluate(() => window.__k2Typed.at(-1))).toBe("");
      await page.getByRole("heading", { name: "Mitglieder" }).waitFor({ state: "visible" });
    });
  });

  test(`${width} px: "Leeren" empties and closes the field and hands the focus to the magnifier`, async () => {
    await withPage(width, async (page) => {
      await magnifier(page).click();
      await field(page).fill("Jonas");
      await page.getByRole("button", { name: "Leeren" }).click();
      await field(page).waitFor({ state: "detached" });
      await settled(page);
      const closed = await places(page);
      expect(closed.active).toBe("magnifier");
      expect(closed.rows).toBe(5);
    });
  });
}

/** Where the focus is: "field", "clear", "magnifier", or the tag of anything else. */
const focusAt = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (active?.closest(".k2-sh-search-field") && active instanceof HTMLInputElement) return "field";
    if (active?.closest(".k2-sh-search-field")) return "clear";
    if (active?.matches(".k2-sh-search > .k2-btn")) return "magnifier";
    return active?.tagName ?? null;
  });

test("1440 px: Tab walks from the field to its clear button; leaving it empty closes it and the focus comes back to the magnifier", async () => {
  await withPage(1440, async (page) => {
    await magnifier(page).click();
    await page.keyboard.press("Tab");
    expect(await focusAt(page)).toBe("clear");
    // the next stop is past the head (the covered deed is out of the way): the empty field closes, and a focus that
    // would rest on nothing comes back to the magnifier
    await page.keyboard.press("Tab");
    await field(page).waitFor({ state: "detached" });
    await settled(page);
    expect(await focusAt(page)).toBe("magnifier");
    // with words the field stays when the focus leaves
    await magnifier(page).click();
    await field(page).fill("Mira");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await settled(page);
    await field(page).waitFor({ state: "visible" });
    expect(await field(page).inputValue()).toBe("Mira");
  });
});

test('1440 px: Escape on "Leeren" empties and closes the field, hands the focus to the magnifier and goes no further', async () => {
  await withPage(1440, async (page) => {
    await magnifier(page).click();
    await field(page).fill("Jonas");
    await page.keyboard.press("Tab");
    expect(await focusAt(page)).toBe("clear");
    // a listener around the head, as a dialog has, must not see this Escape
    await page.evaluate(() => {
      Object.assign(window, { __k2Outer: 0 });
      document.body.addEventListener("keydown", (event) => {
        if (event.key === "Escape") Object.assign(window, { __k2Outer: Reflect.get(window, "__k2Outer") + 1 });
      });
    });
    await page.keyboard.press("Escape");
    await field(page).waitFor({ state: "detached" });
    await settled(page);
    expect(await focusAt(page)).toBe("magnifier");
    expect((await places(page)).rows).toBe(5);
    expect(await page.evaluate(() => Reflect.get(window, "__k2Outer"))).toBe(0);
  });
});

test("1440 px: words the app sets open the field with them; emptied by the app while the focus is elsewhere, it closes", async () => {
  await withPage(1440, async (page) => {
    await page.evaluate(() => window.__k2SetQuery("Lena"));
    await field(page).waitFor({ state: "visible" });
    expect(await field(page).inputValue()).toBe("Lena");
    expect((await places(page)).rows).toBe(1);
    expect(await focusAt(page)).not.toBe("field");
    await page.evaluate(() => window.__k2SetQuery(""));
    await field(page).waitFor({ state: "detached" });
    expect((await places(page)).rows).toBe(5);
    // emptied by the app while the person types in it, the field stays theirs
    await magnifier(page).click();
    await field(page).fill("To");
    await page.evaluate(() => window.__k2SetQuery(""));
    await settled(page);
    await field(page).waitFor({ state: "visible" });
    expect(await focusAt(page)).toBe("field");
  });
});

test("390 px: a page that starts with words shows the field open with them, without taking the focus", async () => {
  await withPage(
    390,
    async (page) => {
      await field(page).waitFor({ state: "visible" });
      expect(await field(page).inputValue()).toBe("Nora");
      const start = await places(page);
      expect(start.rows).toBe(1);
      expect(start.active).not.toBe("field");
      expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
    },
    "Nora",
  );
});

test("1440 px: an empty field that loses the focus stays open when the app sets words or the focus comes back in the same turn", async () => {
  await withPage(1440, async (page) => {
    await magnifier(page).click();
    await field(page).waitFor({ state: "visible" });
    // the focus leaves the empty field, and in the same turn the app sets words
    await page.evaluate(() => {
      (document.activeElement as HTMLElement).blur();
      window.__k2SetQuery("Nora");
    });
    await settled(page);
    await field(page).waitFor({ state: "visible" });
    expect(await field(page).inputValue()).toBe("Nora");
    expect((await places(page)).rows).toBe(1);
    // empty again: the focus leaves and comes back in the same turn
    await field(page).fill("");
    await page.evaluate(() => {
      const input = document.activeElement as HTMLElement;
      input.blur();
      input.focus();
    });
    await settled(page);
    await field(page).waitFor({ state: "visible" });
    expect(await focusAt(page)).toBe("field");
  });
});

test("the server's page with words sends the field open with them, and the browser hydrates the same picture", async () => {
  // the server's markup: the search open, its field with the words, the rows filtered
  expect(server.html).toContain('class="k2-sh-search" data-open=""');
  expect(server.html).toMatch(/<input[^>]*value="Nora"/);
  for (const width of [1440, 390]) {
    const phone = width < 1024;
    const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
    const page = await context.newPage();
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${server.script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
      );
      await page.evaluate(() => {
        window.__k2Sent = document.getElementById("root")!.cloneNode(true);
      });
      await page.addScriptTag({ content: hydrating });
      await page
        .waitForFunction(() => window.__k2Hydrated === true)
        .catch((error: unknown) => {
          throw new AggregateError([error, ...errors], "the page did not hydrate");
        });
      await settled(page);
      expect(await page.evaluate(sentVsLive)).toEqual([]);
      await field(page).waitFor({ state: "visible" });
      expect(await field(page).inputValue()).toBe("Nora");
      expect((await places(page)).rows).toBe(1);
      // the first picture takes no focus, and the live search works on the hydrated markup
      expect(await focusAt(page)).not.toBe("field");
      await field(page).focus();
      await page.keyboard.press("Escape");
      await field(page).waitFor({ state: "detached" });
      expect((await places(page)).rows).toBe(5);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }
});
