import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Locator, Page } from "playwright";
import { browserName, hoverInPlace, launchBrowser, pageErrors, settled, waitInPage } from "../../../../../../../packages/ui/test/browser";
import { nora, pinPageClock, startChatHarness, tobias, viewer } from "../ChatWorkspace.browser-fixture";
import { chatShellPage } from "../ChatWorkspace.shell-fixture";

// Chat on @k2b/ui v2 inside Cloud's real shell: the list beside the open chat at every width, a chat that opens from
// the list in place, the phone's page of one chat with its way back, and the v2 layout rules at 390 and 1440 px.
// With CLOUD_CHAT_V2_SHOTS set to a folder, the test also leaves its pictures there.
const shots = process.env.CLOUD_CHAT_V2_SHOTS;

let harness: Awaited<ReturnType<typeof startChatHarness>>;
let shell: Awaited<ReturnType<typeof chatShellPage>>;
let browser: Browser;
let open: string;
let invoice: string;

const people = [
  { id: "44444444-4444-4444-8444-444444444444", name: "Lena Hoffmann" },
  { id: "55555555-5555-4555-8555-555555555555", name: "Jonas Keller" },
  { id: "66666666-6666-4666-8666-666666666666", name: "Mira Solberg" },
  { id: "77777777-7777-4777-8777-777777777777", name: "Ada Renz" },
  { id: "88888888-8888-4888-8888-888888888888", name: "Felix Braun" },
  { id: "99999999-9999-4999-8999-999999999999", name: "Sara Yilmaz" },
] as const;

/** The page's props as the server reads them from the address. */
const propsFor = (path: string) => {
  const url = new URL(path, "https://chat.test");
  return harness.props({
    chat: /\/c\/([^/]+)/.exec(url.pathname)?.[1],
    thread: /\/t\/([^/]+)/.exec(url.pathname)?.[1],
    panel: url.searchParams.get("panel") === "info" ? "info" : undefined,
    forYouPage: url.pathname.endsWith("/for-you"),
    channelsPage: url.pathname.endsWith("/channels"),
    threadsPage: url.pathname.endsWith("/threads"),
    query: url.searchParams.get("q") ?? "",
  });
};

const pin = (chat: string) =>
  harness.fetch(
    new Request(new URL(`/api/chat/conversations/${chat}/personal`, harness.url), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    }),
  );

beforeAll(async () => {
  shell = await chatShellPage(
    (request) => {
      const url = new URL(request.url);
      return propsFor(url.pathname + url.search);
    },
    { ui: "v2" },
  );
  harness = await startChatHarness({ renderPage: shell.render });
  for (const person of people) harness.addPerson(person);
  const [lena, jonas, mira, ada, felix, sara] = people;
  const end = harness.now();
  const minutes = (count: number) => new Date(end.getTime() - count * 60_000);
  // A screen full of chats as a team has them: people, groups, pins, channels, some unread.
  const workshop = harness.addChat({ members: [nora, tobias, lena], name: "Werkstatt Nord", count: 9, end: minutes(4), unread: 2 });
  harness.addChat({ members: [nora], count: 6, end: minutes(12), unread: 3 });
  open = harness.addChat({ members: [tobias, jonas, mira], name: "Lieferung KW 49", count: 14, end: minutes(25), spacing: 2 });
  invoice = harness.addThread(open, { name: "Rechnung 4471", count: 4, unread: 1 });
  harness.addThread(open, { name: "Abholung Montag", count: 3 });
  harness.setNotifications(open, { level: "mentions", choice: "mentions", until: null, defaultLevel: "all", following: null });
  harness.addChat({ members: [lena], count: 5, end: minutes(48) });
  harness.addChat({ members: [jonas], count: 4, end: minutes(95), unread: 1 });
  harness.addChat({ members: [ada, felix], name: "Messe Leipzig", count: 7, end: minutes(180) });
  harness.addChat({ members: [mira], count: 3, end: minutes(60 * 20) });
  harness.addChat({ members: [felix], count: 5, end: minutes(60 * 30) });
  harness.addChat({ members: [sara], count: 2, end: minutes(60 * 50) });
  harness.addChat({ members: [ada], count: 4, end: minutes(60 * 75) });
  harness.addChannel("Ankündigungen", "News for the whole team", true);
  harness.addChannel("IT-Hilfe", "Questions about devices and accounts", true);
  await pin(workshop);
  browser = await launchBrowser({ serveShellCatalog: true });
  void viewer;
}, 240_000);
afterAll(async () => {
  await browser?.close();
  harness?.stop();
  shell?.stop();
});

const load = async (path: string, width: number, height: number, ask = false) => {
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, colorScheme: "light" });
  await context.addInitScript(pinPageClock, harness.now().getTime());
  await context.addCookies([{ url: harness.url, name: "theme", value: "light" }]);
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  if (ask) {
    await page.addInitScript(() => {
      if (!("PushManager" in window)) Object.defineProperty(window, "PushManager", { value: class {} });
      if (!("Notification" in window)) Object.defineProperty(window, "Notification", { value: class {} });
      let permission: NotificationPermission = "default";
      Object.defineProperty(Notification, "permission", { configurable: true, get: () => permission });
      Notification.requestPermission = async () => {
        permission = "denied";
        return permission;
      };
    });
  }
  const errors = pageErrors(page);
  try {
    await page.goto(new URL(path, harness.url).href);
    await settled(page);
    await waitInPage(
      page,
      "the Chat harness module defines window.mountChat",
      () => typeof window.mountChat === "function",
      () => errors,
    );
    await page.evaluate(
      ({ props, ask }) => {
        document.getElementById("root")!.replaceChildren();
        return window.mountChat(ask ? { ...props, deviceNotice: { kind: "ask" } } : props, ask ? "de" : "en", "v2");
      },
      { props: propsFor(path), ask },
    );
    await settled(page);
    return { page, errors, close: () => context.close() };
  } catch (error) {
    await context.close();
    throw error;
  }
};

