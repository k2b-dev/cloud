import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { FootLayout } from "../../test/v2-pane-foot.client";
import { measureV2Layout } from "./testing";

// A form's buttons at the end of its pane (`Pane foot`, test/v2-pane-foot.client.tsx), in Chromium and WebKit. On a
// wide screen a bar at the end of the content, in its flow. On the phone fixed at the bottom of the window across its
// width, its buttons 48 px high and the main one the widest; the column keeps 24 px and the bar free under its last
// field, the floating main action gives way, and a toast and a ProgressTray stand 8 px above the bar.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
/** `CLOUD_PANE_FOOT_SHOTS=<dir>` also saves light pictures of the form at its top and at its end. */
const shots = process.env.CLOUD_PANE_FOOT_SHOTS;
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-pane-foot.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (
  width: number,
  flags: { short?: boolean; unsaved?: boolean; top?: boolean; both?: boolean; layout?: FootLayout },
  run: (page: Page) => Promise<void>,
  warnings: string[] = [],
) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  page.on("console", (message) => {
    if (message.type() === "warning") warnings.push(message.text());
  });
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate(
      (on) =>
        Object.assign(window, {
          __footShort: on.short,
          __footUnsaved: on.unsaved,
          __footTop: on.top,
          __footBoth: on.both,
          __footLayout: on.layout,
        }),
      flags,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    // the workspace attaches itself once it mounts
    await page.locator("[data-k2-ws-live]").waitFor({ state: "attached" });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** Where the foot stands against the window, the column and the last field, and what its buttons and the FAB show. */
const place = (page: Page) =>
  page.evaluate(() => {
    const scroll = document.querySelector<HTMLElement>('.k2-pane > .k2-scroll:has(> [data-slot="foot"])')!;
    const foot = scroll.querySelector('[data-slot="foot"]')!;
    const box = foot.getBoundingClientRect();
    // the end of the content: its last part in the column's flow, the form's Band
    const parts = [...scroll.children].filter(
      (part) => part !== foot && getComputedStyle(part).position === "static" && part.getBoundingClientRect().height > 0,
    );
    const last = parts[parts.length - 1]!.getBoundingClientRect();
    const buttons = [...foot.querySelectorAll<HTMLElement>(".k2-btn")].map((button) => {
      const own = button.getBoundingClientRect();
      const label = button.querySelector(".k2-btn-label") ?? button;
      return {
        text: button.textContent?.trim(),
        height: Math.round(own.height),
        width: Math.round(own.width),
        right: Math.round(box.right - own.right),
        whole: label.scrollWidth <= label.clientWidth + 1,
      };
    });
    const fab = document.querySelector(".k2-fab");
    return {
      top: box.top,
      bottom: box.bottom,
      width: box.width,
      height: Math.round(box.height),
      window: { width: document.documentElement.clientWidth, height: window.innerHeight },
      lastBottom: last.bottom,
      buttons,
      position: getComputedStyle(foot).position,
      mainRight: Math.round([...foot.querySelectorAll(".k2-btn")].at(-1)!.getBoundingClientRect().right),
      fieldRight: Math.round(scroll.querySelector(".k2-field .k2-input")!.getBoundingClientRect().right),
      // the column's text edge, which the bar keeps as its padding (`--k2-edge`)
      edge: Math.round(Number.parseFloat(getComputedStyle(foot.querySelector(".k2-bar")!).paddingRight)),
      fabShown: fab ? fab.checkVisibility() && fab.getBoundingClientRect().width > 0 : false,
      scroll: { top: scroll.scrollTop, room: scroll.scrollHeight - scroll.clientHeight },
    };
  });

/** Scrolls whatever scrolls the page to its end: the form's column, or on the phone the split it stands in. */
const toEnd = async (page: Page) => {
  await page.evaluate(() => {
    for (const element of document.querySelectorAll<HTMLElement>("[data-k2-workspace] *"))
      if (element.scrollHeight > element.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(element).overflowY))
        element.scrollTop = element.scrollHeight;
  });
  await settled(page);
};

