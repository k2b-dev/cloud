import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { hoverInPlace, launchHookMs, settled } from "../../../../../../ui/test/browser";
import { createScreenBrowser, phone, type View, wide } from "../../../../../test/v2-screen-browser";
import { spaceOpener } from "./space-screen.browser-open";
import { spaceScreenProps } from "./space-screen.fixture";

const screen = createScreenBrowser(resolve(import.meta.dir, "space-screen.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);
const open = spaceOpener(screen);
/** Keeps a picture under SPACES_SCREENSHOTS (a path from the repository root) when it is set. */
const shoot = async (tab: Page, name: string) => {
  if (process.env.SPACES_SCREENSHOTS)
    await tab.screenshot({ path: resolve(import.meta.dir, "../../../../../../..", process.env.SPACES_SCREENSHOTS, name) });
};

const PANE = '[data-k2-part="Pane"][data-detail]';
const heading = (tab: Page) => tab.locator(`${PANE} .it-dhead h2`);
const title = (tab: Page) => heading(tab).getByRole("textbox", { name: "Title", exact: true });
const said = (tab: Page) => tab.locator(`${PANE} .it-dhead [data-k2-part="Notice"]`);

/** The one done status of the Space. */
const DONE = "Col004";

/** The open item on a stand-in server that keeps its title, and refuses the next write with what `refuse` holds. */
const openItem = async (view: View, id: string, extra = "") => {
  const address = `/app/spaces/Space1?view=list&item=${id}${extra}`;
  const detail = spaceScreenProps(address).state.selectedItemDetail!;
  const writes: unknown[] = [];
  const refuse: Response[] = [];
  const opened = await open(view, address, "usual", {
    api: (url, route) => {
      if (url.pathname === `/api/spaces/Space1/items/${id}/detail`) return detail;
      if (url.pathname !== `/api/spaces/Space1/items/${id}` || route.request().method() !== "PATCH") return undefined;
      const body = route.request().postDataJSON();
      writes.push(body);
      const refusal = refuse.shift();
      if (refusal) return refusal;
      detail.item = { ...detail.item, ...(body.title === undefined ? {} : { title: body.title }) };
      // The server completes an item with a done status and reopens it with an open one.
      if (body.columnId)
        detail.item = { ...detail.item, columnId: body.columnId, completedAt: body.columnId === DONE ? "2026-10-15T07:00:00.000Z" : null };
      return detail.item;
    },
  });
  await title(opened.tab).waitFor();
  return { ...opened, detail, writes, refuse };
};

/** Where the words stand, and where what follows them starts: neither moves between reading and changing. */
const places = (tab: Page) =>
  heading(tab).evaluate((element) => {
    const words = document.createRange();
    words.selectNodeContents(element.querySelector(".it-h1-edit")!);
    const { x, y, width, height } = words.getBoundingClientRect();
    const facts = element.closest(".it-dhead")!.querySelector(".it-dfacts")!.getBoundingClientRect();
    return [x, y, width, height, facts.y, facts.x].map((value) => Math.round(value * 10) / 10);
  });
/** How strongly the pencil shows, and whether it covers a word. */
const pencil = (tab: Page) =>
  heading(tab).evaluate((element) => {
    const mark = element.querySelector(".it-h1-pen")!;
    const box = mark.getBoundingClientRect();
    const words = document.createRange();
    words.selectNodeContents(element.querySelector(".it-h1-edit")!);
    return {
      shown: getComputedStyle(mark).opacity,
      covers: [...words.getClientRects()].some(
        (line) => line.right > box.left && line.left < box.right && line.bottom > box.top && line.top < box.bottom,
      ),
    };
  });
const holdsFocus = (tab: Page) => heading(tab).evaluate((element) => element === document.activeElement);

for (const view of [wide, phone])
  for (const [kind, id, old, next] of [
    ["task", "Item05", "Count stock on shelf B", "Count stock on shelf C"],
    ["event", "Item06", "Team meeting", "Team meeting in hall 3"],
  ] as const)
    test(`${view.name}: the title of ${kind === "task" ? "a task" : "an event"} is changed where it stands, and nothing moves`, async () => {
      const { context, tab, errors, writes } = await openItem(view, id);
      try {
        await tab.mouse.move(0, 0);
        await settled(tab);
        const read = await places(tab);
        // Without a pointer the pencil stands there from the start.
        expect(await pencil(tab)).toEqual({ shown: view.touch ? "1" : "0", covers: false });
        await shoot(tab, `space-title-${kind}-read-${view.width}.png`);
        if (!view.touch) {
          await hoverInPlace(title(tab));
          await settled(tab);
          expect(await places(tab)).toEqual(read);
          expect(await title(tab).evaluate((element) => getComputedStyle(element).cursor)).toBe("text");
          expect(await pencil(tab)).toEqual({ shown: "1", covers: false });
          await shoot(tab, `space-title-${kind}-hover-${view.width}.png`);
        }
        await (view.touch ? title(tab).tap() : title(tab).click());
        expect(await title(tab).evaluate((element) => element === document.activeElement)).toBe(true);
        await settled(tab);
        expect(await places(tab)).toEqual(read);
        expect(await pencil(tab)).toEqual({ shown: "0", covers: false });
        await shoot(tab, `space-title-${kind}-edit-${view.width}.png`);

        // Escape brings the name back, sends nothing and leaves the item open.
        await tab.keyboard.press("ControlOrMeta+A");
        await tab.keyboard.type("Something else");
        expect(await heading(tab).textContent()).toBe("Something else");
        await tab.keyboard.press("Escape");
        expect(await heading(tab).textContent()).toBe(old);
        expect(await holdsFocus(tab)).toBe(true);
        expect(writes).toEqual([]);

        // Enter on the name starts, Enter saves over the name the change started from, and the list follows.
        await tab.keyboard.press("Enter");
        await tab.keyboard.press("ControlOrMeta+A");
        await tab.keyboard.type(next);
        await tab.keyboard.press("Enter");
        await tab.waitForFunction(() => document.querySelector(".it-h1-edit")?.getAttribute("contenteditable") === "plaintext-only");
        expect(writes).toEqual([{ title: next, expectedTitle: old }]);
        expect(await heading(tab).textContent()).toBe(next);
        expect(await holdsFocus(tab)).toBe(true);
        expect(await said(tab).count()).toBe(0);
        expect(await tab.locator(PANE).evaluate((pane) => pane.scrollWidth <= pane.clientWidth + 1)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

for (const view of [wide, phone])
  test(`${view.name}: a done status ticks the task, an open one frees it, and nothing moves`, async () => {
    const { context, tab, errors, writes } = await openItem(view, "Item11");
    const status = tab.locator(`${PANE} .it-dfacts button`).first();
    const box = tab.locator(`${PANE} .it-dhead`).getByRole("checkbox");
    const choose = async (name: string) => {
      await status.click();
      await tab.getByRole("menuitemradio", { name }).click();
      await status.getByText(name, { exact: true }).waitFor();
      await tab.getByRole("menuitemradio").first().waitFor({ state: "detached" });
      await tab.mouse.move(0, 0);
      await settled(tab);
    };
    try {
      await tab.mouse.move(0, 0);
      await settled(tab);
      const read = await places(tab);
      expect(await box.isChecked()).toBe(false);
      await choose("Done");
      expect(await box.isChecked()).toBe(true);
      expect(await box.getAttribute("aria-label")).toBe("Reopen");
      // The status says it; no second line below the title repeats it and pushes the facts down.
      expect(await places(tab)).toEqual(read);
      await shoot(tab, `space-status-done-${view.width}.png`);
      await choose("Review");
      expect(await box.isChecked()).toBe(false);
      expect(await places(tab)).toEqual(read);
      expect(writes).toEqual([{ columnId: DONE }, { columnId: "Col003" }]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

for (const view of [wide, phone])
  test(`${view.name}: a title of several lines keeps clear of its pencil, and a press on the pencil starts the change`, async () => {
    const { context, tab, errors } = await openItem(view, "Item05");
    try {
      await title(tab).click();
      await tab.keyboard.press("ControlOrMeta+A");
      await tab.keyboard.type("Count the stock on every shelf of the second hall before the new racks arrive in the spring of next year");
      await tab.keyboard.press("Enter");
      await tab.waitForFunction(() => document.querySelector(".it-h1-edit")?.getAttribute("contenteditable") === "plaintext-only");
      await tab.mouse.move(0, 0);
      await settled(tab);
      const read = await places(tab);
      expect(read[3]).toBeGreaterThan(40);
      if (!view.touch) await hoverInPlace(title(tab));
      await settled(tab);
      expect(await pencil(tab)).toEqual({ shown: "1", covers: false });
      expect(await places(tab)).toEqual(read);
      await shoot(tab, `space-title-long-${view.width}.png`);
      const mark = (await heading(tab).locator(".it-h1-pen").boundingBox())!;
      const at = [mark.x + mark.width / 2, mark.y + mark.height / 2] as const;
      await (view.touch ? tab.touchscreen.tap(...at) : tab.mouse.click(...at));
      expect(await title(tab).evaluate((element) => element === document.activeElement)).toBe(true);
      await settled(tab);
      expect(await places(tab)).toEqual(read);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

test("leaving the title saves it, and an empty one is not saved and says so", async () => {
  const { context, tab, errors, writes } = await openItem(wide, "Item05");
  try {
    await title(tab).click();
    await tab.keyboard.press("ControlOrMeta+A");
    await tab.keyboard.press("Delete");
    await tab.keyboard.press("Enter");
    await said(tab).getByText("An empty title is not saved.").waitFor();
    // The person is still in the field, which stays empty for the new name.
    expect(await title(tab).evaluate((element) => element === document.activeElement)).toBe(true);
    expect(await heading(tab).textContent()).toBe("");
    // Leaving it empty brings the saved name back; the reason stays.
    await tab.locator(`${PANE} .it-sec[aria-label="History"] h3`).click();
    expect(await heading(tab).textContent()).toBe("Count stock on shelf B");
    expect(await said(tab).textContent()).toContain("An empty title is not saved.");
    expect(writes).toEqual([]);

    await title(tab).click();
    await tab.keyboard.press("ControlOrMeta+A");
    await tab.keyboard.type("Count stock twice");
    await tab.locator(`${PANE} .it-sec[aria-label="History"] h3`).click();
    await said(tab).waitFor({ state: "detached" });
    expect(writes).toEqual([{ title: "Count stock twice", expectedTitle: "Count stock on shelf B" }]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("a title that could not be saved stays with its reason, and Retry saves it", async () => {
  const { context, tab, writes, refuse } = await openItem(phone, "Item05");
  try {
    refuse.push(Response.json({ message: "Spaces is unavailable" }, { status: 503 }));
    await title(tab).tap();
    await tab.keyboard.press("ControlOrMeta+A");
    await tab.keyboard.type("Count stock on Monday");
    await tab.keyboard.press("Enter");
    await said(tab).getByText("Spaces is unavailable").waitFor();
    expect(await heading(tab).textContent()).toBe("Count stock on Monday");
    await settled(tab);
    await shoot(tab, "space-title-failed-390.png");
    expect(await tab.locator(PANE).evaluate((pane) => pane.scrollWidth <= pane.clientWidth + 1)).toBe(true);
    await said(tab).getByRole("button", { name: "Retry" }).tap();
    await said(tab).waitFor({ state: "detached" });
    expect(writes).toEqual(Array(2).fill({ title: "Count stock on Monday", expectedTitle: "Count stock on shelf B" }));
    expect(await heading(tab).textContent()).toBe("Count stock on Monday");
    expect(await holdsFocus(tab)).toBe(true);
  } finally {
    await context.close();
  }
}, 60_000);

test("a title someone else changed meanwhile is named before it is replaced", async () => {
  const { context, tab, detail, writes, refuse } = await openItem(wide, "Item05");
  try {
    await title(tab).click();
    await tab.keyboard.press("ControlOrMeta+A");
    await tab.keyboard.type("Count stock on Monday");
    detail.item = { ...detail.item, title: "Count stock at night" };
    refuse.push(Response.json({ code: "TITLE_CONFLICT", message: "Title changed" }, { status: 409 }));
    await tab.keyboard.press("Enter");
    await said(tab).getByText("Someone changed the title to “Count stock at night”. Retry replaces it with yours.").waitFor();
    expect(await heading(tab).textContent()).toBe("Count stock on Monday");
    await said(tab).getByRole("button", { name: "Discard" }).click();
    await said(tab).waitFor({ state: "detached" });
    expect(await heading(tab).textContent()).toBe("Count stock at night");
    expect(writes).toEqual([{ title: "Count stock on Monday", expectedTitle: "Count stock on shelf B" }]);
  } finally {
    await context.close();
  }
}, 60_000);

test("a reader without the right to write reads the title as plain text", async () => {
  const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item05&reader");
  try {
    await heading(tab).getByText("Count stock on shelf B", { exact: true }).waitFor();
    expect(await heading(tab).locator("[contenteditable], [role]").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
