import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { defineCapabilities, UniversalSearchDataSchema, UniversalSearchInputSchema } from "@k2b/cloud/contracts";
import { ok } from "@k2b/stdlib";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { z } from "zod";
import { launchBrowser, settled } from "../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import type { startConversationPanelFixture } from "./ChatPanel.browser-fixture";
import { nora, viewer } from "./ChatWorkspace.browser-fixture";

let fixture: Awaited<ReturnType<typeof startConversationPanelFixture>>;
let browser: Browser;
// The real ShellRuntime reloads the page once when it first learns the browser timezone. Every context starts
// with the matching cookie, so fixture-ready always belongs to the tested document, never to one about to reload.
const newContext = async (options: BrowserContextOptions = {}) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en", timezoneId: "UTC", ...options });
  await context.addCookies([{ name: "cloud.timezone", value: "UTC", url: fixture.url }]);
  return context;
};
// A resource's discussion names the resource in the head's subtitle; its title is the open part, such as All threads.
const shows = (header: ReturnType<Page["locator"]>, name: string) => header.getByText(name).filter({ visible: true }).first();
// The head line of the pane in front (Chat's panel on v2): the way back, the name, the chat's deeds.
const DETAIL_HEAD = '[data-k2-part="Pane"][data-detail] [data-slot="head"]';
// Failure diagnostics never replace the failure they describe: a panel that is gone is reported, not awaited.
const diagnose = async (read: () => Promise<unknown>) =>
  console.error(await read().catch((error: unknown) => `Diagnostics unavailable: ${error instanceof Error ? error.message : error}`));
const verifyPanelGeometry = async (page: Page, width: number) => {
  await settled(page);
  const box = await page.locator("#cloud-panel").boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBe(width >= 1280 ? 416 : width >= 1024 ? 344 : width);
  // On a phone the panel sheet opens at full height: it reaches the bottom edge and leaves only the top bar above it.
  if (width < 1024) {
    expect(box!.y + box!.height).toBe(900);
    expect(box!.height).toBeGreaterThan(900 * 0.9);
  }
  expect(box!.x >= 0 && box!.x + box!.width <= width).toBe(true);
  console.info("panel geometry", JSON.stringify({ viewport: width, ...box }));
};
// A draft saves itself two seconds after the last edit, and the first such save creates the chat. The tests that lose
// the answer to a creation mean the saves the person asks for, so they stop the page's clock before anything is typed
// and never let it run again: no draft saves itself unless the test moves the clock on. The stop is a fixed moment an
// hour ahead of where the clock started, which no pause of a machine passes.
const clockStart = Date.parse("2026-10-21T12:00:00Z");
const installClock = (page: Page) => page.clock.install({ time: clockStart });
/** Loses the answer to the creation that the person's "Save drafts" sends. Leaves the page's clock stopped. */
const loseCreationOnSaveDrafts = async (page: Page, panel: ReturnType<Page["frameLocator"]>, draft: string) => {
  await panel.locator('html[data-fixture-ready="true"]').waitFor();
  await page.clock.pauseAt(clockStart + 3_600_000);
  await panel.locator('textarea:not([aria-hidden="true"])').fill(draft);
  fixture.assistant.loseCreate();
  await page.locator("[data-cloud-panel-close]").click();
  await panel.getByRole("button", { name: "Save drafts", exact: true }).click();
  await panel.getByText("Conversation creation is unclear", { exact: true }).waitFor();
};
// The Assistant panel has no chat list. Back and Forward still switch its chat in place, through the same
// opening path the full view uses; the tests drive that path for chats the panel has no visible control for.
const switchPanelChat = async (page: Page, id: string) => {
  const frame = page.frames().find((frame) => frame.url().includes("/app/assistant/panel"));
  if (!frame) throw new Error("Missing Assistant panel frame");
  await frame.evaluate((id) => {
    const url = new URL(location.href);
    url.searchParams.set("conversation", id);
    history.pushState(history.state, "", url);
    window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  }, id);
};
// The shell shows a panel's frame once its page says that it is ready. That load has the test's own limit, not the
// shorter one of a step (#6799). Tests that hold the load back open the panel themselves.
const panelReady = (page: Page, provider?: "assistant") =>
  page.locator(`#cloud-panel${provider ? `[data-provider="${provider}"]` : ""}[data-state="ready"]`).waitFor({ timeout: 0 });
const openPanel = async (page: Page, provider?: "assistant") => {
  await page.locator("#open-chat").click();
  await panelReady(page);
  if (!provider) return;
  await page.locator(`[data-cloud-panel-provider="${provider}"]`).click();
  await panelReady(page, provider);
};
const root = mkdtempSync(resolve(tmpdir(), "conversation-panel-ssr-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

beforeAll(async () => {
  const { startConversationPanelFixture } = await import("./ChatPanel.browser-fixture");
  fixture = await startConversationPanelFixture();
  browser = await launchBrowser({ serveShellCatalog: true });
}, 60_000);
afterAll(async () => {
  await browser?.close();
  fixture?.stop();
  rmSync(root, { recursive: true, force: true });
});
for (const width of [1440, 390]) {
  test(`Chat reads and sends in the real panel and restores its draft in the full view at ${width}px`, async () => {
    fixture.backend.reset();
    const chat = fixture.backend.addChat({ members: [viewer, nora], name: "Project planning", count: 3, end: fixture.backend.now() });
    const context = await newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    try {
      await page.goto(fixture.url + "app/fixture");
      await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === "true");
      await openPanel(page);
      const panel = page.frameLocator("[data-cloud-panel-frame]");
      await panel.locator(`a[href="/app/chat/panel/c/${chat}"]:visible`).click();
      await panel.locator('html[data-fixture-ready="true"]').waitFor();
      const composer = panel.locator('textarea:not([aria-hidden="true"])');
      await composer.fill("A message sent from the panel");
      await panel.getByRole("button", { name: "Send message", exact: true }).click();
      await panel.locator('[data-status="sent"]').filter({ hasText: "A message sent from the panel" }).waitFor();
      expect(fixture.backend.posted).toHaveLength(1);
      await composer.fill("Unsent draft for this conversation");
      await page.locator('[data-cloud-panel-provider="second"]').click();
      await page.locator('#cloud-panel[data-provider="second"][data-state="ready"]').waitFor();
      await page.locator('[data-cloud-panel-provider="chat"]').click();
      await panel.getByRole("link", { name: "All chats", exact: true }).waitFor();
      expect(await composer.inputValue()).toBe("Unsent draft for this conversation");
      // The panel has no full view link: the full view is the app itself, and it shows the same saved draft.
      expect(await panel.locator('a[href^="/app/chat/c/"]').count()).toBe(0);
      expect(await panel.locator(".cloud-app-canvas").count()).toBe(0);
      if (process.env.PANEL_SCREENSHOTS) {
        mkdirSync(process.env.PANEL_SCREENSHOTS, { recursive: true });
        await page.screenshot({ path: resolve(process.env.PANEL_SCREENSHOTS, `chat-result-light-${width}.png`) });
      }
      await verifyPanelGeometry(page, width);
      if (width === 1440) {
        await page.setViewportSize({ width: 1024, height: 900 });
        await verifyPanelGeometry(page, 1024);
        expect(await composer.inputValue()).toBe("Unsent draft for this conversation");
        if (process.env.PANEL_SCREENSHOTS)
          await page.screenshot({ path: resolve(process.env.PANEL_SCREENSHOTS, "chat-result-light-1024.png"), animations: "disabled" });
        await page.setViewportSize({ width, height: 900 });
      }
      await page.evaluate(() => {
        document.documentElement.classList.remove("light");
        document.documentElement.classList.add("dark");
        window.dispatchEvent(new Event("cloud:theme-preference"));
      });
      await panel.locator("html.dark").waitFor();
      if (process.env.PANEL_SCREENSHOTS)
        await page.screenshot({ path: resolve(process.env.PANEL_SCREENSHOTS, `chat-result-dark-${width}.png`), animations: "disabled" });
      await page.goto(fixture.url + `app/chat/c/${chat}`);
      await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === "true");
      expect(await page.locator('textarea:not([aria-hidden="true"])').inputValue()).toBe("Unsent draft for this conversation");
      expect(fixture.backend.posted).toHaveLength(1);
    } finally {
      await context.close();
    }
  }, 30_000);
}

// #5339: the panel moved its own focus while the person typed in the host page, so the keys went into the panel and the
// host's field lost its words. A pane that comes to the front by itself leaves the focus where the person works.
test("Chat in the panel goes on with its list after a chat was dragged with the mouse and let go, though the mouse rests", async () => {
  fixture.backend.reset();
  const { backend } = fixture;
  const end = backend.now().getTime();
  const [, dragged, other] = ["Team A", "Team B", "Team C"].map((name, index) =>
    backend.addChat({ members: [viewer, nora], name, count: 3, end: new Date(end - index * 600_000) }),
  );
  const context = await newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  try {
    await page.goto(fixture.url + "app/fixture");
    await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === "true");
    await openPanel(page);
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    await panel.locator('html[data-fixture-ready="true"]').waitFor();
    const row = (chat: string) => panel.locator(`a[href="/app/chat/panel/c/${chat}"]`);
    await page.mouse.move(0, 0);
    await settled(page);
    const box = (await row(dragged!).boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await panel.locator("html").evaluate((html) => {
      for (const type of ["dragstart", "dragend"]) window.addEventListener(type, () => html.setAttribute(`data-${type}`, ""));
    });
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y, { steps: 6 });
    await page.mouse.up();
    await panel.locator("html[data-dragstart][data-dragend]").waitFor();
    backend.receive(other!, nora, "Written after the drag");
    await panel
      .locator('[data-k2-part="Row"]')
      .filter({ has: row(other!) })
      .getByText("Written after the drag")
      .waitFor();
  } finally {
    await context.close();
  }
}, 60_000);

test("Chat in the panel never takes the focus from the host page when a pane comes to the front by itself", async () => {
  fixture.backend.reset();
  const id = fixture.backend.addChat({ members: [viewer, nora], name: "Project planning", count: 2, end: fixture.backend.now() });
  const context = await newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const chatFrame = () => page.frames().find((frame) => frame.url().includes("/app/chat/panel"))!;
  try {
    await page.goto(fixture.url + "app/fixture");
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    await openPanel(page);
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    await panel.locator('html[data-fixture-ready="true"]').waitFor();
    await panel.locator(`a[href="/app/chat/panel/c/${id}"]:visible`).waitFor();
    // The person types in the host page; meanwhile the panel opens a chat without them (a script, a live follow).
    await page.evaluate(() => {
      const field = Object.assign(document.createElement("input"), { id: "host-field" });
      document.body.append(field);
      field.focus();
    });
    await chatFrame().evaluate((id) => document.querySelector<HTMLAnchorElement>(`a[href="/app/chat/panel/c/${id}"]`)!.click(), id);
    await shows(panel.locator(DETAIL_HEAD), "Project planning").waitFor();
    await settled(page);
    await page.keyboard.type("Still here");
    expect(await page.locator("#host-field").inputValue()).toBe("Still here");
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("host-field");
  } finally {
    await context.close();
  }
}, 30_000);

test("Chat in the panel opens a dialog that loaded late only while the panel still holds the focus", async () => {
  fixture.backend.reset();
  fixture.backend.addChat({ members: [viewer, nora], name: "Project planning", count: 2, end: fixture.backend.now() });
  const context = await newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  // The panel's code that loads on demand (the dialogs' chunk) waits until the test lets it through.
  let hold = false;
  const held: Promise<void>[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (hold && request.resourceType() === "script" && request.frame().parentFrame()) {
      let done!: () => void;
      held.push(new Promise<void>((resolve) => (done = resolve)));
      await gate;
      await route.continue();
      done();
      return;
    }
    await route.continue();
  });
  try {
    await page.goto(fixture.url + "app/fixture");
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    await openPanel(page);
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    await panel.locator('html[data-fixture-ready="true"]').waitFor();
    await settled(page);
    hold = true;
    await panel.getByRole("button", { name: "New chat", exact: true }).click();
    // While its code loads, the person moves on into the host page.
    await page.evaluate(() => {
      const field = Object.assign(document.createElement("input"), { id: "host-field" });
      document.body.append(field);
      field.focus();
    });
    release();
    await Promise.all(held);
    await settled(page);
    expect(await panel.getByRole("dialog").count()).toBe(0);
    await page.keyboard.type("Still here");
    expect(await page.locator("#host-field").inputValue()).toBe("Still here");
    // From the panel again, it opens.
    hold = false;
    await panel.getByRole("button", { name: "New chat", exact: true }).click();
    await panel.getByRole("dialog").waitFor();
  } finally {
    await context.close();
  }
}, 30_000);

test("Chat in the panel shows all chats again after Unread, moves the focus with the pane in front, and Escape goes back one pane", async () => {
  fixture.backend.reset();
  const read = fixture.backend.addChat({ members: [viewer, nora], name: "Project planning", count: 2, end: fixture.backend.now() });
  fixture.backend.addChat({ members: [viewer, nora], name: "Werkstatt", count: 3, unread: 2, end: fixture.backend.now() });
  const context = await newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const chatFrame = () => page.frames().find((frame) => frame.url().includes("/app/chat/panel"))!;
  const focusOn = (name: string) =>
    chatFrame().waitForFunction((name) => {
      const active = document.activeElement;
      return active?.getAttribute("aria-label") === name || active?.getAttribute("href")?.startsWith(name) === true;
    }, name);
  try {
    await page.goto(fixture.url + "app/fixture");
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    await openPanel(page);
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    await panel.locator('html[data-fixture-ready="true"]').waitFor();
    const row = panel.locator(`a[href^="/app/chat/panel/c/${read}"]:visible`);
    await row.waitFor();
    // The views are a choice, never toggles: each shows itself, whichever showed before, and "All chats" shows every
    // chat again without a filter in the address.
    const view = panel.locator('[data-k2-part="Pane"]:not([data-detail]) [data-slot="head"]').getByRole("button").first();
    const address = { all: "/app/chat/panel", unread: "/app/chat/panel?filter=unread", archive: "/app/chat/panel/archive" };
    const label = { all: "All chats", unread: "Unread", archive: "Archive" };
    for (const next of ["unread", "archive", "unread", "all", "archive", "all"] as const) {
      await view.click();
      await settled(page);
      await panel.getByRole("menuitemradio", { name: new RegExp(`^${label[next]}`) }).press("Enter");
      await chatFrame().waitForURL((url) => url.pathname + url.search === address[next]);
      await view.filter({ hasText: label[next] }).waitFor();
    }
    await row.waitFor();
    // Opening a chat moves the focus to its way back; its info, to the info's way back.
    await row.focus();
    await page.keyboard.press("Enter");
    await shows(panel.locator(DETAIL_HEAD), "Project planning").waitFor();
    await focusOn("All chats");
    // An open native popover that the browser dismisses (auto: a picker; hint: a tip) takes Escape first: it closes,
    // the chat and the panel stay.
    for (const kind of ["auto", "hint"]) {
      await panel.locator("html").evaluate((_html, kind) => {
        const popover = Object.assign(document.createElement("div"), { id: `pop-${kind}`, tabIndex: -1, textContent: kind });
        popover.setAttribute("popover", kind);
        document.body.append(popover);
        popover.showPopover();
        popover.focus();
      }, kind);
      await page.keyboard.press("Escape");
      await chatFrame().waitForFunction((kind) => !document.querySelector(`#pop-${kind}`)?.matches(":popover-open"), kind);
      await settled(page);
      expect(await page.locator("[data-cloud-panel-frame]").count()).toBe(1);
      await shows(panel.locator(DETAIL_HEAD), "Project planning").waitFor();
    }
    await panel.locator(DETAIL_HEAD).getByLabel("Chat info", { exact: true }).focus();
    // A live rename computes the head anew; its deeds keep their buttons, so the focus stays on "Chat info".
    fixture.backend.rename(read, "Projektplanung");
    await shows(panel.locator(DETAIL_HEAD), "Projektplanung").waitFor();
    await settled(page);
    await focusOn("Chat info");
    await page.keyboard.press("Enter");
    await shows(panel.locator(DETAIL_HEAD), "Info").waitFor();
    await focusOn("Projektplanung");
    // Escape goes back one pane, and the focus returns to what opened it; on the list Escape closes the panel.
    await page.keyboard.press("Escape");
    await focusOn("Chat info");
    await page.keyboard.press("Escape");
    await row.waitFor();
    await focusOn(`/app/chat/panel/c/${read}`);
    await page.keyboard.press("Escape");
    await page.locator("[data-cloud-panel-frame]").waitFor({ state: "detached" });
  } finally {
    await context.close();
  }
}, 30_000);