test("on a wide screen the foot is a bar at the end of the content, its buttons at its end", async () => {
  await open(1440, {}, async (page) => {
    const top = await place(page);
    // in the flow right after the content
    expect(top.position).toBe("static");
    expect(Math.abs(top.top - top.lastBottom)).toBeLessThanOrEqual(0.5);
    expect(top.fabShown).toBe(false);
    if (shots) await page.screenshot({ path: `${shots}/pane-foot-1440-top.png` });
    await toEnd(page);
    const end = await place(page);
    expect(end.top).toBeGreaterThanOrEqual(end.lastBottom - 0.5);
    expect(end.bottom).toBeLessThanOrEqual(end.window.height + 0.5);
    // the main action last, at the end of the form's column: under the right edge of its fields
    expect(end.buttons.map((button) => button.text)).toEqual(["Abbrechen", "Speichern"]);
    expect(end.mainRight).toBe(end.fieldRight);
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    if (shots) await page.screenshot({ path: `${shots}/pane-foot-1440-end.png` });
  });
});

for (const width of [390, 320])
  test(`on a ${width} px phone the foot stands fixed at the bottom across the window, the floating main action gives way`, async () => {
    await open(width, {}, async (page) => {
      const top = await place(page);
      // at the top of a long form the bar already stands on the window's bottom, across its whole width
      expect(top.scroll.room).toBeGreaterThan(0);
      expect(Math.abs(top.bottom - top.window.height)).toBeLessThanOrEqual(1);
      expect(Math.round(top.width)).toBe(top.window.width);
      expect(top.height).toBe(64 + 1);
      // 48 px buttons, whole, the main one last and the widest, at the column's text edge
      expect(top.buttons.map((button) => button.height)).toEqual([48, 48]);
      expect(top.buttons.every((button) => button.whole)).toBe(true);
      expect(top.buttons[1]!.width).toBeGreaterThan(top.buttons[0]!.width);
      expect(top.buttons[1]!.right).toBe(top.edge);
      // one main action on the page: the floating one gives way to the foot
      expect(top.fabShown).toBe(false);
      if (shots) await page.screenshot({ path: `${shots}/pane-foot-${width}-top.png` });
      // at the column's end the content ends 24 px above the bar, and the bar has not moved
      await toEnd(page);
      const end = await place(page);
      expect(end.scroll.top).toBeGreaterThan(0);
      expect(Math.abs(end.bottom - end.window.height)).toBeLessThanOrEqual(1);
      expect(Math.round(end.top - end.lastBottom)).toBe(24);
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
      if (shots) await page.screenshot({ path: `${shots}/pane-foot-${width}-end.png` });
    });
  });

test("on the phone a short form keeps its foot at the bottom of the window", async () => {
  await open(390, { short: true }, async (page) => {
    const short = await place(page);
    expect(short.scroll.room).toBe(0);
    expect(Math.abs(short.bottom - short.window.height)).toBeLessThanOrEqual(1);
    expect(short.top - short.lastBottom).toBeGreaterThan(24);
  });
});

test("on the phone a toast and a ProgressTray stand 8 px above the foot, never on it", async () => {
  await open(390, {}, async (page) => {
    const foot = await place(page);
    await page.evaluate(() => window.__foot.toast());
    await page.locator(".k2-toast").waitFor();
    await settled(page);
    const toast = await page.locator(".k2-toast").evaluate((element) => element.getBoundingClientRect().bottom);
    expect(Math.round(foot.top - toast)).toBe(8);
    await page.evaluate(() => window.__foot.tray(true));
    await page.locator(".k2-tray").waitFor();
    await settled(page);
    const tray = await page.locator(".k2-tray").evaluate((element) => element.getBoundingClientRect().bottom);
    expect(Math.round(foot.top - tray)).toBe(8);
  });
});

/** The UnsavedBar of the same pane: its box, and the bottom of a toast over it once one shows. */
const unsavedBox = (page: Page) =>
  page.locator(".k2-scroll > .k2-unsaved").evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { top: box.top, bottom: box.bottom, left: box.left, right: box.right };
  });

