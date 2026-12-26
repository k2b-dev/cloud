import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-pager.client";
import { measureV2Layout } from "./testing";

// Paging from a record's head (RecordHead pager, test/v2-record-pager.client.tsx): "‹ 3 von 17 ›" before the deeds,
// "3 von 17" leads to the list, on the phone only the two symbols; ← and → page, but not in a field, a menu or a part
// with arrows of its own, not with a modifier and never on a held key; a first or last record keeps its step,
// disabled, and nothing in the head moves from record to record. The line of a head that scrolled away carries it too.

const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-record-pager.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (
  width: number,
  run: (page: Page) => Promise<void>,
  scrolls = false,
  two = false,
  nested?: "inner-late" | "outer-late",
) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    if (scrolls) await page.evaluate(() => (window.__k2HeadScrolls = true));
    if (two) await page.evaluate(() => (window.__k2TwoRecords = true));
    if (nested) await page.evaluate((order) => (window.__k2Nested = order), nested);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const pages = (page: Page) => page.evaluate(() => window.__k2Pages!.splice(0));

/** Where the pager's parts and the deeds stand, and what they say. */
const read = (page: Page) =>
  page.evaluate(() => {
    const pager = document.querySelector<HTMLElement>(".k2-pager")!;
    const box = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return [rect.x, rect.y, rect.width, rect.height].map(Math.round).join(" ");
    };
    const at = pager.querySelector<HTMLElement>(".k2-pager-at")!;
    const steps = [...pager.querySelectorAll<HTMLElement>(".k2-btn")];
    return {
      name: pager.getAttribute("aria-label"),
      at: at.checkVisibility() ? { text: at.textContent, label: at.getAttribute("aria-label"), href: at.getAttribute("href") } : null,
      steps: steps.map((step) => ({
        label: step.getAttribute("aria-label"),
        href: step.getAttribute("href"),
        disabled: step.matches(":disabled, [aria-disabled='true']"),
        box: box(step),
      })),
      pager: box(pager),
      // the pager stands first at the end of the head, before the deeds, on their line
      beforeDeeds:
        pager.parentElement!.firstElementChild === pager &&
        !!pager.nextElementSibling &&
        pager.getBoundingClientRect().right <= pager.nextElementSibling.getBoundingClientRect().left &&
        Math.abs(
          pager.getBoundingClientRect().top +
            pager.getBoundingClientRect().height / 2 -
            (pager.nextElementSibling.getBoundingClientRect().top + pager.nextElementSibling.getBoundingClientRect().height / 2),
        ) <= 1,
      deeds: [...document.querySelectorAll(".k2-ohead-end > :not(.k2-pager), .k2-ohead-name")].map(box),
    };
  });

test("1440 px: ‹ 3 von 17 › before the deeds, the place a link to the list", async () => {
  await withPage(1440, async (page) => {
    const found = await read(page);
    expect(found.name).toBe("Datensätze");
    expect(found.at).toEqual({ text: "3von 17", label: "3 von 17, zur Liste", href: "#liste" });
    expect(found.steps.map(({ label, href, disabled }) => ({ label, href, disabled }))).toEqual([
      { label: "Vorheriger", href: "#el-2", disabled: false },
      { label: "Nächster", href: "#el-4", disabled: false },
    ]);
    expect(found.beforeDeeds).toBe(true);
    expect((await measureV2Layout(page)).problems).toEqual([]);
    await page.getByRole("link", { name: "3 von 17, zur Liste" }).click();
    expect(await pages(page)).toEqual(["#liste"]);
  });
}, 20_000);

test("390 px: only the two symbols stand", async () => {
  await withPage(390, async (page) => {
    const found = await read(page);
    expect(found.at).toBeNull();
    expect(found.steps.map((step) => step.label)).toEqual(["Vorheriger", "Nächster"]);
    expect((await measureV2Layout(page)).problems).toEqual([]);
    await page.getByRole("link", { name: "Nächster" }).click();
    expect(await pages(page)).toEqual(["#el-4"]);
  });
}, 20_000);