test('Chat in the panel keeps one deed per head: Info for a chat, "…" for a discussion, and a thread picker that switches', async () => {
  fixture.backend.reset();
  const now = fixture.backend.now();
  const chat = fixture.backend.addChat({ members: [viewer, nora], name: "Werkstatt", count: 2, end: now });
  const invoice = fixture.backend.addThread(chat, { name: "Rechnung 4471", count: 2, end: now });
  const pickup = fixture.backend.addThread(chat, { name: "Abholung", count: 1, end: now });
  const place = fixture.backend.addChat({ members: [viewer, nora], name: "Ausstellung", count: 1, end: now });
  fixture.backend.setSystem(place, { type: "spaces.space", id: "Space1" });
  const plinth = fixture.backend.addThread(place, { name: "Sockel", description: "Item", count: 1, end: now });
  fixture.backend.resourceThread(place, plinth, {
    ref: { type: "spaces.item", id: "Item01" },
    title: "Sockel",
    permission: "read",
    typeTitle: "Item",
    icon: "ti ti-package",
    status: "Open",
    done: false,
    href: "/app/spaces/items/Item01",
  });
  fixture.backend.followThread(place, plinth, true);
  const context = await newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const chatFrame = () => page.frames().find((frame) => frame.url().includes("/app/chat/panel"))!;
  try {
    await page.goto(fixture.url + "app/fixture");
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    await openPanel(page);
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    await panel.locator('html[data-fixture-ready="true"]').waitFor();
    const head = panel.locator(DETAIL_HEAD);
    // A chat: its head has Info and no "…"; its deeds stand in the Info.
    await chatFrame().goto(new URL(`/app/chat/panel/c/${chat}`, fixture.url).href);
    await panel.locator('html[data-fixture-ready="true"]').waitFor();
    await shows(head, "Werkstatt").waitFor();
    expect(await head.getByLabel("Chat info", { exact: true }).count()).toBe(1);
    expect(await head.getByRole("button", { name: "Chat actions", exact: true }).count()).toBe(0);
    // The narrow head: the name in a row's size with the picker beside it; all threads show, so no dot.
    expect(await head.locator('[data-k2-part="RecordHead"][data-compact]').count()).toBe(1);
    expect(await head.locator('.k2-dot[aria-label="New in another thread"]').count()).toBe(0);
    // The picker switches the thread: its entries are a choice, chosen from the keyboard as with a pointer.
    await head.getByRole("button", { name: "All threads", exact: true }).click();
    await settled(page);
    await panel.getByRole("menuitemradio", { name: /^Rechnung 4471/ }).press("Enter");
    await chatFrame().waitForURL(`**/app/chat/panel/c/${chat}/t/${invoice}`);
    await shows(head, "Rechnung 4471").waitFor();
    // News in "Abholung" while "Rechnung 4471" shows: a dot at the picker says so
    fixture.backend.receiveIn(chat, nora, "Abholung um 7", { thread: pickup });
    await head.locator('.k2-dot[aria-label="New in another thread"]').waitFor();
    // In the info, a live rename keeps the members' "Add people" and the focus on it.
    await head.getByLabel("Chat info", { exact: true }).click();
    const add = panel.getByRole("button", { name: "Add people", exact: true });
    await add.focus();
    fixture.backend.rename(chat, "Werkstatt Nord");
    await shows(head, "Werkstatt Nord").waitFor();
    await settled(page);
    await chatFrame().waitForFunction(() => document.activeElement?.textContent?.trim() === "Add people");
    // A discussion: its head has "…" only, with following it, its element and the Info.
    await chatFrame().goto(new URL(`/app/chat/panel/c/${place}`, fixture.url).href);
    await panel.locator('html[data-fixture-ready="true"]').waitFor();
    await shows(head, "Ausstellung").waitFor();
    // the place's menu opens its discussion, a choice as the thread picker's
    await head.getByRole("button", { name: "All threads", exact: true }).click();
    await settled(page);
    await panel.getByRole("menuitemradio", { name: /^Sockel/ }).press("Enter");
    await chatFrame().waitForURL(`**/app/chat/panel/c/${place}/t/${plinth}`);
    await shows(head, "Sockel").waitFor();
    // Chosen from the keyboard, the focus stands on the way back with its whole ring: the head clips 3 px outside it.
    const ring = () =>
      head.evaluate((element) => {
        const back = element.querySelector<HTMLElement>(
          'a[aria-label="Ausstellung"], a[aria-label^="Back"], .k2-bar-start > :is(a, button)',
        )!;
        const start = back.closest(".k2-bar-start")!.getBoundingClientRect();
        const box = back.getBoundingClientRect();
        return {
          focused: back === document.activeElement,
          visible: back.matches(":focus-visible"),
          whole: start.top <= box.top - 3 && start.bottom >= box.bottom + 3 && start.left <= box.left - 3,
        };
      });
    await chatFrame().waitForFunction(() => document.activeElement?.closest(".k2-bar-start") !== null);
    await settled(page);
    expect(await ring()).toEqual({ focused: true, visible: true, whole: true });
    // Chosen with the pointer, the focus moves there too, without a ring.
    await head.locator(".k2-bar-start > a").first().click();
    await shows(head, "Ausstellung").waitFor();
    await head.getByRole("button", { name: /^(All threads|General)$/ }).click();
    await settled(page);
    await panel.getByRole("menuitemradio", { name: /^Sockel/ }).click();
    await shows(head, "Sockel").waitFor();
    await chatFrame().waitForFunction(() => document.activeElement?.closest(".k2-bar-start") !== null);
    expect(await ring()).toEqual({ focused: true, visible: false, whole: true });
    expect(await head.getByLabel("Chat info", { exact: true }).count()).toBe(0);
    expect(await head.getByRole("button", { name: "You follow", exact: true }).count()).toBe(0);
    await head.getByRole("button", { name: "Chat actions", exact: true }).click();
    await settled(page);
    expect(
      await panel
        .getByRole("menu")
        .locator('[role^="menuitem"]')
        .evaluateAll((items) => items.map((item) => item.textContent?.trim())),
    ).toEqual(["You follow", "Open in Item ↗", "Chat info"]);
  } finally {
    await context.close();
  }
}, 30_000);

for (const width of [1440, 390]) {
  test(`Chat starts in the discussion about the host page's resource and follows its place at ${width}px`, async () => {
    fixture.backend.reset();
    fixture.allowChatContext(true);
    const other = fixture.backend.addChat({ members: [viewer, nora], name: "Project planning", count: 2, end: fixture.backend.now() });
    const shelf = fixture.backend.addChat({ members: [viewer, nora], name: "Lager Ost", count: 2, end: fixture.backend.now() });
    fixture.backend.setSystem(shelf, { type: "inventory.collection", id: "Shelf-7" });
    const yard = fixture.backend.addChat({ members: [viewer, nora], name: "Hof West", count: 1, end: fixture.backend.now() });
    fixture.backend.setSystem(yard, { type: "inventory.collection", id: "Yard-2" });
    const context = await newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    const chatFrame = () => {
      const frame = page.frames().find((frame) => frame.url().includes("/app/chat/panel"));
      if (!frame) throw new Error("Missing real Chat panel frame");
      return frame;
    };
    try {
      await page.goto(fixture.url + "app/fixture/board/Shelf-7");
      await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === "true");
      await openPanel(page);
      const panel = page.frameLocator("[data-cloud-panel-frame]");
      const header = panel.locator(DETAIL_HEAD);
      await shows(header, "Lager Ost").waitFor();
      await panel.locator('html[data-fixture-ready="true"]').waitFor();
      expect(new URL(chatFrame().url()).pathname).toBe(`/app/chat/panel/c/${shelf}`);
      // The shared context the slot gave the panel; later moves continue its page and sequence.
      const shared = JSON.parse(new URL(chatFrame().url()).searchParams.get("cloud_panel_context")!) as { pageId: string; seq: number };
      // No way out of the panel and no head row; the resource's own discussion needs no way back to itself.
      expect(await panel.locator('a[href^="/app/chat/c/"]').count()).toBe(0);
      expect(await header.getByRole("link", { name: "Chat about Lager Ost", exact: true }).count()).toBe(0);
      if (process.env.PANEL_SCREENSHOTS) {
        mkdirSync(process.env.PANEL_SCREENSHOTS, { recursive: true });
        await page.screenshot({ path: resolve(process.env.PANEL_SCREENSHOTS, `chat-resource-light-${width}.png`), animations: "disabled" });
      }
      // "All chats", the way back at the start of the head line, switches chats inside the panel. The list's head has
      // "For you", the search and "New chat"; the place of the host page stands first in the list, as "This page".
      const allChats = header.getByRole("link", { name: "All chats", exact: true });
      await allChats.focus();
      await page.keyboard.press("Enter");
      const otherRow = panel.locator(`a[href="/app/chat/panel/c/${other}"]:visible`);
      await otherRow.waitFor();
      expect(await panel.getByRole("button", { name: "New chat", exact: true }).count()).toBe(1);
      expect(await panel.getByRole("link", { name: "For you", exact: true }).count()).toBe(1);
      const back = panel.locator(`a[href="/app/chat/panel/c/${shelf}"]:visible`);
      await back.waitFor();
      // "This page" is the list's first row, in the chats' form (the list's slot, its lead's size)
      expect(
        await panel
          .locator('[data-k2-part="VirtualList"] > .k2-virtual-item:first-of-type [data-k2-part="Row"]', { hasText: "This page" })
          .filter({ visible: true })
          .count(),
      ).toBe(1);
      // the list's rows part as in the full page: a subtle line from their text on, none under the last
      const parted = await panel.locator('[data-k2-part="VirtualList"] > .k2-virtual-item').evaluateAll((items) =>
        items.map((item) => {
          const row = item.querySelector<HTMLElement>(".k2-row")!;
          const line = getComputedStyle(row, "::after");
          return [
            item.hasAttribute("data-last"),
            getComputedStyle(row).borderBottomWidth,
            line.content === "none" ? "none" : line.borderBottomWidth,
          ];
        }),
      );
      expect(parted.map(([last, row, line]) => (last ? line : `${row}/${line}`))).toEqual(
        parted.map(([last]) => (last ? "none" : "0px/1px")),
      );
      if (process.env.PANEL_SCREENSHOTS)
        await page.screenshot({
          path: resolve(process.env.PANEL_SCREENSHOTS, `chat-resource-list-light-${width}.png`),
          animations: "disabled",
        });
      await otherRow.click();
      await shows(header, "Project planning").waitFor();
      // From another chat the way back leads to the list, where "This page" leads to the place's discussion again.
      await allChats.click();
      await back.click();
      await shows(header, "Lager Ost").waitFor();
      expect(new URL(chatFrame().url()).pathname).toBe(`/app/chat/panel/c/${shelf}`);
      // The host page moves to another resource, as a page swap does: the panel follows from the old discussion. Its
      // context messages count once the panel's receiver is in place (#4538).
      await panel.locator("html[data-cloud-panel-ready]").waitFor();
      const move = (id: string, seq: number) =>
        page.evaluate(
          ({ pageId, id, seq }) => {
            const frame = document.querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]")!;
            frame.contentWindow!.postMessage(
              {
                type: "cloud.panel.context",
                v: 1,
                context: { v: 1, seq, pageId, app: "fixture", scope: { type: "inventory.collection", id } },
              },
              location.origin,
            );
          },
          { pageId: shared.pageId, id, seq },
        );
      await move("Yard-2", shared.seq + 1);
      await shows(header, "Hof West").waitFor();
      await page.waitForFunction(
        (path) => document.querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]")?.contentWindow?.location.pathname === path,
        `/app/chat/panel/c/${yard}`,
      );
      // Away from the resource's discussion, a host move only changes where "This page" leads.
      await header.getByRole("link", { name: "All chats", exact: true }).click();
      await otherRow.click();
      await shows(header, "Project planning").waitFor();
      // The panel looks the place up first; only its answer decides whether the panel follows, so the check waits for
      // that answer and what it started, not merely for a quiet page.
      const located = page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          response.url().includes("/system-chats/for-resource?") &&
          new URL(response.url()).searchParams.get("id") === "Shelf-7",
      );
      await move("Shelf-7", shared.seq + 2);
      await located;
      await settled(page);
      expect(new URL(chatFrame().url()).pathname).toBe(`/app/chat/panel/c/${other}`);
      await header.getByRole("link", { name: "All chats", exact: true }).click();
      // "This page" now leads to the new place's discussion
      await panel.locator('[data-k2-part="Row"]', { hasText: "This page" }).locator(`a[href="/app/chat/panel/c/${shelf}"]`).waitFor();
      expect(new URL(chatFrame().url()).pathname).not.toBe(`/app/chat/panel/c/${shelf}`);
      // A place without a discussion leaves no way back to a stale one.
      await move("Unknown-1", shared.seq + 3);
      await panel.locator('[data-k2-part="Row"]', { hasText: "This page" }).waitFor({ state: "detached" });
      await page.evaluate(() => {
        document.documentElement.classList.remove("light");
        document.documentElement.classList.add("dark");
        window.dispatchEvent(new Event("cloud:theme-preference"));
      });
      await panel.locator("html.dark").waitFor();
      if (process.env.PANEL_SCREENSHOTS)
        await page.screenshot({ path: resolve(process.env.PANEL_SCREENSHOTS, `chat-resource-dark-${width}.png`), animations: "disabled" });
    } finally {
      fixture.allowChatContext(false);
      await context.close();
    }
  }, 30_000);
}

for (const width of [1440, 390]) {
  test(`Chat shows a ready discussion about a resource nobody wrote about and starts it with the first message at ${width}px`, async () => {
    fixture.backend.reset();
    fixture.allowChatContext(true);
    fixture.backend.emptyContainer({ type: "inventory.collection", id: "Bay-9" }, "Halle Süd");
    const shelf = fixture.backend.addChat({ members: [viewer, nora], name: "Lager Ost", count: 1, end: fixture.backend.now() });
    fixture.backend.setSystem(shelf, { type: "inventory.collection", id: "Shelf-7" });
    const context = await newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    const frame = () => page.frames().find((candidate) => candidate.url().includes("/app/chat/panel"))!;
    const starts = () =>
      fixture.backend.systemRequests.filter(
        (request) => request.path === "/api/chat/system-chats/for-resource" && !("type" in request.query),
      ).length;
    try {
      // A chat opened in the panel before is remembered; the ready start of another resource must not give way to it.
      await page.goto(fixture.url + "app/fixture/board/Shelf-7");
      await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === "true");
      await openPanel(page);
      const panel = page.frameLocator("[data-cloud-panel-frame]");
      await shows(panel.locator(DETAIL_HEAD), "Lager Ost").waitFor();
      await panel.locator('html[data-fixture-ready="true"]').waitFor();
      await page.goto(fixture.url + "app/fixture/board/Bay-9");
      await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === "true");
      // A phone does not keep the sheet open across pages.
      if (width < 1024) await openPanel(page);
      await panelReady(page);
      const start = panel.getByRole("region", { name: "About Halle Süd", exact: true });
      await start.getByText("Write the first message below.", { exact: true }).waitFor();
      await panel.locator('html[data-fixture-ready="true"]').waitFor();
      await frame().evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(new URL(frame().url()).pathname).toBe("/app/chat/panel/resource");
      await frame().goto(frame().url());
      await start.getByText("Write the first message below.", { exact: true }).waitFor();
      await panel.locator('html[data-fixture-ready="true"]').waitFor();
      expect(new URL(frame().url()).pathname).toBe("/app/chat/panel/resource");
      // Looking creates nothing.
      expect(starts()).toBe(0);
      if (process.env.PANEL_SCREENSHOTS) {
        mkdirSync(process.env.PANEL_SCREENSHOTS, { recursive: true });
        await page.screenshot({
          path: resolve(process.env.PANEL_SCREENSHOTS, `chat-resource-start-light-${width}.png`),
          animations: "disabled",
        });
      }
      // Files wait for the discussion: "+" is in its place, and its entry says so and is not available yet.
      await start.getByRole("button", { name: "Add to chat", exact: true }).click();
      const attach = panel.getByRole("menuitem", { name: "Attach files after the first message", exact: true });
      expect(await attach.isDisabled()).toBe(true);
      await page.keyboard.press("Escape");
      await attach.waitFor({ state: "detached" });
      await settled(page);
      const composer = start.locator('textarea:not([aria-hidden="true"])');
      const before = await composer.boundingBox();
      await composer.fill("Wer prüft die Anlieferung?");
      await composer.press("Enter");
      await panel.locator('[data-status="sent"]').filter({ hasText: "Wer prüft die Anlieferung?" }).waitFor();
      expect(starts()).toBe(1);
      expect(new URL(frame().url()).pathname).toMatch(/^\/app\/chat\/panel\/c\/[^/]+$/);
      // The composer keeps its place from the ready start into the started discussion: same left edge, same bottom.
      const after = await panel.locator('.chat-conversation textarea:not([aria-hidden="true"])').boundingBox();
      expect(Math.abs(after!.x - before!.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(after!.y + after!.height - (before!.y + before!.height))).toBeLessThanOrEqual(1);
    } finally {
      fixture.allowChatContext(false);
      await context.close();
    }
  }, 30_000);
}