// A form whose foot saves needs no UnsavedBar, but a pane may have both: the foot stays the bottom layer, and the
// UnsavedBar never stands on it or under it.
test("on the phone an UnsavedBar in the same pane stands 8 px above the foot, and a toast 8 px above the UnsavedBar", async () => {
  await open(390, { unsaved: true }, async (page) => {
    const foot = await place(page);
    const bar = await unsavedBox(page);
    // the foot keeps the window's bottom; the bar stands on it, across the pane 12 px from its edges
    expect(Math.abs(foot.bottom - foot.window.height)).toBeLessThanOrEqual(1);
    expect(Math.round(foot.top - bar.bottom)).toBe(8);
    expect(Math.round(bar.left)).toBe(12);
    expect(Math.round(foot.window.width - bar.right)).toBe(12);
    if (shots) await page.screenshot({ path: `${shots}/pane-foot-unsaved-390-top.png` });
    // at the column's end the content ends 24 px above the bar: neither covers a field
    await toEnd(page);
    const end = await place(page);
    const after = await unsavedBox(page);
    expect(Math.round(after.top - end.lastBottom)).toBe(24);
    expect(Math.round(end.top - after.bottom)).toBe(8);
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    if (shots) await page.screenshot({ path: `${shots}/pane-foot-unsaved-390-end.png` });
    await page.evaluate(() => window.__foot.toast());
    await page.locator(".k2-toast").waitFor();
    await settled(page);
    const toast = await page.locator(".k2-toast").evaluate((element) => element.getBoundingClientRect().bottom);
    expect(Math.round(after.top - toast)).toBe(8);
  });
});

test("on a wide screen an UnsavedBar in the same pane floats in the pane's room, under the column and its foot", async () => {
  await open(1440, { unsaved: true }, async (page) => {
    await toEnd(page);
    const end = await place(page);
    const bar = await unsavedBox(page);
    expect(end.position).toBe("static");
    expect(end.bottom).toBeLessThanOrEqual(bar.top - 12 + 0.5);
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    if (shots) await page.screenshot({ path: `${shots}/pane-foot-unsaved-1440-end.png` });
  });
});

/** Whether anything from the foot up to the page fades it out (the end fade of a split's column is a mask). */
const masked = (page: Page) =>
  page.evaluate(() => {
    let element: Element | null = document.querySelector('.k2-pane > .k2-scroll > [data-slot="foot"]');
    while (element) {
      if (getComputedStyle(element).maskImage !== "none") return element.className;
      element = element.parentElement;
    }
    return "none";
  });

test("on the phone the foot of an open detail beside a list stands whole at the bottom while the long form scrolls", async () => {
  await open(390, { layout: "detail" }, async (page) => {
    const top = await place(page);
    expect(Math.abs(top.bottom - top.window.height)).toBeLessThanOrEqual(1);
    expect(top.fabShown).toBe(false);
    // the column's end fade would wash the buttons out until the end: the column of a foot has none
    expect(await masked(page)).toBe("none");
    await toEnd(page);
    const end = await place(page);
    expect(Math.abs(end.bottom - end.window.height)).toBeLessThanOrEqual(1);
    expect(Math.round(end.top - end.lastBottom)).toBe(24);
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
  });
});

test("on the phone a short form in a split keeps its foot at the bottom of the window", async () => {
  await open(390, { short: true, layout: "split" }, async (page) => {
    const split = await place(page);
    expect(Math.abs(split.bottom - split.window.height)).toBeLessThanOrEqual(1);
    expect(split.fabShown).toBe(false);
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
  });
});

test("on the phone a foot in a list that gives way to an open detail takes nothing from the page", async () => {
  await open(390, { short: true, layout: "hidden" }, async (page) => {
    const state = await page.evaluate(() => {
      const fab = document.querySelector(".k2-fab")!;
      const workspace = document.querySelector<HTMLElement>("[data-k2-workspace]")!;
      return {
        foot: document.querySelector('[data-slot="foot"]')!.checkVisibility(),
        fab: fab.checkVisibility(),
        fabTop: fab.getBoundingClientRect().top,
        room: getComputedStyle(workspace).getPropertyValue("--k2-foot-room").trim(),
        bar: getComputedStyle(workspace).getPropertyValue("--k2-stack-bar").trim(),
      };
    });
    // the list and its foot give way; the floating main action stands as on any detail, with no room of a foot
    expect(state.foot).toBe(false);
    expect(state.fab).toBe(true);
    expect(state.room).toBe("");
    expect(state.bar).toBe("");
    await page.evaluate(() => window.__foot.toast());
    await page.locator(".k2-toast").waitFor();
    await settled(page);
    const toast = await page.locator(".k2-toast").evaluate((element) => element.getBoundingClientRect().bottom);
    expect(Math.round(state.fabTop - toast)).toBe(8);
  });
});