test("← and → page once per press, never on a held key, in a field, a menu or with a modifier", async () => {
  await withPage(1440, async (page) => {
    await page.getByText("Zwei Listen sind fertig").click();
    await page.keyboard.press("ArrowRight");
    expect(await pages(page)).toEqual(["#el-4"]);
    await page.keyboard.press("ArrowLeft");
    expect(await pages(page)).toEqual(["#el-3"]);
    // held: the first press pages, the repeats do not
    await page.keyboard.down("ArrowRight");
    await page.keyboard.down("ArrowRight");
    await page.keyboard.down("ArrowRight");
    await page.keyboard.up("ArrowRight");
    expect(await pages(page)).toEqual(["#el-4"]);
    // a modifier belongs to the browser (Alt+← is back) or to the field
    for (const key of ["Alt+ArrowLeft", "Shift+ArrowLeft", "Control+ArrowLeft", "Meta+ArrowLeft"]) await page.keyboard.press(key);
    expect(await pages(page)).toEqual([]);
    // a field moves its caret
    await page.getByRole("textbox", { name: "Notiz" }).focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowRight");
    expect(await pages(page)).toEqual([]);
    // an open menu moves through its entries
    await page.getByRole("button", { name: "Weitere Aktionen" }).click();
    await page.getByRole("menu").waitFor({ state: "visible" });
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowLeft");
    expect(await pages(page)).toEqual([]);
    await page.keyboard.press("Escape");
  });
}, 20_000);

// Each kind of control that a person moves through with the arrows keeps them: v2's Tabs (links without a tab role),
// a SegmentedControl of addresses (links), a field and an open Select's listbox. Only the page's arrows page.
test("arrows on a tab, a choice of addresses, a field or an open listbox never page", async () => {
  await withPage(1440, async (page) => {
    const press = async () => {
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowLeft");
    };
    await page.getByRole("link", { name: "Artikel" }).focus();
    await press();
    expect(await pages(page)).toEqual([]);
    await page.locator("[data-k2-part='SegmentedControl'] a").first().focus();
    await press();
    expect(await pages(page)).toEqual([]);
    await page.getByRole("textbox", { name: "Notiz" }).focus();
    await press();
    expect(await pages(page)).toEqual([]);
    await page.getByRole("combobox", { name: "Lager" }).click();
    await page.getByRole("listbox").waitFor({ state: "visible" });
    await press();
    expect(await pages(page)).toEqual([]);
    await page.keyboard.press("Escape");
    // the page itself still pages
    await page.getByText("Zwei Listen sind fertig").click();
    await page.keyboard.press("ArrowRight");
    expect(await pages(page)).toEqual(["#el-4"]);
    // a pager no person can reach takes no key: no unseen copy is pressed, neither one hidden by `visibility` (it keeps
    // its box) nor one without a box
    const unseen = await page.addStyleTag({ content: ".k2-pager { visibility: hidden !important; }" });
    await page.getByText("Zwei Listen sind fertig").click();
    await page.keyboard.press("ArrowRight");
    expect(await pages(page)).toEqual([]);
    await unseen.evaluate((style) => style.parentNode?.removeChild(style));
    await page.addStyleTag({ content: ".k2-pager { display: none !important; }" });
    await page.getByText("Zwei Listen sind fertig").click();
    await page.keyboard.press("ArrowRight");
    expect(await pages(page)).toEqual([]);
  });
}, 20_000);

// Two paged records side by side: the arrows page the one whose pane holds the focus; on the page itself, with two
// pagers, neither moves.
test("with two paged records, only the one in the focused pane moves", async () => {
  await withPage(
    1440,
    async (page) => {
      await page.getByRole("link", { name: "8 von 17, zur Liste" }).focus();
      await page.keyboard.press("ArrowRight");
      expect(await pages(page)).toEqual(["#b-9"]);
      await page.getByRole("link", { name: "3 von 17, zur Liste" }).focus();
      await page.keyboard.press("ArrowLeft");
      expect(await pages(page)).toEqual(["#el-2"]);
      // the focus on the page itself: two pagers, no owner
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await page.keyboard.press("ArrowRight");
      expect(await pages(page)).toEqual([]);
    },
    false,
    true,
  );
}, 20_000);

// A paged record inside another (a position in a delivery's pane): the arrows page the nearest paged record around the
// focus, whichever of the two pagers came first.
for (const order of ["inner-late", "outer-late"] as const)
  test(`with a paged record inside another (${order}), only the nearest one around the focus moves`, async () => {
    await withPage(
      1440,
      async (page) => {
        await page.evaluate(() => window.__k2MountLate!());
        await settled(page);
        expect(await page.locator(".k2-pager[data-keys]").count()).toBe(2);
        await page.getByRole("link", { name: "5 von 12, zur Liste" }).focus();
        await page.keyboard.press("ArrowRight");
        expect(await pages(page)).toEqual(["#p-6"]);
        await page.getByRole("link", { name: "3 von 17, zur Liste" }).focus();
        await page.keyboard.press("ArrowLeft");
        expect(await pages(page)).toEqual(["#el-2"]);
      },
      false,
      false,
      order,
    );
  }, 20_000);