for (const known of [true, false]) {
  test(`Chat opens the discussion of a place shared only after the panel loaded, as after Allow, ${known ? "with a chat" : "before anyone wrote"}, and never shows the list it leaves`, async () => {
    fixture.backend.reset();
    const shelf = fixture.backend.addChat({ members: [viewer, nora], name: "Lager Ost", count: 1, end: fixture.backend.now() });
    if (known) fixture.backend.setSystem(shelf, { type: "inventory.collection", id: "Shelf-7" });
    else fixture.backend.emptyContainer({ type: "inventory.collection", id: "Shelf-7" }, "Halle Süd");
    const context = await newContext({ reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    // The panel locates the shared place; holding that read keeps the moment between the place and its discussion.
    let release!: () => void;
    const located = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/chat/system-chats/for-resource?**", async (route) => {
      await located;
      await route.continue();
    });
    try {
      // Without consent yet, the panel loads without a place and shows its start.
      await page.goto(fixture.url + "app/fixture/board/Shelf-7");
      await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === "true");
      await openPanel(page);
      const panel = page.frameLocator("[data-cloud-panel-frame]");
      await panel.locator('html[data-fixture-ready="true"]').waitFor();
      // the shell shares the place by message below; it counts once the panel's receiver is in place (#4538)
      await panel.locator("html[data-cloud-panel-ready]").waitFor();
      const frame = () => page.frames().find((candidate) => candidate.url().includes("/app/chat/panel"))!;
      expect(new URL(frame().url()).pathname).toBe("/app/chat/panel");
      // From here on, count every chat list the panel builds, also one replaced within the same task.
      await frame().evaluate(() => {
        const seen = { lists: 0 };
        (window as unknown as { listsBuilt: typeof seen }).listsBuilt = seen;
        new MutationObserver((records) => {
          for (const record of records)
            for (const node of record.addedNodes)
              if (
                node instanceof Element &&
                (node.matches('[data-k2-part="VirtualList"]') || node.querySelector('[data-k2-part="VirtualList"]'))
              )
                seen.lists++;
        }).observe(document.body, { childList: true, subtree: true });
      });
      // The shell then shares the place by message, as it does once the reader allowed it.
      await page.evaluate(() => {
        document.querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]")!.contentWindow!.postMessage(
          {
            type: "cloud.panel.context",
            v: 1,
            context: {
              v: 1,
              seq: 1,
              pageId: crypto.randomUUID(),
              app: "inventory",
              scope: { type: "inventory.base", id: "Base-1" },
              open: [{ type: "inventory.collection", id: "Shelf-7" }],
            },
          },
          location.origin,
        );
      });
      // Until the discussion is found, the panel shows it loading, with its way back, not the list it is about to leave.
      const loading = panel.locator('.chat-resource-start[aria-busy="true"]');
      await loading.waitFor();
      expect(await panel.locator(DETAIL_HEAD).getByRole("link", { name: "All chats" }).count()).toBe(1);
      release();
      if (known) {
        await shows(panel.locator(DETAIL_HEAD), "Lager Ost").waitFor();
        await page.waitForFunction(
          (path) => document.querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]")?.contentWindow?.location.pathname === path,
          `/app/chat/panel/c/${shelf}`,
        );
      } else await panel.getByRole("region", { name: "About Halle Süd", exact: true }).waitFor();
      expect(await loading.count()).toBe(0);
      expect(await frame().evaluate(() => (window as unknown as { listsBuilt: { lists: number } }).listsBuilt.lists)).toBe(0);
    } finally {
      release();
      await context.close();
    }
  }, 30_000);
}

test("Chat follows only the latest host place when earlier places answer late", async () => {
  fixture.backend.reset();
  fixture.allowChatContext(true);
  const ids: Record<string, string> = {};
  for (const [place, name] of [
    ["Shelf-7", "Lager Ost"],
    ["Yard-2", "Hof West"],
    ["Dock-3", "Rampe Nord"],
  ] as const) {
    ids[place] = fixture.backend.addChat({ members: [viewer, nora], name, count: 1, end: fixture.backend.now() });
    fixture.backend.setSystem(ids[place], { type: "inventory.collection", id: place });
  }
  const context = await newContext({ reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const gates = new Map<string, () => void>();
  const hold = (place: string) =>
    new Promise<void>((resolve) => {
      gates.set(place, resolve);
    });
  const held = new Map<string, Promise<void>>();
  // The test knows each read it holds from its own route: when it arrives, and when its answer has been handed to the
  // page or the page dropped it. A wait for the page's response event misses a read the page cancels (#4538).
  const reached = new Map<string, () => void>();
  const handled = new Map<string, () => void>();
  const once = (marks: Map<string, () => void>, place: string) => new Promise<void>((resolve) => marks.set(place, resolve));
  // a step that does not come fails by its name within the page's 8 s, not as the test's 30 s timeout
  const within = (step: string, done: Promise<void>) =>
    Promise.race([done, new Promise<never>((_, fail) => setTimeout(() => fail(new Error(`${step} did not happen within 8 s`)), 8_000))]);
  // The panel follows by locating the new place; that read is what the test holds back.
  await page.route("**/api/chat/system-chats/for-resource?**", async (route) => {
    const place = new URL(route.request().url()).searchParams.get("id") ?? "";
    reached.get(place)?.();
    try {
      await held.get(place);
      await route.fulfill({ response: await route.fetch() });
    } catch {
      // the page dropped the read while it was held: no answer comes back, which is as late as an answer gets
    } finally {
      handled.get(place)?.();
    }
  });
  try {
    await page.goto(fixture.url + "app/fixture/board/Shelf-7");
    await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === "true");
    await openPanel(page);
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    const header = panel.locator(DETAIL_HEAD);
    await shows(header, "Lager Ost").waitFor();
    await panel.locator('html[data-fixture-ready="true"]').waitFor();
    // The panel takes context messages once its receiver is in place, which it marks as the shell's controller reads it;
    // a message posted before that is lost, and the panel never asks for the place it names (#4538).
    await panel.locator("html[data-cloud-panel-ready]").waitFor();
    const frame = () => page.frames().find((candidate) => candidate.url().includes("/app/chat/panel"))!;
    const shared = JSON.parse(new URL(frame().url()).searchParams.get("cloud_panel_context")!) as { pageId: string; seq: number };
    let seq = shared.seq;
    const move = (id: string) =>
      page.evaluate(
        ({ pageId, id, seq }) => {
          document.querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]")!.contentWindow!.postMessage(
            {
              type: "cloud.panel.context",
              v: 1,
              context: { v: 1, seq, pageId, app: "fixture", scope: { type: "inventory.collection", id } },
            },
            location.origin,
          );
        },
        { pageId: shared.pageId, id, seq: ++seq },
      );
    // A -> B (late) -> A: the late answer for B neither moves the panel nor changes the way back.
    // The frame has handled what it received once two of its frames have drawn.
    const drawn = () =>
      frame().evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    held.set("Yard-2", hold("Yard-2"));
    const asked = once(reached, "Yard-2");
    const late = once(handled, "Yard-2");
    await move("Yard-2");
    // the read for B is on its way and held before the panel moves back to A
    await within("the read for B arrives", asked);
    await move("Shelf-7");
    gates.get("Yard-2")!();
    await within("the answer for B is handed over or dropped", late);
    await drawn();
    expect(new URL(frame().url()).pathname).toBe(`/app/chat/panel/c/${ids["Shelf-7"]}`);
    expect(await header.getByRole("link", { name: /^Chat about/ }).count()).toBe(0);
    // B opens slowly, then C arrives: the panel ends at C, with its address in step.
    held.delete("Yard-2");
    let releaseSnapshot!: () => void;
    const snapshot = new Promise<void>((resolve) => {
      releaseSnapshot = resolve;
    });
    await page.route(`**/api/chat/conversations/${ids["Yard-2"]}/snapshot**`, async (route) => {
      await snapshot;
      await route.continue();
    });
    const slow = page.waitForRequest(`**/api/chat/conversations/${ids["Yard-2"]}/snapshot**`);
    await move("Yard-2");
    const pending = await slow;
    await move("Dock-3");
    await shows(header, "Rampe Nord").waitFor();
    releaseSnapshot();
    // The superseded open may abort its read; either way the frame has its answer or its failure.
    await pending.response().catch(() => null);
    await drawn();
    expect(new URL(frame().url()).pathname).toBe(`/app/chat/panel/c/${ids["Dock-3"]}`);
    expect(await shows(header, "Rampe Nord").count()).toBe(1);
    // A follow must not move an unfinished message to the next discussion.
    const composer = panel.locator('.chat-conversation textarea:not([aria-hidden="true"])');
    await composer.fill("Draft for the dock");
    await move("Shelf-7");
    await drawn();
    expect(new URL(frame().url()).pathname).toBe(`/app/chat/panel/c/${ids["Dock-3"]}`);
    expect(await composer.inputValue()).toBe("Draft for the dock");
  } finally {
    for (const release of gates.values()) release();
    fixture.allowChatContext(false);
    await context.close();
  }
}, 30_000);

for (const width of [1440, 390]) {
  test(`Assistant saves a new panel draft, resumes it and resolves a lost send at ${width}px`, async () => {
    fixture.assistant.reset();
    fixture.allowContext(width === 1440);
    const context = await newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    try {
      await page.goto(fixture.url + "app/fixture");
      await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === "true");
      await openPanel(page, "assistant");
      const panel = page.frameLocator("[data-cloud-panel-frame]");
      await panel.locator('html[data-fixture-ready="true"]').waitFor();
      const composer = panel.locator('textarea:not([aria-hidden="true"])');
      if (width === 1440) expect(await page.locator("[data-cloud-panel-frame]").getAttribute("src")).toContain("cloud_panel_context");
      // The empty panel shows no suggestions; "All chats" sits at the end below the field and takes keyboard focus.
      expect(await panel.locator(".assistant-starters").count()).toBe(0);
      const allChats = panel.getByRole("button", { name: "All chats", exact: true });
      const [idleBox, allChatsBox] = [await composer.boundingBox(), await allChats.boundingBox()];
      expect(allChatsBox!.y).toBeGreaterThanOrEqual(idleBox!.y + idleBox!.height);
      expect(allChatsBox!.x).toBeGreaterThan(idleBox!.x + idleBox!.width / 2);
      await composer.focus();
      // The controls of the field come first; "All chats" follows them.
      for (let step = 0; step < 12 && !(await allChats.evaluate((element) => element === document.activeElement)); step++)
        await page.keyboard.press("Tab");
      await settled(page);
      expect(await allChats.evaluate((element) => element === document.activeElement && element.matches(":focus-visible"))).toBe(true);
      expect(await allChats.boundingBox()).toEqual(allChatsBox);
      expect(await composer.boundingBox()).toEqual(idleBox);
      await composer.fill("Assistant draft from this panel");
      await settled(page);
      expect(await composer.inputValue()).toBe("Assistant draft from this panel");
      expect(await panel.getByText("Draft not saved yet", { exact: true }).isVisible()).toBe(false);
      expect(await composer.boundingBox()).toEqual(idleBox);
      await page.locator('[data-cloud-panel-provider="second"]').click();
      expect(await page.locator("#cloud-panel").getAttribute("data-provider")).toBe("assistant");
      await panel.getByText("Draft not saved yet", { exact: true }).waitFor({ state: "hidden" });
      expect(fixture.assistant.conversations.size).toBe(1);
      await page.locator('[data-cloud-panel-provider="second"]').click();
      await page.locator('#cloud-panel[data-provider="second"][data-state="ready"]').waitFor();
      await page.locator('[data-cloud-panel-provider="assistant"]').click();
      await composer.waitFor();
      await page.waitForFunction(
        () =>
          document
            .querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]")
            ?.contentDocument?.querySelector<HTMLTextAreaElement>("textarea")?.value === "Assistant draft from this panel",
      );
      // The panel now holds a saved chat without messages: the row also offers a new chat, without moving "All chats".
      await panel.getByRole("button", { name: "New chat", exact: true }).waitFor();
      expect(await allChats.boundingBox()).toEqual(allChatsBox);
      if (width === 1440) fixture.assistant.loseSend();
      else fixture.assistant.rejectSend();
      await panel.getByRole("button", { name: "Send message", exact: true }).click();
      await panel.getByText("Message status is unclear", { exact: true }).waitFor();
      expect(fixture.assistant.submitted()).toBe(width === 1440 ? 1 : 0);
      await page.locator('[data-cloud-panel-provider="second"]').click();
      expect(await page.locator("#cloud-panel").getAttribute("data-provider")).toBe("assistant");
      await panel.getByRole("button", { name: width === 1440 ? "Check message status" : "Retry the same message", exact: true }).click();
      await panel.getByText("Message status is unclear", { exact: true }).waitFor({ state: "hidden" });
      expect(fixture.assistant.submitted()).toBe(1);
      expect(fixture.assistant.conversations.size).toBe(1);
      const submissions = fixture.assistant.requests.filter((request) => request.path.endsWith("/turns"));
      expect(submissions).toHaveLength(width === 1440 ? 1 : 2);
      if (submissions.length === 2) expect(submissions[1]!.body).toEqual(submissions[0]!.body);
      await panel.getByText("The project plan is ready for your review.", { exact: true }).waitFor();
      expect(await composer.inputValue()).toBe("");
      await composer.fill("Next unsent draft");
      await page.locator("[data-cloud-panel-close]").click();
      await panel.getByText("Draft not saved yet", { exact: true }).waitFor({ state: "hidden" });
      await page.locator("[data-cloud-panel-close]").click();
      await openPanel(page, "assistant");
      await page.waitForFunction(
        () =>
          document
            .querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]")
            ?.contentDocument?.querySelector<HTMLTextAreaElement>("textarea")?.value === "Next unsent draft",
      );
      await page.reload();
      await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === "true");
      if (width < 640) {
        await openPanel(page, "assistant");
      }
      await panelReady(page, "assistant");
      await page.waitForFunction(
        () =>
          document
            .querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]")
            ?.contentDocument?.querySelector<HTMLTextAreaElement>("textarea")?.value === "Next unsent draft",
      );
      // No head row: the open chat's quiet row under the composer starts a new chat or opens the application.
      expect(await panel.getByRole("button", { name: "Recent and all chats", exact: true }).count()).toBe(0);
      expect(await panel.getByRole("link", { name: "Open full view", exact: true }).count()).toBe(0);
      expect(await panel.getByRole("button", { name: "New chat", exact: true }).isVisible()).toBe(true);
      expect(await page.locator("#cloud-panel").getAttribute("data-provider")).toBe("assistant");
      const box = await composer.boundingBox();
      expect(box && box.y >= 0 && box.y + box.height <= 900).toBe(true);
      if (width === 1440) {
        await page.getByRole("textbox", { name: "Host note", exact: true }).fill("Host stays usable");
      }
      if (process.env.PANEL_SCREENSHOTS) {
        mkdirSync(process.env.PANEL_SCREENSHOTS, { recursive: true });
        await page.screenshot({ path: resolve(process.env.PANEL_SCREENSHOTS, `assistant-result-light-${width}.png`) });
      }
      await verifyPanelGeometry(page, width);
      if (width === 1440) {
        await page.setViewportSize({ width: 1024, height: 900 });
        await verifyPanelGeometry(page, 1024);
        expect(await composer.inputValue()).toBe("Next unsent draft");
        if (process.env.PANEL_SCREENSHOTS)
          await page.screenshot({
            path: resolve(process.env.PANEL_SCREENSHOTS, "assistant-result-light-1024.png"),
            animations: "disabled",
          });
        await page.setViewportSize({ width, height: 900 });
      }
      await page.evaluate(() => {
        document.documentElement.classList.remove("light");
        document.documentElement.classList.add("dark");
        window.dispatchEvent(new Event("cloud:theme-preference"));
      });
      await panel.locator("html.dark").waitFor();
      if (process.env.PANEL_SCREENSHOTS)
        await page.screenshot({ path: resolve(process.env.PANEL_SCREENSHOTS, `assistant-result-dark-${width}.png`) });
      await panel.getByRole("link", { name: "Open in Gustav", exact: true }).click();
      await page.waitForURL("**/app/assistant?conversation=*");
      await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === "true");
      expect(await page.locator('textarea:not([aria-hidden="true"])').inputValue()).toBe("Next unsent draft");
      expect(fixture.assistant.submitted()).toBe(1);
      // After the way from the panel to the full chat, focus lands on the page's main region, the card on a phone.
      // A landing point is not a control: no ink edge, no browser ring along the card.
      await settled(page);
      expect(
        await page.locator("main.layout-content-main").evaluate((main: HTMLElement) => {
          if (!main.hasAttribute("tabindex")) main.tabIndex = -1;
          main.focus();
          const probe = document.body.appendChild(document.createElement("i"));
          probe.style.color = "var(--k2b-text)";
          const ink = getComputedStyle(probe).color;
          probe.remove();
          const style = getComputedStyle(main);
          const edge = Number.parseFloat(style.borderTopWidth);
          return {
            focused: document.activeElement === main,
            edge: edge <= 1 && (edge === 0 || style.borderTopColor !== ink),
            ring: style.outlineStyle === "none" || Number.parseFloat(style.outlineWidth) === 0,
          };
        }),
      ).toEqual({ focused: true, edge: true, ring: true });
    } catch (error) {
      await page.screenshot({ path: resolve(tmpdir(), `assistant-panel-failure-${width}.png`) });
      console.error(JSON.stringify({ requests: fixture.assistant.requests, conversations: [...fixture.assistant.conversations.values()] }));

      throw error;
    } finally {
      fixture.allowContext(false);
      await context.close();
    }
  }, 45_000);
}