// The on-screen keyboard itself is not there in a test browser. What it leaves is checked: a field that takes the
// focus scrolls above the foot, never under it.
test("on the phone a field that takes the focus near the end stands above the foot", async () => {
  await open(390, {}, async (page) => {
    await page.getByRole("textbox", { name: "Zahlungsziel", exact: true }).focus();
    await settled(page);
    const box = await page.getByRole("textbox", { name: "Zahlungsziel", exact: true }).boundingBox();
    const foot = await place(page);
    expect(box!.y + box!.height).toBeLessThanOrEqual(foot.top);
  });
});

// ── Several feet: the marked one stands fixed while its pane shows (`footFixed`) ────────────────────────────────────────

/** Every foot of the page in its order: its main button, whether it is the fixed one, whether it shows, and where it stands. */
const feet = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-slot="foot"]')].map((foot) => {
      const box = foot.getBoundingClientRect();
      return {
        main: foot.querySelector(".k2-btn:last-child")?.textContent?.trim(),
        fixed: getComputedStyle(foot).position === "fixed",
        shown: foot.getClientRects().length > 0,
        position: getComputedStyle(foot).position,
        top: box.top,
        bottom: box.bottom,
      };
    }),
  );

/**
 * Scrolled to the end, what stands between the end of the content and the fixed foot, in the scroller that holds the
 * foot (its nearest ancestor that scrolls): the content is its fields, rows and the buttons of a foot that stays in it.
 */
const reach = async (page: Page) => {
  await toEnd(page);
  return page.evaluate(() => {
    const foot = [...document.querySelectorAll<HTMLElement>('[data-slot="foot"]')].find(
      (each) => getComputedStyle(each).position === "fixed",
    )!;
    let scroller: HTMLElement | null = foot.parentElement;
    while (scroller && !(/auto|scroll/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight + 1))
      scroller = scroller.parentElement;
    const scope = scroller ?? document.querySelector<HTMLElement>("[data-k2-workspace]")!;
    const parts = [...scope.querySelectorAll(".k2-band, .k2-field, .k2-row, [data-slot='foot'] .k2-btn")].filter(
      (part) => part.getClientRects().length > 0 && !foot.contains(part),
    );
    const end = Math.max(...parts.map((part) => part.getBoundingClientRect().bottom));
    return {
      gap: Math.round(foot.getBoundingClientRect().top - end),
      atEnd: scroller ? scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 1 : true,
      onBottom: Math.abs(foot.getBoundingClientRect().bottom - window.innerHeight) <= 1,
    };
  });
};

/** What the workspace takes for the fixed foot: the floating main action, the room under the page and the stack. */
const stack = (page: Page) =>
  page.evaluate(() => {
    const workspace = document.querySelector<HTMLElement>("[data-k2-workspace]")!;
    const fab = document.querySelector(".k2-fab");
    return {
      fab: fab ? fab.checkVisibility() : false,
      room: getComputedStyle(workspace).getPropertyValue("--k2-foot-room").trim(),
      bar: getComputedStyle(workspace).getPropertyValue("--k2-stack-bar").trim(),
    };
  });

/** Whether anything from the fixed foot up to the page fades it out. */
const fixedMasked = (page: Page) =>
  page.evaluate(() => {
    let element: Element | null =
      [...document.querySelectorAll('[data-slot="foot"]')].find((each) => getComputedStyle(each).position === "fixed") ?? null;
    while (element) {
      if (getComputedStyle(element).maskImage !== "none") return element.className;
      element = element.parentElement;
    }
    return "none";
  });

test("on the phone a foot inside a list that gives way to an open detail is not fixed, however deep it stands", async () => {
  await open(390, { layout: "nested" }, async (page) => {
    // the form in a split inside the list gives way with the list: no foot shows, so none is fixed
    expect(await feet(page)).toEqual([expect.objectContaining({ main: "Speichern", fixed: false, shown: false })]);
    expect(await stack(page)).toEqual({ fab: true, room: "", bar: "" });
  });
  // on a wide screen the list shows beside the detail, and its foot is a bar at the end of its form
  await open(1440, { layout: "nested" }, async (page) => {
    expect(await feet(page)).toEqual([expect.objectContaining({ main: "Speichern", shown: true, position: "static" })]);
  });
});

