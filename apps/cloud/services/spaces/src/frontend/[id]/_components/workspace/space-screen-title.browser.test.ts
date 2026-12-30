import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Locator, Page } from "playwright";
import { hoverInPlace, launchHookMs, settled } from "../../../../../../../../../packages/ui/test/browser";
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
    await tab.screenshot({ path: resolve(import.meta.dir, "../../../../../../../../..", process.env.SPACES_SCREENSHOTS, name) });
};

const PANE = '[data-k2-part="Pane"][data-detail]';
const heading = (tab: Page) => tab.locator(`${PANE} .it-dhead h2`);
const title = (tab: Page) => heading(tab).getByRole("textbox", { name: "Title", exact: true });
const said = (tab: Page) => tab.locator(`${PANE} .it-dhead [data-k2-part="Notice"]`);
/** Waits until a notice says this sentence. In vain, the error gives the words that stand there instead. */
const says = async (notice: Locator, sentence: string) => {
  try {
    await notice.getByText(sentence, { exact: true }).waitFor();
  } catch (error) {
    const stands = await notice.allTextContents();
    throw new Error(`Expected the notice “${sentence}”, but there stands ${stands.length ? `“${stands.join("”, “")}”` : "no notice"}.`, {
      cause: error,
    });
  }
};

/** The one done status of the Space. */
const DONE = "Col004";

const conflict = (code: string) => Response.json({ code, message: "Changed" }, { status: 409 });

/**
 * The open item on a stand-in server that keeps its title and description. It refuses the next write with what `refuse`
 * holds, and a write over a text that changed meanwhile as the real one does. `read.gate` runs before each later read of
 * the item: it holds the answer back, or gives another one. `read.comments` answers the read of the comments beside it.
 */
const openItem = async (view: View, id: string, extra = "") => {
  const address = `/app/spaces/Space1?view=list&item=${id}${extra}`;
  const detail = spaceScreenProps(address).state.selectedItemDetail!;
  const writes: unknown[] = [];
  const refuse: Response[] = [];
  const read: { gate?: () => Promise<Response | undefined>; comments?: () => Response } = {};
  const opened = await open(view, address, "usual", {
    api: async (url, route) => {
      const path = `/api/spaces/Space1/items/${id}`;
      if (url.pathname === `${path}/detail` || (url.pathname === path && route.request().method() === "GET")) {
        return (await read.gate?.()) ?? (url.pathname === path ? detail.item : detail);
      }
      if (url.pathname === `${path}/comments/page`) return read.comments?.() ?? detail.comments;
      if (url.pathname !== path || route.request().method() !== "PATCH") return undefined;
      const body = route.request().postDataJSON();
      writes.push(body);
      const refusal = refuse.shift();
      if (refusal) return refusal;
      if (body.expectedTitle !== undefined && body.expectedTitle !== detail.item.title) return conflict("TITLE_CONFLICT");
      if (body.expectedDescription !== undefined && body.expectedDescription !== detail.item.description)
        return conflict("DESCRIPTION_CONFLICT");
      detail.item = {
        ...detail.item,
        ...(body.title === undefined ? {} : { title: body.title }),
        ...(body.description === undefined ? {} : { description: body.description }),
      };
      // The server completes an item with a done status and reopens it with an open one.
      if (body.columnId)
        detail.item = { ...detail.item, columnId: body.columnId, completedAt: body.columnId === DONE ? "2026-10-15T07:00:00.000Z" : null };
      return detail.item;
    },
  });
  await title(opened.tab).waitFor();
  return { ...opened, detail, writes, refuse, read };
};
/** Holds reads back until `release`. */
const held = () => {
  let release = () => {};
  const opened = new Promise<undefined>((done) => {
    release = () => done(undefined);
  });
  return { gate: () => opened, release };
};
/**
 * Refuses reads. The notice about a change stands before its read reaches the server, so a test waits for `asked`
 * before it lets the next read through. Otherwise this read already names the new text, and Retry replaces it.
 */