test("Assistant keeps an uploading panel mounted and restores the confirmed file draft", async () => {
  fixture.assistant.reset();
  const release = fixture.assistant.holdUpload();
  const context = await newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  try {
    await page.goto(fixture.url + "app/fixture");
    await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === "true");
    await openPanel(page, "assistant");
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    await panel.locator('html[data-fixture-ready="true"]').waitFor();
    await panel
      .locator('input[type="file"]')
      .setInputFiles({ name: "planning.txt", mimeType: "text/plain", buffer: Buffer.from("Synthetic project notes") });
    await panel.getByText("planning.txt", { exact: true }).waitFor();
    const upload = page.waitForRequest((request) => request.url().includes("/draft/files/") && request.method() === "PUT");
    await page.locator("[data-cloud-panel-close]").click();
    await panel.getByRole("button", { name: "Save drafts", exact: true }).click();
    await upload;
    await page.locator('[data-cloud-panel-provider="second"]').click();
    expect(await page.locator("#cloud-panel").getAttribute("data-provider")).toBe("assistant");
    await panel.getByText("Draft not saved yet", { exact: true }).waitFor();
    const chat = [...fixture.assistant.conversations.keys()][0]!;
    expect(fixture.assistant.draftFiles(chat)).toEqual([]);
    release();
    await panel.getByText("Draft not saved yet", { exact: true }).waitFor({ state: "hidden" });
    await page.locator('[data-cloud-panel-provider="second"]').click();
    await page.locator('#cloud-panel[data-provider="second"][data-state="ready"]').waitFor();
    await page.locator('[data-cloud-panel-provider="assistant"]').click();
    await panel.getByText("planning.txt", { exact: true }).waitFor();
    expect(fixture.assistant.uploads()).toBe(1);
    const [stored, ...others] = fixture.assistant.draftFiles(chat);
    expect(others).toEqual([]);
    expect(stored).toMatchObject({ name: "planning.txt", mediaType: expect.stringMatching(/^text\/plain/), size: 23 });
    expect(fixture.assistant.draftOf(chat).content).toEqual([{ type: "upload", ...stored! }]);
  } finally {
    release();
    await context.close();
  }
}, 30_000);

for (const provider of ["chat", "assistant"] as const) {
  test(`${provider} disables SSR editing until its panel guard and drafts are ready`, async () => {
    fixture.backend.reset();
    fixture.assistant.reset();
    const id = fixture.backend.addChat({ members: [viewer, nora], name: "SSR guard", count: 1, end: fixture.backend.now() });
    const context = await newContext();
    const page = await context.newPage();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holdScripts = false;
    await page.route("**/*", async (route) => {
      const request = route.request();
      if (holdScripts && request.resourceType() === "script" && request.frame().parentFrame()) await gate;
      await route.continue();
    });
    try {
      await page.goto(fixture.url + "app/fixture");
      await page.locator('html[data-fixture-ready="true"]').waitFor();
      await openPanel(page);
      const panel = page.frameLocator("[data-cloud-panel-frame]");
      await panel.locator('html[data-fixture-ready="true"]').waitFor();
      holdScripts = true;
      if (provider === "chat") {
        // Force a document load: an already mounted Chat handles ordinary internal clicks in place.
        const frame = page.frames().find((frame) => frame.url().includes("/app/chat/panel"));
        if (!frame) throw new Error("Missing real Chat panel frame");
        await frame.goto(fixture.url + `app/chat/panel/c/${id}`, { waitUntil: "commit" });
      } else await page.locator('[data-cloud-panel-provider="assistant"]').click();
      const composer = panel.locator('textarea:not([aria-hidden="true"])');
      await composer.waitFor();
      expect(await composer.isDisabled()).toBe(true);
      expect(await panel.locator('html[data-fixture-ready="true"]').count()).toBe(0);
      // Only Assistant links out of its panel; that link opens in the host until the guard is registered.
      const fullView = panel.getByRole("link", { name: "Open in Gustav", exact: true });
      if (provider === "assistant") expect(await fullView.getAttribute("target")).toBe("_top");
      release();
      await panel.locator('html[data-fixture-ready="true"]').waitFor();
      if (provider === "assistant") expect(await fullView.getAttribute("target")).toBeNull();
      await composer.fill("Input after guard registration");
      expect(await composer.inputValue()).toBe("Input after guard registration");
    } finally {
      release();
      await context.close();
    }
  }, 30_000);
}

test("Assistant keeps the chosen conversation when an older empty creation completes", async () => {
  fixture.assistant.reset();
  fixture.assistant.addConversation("Chat2A", "Ongoing conversation A");
  fixture.assistant.addExchange("Chat2A");
  fixture.assistant.addConversation("Chat2B", "Chosen conversation B");
  const release = fixture.assistant.holdCreate();
  const context = await newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  try {
    await page.goto(fixture.url + "app/fixture");
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    await page.evaluate(() => sessionStorage.setItem("cloud.assistant.panel:fixture-user", "Chat2A"));
    await openPanel(page, "assistant");
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    await panel.locator('html[data-fixture-ready="true"]').waitFor();
    await panel.getByRole("button", { name: "New chat", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]")?.contentDocument?.querySelector("textarea")?.disabled ===
        true,
    );
    await switchPanelChat(page, "Chat2B");
    await panel.locator('a[href="/app/assistant?conversation=Chat2B"]').waitFor();
    release();
    await panel.locator('textarea:not([aria-hidden="true"]):enabled').waitFor();
    await page.locator('[data-cloud-panel-provider="second"]').click();
    await page.locator('#cloud-panel[data-provider="second"][data-state="ready"]').waitFor();
    await page.locator('[data-cloud-panel-provider="assistant"]').click();
    await panel.locator('a[href="/app/assistant?conversation=Chat2B"]').waitFor();
    expect(fixture.assistant.conversations.size).toBe(3);
  } finally {
    release();
    await context.close();
  }
}, 30_000);

test("Assistant locks a lost queue receipt and checks it without saving or enqueueing again", async () => {
  fixture.assistant.reset();
  fixture.assistant.addConversation("Chat2B");
  fixture.assistant.run("Chat2B");
  const context = await newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  try {
    await context.addInitScript(() => {
      if (location.pathname === "/app/fixture") sessionStorage.setItem("cloud.assistant.panel:fixture-user", "Chat2B");
    });
    await page.goto(fixture.url + "app/fixture");
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    await openPanel(page, "assistant");
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    const composer = panel.locator('textarea:not([aria-hidden="true"])');
    await composer.fill("Queued follow-up");
    fixture.assistant.loseSend();
    await panel.getByRole("button", { name: "Queue message", exact: true }).click();
    await panel.getByText("Message status is unclear", { exact: true }).waitFor();
    expect(fixture.assistant.queued()).toBe(1);
    expect(await composer.isDisabled()).toBe(true);
    expect(await panel.getByRole("button", { name: "Keep local", exact: true }).count()).toBe(0);
    const writes = fixture.assistant.requests.filter((r) => r.path.endsWith("/draft") || r.path.endsWith("/turns")).length;
    await panel.getByRole("button", { name: "Save drafts", exact: true }).click();
    await page.locator('[data-cloud-panel-provider="second"]').click();
    expect(await page.locator("#cloud-panel").getAttribute("data-provider")).toBe("assistant");
    await panel.getByRole("button", { name: "Check message status", exact: true }).click();
    await panel.getByText("Message status is unclear", { exact: true }).waitFor({ state: "hidden" });
    expect(await composer.inputValue()).toBe("");
    expect(fixture.assistant.requests.filter((r) => r.path.endsWith("/draft") || r.path.endsWith("/turns"))).toHaveLength(writes);
    expect(fixture.assistant.queued()).toBe(1);
    await page.locator('[data-cloud-panel-provider="second"]').click();
    await page.locator('#cloud-panel[data-provider="second"][data-state="ready"]').waitFor();
  } finally {
    await context.close();
  }
}, 30_000);