test("on the phone of two forms one under the other only the marked foot is fixed, the other stays at its form's end", async () => {
  await open(390, { layout: "two" }, async (page) => {
    const [first, last] = await feet(page);
    expect(first).toEqual(expect.objectContaining({ main: "Speichern", fixed: false, shown: true, position: "static" }));
    expect(last).toEqual(expect.objectContaining({ main: "Kontakt speichern", fixed: true, position: "fixed" }));
    expect((await stack(page)).fab).toBe(false);
    // the last field of the page, and the first foot's buttons on the way, stand 24 px above the fixed foot
    expect(await reach(page)).toEqual({ gap: 24, atEnd: true, onBottom: true });
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    if (shots) await page.screenshot({ path: `${shots}/pane-foot-two-390-end.png` });
  });
});

test("on the phone an open detail with a foot around a form with one fixes the detail's, and nothing fades it", async () => {
  await open(390, { layout: "outer" }, async (page) => {
    const [inner, outer] = await feet(page);
    expect(inner).toEqual(expect.objectContaining({ main: "Kontakt speichern", fixed: false, shown: true, position: "static" }));
    expect(outer).toEqual(expect.objectContaining({ main: "Speichern", fixed: true, position: "fixed" }));
    // no column on the way up fades the foot: neither the detail's nor the one of the split inside it
    expect(await fixedMasked(page)).toBe("none");
    expect(await reach(page)).toEqual({ gap: 24, atEnd: true, onBottom: true });
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
  });
});

test("on the phone a sheet with a foot over a page with one fixes the sheet's, and its last field stays reachable", async () => {
  await open(390, { layout: "sheet" }, async (page) => {
    await page.locator('.k2-pane[data-phone="sheet"]').waitFor();
    await settled(page);
    const all = await feet(page);
    expect(all.find((foot) => foot.main === "Speichern")).toEqual(expect.objectContaining({ fixed: true, position: "fixed" }));
    expect(all.find((foot) => foot.main === "Liste speichern")).toEqual(expect.objectContaining({ fixed: false, position: "static" }));
    // the sheet scrolls on its own: its end keeps the room above the foot
    expect(await reach(page)).toEqual({ gap: 24, atEnd: true, onBottom: true });
    if (shots) await page.screenshot({ path: `${shots}/pane-foot-sheet-390-end.png` });
  });
});

test("on the phone the fixed foot moves when a marked detail opens and closes, and goes with a hidden pane", async () => {
  await open(390, { layout: "toggle" }, async (page) => {
    const fixed = async () => (await feet(page)).filter((foot) => foot.fixed).map((foot) => foot.main);
    expect(await fixed()).toEqual(["Speichern"]);
    // the detail is the phone's page: the marked form gives way, and the detail's marked foot stands fixed
    await page.evaluate(() => window.__foot.detail(true));
    await settled(page);
    expect(await fixed()).toEqual(["Kontakt speichern"]);
    // its short form ends well above the foot
    const detail = await reach(page);
    expect(detail.gap).toBeGreaterThanOrEqual(24);
    expect(detail.onBottom).toBe(true);
    await page.evaluate(() => window.__foot.detail(false));
    await settled(page);
    expect(await fixed()).toEqual(["Speichern"]);
    expect((await stack(page)).fab).toBe(false);
  });
  await open(390, { layout: "two" }, async (page) => {
    const fixed = async () => (await feet(page)).filter((foot) => foot.fixed).map((foot) => foot.main);
    // the marked pane hidden in place: no foot stands fixed, and the floating main action is back
    await page.evaluate(() => document.querySelector('.k2-pane[aria-label="Ansprechpartner"]')!.toggleAttribute("hidden", true));
    await settled(page);
    expect(await fixed()).toEqual([]);
    expect(await stack(page)).toEqual({ fab: true, room: "", bar: "" });
    await page.evaluate(() => document.querySelector('.k2-pane[aria-label="Ansprechpartner"]')!.toggleAttribute("hidden", false));
    await settled(page);
    expect(await fixed()).toEqual(["Kontakt speichern"]);
  });
});