const unavailable = () => {
  let arrived = () => {};
  const asked = new Promise<void>((done) => {
    arrived = done;
  });
  const gate = async () => {
    arrived();
    return Response.json({ message: "Spaces is unavailable" }, { status: 503 });
  };
  return { gate, asked };
};
/** The page reads the open item again, as after a live change, and shows it. */
const refresh = async (tab: Page) => {
  await tab.evaluate(async () => {
    const reads: Promise<void>[] = [];
    const cover = (one: Promise<void>) => reads.push(one);
    window.dispatchEvent(
      new CustomEvent("spaces-data-invalidated", { detail: { domains: ["detail"], cursor: null, itemId: null, cover } }),
    );
    await Promise.allSettled(reads);
  });
  await settled(tab);
};
/** Writes `words` over the title and leaves the field with Enter. */
const rename = async (tab: Page, words: string) => {
  await title(tab).click();
  await tab.keyboard.press("ControlOrMeta+A");
  await tab.keyboard.type(words);
  await tab.keyboard.press("Enter");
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
        await shoot(tab, `space-title-${kind}-read-${view.width}.png`);
        if (!view.touch) {
          await hoverInPlace(title(tab));
          await settled(tab);
          expect(await places(tab)).toEqual(read);
          expect(await title(tab).evaluate((element) => getComputedStyle(element).cursor)).toBe("text");
          await shoot(tab, `space-title-${kind}-hover-${view.width}.png`);
        }
        await (view.touch ? title(tab).tap() : title(tab).click());
        expect(await title(tab).evaluate((element) => element === document.activeElement)).toBe(true);
        await settled(tab);
        expect(await places(tab)).toEqual(read);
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
  test(`${view.name}: a long title stays on one line and scrolls horizontally while edited`, async () => {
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
      expect(read[3]).toBeLessThanOrEqual(26);
      expect(await heading(tab).getAttribute("title")).toBe(await title(tab).textContent());
      expect(
        await title(tab).evaluate((node) => [getComputedStyle(node).textOverflow, node.scrollWidth > node.clientWidth, node.scrollLeft]),
      ).toEqual(["ellipsis", true, 0]);
      if (!view.touch) await hoverInPlace(title(tab));
      await settled(tab);
      expect(await places(tab)).toEqual(read);
      await shoot(tab, `space-title-long-${view.width}.png`);
      await title(tab).click();
      await tab.keyboard.press("End");
      await settled(tab);
      expect(await title(tab).evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
      expect((await places(tab)).slice(3)).toEqual(read.slice(3));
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

const TITLE_CHANGED = "Someone changed the title. Retry loads the new one first.";
const titleNamed = (name: string) => `Someone changed the title to “${name}”. Retry replaces it with yours.`;

test("a title someone else changed meanwhile is named before it is replaced", async () => {
  const { context, tab, detail, writes } = await openItem(wide, "Item05");
  try {
    detail.item = { ...detail.item, title: "Count stock at night" };
    await rename(tab, "Count stock on Monday");
    await says(said(tab), titleNamed("Count stock at night"));
    expect(await heading(tab).textContent()).toBe("Count stock on Monday");
    await said(tab).getByRole("button", { name: "Discard" }).click();
    await said(tab).waitFor({ state: "detached" });
    expect(await heading(tab).textContent()).toBe("Count stock at night");
    expect(writes).toEqual([{ title: "Count stock on Monday", expectedTitle: "Count stock on shelf B" }]);
  } finally {
    await context.close();
  }
}, 60_000);

for (const view of [wide, phone])
  for (const [length, changed] of [
    ["short", "Count stock at night"],
    ["long", "Count the stock on every shelf of the second hall at night, ".repeat(3).trim()],
  ] as const)
    test(`${view.name}: the notice says at once that the title was changed, and a ${length} new title moves nothing`, async () => {
      const { context, tab, detail, writes, read, errors } = await openItem(view, "Item05");
      try {
        const reading = held();
        read.gate = reading.gate;
        detail.item = { ...detail.item, title: changed };
        await rename(tab, "Count stock on Monday");
        await says(said(tab), TITLE_CHANGED);
        expect(await heading(tab).textContent()).toBe("Count stock on Monday");
        await tab.mouse.move(0, 0);
        await settled(tab);
        const box = await said(tab).boundingBox();
        const before = await places(tab);
        if (length === "short") await shoot(tab, `space-title-changed-${view.width}.png`);
        reading.release();
        await says(said(tab), titleNamed(changed));
        await settled(tab);
        await shoot(tab, `space-title-changed-named-${length}-${view.width}.png`);
        expect(await said(tab).boundingBox()).toEqual(box);
        expect(await places(tab)).toEqual(before);
        expect(await tab.locator(PANE).evaluate((pane) => pane.scrollWidth <= pane.clientWidth + 1)).toBe(true);
        await said(tab).getByRole("button", { name: "Retry" }).click();
        await said(tab).waitFor({ state: "detached" });
        expect(writes).toEqual([
          { title: "Count stock on Monday", expectedTitle: "Count stock on shelf B" },
          { title: "Count stock on Monday", expectedTitle: changed },
        ]);
        expect(await heading(tab).textContent()).toBe("Count stock on Monday");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

test("a title refused as changed is named also when another part of the page cannot be read", async () => {
  const { context, tab, detail, read } = await openItem(wide, "Item05");
  try {
    // The comments fail first; the item with its new title arrives after that.
    const reading = held();
    read.gate = reading.gate;
    read.comments = () => Response.json({ message: "Spaces is unavailable" }, { status: 503 });
    detail.item = { ...detail.item, title: "Count stock at night" };
    await rename(tab, "Count stock on Monday");
    await tab.locator(`${PANE} .it-sec[aria-label="Comments"]`).getByRole("alert").waitFor();
    reading.release();
    await says(said(tab), titleNamed("Count stock at night"));
    // The notice stays when the item is read again.
    await refresh(tab);
    await says(said(tab), titleNamed("Count stock at night"));
  } finally {
    await context.close();
  }
}, 60_000);

test("a title refused as changed says so while the item cannot be read, and Retry replaces it only once it was named", async () => {
  const { context, tab, detail, writes, read } = await openItem(wide, "Item05");
  const retry = said(tab).getByRole("button", { name: "Retry" });
  const start = { title: "Count stock on Monday", expectedTitle: "Count stock on shelf B" };
  try {
    const first = unavailable();
    read.gate = first.gate;
    detail.item = { ...detail.item, title: "Count stock at night" };
    await rename(tab, "Count stock on Monday");
    await says(said(tab), TITLE_CHANGED);
    await first.asked;
    // An answer from before the change arrives late: it does not take the notice away.
    const before = { ...detail, item: { ...detail.item, title: "Count stock on shelf B" } };
    read.gate = () => Promise.resolve(Response.json(before));
    await refresh(tab);
    await says(said(tab), TITLE_CHANGED);
    const second = unavailable();
    read.gate = second.gate;
    // Nobody has read the new title yet, so Retry asks again and replaces nothing.
    await Promise.all([tab.waitForResponse((answer) => answer.request().method() === "PATCH"), retry.click()]);
    await settled(tab);
    await says(said(tab), TITLE_CHANGED);
    expect(detail.item.title).toBe("Count stock at night");
    await second.asked;
    read.gate = undefined;
    await retry.click();
    await says(said(tab), titleNamed("Count stock at night"));
    expect(detail.item.title).toBe("Count stock at night");
    expect(await heading(tab).textContent()).toBe("Count stock on Monday");
    await retry.click();
    await said(tab).waitFor({ state: "detached" });
    expect(writes).toEqual([start, start, start, { ...start, expectedTitle: "Count stock at night" }]);
    expect(detail.item.title).toBe("Count stock on Monday");
  } finally {
    await context.close();
  }
}, 60_000);

test("a new title that arrives while the person types is not replaced unseen, also after the window was left", async () => {
  const { context, tab, detail, writes } = await openItem(wide, "Item05");
  try {
    await title(tab).click();
    await tab.keyboard.press("ControlOrMeta+A");
    await tab.keyboard.type("Count stock on");
    detail.item = { ...detail.item, title: "Count stock at night" };
    await refresh(tab);
    // Another window takes the focus and gives it back: the page hears both, and the field stays the active element.
    await title(tab).evaluate((field) => {
      field.dispatchEvent(new FocusEvent("blur"));
      field.dispatchEvent(new FocusEvent("focus"));
    });
    await tab.keyboard.type(" Monday");
    await tab.keyboard.press("Enter");
    await says(said(tab), titleNamed("Count stock at night"));
    expect(await heading(tab).textContent()).toBe("Count stock on Monday");
    expect(writes).toEqual([{ title: "Count stock on Monday", expectedTitle: "Count stock on shelf B" }]);
    // Writing on in the field and Enter replace the named title as Retry does.
    await title(tab).click();
    await tab.keyboard.press("End");
    await tab.keyboard.type(" morning");
    await tab.keyboard.press("Enter");
    await said(tab).waitFor({ state: "detached" });
    expect(writes.slice(1)).toEqual([{ title: "Count stock on Monday morning", expectedTitle: "Count stock at night" }]);
  } finally {
    await context.close();
  }
}, 60_000);

const HISTORY = `${PANE} .it-sec[aria-label="History"] h3`;
/** Closes the item and opens it from the list, so that the browser's way back closes it. */
const reopen = async (tab: Page) => {
  // On the phone the item is a page of its own, with one way back.
  await (tab.viewportSize()!.width < 600
    ? tab.locator(`${PANE} a`).first()
    : tab.getByRole("link", { name: "Close item details" })
  ).click();
  await tab.locator(PANE).waitFor({ state: "detached" });
  await tab.getByRole("link", { name: /^Count stock on shelf B/ }).click();
  await title(tab).waitFor();
};
/** Someone else changed the title, the notice names theirs, and the person writes on in the field. */
const conflictInField = async (view: View, before?: (tab: Page) => Promise<void>) => {
  const opened = await openItem(view, "Item05");
  const { tab, detail, writes } = opened;
  await before?.(tab);
  detail.item = { ...detail.item, title: "Count stock at night" };
  await rename(tab, "Count stock on Monday");
  await says(said(tab), titleNamed("Count stock at night"));
  await (view.touch ? title(tab).tap() : title(tab).click());
  await tab.keyboard.press("End");
  await tab.keyboard.type(" morning");
  writes.length = 0;
  return { ...opened, saved: { title: "Count stock on Monday morning", expectedTitle: "Count stock at night" } };
};
/** Presses Tab until the button has the focus. */
const tabTo = async (tab: Page, button: Locator) => {
  for (let presses = 0; presses < 4; presses++) {
    await tab.keyboard.press("Tab");
    if (await button.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error("Tab does not reach the button.");
};
const choose = async (tab: Page, how: "mouse" | "keyboard" | "touch", button: Locator) => {
  if (how === "mouse") return button.click();
  if (how === "touch") return button.tap();
  await tabTo(tab, button);
  await tab.keyboard.press("Enter");
};
const ways = [
  [wide, "mouse"],
  [wide, "keyboard"],
  [phone, "touch"],
] as const;

for (const [view, how] of ways) {
  test(`${view.name}: Discard by ${how} from inside the title keeps the other person's title`, async () => {
    const { context, tab, detail, writes, errors } = await conflictInField(view);
    try {
      await choose(tab, how, said(tab).getByRole("button", { name: "Discard" }));
      await said(tab).waitFor({ state: "detached" });
      expect(await heading(tab).textContent()).toBe("Count stock at night");
      expect(await holdsFocus(tab)).toBe(true);
      await settled(tab);
      if (how !== "keyboard") await shoot(tab, `space-title-discarded-${view.width}.png`);
      // A look into the title and out again starts from their title, so it saves nothing either.
      await title(tab).click();
      await tab.locator(HISTORY).click();
      await refresh(tab);
      expect(writes).toEqual([]);
      expect(detail.item.title).toBe("Count stock at night");
      expect(await heading(tab).textContent()).toBe("Count stock at night");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test(`${view.name}: Retry by ${how} from inside the title saves the words written there, once`, async () => {
    const { context, tab, detail, writes, saved } = await conflictInField(view);
    try {
      await choose(tab, how, said(tab).getByRole("button", { name: "Retry" }));
      await said(tab).waitFor({ state: "detached" });
      expect(await heading(tab).textContent()).toBe(saved.title);
      expect(await holdsFocus(tab)).toBe(true);
      expect(writes).toEqual([saved]);
      expect(detail.item.title).toBe(saved.title);
    } finally {
      await context.close();
    }
  }, 60_000);

  test(`${view.name}: Discard by ${how} from inside the description keeps the other person's text`, async () => {
    const { context, tab, detail, writes } = await openItem(view, "Item05", "&description");
    const section = tab.locator(`${PANE} .it-desc`);
    const notice = section.locator('[data-k2-part="Notice"]');
    try {
      detail.item = { ...detail.item, description: "Domestic parcels 5.90 €" };
      await section.getByRole("textbox").focus();
      await section.locator(".cm-content").waitFor();
      await tab.keyboard.press("ControlOrMeta+A");
      await tab.keyboard.type("Parcels cost 6 €");
      await tab.keyboard.press("Escape");
      await says(notice, "Someone changed the description to “Domestic parcels 5.90 €”. Retry replaces it with yours.");
      writes.length = 0;
      await section.locator(".cm-content").click();
      await tab.keyboard.type(" now");
      await choose(tab, how, notice.getByRole("button", { name: "Discard" }));
      await notice.waitFor({ state: "detached" });
      await settled(tab);
      expect(await section.getByRole("textbox").textContent()).toBe("Domestic parcels 5.90 €");
      expect(writes).toEqual([]);
      expect(detail.item.description).toBe("Domestic parcels 5.90 €");
    } finally {
      await context.close();
    }
  }, 60_000);
}

test("a press on Discard that ends elsewhere leaves the person in the title, and leaving it then saves", async () => {
  const { context, tab, writes, saved } = await conflictInField(wide);
  try {
    // Safari gives a pressed button no focus, so the press itself must not take it out of the title.
    await said(tab).getByRole("button", { name: "Discard" }).hover();
    await tab.mouse.down();
    expect(await title(tab).evaluate((field) => field === document.activeElement)).toBe(true);
    await tab.mouse.move(0, 0);
    await tab.mouse.up();
    await settled(tab);
    expect(writes).toEqual([]);
    await tab.locator(HISTORY).click();
    await said(tab).waitFor({ state: "detached" });
    expect(writes).toEqual([saved]);
  } finally {
    await context.close();
  }
}, 60_000);

test("an emptied title is not saved by Retry either, and says so", async () => {
  const { context, tab, writes } = await conflictInField(wide);
  try {
    await tab.keyboard.press("ControlOrMeta+A");
    await tab.keyboard.press("Delete");
    await choose(tab, "keyboard", said(tab).getByRole("button", { name: "Retry" }));
    await says(said(tab), "An empty title is not saved.");
    expect(await heading(tab).textContent()).toBe("Count stock at night");
    expect(await holdsFocus(tab)).toBe(true);
    expect(writes).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

for (const [where, go] of [
  ["Tab", (tab: Page) => tab.keyboard.press("Tab")],
  ["a press elsewhere", (tab: Page) => tab.locator(HISTORY).click()],
  ["the next item", (tab: Page) => tab.keyboard.press("j")],
  ["the browser's way back", (tab: Page) => tab.evaluate(() => history.back())],
] as const)
  test(`going on from the notice by ${where} saves the title, going back into it does not`, async () => {
    const { context, tab, detail, writes, saved, errors } = await conflictInField(wide, reopen);
    const deed = said(tab).getByRole("button", { name: "Discard" });
    try {
      await tabTo(tab, deed);
      // Another window takes the focus and gives it back: the button stays the active element.
      await deed.evaluate((button) => button.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
      await title(tab).click();
      await tabTo(tab, deed);
      await settled(tab);
      expect(writes).toEqual([]);
      await Promise.all([tab.waitForResponse((answer) => answer.request().method() === "PATCH"), go(tab)]);
      expect(writes).toEqual([saved]);
      expect(detail.item.title).toBe(saved.title);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

for (const view of [wide, phone])
  test(`${view.name}: the browser's way back from inside the title saves it, once`, async () => {
    const { context, tab, writes, errors } = await openItem(view, "Item05");
    try {
      await reopen(tab);
      await title(tab).click();
      await tab.keyboard.press("ControlOrMeta+A");
      await tab.keyboard.type("Count stock twice");
      await Promise.all([tab.waitForResponse((answer) => answer.request().method() === "PATCH"), tab.evaluate(() => history.back())]);
      await tab.locator(PANE).waitFor({ state: "detached" });
      await settled(tab);
      expect(writes).toEqual([{ title: "Count stock twice", expectedTitle: "Count stock on shelf B" }]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

test("a title changed after a failed save is named before Retry replaces it", async () => {
  const { context, tab, detail, writes, refuse } = await openItem(wide, "Item05");
  try {
    refuse.push(Response.json({ message: "Spaces is unavailable" }, { status: 503 }));
    await rename(tab, "Count stock on Monday");
    await says(said(tab), "Spaces is unavailable");
    detail.item = { ...detail.item, title: "Count stock at night" };
    await refresh(tab);
    await says(said(tab), titleNamed("Count stock at night"));
    // The text waits while another item is open; the title it started from waits with it.
    await tab.keyboard.press("j");
    await tab.waitForURL((url) => url.searchParams.get("item") !== "Item05");
    detail.item = { ...detail.item, title: "Count stock at noon" };
    await tab.keyboard.press("k");
    await tab.waitForURL((url) => url.searchParams.get("item") === "Item05");
    await says(said(tab), titleNamed("Count stock at noon"));
    await said(tab).getByRole("button", { name: "Retry" }).click();
    await said(tab).waitFor({ state: "detached" });
    expect(writes.at(-1)).toEqual({ title: "Count stock on Monday", expectedTitle: "Count stock at noon" });
  } finally {
    await context.close();
  }
}, 60_000);

test("a title refused for another reason keeps the server's words", async () => {
  const { context, tab, refuse } = await openItem(wide, "Item05");
  try {
    refuse.push(Response.json({ message: "Item moved to another Space" }, { status: 409 }));
    await rename(tab, "Count stock on Monday");
    await says(said(tab), "Item moved to another Space");
    expect(await heading(tab).textContent()).toBe("Count stock on Monday");
  } finally {
    await context.close();
  }
}, 60_000);

for (const view of [wide, phone])
  test(`${view.name}: a description refused as changed says so at once, and the new one moves nothing when it is added`, async () => {
    const { context, tab, detail, writes, read, refuse, errors } = await openItem(view, "Item05", "&description");
    const original = detail.item.description;
    const section = tab.locator(`${PANE} .it-desc`);
    const notice = section.locator('[data-k2-part="Notice"]');
    const retry = notice.getByRole("button", { name: "Retry" });
    const unread = "Someone changed the description. Retry loads the new one first.";
    const box = () => notice.evaluate((element) => element.getBoundingClientRect().height);
    try {
      const reading = held();
      read.gate = reading.gate;
      const changed = "Domestic parcels 5.90 €, everyone else 15.90 €. ".repeat(12).trim();
      detail.item = { ...detail.item, description: changed };
      await section.getByRole("textbox").focus();
      await section.locator(".cm-content").waitFor();
      await tab.keyboard.press("ControlOrMeta+A");
      await tab.keyboard.type("Parcels cost 6 €");
      await tab.keyboard.press("Escape");
      await says(notice, unread);
      await settled(tab);
      const before = await box();
      await notice.scrollIntoViewIfNeeded();
      await shoot(tab, `space-description-changed-${view.width}.png`);
      reading.release();
      await says(notice, `Someone changed the description to “${changed}”. Retry replaces it with yours.`);
      await settled(tab);
      await shoot(tab, `space-description-changed-named-${view.width}.png`);
      expect(await box()).toBe(before);

      // It changes once more, and the item cannot be read: Retry replaces only the text the notice named.
      detail.item = { ...detail.item, description: "Changed once more" };
      const refused = unavailable();
      read.gate = refused.gate;
      await retry.click();
      await says(notice, unread);
      expect(detail.item.description).toBe("Changed once more");
      await refused.asked;
      read.gate = undefined;
      await retry.click();
      await says(notice, "Someone changed the description to “Changed once more”. Retry replaces it with yours.");
      refuse.push(Response.json({ message: "Item moved to another Space" }, { status: 409 }));
      await retry.click();
      await says(notice, "Item moved to another Space");
      await retry.click();
      await notice.waitFor({ state: "detached" });
      const next = "Parcels cost 6 €";
      expect(writes).toEqual([
        { description: next, expectedDescription: original },
        { description: next, expectedDescription: changed },
        { description: next, expectedDescription: changed },
        ...Array(2).fill({ description: next, expectedDescription: "Changed once more" }),
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

for (const view of [wide, phone])
  for (const text of ["title", "description"] as const)
    test(`${view.name}: the form that edits an item names a ${text} someone else changed, and saves over it only then`, async () => {
      const { context, tab, detail, writes, read, errors } = await openItem(view, "Item05", "&description");
      const original = detail.item[text];
      const dialog = tab.locator('[data-k2-part="Dialog"]');
      const status = dialog.locator(".k2-dialog-status");
      const input = dialog.getByRole("textbox", { name: text === "title" ? "Title" : "Description", exact: true });
      const unread = `Not saved. Someone changed the ${text}. Retry loads the new one first.`;
      const named = (words: string) => `Not saved. Someone changed the ${text} to “${words}”. Retry replaces it with yours.`;
      const box = () => dialog.evaluate((element) => ["y", "height"].map((side) => element.getBoundingClientRect().toJSON()[side]));
      try {
        await tab.getByRole("button", { name: "More item actions" }).click();
        await tab.getByRole("menuitem", { name: /^Edit item/ }).click();
        await input.focus();
        if (text === "description") await dialog.locator(".cm-content").waitFor();
        await tab.keyboard.press("ControlOrMeta+A");
        await tab.keyboard.type("Count stock on Monday");
        const reading = held();
        read.gate = reading.gate;
        detail.item = { ...detail.item, [text]: "Count stock at night" };
        await dialog.getByRole("button", { name: "Save" }).click();
        await says(status, unread);
        await settled(tab);
        await shoot(tab, `space-form-${text}-changed-${view.width}.png`);
        const before = await box();
        reading.release();
        await says(status, named("Count stock at night"));
        await settled(tab);
        await shoot(tab, `space-form-${text}-changed-named-${view.width}.png`);
        expect(await box()).toEqual(before);
        // The sentence wraps in the dialog instead of running out of it.
        const edges = await status.locator(".sp-if-changed").evaluate((words) => ({
          cut: words.scrollWidth - words.clientWidth,
          text: words.getBoundingClientRect().right,
          dialog: words.closest('[data-k2-part="Dialog"]')?.getBoundingClientRect().right ?? 0,
        }));
        expect(edges.cut).toBe(0);
        expect(edges.text).toBeLessThan(edges.dialog);
        // A second change, unread at first, is named as well before it is replaced.
        detail.item = { ...detail.item, [text]: "Count stock at noon" };
        const refused = unavailable();
        read.gate = refused.gate;
        await dialog.getByRole("button", { name: "Retry" }).click();
        await says(status, unread);
        await refused.asked;
        read.gate = undefined;
        await dialog.getByRole("button", { name: "Retry" }).click();
        await says(status, named("Count stock at noon"));
        expect(detail.item[text]).toBe("Count stock at noon");
        expect(await input.evaluate((field) => (field instanceof HTMLTextAreaElement ? field.value : field.textContent))).toBe(
          "Count stock on Monday",
        );
        await dialog.getByRole("button", { name: "Retry" }).click();
        await dialog.waitFor({ state: "detached" });
        const expected = text === "title" ? "expectedTitle" : "expectedDescription";
        expect(writes).toEqual(
          [original, "Count stock at night", "Count stock at night", "Count stock at noon"].map((seen) => ({
            [text]: "Count stock on Monday",
            [expected]: seen,
          })),
        );
        expect(errors).toEqual([]);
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
