import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Locator, Page } from "playwright";
import { launchHookMs, settled, touchTargetMin } from "../../../../../../../../../packages/ui/test/browser";
import { createScreenBrowser, phone, wide } from "../../../../../test/v2-screen-browser";
import { calendarOpener, calendarServer, changedElsewhere } from "./space-calendar.browser-server";

// The head of a Space's calendar holds the filter and the colors, and a line stands above it only while it has something to
// say: a filter that is set, or tasks that are overdue.
const screen = createScreenBrowser(resolve(import.meta.dir, "space-screen.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);
const open = calendarOpener(screen);

const WEEK = "cv=week&cd=2026-10-15";
const MONTH = "cv=month&cd=2026-10-15";
const LIST = "cv=list&cd=2026-10-15";
const filterButton = (tab: Page) => tab.getByRole("button", { name: /^(Filter entries|Einträge filtern)/ });
const colorButton = (tab: Page) => tab.getByRole("button", { name: /^(Color entries by|Einträge färben nach)/ });
const line = (tab: Page) => tab.locator(".sp-cal-line");
const reset = (tab: Page) => line(tab).getByRole("button", { name: "Reset" });
const statement = (tab: Page, sentence: string) => line(tab).getByRole("button", { name: `Edit filter ${sentence}` });
const overdue = (tab: Page, count: number) => line(tab).getByRole("link", { name: `${count} overdue` });
const entry = (tab: Page, name: string) => tab.getByRole("menuitemcheckbox", { name, exact: true });
const field = (tab: Page, name: string) => tab.getByRole("menuitem", { name: new RegExp(`^${name}`) });
const isMarked = (button: Locator) => button.evaluate((element) => getComputedStyle(element, "::before").content !== "none");
const hasFocus = (locator: Locator) => locator.evaluate((element) => element === document.activeElement);
const focusOn = async (locator: Locator) => {
  await locator.waitFor();
  const element = await locator.elementHandle();
  await locator
    .page()
    .waitForFunction((found) => found === document.activeElement, element)
    .catch(async (cause) => {
      const now = await locator.page().evaluate(() => document.activeElement?.outerHTML.slice(0, 200));
      throw new Error(`The focus is not on ${locator}, but on ${now}`, { cause });
    });
};
const param = (tab: Page, name: string) => new URL(tab.url()).searchParams.get(name);
/** Closes every menu that is open, a submenu first. */
const closeMenus = async (tab: Page) => {
  while (await tab.locator("[role=menu]").filter({ visible: true }).count()) {
    await tab.keyboard.press("Escape");
    await settled(tab);
  }
};
/** Where the calendar stands: its days, and how far below the upper edge an entry of it lies. */
const place = async (tab: Page, id?: string) => {
  await settled(tab);
  return tab.evaluate((id) => {
    const area = document.querySelector(".k2-tcal-area")!.getBoundingClientRect();
    const seen = id
      ? [...document.querySelectorAll(`.k2-tcal-area [data-entry="${id}"]`)]
          .map((element) => element.getBoundingClientRect())
          .find(({ top, left }) => top >= area.top && top < area.bottom && left >= area.left && left < area.right)
      : undefined;
    return { title: document.querySelector(".k2-tcal-head h2")!.textContent, below: seen && Math.round(seen.top - area.top) };
  }, id);
};
/** Everything a screen reader is told from now on. */
const listen = (tab: Page) =>
  tab
    .evaluate(() => {
      const said: string[] = [];
      Reflect.set(window, "said", said);
      new MutationObserver((changes) => {
        for (const { target, addedNodes } of changes) {
          const region = (target instanceof Element ? target : target.parentElement)?.closest("[aria-live], [role=status]");
          if (region) for (const node of addedNodes) if (node.textContent?.trim()) said.push(node.textContent.trim());
        }
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    })
    .then(() => () => tab.evaluate(() => [...(Reflect.get(window, "said") as string[])]));

describe("the head", () => {
  for (const view of [wide, phone])
    test(`${view.name}: without a filter and with nothing overdue nothing stands above it, and two quiet icons stand left of Today`, async () => {
      const { tab, context, errors } = await open(view, WEEK);
      try {
        expect(await line(tab).count()).toBe(0);
        const [pane, head] = [await tab.locator(".sp-cal").boundingBox(), await tab.locator(".k2-tcal").boundingBox()];
        expect(head!.y).toBe(pane!.y);
        const [filter, colors, today] = [
          await filterButton(tab).boundingBox(),
          await colorButton(tab).boundingBox(),
          await tab.locator(".k2-tcal-head").getByRole("button", { name: "Today" }).boundingBox(),
        ];
        expect(filter!.x + filter!.width).toBeLessThanOrEqual(colors!.x);
        expect(colors!.x + colors!.width).toBeLessThanOrEqual(today!.x);
        for (const button of [filterButton(tab), colorButton(tab)]) {
          expect(await button.innerText()).toBe("");
          expect(await button.evaluate((element) => getComputedStyle(element).borderTopWidth)).toBe("0px");
          expect(await isMarked(button)).toBe(false);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const [locale, address, filter, colors] of [
    ["en", "", "Filter entries", "Color entries by: Tags"],
    ["en", "&ctype=task", "Filter entries: 1 filter set", "Color entries by: Tags"],
    ["en", "&ctype=task&cpriority=high,low&ccolor=person", "Filter entries: 2 filters set", "Color entries by: Person"],
    ["de", "", "Einträge filtern", "Einträge färben nach: Tags"],
    ["de", "&ctype=task", "Einträge filtern: 1 Filter gesetzt", "Einträge färben nach: Tags"],
    ["de", "&ctype=task&cpriority=high,low&ccolor=status", "Einträge filtern: 2 Filter gesetzt", "Einträge färben nach: Status"],
  ] as const)
    test(`${locale}${address}: the names say what the icons do and what is set, and the tip says the same`, async () => {
      const { tab, context, errors } = await open(wide, `${WEEK}${address}`, calendarServer(), "usual", locale);
      try {
        for (const [button, name] of [
          [filterButton(tab), filter],
          [colorButton(tab), colors],
        ] as const) {
          expect(await button.getAttribute("aria-label")).toBe(name);
          await button.hover();
          await tab.getByRole("tooltip", { name }).or(tab.locator("[data-k2-part=Tooltip], .k2-tip").getByText(name)).first().waitFor();
        }
        expect(await isMarked(filterButton(tab))).toBe(address !== "");
        expect(await isMarked(colorButton(tab))).toBe(address.includes("ccolor"));
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("a reader of the Space gets both choices, and a Space without a task has no line", async () => {
    for (const state of ["usual", "empty"] as const) {
      const { tab, context, errors } = await open(wide, `${WEEK}&reader`, calendarServer(state), state);
      try {
        await filterButton(tab).waitFor();
        await colorButton(tab).waitFor();
        expect(await line(tab).count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("from 1440 px to 320 px, also in German, no control lies on another or outside, and the title gives way first", async () => {
    // 720 px is a page of 1440 px at 200 %, 195 px would be a phone at 200 %, which the calendar shows as 320 px.
    for (const width of [1440, 1024, 720, 640, 390, 320]) {
      const touch = width < 640;
      // The German words are the longer ones; a phone has the least room for either.
      for (const locale of touch ? ["en", "de"] : ["de"]) {
        const server = calendarServer();
        server.control.overdue = 12;
        const { tab, context } = await open(
          { width, height: 844, touch, name: `${width}` },
          `${MONTH}&ctype=task&cpriority=urgent,high&overdue=12`,
          server,
          "usual",
          locale,
        );
        try {
          const boxes = await tab.evaluate(() => {
            const shown = (selector: string) =>
              [...document.querySelectorAll<HTMLElement>(selector)]
                .filter((element) => element.checkVisibility() && element.getBoundingClientRect().width > 0)
                .map((element) => {
                  const { left, top, right, bottom } = element.getBoundingClientRect();
                  return { name: element.getAttribute("aria-label") ?? element.textContent, left, top, right, bottom };
                });
            return {
              controls: [
                ...shown(".k2-tcal-head button:not(.k2-tcal-step)"),
                ...shown(".sp-cal-line :is(.sp-cal-late, .k2-stmt, .k2-fbar-reset)"),
              ],
              title: document.querySelector(".k2-tcal-heading")!.getBoundingClientRect().right,
              pane: document.querySelector(".sp-cal")!.getBoundingClientRect().toJSON() as DOMRect,
            };
          });
          const { controls, title, pane } = boxes;
          expect({ width, locale, found: controls.length >= 8 }).toEqual({ width, locale, found: true });
          for (const [at, one] of controls.entries()) {
            const inside = one.left >= pane.left - 0.5 && one.right <= pane.right + 0.5;
            expect({ width, locale, name: one.name, inside }).toEqual({ width, locale, name: one.name, inside: true });
            for (const other of controls.slice(at + 1)) {
              const apart =
                one.right <= other.left + 0.5 ||
                other.right <= one.left + 0.5 ||
                one.bottom <= other.top + 0.5 ||
                other.bottom <= one.top + 0.5;
              expect({ width, locale, pair: [one.name, other.name], apart }).toEqual({
                width,
                locale,
                pair: [one.name, other.name],
                apart: true,
              });
            }
          }
          expect(title).toBeLessThanOrEqual(controls[0]!.left + 0.5);
        } finally {
          await context.close();
        }
      }
    }
  }, 120_000);
});

describe("the filter", () => {
  test("mouse: the menu stays open while several are ticked; the line comes when it closes, and the calendar keeps its week and hour", async () => {
    const { tab, context, errors } = await open(wide, WEEK);
    try {
      const before = await place(tab, "Item14");
      expect(before.below).toBeGreaterThan(0);
      await filterButton(tab).click();
      for (const group of ["Common", "More"]) await tab.getByRole("menu").getByText(group, { exact: true }).waitFor();
      for (const name of ["Kind", "Assignment", "Priority", "Status", "Tags"]) await field(tab, name).waitFor();
      await field(tab, "Status").click();
      await entry(tab, "To do").click();
      await tab.waitForURL(/ccolumns=/);
      await entry(tab, "In progress").click();
      await tab.waitForURL((url) => url.searchParams.get("ccolumns")?.split(",").length === 2);
      for (const name of ["To do", "In progress"]) expect(await entry(tab, name).getAttribute("aria-checked")).toBe("true");
      expect(await line(tab).count()).toBe(0);
      await closeMenus(tab);
      await statement(tab, "Status is To do or In progress").waitFor();
      expect(
        await line(tab)
          .getByText(/^\d+ entr(y|ies)$/)
          .count(),
      ).toBe(1);
      expect(await line(tab).getByRole("link").count()).toBe(0);
      expect(await filterButton(tab).getAttribute("aria-label")).toBe("Filter entries: 1 filter set");
      expect(await hasFocus(filterButton(tab))).toBe(true);
      expect(await place(tab, "Item14")).toEqual(before);
      // A choice of one takes the other's place, and the same press takes it back.
      await filterButton(tab).click();
      await field(tab, "Kind").click();
      await entry(tab, "Events").click();
      await tab.waitForURL(/ctype=event/);
      await entry(tab, "Deadlines").click();
      await tab.waitForURL(/ctype=task/);
      expect(await entry(tab, "Events").getAttribute("aria-checked")).toBe("false");
      await entry(tab, "Deadlines").click();
      await tab.waitForURL((url) => !url.searchParams.has("ctype"));
      await closeMenus(tab);
      expect(await line(tab).locator(".k2-stmt").count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("keys: the menu opens, ticks and closes, and the focus is back at the icon although the line came", async () => {
    const { tab, context, errors } = await open(wide, WEEK);
    try {
      await filterButton(tab).focus();
      await tab.keyboard.press("Enter");
      await field(tab, "Kind").waitFor();
      await tab.keyboard.press("End");
      await focusOn(field(tab, "Tags"));
      await tab.keyboard.press("ArrowUp");
      await focusOn(field(tab, "Status"));
      await tab.keyboard.press("ArrowRight");
      await focusOn(entry(tab, "To do"));
      await tab.keyboard.press("Space");
      await tab.waitForURL(/ccolumns=/);
      await focusOn(entry(tab, "To do"));
      await closeMenus(tab);
      await statement(tab, "Status is To do").waitFor();
      await focusOn(filterButton(tab));
      // The colors: the next stop, one choice, and the menu closes with it.
      await tab.keyboard.press("Tab");
      await focusOn(colorButton(tab));
      await tab.keyboard.press("Enter");
      await tab.getByRole("menuitemradio", { name: "Person" }).waitFor();
      await tab.keyboard.press("End");
      await tab.keyboard.press("Enter");
      await tab.waitForURL(/ccolor=person/);
      await focusOn(colorButton(tab));
      expect(await colorButton(tab).getAttribute("aria-label")).toBe("Color entries by: Person");
      expect(await isMarked(colorButton(tab))).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("touch: both choices open as a sheet, take several, and the line wraps so that everything in it can be tapped", async () => {
    const server = calendarServer();
    server.control.overdue = 3;
    const { tab, context, errors } = await open(phone, `${MONTH}&overdue=3`, server);
    try {
      await filterButton(tab).tap();
      await field(tab, "Priority").tap();
      await entry(tab, "Urgent").tap();
      await entry(tab, "High").tap();
      await tab.waitForURL((url) => url.searchParams.get("cpriority")?.split(",").length === 2);
      await closeMenus(tab);
      await statement(tab, "Priority is Urgent or High").waitFor();
      await colorButton(tab).tap();
      await tab.getByRole("menuitemradio", { name: "Status" }).tap();
      await tab.waitForURL(/ccolor=status/);
      await settled(tab);
      for (const control of [overdue(tab, 3), reset(tab), statement(tab, "Priority is Urgent or High")]) {
        const box = await control.boundingBox();
        expect(box!.x >= 0 && box!.x + box!.width <= phone.width).toBe(true);
      }
      expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
      // The statement opens the filter to change it, and the line waits below it.
      await statement(tab, "Priority is Urgent or High").tap();
      const sheet = tab.getByRole("dialog").filter({ visible: true });
      await sheet.getByRole("option", { name: "Urgent" }).tap();
      await sheet.getByRole("option", { name: "High" }).tap();
      await tab.waitForURL((url) => !url.searchParams.has("cpriority"));
      await sheet.waitFor();
      await tab.keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });
      expect(await line(tab).locator(".k2-stmt").count()).toBe(0);
      await overdue(tab, 3).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the last filter goes from the line: the line goes with it, the calendar stays, and the focus goes to the filter in the head", async () => {
    const ways: Record<string, (tab: Page) => Promise<void>> = {
      "× with the keys": async (tab) => {
        await line(tab).getByRole("button", { name: "Remove filter Status" }).focus();
        await tab.keyboard.press("Enter");
      },
      "× with the mouse": (tab) => line(tab).getByRole("button", { name: "Remove filter Status" }).click(),
      Reset: (tab) => reset(tab).click(),
      "the editor": async (tab) => {
        await statement(tab, "Status is To do").click();
        await tab.getByRole("option", { name: "To do" }).click();
        await tab.waitForURL((url) => !url.searchParams.has("ccolumns"));
        await settled(tab);
        // The editor stays, and so does the line it belongs to.
        await tab.getByRole("option", { name: "To do" }).waitFor();
        expect(await line(tab).count()).toBe(1);
        await tab.keyboard.press("Escape");
      },
    };
    for (const [way, clear] of Object.entries(ways)) {
      const { tab, context, errors } = await open(wide, `${WEEK}&ccolumns=Col001`);
      try {
        const before = await place(tab, "Item14");
        await clear(tab);
        await line(tab).waitFor({ state: "detached" });
        await focusOn(filterButton(tab));
        expect({ way, ...(await place(tab, "Item14")) }).toEqual({ way, ...before });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  test("one of two filters goes, and the focus goes to the other one", async () => {
    const { tab, context, errors } = await open(wide, `${WEEK}&cpriority=high&ccolumns=Col001`);
    try {
      await line(tab).getByRole("button", { name: "Remove filter Status" }).focus();
      await tab.keyboard.press("Enter");
      await focusOn(statement(tab, "Priority is High"));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a filter that leaves nothing says so in the line, and Reset brings the entries back", async () => {
    const server = calendarServer();
    server.control.keeps = (_item, href) => !href.searchParams.has("ctype");
    const { tab, context, errors } = await open(wide, `${WEEK}&cf=2026-10-12`, server);
    try {
      await filterButton(tab).click();
      await field(tab, "Kind").click();
      await entry(tab, "Events").click();
      await tab.waitForURL(/ctype=event/);
      await closeMenus(tab);
      await line(tab).getByText("Nothing here with this filter").waitFor();
      expect(param(tab, "cd")).toBe("2026-10-15");
      await reset(tab).click();
      await line(tab).waitFor({ state: "detached" });
      await tab.locator('[data-entry="Item14"]').first().waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // Each row: the address, and the words for its five fields in English and in German.
  const LONG_TAG = "Deliveries that need a signature from the customer";
  const LONG_STATUS = "Returned because something in the delivery was missing";
  const ids = (kind: "Tag" | "Col", ...numbers: number[]) => numbers.map((number) => `${kind}${String(number).padStart(3, "0")}`).join(",");
  const choices = {
    "one long value": {
      address: `ctype=task&cassigned=unassigned&cpriority=urgent&ccolumns=${ids("Col", 8)}&ctags=${ids("Tag", 9)}`,
      en: { Kind: "Deadlines", Assignment: "Unassigned", Priority: "Urgent", Status: LONG_STATUS, Tags: LONG_TAG },
      de: { Art: "Fällige Aufgaben", Zuständigkeit: "Nicht zugewiesen", Priorität: "Dringend", Status: LONG_STATUS, Tags: LONG_TAG },
    },
    "three and four values": {
      address: `ctype=event&cassigned=assigned&cpriority=urgent,high,low&ccolumns=${ids("Col", 1, 2, 3, 4)}&ctags=${ids("Tag", 1, 2, 3, 4)}`,
      en: {
        Kind: "Events",
        Assignment: "Assigned",
        Priority: "Urgent, High or Low",
        Status: "To do, In progress or 2 more",
        Tags: "Warehouse, Purchasing or 2 more",
      },
      de: {
        Art: "Termine",
        Zuständigkeit: "Zugewiesen",
        Priorität: "Dringend, Hoch oder Niedrig",
        Status: "To do, In progress oder 2 weitere",
        Tags: "Warehouse, Purchasing oder 2 weitere",
      },
    },
    "five and eight values": {
      address: `ctype=task&cassigned=me&cpriority=urgent,high,medium,low&ccolumns=${ids("Col", 1, 2, 3, 4, 5)}&ctags=${ids("Tag", 1, 2, 3, 4, 5, 6, 7, 8)}`,
      en: {
        Kind: "Deadlines",
        Assignment: "Me",
        Priority: "Urgent, High or 2 more",
        Status: "To do, In progress or 3 more",
        Tags: "Warehouse, Purchasing or 6 more",
      },
      de: {
        Art: "Fällige Aufgaben",
        Zuständigkeit: "Mir",
        Priorität: "Dringend, Hoch oder 2 weitere",
        Status: "To do, In progress oder 3 weitere",
        Tags: "Warehouse, Purchasing oder 6 weitere",
      },
    },
    "long values": {
      address: `ccolumns=${ids("Col", 8, 7)}&ctags=${ids("Tag", 9, 10, 1, 2)}`,
      en: {
        Status: `${LONG_STATUS} or Waits for a second offer from another supplier`,
        Tags: `${LONG_TAG}, Returns that wait for an answer from the supplier or 2 more`,
      },
      de: {
        Status: `${LONG_STATUS} oder Waits for a second offer from another supplier`,
        Tags: `${LONG_TAG}, Returns that wait for an answer from the supplier oder 2 weitere`,
      },
    },
  };
  for (const [amount, { address, ...words }] of Object.entries(choices))
    for (const view of [wide, phone])
      for (const locale of ["en", "de"] as const)
        test(`${view.name} ${locale}, ${amount}: every field of the menu keeps its name, and says what is chosen as the line does`, async () => {
          const { tab, context, errors } = await open(view, `${MONTH}&many&${address}`, calendarServer(), "usual", locale);
          try {
            const said = (await line(tab).locator(".k2-stmt-b").allTextContents()).map((text) => text.replaceAll(/\s+/g, " ").trim());
            expect(await line(tab).evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
            for (const [name, value] of Object.entries(words[locale])) {
              expect(said.find((text) => text.startsWith(`${name} `))).toEndWith(` ${value}`);
              await filterButton(tab).click();
              const row = field(tab, name);
              const readable = async () => {
                await settled(tab);
                const seen = await row.evaluate((element) => {
                  const label = element.querySelector(".k2-mi-label")!;
                  const last = element.querySelector(":scope > .k2-icon:last-child")!.getBoundingClientRect();
                  return {
                    name: label.textContent,
                    whole: label.clientWidth > 0 && label.scrollWidth <= label.clientWidth,
                    value: element.querySelector(".k2-mi-meta")!.textContent,
                    wider: element.scrollWidth - element.clientWidth,
                    arrow: last.width > 0 && last.right <= element.getBoundingClientRect().right,
                  };
                });
                expect(seen).toEqual({ name, whole: true, value, wider: 0, arrow: true });
              };
              await readable();
              // On a phone the row is the head of the open list.
              await row.click();
              await tab.getByRole("menuitemcheckbox").first().waitFor();
              await readable();
              await closeMenus(tab);
            }
            expect(errors).toEqual([]);
          } finally {
            await context.close();
          }
        }, 60_000);

  /** From the list to a day, then to the events alone, colored by status: Back leads to the list without either. */
  const chooseOnADay = async (tab: Page) => {
    await tab.getByRole("button", { name: /^Thursday, October 22/ }).click();
    await tab.waitForURL(/cv=day/);
    await filterButton(tab).click();
    await field(tab, "Kind").click();
    await entry(tab, "Events").click();
    await tab.waitForURL(/ctype=event/);
    await closeMenus(tab);
    await colorButton(tab).click();
    await tab.getByRole("menuitemradio", { name: "Status" }).click();
    await tab.waitForURL(/ccolor=status/);
  };
  /** A task of the fixture: the events alone leave it out. */
  const task = (tab: Page) => tab.locator('[data-entry="Item13"]');
  const loading = (tab: Page) => tab.locator("html[data-nav-pending]");

  test("a reload and a shared address show the same, and Back and Forward bring filter and colors with them", async () => {
    const { tab, context, errors } = await open(wide, LIST);
    try {
      await chooseOnADay(tab);
      const shows = async () => {
        await statement(tab, "Kind is Events").waitFor();
        expect(await filterButton(tab).getAttribute("aria-label")).toBe("Filter entries: 1 filter set");
        expect(await colorButton(tab).getAttribute("aria-label")).toBe("Color entries by: Status");
      };
      await shows();
      await tab.goBack();
      await line(tab).waitFor({ state: "detached" });
      expect(await filterButton(tab).getAttribute("aria-label")).toBe("Filter entries");
      expect(await colorButton(tab).getAttribute("aria-label")).toBe("Color entries by: Tags");
      await tab.goForward();
      await shows();
      await tab.reload();
      await tab.waitForSelector('body[data-ready="true"]');
      await shows();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Back and Forward change the colors in the same step as the filter, before the entries are there", async () => {
    const server = calendarServer();
    const { tab, context, errors } = await open(wide, LIST, server);
    try {
      await chooseOnADay(tab);
      await statement(tab, "Kind is Events").waitFor();
      const back = Promise.withResolvers<void>();
      server.control.holdReads = back.promise;
      await tab.goBack();
      await line(tab).waitFor({ state: "detached" });
      expect(await colorButton(tab).getAttribute("aria-label")).toBe("Color entries by: Tags");
      expect(await loading(tab).count()).toBe(1);
      expect(await task(tab).count()).toBe(0);
      back.resolve();
      await task(tab).first().waitFor();
      const forward = Promise.withResolvers<void>();
      server.control.holdReads = forward.promise;
      await tab.goForward();
      await statement(tab, "Kind is Events").waitFor();
      expect(await colorButton(tab).getAttribute("aria-label")).toBe("Color entries by: Status");
      expect(await loading(tab).count()).toBe(1);
      forward.resolve();
      await loading(tab).waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("when the entries of Back cannot load, filter and colors go back together, and Retry brings both", async () => {
    const server = calendarServer();
    const { tab, context } = await open(wide, LIST, server);
    try {
      await chooseOnADay(tab);
      await statement(tab, "Kind is Events").waitFor();
      const answer = Promise.withResolvers<void>();
      server.control.holdReads = answer.promise;
      await tab.goBack();
      await line(tab).waitFor({ state: "detached" });
      server.control.failing = true;
      answer.resolve();
      await statement(tab, "Kind is Events").waitFor();
      expect(await colorButton(tab).getAttribute("aria-label")).toBe("Color entries by: Status");
      expect([param(tab, "ctype"), param(tab, "ccolor")]).toEqual(["event", "status"]);
      const retried = Promise.withResolvers<void>();
      server.control.holdReads = retried.promise;
      server.control.failing = false;
      await tab.locator("[data-k2-part=Toast]").getByRole("button", { name: "Try again" }).click();
      await line(tab).waitFor({ state: "detached" });
      expect(await colorButton(tab).getAttribute("aria-label")).toBe("Color entries by: Tags");
      retried.resolve();
      await task(tab).first().waitFor();
      await loading(tab).waitFor({ state: "detached" });
      expect([param(tab, "ctype"), param(tab, "ccolor")]).toEqual([null, null]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a color chosen while another filter loads shows at once", async () => {
    const server = calendarServer();
    const { tab, context, errors } = await open(wide, WEEK, server);
    try {
      const answer = Promise.withResolvers<void>();
      server.control.holdReads = answer.promise;
      await filterButton(tab).click();
      await field(tab, "Kind").click();
      await entry(tab, "Events").click();
      await closeMenus(tab);
      await colorButton(tab).click();
      await tab.getByRole("menuitemradio", { name: "Status" }).click();
      await closeMenus(tab);
      expect(await loading(tab).count()).toBe(1);
      expect(await colorButton(tab).getAttribute("aria-label")).toBe("Color entries by: Status");
      answer.resolve();
      await loading(tab).waitFor({ state: "detached" });
      expect([param(tab, "ctype"), param(tab, "ccolor")]).toEqual(["event", "status"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});

describe("what is overdue", () => {
  test("stands alone in the line and leads to the list; with a filter both stand in one line", async () => {
    const server = calendarServer();
    server.control.overdue = 3;
    const { tab, context, errors } = await open(wide, `${WEEK}&overdue=3`, server);
    try {
      const href = new URL((await overdue(tab, 3).getAttribute("href"))!, "https://cloud.example.test");
      expect([href.pathname, href.searchParams.get("view")]).toEqual(["/app/spaces/Space1", "list"]);
      expect((await line(tab).innerText()).trim()).toBe("3 overdue");
      expect((await line(tab).boundingBox())!.height).toBe(44);
      await filterButton(tab).click();
      await field(tab, "Priority").click();
      await entry(tab, "High").click();
      await tab.waitForURL(/cpriority=high/);
      await closeMenus(tab);
      await statement(tab, "Priority is High").waitFor();
      await overdue(tab, 3).waitFor();
      expect((await line(tab).boundingBox())!.height).toBe(44);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const [name, address, id] of [
    ["week", WEEK, "Item14"],
    ["month", MONTH, undefined],
    ["list", LIST, "Item14"],
  ] as const)
    test(`${name}: becomes so and is done while the page is open; the calendar keeps its place and the focus`, async () => {
      const server = calendarServer();
      const { tab, context, errors } = await open(wide, address, server);
      try {
        await tab.locator(".k2-tcal-area").hover();
        // The upper edge stands where the person rolled it, not where the calendar opened.
        if (name !== "month") await tab.mouse.wheel(0, name === "week" ? 60 : 24);
        const before = await place(tab, id);
        if (id) expect(before.below).toBeDefined();
        await filterButton(tab).focus();
        const focused = await tab.evaluate(() => document.activeElement!.getAttribute("aria-label"));
        const at = [param(tab, "cd"), param(tab, "cf"), param(tab, "ct")];
        server.control.overdue = 2;
        await changedElsewhere(tab);
        await overdue(tab, 2).waitFor();
        expect(await place(tab, id)).toEqual(before);
        server.control.overdue = 1;
        await changedElsewhere(tab);
        await overdue(tab, 1).waitFor();
        server.control.overdue = 0;
        await changedElsewhere(tab);
        await line(tab).waitFor({ state: "detached" });
        expect(await place(tab, id)).toEqual(before);
        expect(await tab.evaluate(() => document.activeElement!.getAttribute("aria-label"))).toBe(focused);
        expect(param(tab, "cd")).toBe(at[0]!);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("is done while its link has the focus: the focus goes to the filter in the head", async () => {
    const server = calendarServer();
    server.control.overdue = 1;
    const { tab, context, errors } = await open(wide, `${WEEK}&overdue=1`, server);
    try {
      await overdue(tab, 1).focus();
      server.control.overdue = 0;
      await changedElsewhere(tab);
      await line(tab).waitFor({ state: "detached" });
      await focusOn(filterButton(tab));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("comes while an event is in the hand: the line waits, and the event lands where the person sees it", async () => {
    const server = calendarServer();
    const { tab, context, errors } = await open(wide, WEEK, server);
    try {
      const area = (await tab.locator(".k2-tcal-area").boundingBox())!;
      const event = tab.locator('[data-front] [data-entry="Item14"]').first();
      const box = (await event.boundingBox())!;
      const day = (await tab.locator('[data-front] > .k2-tcal-hour-day[data-day="2026-10-15"]').boundingBox())!;
      const [x, y] = [box.x + box.width * 0.6, box.y + 14];
      await tab.mouse.move(x, y);
      await tab.mouse.down();
      await tab.mouse.move(x, y + day.height / 24, { steps: 6 });
      server.control.overdue = 2;
      const reads = server.reads.length;
      await changedElsewhere(tab);
      while (server.reads.length === reads) await Bun.sleep(20); // real clock: the page asks in its own time, and the test's limit ends it
      await settled(tab);
      expect(await line(tab).count()).toBe(0);
      expect((await tab.locator(".k2-tcal-area").boundingBox())!.y).toBe(area.y);
      await tab.mouse.up();
      await overdue(tab, 2).waitFor();
      while (server.writes.length === 0) await Bun.sleep(20); // real clock: the page saves in its own time, and the test's limit ends it
      expect(server.writes[0]!.body).toMatchObject({ startsAt: "2026-10-16T09:00:00.000Z", endsAt: "2026-10-16T10:30:00.000Z" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("begins at midnight while the page stays open", async () => {
    const server = calendarServer();
    const { tab, context } = await open(wide, WEEK, server);
    try {
      // The minute that the page looks for a new day is short here.
      await tab.addInitScript(() => {
        const real = window.setInterval;
        const quick = (run: TimerHandler, wait?: number, ...rest: unknown[]) => real(run, wait === 60_000 ? 100 : wait, ...rest);
        Reflect.set(window, "setInterval", quick);
      });
      await tab.reload();
      await tab.waitForSelector('body[data-ready="true"]');
      await settled(tab);
      expect(await line(tab).count()).toBe(0);
      server.control.overdue = 1;
      await tab.evaluate(() => {
        const Before = Date;
        const now = Before.now() + 86_400_000;
        window.Date = new Proxy(Before, {
          construct: (date, args) => new date(...((args.length > 0 ? args : [now]) as [number])),
          get: (date, key) => (key === "now" ? () => now : Reflect.get(date, key)),
        });
      });
      await overdue(tab, 1).waitFor();
    } finally {
      await context.close();
    }
  }, 60_000);
});

describe("what a screen reader hears", () => {
  const FREE = "No entries on the days in view";

  test("days without entries are told once, when the picture rests, not for every week that rolls past", async () => {
    const { tab, context, errors } = await open(wide, WEEK, calendarServer("empty"), "empty");
    try {
      const said = await listen(tab);
      await tab.waitForFunction((free) => (Reflect.get(window, "said") as string[]).includes(free), FREE);
      const next = tab.getByRole("button", { name: "Next week" });
      for (let week = 0; week < 5; week++) await next.click();
      await tab.waitForFunction((free) => (Reflect.get(window, "said") as string[]).filter((text) => text === free).length === 2, FREE);
      await Bun.sleep(1500); // fixed wait: nothing more may come
      expect((await said()).filter((text) => text === FREE)).toHaveLength(2);
      expect(await line(tab).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a filter tells how many entries it leaves, or that nothing is left, once each", async () => {
    const { tab, context, errors } = await open(wide, WEEK);
    try {
      const said = await listen(tab);
      const told = async () => (await said()).filter((text) => /entr|Nothing/.test(text));
      await filterButton(tab).click();
      await field(tab, "Status").click();
      await entry(tab, "To do").click();
      await tab.waitForFunction(() => (Reflect.get(window, "said") as string[]).some((text) => /^\d+ entr(y|ies)$/.test(text)));
      expect(await told()).toHaveLength(1);
      await closeMenus(tab);
      await filterButton(tab).click();
      await field(tab, "Priority").click();
      await entry(tab, "Low").click();
      await tab.waitForFunction(() => (Reflect.get(window, "said") as string[]).includes("Nothing here with this filter"));
      await Bun.sleep(1500); // fixed wait: nothing more may come
      expect((await told()).filter((text) => text.startsWith("Nothing"))).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});

test("a finger finds both icons in a touch workspace", async () => {
  const { tab, context } = await open({ width: 1024, height: 768, touch: true, name: "tablet" }, WEEK);
  try {
    for (const button of [filterButton(tab), colorButton(tab)]) {
      const box = (await button.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(touchTargetMin);
    }
  } finally {
    await context.close();
  }
}, 60_000);