test("the fixed foot follows the window from wide to phone and back", async () => {
  await open(1440, { layout: "toggle" }, async (page) => {
    await page.evaluate(() => window.__foot.detail(true));
    await settled(page);
    // beside each other both forms show, and on a wide screen neither foot stands fixed
    const wide = await feet(page);
    expect(wide.map((foot) => [foot.main, foot.fixed, foot.position])).toEqual([
      ["Speichern", false, "static"],
      ["Kontakt speichern", false, "static"],
    ]);
    await page.setViewportSize({ width: 390, height: 800 });
    await settled(page);
    expect((await feet(page)).map((foot) => [foot.main, foot.fixed, foot.shown])).toEqual([
      ["Speichern", false, false],
      ["Kontakt speichern", true, true],
    ]);
    await page.evaluate(() => window.__foot.detail(false));
    await settled(page);
    expect((await feet(page)).map((foot) => [foot.main, foot.fixed, foot.position])).toEqual([["Speichern", true, "fixed"]]);
    // back on a wide screen the foot follows the content, nothing floats or waits
    await page.setViewportSize({ width: 1440, height: 800 });
    await settled(page);
    const back = await place(page);
    expect((await feet(page)).map((foot) => [foot.main, foot.fixed])).toEqual([["Speichern", false]]);
    expect(back.position).toBe("static");
    expect(Math.abs(back.top - back.lastBottom)).toBeLessThanOrEqual(0.5);
    expect(await stack(page)).toEqual(expect.objectContaining({ room: "", bar: "" }));
    // the column keeps its end fade and leaves no room under its end
    expect(await page.evaluate(() => getComputedStyle(document.querySelector(".k2-split > .k2-pane > .k2-scroll")!).maskImage)).not.toBe(
      "none",
    );
    expect(await page.evaluate(() => getComputedStyle(document.querySelector(".k2-pane > .k2-scroll")!, "::after").content)).toBe("none");
  });
});

test("on the phone the marked foot stays fixed when the order of two forms turns round, with no pane coming or going", async () => {
  await open(390, { layout: "reorder" }, async (page) => {
    const fixed = async () => (await feet(page)).filter((foot) => foot.fixed).map((foot) => foot.main);
    expect(await fixed()).toEqual(["Kontakt speichern"]);
    // the panes keep their elements: a tag on one survives the turn, so no pane came or went
    await page.evaluate(() => document.querySelector('.k2-pane[aria-label="Neuer Lieferant"]')!.setAttribute("data-test-kept", ""));
    await page.evaluate(() => window.__foot.reverse());
    await settled(page);
    // the same panes in the other order: the marked foot stays the fixed one, first now
    expect(
      await page.evaluate(() =>
        [...document.querySelectorAll(".k2-split > .k2-pane")].map((pane) => [
          pane.getAttribute("aria-label"),
          pane.hasAttribute("data-test-kept"),
        ]),
      ),
    ).toEqual([
      ["Ansprechpartner", false],
      ["Neuer Lieferant", true],
    ]);
    expect(await fixed()).toEqual(["Kontakt speichern"]);
    // the other form's foot ends the page now: its buttons stand the 24 px and the 8 px of their own bar under them
    // above the fixed foot
    expect(await reach(page)).toEqual({ gap: 32, atEnd: true, onBottom: true });
  });
});

// round 3: what a pane around the marked form does with its own foot changes nothing about which foot stands fixed
test("on the phone an outer foot that comes and goes leaves the marked inner foot fixed", async () => {
  await open(390, { layout: "outerToggle" }, async (page) => {
    const fixed = async () => (await feet(page)).filter((foot) => foot.fixed).map((foot) => foot.main);
    expect(await fixed()).toEqual(["Speichern"]);
    await page.evaluate(() => window.__foot.detail(true));
    await settled(page);
    expect((await feet(page)).map((foot) => [foot.main, foot.fixed])).toEqual([
      ["Speichern", true],
      ["Liste speichern", false],
    ]);
    await page.evaluate(() => window.__foot.detail(false));
    await settled(page);
    expect(await fixed()).toEqual(["Speichern"]);
    expect((await stack(page)).fab).toBe(false);
  });
});