test("Assistant offers a confirmed local exit when message status remains inaccessible", async () => {
  fixture.assistant.reset();
  fixture.assistant.addConversation("Chat2A", "Other draft A");
  fixture.assistant.addConversation("Chat2B", "Unclear message B");
  const context = await newContext({ viewport: { width: 390, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  try {
    await page.goto(fixture.url + "app/fixture");
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    await page.evaluate(() => sessionStorage.setItem("cloud.assistant.panel:fixture-user", "Chat2A"));
    await openPanel(page, "assistant");
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    const composer = panel.locator('textarea:not([aria-hidden="true"])');
    await composer.fill("Other conversation keeps this draft");
    await switchPanelChat(page, "Chat2B");
    await panel.locator('a[href="/app/assistant?conversation=Chat2B"]').waitFor();
    await composer.fill("Message with permanently unclear status");
    fixture.assistant.rejectSend();
    await panel.getByRole("button", { name: "Send message", exact: true }).click();
    await panel.getByText("Message status is unclear", { exact: true }).waitFor();
    fixture.assistant.denyStatus();
    await panel.getByRole("button", { name: "Check message status", exact: true }).click();
    const leave = panel.getByRole("button", { name: "Leave despite unclear message status", exact: true });
    expect(await leave.isDisabled()).toBe(true);
    await panel.getByRole("button", { name: "Save drafts", exact: true }).click();
    await leave.click();
    expect(fixture.assistant.draftOf("Chat2A").content).toEqual([{ type: "text", text: "Other conversation keeps this draft" }]);
    await panel
      .getByRole("dialog")
      .getByText(/Leaving does not cancel it/)
      .waitFor();
    if (process.env.PANEL_SCREENSHOTS)
      await page.screenshot({
        path: resolve(process.env.PANEL_SCREENSHOTS, "assistant-unknown-exit-light-390.png"),
        animations: "disabled",
      });
    await panel.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
    expect(await composer.inputValue()).toBe("Message with permanently unclear status");
    expect(await composer.isDisabled()).toBe(true);
    const writes = fixture.assistant.requests.length;
    await page.locator("[data-cloud-panel-close]").click();
    expect(await page.locator("#cloud-panel").getAttribute("data-provider")).toBe("assistant");
    await leave.click();
    await panel.getByRole("dialog").getByRole("button", { name: "Leave despite unclear message status", exact: true }).click();
    await page.locator("[data-cloud-panel-frame]").waitFor({ state: "detached" });
    expect(fixture.assistant.requests).toHaveLength(writes);
    expect(fixture.assistant.submitted()).toBe(0);
  } finally {
    await context.close();
  }
}, 30_000);

for (const alsoSend of [false, true]) {
  test(`Assistant retains an unknown empty creation until an explicit exit (unknown send: ${alsoSend})`, async () => {
    fixture.assistant.reset();
    fixture.assistant.addConversation("Chat2A", "Existing A");
    fixture.assistant.addExchange("Chat2A");
    if (alsoSend) fixture.assistant.addConversation("Chat2B", "Existing B");
    const context = await newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    try {
      await page.goto(fixture.url + "app/fixture");
      await page.locator('html[data-fixture-ready="true"]').waitFor();
      await page.evaluate(() => sessionStorage.setItem("cloud.assistant.panel:fixture-user", "Chat2A"));
      await openPanel(page, "assistant");
      const panel = page.frameLocator("[data-cloud-panel-frame]");
      await panel.locator('html[data-fixture-ready="true"]').waitFor();
      fixture.assistant.loseCreate();
      await panel.getByRole("button", { name: "New chat", exact: true }).click();
      await panel.getByText("Conversation creation is unclear", { exact: true }).waitFor();
      await page.locator("[data-cloud-panel-close]").click();
      expect(await page.locator("#cloud-panel").getAttribute("data-provider")).toBe("assistant");
      fixture.assistant.denyCreate();
      await panel.getByRole("button", { name: "Retry creating conversation", exact: true }).click();
      const leave = panel.getByRole("button", {
        name: alsoSend ? "Leave despite unclear message status" : "Leave despite unclear creation",
        exact: true,
      });
      const composer = panel.locator('textarea:not([aria-hidden="true"])');
      await panel.getByText("Creation unavailable", { exact: true }).waitFor();
      const creations = fixture.assistant.requests.filter((r) => r.path === "/api/ai/conversations");
      expect(creations).toHaveLength(2);
      expect(creations[1]!.body).toEqual(creations[0]!.body);
      if (alsoSend) {
        await switchPanelChat(page, "Chat2B");
        await composer.fill("Another uncertain send");
        fixture.assistant.rejectSend();
        await panel.getByRole("button", { name: "Send message", exact: true }).click();
        await panel.getByText("Message status is unclear", { exact: true }).waitFor();
      } else {
        await composer.fill("A newer draft must be protected");
        expect(await leave.isDisabled()).toBe(true);
        await composer.fill("");
      }
      await leave.click();
      await panel
        .getByRole("dialog")
        .getByText(/The conversation may already exist/)
        .waitFor();
      if (!alsoSend && process.env.PANEL_SCREENSHOTS)
        await page.screenshot({
          path: resolve(process.env.PANEL_SCREENSHOTS, "assistant-unknown-create-light-1440.png"),
          animations: "disabled",
        });
      if (alsoSend)
        await panel
          .getByRole("dialog")
          .getByText(/Leaving does not cancel it/)
          .waitFor();
      await panel.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
      await page.locator("[data-cloud-panel-close]").click();
      expect(await page.locator("#cloud-panel").getAttribute("data-provider")).toBe("assistant");
      const writes = fixture.assistant.requests.length;
      await leave.click();
      await panel
        .getByRole("dialog")
        .getByRole("button", { name: alsoSend ? "Leave despite unclear message status" : "Leave despite unclear creation", exact: true })
        .click();
      await page.locator("[data-cloud-panel-frame]").waitFor({ state: "detached" });
      expect(fixture.assistant.requests).toHaveLength(writes);
      expect(fixture.assistant.submitted()).toBe(0);
    } finally {
      await context.close();
    }
  }, 30_000);
}

test("a late server acceptance after a confirmed exit never triggers another submission", async () => {
  fixture.assistant.reset();
  const release = fixture.assistant.holdSend();
  const context = await newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  let accepted!: () => void;
  const lateAcceptance = new Promise<void>((resolve) => {
    accepted = resolve;
  });
  await page.route("**/api/ai/conversations/*/turns", async (route) => {
    const original = route.fetch();
    await route.fulfill({ status: 502, body: "Response lost while original request is in flight", contentType: "text/plain" });
    await original;
    accepted();
  });
  try {
    await page.goto(fixture.url + "app/fixture");
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    await openPanel(page, "assistant");
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    await panel.locator('textarea:not([aria-hidden="true"])').fill("Late acceptance");
    await panel.getByRole("button", { name: "Send message", exact: true }).click();
    await panel.getByText("Message status is unclear", { exact: true }).waitFor();
    expect(fixture.assistant.submitted()).toBe(0);
    await panel.getByRole("button", { name: "Leave despite unclear message status", exact: true }).click();
    await panel.getByRole("dialog").getByRole("button", { name: "Leave despite unclear message status", exact: true }).click();
    await page.locator("[data-cloud-panel-frame]").waitFor({ state: "detached" });
    release();
    await lateAcceptance;
    expect(fixture.assistant.submitted()).toBe(1);
    expect(fixture.assistant.requests.filter((r) => r.path.endsWith("/turns"))).toHaveLength(1);
  } finally {
    release();
    await context.close();
  }
}, 30_000);

test("Assistant protects editing while only PanelRuntime is delayed", async () => {
  fixture.assistant.reset();
  const context = await newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let runtimeHeld = false;
  await page.route(`**${fixture.panelRuntimePath}`, async (route) => {
    // WebKit can still report the frame’s initial URL while its scripts load.
    // The fixture marks the requested script by provider before navigation.
    runtimeHeld = true;
    await gate;
    await route.continue();
  });
  const releaseCreate = fixture.assistant.holdCreate();
  try {
    await page.goto(fixture.url + "app/fixture");
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    await page.locator("#open-chat").click();
    await page.locator('[data-cloud-panel-provider="assistant"]').click();
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    await panel.locator('html[data-fixture-ready="true"]').waitFor();
    const composer = panel.locator('textarea:not([aria-hidden="true"])');
    await composer.fill("Input before the runtime is ready");
    expect(runtimeHeld).toBe(true);
    expect(await panel.locator("[data-cloud-panel-ready]").count()).toBe(0);
    await page.locator('[data-cloud-panel-provider="second"]').click();
    expect(await page.locator("#cloud-panel").getAttribute("data-provider")).toBe("assistant");
    await page.locator("[data-cloud-panel-close]").click();
    expect(await page.locator("[data-cloud-panel-frame]").count()).toBe(1);
    expect(await composer.inputValue()).toBe("Input before the runtime is ready");
    await panel.getByRole("link", { name: "Open in Gustav", exact: true }).click();
    expect(await composer.inputValue()).toBe("Input before the runtime is ready");
    expect(new URL(page.url()).pathname).toBe("/app/fixture");
    releaseCreate();
    await panel.getByText("Draft not saved yet", { exact: true }).waitFor({ state: "hidden" });
    await panel.getByRole("link", { name: "Open in Gustav", exact: true }).click();
    await page.waitForURL("**/app/assistant?conversation=*", { waitUntil: "domcontentloaded" });
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    expect(await page.locator('textarea:not([aria-hidden="true"])').inputValue()).toBe("Input before the runtime is ready");
  } finally {
    release();
    releaseCreate();
    await context.close();
  }
}, 30_000);

for (const provider of ["chat", "assistant"] as const) {
  test(`${provider} can leave an empty panel when session storage is unavailable`, async () => {
    fixture.backend.reset();
    fixture.assistant.reset();
    const id = fixture.backend.addChat({ members: [viewer, nora], name: "Storage recovery", count: 1, end: fixture.backend.now() });
    const context = await newContext();
    await context.addInitScript(() => {
      if (location.pathname.includes("/panel"))
        Object.defineProperty(window, "sessionStorage", {
          get() {
            throw new Error("Synthetic unavailable storage");
          },
        });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    try {
      await page.goto(fixture.url + "app/fixture");
      await page.locator('html[data-fixture-ready="true"]').waitFor();
      await openPanel(page);
      const panel = page.frameLocator("[data-cloud-panel-frame]");
      if (provider === "assistant") await page.locator('[data-cloud-panel-provider="assistant"]').click();
      else await panel.locator(`a[href="/app/chat/panel/c/${id}"]:visible`).click();
      await panel.locator('html[data-fixture-ready="true"]').waitFor();
      // The list behind the open chat says it too; the reader sees the open chat's.
      const notice = panel
        .getByText(provider === "chat" ? "Draft could not be kept in this tab" : "Draft not saved yet", { exact: true })
        .filter({ visible: true });
      await notice.waitFor();
      // The composer locks once the draft store has failed, which can land after the fixture is ready.
      await panel.locator('textarea:not([aria-hidden="true"]):disabled').waitFor();
      expect(await panel.locator('textarea:not([aria-hidden="true"])').isDisabled()).toBe(true);
      const retry = panel.getByRole("button", { name: provider === "chat" ? "Try again" : "Save drafts", exact: true });
      await retry.click();
      expect(await retry.isEnabled()).toBe(true);
      expect(await notice.isVisible()).toBe(true);
      expect(await panel.locator('textarea:not([aria-hidden="true"])').isDisabled()).toBe(true);
      await page.locator("[data-cloud-panel-close]").click();
      await page.locator("[data-cloud-panel-frame]").waitFor({ state: "detached" });
      await openPanel(page, provider === "assistant" ? provider : undefined);
      await panel.locator('html[data-fixture-ready="true"]').waitFor();
      await page.locator('[data-cloud-panel-provider="second"]').click();
      await page.locator('#cloud-panel[data-provider="second"][data-state="ready"]').waitFor();
    } finally {
      await context.close();
    }
  }, 30_000);
}

test("Chat protects a draft after a storage write failure and releases it only after retry", async () => {
  fixture.backend.reset();
  const id = fixture.backend.addChat({ members: [viewer, nora], name: "Storage write recovery", count: 1, end: fixture.backend.now() });
  const context = await newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  try {
    await page.goto(fixture.url + "app/fixture");
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    await openPanel(page);
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    await panel.locator(`a[href="/app/chat/panel/c/${id}"]:visible`).click();
    await panel.locator('html[data-fixture-ready="true"]').waitFor();
    await panel.locator('textarea:not([aria-hidden="true"])').evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = () => {
        throw new Error("Synthetic quota failure");
      };
      window.addEventListener(
        "restore-storage",
        () => {
          Storage.prototype.setItem = original;
        },
        { once: true },
      );
    });
    const composer = panel.locator('textarea:not([aria-hidden="true"])');
    await composer.fill("Draft survives failed storage");
    await page.locator("[data-cloud-panel-close]").click();
    expect(await page.locator("[data-cloud-panel-frame]").count()).toBe(1);
    await page.locator('[data-cloud-panel-provider="second"]').click();
    expect(await page.locator("#cloud-panel").getAttribute("data-provider")).toBe("chat");
    expect(await composer.inputValue()).toBe("Draft survives failed storage");
    await composer.evaluate(() => window.dispatchEvent(new Event("restore-storage")));
    await panel.getByRole("button", { name: "Try again", exact: true }).click();
    await page.locator('[data-cloud-panel-provider="second"]').click();
    await page.locator('#cloud-panel[data-provider="second"][data-state="ready"]').waitFor();
    await page.locator('[data-cloud-panel-provider="chat"]').click();
    await composer.waitFor();
    expect(await composer.inputValue()).toBe("Draft survives failed storage");
  } finally {
    await context.close();
  }
}, 30_000);

for (const preparation of ["resource", "image"] as const) {
  for (const unknownCreation of [false, true]) {
    test(`Assistant protects pending ${preparation} preparation (unknown creation: ${unknownCreation})`, async () => {
      fixture.assistant.reset();
      // A new chat starts from an open one: the empty panel already is a new chat.
      if (unknownCreation) {
        fixture.assistant.addConversation("Chat2A", "Existing A");
        fixture.assistant.addExchange("Chat2A");
      }
      const context = await newContext();
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const ref = { type: "notebooks.note", id: "3rQGbm" };
      if (preparation === "resource") {
        await page.route("**/api/capabilities/v1/catalog?*", (route) =>
          route.fulfill({
            json: {
              protocolVersion: 2,
              apps: [
                {
                  appId: "notebooks",
                  appName: "Notebooks",
                  appDescription: "Synthetic notes",
                  appIcon: "ti ti-notebook",
                  manifest: {
                    protocolVersion: 2,
                    appId: "notebooks",
                    manifestHash: "a".repeat(64),
                    types: [
                      { localId: "note", title: "Synthetic note", description: "A note", icon: "ti ti-file-text", reader: "note.read" },
                    ],
                    queries: [
                      {
                        localId: "note.read",
                        title: "Read note",
                        description: "Read",
                        inputSchema: {},
                        dataSchema: {},
                        schemaHash: "b".repeat(64),
                        openWorld: false,
                      },
                    ],
                    actions: [],
                    commands: [],
                  },
                },
              ],
              page: { hasMore: false },
            },
          }),
        );
        await page.route("**/api/capabilities/v1/queries/notebooks/note.read", async (route) => {
          await gate;
          await route.fulfill({
            json: {
              data: { id: ref.id, title: "Synthetic note" },
              refs: [ref],
              links: [{ rel: "open", href: "/app/notebooks/notes/3rQGbm" }],
            },
          });
        });
      }
      try {
        await page.goto(fixture.url + "app/fixture");
        await page.locator('html[data-fixture-ready="true"]').waitFor();
        if (unknownCreation) await page.evaluate(() => sessionStorage.setItem("cloud.assistant.panel:fixture-user", "Chat2A"));
        await openPanel(page, "assistant");
        const panel = page.frameLocator("[data-cloud-panel-frame]");
        await panel.locator('html[data-fixture-ready="true"]').waitFor();
        if (unknownCreation) {
          fixture.assistant.loseCreate();
          await panel.getByRole("button", { name: "New chat", exact: true }).click();
          await panel.getByText("Conversation creation is unclear", { exact: true }).waitFor();
        }
        const composer = panel.locator('textarea:not([aria-hidden="true"])');
        await composer.fill("Text and attachment stay together");
        if (preparation === "resource") {
          const reading = page.waitForRequest("**/api/capabilities/v1/queries/notebooks/note.read");
          await composer.evaluate((element, ref) => {
            const clipboardData = new DataTransfer();
            clipboardData.setData(
              "application/vnd.k2b.cloud-resource-ref+json",
              JSON.stringify({ version: 1, cloudUrl: location.origin, ref }),
            );
            element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
          }, ref);
          await reading;
        } else {
          // Install once in the loaded frame: WebKit can run init scripts in both
          // about:blank and its replacement document, nesting a delayed reader.
          await composer.evaluate(() => {
            const read = FileReader.prototype.readAsDataURL;
            FileReader.prototype.readAsDataURL = function (file) {
              document.documentElement.dataset.imageReading = "true";
              window.addEventListener(
                "release-image",
                () => {
                  document.documentElement.dataset.imageReleased = "true";
                  document.documentElement.dataset.imageReadCalls = String(
                    Number(document.documentElement.dataset.imageReadCalls ?? 0) + 1,
                  );
                  this.addEventListener("load", () => {
                    document.documentElement.dataset.imageLoads = String(Number(document.documentElement.dataset.imageLoads ?? 0) + 1);
                  });
                  this.addEventListener("loadend", () => {
                    document.documentElement.dataset.imageReadEnd = this.error?.message ?? "ok";
                  });
                  read.call(this, file);
                },
                { once: true },
              );
            };
          });
          await panel.locator('input[type="file"]').setInputFiles({
            name: "synthetic.png",
            mimeType: "image/png",
            buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2hAAAAABJRU5ErkJggg==", "base64"),
          });
          await panel.locator('html[data-image-reading="true"]').waitFor();
        }
        expect(await composer.isDisabled()).toBe(true);
        const newChat = panel.getByRole("button", { name: "New chat", exact: true });
        if (unknownCreation) {
          // The open chat's "New chat" waits for the draft being prepared; even a synthetic activation cannot change its identity.
          expect(await newChat.isDisabled()).toBe(true);
          await newChat.dispatchEvent("click");
        } else expect(await newChat.count()).toBe(0);
        expect(fixture.assistant.conversations.size).toBe(unknownCreation ? 2 : 0);
        await page.locator('[data-cloud-panel-provider="second"]').click();
        expect(await page.locator("#cloud-panel").getAttribute("data-provider")).toBe("assistant");
        expect(await panel.getByRole("button", { name: "Save drafts", exact: true }).isDisabled()).toBe(true);
        if (unknownCreation)
          expect(await panel.getByRole("button", { name: "Leave despite unclear creation", exact: true }).isDisabled()).toBe(true);
        await page.locator("[data-cloud-panel-close]").click();
        expect(await page.locator("[data-cloud-panel-frame]").count()).toBe(1);
        release();
        if (preparation === "image") {
          expect(await panel.locator("html").getAttribute("data-image-read-calls")).toBeNull();
          await composer.evaluate(() => window.dispatchEvent(new Event("release-image")));
          await panel.locator('html[data-image-read-end="ok"]').waitFor();
          expect(await panel.locator("html").getAttribute("data-image-read-calls")).toBe("1");
          expect(await panel.locator("html").getAttribute("data-image-loads")).toBe("1");
        }
        await panel.getByText(preparation === "resource" ? "Synthetic note" : "synthetic.png", { exact: true }).waitFor();
        await panel.getByRole("button", { name: "Save drafts", exact: true }).click();
        await panel.getByText("Draft not saved yet", { exact: true }).waitFor({ state: "hidden" });
        await page.locator('[data-cloud-panel-provider="second"]').click();
        await page.locator('#cloud-panel[data-provider="second"][data-state="ready"]').waitFor();
        await page.locator('[data-cloud-panel-provider="assistant"]').click();
        if (unknownCreation) {
          // Saving confirms the unclear creation, so the panel moves on to the new chat; the open chat kept the prepared draft.
          await panel.getByText("What should we work on?", { exact: true }).waitFor();
        } else {
          await panel.getByText(preparation === "resource" ? "Synthetic note" : "synthetic.png", { exact: true }).waitFor();
          expect(await composer.inputValue()).toBe("Text and attachment stay together");
        }
        expect(fixture.assistant.conversations.size).toBe(unknownCreation ? 2 : 1);
        const saved = fixture.assistant.draftOf(unknownCreation ? "Chat2A" : [...fixture.assistant.conversations.keys()][0]!).content;
        expect(saved).toContainEqual({ type: "text", text: "Text and attachment stay together" });
        if (preparation === "resource") expect(saved.some((part) => part.type !== "text")).toBe(true);
        else {
          const chat = unknownCreation ? "Chat2A" : [...fixture.assistant.conversations.keys()][0]!;
          expect(fixture.assistant.uploads()).toBe(1);
          expect(fixture.assistant.draftFiles(chat)).toMatchObject([{ name: "synthetic.png", mediaType: "image/png" }]);
          expect(saved.filter((part) => part.type === "upload")).toEqual([{ type: "upload", ...fixture.assistant.draftFiles(chat)[0]! }]);
        }
      } catch (error) {
        const frame = page.frameLocator("[data-cloud-panel-frame]");
        await diagnose(() => frame.locator("body").innerText({ timeout: 1_000 }));
        await diagnose(() =>
          frame.locator("html").evaluate(
            (element) => ({
              dataset: { ...element.dataset },
              attachments: element.querySelector(".k2b-chat-composer__attachments")?.outerHTML,
              disabled: element.querySelector("textarea")?.disabled,
            }),
            undefined,
            { timeout: 1_000 },
          ),
        );
        throw error;
      } finally {
        release();
        await context.close();
      }
    }, 30_000);
  }
}

for (const provider of ["assistant"] as const) {
  test(`${provider} opens the SSR full-view link in the host before provider scripts load`, async () => {
    fixture.backend.reset();
    fixture.assistant.reset();
    const context = await newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/*", async (route) => {
      if (route.request().resourceType() === "script" && route.request().frame().parentFrame()) await gate;
      await route.continue();
    });
    try {
      await page.goto(fixture.url + "app/fixture");
      await page.locator('html[data-fixture-ready="true"]').waitFor();
      await page.locator("#open-chat").click();
      if (provider === "assistant") await page.locator('[data-cloud-panel-provider="assistant"]').click();
      const panel = page.frameLocator("[data-cloud-panel-frame]");
      const link = panel.getByRole("link", { name: "Open in Gustav", exact: true });
      await link.waitFor();
      expect(await panel.locator('html[data-fixture-ready="true"]').count()).toBe(0);
      await link.click();
      await page.waitForURL(`**/app/${provider}`, { waitUntil: "domcontentloaded" });
      await page.locator('html[data-fixture-ready="true"]').waitFor();
      expect(new URL(page.url()).pathname).toBe(`/app/${provider}`);
      expect(await page.locator(".cloud-app-canvas").count()).toBe(1);
    } finally {
      release();
      await context.close();
    }
  }, 30_000);
}

for (const width of [1440, 390]) {
  test(`Assistant create replay preserves another tab's saved draft at ${width}px`, async () => {
    fixture.assistant.reset();
    const context = await newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    let releaseTarget!: () => void;
    const targetSave = new Promise<void>((resolve) => {
      releaseTarget = resolve;
    });
    try {
      await installClock(page);
      await page.goto(fixture.url + "app/fixture");
      await page.locator('html[data-fixture-ready="true"]').waitFor();
      await openPanel(page, "assistant");
      const panel = page.frameLocator("[data-cloud-panel-frame]");
      await panel.locator('html[data-fixture-ready="true"]').waitFor();
      const composer = panel.locator('textarea:not([aria-hidden="true"])');
      await loseCreationOnSaveDrafts(page, panel, "Local draft A");
      const created = [...fixture.assistant.conversations.values()][0]!;
      // A desktop tab also restores the panel. Its writes must not satisfy the full-view save below.
      if (width === 1440) fixture.assistant.addConversation("Chat2C");
      const other = await context.newPage();
      const draftUrl = `${fixture.url}api/ai/conversations/${created.id}/draft`;
      const expectedRevision = fixture.assistant.draftOf(created.id).revision;
      if (width === 1440)
        await other.route(draftUrl, async (route) => {
          if (route.request().method() === "PUT") await targetSave;
          await route.continue();
        });
      await other.goto(`${fixture.url}app/assistant?conversation=${created.id}`);
      await other.locator('html[data-fixture-ready="true"]').waitFor();
      const saved = other.waitForResponse((response) => {
        const request = response.request();
        return (
          response.url() === draftUrl &&
          request.method() === "PUT" &&
          request.frame() === other.mainFrame() &&
          request.postDataJSON().expectedRevision === expectedRevision &&
          request
            .postDataJSON()
            .content.some((part: { type: string; text?: string }) => part.type === "text" && part.text === "Other tab draft B")
        );
      });
      const extra = other.frameLocator("[data-cloud-panel-frame]");
      const unrelatedSaved =
        width === 1440
          ? other.waitForResponse(
              (response) => response.url() === `${fixture.url}api/ai/conversations/Chat2C/draft` && response.request().method() === "PUT",
            )
          : undefined;
      if (unrelatedSaved) {
        await other.evaluate(() =>
          window.dispatchEvent(
            new CustomEvent("cloud.panel.request", {
              detail: { action: "open", provider: "assistant", search: "conversation=Chat2C", accepted: false },
            }),
          ),
        );
        await extra.locator('a[href="/app/assistant?conversation=Chat2C"]').waitFor();
        await extra.locator('textarea:not([aria-hidden="true"])').fill("Unrelated panel draft");
      }
      await other.locator('textarea:not([aria-hidden="true"])').fill("Other tab draft B");
      // Both tabs save these drafts by themselves: move the stopped clock over their two seconds.
      await other.clock.runFor(2_000);
      if (unrelatedSaved) {
        expect((await unrelatedSaved).ok()).toBe(true);
        // The unrelated acknowledgement arrived while the target write was still held.
        expect(fixture.assistant.draftOf(created.id).revision).toBe(expectedRevision);
        expect(fixture.assistant.draftOf(created.id).content).toEqual([]);
      }
      releaseTarget();
      const response = await saved;
      expect(response.ok()).toBe(true);
      const savedDraft = await response.json();
      expect(savedDraft.content).toEqual([{ type: "text", text: "Other tab draft B" }]);
      expect(savedDraft.revision).toBeGreaterThan(expectedRevision);
      expect(fixture.assistant.draftOf(created.id)).toEqual(savedDraft);
      expect(await other.locator('textarea:not([aria-hidden="true"])').inputValue()).toBe("Other tab draft B");
      const revision = savedDraft.revision;
      const writes = fixture.assistant.requests.filter((request) => request.path.endsWith("/draft")).length;
      const replay = page.waitForResponse(
        (response) => response.url() === `${fixture.url}api/ai/conversations` && response.request().method() === "POST",
      );
      await panel.getByRole("button", { name: "Retry creating conversation", exact: true }).click();
      const replayResponse = await replay;
      expect(replayResponse.ok()).toBe(true);
      await panel.getByText("The saved draft was changed.", { exact: true }).waitFor();
      expect(await composer.inputValue()).toBe("Local draft A");
      await panel.getByText("Other tab draft B", { exact: true }).waitFor();
      expect(fixture.assistant.draftOf(created.id)).toMatchObject({ revision, content: [{ type: "text", text: "Other tab draft B" }] });
      expect(fixture.assistant.requests.filter((request) => request.path.endsWith("/draft"))).toHaveLength(writes);
      await page.locator("[data-cloud-panel-close]").click();
      expect(await page.locator("#cloud-panel").getAttribute("data-provider")).toBe("assistant");
      const creates = fixture.assistant.requests.filter((request) => request.path === "/api/ai/conversations");
      expect(creates).toHaveLength(2);
      expect(creates[1]!.body).toEqual(creates[0]!.body);
      if (width === 390 && process.env.PANEL_SCREENSHOTS) {
        await panel.getByRole("button", { name: "Use saved draft", exact: true }).scrollIntoViewIfNeeded();
        await page.screenshot({
          path: resolve(process.env.PANEL_SCREENSHOTS, "assistant-create-conflict-light-390.png"),
          animations: "disabled",
        });
      }
      await panel.getByRole("button", { name: "Use saved draft", exact: true }).click();
      expect(await composer.inputValue()).toBe("Other tab draft B");
      await page.locator("[data-cloud-panel-close]").click();
      await page.locator("[data-cloud-panel-frame]").waitFor({ state: "detached" });
    } catch (error) {
      console.error({
        drafts: [...fixture.assistant.conversations.keys()].map((id) => ({ id, draft: fixture.assistant.draftOf(id) })),
        requests: fixture.assistant.requests,
      });
      throw error;
    } finally {
      releaseTarget();
      await context.close();
    }
  }, 30_000);
}

// The composer's "/" menu offers one app command, "Create task".
const routeTaskCommand = (page: Page) =>
  page.route("**/api/capabilities/v1/catalog?*", (route) =>
    route.fulfill({
      json: {
        protocolVersion: 2,
        apps: [
          {
            appId: "chat",
            appName: "Chat",
            appIcon: "ti ti-layout-kanban",
            appDescription: "Tasks",
            manifest: {
              protocolVersion: 2,
              appId: "chat",
              manifestHash: "a".repeat(64),
              types: [],
              queries: [],
              actions: [],
              commands: [
                {
                  localId: "task.compose",
                  title: "Create task",
                  description: "Open a task",
                  icon: "ti ti-checkbox",
                  keywords: ["task"],
                  inputSchema: { type: "object", properties: {}, additionalProperties: false },
                  path: "/app/chat",
                },
              ],
            },
          },
        ],
        page: { hasMore: false },
      },
    }),
  );

test.each(["command", "send"] as const)(
  "Assistant keeps the field usable while the draft's own save creates the chat (%s)",
  async (action) => {
    fixture.assistant.reset();
    const context = await newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await routeTaskCommand(page);
    await page.route("**/api/capabilities/v1/commands/**", (route) => route.fulfill({ status: 503, json: { message: "Not opened here" } }));
    await page.route("**/api/ai/conversations", async (route) => {
      if (route.request().method() === "POST") await gate;
      await route.continue();
    });
    try {
      await page.goto(`${fixture.url}app/assistant`);
      await page.locator('html[data-fixture-ready="true"]').waitFor();
      const composer = page.locator('textarea:not([aria-hidden="true"])');
      const created = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/ai/conversations"));
      await composer.fill(action === "command" ? "Plan /" : "Plan the trip");
      await composer.click();
      const command = page.getByRole("option").filter({ hasText: "Create task" });
      if (action === "command") await command.waitFor();
      // The person pauses; 2 s after the last edit, the draft's save creates the chat and is held.
      await created;
      const field = await composer.evaluate((element: HTMLTextAreaElement) => ({
        disabled: element.disabled,
        focused: element === document.activeElement,
      }));
      expect(field).toEqual({ disabled: false, focused: true });
      if (action === "command") {
        expect(await command.isVisible()).toBe(true);
        // Chosen during the create, the command continues in that chat: it saves the draft there and asks for the app.
        const resolved = page.waitForRequest("**/api/capabilities/v1/commands/**");
        await command.click();
        release();
        await resolved;
      } else {
        // Sent during the create, the message goes to that chat once it exists.
        const sent = page.waitForResponse((response) => response.url().endsWith("/turns") && response.ok());
        await composer.press("Enter");
        release();
        await sent;
      }
      expect(fixture.assistant.conversations.size).toBe(1);
      expect(fixture.assistant.submitted()).toBe(action === "send" ? 1 : 0);
    } finally {
      await context.close();
      release();
    }
  },
  30_000,
);

for (const width of [1440, 390]) {
  for (const pending of ["create", "save"] as const) {
    test(`Assistant full-view Command Escape restores editing during ${pending} at ${width}px`, async () => {
      fixture.assistant.reset();
      if (pending === "save") fixture.assistant.addConversation("Chat2B", "Command conversation");
      const context = await newContext({ viewport: { width, height: 900 } });
      const attachmentDuringCreate = pending === "create" && width === 390;
      const page = await context.newPage();
      let documents = 0;
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++;
      });
      page.setDefaultTimeout(8_000);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let opened = 0;
      await routeTaskCommand(page);
      await page.route("**/api/capabilities/v1/commands/**", async (route) => {
        opened++;
        await route.fulfill({ status: 503, json: { message: "Unexpected command navigation" } });
      });
      // The draft saves itself 2 s after its last edit, which a slow runner reaches before the command is chosen
      // (#2095). Every create is held: the opening continues in the chat the draft's save is creating, or creates it.
      // A save is held only once the command is chosen; held too, the draft's earlier save of "Plan /" would keep the
      // opening waiting behind it, and it would never begin.
      let chosen = false;
      let held!: () => void;
      const holding = new Promise<void>((resolve) => {
        held = resolve;
      });
      const holds = (request: import("playwright").Request) =>
        pending === "create" ? request.method() === "POST" : chosen && request.method() === "PUT";
      await page.route(pending === "create" ? "**/api/ai/conversations" : "**/api/ai/conversations/*/draft", async (route) => {
        if (holds(route.request())) {
          held();
          await gate;
        }
        await route.continue();
      });
      try {
        await page.goto(`${fixture.url}app/assistant${pending === "save" ? "?conversation=Chat2B" : ""}`);
        await page.locator('html[data-fixture-ready="true"]').waitFor();
        if (attachmentDuringCreate)
          await page.evaluate(() => {
            const read = FileReader.prototype.readAsDataURL;
            FileReader.prototype.readAsDataURL = function (file) {
              document.documentElement.dataset.imageReading = "true";
              window.addEventListener("release-command-image", () => read.call(this, file), { once: true });
            };
          });
        const composer = page.locator('textarea:not([aria-hidden="true"])');
        await composer.fill("Plan /");
        await composer.click();
        const command = page.getByRole("option").filter({ hasText: "Create task" });
        await command.waitFor();
        chosen = true;
        await command.click();
        await holding;
        // The field becomes read-only for the opening, which its held request does not order against: wait for that state.
        await page.waitForFunction(
          () => document.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden="true"])')?.readOnly === true,
        );
        expect(await composer.evaluate((element: HTMLTextAreaElement) => element.readOnly)).toBe(true);
        await composer.press("Escape");
        expect(await composer.isDisabled()).toBe(false);
        expect(await composer.evaluate((element: HTMLTextAreaElement) => element.readOnly)).toBe(false);
        await composer.fill("Later edits after Escape");
        if (attachmentDuringCreate) {
          await page.locator('input[type="file"]').setInputFiles({
            name: "command-image.png",
            mimeType: "image/png",
            buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2hAAAAABJRU5ErkJggg==", "base64"),
          });
          await page.locator('html[data-image-reading="true"]').waitFor();
        }
        expect(await composer.inputValue()).toBe("Later edits after Escape");
        const saved = page.waitForResponse(
          (response) =>
            response.url().endsWith("/draft") &&
            response.request().postData()?.includes("Later edits after Escape") === true &&
            response.ok(),
        );
        release();
        await saved;
        if (attachmentDuringCreate) {
          const savedImage = page.waitForResponse(
            (response) =>
              response.url().endsWith("/draft") && response.request().postData()?.includes("command-image.png") === true && response.ok(),
          );
          await composer.evaluate(() => window.dispatchEvent(new Event("release-command-image")));
          await page.getByText("command-image.png", { exact: true }).waitFor();
          await savedImage;
        }

        expect(documents).toBe(1);
        expect(opened).toBe(0);
        expect(fixture.assistant.conversations.size).toBe(1);
        expect(fixture.assistant.submitted()).toBe(0);
        const content = fixture.assistant.draftOf([...fixture.assistant.conversations.keys()][0]!).content;
        expect(content).toContainEqual({ type: "text", text: "Later edits after Escape" });
        expect(content.filter((part) => part.type === "upload").map(({ name }) => name)).toEqual(
          attachmentDuringCreate ? ["command-image.png"] : [],
        );
        expect(fixture.assistant.uploads()).toBe(attachmentDuringCreate ? 1 : 0);
      } finally {
        // Closing first cancels the held request; released first, it could reach the shared fixture after the next
        // test has reset it.
        await context.close();
        release();
      }
    }, 30_000);
  }
}