// A key of an input method's composition belongs to the text being composed, never to the pager.
test("an arrow while an input method composes never pages", async () => {
  await withPage(1440, async (page) => {
    await page.getByRole("link", { name: "3 von 17, zur Liste" }).focus();
    const press = (composing: boolean) =>
      page.evaluate((isComposing) => {
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowRight", isComposing, bubbles: true, cancelable: true }),
        );
      }, composing);
    await press(true);
    expect(await pages(page)).toEqual([]);
    // the same key without a composition pages
    await press(false);
    expect(await pages(page)).toEqual(["#el-4"]);
  });
}, 20_000);

test("the first and the last record keep their step, disabled; nothing moves from 9 to 10", async () => {
  await withPage(1440, async (page) => {
    const place = async (index: number) => {
      await page.evaluate((to) => window.__k2Place!(to), index);
      await settled(page);
      return read(page);
    };
    const first = await place(1);
    expect(first.steps.map((step) => step.disabled)).toEqual([true, false]);
    await page.getByText("Zwei Listen sind fertig").click();
    await page.keyboard.press("ArrowLeft");
    expect(await pages(page)).toEqual([]);
    const last = await place(17);
    expect(last.steps.map((step) => step.disabled)).toEqual([false, true]);
    await page.keyboard.press("ArrowRight");
    expect(await pages(page)).toEqual([]);
    const nine = await place(9);
    const ten = await place(10);
    for (const found of [first, last, ten]) {
      expect(found.pager).toBe(nine.pager);
      expect(found.steps.map((step) => step.box)).toEqual(nine.steps.map((step) => step.box));
      expect(found.deeds).toEqual(nine.deeds);
    }
  });
}, 20_000);

test("where the head scrolled away, its line carries the pager and the keys reach that copy", async () => {
  await withPage(
    1440,
    async (page) => {
      await page.evaluate(() => {
        document.querySelector(".k2-pane > .k2-scroll")!.scrollTop = 4000;
      });
      await page.waitForSelector(".k2-pane[data-head-rolled]");
      await settled(page);
      const line = await page.evaluate(() => {
        const pager = document.querySelector<HTMLElement>(".k2-ohead-line .k2-pager")!;
        return {
          shows: pager.checkVisibility({ visibilityProperty: true }) && !pager.closest("[inert]"),
          text: pager.querySelector(".k2-pager-at")!.textContent,
          beforeDeeds: pager.parentElement!.firstElementChild === pager,
        };
      });
      expect(line).toEqual({ shows: true, text: "3von 17", beforeDeeds: true });
      await page.keyboard.press("ArrowRight");
      expect(await pages(page)).toEqual(["#el-4"]);
      await page.locator(".k2-ohead-line").getByRole("link", { name: "4 von 17, zur Liste" }).click();
      expect(await pages(page)).toEqual(["#liste"]);
      // the line name's own 15/20 (a head line's name, older than the pager) is no type role yet: left out here
      expect((await measureV2Layout(page)).problems.filter((problem) => !problem.endsWith("in b.k2-ohead-line-name"))).toEqual([]);
    },
    true,
  );
}, 20_000);

test("390 px, a head that scrolls away: the two symbols stand at the way back's end, before the deeds", async () => {
  await withPage(
    390,
    async (page) => {
      const found = await page.evaluate(() => {
        const pager = document.querySelector<HTMLElement>(".k2-ohead-line .k2-pager")!;
        const steps = [...pager.querySelectorAll<HTMLElement>(".k2-btn")];
        const back = document.querySelector<HTMLElement>(".k2-pane-back")!;
        const name = [...back.querySelectorAll<HTMLElement>("*")].reverse().find((part) => part.textContent === "Einlieferungen") ?? back;
        return {
          steps: steps.filter((step) => step.checkVisibility() && !step.closest("[inert]")).map((step) => step.getAttribute("aria-label")),
          at: pager.querySelector<HTMLElement>(".k2-pager-at")!.checkVisibility(),
          beforeDeeds:
            pager.parentElement!.firstElementChild === pager &&
            pager.getBoundingClientRect().right <= pager.nextElementSibling!.getBoundingClientRect().left,
          // the way back's name ends before the pager
          clear: name.getBoundingClientRect().right <= pager.getBoundingClientRect().left,
          // the head's own pager gives way to this one, as its deeds do
          headPager: document.querySelector<HTMLElement>(".k2-ohead-top .k2-pager")!.checkVisibility(),
        };
      });
      expect(found).toEqual({ steps: ["Vorheriger", "Nächster"], at: false, beforeDeeds: true, clear: true, headPager: false });
      await page.keyboard.press("ArrowRight");
      expect(await pages(page)).toEqual(["#el-4"]);
      await page.locator(".k2-ohead-line").getByRole("link", { name: "Nächster" }).click();
      expect(await pages(page)).toEqual(["#el-5"]);
    },
    true,
  );
}, 20_000);