test("on the phone a field that takes the focus stands above the foot also where the main column scrolls (`top`)", async () => {
  await open(390, { layout: "split", top: true }, async (page) => {
    const field = page.getByRole("textbox", { name: "Zuletzt geprüft", exact: true });
    await field.focus();
    await settled(page);
    const box = await field.boundingBox();
    const foot = await page.evaluate(
      () =>
        [...document.querySelectorAll<HTMLElement>('[data-slot="foot"]')]
          .find((each) => getComputedStyle(each).position === "fixed")!
          .getBoundingClientRect()
          .toJSON() as DOMRect,
    );
    // the main column is what scrolled
    expect(await page.evaluate(() => document.querySelector(".k2-ws-main")!.scrollTop)).toBeGreaterThan(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(foot.y);
  });
});

test("on the phone an UnsavedBar of a list that gives way adds nothing to the fixed foot's stack", async () => {
  await open(390, { layout: "unsavedList" }, async (page) => {
    expect(
      await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[data-slot="foot"]')]
          .find((each) => getComputedStyle(each).position === "fixed")
          ?.getAttribute("data-foot-fixed"),
      ),
    ).toBe("");
    const foot = await place(page);
    await page.evaluate(() => window.__foot.toast());
    await page.locator(".k2-toast").waitFor();
    await settled(page);
    const toast = await page.locator(".k2-toast").evaluate((element) => element.getBoundingClientRect().bottom);
    expect(Math.round(foot.top - toast)).toBe(8);
  });
});

// The UnsavedBar of the foot's own pane stands on the foot while it shows: the foot says so (`data-foot-fixed="unsaved"`),
// and the stack holds it. When it hides (nothing changed any more) or goes, the foot and the stack follow at once.
test("on the phone the fixed foot follows the UnsavedBar of its own pane as it shows, hides and goes", async () => {
  await open(390, { unsaved: true }, async (page) => {
    await page.evaluate(() => window.__foot.toast());
    await page.locator(".k2-toast").waitFor();
    /** The fixed foot's `data-foot-fixed`, and what stands 8 px under the toast: the UnsavedBar or the foot. */
    const state = async () => {
      await settled(page);
      return page.evaluate(() => {
        const toast = [...document.querySelectorAll(".k2-toast")].at(-1)!.getBoundingClientRect().bottom;
        const bar = document.querySelector(".k2-scroll > .k2-unsaved");
        const foot = [...document.querySelectorAll<HTMLElement>('[data-slot="foot"]')].find(
          (each) => getComputedStyle(each).position === "fixed",
        )!;
        return {
          mark: foot.getAttribute("data-foot-fixed"),
          bar: bar !== null,
          under: Math.round((bar ?? foot).getBoundingClientRect().top - toast),
        };
      });
    };
    expect(await state()).toEqual({ mark: "unsaved", bar: true, under: 8 });
    await page.evaluate(() => window.__foot.changes(0));
    expect(await state()).toEqual({ mark: "", bar: false, under: 8 });
    await page.evaluate(() => window.__foot.changes(2));
    expect(await state()).toEqual({ mark: "unsaved", bar: true, under: 8 });
    await page.evaluate(() => window.__foot.unsaved(false));
    expect(await state()).toEqual({ mark: "", bar: false, under: 8 });
  });
});

// The app marks at most one foot a page shows; development says so once per workspace when it shows two, never as an
// error, and a marked list beside its marked detail is not two.
test("in development a second marked foot that shows is one console warning, and a list with its detail none", async () => {
  const twice: string[] = [];
  await open(
    390,
    { layout: "two", both: true },
    async (page) => {
      // both stand fixed on the same place: the app's mistake, which the warning names
      expect((await feet(page)).filter((foot) => foot.fixed)).toHaveLength(2);
      await settled(page);
    },
    twice,
  );
  expect(twice.filter((text) => text.includes("footFixed"))).toHaveLength(1);
  const listAndDetail: string[] = [];
  await open(
    390,
    { layout: "toggle" },
    async (page) => {
      await page.evaluate(() => window.__foot.detail(true));
      await settled(page);
      await page.evaluate(() => window.__foot.detail(false));
      await settled(page);
    },
    listAndDetail,
  );
  expect(listAndDetail.filter((text) => text.includes("footFixed"))).toEqual([]);
  // round 4: a second marked foot in a hidden pane says nothing until the pane shows again, then once
  const unhidden: string[] = [];
  await open(
    390,
    { layout: "two" },
    async (page) => {
      await page.evaluate(() => document.querySelector('.k2-pane[aria-label="Ansprechpartner"]')!.toggleAttribute("hidden", true));
      await page.evaluate(() => window.__foot.both(true));
      await settled(page);
      expect(unhidden.filter((text) => text.includes("footFixed"))).toEqual([]);
      await page.evaluate(() => document.querySelector('.k2-pane[aria-label="Ansprechpartner"]')!.toggleAttribute("hidden", false));
      await settled(page);
      expect(unhidden.filter((text) => text.includes("footFixed"))).toHaveLength(1);
    },
    unhidden,
  );
});