for (const historyFailure of [false, true]) {
  test(`Chat protects send preparation while the latest history is pending (failure: ${historyFailure})`, async () => {
    fixture.backend.reset();
    const id = fixture.backend.addChat({
      members: [viewer, nora],
      name: "Older history",
      count: 150,
      unread: 120,
      end: fixture.backend.now(),
    });
    const context = await newContext({ viewport: { width: historyFailure ? 390 : 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await page.goto(fixture.url + "app/fixture");
      await page.locator('html[data-fixture-ready="true"]').waitFor();
      await openPanel(page);
      const panel = page.frameLocator("[data-cloud-panel-frame]");
      // The list opens the chat in place, one entry above the list, so All chats would step back in history.
      // A click before the island mounted would load the chat as a document instead and test another way back.
      await panel.locator('html[data-fixture-ready="true"]').waitFor();
      await panel.locator(`a[href="/app/chat/panel/c/${id}"]:visible`).click();
      await panel.getByRole("link", { name: "All chats", exact: true }).waitFor();
      expect(
        await panel.locator("html").evaluate(() => [location.pathname, (history.state as { chatFromList?: boolean } | null)?.chatFromList]),
      ).toEqual([`/app/chat/panel/c/${id}`, true]);
      // The open ran in the panel's view transition; WebKit sends input to <html> while one is active.
      await page.waitForFunction(
        () =>
          !(
            document.querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]")?.contentDocument as
              | (Document & { activeViewTransition?: unknown })
              | null
              | undefined
          )?.activeViewTransition,
      );
      await page.route(`**/api/chat/conversations/${id}/messages`, async (route) => {
        if (route.request().method() === "GET") {
          await gate;
          if (historyFailure) {
            await route.fulfill({ status: 503, json: { error: "History unavailable" } });
            return;
          }
        }
        await route.continue();
      });
      const reading = page.waitForRequest(
        (request) => request.url().endsWith(`/conversations/${id}/messages`) && request.method() === "GET",
      );
      await panel.locator('textarea:not([aria-hidden="true"])').fill("Send from the older window");
      await panel.getByRole("button", { name: "Send message", exact: true }).click();
      await reading;
      expect(fixture.backend.posted).toHaveLength(0);
      // Back is refused before history moves: a Back that left and then came back showed the list's address in
      // between (#2503). Back runs first, so the one notice is its own; the notice throttles a second one.
      await panel.locator("html").evaluate(() => {
        const traversals: string[] = [];
        addEventListener("popstate", () => traversals.push(location.pathname));
        Object.assign(window, { chatTraversals: traversals });
      });
      await panel.getByRole("link", { name: "All chats", exact: true }).click();
      await panel
        .getByRole("region", { name: "Notifications, Alt+T", exact: true })
        .getByText("Your message is being prepared. Wait before switching chats.", { exact: true })
        .waitFor();
      expect(
        await panel.locator("html").evaluate(() => [location.pathname, (window as Window & { chatTraversals?: string[] }).chatTraversals]),
      ).toEqual([`/app/chat/panel/c/${id}`, []]);
      // The panel shows one pane at a time: the archive is a view of the list's head, behind that refused way back.
      await page.locator("[data-cloud-panel-close]").click();
      expect(await page.locator("[data-cloud-panel-frame]").count()).toBe(1);
      await page.locator('[data-cloud-panel-provider="second"]').click();
      expect(await page.locator("#cloud-panel").getAttribute("data-provider")).toBe("chat");
      release();
      if (historyFailure) {
        await page.waitForFunction(
          () =>
            document
              .querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]")
              ?.contentDocument?.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden="true"])')?.value ===
            "Send from the older window",
        );
        expect(await panel.locator('textarea:not([aria-hidden="true"])').inputValue()).toBe("Send from the older window");
        expect(fixture.backend.posted).toHaveLength(0);
        await page.locator("[data-cloud-panel-close]").click();
        await page.locator("[data-cloud-panel-frame]").waitFor({ state: "detached" });
        await openPanel(page);
        await panel.locator('html[data-fixture-ready="true"]').waitFor();
        expect(await panel.locator('textarea:not([aria-hidden="true"])').inputValue()).toBe("Send from the older window");
        return;
      }
      await panel.locator('[data-status="sent"]').filter({ hasText: "Send from the older window" }).waitFor();
      expect(fixture.backend.posted).toHaveLength(1);
      expect(fixture.backend.posted[0]).toMatchObject({ chat: id, body: "Send from the older window" });
      await page.locator("[data-cloud-panel-close]").click();
      await page.locator("[data-cloud-panel-frame]").waitFor({ state: "detached" });
    } finally {
      release();
      await context.close();
    }
  }, 30_000);
}