const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`the device offer wraps beside its dismissal at ${width} px`, async () => {
    const { page, close } = await load("/app/chat", width, height, true);
    try {
      const offer = page.getByRole("button", { name: "Benachrichtigungen auf diesem Gerät einschalten" });
      await offer.waitFor();
      const dismiss = page.getByRole("button", { name: "Nicht jetzt" });
      const action = await offer.getByText("Gerät einschalten").evaluate((el) => getComputedStyle(el).textDecorationLine);
      expect(action).toBe("underline");
      expect(await offer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const a = (await offer.boundingBox())!;
      const b = (await dismiss.boundingBox())!;
      expect(a.x + a.width <= b.x + 1 || a.y + a.height <= b.y + 1).toBe(true);
      await dismiss.click();
      await offer.waitFor({ state: "detached" });
    } finally {
      await close();
    }
  }, 60_000);

  test(`the device offer requests permission from the keyboard at ${width} px`, async () => {
    const { page, close } = await load("/app/chat", width, height, true);
    try {
      const offer = page.getByRole("button", { name: "Benachrichtigungen auf diesem Gerät einschalten" });
      await offer.press(width === 390 ? "Space" : "Enter");
      await offer.waitFor({ state: "detached" });
      expect(await page.evaluate(() => Notification.permission)).toBe("denied");
    } finally {
      await close();
    }
  }, 60_000);

  test(`the list and the open chat keep the v2 rules at ${width} px`, async () => {
    const { page, errors, close } = await load(`/app/chat/c/${open}`, width, height);
    try {
      await page.locator(".chat-conversation__composer").waitFor();
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]", skip: '[data-k2-part="Canvas"]' });
      expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
      // The composer stands inside the screen, under the history, at every width.
      const composer = await page.locator(".chat-conversation__composer").boundingBox();
      expect(composer).not.toBeNull();
      expect(composer!.y + composer!.height).toBeLessThanOrEqual(height);
      // The pictures show the real shell: its logo loads (the fixture serves Cloud's own).
      const logo = page.locator('img[src="/branding/logo"]').first();
      if (await logo.isVisible()) expect(await logo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
      await shoot(page, `02-chat-light-${width}`);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);
}

test("the first search loads its results without losing the field or the query", async () => {
  const { page, errors, close } = await load("/app/chat", 1440, 900);
  try {
    const field = page.getByPlaceholder("Search", { exact: true }).first();
    await field.fill("Werkstatt");
    await page.getByText("Search results", { exact: true }).first().waitFor();
    await page.getByText("Werkstatt Nord", { exact: true }).first().waitFor();
    expect(await field.inputValue()).toBe("Werkstatt");
    expect(await field.evaluate((input) => document.activeElement === input)).toBe(true);
    await field.fill("");
    await page.getByText("Lieferung KW 49", { exact: true }).first().waitFor();
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("a chat opens from the list in place and the list stays", async () => {
  const { page, errors, close } = await load("/app/chat", 1440, 900);
  try {
    await shoot(page, "01-list-light-1440");
    await page.locator('[data-k2-part="Row"]', { hasText: "Lieferung KW 49" }).first().locator("a").click();
    await page.waitForURL(new RegExp(`/app/chat/c/${open}`));
    await page.locator(".chat-conversation__composer").waitFor();
    expect(await page.locator('[data-k2-part="Row"][data-current]', { hasText: "Lieferung KW 49" }).count()).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("on the phone the list is the page, a chat is a page of its own, and its way back returns to the list", async () => {
  const { page, errors, close } = await load("/app/chat", 390, 844);
  try {
    const row = page.locator('[data-k2-part="Row"]', { hasText: "Werkstatt Nord" }).first();
    await row.waitFor();
    const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
    expect(layout.problems).toEqual([]);
    await shoot(page, "01-list-light-390");
    await row.locator("a").click();
    await page.waitForURL(/\/app\/chat\/c\//);
    await page.locator(".chat-conversation__composer").waitFor();
    expect(await row.isVisible()).toBe(false);
    await settled(page);
    // The way back stands in the phone bar and takes a tap: nothing of the chat lies over it.
    const hit = await page.evaluate(() => {
      const back = document.querySelector<HTMLElement>('[data-k2-part="Back"] a')!;
      const box = back.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return { box: [box.left, box.top, box.width, box.height], top: top?.outerHTML.slice(0, 160), inside: back.contains(top) };
    });
    expect({ inside: hit.inside, top: hit.top }).toEqual({ inside: true, top: expect.any(String) });
    await page.locator('[data-k2-part="Back"] a').first().click();
    await page.waitForURL((url) => url.pathname === "/app/chat");
    await row.waitFor();
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

for (const [width, height] of [
  [1024, 768],
  [1920, 1080],
] as const)
  test(`the chat page at ${width} px`, async () => {
    const { page, errors, close } = await load(`/app/chat/c/${open}`, width, height);
    try {
      await page.locator(".chat-conversation__composer").waitFor();
      await shoot(page, `02-chat-light-${width}`);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

// A touch screen draws no "…" on a chat's row (Row endOnHover): a long press on the row is the phone's only way to the
// row's deeds, so it must open the same entries as the "…" does under a pointer.
test("on the phone a long press on a chat's row opens the same deeds as its '…' on a desktop", async () => {
  const entries = (page: Page) => page.getByRole("menu").last().getByRole("menuitem").allInnerTexts();
  const desk = await load("/app/chat", 1440, 900);
  let wide: string[];
  try {
    const row = desk.page.locator('[data-k2-part="Row"]', { hasText: "Werkstatt Nord" }).first();
    await hoverInPlace(row);
    await row.locator('.k2-row-end button[aria-haspopup="menu"]').click();
    await desk.page.getByRole("menu").last().waitFor();
    wide = await entries(desk.page);
    expect(wide.length).toBeGreaterThan(0);
    expect(desk.errors).toEqual([]);
  } finally {
    await desk.close();
  }
  const { page, errors, close } = await load("/app/chat", 390, 844);
  try {
    const row = page.locator('[data-k2-part="Row"]', { hasText: "Werkstatt Nord" }).first();
    // no "…" on the phone; the row carries core's long press binding (its delay is its mark in every engine)
    expect(await row.locator(".k2-row-end").isVisible()).toBe(false);
    expect(await row.evaluate((element) => (element as HTMLElement).style.getPropertyValue("--hold-delay"))).toBe("500ms");
    // Playwright drives WebKit touch only as a whole tap; a held finger needs Chromium's touch input
    if (browserName === "chromium") {
      const box = (await row.boundingBox())!;
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 60, y: box.y + box.height / 2 }] });
        await page.getByRole("menu").last().waitFor();
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } finally {
        await cdp.detach();
      }
      expect(await entries(page)).toEqual(wide);
    }
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

/** How far a placeholder's motif and words stand below the middle of the free room in the sidebar, in px. */
const offMiddle = (state: Locator) =>
  state.evaluate((element) => {
    const list = element.closest(".k2-nav-list")!;
    const shown = [...list.parentElement!.children].filter((part) => part.getBoundingClientRect().height > 0);
    const at = shown.indexOf(list);
    const top = shown[at - 1]!.getBoundingClientRect().bottom;
    const bottom = shown[at + 1]?.getBoundingClientRect().top ?? innerHeight;
    const first = element.firstElementChild!.getBoundingClientRect().top;
    const last = element.lastElementChild!.getBoundingClientRect().bottom;
    return (first + last - top - bottom) / 2;
  });

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`a search without a match names it, and its action brings the list back at ${width} px`, async () => {
    const { page, errors, close } = await load("/app/chat", width, height, true);
    try {
      const field = page.getByRole("searchbox", { name: "Suchen", exact: true }).filter({ visible: true });
      await field.fill("Zebra");
      const nothing = page.locator('[data-k2-part="Empty"]:has(> .k2-ill[data-name="search"])').filter({ visible: true });
      await nothing.getByRole("heading", { name: "Keine Treffer für „Zebra“", level: 2, exact: true }).waitFor();
      expect(await nothing.locator(".k2-state-text").innerText()).toBe("Du kannst die Suche leeren oder einen anderen Begriff eingeben.");
      expect(Math.abs(await offMiddle(nothing))).toBeLessThanOrEqual(8);
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect(layout.problems).toEqual([]);
      await shoot(page, `11-search-empty-light-${width}`);
      await nothing.getByRole("button", { name: "die Suche leeren", exact: true }).click();
      await page.locator('[data-k2-part="Row"]', { hasText: "Werkstatt Nord" }).filter({ visible: true }).first().waitFor();
      expect(await field.inputValue()).toBe("");
      expect(await field.evaluate((element) => element === document.activeElement)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

test("For you lists who mentioned or answered the reader, and a row opens the message", async () => {
  const it = harness.addChat({ members: [nora, tobias], name: "IT", count: 3, end: new Date(harness.now().getTime() - 3_600_000) });
  const item = (kind: "mention" | "reply", author: typeof nora, unread: boolean, minutes: number) => ({
    kind,
    conversation: { id: it, title: "IT", kind: "chat" as const },
    thread: { id: "general", name: "General" },
    message: {
      id: `msg${String(minutes).padStart(7, "0")}`,
      seq: minutes,
      author: { type: "user" as const, id: author.id, name: author.name },
      preview: "Can you look at it?",
      createdAt: new Date(harness.now().getTime() - minutes * 60_000).toISOString(),
    },
    unread,
  });
  harness.setForYou([item("mention", nora, true, 5), item("reply", tobias, false, 50)]);
  const { page, errors, close } = await load("/app/chat/for-you", 1440, 900);
  try {
    const rows = page.locator('[data-k2-part="Row"]', { hasText: "mentioned you" });
    await rows.first().waitFor();
    expect(await page.locator('[data-k2-part="Row"]', { hasText: "Tobias replied to you" }).count()).toBe(1);
    const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
    expect(layout.problems).toEqual([]);
    await shoot(page, "04-for-you-light-1440");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("Discover channels lists the channels, and Subscribe subscribes in place", async () => {
  harness.addChannel("Werkstatt-Termine", "Dates and slots of the workshop", false);
  const { page, errors, close } = await load("/app/chat/channels", 1440, 900);
  try {
    const row = page.locator('[data-k2-part="Row"]', { hasText: "Werkstatt-Termine" });
    await row.waitFor();
    const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
    expect(layout.problems).toEqual([]);
    await shoot(page, "05-channels-light-1440");
    await row.getByRole("button", { name: "Subscribe" }).click();
    await row.getByRole("button", { name: "Subscribed" }).waitFor();
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("on the phone a chat with threads opens its threads first, and a thread opens from there", async () => {
  const { page, errors, close } = await load("/app/chat", 390, 844);
  try {
    await page.locator('[data-k2-part="Row"]', { hasText: "Lieferung KW 49" }).first().locator("a").click();
    await page.waitForURL(new RegExp(`/app/chat/c/${open}/threads`));
    const thread = page.locator('[data-k2-part="Row"]', { hasText: "Rechnung 4471" });
    await thread.waitFor();
    expect(await page.locator('[data-k2-part="Row"]', { hasText: "Abholung Montag" }).count()).toBeGreaterThan(0);
    const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
    expect(layout.problems).toEqual([]);
    await shoot(page, "07-threads-light-390");
    await thread.locator("a").click();
    await page.waitForURL(new RegExp(`/app/chat/c/${open}/t/`));
    await page.locator(".chat-conversation__composer").waitFor();
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

// The thread picker and a place's menu are choices: their entries are options, which follow no link of their own, so
// choosing one opens it through the choice itself; before, choosing did nothing.
test("choosing a thread in the head's picker opens it, from the keyboard as with a pointer", async () => {
  const { page, errors, close } = await load(`/app/chat/c/${open}/t/general`, 1440, 900);
  try {
    const head = page.locator('[data-k2-part="Pane"][data-detail] [data-slot="head"]');
    await head.getByRole("button", { name: "General", exact: true }).click();
    await settled(page);
    await page.getByRole("menuitemradio", { name: /^Rechnung 4471/ }).press("Enter");
    await page.waitForURL(new RegExp(`/app/chat/c/${open}/t/${invoice}$`));
    await head.getByRole("button", { name: "Rechnung 4471", exact: true }).waitFor();
    await head.getByRole("button", { name: "Rechnung 4471", exact: true }).click();
    await settled(page);
    await page.getByRole("menuitemradio", { name: /^General/ }).click();
    await page.waitForURL(new RegExp(`/app/chat/c/${open}/t/general$`));
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

// The info is the chat's context column: beside the chat wherever the split holds the chat (400 px) and the info (its
// default 400 px), and under it only where it does not (Valentin's 1440 px picture had it under the chat: the chat's
// 560 px and the info's 520 px did not fit the 1,033 px split).
for (const [width, height] of [
  [1024, 768],
  [1440, 900],
  [1920, 1080],
] as const)
  test(`the chat's info stands beside the chat where the split holds both, at ${width} px`, async () => {
    const { page, errors, close } = await load(`/app/chat/c/${open}?panel=info`, width, height);
    try {
      const info = page.locator('[data-k2-part="Pane"][aria-label="Chat info"]');
      await info.locator('[data-k2-part="Row"]', { hasText: "Tobias Brandt" }).waitFor();
      await settled(page);
      const placed = await page.evaluate(() => {
        const split = document.querySelector(".k2-ws-main .k2-split")!.getBoundingClientRect();
        const panes = [...document.querySelectorAll(".k2-ws-main .k2-split > .k2-pane")].map((pane) => pane.getBoundingClientRect());
        const [chat, side] = [panes[0]!, panes.at(-1)!];
        return { split: split.width, beside: side.left >= chat.right - 1 && Math.abs(side.top - chat.top) <= 1, info: side.width };
      });
      // room for both at their defaults (400 + 400 px and the line between them) puts the info beside
      expect({ width, beside: placed.beside }).toEqual({ width, beside: placed.split >= 801 });
      if (width >= 1440) expect({ width, beside: placed.beside, info: placed.info >= 360 }).toEqual({ width, beside: true, info: true });
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]", skip: '[data-k2-part="Canvas"]' });
      expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`the chat's info shows its purpose, notifications and members at ${width} px`, async () => {
    const { page, errors, close } = await load(`/app/chat/c/${open}?panel=info`, width, height);
    try {
      const info = page.locator('[data-k2-part="Pane"][aria-label="Chat info"]');
      await info.locator('[data-k2-part="Row"]', { hasText: "Tobias Brandt" }).waitFor();
      expect(await info.getByText("Notifications").count()).toBeGreaterThan(0);
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]", skip: '[data-k2-part="Canvas"]' });
      expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
      await shoot(page, `08-info-light-${width}`);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

test("a mention that arrives live shows as '@' on its row and moves no row", async () => {
  const { page, errors, close } = await load("/app/chat", 1440, 900);
  try {
    const first = page.locator('[data-k2-part="Row"]').first();
    await first.waitFor();
    const before = await first.boundingBox();
    // An existing chat: the list keeps its order while messages arrive elsewhere, as in v1. A message in a thread
    // reads the chat's row again, with its "@" count from the server; it is said once, on the row.
    harness.setNotifications(open, { level: "mentions", choice: "mentions", until: null, defaultLevel: "all", following: null }, 2);
    harness.receiveIn(open, nora, "@Robin kannst du das prüfen?", { thread: invoice });
    await page.locator('[data-k2-part="Row"]', { hasText: "Lieferung KW 49" }).locator(".k2-row-meta", { hasText: "@" }).waitFor();
    expect(await first.boundingBox()).toEqual(before);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

/** A place with three discussions about its items: one done, one with a new message, one open. */
const placeWithDiscussions = (name: string) => {
  const place = harness.addChat({ members: [nora, tobias], name, count: 3, end: harness.now() });
  harness.setSystem(place, { type: "spaces.space", id: `Space-${name}` });
  const threads = ["Einladung freigeben", "Besichtigung", "Aufbau"].map((title, index) => {
    const thread = harness.addThread(place, {
      name: title,
      count: 1,
      unread: index === 1 ? 1 : 0,
      end: new Date(harness.now().getTime() - (3 - index) * 30_000),
    });
    harness.resourceThread(place, thread, {
      ref: { type: "spaces.item", id: `${name}-Item0${index}` },
      title,
      permission: "read",
      typeTitle: "Spaces",
      icon: "ti ti-package",
      status: index === 0 ? "Erledigt" : "Offen",
      done: index === 0,
      href: `/app/spaces/items/${name}-Item0${index}`,
    });
    return thread;
  });
  return { place, threads };
};

test("choosing a discussion in a place's menu opens it and puts the focus on its way back", async () => {
  const { place, threads } = placeWithDiscussions("Ausstellung Menü");
  const { page, errors, close } = await load(`/app/chat/c/${place}/t/general`, 1440, 900);
  try {
    const head = page.locator('[data-k2-part="Pane"][data-detail] [data-slot="head"]');
    await head.getByRole("button", { name: "General", exact: true }).click();
    await settled(page);
    await page.getByRole("menuitemradio", { name: /^Besichtigung/ }).press("Enter");
    await page.waitForURL(new RegExp(`/app/chat/c/${place}/t/${threads[1]}$`));
    // The menu went with the stream it stood in; the focus is on the discussion's way back, not on the page.
    await page.waitForFunction(() => {
      const active = document.activeElement;
      return active !== document.body && active?.closest('[data-k2-part="Pane"][data-detail]') !== null;
    });
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

// B (study v2-chat-threads-study, Valentin's v8 comment on the discussions column): a place has no column of its own.
// Its "General" stream holds its discussions as cards at their last activity; a card opens the discussion as a page
// of its own in the stream's place, on every screen, whose way back leads to the place.
for (const [width, height] of [
  [1440, 900],
  [1920, 1080],
  [390, 844],
] as const)
  test(`a place's discussions stand as cards in its General stream and open as pages that lead back, at ${width} px`, async () => {
    const { place, threads } = placeWithDiscussions(`Ausstellung ${width}`);
    const { page, errors, close } = await load(`/app/chat/c/${place}/t/general`, width, height);
    try {
      const cards = page.locator(".chat-discussion");
      await cards.first().waitFor();
      // by their last activity, the done one first; state in words, the new one marked
      expect(await cards.locator(".chat-discussion__name").allInnerTexts()).toEqual(["Einladung freigeben", "Besichtigung", "Aufbau"]);
      expect(await cards.nth(0).locator(".chat-discussion__state").innerText()).toBe("Erledigt");
      expect(await cards.nth(1).getAttribute("data-unread")).toBe("");
      // the place has no directory of its own: on the phone its stream leads back to the chats
      if (width < 1024)
        expect(await page.locator('[data-k2-part="Pane"][data-detail] [data-k2-part="Back"] a').first().textContent()).toContain("Chats");
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]", skip: '[data-k2-part="Canvas"]' });
      expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
      if (width >= 1024) {
        // The stream keeps a reading measure in the middle of its pane: the cards and the bubbles
        // neither stretch with a wide window nor stand lost at its left edge.
        const measure = await page.evaluate(() => {
          const pane = document.querySelector('[data-k2-part="Pane"][data-detail]')!.getBoundingClientRect();
          const parts = [...document.querySelectorAll(".chat-discussion, .k2b-message-row__text")];
          const boxes = parts.map((part) => part.getBoundingClientRect());
          return {
            middle: pane.left + pane.width / 2,
            left: Math.min(...boxes.map((box) => box.left)),
            right: Math.max(...boxes.map((box) => box.right)),
            card: Math.max(...[...document.querySelectorAll(".chat-discussion")].map((card) => card.getBoundingClientRect().width)),
          };
        });
        expect(measure.left).toBeGreaterThanOrEqual(measure.middle - 380 - 1);
        expect(measure.right).toBeLessThanOrEqual(measure.middle + 380 + 1);
        expect(measure.card).toBeLessThanOrEqual(640);
      }
      await shoot(page, `09-discussions-light-${width}`);
      // a card opens its discussion as a page, named after the item, with the place as its way back
      await cards.nth(1).click();
      await page.waitForURL(new RegExp(`/c/${place}/t/${threads[1]}`));
      await page.locator(".chat-conversation__composer").waitFor();
      const detail = page.locator('[data-k2-part="Pane"][data-detail]');
      await detail.locator('[data-k2-part="RecordHead"]', { hasText: "Besichtigung" }).waitFor();
      // it stands in the stream's place: no menu of the place's discussions in its head, the place only in its way back
      expect(await detail.locator('[data-slot="head"] button[aria-haspopup="menu"]', { hasText: "Besichtigung" }).count()).toBe(0);
      // the item is reachable on every screen: in the head, or in its "…" where the phone has no room
      const head = detail.locator('[data-slot="head"]');
      const openIn = head.getByRole("link", { name: /Open in Spaces/ });
      if (!(await openIn.isVisible())) {
        await head.locator(".k2-bar-fold button").click();
        await page.getByRole("menuitem", { name: /Open in Spaces/ }).waitFor();
        await page.keyboard.press("Escape");
      }
      await shoot(page, `09-discussion-open-light-${width}`);
      // the way back to the place stands above it on every screen and leads back to its stream
      const back = detail.locator('[data-k2-part="Back"] a', { hasText: `Ausstellung ${width}` });
      expect(await back.isVisible()).toBe(true);
      await back.click();
      await page.waitForURL(new RegExp(`/c/${place}/t/general`));
      // back in the stream, all three cards stand again, not only the discussion that was open
      await page.waitForFunction(() => document.querySelectorAll(".chat-discussion").length === 3);
      // reload keeps the discussion that the address names
      await page.goBack();
      await page.waitForURL(new RegExp(`/c/${place}/t/${threads[1]}`));
      // the way back has drawn its discussion before the reload: in WebKit the history step can still be loading when
      // the address has changed, and a reload then interrupts it ("Frame load interrupted")
      await detail.locator('[data-k2-part="RecordHead"]', { hasText: "Besichtigung" }).waitFor();
      await page.reload();
      await detail.locator('[data-k2-part="RecordHead"]', { hasText: "Besichtigung" }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 90_000);

test("a place's head menu filters its cards by state and finds the discussions of that state from the server", async () => {
  const { place } = placeWithDiscussions("Filterort");
  const { page, errors, close } = await load(`/app/chat/c/${place}/t/general`, 1440, 900);
  try {
    const cards = page.locator(".chat-discussion");
    await cards.first().waitFor();
    const before = harness.systemRequests.length;
    await page.locator('[data-k2-part="Pane"][data-detail] [data-slot="head"] button[aria-haspopup="menu"]').first().click();
    await page.getByRole("menuitemradio", { name: "Done" }).click();
    // the cards follow at once; the server's list for "done" is asked for
    await page.waitForFunction(() => document.querySelectorAll(".chat-discussion").length === 1);
    expect(await cards.locator(".chat-discussion__name").allInnerTexts()).toEqual(["Einladung freigeben"]);
    const asked = () => harness.systemRequests.slice(before).some((request) => request.query.filter === "done");
    for (let tries = 0; tries < 50 && !asked(); tries++) await page.waitForTimeout(100);
    expect(asked()).toBe(true);
    // the menu lists the server's discussions of that state, each opening its page
    await page.locator('[data-k2-part="Pane"][data-detail] [data-slot="head"] button[aria-haspopup="menu"]').first().click();
    await page.getByRole("menuitemradio", { name: /Einladung freigeben/ }).waitFor();
    expect(await page.getByRole("menuitemradio", { name: /Besichtigung/ }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("a chat the reader may not see says so without naming it, and leads back to the chats", async () => {
  const { page, errors, close } = await load("/app/chat/c/Nope0001", 1440, 900);
  try {
    const detail = page.locator('[data-k2-part="Pane"][data-detail]');
    await detail.locator('[data-k2-part="Empty"]').waitFor();
    expect(await detail.getByRole("heading", { name: "No access", level: 2, exact: true }).count()).toBe(1);
    expect(await detail.getByText("This chat does not exist, or you are not a member of it.").count()).toBe(1);
    const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
    expect(layout.problems).toEqual([]);
    await shoot(page, "10-no-access-light-1440");
    await detail.getByRole("link", { name: "Back to chats" }).click();
    await page.waitForURL((url) => url.pathname === "/app/chat");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

// Read state on v2 (the old suites mount v1): opening reports the read and clears the row, the marker stands before the
// first unread message, and "Mark unread" from the row's menu makes the row unread again.
test("opening an unread chat reports the read and clears its row, and Mark unread brings it back", async () => {
  const chat = harness.addChat({ members: [nora], name: "Lesestand Lager", count: 12, unread: 4, end: harness.now() });
  const start = harness.props({ chat }).open!.conversation.read!.lastReadSeq!;
  const { page, errors, close } = await load("/app/chat", 1440, 900);
  try {
    const row = page.locator('[data-k2-part="Row"]', { hasText: "Lesestand Lager" }).first();
    await row.waitFor();
    expect(await row.getAttribute("data-unread")).toBe("");
    expect(await row.locator(".k2-row-meta").innerText()).toBe("4");
    await row.locator("a").first().click();
    await page.waitForURL(new RegExp(`/app/chat/c/${chat}`));
    const marker = page.locator(".k2b-virtual-feed__marker");
    await marker.waitFor();
    expect(await marker.evaluate((element) => element.closest("[data-key]")?.getAttribute("data-key"))).toBe(
      `${chat}${String(start + 1).padStart(4, "0")}`,
    );
    for (let tries = 0; tries < 100 && !harness.reads.some((read) => read.chat === chat); tries++) await page.waitForTimeout(100);
    expect(harness.reads.some((read) => read.chat === chat && read.seq > start)).toBe(true);
    await page.waitForFunction((title) => {
      const found = [...document.querySelectorAll<HTMLElement>('[data-k2-part="Row"]')].find((entry) => entry.textContent?.includes(title));
      return found !== undefined && !found.hasAttribute("data-unread");
    }, "Lesestand Lager");
    // The row's menu: "Mark unread" makes it unread again, as v1's does.
    await row.hover();
    await row.locator('button[aria-haspopup="menu"]').click();
    await page.getByRole("menuitem", { name: "Mark unread" }).click();
    await page.waitForFunction((title) => {
      const found = [...document.querySelectorAll<HTMLElement>('[data-k2-part="Row"]')].find((entry) => entry.textContent?.includes(title));
      return found?.hasAttribute("data-unread") === true;
    }, "Lesestand Lager");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

// break-ui: the worst names and counts a list meets. Rows keep their sign and time, names are cut with "…", nothing
// leaves its column, and the v2 rules hold at both widths. Last in the file: these chats join the list from here on.
test("the list keeps its shape with the worst names and counts", async () => {
  const end = harness.now();
  harness.addPerson({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Q" });
  harness.addPerson({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Maximiliane Alexandra von Hohenzollern-Sigmaringen-Wittelsbach" });
  harness.addChat({ members: [{ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Q" }], count: 4, end });
  harness.addChat({
    members: [{ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Maximiliane Alexandra von Hohenzollern-Sigmaringen-Wittelsbach" }],
    count: 130,
    unread: 120,
    end,
    spacing: 0.1,
  });
  harness.addChat({ members: [nora], name: "projektabstimmung.lieferanten.werkstatt-nord@example.org", count: 3, end });
  harness.addChat({ members: [tobias], name: "東京オフィス · 物流チーム 🚚📦", count: 3, end });
  harness.addChannel("🎉", "", true);
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    const { page, errors, close } = await load("/app/chat", width, height);
    try {
      await page.locator('[data-k2-part="Row"]', { hasText: "Hohenzollern" }).first().waitFor();
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
      // No row grows wider than its list.
      const overflow = await page.evaluate(
        () =>
          Array.from(document.querySelectorAll<HTMLElement>('[data-k2-part="Row"]')).filter((row) => row.scrollWidth > row.clientWidth + 1)
            .length,
      );
      expect(overflow).toBe(0);
      await shoot(page, `06-worst-light-${width}`);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }
}, 120_000);

// A chat's preview is what the reader sees of its last message: plain text, never Markdown's marks, also for a message
// that arrives live (the list computes it from the message as the server does).
test("a chat's preview shows a message's words without Markdown marks, also when it arrives live", async () => {
  const { page, errors, close } = await load("/app/chat", 1440, 900);
  try {
    const row = page.locator('[data-k2-part="Row"]', { hasText: "Lieferung KW 49" }).first();
    await row.waitFor();
    harness.receive(open, tobias, "Bitte **heute** prüfen: `A-12` und [die Liste](https://example.org/liste)");
    await row.getByText("Bitte heute prüfen: A-12 und die Liste", { exact: false }).waitFor();
    expect(await row.textContent()).not.toMatch(/\*\*|`|\]\(/);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

// Every unbounded list is virtual: the chats are a `VirtualList` of two-line rows, so the page draws only the rows in
// sight, and the list's end loads the next page by itself (the server sends 50 at a time).
test("the chat list draws only the rows in sight and loads the next page at its end", async () => {
  const end = harness.now();
  for (let index = 0; index < 120; index++)
    harness.addChat({
      members: [nora],
      name: `Bulk ${String(index).padStart(3, "0")}`,
      count: 1,
      end: new Date(end.getTime() - (200 + index) * 60_000),
    });
  const { page, errors, close } = await load("/app/chat", 1440, 900);
  try {
    const list = page.locator('[data-k2-part="VirtualList"]');
    await list.waitFor();
    const drawn = () => page.locator('[data-k2-part="VirtualList"] [data-k2-part="Row"]').count();
    expect(await drawn()).toBeLessThan(40);
    // Scroll to the end until the oldest chat arrives: the next pages load at the end, without a button.
    const oldest = page.locator('[data-k2-part="Row"]', { hasText: "Bulk 119" });
    for (let round = 0; round < 20 && (await oldest.count()) === 0; round++) {
      await list.evaluate((element) => {
        let scroller = element.parentElement;
        while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
        scroller?.scrollTo({ top: scroller.scrollHeight });
      });
      await settled(page);
    }
    await oldest.waitFor();
    expect(await drawn()).toBeLessThan(40);
    // every row keeps the list's 52 px (and its line): a long preview never makes it taller
    const heights = await page
      .locator('[data-k2-part="VirtualList"] > .k2-virtual-item:not([data-group])')
      .evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().height)));
    expect(new Set(heights)).toEqual(new Set([53]));
    // rows part with a subtle line from their text on (mockup v7), the last one with none
    const lines = await page.locator('[data-k2-part="VirtualList"] > .k2-virtual-item:not([data-group])').evaluateAll((items) =>
      items.map((item) => {
        const row = item.querySelector<HTMLElement>(".k2-row")!;
        const line = getComputedStyle(row, "::after");
        return {
          last: item.hasAttribute("data-last"),
          row: getComputedStyle(row).borderBottomWidth,
          line: line.content === "none" || line.display === "none" ? "none" : line.borderBottomWidth,
        };
      }),
    );
    expect(lines.filter((entry) => !entry.last).every((entry) => entry.row === "0px" && entry.line === "1px")).toBe(true);
    expect(lines.filter((entry) => entry.last).every((entry) => entry.line === "none")).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 120_000);

// Last in this file: it starts from an empty harness. A list without chats still has the discussions about places to
// read, so it keeps its end until they answered; "No chats yet" shows only when every source is read to its end. When the
// discussions fail, the list's end says so and loads them again only when asked.
test("a list without chats keeps its end until the discussions answered, says when they failed and loads them only on retry", async () => {
  harness.reset();
  const place = harness.addChat({ members: [nora, tobias], name: "Lager Süd", count: 1, end: harness.now() });
  harness.setSystem(place, { type: "spaces.space", id: "Space-Lager-Sued" });
  harness.failSystemChats(1);
  const { page, errors, close } = await load("/app/chat", 1440, 900);
  try {
    const list = page.locator('[data-k2-part="VirtualList"]');
    const retry = list.locator('.k2-virtual-end [data-k2-part="Failed"] button');
    await retry.waitFor();
    const asked = () => harness.systemRequests.filter((request) => request.path === "/api/chat/system-chats").length;
    expect(asked()).toBe(1);
    expect(await page.getByText("No chats yet", { exact: true }).count()).toBe(0);
    // nothing loads by itself while the failure stands
    for (let frame = 0; frame < 3; frame++) await settled(page);
    expect(asked()).toBe(1);
    await retry.click();
    await list.locator('[data-k2-part="Row"]', { hasText: "Lager Süd" }).waitFor();
    expect(asked()).toBe(2);
    await list.locator('[data-k2-part="Failed"]').waitFor({ state: "detached" });
    expect(await page.getByText("No chats yet", { exact: true }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

/** Scrolls the chat list to its end, as far as it reaches now. */
const toListEnd = (page: Page) =>
  page.locator('[data-k2-part="VirtualList"]').evaluate((element) => {
    let scroller = element.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    scroller?.scrollTo({ top: scroller.scrollHeight });
  });

// The retry at the list's end asks again what failed: with more pages of chats still to come, a failure of the
// discussions is retried as such, not answered with the chats' next page while the failure stays.
test("the list's retry asks the discussions again when they failed, also while more chats are to come", async () => {
  harness.reset();
  const end = harness.now();
  for (let index = 0; index < 60; index++)
    harness.addChat({
      members: [nora],
      name: `Bulk ${String(index).padStart(2, "0")}`,
      count: 1,
      end: new Date(end.getTime() - (10 + index) * 60_000),
    });
  const place = harness.addChat({ members: [nora, tobias], name: "Lager Süd", count: 1, end });
  harness.setSystem(place, { type: "spaces.space", id: "Space-Lager-Sued" });
  harness.failSystemChats(1);
  const { page, errors, close } = await load("/app/chat", 1440, 900);
  try {
    const list = page.locator('[data-k2-part="VirtualList"]');
    const asked = () => harness.systemRequests.filter((request) => request.path === "/api/chat/system-chats").length;
    const retry = list.locator('.k2-virtual-end [data-k2-part="Failed"] button');
    await toListEnd(page);
    await retry.waitFor();
    expect(asked()).toBe(1);
    await retry.click();
    // the discussions come, and with the failure gone the chats' next page comes too, before them: the end holds both
    const discussion = list.locator('[data-k2-part="Row"]', { hasText: "Lager Süd" });
    const lastChat = list.getByText("Bulk 59", { exact: true });
    for (let round = 0; round < 20; round++) {
      // the list's height reads after the retry's rows are in
      await settled(page);
      await toListEnd(page);
      await settled(page);
      if ((await discussion.count()) > 0 && (await lastChat.count()) > 0) break;
    }
    await discussion.waitFor({ state: "attached" });
    await lastChat.waitFor({ state: "attached" });
    expect(asked()).toBe(2);
    await list.locator('[data-k2-part="Failed"]').waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

// The discussions load in the browser: until they answered, the list says nothing about being empty, and then it does.
test("a list without chats says there are none only once the discussions answered without any", async () => {
  harness.reset();
  const { page, errors, close } = await load("/app/chat", 1440, 900);
  try {
    const asked = () => harness.systemRequests.filter((request) => request.path === "/api/chat/system-chats").length;
    const none = page.locator('[data-k2-part="Empty"]:has(> .k2-ill[data-name="welcome"])');
    await none.getByRole("heading", { name: "No chats yet", level: 2, exact: true }).waitFor();
    expect(Math.abs(await offMiddle(none))).toBeLessThanOrEqual(8);
    expect(asked()).toBe(1);
    expect(await page.locator('[data-k2-part="Loading"]').count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);