for (const editDuringSave of [false, true]) {
  test(`Assistant create replay preserves a second local draft in the same workspace (edits during save: ${editDuringSave})`, async () => {
    fixture.assistant.reset();
    const context = await newContext({ viewport: { width: editDuringSave ? 390 : 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    const writes: { path: string; body: string | null }[] = [];
    page.on("request", (request) => {
      if (["POST", "PUT"].includes(request.method())) writes.push({ path: new URL(request.url()).pathname, body: request.postData() });
    });
    try {
      await installClock(page);
      await page.goto(fixture.url + "app/fixture");
      await page.locator('html[data-fixture-ready="true"]').waitFor();
      await openPanel(page, "assistant");
      const panel = page.frameLocator("[data-cloud-panel-frame]");
      await panel.locator('html[data-fixture-ready="true"]').waitFor();
      const composer = panel.locator('textarea:not([aria-hidden="true"])');
      await loseCreationOnSaveDrafts(page, panel, "Local creation draft A");
      const created = [...fixture.assistant.conversations.values()][0]!;
      await switchPanelChat(page, created.id);
      await page.waitForFunction(
        (id) =>
          new URL(document.querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]")!.contentWindow!.location.href).searchParams.get(
            "conversation",
          ) === id,
        created.id,
      );
      await composer.fill("Second local draft B");
      let releaseSave!: () => void;
      const saveGate = new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      context.on("close", () => releaseSave());
      if (editDuringSave) {
        await page.route("**/api/ai/conversations/*/draft", async (route) => {
          if (route.request().method() === "PUT") await saveGate;
          await route.continue();
        });
        const saving = page.waitForRequest((request) => request.url().endsWith("/draft") && request.method() === "PUT");
        await panel.getByRole("button", { name: "Retry creating conversation", exact: true }).click();
        await saving;
        await composer.fill("Later local draft B2");
        await page.locator("[data-cloud-panel-close]").click();
        expect(await page.locator("[data-cloud-panel-frame]").count()).toBe(1);
        releaseSave();
        await panel
          .getByText("Another local draft belongs to this conversation. Save or resolve it before retrying creation.", { exact: true })
          .waitFor();
        expect(await composer.inputValue()).toBe("Later local draft B2");
        expect(fixture.assistant.draftOf(created.id).content).toContainEqual({ type: "text", text: "Second local draft B" });
        await panel.getByRole("button", { name: "Retry creating conversation", exact: true }).click();
      } else {
        await panel.getByRole("button", { name: "Retry creating conversation", exact: true }).click();
      }
      await panel.getByText("The saved draft was changed.", { exact: true }).waitFor();
      expect(await composer.inputValue()).toBe("Local creation draft A");
      const otherDraft = editDuringSave ? "Later local draft B2" : "Second local draft B";
      await panel.getByText(otherDraft, { exact: true }).waitFor();
      if (editDuringSave) await page.getByRole("button", { name: "Back to the panel", exact: true }).click();
      await composer.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => {
        const frame = document.querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]");
        const input = frame?.contentDocument?.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden="true"])');
        if (!frame || !input) return false;
        const bounds = input.getBoundingClientRect();
        const top = frame.getBoundingClientRect().top + bounds.top;
        return bounds.height > 0 && top >= 0 && top + bounds.height <= window.innerHeight;
      });
      const composerBounds = await composer.boundingBox();
      expect(composerBounds && composerBounds.y >= 0 && composerBounds.y + composerBounds.height <= 900).toBe(true);
      if (process.env.PANEL_SCREENSHOTS) {
        mkdirSync(process.env.PANEL_SCREENSHOTS, { recursive: true });
        await page.screenshot({
          path: resolve(process.env.PANEL_SCREENSHOTS, `assistant-local-conflict-light-${editDuringSave ? 390 : 1440}.png`),
        });
      }
      expect(fixture.assistant.draftOf(created.id).content).toContainEqual({ type: "text", text: otherDraft });
      await page.locator("[data-cloud-panel-close]").click();
      expect(await page.locator("[data-cloud-panel-frame]").count()).toBe(1);
      await panel.getByRole("button", { name: "Use saved draft", exact: true }).click();
      expect(await composer.inputValue()).toBe(otherDraft);
      expect(fixture.assistant.conversations.size).toBe(1);
    } catch (error) {
      console.error({ writes, conversations: [...fixture.assistant.conversations.values()] });
      const frame = page.frameLocator("[data-cloud-panel-frame]");
      await diagnose(() => frame.locator("body").innerText({ timeout: 1_000 }));
      await diagnose(() => frame.locator('textarea:not([aria-hidden="true"])').inputValue({ timeout: 1_000 }));
      throw error;
    } finally {
      await context.close();
    }
  }, 30_000);
}

const catalog = {
  protocolVersion: 2,
  apps: [
    {
      appId: "notebooks",
      appName: "Notebooks",
      appIcon: "ti ti-notebook",
      appDescription: "Notes",
      manifest: compileCapabilityManifest(
        "notebooks",
        defineCapabilities({
          protocolVersion: 2,
          types: { note: { title: "Note", description: "One note.", reader: "read" } },
          queries: {
            read: {
              title: "Read note",
              description: "Read one note.",
              input: z.object({ id: z.string().describe("Note id.") }).strict(),
              data: z.object({ title: z.string().describe("Title.") }).strict(),
              openWorld: false,
              run: async () => ok({ data: { title: "Synthetic recovery note" } }),
            },
            search: {
              title: "Search notes",
              description: "Find notes.",
              input: UniversalSearchInputSchema,
              data: UniversalSearchDataSchema,
              openWorld: false,
              universalSearch: { tags: [{ tag: "note", title: "Notes", description: "Search notes", aliases: ["notes"] }] },
              run: async () => ok({ data: [] }),
            },
          },
        }),
      ),
    },
  ],
  page: { hasMore: false },
};
for (const { embedded, width } of [
  { embedded: true, width: 1440 },
  { embedded: false, width: 1440 },
  { embedded: false, width: 390 },
])
  test(`catalog and resource recovery in real ${embedded ? "panel" : "fullview"} at ${width}px`, async () => {
    fixture.assistant.reset();
    const context = await newContext({ viewport: { width, height: 900 } });
    // What each frame saw, for the failure report (#2140): input targets, focus, keys, history, and when the command
    // list showed or went. #2169 showed the list closed between press and release with "/notes" kept.
    await context.addInitScript(() => {
      const presses: string[] = [];
      Object.assign(window, { presses });
      const at = () => Math.round(performance.now());
      const name = (target: EventTarget | null) => {
        const element = target instanceof Element ? (target.closest('[role="option"], button') ?? target) : null;
        return element ? `${element.tagName}#${element.id} ${(element.textContent ?? "").trim().slice(0, 30)}` : String(target);
      };
      for (const type of ["pointerdown", "pointerup", "click", "focusin", "focusout", "keydown"])
        addEventListener(
          type,
          (event) => presses.push(`${at()} ${type} ${type === "keydown" ? (event as KeyboardEvent).key : name(event.target)}`),
          true,
        );
      addEventListener("popstate", () => presses.push(`${at()} popstate ${location.pathname}${location.search}`));
      let listed = false;
      new MutationObserver(() => {
        const shown = document.querySelector('[role="listbox"]') !== null;
        if (shown !== listed) presses.push(`${at()} command list ${shown ? "shown" : "gone"}`);
        listed = shown;
      }).observe(document, { subtree: true, childList: true });
    });
    const page = await context.newPage();
    let documents = 0;
    page.on("request", (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++;
    });
    page.setDefaultTimeout(8000);
    let recoveredCatalogLoads = 0;
    let searches = 0;
    let catalogFailed = true;
    let releaseComposer!: () => void;
    const composerCatalog = new Promise<void>((resolve) => {
      releaseComposer = resolve;
    });
    let catalogRequests = 0;
    // File providers are discovered only when a person chooses files or opens the command menu, so the composer's
    // own read is the document's first; nothing reads the catalog while the page idles.
    let ownReads = 0;
    page.on("request", (request) => {
      if (
        request.url().includes("/capabilities/v1/catalog") &&
        (!embedded || new URL(request.frame().url()).pathname === "/app/assistant/panel")
      )
        ownReads++;
    });
    await page.route("**/api/capabilities/v1/catalog?*", async (route) => {
      catalogRequests++;
      if (!embedded) await composerCatalog;
      if (catalogFailed) return route.fulfill({ status: 503, json: { message: "Synthetic catalog failure" } });
      recoveredCatalogLoads++;
      return route.fulfill({ json: catalog });
    });
    await page.route("**/api/search?*", (route) => {
      searches++;
      if (searches === 1) return route.fulfill({ status: 503, json: { message: "Synthetic search failure" } });
      return route.fulfill({
        contentType: "application/x-ndjson",
        body: [
          { type: "start", query: "", apps: [{ id: "notebooks", name: "Notebooks", icon: "ti ti-notebook" }], providers: ["notebooks"] },
          {
            type: "provider",
            provider: "notebooks",
            status: "ok",
            results: [
              {
                appId: "notebooks",
                appName: "Notebooks",
                appIcon: "ti ti-notebook",
                readable: true,
                ref: { type: "notebooks.note", id: "Q3note" },
                title: "Synthetic recovery note",
                href: "/app/notebooks/Q3note",
              },
            ],
            ms: 5,
          },
          { type: "done", status: "complete", count: 1 },
        ]
          .map((line) => JSON.stringify(line) + "\n")
          .join(""),
      });
    });
    try {
      await page.goto(fixture.url + (embedded ? "app/fixture" : "app/assistant"));
      await page.locator('html[data-fixture-ready="true"]').waitFor();
      if (embedded) {
        await openPanel(page, "assistant");
      }
      const view = embedded ? page.frameLocator("[data-cloud-panel-frame]") : page;
      await view.locator('html[data-fixture-ready="true"]').waitFor();
      const composer = view.locator('textarea:not([aria-hidden="true"])');
      expect(ownReads).toBe(0);
      const failed = page.waitForResponse(
        (response) =>
          response.url().includes("/capabilities/v1/catalog") &&
          response.status() === 503 &&
          (!embedded || new URL(response.request().frame().url()).pathname === "/app/assistant/panel"),
      );
      await composer.fill(embedded ? "/" : "/notes");
      await composer.click();
      await view.getByRole("listbox").waitFor();
      releaseComposer();
      await failed;
      if (embedded) {
        expect(await view.getByText("Commands from apps could not be loaded", { exact: true }).count()).toBe(0);
        catalogFailed = false;
        await composer.press("Escape");
        await composer.fill("plain");
        await composer.fill("/notes");
      } else {
        const retry = view.getByRole("option").filter({ hasText: "Commands from apps could not be loaded" });
        await retry.waitFor();
        // The draft's own save creates the chat two seconds after typing; the list and its retry row stay through it (#2233).
        await page.waitForURL("**/app/assistant?conversation=*");
        await retry.waitFor();
        expect(
          await page.evaluate(() =>
            (window as Window & { presses?: string[] }).presses?.filter((line) => line.endsWith("command list gone")),
          ),
        ).toEqual([]);
        catalogFailed = false;
        const recovered = page.waitForResponse(
          (response) =>
            response.url().includes("/capabilities/v1/catalog") &&
            response.status() === 200 &&
            response.request().frame() === page.mainFrame(),
        );
        await retry.click();
        await recovered;
        // A later menu opening also retries a failed catalog: prove this click recovered before reopening.
        await view.getByRole("option", { name: "Notes Choose from Notebooks", exact: true }).waitFor();
        await retry.waitFor({ state: "hidden" });
        expect(recoveredCatalogLoads).toBe(1);
        await composer.press("Escape");
        await composer.fill("plain");
        await composer.fill("/notes");
      }
      const notes = view.getByRole("option", { name: "Notes Choose from Notebooks", exact: true });
      await notes.waitFor();
      expect(recoveredCatalogLoads).toBe(1);
      await notes.click();
      const dialog = view.getByRole("dialog");
      await dialog.waitFor();
      await dialog.locator(".cloud-resource-search__hint").filter({ hasText: "Search is currently unavailable." }).waitFor();
      await dialog.getByRole("button", { name: "Try again", exact: true }).click();
      await dialog.getByRole("option").filter({ hasText: "Synthetic recovery note" }).click();
      await dialog.getByRole("button", { name: "Add", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      expect(documents).toBe(1);
      expect(searches).toBe(2);
      expect(await composer.inputValue()).toContain("Synthetic recovery note");
      expect(await view.locator(".k2b-chat-composer__mention").allTextContents()).toEqual(["Synthetic recovery note"]);
      expect(await composer.isEnabled()).toBe(true);
      if (process.env.PANEL_SCREENSHOTS) {
        mkdirSync(process.env.PANEL_SCREENSHOTS, { recursive: true });
        await page.screenshot({ path: resolve(process.env.PANEL_SCREENSHOTS, `resource-recovery-${embedded ? "panel" : "fullview"}.png`) });
      }
    } catch (error) {
      // Where a missing dialog is, if anywhere, and what the composer was doing; a read that fails is reported, never awaited.
      const state = (frame: import("playwright").Frame) =>
        Promise.race([
          frame.evaluate(() => {
            const area = document.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden="true"])');
            return {
              url: location.pathname + location.search,
              dialogs: Array.from(document.querySelectorAll('[role="dialog"], dialog[open]')).map((element) =>
                `${element.tagName}${element.hasAttribute("open") ? "[open]" : ""} ${element.checkVisibility() ? "visible" : "hidden"} ${element.className}`.trim(),
              ),
              listbox: Boolean(document.querySelector('[role="listbox"]')),
              composer: area ? { value: area.value, readOnly: area.readOnly, disabled: area.disabled } : null,
              presses: ((window as Window & { presses?: string[] }).presses ?? []).slice(-24),
              active: document.activeElement
                ? `${document.activeElement.tagName}.${String(document.activeElement.className).slice(0, 40)}`
                : null,
            };
          }),
          new Promise((resolve) => setTimeout(() => resolve("no answer within 1 s"), 1_000)),
        ]).catch((reason: unknown) => `unreadable: ${reason instanceof Error ? reason.message : String(reason)}`);
      const report = {
        url: page.url(),
        frames: await Promise.all(page.frames().map(async (frame) => ({ frame: frame.url(), state: await state(frame) }))),
        catalogRequests,
        recoveredCatalogLoads,
        searches,
      };
      console.error(`Catalog recovery failed ${JSON.stringify(report, null, 1)}`);
      throw error;
    } finally {
      releaseComposer();
      await context.close();
    }
  }, 30000);

for (const openFailure of [false, true]) {
  test(`Chat preserves both drafts when Back begins before send (open failure: ${openFailure})`, async () => {
    fixture.backend.reset();
    const older = fixture.backend.addChat({
      members: [viewer, nora],
      name: "Older draft",
      count: 150,
      unread: 120,
      end: fixture.backend.now(),
    });
    const other = fixture.backend.addChat({ members: [viewer, nora], name: "Other draft", count: 3, end: fixture.backend.now() });
    const context = await newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    let releaseOpen!: () => void;
    let releaseHistory!: () => void;
    const opening = new Promise<void>((resolve) => {
      releaseOpen = resolve;
    });
    const history = new Promise<void>((resolve) => {
      releaseHistory = resolve;
    });
    let historyReads = 0;
    try {
      await page.goto(fixture.url + `app/chat/c/${other}`);
      await page.locator('html[data-fixture-ready="true"]').waitFor();
      const composer = page.locator('textarea:not([aria-hidden="true"])');
      await composer.fill("Other conversation's draft");
      await page.locator(`a[href="/app/chat/c/${older}"]:visible`).click();
      await page.waitForURL(`**/app/chat/c/${older}`);
      // After a reload the page knows no chat, so the one that Back leads to shows only with the server's answer.
      await page.reload();
      await page.locator('html[data-fixture-ready="true"]').waitFor();
      await composer.fill("Original conversation's draft");
      await page.route(`**/api/chat/conversations/${other}/snapshot*`, async (route) => {
        await opening;
        if (openFailure) await route.fulfill({ status: 503, json: { error: "Snapshot unavailable" } });
        else await route.continue();
      });
      await page.route(`**/api/chat/conversations/${older}/messages`, async (route) => {
        if (route.request().method() === "GET") {
          historyReads++;
          await history;
          await route.fulfill({ status: 503, json: { error: "History unavailable" } });
        } else await route.continue();
      });
      const requested = page.waitForRequest((request) => request.url().includes(`/conversations/${other}/snapshot`));
      await page.evaluate(() => window.history.back());
      await requested;
      // A real keyboard submit while the previous chat is still on screen must not begin a send.
      await page.keyboard.press("Enter");
      const blocked = await composer.isDisabled();
      const response = page.waitForResponse((result) => result.url().includes(`/conversations/${other}/snapshot`));
      releaseOpen();
      await response;
      releaseHistory();
      await page.getByRole("textbox", { name: "Message to Other draft", exact: true }).waitFor();
      await page.locator('html[data-fixture-ready="true"]').waitFor();
      expect(await composer.inputValue()).toBe("Other conversation's draft");
      await page.locator(`a[href="/app/chat/c/${older}"]:visible`).click();
      await page.waitForURL(`**/app/chat/c/${older}`);
      expect(await composer.inputValue()).toBe("Original conversation's draft");
      expect(blocked).toBe(true);
      expect(historyReads).toBe(0);
      expect(fixture.backend.posted).toHaveLength(0);
      expect(await composer.isEnabled()).toBe(true);
    } finally {
      releaseOpen();
      releaseHistory();
      await context.close();
    }
  }, 30_000);
}

test("Chat synchronizes panel and full-view drafts and preserves a simultaneous conflicting edit", async () => {
  fixture.backend.reset();
  const id = fixture.backend.addChat({ members: [viewer, nora], name: "Shared draft", count: 1, end: fixture.backend.now() });
  const context = await newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  try {
    await page.goto(fixture.url + "app/fixture");
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    await openPanel(page);
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    await panel.locator(`a[href="/app/chat/panel/c/${id}"]:visible`).click();
    const panelComposer = panel.locator('textarea:not([aria-hidden="true"])');
    await panelComposer.fill("Original draft");
    await page.goto(fixture.url + `app/chat/c/${id}`);
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    await panel.locator('html[data-fixture-ready="true"]').waitFor();
    const fullComposer = page.locator('textarea:not([aria-hidden="true"])');
    await fullComposer.fill("Edited in full view");
    await page.waitForFunction(
      () =>
        document
          .querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]")
          ?.contentDocument?.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden="true"])')?.value === "Edited in full view",
    );
    await panelComposer.fill("Edited in panel");
    await page.waitForFunction(
      () => document.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden="true"])')?.value === "Edited in panel",
    );
    // Interleave a competing write and input before the iframe can receive its storage event.
    await page.evaluate(
      ({ id, viewerId }) => {
        sessionStorage.setItem(`cloud.chat.draft:${viewerId}:${id}`, "Competing saved text");
        const input = document
          .querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]")!
          .contentDocument!.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden="true"])')!;
        input.value = "My simultaneous edit";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      },
      { id, viewerId: viewer.id },
    );
    await panel.getByText("Another view changed this draft", { exact: true }).waitFor();
    expect(await panelComposer.inputValue()).toBe("My simultaneous edit");
    await panel.getByText("Competing saved text", { exact: true }).waitFor();
    await page.locator("[data-cloud-panel-close]").click();
    expect(await page.locator("[data-cloud-panel-frame]").count()).toBe(1);
    await panel.getByRole("button", { name: "Keep my text", exact: true }).click();
    await panel.getByText("Another view changed this draft", { exact: true }).waitFor({ state: "hidden" });
    await page.waitForFunction(
      () => document.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden="true"])')?.value === "My simultaneous edit",
    );
    await panel.getByRole("button", { name: "Send message", exact: true }).click();
    await panel.locator('[data-status="sent"]').filter({ hasText: "My simultaneous edit" }).waitFor();
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden="true"])')?.value === "");
    expect(fixture.backend.posted).toHaveLength(1);
    await page.reload();
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    expect(await fullComposer.inputValue()).toBe("");
  } finally {
    await context.close();
  }
}, 30_000);

for (const embedded of [false, true]) {
  test(`Assistant keeps other conversations usable after an uncertain send in ${embedded ? "panel" : "full view"}`, async () => {
    fixture.assistant.reset();
    fixture.assistant.addConversation("Chat2A", "Unclear conversation");
    fixture.assistant.addConversation("Chat2B", "Other conversation");
    const context = await newContext();
    // The shell must not replace the document while this test seeds the selected panel chat.
    const page = await context.newPage();
    let documents = 0;
    page.on("request", (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++;
    });
    page.setDefaultTimeout(8_000);
    try {
      await page.goto(fixture.url + (embedded ? "app/fixture" : "app/assistant?conversation=Chat2A"));
      await page.locator('html[data-fixture-ready="true"]').waitFor();
      if (embedded) {
        await page.evaluate(() => sessionStorage.setItem("cloud.assistant.panel:fixture-user", "Chat2A"));
        await openPanel(page, "assistant");
      }
      const view = embedded ? page.frameLocator("[data-cloud-panel-frame]") : page;
      const composer = view.locator('textarea:not([aria-hidden="true"])');
      await composer.fill("Unclear submission");
      fixture.assistant.rejectSend();
      await view.getByRole("button", { name: "Send message", exact: true }).click();
      await view.getByText("Message status is unclear", { exact: true }).waitFor();
      expect(await composer.isDisabled()).toBe(true);
      if (embedded) await switchPanelChat(page, "Chat2B");
      else await view.getByRole("link", { name: "Other conversation", exact: true }).click();
      await composer.fill("Independent draft");
      expect(await composer.isEnabled()).toBe(true);
      await view.getByRole("button", { name: "Unclear conversation", exact: true }).click();
      if (embedded) await view.locator('a[href="/app/assistant?conversation=Chat2A"]').waitFor();
      else await page.waitForURL("**/app/assistant?conversation=Chat2A");
      expect(await composer.isDisabled()).toBe(true);
      await view.getByRole("button", { name: "Retry the same message", exact: true }).click();
      await view.getByText("Message status is unclear", { exact: true }).waitFor({ state: "hidden" });
      expect(fixture.assistant.submitted()).toBe(1);
      if (embedded) await switchPanelChat(page, "Chat2B");
      else await view.getByRole("link", { name: "Other conversation", exact: true }).click();
      // The other chat's draft comes back once its chat is in front; the full page swaps the chat in its own time.
      if (!embedded)
        await page.waitForFunction(() =>
          [...document.querySelectorAll("textarea")].some(
            (field) => field.getAttribute("aria-hidden") !== "true" && field.value === "Independent draft",
          ),
        );
      expect(await composer.inputValue()).toBe("Independent draft");
      if (embedded) expect(documents).toBe(1);
    } finally {
      await context.close();
    }
  }, 30_000);
}

test("Assistant offers a fresh creation after a definitive replay refusal without losing the draft", async () => {
  fixture.assistant.reset();
  const context = await newContext({ viewport: { width: 390, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  try {
    await installClock(page);
    await page.goto(fixture.url + "app/fixture");
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    await openPanel(page, "assistant");
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    const composer = panel.locator('textarea:not([aria-hidden="true"])');
    await loseCreationOnSaveDrafts(page, panel, "Keep this draft after a deleted creation");
    fixture.assistant.denyCreate(404);
    await panel.getByRole("button", { name: "Retry creating conversation", exact: true }).click();
    await panel.getByText("Conversation could not be created", { exact: true }).waitFor();
    expect(await panel.getByText("Conversation creation is unclear", { exact: true }).count()).toBe(0);
    expect(await composer.inputValue()).toBe("Keep this draft after a deleted creation");
    await page.locator("[data-cloud-panel-close]").click();
    expect(await page.locator("[data-cloud-panel-frame]").count()).toBe(1);
    const attempts = fixture.assistant.requests.filter((request) => request.path === "/api/ai/conversations");
    expect(attempts).toHaveLength(2);
    expect(attempts[0]!.body).toEqual(attempts[1]!.body);
    fixture.assistant.denyCreate(0);
    await panel.getByRole("button", { name: "Retry creating conversation", exact: true }).click();
    await panel.getByText("Conversation could not be created", { exact: true }).waitFor({ state: "hidden" });
    await panel.getByText("Draft not saved yet", { exact: true }).waitFor({ state: "hidden" });
    const retried = fixture.assistant.requests.filter((request) => request.path === "/api/ai/conversations");
    expect(retried).toHaveLength(3);
    expect(retried[2]!.body).not.toEqual(retried[0]!.body);
    await page.locator("[data-cloud-panel-close]").click();
    await page.locator("[data-cloud-panel-frame]").waitFor({ state: "detached" });
    await openPanel(page, "assistant");
    await page.waitForFunction(
      () =>
        document
          .querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]")
          ?.contentDocument?.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden="true"])')?.value ===
        "Keep this draft after a deleted creation",
    );
  } finally {
    await context.close();
  }
}, 30_000);

test("Chat can close during a read-only conversation load and restores the saved draft", async () => {
  fixture.backend.reset();
  const id = fixture.backend.addChat({ members: [viewer, nora], name: "Slow snapshot", count: 1, end: fixture.backend.now() });
  const context = await newContext({ viewport: { width: 390, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let loading!: () => void;
  const started = new Promise<void>((resolve) => {
    loading = resolve;
  });
  let hold = true;
  await page.route(`**/api/chat/conversations/${id}/snapshot*`, async (route) => {
    if (hold) {
      loading();
      await gate;
    }
    await route.continue().catch(() => undefined);
  });
  try {
    await page.goto(fixture.url + "app/fixture");
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    await page.evaluate(
      ({ id, viewerId }) => {
        sessionStorage.setItem(`cloud.chat.draft:${viewerId}:${id}`, "Saved before loading");
        sessionStorage.setItem(`cloud.chat.panel:${viewerId}`, id);
      },
      { id, viewerId: viewer.id },
    );
    await openPanel(page);
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    await panel.locator('html[data-fixture-ready="true"]').waitFor();
    await started;
    await page.locator("[data-cloud-panel-close]").click();
    await page.locator("[data-cloud-panel-frame]").waitFor({ state: "detached" });
    hold = false;
    release();
    await openPanel(page);
    await page.waitForFunction(
      () =>
        document
          .querySelector<HTMLIFrameElement>("[data-cloud-panel-frame]")
          ?.contentDocument?.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden="true"])')?.value === "Saved before loading",
    );
  } finally {
    release();
    await context.close();
  }
}, 30_000);

test("Chat keeps storage recovery visible when retry still cannot read the draft", async () => {
  fixture.backend.reset();
  const id = fixture.backend.addChat({ members: [viewer, nora], name: "Unreadable draft", count: 1, end: fixture.backend.now() });
  const context = await newContext({ viewport: { width: 390, height: 900 } });
  await context.addInitScript(() => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (
        location.pathname.includes("/panel") &&
        key.startsWith("cloud.chat.draft:") &&
        !document.documentElement.hasAttribute("data-allow-draft-read")
      )
        throw new Error("Synthetic draft read failure");
      return get.call(this, key);
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  try {
    await page.goto(fixture.url + "app/fixture");
    await page.locator('html[data-fixture-ready="true"]').waitFor();
    await page.evaluate(({ id, viewerId }) => sessionStorage.setItem(`cloud.chat.draft:${viewerId}:${id}`, "Previously saved text"), {
      id,
      viewerId: viewer.id,
    });
    await openPanel(page);
    const panel = page.frameLocator("[data-cloud-panel-frame]");
    await panel.locator(`a[href="/app/chat/panel/c/${id}"]:visible`).click();
    // The list behind the open chat says it too; the reader sees the open chat's.
    const notice = panel.getByText("Draft could not be kept in this tab", { exact: true }).filter({ visible: true });
    const composer = panel.locator('textarea:not([aria-hidden="true"])');
    await notice.waitFor();
    await panel.getByRole("button", { name: "Try again", exact: true }).click();
    expect(await notice.isVisible()).toBe(true);
    expect(await composer.isDisabled()).toBe(true);
    await panel.locator("html").evaluate((element) => element.setAttribute("data-allow-draft-read", ""));
    await panel.getByRole("button", { name: "Try again", exact: true }).click();
    await notice.waitFor({ state: "hidden" });
    expect(await composer.isEnabled()).toBe(true);
    expect(await composer.inputValue()).toBe("Previously saved text");
  } finally {
    await context.close();
  }
}, 30_000);
