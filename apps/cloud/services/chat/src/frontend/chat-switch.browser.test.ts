import { afterAll, beforeAll, expect, test } from "bun:test";
import { visibleCount } from "@k2b/ui/v2/testing";
import type { Browser, BrowserContextOptions, Page, Route } from "playwright";
import { browserName, hoverInPlace, launchBrowser, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { chatMessages } from "../messages";
import { nora, pinPageClock, startChatHarness, tobias } from "./ChatWorkspace.browser-fixture";
import { chatShellPage } from "./ChatWorkspace.shell-fixture";

// From one chat to the next in the full page inside Cloud's real shell: what shows before the server's answer, what the
// answer changes, where typed and sent words go, and how much work the browser does for one change.
let harness: Awaited<ReturnType<typeof startChatHarness>>;
let shell: Awaited<ReturnType<typeof chatShellPage>>;
let browser: Browser;

const propsFor = (path: string) => {
  const url = new URL(path, "https://chat.test");
  return harness.props({
    chat: /\/c\/([^/]+)/.exec(url.pathname)?.[1],
    thread: /\/t\/([^/]+)/.exec(url.pathname)?.[1],
    panel: url.searchParams.get("panel") === "info" ? "info" : undefined,
  });
};

beforeAll(async () => {
  shell = await chatShellPage((request) => propsFor(new URL(request.url).pathname), { ui: "v2" });
  harness = await startChatHarness({ renderPage: shell.render });
  browser = await launchBrowser({ serveShellCatalog: true });
}, 240_000);
afterAll(async () => {
  await browser?.close();
  harness?.stop();
  shell?.stop();
});

type Chat = { id: string; name: string };
const addChats = (count: number, options: { messages?: number; unread?: number } = {}): Chat[] => {
  const end = harness.now().getTime();
  return Array.from({ length: count }, (_, index) => {
    const name = `Team ${String.fromCharCode(65 + index)}`;
    const id = harness.addChat({
      members: [nora, tobias],
      name,
      count: options.messages ?? 14,
      unread: options.unread,
      end: new Date(end - index * 600_000),
    });
    return { id, name };
  });
};

const load = async (path: string, options: BrowserContextOptions = {}, locale: "en" | "de" = "en") => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light", ...options });
  await context.addInitScript(pinPageClock, harness.now().getTime());
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const errors = pageErrors(page);
  await page.goto(new URL(path, harness.url).href);
  const app = path.startsWith("/pwa/");
  await page.evaluate(
    async ({ props, app, locale }) => {
      document.getElementById("root")!.replaceChildren();
      await window.mountChat({ ...props, app }, locale, app ? undefined : "v2");
    },
    { props: propsFor(path), app, locale },
  );
  return { page, errors, close: () => context.close() };
};

const until = async (condition: () => boolean, what: string) => {
  const deadline = Date.now() + 8_000; // real clock: bounds the wait for the in-memory server
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Waited in vain for ${what}`); // real clock: bounds the wait
    await Bun.sleep(5);
  }
};

/** Holds the page's requests for chats until the test lets each one go, in any order. */
const holdAnswers = async (page: Page) => {
  const waiting: { chat: string; route: Route }[] = [];
  await page.route(/\/api\/chat\/conversations\/[^/]+\/snapshot/, (route) => {
    waiting.push({ chat: /conversations\/([^/]+)\//.exec(route.request().url())![1]!, route });
  });
  const take = async (chat: string) => {
    const index = () => waiting.findIndex((entry) => entry.chat === chat);
    await until(() => index() >= 0, `the request for ${chat}`);
    return waiting.splice(index(), 1)[0]!.route;
  };
  return {
    asked: (chat: string) => until(() => waiting.some((entry) => entry.chat === chat), `the request for ${chat}`),
    answer: async (chat: string) => (await take(chat)).continue(),
    fail: async (chat: string, status = 503) => (await take(chat)).fulfill({ status, json: { message: "down" } }),
    release: () => page.unrouteAll({ behavior: "ignoreErrors" }),
  };
};

const row = (page: Page, chat: Chat) => page.locator(`a[href$="/chat/c/${chat.id}"]`).first();
const feed = (page: Page) => page.locator(".chat-conversation .k2b-virtual-feed__viewport");
/**
 * Settled, with the pointer off every row: a click leaves it where it was, and a row that then comes to stand under it
 * would start its hover color while the page settles.
 */
const settledAway = async (page: Page) => {
  await page.mouse.move(0, 0);
  await settled(page);
};
const composer = (page: Page) => page.locator('.chat-conversation__composer textarea:not([aria-hidden="true"])');
const shown = (page: Page, chat: Chat) => page.locator(`.k2b-virtual-feed__item[data-key^="${chat.id}"]`).last().waitFor();
const open = async (page: Page, chat: Chat) => {
  await row(page, chat).click();
  await shown(page, chat);
  await page.waitForURL(`**/c/${chat.id}`);
};
/** The rows on screen with their places, as the person sees them. */
const places = (page: Page) =>
  feed(page).evaluate((viewport) => {
    const top = viewport.getBoundingClientRect().top;
    return [...viewport.querySelectorAll<HTMLElement>(".k2b-virtual-feed__item")]
      .map((item) => ({ key: item.dataset.key, top: Math.round(item.getBoundingClientRect().top - top) }))
      .filter((item) => item.top > -200 && item.top < viewport.clientHeight)
      .sort((a, b) => a.top - b.top);
  });

/** What the feed holds in each of the first three frames after the next click. */
const watchFrames = async (page: Page) => {
  await page.evaluate(() => {
    const frames: string[][] = [];
    Object.assign(window, { frames });
    addEventListener(
      "click",
      () => {
        const look = () => {
          frames.push(
            [...document.querySelectorAll<HTMLElement>(".chat-conversation .k2b-virtual-feed__item")].map((item) => item.dataset.key ?? ""),
          );
          if (frames.length < 3) requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      },
      { capture: true, once: true },
    );
  });
  return async () => {
    await page.waitForFunction(() => (window as unknown as { frames: string[][] }).frames.length === 3);
    return page.evaluate(() => (window as unknown as { frames: string[][] }).frames);
  };
};

test("back to a chat shows its last messages in the first frame, and the answer adds the news in place", async () => {
  harness.reset();
  const [a, b] = addChats(2) as [Chat, Chat];
  const { page, errors, close } = await load("/app/chat");
  await open(page, a);
  const before = await places(page);
  await open(page, b);
  const answers = await holdAnswers(page);
  const watched = await watchFrames(page);
  await row(page, a).click();
  const frames = await watched();
  expect(frames[0]!.length).toBeGreaterThan(5);
  for (const keys of frames) expect(keys.every((key) => key.startsWith(a.id))).toBe(true);
  // The rows stand where they stood, and the head names the chat; the address follows with the answer.
  await settledAway(page);
  expect(await places(page)).toEqual(before);
  expect(new URL(page.url()).pathname).toBe(`/app/chat/c/${b.id}`);
  await answers.answer(a.id);
  await page.waitForURL(`**/c/${a.id}`);
  await settledAway(page);
  expect(await places(page)).toEqual(before);
  await answers.release();
  // Written while the chat was closed: it comes with the answer, under the line for new messages.
  await open(page, b);
  harness.receive(a.id, nora, "Written while you were away");
  await row(page, a).click();
  await feed(page).getByText("Written while you were away").waitFor();
  expect(await feed(page).locator(".k2b-virtual-feed__marker").count()).toBe(1);
  expect(errors).toEqual([]);
  await close();
}, 60_000);

test("in the phone app a chat shows before the answer too: no view transition holds the click back", async () => {
  harness.reset();
  const [a, b] = addChats(2) as [Chat, Chat];
  const { page, errors, close } = await load("/pwa/chat");
  await open(page, a);
  await open(page, b);
  const answers = await holdAnswers(page);
  const watched = await watchFrames(page);
  await row(page, a).click();
  const [first] = await watched();
  expect(first!.length).toBeGreaterThan(5);
  expect(first!.every((key) => key.startsWith(a.id))).toBe(true);
  await answers.answer(a.id);
  await page.waitForURL(`**/c/${a.id}`);
  await answers.release();
  expect(errors).toEqual([]);
  await close();
}, 60_000);

test("nothing counts as read or new before the answer", async () => {
  harness.reset();
  const [a, b] = addChats(2) as [Chat, Chat];
  const { page, close } = await load("/app/chat");
  await page.bringToFront();
  await open(page, a);
  await open(page, b);
  harness.receive(a.id, nora, "One you have not seen");
  const unread = page.locator('[data-k2-part="Row"]').filter({ has: row(page, a) });
  // The news reaches the list on its own, so the row is read only once it is there.
  await unread.getByText("One you have not seen").waitFor();
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes(`/${a.id}/read`)) reads.push(request.url());
  });
  const answers = await holdAnswers(page);
  const label = await unread.innerText();
  await row(page, a).click();
  await shown(page, a);
  await page.evaluate(() => new Promise((done) => setTimeout(done, 1_200)));
  expect(reads).toEqual([]);
  expect(await unread.innerText()).toBe(label);
  expect(await feed(page).locator(".k2b-virtual-feed__marker").count()).toBe(0);
  await answers.answer(a.id);
  await feed(page).locator(".k2b-virtual-feed__marker").waitFor();
  await answers.release();
  await close();
}, 60_000);

/** The chats in the order in which the list shows them. */
const listed = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLAnchorElement>("a[href]")].flatMap((link) => /\/chat\/c\/([^/?]+)$/.exec(link.href)?.[1] ?? []),
  );
/** A press of the mouse or of a finger in its two halves. Only Chromium lets a test hold a finger down. */
const presser = async (page: Page, by: "mouse" | "finger") => {
  if (by === "mouse")
    return {
      down: async (x: number, y: number) => {
        await page.mouse.move(x, y);
        await page.mouse.down();
      },
      up: () => page.mouse.up(),
    };
  const touch = await page.context().newCDPSession(page);
  return {
    down: async (x: number, y: number) => {
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    },
    up: async () => {
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    },
  };
};

for (const [form, path] of [
  ["the page", "/app/chat"],
  ["the phone app", "/pwa/chat"],
] as const)
  for (const by of browserName === "chromium" ? (["mouse", "finger"] as const) : (["mouse"] as const))
    for (const news of ["the reader's own message goes out", "somebody starts a new chat"] as const)
      test(`a chat opens although the list sorts itself between press and release: ${form}, ${by}, ${news}`, async () => {
        harness.reset();
        const chats = addChats(5);
        const [a, , c] = chats as [Chat, Chat, Chat];
        const { page, errors, close } = await load(path, { hasTouch: by === "finger" });
        await open(page, c);
        const own = news === "the reader's own message goes out";
        const held = harness.holdSends();
        if (own) {
          // Enter makes a new line where the page has a touch screen.
          await composer(page).fill("on its way");
          await send(page).click();
          await sent(1);
        }
        const before = await listed(page);
        expect(before).toEqual(chats.map((chat) => chat.id));
        await settledAway(page);
        const box = (await row(page, a).boundingBox())!;
        const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
        const press = await presser(page, by);
        await press.down(x, y);
        // The news arrives while the row is down, and the page has had time to draw it.
        const arrived = page.waitForResponse((response) =>
          own
            ? response.request().method() === "POST" && response.url().endsWith("/messages")
            : /\/conversations\/[^/]+$/.test(response.url()),
        );
        let top = c.id;
        if (own) held.answer();
        else {
          top = harness.addChat({ members: [nora, tobias], name: "Team New", count: 1, end: harness.now() });
          harness.receive(top, nora, "Welcome");
        }
        await (await arrived).finished();
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        const during = await listed(page);
        await press.up();
        await page.waitForURL(`**/c/${a.id}`);
        await shown(page, a);
        expect(during).toEqual(before);
        // The press is over, so the list sorts itself.
        await page.waitForFunction((id) => document.querySelector<HTMLAnchorElement>('a[href*="/chat/c/"]')?.href.endsWith(id), top);
        expect(await listed(page)).toEqual([top, ...before.filter((id) => id !== top)]);
        expect(errors).toEqual([]);
        await close();
      }, 60_000);

// A row is a link, so the browser drags it. WebKit then sends no `pointerup`, `click` or `pointercancel`, only `dragend`.
test("the list goes on after a chat was dragged with the mouse and let go, though the mouse rests", async () => {
  harness.reset();
  const chats = addChats(5);
  const [, , c, d] = chats as [Chat, Chat, Chat, Chat];
  const { page, errors, close } = await load("/app/chat");
  await settledAway(page);
  const box = (await row(page, c).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.evaluate(() => {
    for (const type of ["dragstart", "dragend"])
      window.addEventListener(type, () => document.documentElement.setAttribute(`data-${type}`, ""));
  });
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, { steps: 6 });
  await page.mouse.up();
  await page.locator("html[data-dragstart][data-dragend]").waitFor();
  harness.receive(d.id, nora, "Written after the drag");
  const top = harness.addChat({ members: [nora, tobias], name: "Team New", count: 1, end: harness.now() });
  harness.receive(top, nora, "Welcome");
  await row(page, { id: top, name: "Team New" }).waitFor();
  await page
    .locator('[data-k2-part="Row"]')
    .filter({ has: row(page, d) })
    .getByText("Written after the drag")
    .waitFor();
  expect((await listed(page)).toSorted()).toEqual([top, ...chats.map((chat) => chat.id)].toSorted());
  expect(errors).toEqual([]);
  await close();
}, 60_000);

test("in the phone app a chat opens although the threads of the one before it unfold above it between press and release", async () => {
  harness.reset();
  const [a, b, c] = addChats(3) as [Chat, Chat, Chat];
  harness.addThread(a.id, { name: "Harvest", count: 3 });
  const { page, errors, close } = await load("/pwa/chat");
  // Its thread is newer than the other chats, so this chat is the first in the list.
  await open(page, c);
  const answers = await holdAnswers(page);
  await row(page, a).click();
  await answers.asked(a.id);
  await settled(page);
  const box = (await row(page, b).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await answers.answer(a.id);
  await page.waitForURL(`**/c/${a.id}`);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await answers.release();
  await page.mouse.up();
  await page.waitForURL(`**/c/${b.id}`);
  await shown(page, b);
  expect(errors).toEqual([]);
  await close();
}, 60_000);

test("words typed right after the click belong to the chat that shows, and a message sent before the answer arrives once", async () => {
  harness.reset();
  const [a, b] = addChats(2) as [Chat, Chat];
  const { page, errors, close } = await load("/app/chat");
  await open(page, a);
  await open(page, b);
  await composer(page).fill("for B");
  const answers = await holdAnswers(page);
  await row(page, a).click();
  await shown(page, a);
  expect(await composer(page).inputValue()).toBe("");
  await composer(page).click();
  await page.keyboard.type("sent before the answer");
  await page.keyboard.press("Enter");
  await feed(page).getByText("sent before the answer").waitFor();
  await page.keyboard.type("still typing");
  await answers.answer(a.id);
  await page.waitForURL(`**/c/${a.id}`);
  await page.keyboard.type(" on");
  expect(await composer(page).inputValue()).toBe("still typing on");
  expect(await feed(page).getByText("sent before the answer").count()).toBe(1);
  await answers.release();
  await open(page, b);
  expect(await composer(page).inputValue()).toBe("for B");
  expect(await feed(page).getByText("sent before the answer").count()).toBe(0);
  await open(page, a);
  await feed(page).getByText("sent before the answer").waitFor();
  expect(await feed(page).getByText("sent before the answer").count()).toBe(1);
  expect(await composer(page).inputValue()).toBe("still typing on");
  expect(errors).toEqual([]);
  await close();
}, 60_000);

/** A direct link whose own code is held back: the page from the server stands alone until `takeOver`. */
const direct = async (chat: Chat) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  await context.addInitScript(pinPageClock, harness.now().getTime());
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const errors = pageErrors(page);
  const code = Promise.withResolvers<void>();
  await page.route("**/harness.js", async (route) => {
    await code.promise;
    await route.continue();
  });
  const path = `/app/chat/c/${chat.id}`;
  await page.goto(new URL(path, harness.url).href, { waitUntil: "commit" });
  await shown(page, chat);
  const field = await composer(page).elementHandle();
  return {
    page,
    errors,
    takeOver: async () => {
      expect(await page.evaluate(() => "takeOver" in window)).toBe(false);
      code.resolve();
      await page.waitForFunction(() => "takeOver" in window);
      await page.evaluate((props) => window.takeOver(props), propsFor(path));
      // The browser draws the field anew, so what stands in it now was carried over.
      expect(await field!.evaluate((element) => element.isConnected)).toBe(false);
      await settled(page);
    },
    close: () => context.close(),
  };
};

test("words typed after a direct link stay when the page's own code takes over, and typing goes on", async () => {
  harness.reset();
  const [a] = addChats(2) as [Chat, Chat];
  const { page, errors, takeOver, close } = await direct(a);
  await composer(page).click();
  await page.keyboard.type("See you at");
  await takeOver();
  await page.keyboard.type(" noon");
  expect(await composer(page).inputValue()).toBe("See you at noon");
  expect(harness.posted).toEqual([]);
  expect(errors).toEqual([]);
  await close();
}, 60_000);

test("Enter after a direct link, before the page's own code takes over, loses nothing: the words wait in their chat and go out once", async () => {
  harness.reset();
  const [a, b] = addChats(2) as [Chat, Chat];
  const { page, errors, takeOver, close } = await direct(a);
  await composer(page).click();
  await page.keyboard.type("See you at noon");
  await page.keyboard.press("Enter");
  await takeOver();
  // Nobody can tell whether the person wanted a new line, so nothing is sent for them.
  expect((await composer(page).inputValue()).trim()).toBe("See you at noon");
  expect(harness.posted).toEqual([]);
  await open(page, b);
  expect(await composer(page).inputValue()).toBe("");
  await open(page, a);
  expect((await composer(page).inputValue()).trim()).toBe("See you at noon");
  await composer(page).click();
  await page.keyboard.press("Enter");
  await feed(page).getByText("See you at noon").waitFor();
  expect(await composer(page).inputValue()).toBe("");
  await settled(page);
  expect(harness.posted.map(({ chat, body }) => ({ chat, body: body.trim() }))).toEqual([{ chat: a.id, body: "See you at noon" }]);
  expect(await feed(page).getByText("See you at noon").count()).toBe(1);
  expect(errors).toEqual([]);
  await close();
}, 60_000);

test("a reader who scrolled up before the answer keeps their place", async () => {
  harness.reset();
  const [a, b] = addChats(2, { messages: 40 }) as [Chat, Chat];
  const { page, close } = await load("/app/chat");
  await open(page, a);
  await open(page, b);
  for (let index = 0; index < 12; index++) harness.receive(a.id, tobias, `News ${index + 1}`);
  const answers = await holdAnswers(page);
  await row(page, a).click();
  await shown(page, a);
  await feed(page).hover();
  await page.mouse.wheel(0, -500);
  await page.evaluate(() => new Promise((done) => setTimeout(done, 500)));
  await settledAway(page);
  const before = await places(page);
  await answers.answer(a.id);
  await page.waitForURL(`**/c/${a.id}`);
  await page.evaluate(() => new Promise((done) => setTimeout(done, 300)));
  await settledAway(page);
  const after = new Map((await places(page)).map((item) => [item.key, item.top]));
  for (const item of before) expect(after.get(item.key)).toBe(item.top);
  await answers.release();
  await close();
}, 60_000);

/** Puts a file into the field, as a paste does. */
const paste = (page: Page, name: string) =>
  composer(page).evaluate((field, name) => {
    const data = new DataTransfer();
    data.items.add(new File(["notes"], name, { type: "text/plain" }));
    field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, name);
/** Attaches a file and waits until it is stored. */
const attach = async (page: Page, name: string) => {
  await paste(page, name);
  await chip(page, name).waitFor();
  await page.locator(".chat-conversation__composer .animate-spin").waitFor({ state: "detached" });
};
/** Shares a Cloud element through the add menu. */
const share = async (page: Page, title: string) => {
  await page.getByRole("button", { name: "Add to chat", exact: true }).click();
  await page.getByRole("menuitem", { name: "Share a Cloud element" }).click();
  await page.locator('input[role="combobox"]').fill(title);
  await page.getByRole("option", { name: new RegExp(title) }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Add", exact: true }).click();
  await chip(page, title).waitFor();
};
const chip = (page: Page, name: string) => page.locator(".chat-conversation__composer").getByText(name);
const send = (page: Page) => page.locator(".chat-conversation__composer").getByRole("button", { name: "Send message" });
/** Sends with Enter: a notice of a failed request lies over Send for some seconds. */
const say = async (page: Page, words: string) => {
  await composer(page).fill(words);
  await composer(page).press("Enter");
};
const sent = async (count: number) => {
  await until(() => harness.posted.length >= count, `message ${count}`);
  return harness.posted;
};

test("while a chat that nobody knows yet opens, the one on screen takes nothing, also when it waits for an answer itself", async () => {
  harness.reset();
  const [a, b, c] = addChats(3) as [Chat, Chat, Chat];
  const { page, errors, close } = await load("/app/chat");
  await open(page, a);
  await open(page, b);
  const answers = await holdAnswers(page);
  await row(page, a).click();
  await shown(page, a);
  await composer(page).fill("for A");
  await row(page, c).click();
  // Team A is still on screen, but Team C opens: whatever the person types now is not meant for A.
  await shown(page, a);
  expect(await composer(page).isDisabled()).toBe(true);
  expect(await send(page).isDisabled()).toBe(true);
  await paste(page, "for-c.txt");
  // A's own answer comes too late and changes nothing.
  await answers.answer(a.id);
  await settledAway(page);
  expect(await composer(page).isDisabled()).toBe(true);
  await answers.answer(c.id);
  await page.waitForURL(`**/c/${c.id}`);
  await shown(page, c);
  expect(await composer(page).inputValue()).toBe("");
  expect(await visibleCount(chip(page, "for-c.txt"))).toBe(0);
  await say(page, "said in C");
  await sent(1);
  await answers.release();
  await open(page, a);
  expect(await composer(page).inputValue()).toBe("for A");
  expect(harness.posted.map(({ chat, body }) => ({ chat, body }))).toEqual([{ chat: c.id, body: "said in C" }]);
  expect(errors).toEqual([]);
  await close();
}, 60_000);

for (const way of ["a click that fails", "a second click, back before the answer,"] as const)
  test(`${way} leaves the person where they were: their place, their files and what they marked unread`, async () => {
    harness.reset();
    const [a, b] = addChats(2, { messages: 60 }) as [Chat, Chat];
    const { page, close } = await load("/app/chat");
    await page.bringToFront();
    await open(page, a);
    await open(page, b);
    await attach(page, "notes.txt");
    await feed(page).hover();
    await page.mouse.wheel(0, -900);
    await page.waitForFunction(() => document.querySelector(".chat-conversation .k2b-virtual-feed__end"));
    await page.evaluate(() => new Promise((done) => setTimeout(done, 400)));
    await settledAway(page);
    // Which rows are on screen depends on the browser, and a person's own message has no "Mark unread from here".
    const own = await feed(page)
      .locator(".k2b-virtual-feed__item:has(.k2b-message-row[data-own])")
      .evaluateAll((items) => items.map((item) => (item as HTMLElement).dataset.key));
    const others = (await places(page)).filter((item) => item.top > 100 && !own.includes(item.key));
    const target = page.locator(`.k2b-virtual-feed__item[data-key="${others[1]!.key}"]`);
    await hoverInPlace(target.locator(".k2b-message-row__bubble"));
    await target.getByRole("button", { name: "Message actions", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Mark unread from here/ }).click();
    const marker = feed(page).locator(".k2b-virtual-feed__marker");
    await marker.waitFor();
    const reads: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith(`/${b.id}/read`)) reads.push(request.url());
    });
    await settledAway(page);
    const before = await places(page);
    const answers = await holdAnswers(page);
    await row(page, a).click();
    await shown(page, a);
    expect(await visibleCount(chip(page, "notes.txt"))).toBe(0);
    if (way === "a click that fails") await answers.fail(a.id);
    else {
      await row(page, b).click();
      await shown(page, b);
      await answers.answer(a.id);
    }
    await shown(page, b);
    await settledAway(page);
    expect(await places(page)).toEqual(before);
    expect(await marker.count()).toBe(1);
    expect(await composer(page).isDisabled()).toBe(false);
    // Longer than the page waits before it reports what the person has read.
    await page.evaluate(() => new Promise((done) => setTimeout(done, 1_200)));
    expect(reads).toEqual([]);
    expect(await places(page)).toEqual(before);
    expect(harness.discarded).toEqual([]);
    await say(page, "with the files");
    expect((await sent(1))[0]).toMatchObject({ chat: b.id, attachments: ["A00001"] });
    await answers.release();
    await close();
  }, 60_000);

test("a file attached before the answer stays with its chat, whether the answer comes or the request fails", async () => {
  harness.reset();
  const [a, b] = addChats(2) as [Chat, Chat];
  const { page, close } = await load("/app/chat");
  await open(page, a);
  await open(page, b);
  const answers = await holdAnswers(page);
  await row(page, a).click();
  await shown(page, a);
  await attach(page, "first.txt");
  await answers.fail(a.id);
  await shown(page, b);
  expect(await visibleCount(chip(page, "first.txt"))).toBe(0);
  await row(page, a).click();
  await shown(page, a);
  await chip(page, "first.txt").waitFor();
  await attach(page, "second.txt");
  await answers.answer(a.id);
  await page.waitForURL(`**/c/${a.id}`);
  await settledAway(page);
  await chip(page, "first.txt").waitFor();
  await chip(page, "second.txt").waitFor();
  expect(harness.discarded).toEqual([]);
  await say(page, "with the files");
  expect((await sent(1))[0]).toMatchObject({ chat: a.id, attachments: ["A00001", "A00002"] });
  await answers.release();
  // Left for good, a chat lets go of its files as before.
  await attach(page, "third.txt");
  await open(page, b);
  await open(page, a);
  expect(await visibleCount(chip(page, "third.txt"))).toBe(0);
  await close();
}, 60_000);

const chooseThread = async (page: Page, from: string, to: string) => {
  await page.locator('[data-k2-part="Pane"][data-detail] [data-slot="head"]').getByRole("button", { name: from, exact: true }).click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^${to}`) }).click();
};

test("a thread that fails leads back to the place and the files in the chat it belongs to", async () => {
  harness.reset();
  const [a] = addChats(1, { messages: 60 }) as [Chat];
  const thread = harness.addThread(a.id, { name: "Harvest", count: 3 });
  const { page, close } = await load("/app/chat");
  await row(page, a).click();
  await shown(page, a);
  await chooseThread(page, "All threads", "Harvest");
  await page.waitForURL(`**/t/${thread}`);
  await chooseThread(page, "Harvest", "All threads");
  await page.waitForURL(`**/c/${a.id}`);
  await attach(page, "notes.txt");
  await feed(page).hover();
  await page.mouse.wheel(0, -900);
  await page.locator(".chat-conversation .k2b-virtual-feed__end").waitFor();
  await page.evaluate(() => new Promise((done) => setTimeout(done, 400)));
  await settledAway(page);
  const before = await places(page);
  const answers = await holdAnswers(page);
  await chooseThread(page, "All threads", "Harvest");
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll(".chat-conversation .k2b-virtual-feed__item")].filter((item) => item.checkVisibility()).length === 3,
  );
  expect(await visibleCount(chip(page, "notes.txt"))).toBe(0);
  await answers.fail(a.id);
  await chip(page, "notes.txt").waitFor();
  await settledAway(page);
  expect(await places(page)).toEqual(before);
  expect(harness.discarded).toEqual([]);
  await answers.release();
  await close();
}, 60_000);

test("what is attached stays while others write, react, join and share in the chat, and goes with another thread", async () => {
  harness.reset();
  const [a] = addChats(1) as [Chat];
  const thread = harness.addThread(a.id, { name: "Harvest", count: 3 });
  harness.addElement({ id: "inventory", title: "Inventory hall 3" });
  const dana = { id: "cccccccc-cccc-4ccc-8ccc-000000000001", name: "Dana Example" };
  harness.addPerson(dana);
  const { page, close } = await load("/app/chat");
  await row(page, a).click();
  await shown(page, a);
  await attach(page, "notes.txt");
  await share(page, "Inventory hall 3");
  const stays = async () => {
    await settledAway(page);
    expect(await visibleCount(chip(page, "notes.txt"))).toBe(1);
    expect(await visibleCount(chip(page, "Inventory hall 3"))).toBe(1);
    expect(harness.discarded).toEqual([]);
  };
  harness.receive(a.id, nora, "Somebody else writes");
  await feed(page).getByText("Somebody else writes").waitFor();
  await stays();
  const last = (await feed(page).locator(".k2b-virtual-feed__item").last().getAttribute("data-key"))!;
  harness.react(a.id, last, tobias.id, "👍", true);
  await feed(page).locator(`[data-key="${last}"]`).getByText("👍").first().waitFor();
  await stays();
  await page.evaluate(
    async ({ chat, person }) => {
      const response = await fetch(`/api/chat/conversations/${chat}/members`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ members: [{ type: "user", userId: person }] }),
      });
      if (!response.ok) throw new Error(await response.text());
    },
    { chat: a.id, person: dana.id },
  );
  await feed(page).getByText(dana.name).first().waitFor();
  await stays();
  harness.receiveShared(a.id, nora, "Look at this", [{ type: "spaces.task", id: "inventory" }]);
  await feed(page).getByText("Look at this").waitFor();
  await stays();
  // Files picked for one thread are not sent to another.
  await chooseThread(page, "All threads", "Harvest");
  await page.waitForURL(`**/t/${thread}`);
  await settledAway(page);
  expect(await visibleCount(chip(page, "notes.txt"))).toBe(0);
  expect(harness.discarded).toEqual(["A00001"]);
  await close();
}, 60_000);

test("back in a chat with many unread, Jump to latest shows no number until something new arrives below", async () => {
  harness.reset();
  const [a, b] = addChats(2, { messages: 60 }) as [Chat, Chat];
  const { page, close } = await load("/app/chat");
  await open(page, a);
  await open(page, b);
  for (let index = 0; index < 70; index++) harness.receive(a.id, tobias, `News ${index + 1}`);
  const answers = await holdAnswers(page);
  await row(page, a).click();
  await shown(page, a);
  await answers.answer(a.id);
  await page.waitForURL(`**/c/${a.id}`);
  await feed(page).locator(".k2b-virtual-feed__marker").waitFor();
  const jump = page.locator(".chat-conversation .k2b-virtual-feed__end");
  const number = jump.locator(".k2b-virtual-feed__count");
  await jump.waitFor();
  // Down through the news until all of them are loaded, but not to the end.
  while ((await visibleCount(feed(page).locator(".k2b-virtual-feed__item").getByText("News 70", { exact: true }))) === 0) {
    expect(await number.count()).toBe(0);
    await feed(page).hover();
    await page.mouse.wheel(0, 400);
    await settledAway(page);
  }
  await feed(page).hover();
  await page.mouse.wheel(0, -1_500);
  await page.evaluate(() => new Promise((done) => setTimeout(done, 400)));
  await settledAway(page);
  expect(await jump.count()).toBe(1);
  expect(await number.count()).toBe(0);
  harness.receive(a.id, nora, "Written just now");
  await number.waitFor();
  expect(await number.innerText()).toBe("1");
  await jump.click();
  await feed(page).getByText("Written just now").waitFor();
  await answers.release();
  await close();
}, 60_000);

/** Holds the requests for a chat's newest messages, which a send further up in the history waits for. */
const holdNewest = async (page: Page, chat: Chat) => {
  const waiting: Route[] = [];
  const newest = (url: URL) =>
    url.pathname === `/api/chat/conversations/${chat.id}/messages` && !url.searchParams.has("before") && !url.searchParams.has("after");
  await page.route(newest, (route) => (route.request().method() === "GET" ? void waiting.push(route) : route.fallback()));
  const asked = (count = 1) => until(() => waiting.length >= count, "the newest messages to be asked for");
  const take = async () => {
    await asked();
    return waiting.shift()!;
  };
  return {
    asked,
    answer: async () => (await take()).continue(),
    fail: async () => (await take()).fulfill({ status: 503, json: { message: "down" } }),
    release: () => page.unroute(newest),
  };
};
const notices = (page: Page) => page.locator("[data-k2b-toast-container] .k2b-toast");
/** Waits for the one notice about a message that failed while its reader was elsewhere, and reads its text. */
const notSent = async (page: Page) => {
  await notices(page).locator(".k2b-toast__description").waitFor();
  expect(await visibleCount(notices(page))).toBe(1);
  return [await notices(page).locator(".k2b-toast__title").innerText(), await notices(page).locator(".k2b-toast__description").innerText()];
};

for (const way of [
  "it goes out",
  "it fails",
  "it fails after the thread was answered",
  "it fails, and the person is back before the thread was answered",
] as const)
  test(`a message on its way stays with its thread while its reader chooses another one: ${way}`, async () => {
    harness.reset();
    const [a, b] = addChats(2, { messages: 30 }) as [Chat, Chat];
    const thread = harness.addThread(a.id, { name: "Harvest", count: 3 });
    const { page, errors, close } = await load("/app/chat");
    await open(page, a);
    await chooseThread(page, "All threads", "Harvest");
    await page.waitForURL(`**/t/${thread}`);
    await open(page, b);
    for (let index = 0; index < 60; index++) harness.receive(a.id, tobias, `News ${index + 1}`);
    await page
      .locator('[data-k2-part="Row"]')
      .filter({ has: row(page, a) })
      .getByText("News 60")
      .waitFor();
    // The chat opens at the first of the news. The feed gets no more of them on its own, so the newest messages are not
    // there yet when the answer goes out.
    await page.route(
      (url) => url.pathname === `/api/chat/conversations/${a.id}/messages` && url.searchParams.has("after"),
      () => {},
    );
    await open(page, a);
    const answered = feed(page)
      .locator(".k2b-virtual-feed__item")
      .filter({ has: page.getByText("News 2", { exact: true }) });
    await answered.waitFor();
    const replyTo = (await answered.getAttribute("data-key"))!;
    await answered.press("r");
    await attach(page, "notes.txt");
    await composer(page).click();
    await page.keyboard.type("Hi @no");
    await page.getByRole("listbox", { name: "People" }).getByRole("option", { name: /Nora/ }).waitFor();
    await page.keyboard.press("Enter");
    await page.keyboard.type("yes, on Thursday");
    const answers = await holdAnswers(page);
    const newest = await holdNewest(page, a);
    await page.keyboard.press("Enter");
    await newest.asked();
    await chooseThread(page, "All threads", "Harvest");
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".chat-conversation .k2b-virtual-feed__item")].filter((item) => item.checkVisibility()).length === 3,
    );
    await composer(page).fill("for Harvest");
    const message = {
      chat: a.id,
      body: `Hi @${nora.name} yes, on Thursday`,
      replyTo,
      attachments: ["A00001"],
      mentions: [{ start: 3, end: 4 + nora.name.length, principal: { type: "user", id: nora.id } }],
    };
    if (way === "it goes out") {
      await newest.answer();
      expect((await sent(1))[0]).toMatchObject(message);
      await answers.answer(a.id);
      await page.waitForURL(`**/t/${thread}`);
      expect(await composer(page).inputValue()).toBe("for Harvest");
    } else {
      if (way === "it fails after the thread was answered") {
        await answers.answer(a.id);
        await page.waitForURL(`**/t/${thread}`);
      }
      await newest.fail();
      expect(await notSent(page)).toEqual(["Not sent", "Your message waits in “All threads”."]);
      expect(await composer(page).inputValue()).toBe("for Harvest");
      expect(await visibleCount(chip(page, "notes.txt"))).toBe(0);
      expect(await visibleCount(chip(page, "News 2"))).toBe(0);
      if (way === "it fails") {
        await answers.answer(a.id);
        await page.waitForURL(`**/t/${thread}`);
      }
      await chooseThread(page, "Harvest", "All threads");
      if (way !== "it fails, and the person is back before the thread was answered") await answers.answer(a.id);
      await chip(page, "notes.txt").waitFor();
      await chip(page, "News 2").waitFor();
      expect(await composer(page).inputValue()).toBe(message.body);
      expect(harness.discarded).toEqual([]);
      expect(harness.posted).toEqual([]);
      await newest.release();
      await composer(page).press("Enter");
      expect((await sent(1))[0]).toMatchObject(message);
      expect(await composer(page).inputValue()).toBe("");
    }
    await page.unrouteAll({ behavior: "ignoreErrors" });
    expect(harness.posted.length).toBe(1);
    expect(harness.discarded).toEqual([]);
    // When the field grows further up in a long chat, the feed drops a row while it measures; WebKit reports that.
    expect(errors.filter((error) => !(browserName === "webkit" && error.includes("ResizeObserver loop")))).toEqual([]);
    await close();
  }, 60_000);

test("on a phone, a message that fails after its reader went back to the threads waits in its own thread", async () => {
  harness.reset();
  const [a] = addChats(1) as [Chat];
  const thread = harness.addThread(a.id, { name: "Harvest", count: 120, unread: 100 });
  const { page, close } = await load(`/app/chat/c/${a.id}/t/${thread}`, { viewport: { width: 390, height: 844 } });
  await shown(page, a);
  await attach(page, "notes.txt");
  const newest = await holdNewest(page, a);
  await say(page, "for Harvest only");
  await newest.asked();
  await page.getByRole("link", { name: "Back to the threads" }).click();
  await page.waitForURL(`**/c/${a.id}/threads`);
  await newest.fail();
  expect(await notSent(page)).toEqual(["Not sent", "Your message waits in “Harvest”."]);
  await newest.release();
  await page.locator(`a[href$="/chat/c/${a.id}"]:visible`).first().click();
  await page.waitForURL((url) => url.pathname === `/app/chat/c/${a.id}`);
  expect(await composer(page).inputValue()).toBe("");
  await page.getByRole("link", { name: "Back to the threads" }).click();
  await page.locator(`a[href$="/t/${thread}"]:visible`).first().click();
  await page.waitForURL(`**/t/${thread}`);
  await chip(page, "notes.txt").waitFor();
  expect(await composer(page).inputValue()).toBe("for Harvest only");
  expect(harness.discarded).toEqual([]);
  await close();
}, 60_000);

const sizes = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
for (const viewport of sizes)
  test(`a message that fails when its reader is back in its thread shows in the field without a notice, ${viewport.width} px`, async () => {
    harness.reset();
    const [a] = addChats(1) as [Chat];
    const thread = harness.addThread(a.id, { name: "Harvest", count: 120, unread: 100 });
    const { page, close } = await load(`/app/chat/c/${a.id}/t/${thread}`, { viewport });
    await shown(page, a);
    const away = async () => {
      if (viewport.width > 390) {
        await chooseThread(page, "Harvest", "All threads");
        await page.waitForURL(`**/c/${a.id}`);
      } else {
        await page.getByRole("link", { name: "Back to the threads" }).click();
        await composer(page).waitFor({ state: "hidden" });
      }
    };
    const back = async () => {
      if (viewport.width > 390) await chooseThread(page, "All threads", "Harvest");
      else await page.locator(`a[href$="/t/${thread}"]:visible`).first().click();
      await page.waitForURL(`**/t/${thread}`);
      await shown(page, a);
    };
    await attach(page, "plan.txt");
    const newest = await holdNewest(page, a);
    await composer(page).press("Enter");
    await newest.asked();
    await away();
    await back();
    expect(await visibleCount(chip(page, "plan.txt"))).toBe(0);
    await newest.fail();
    await stands(page, { files: ["plan.txt"] });
    await settledAway(page);
    expect(await visibleCount(notices(page))).toBe(0);
    // Gone again before it fails: nothing on the screen shows the message, so the notice comes.
    await say(page, "for Harvest only");
    await newest.asked();
    await away();
    await back();
    await away();
    await newest.fail();
    expect(await notSent(page)).toEqual(["Not sent", "Your message waits in “Harvest”."]);
    await back();
    await stands(page, { words: "for Harvest only", files: ["plan.txt"] });
    await close();
  }, 60_000);

for (const viewport of sizes)
  test(`the notice names the discussion of a Cloud element in full, although the list no longer holds it, ${viewport.width} px`, async () => {
    harness.reset();
    const [a] = addChats(1) as [Chat];
    harness.setSystem(a.id, { type: "spaces.space", id: "Space1" });
    const name = "Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichen für den Festumzug am 24. Oktober";
    const end = harness.now().getTime();
    const thread = harness.addThread(a.id, { name, count: 120, unread: 100, end: new Date(end - 3_600_000) });
    for (let index = 0; index < 5; index++) harness.addThread(a.id, { name: `Aufgabe ${index + 1}`, count: 1, end: new Date(end) });
    const { page, close } = await load(`/app/chat/c/${a.id}/t/${thread}`, { viewport }, "de");
    await shown(page, a);
    const newest = await holdNewest(page, a);
    await say(page, "Ich bringe sie mit");
    await newest.asked();
    await page.locator('a[href$="/t/general"]:visible').first().click();
    await page.waitForURL("**/t/general");
    await newest.fail();
    expect(await notSent(page)).toEqual(["Nicht gesendet", `Deine Nachricht wartet in „${name}“.`]);
    const text = notices(page).locator(".k2b-toast__description");
    expect(
      await text.evaluate((element) => [element.scrollWidth - element.clientWidth, element.scrollHeight - element.clientHeight]),
    ).toEqual([0, 0]);
    await close();
  }, 60_000);

const field = (page: Page, words: string) =>
  page.waitForFunction(
    (words) =>
      document.querySelector<HTMLTextAreaElement>('.chat-conversation__composer textarea:not([aria-hidden="true"])')?.value === words,
    words,
  );
/** What a message can consist of. Only a reply is not among them: Chat does not send one, see the last test of this table. */
const contents: Record<string, { words?: string; mention?: true; files?: string[]; element?: string; reply?: true }> = {
  "only words": { words: "Here is the plan" },
  "only one file": { files: ["plan.txt"] },
  "two files": { files: ["plan.txt", "list.txt"] },
  "only a Cloud element": { element: "Inventory hall 3" },
  "a file and a reply": { files: ["plan.txt"], reply: true },
  "words, a file and a reply": { words: `Hi @${nora.name} please look`, mention: true, files: ["plan.txt"], reply: true },
};
type Content = (typeof contents)[string];
const answeredText = "Harvest: update 22";
const chipsOf = (content: Content) => [
  ...(content.files ?? []),
  ...(content.element ? [content.element] : []),
  ...(content.reply ? [answeredText] : []),
];
/** Prepares the message in the open thread and says which message it answers. */
const prepare = async (page: Page, content: Content) => {
  let replyTo: string | null = null;
  if (content.reply) {
    const answered = feed(page)
      .locator(".k2b-virtual-feed__item")
      .filter({ has: page.getByText(answeredText, { exact: true }) });
    await answered.waitFor();
    replyTo = await answered.getAttribute("data-key");
    await answered.press("r");
  }
  for (const file of content.files ?? []) await attach(page, file);
  if (content.element) await share(page, content.element);
  if (content.mention) {
    await composer(page).click();
    await page.keyboard.type("Hi @no");
    await page.getByRole("listbox", { name: "People" }).getByRole("option", { name: /Nora/ }).waitFor();
    await page.keyboard.press("Enter");
    await page.keyboard.type("please look");
    await field(page, content.words!);
  } else if (content.words) await composer(page).fill(content.words);
  return replyTo;
};
/** The whole content stands in the field, and nothing of it was deleted. */
const stands = async (page: Page, content: Content) => {
  for (const name of chipsOf(content)) await chip(page, name).waitFor();
  await field(page, content.words ?? "");
  expect(harness.discarded).toEqual([]);
};
const removeFile = async (page: Page, name: string) => {
  const remove = page.locator(".chat-conversation__composer").getByRole("button", { name: `Remove ${name}` });
  await remove.click();
  await remove.waitFor({ state: "detached" });
};
const thread = (page: Page, id: string) => page.locator(`a[href$="/t/${id}"]:visible`).first();
const waits = (page: Page) => notices(page).getByText(/Your message waits/);
const closeNotice = async (page: Page) => {
  await notices(page).getByRole("button").first().click();
  await notices(page).waitFor({ state: "detached" });
};

const moments = ["before", "during", "after"] as const;
const ways = ["another thread", "another chat", "the list on a phone"] as const;
for (const moment of moments)
  for (const way of ways)
    test(`a message that fails ${moment} its reader goes to ${way} waits as a whole, whatever it consists of, and the notice is true`, async () => {
      harness.reset();
      harness.addElement({ id: "inventory", title: "Inventory hall 3" });
      const rows = Object.entries(contents);
      // One chat for each row, so no row finds what an earlier one has loaded.
      const chats = addChats(rows.length + 1);
      const other = chats.at(-1)!;
      const threads = rows.map((_, index) => harness.addThread(chats[index]!.id, { name: "Harvest", count: 120, unread: 100 }));
      const phone = way === "the list on a phone";
      const { page, close } = await load("/app/chat", { viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 } });
      let files = 0;
      for (const [index, [name, content]] of rows.entries()) {
        const chat = chats[index]!;
        const harvest = threads[index]!;
        const enter = async (from: "All threads" | "General" = "All threads") => {
          if (phone) await thread(page, harvest).click();
          else await chooseThread(page, from, "Harvest");
          await page.waitForURL(`**/t/${harvest}`);
          await shown(page, chat);
        };
        /** To the page of threads and from there to the list, as somebody does on a phone. */
        const toList = async () => {
          if (await composer(page).count()) await page.getByRole("link", { name: "Back to the threads" }).click();
          await thread(page, harvest).waitFor();
          await page
            .getByRole("link", { name: /^Chats/ })
            .first()
            .click();
          await row(page, chat).waitFor();
        };
        const toThread = async () => {
          await chooseThread(page, "Harvest", "General");
          await page.waitForURL("**/t/general");
        };
        const leave = way === "another thread" ? toThread : phone ? toList : () => open(page, other);
        const comeBack = async () => {
          if (way !== "another thread") await row(page, chat).click();
          if (way === "another chat") await page.waitForURL(`**/c/${chat.id}`);
          await enter(way === "another thread" ? "General" : "All threads");
        };

        await row(page, chat).click();
        if (!phone) await page.waitForURL(`**/c/${chat.id}`);
        await enter();
        const replyTo = await prepare(page, content);
        const newest = await holdNewest(page, chat);
        await composer(page).press("Enter");
        await newest.asked();
        const place = way === "another chat" ? `Harvest · Team ${String.fromCharCode(65 + index)}` : "Harvest";
        if (moment === "before") {
          await newest.fail();
          await stands(page, content);
          await newest.release();
          await leave();
          // The person saw it come back, so nothing needs to be said.
          expect(await visibleCount(waits(page))).toBe(0);
          await comeBack();
          if (index === rows.length - 1) {
            // It waits however often they come and go.
            await stands(page, content);
            await leave();
            await comeBack();
          }
        } else if (moment === "during") {
          const answers = await holdAnswers(page);
          // A message being prepared keeps its reader in this chat, so the way to another one leads over another thread.
          if (phone) await page.getByRole("link", { name: "Back to the threads" }).click();
          else await chooseThread(page, "Harvest", "General");
          await answers.asked(chat.id);
          await newest.fail();
          await stands(page, content);
          expect(await visibleCount(waits(page))).toBe(0);
          if (way === "another chat") await row(page, other).click();
          await answers.answer(way === "another chat" ? other.id : chat.id);
          expect([name, ...(await notSent(page))]).toEqual([name, "Not sent", `Your message waits in “${place}”.`]);
          await closeNotice(page);
          await answers.release();
          if (phone) await toList();
          await comeBack();
        } else if (way === "another chat") {
          // Nobody can be in another chat by then: the page keeps its reader until the message is sent or failed.
          await row(page, other).click();
          // Said once in four seconds, so only the first row can wait for it.
          if (index === 0)
            await notices(page)
              .getByText(chatMessages.resolve(["en"]).t.sendPreparing, { exact: true })
              .waitFor();
          await newest.fail();
          await stands(page, content);
          expect(new URL(page.url()).pathname).toBe(`/app/chat/c/${chat.id}/t/${harvest}`);
          expect(await visibleCount(waits(page))).toBe(0);
          await newest.release();
        } else {
          if (phone) {
            await page.getByRole("link", { name: "Back to the threads" }).click();
            await composer(page).waitFor({ state: "hidden" });
          } else await toThread();
          await newest.fail();
          expect([name, ...(await notSent(page))]).toEqual([name, "Not sent", `Your message waits in “${place}”.`]);
          await closeNotice(page);
          await newest.release();
          if (phone) await toList();
          await comeBack();
        }
        await stands(page, content);
        expect(await visibleCount(waits(page))).toBe(0);
        expect(harness.posted.length).toBe(index);
        await composer(page).press("Enter");
        const message = (await sent(index + 1))[index]!;
        const attachments = (content.files ?? []).map(() => `A${String(++files).padStart(5, "0")}`);
        expect(message).toMatchObject({ chat: chat.id, body: content.words ?? "" });
        expect(message.replyTo ?? null).toBe(replyTo);
        expect(message.attachments ?? []).toEqual(attachments);
        expect(message.mentions ?? []).toEqual(
          content.mention ? [{ start: 3, end: 4 + nora.name.length, principal: { type: "user", id: nora.id } }] : [],
        );
        expect((message.refs ?? []).map((ref) => ref.id)).toEqual(content.element ? ["inventory"] : []);
        for (const chipName of chipsOf(content)) await chip(page, chipName).waitFor({ state: "detached" });
        await field(page, "");
        if (phone) await toList();
      }
      expect(harness.posted.length).toBe(rows.length);
      expect(harness.discarded).toEqual([]);
      await close();
    }, 120_000);

test("what is left in the field of a message that could not be sent waits, also when its words are gone", async () => {
  harness.reset();
  harness.addElement({ id: "inventory", title: "Inventory hall 3" });
  const typeAndDelete = async (page: Page) => {
    await composer(page).click();
    await page.keyboard.type("no");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
  };
  const cases: [Content, (page: Page) => Promise<void>, Content][] = [
    [contents["only one file"]!, typeAndDelete, contents["only one file"]!],
    [contents["only a Cloud element"]!, typeAndDelete, contents["only a Cloud element"]!],
    [contents["words, a file and a reply"]!, (page) => composer(page).fill(""), contents["a file and a reply"]!],
    [contents["two files"]!, (page) => removeFile(page, "list.txt"), contents["only one file"]!],
  ];
  const chats = addChats(cases.length);
  const threads = chats.map((chat) => harness.addThread(chat.id, { name: "Harvest", count: 120, unread: 100 }));
  const { page, close } = await load("/app/chat");
  for (const [index, [content, change, left]] of cases.entries()) {
    const chat = chats[index]!;
    await open(page, chat);
    await chooseThread(page, "All threads", "Harvest");
    await page.waitForURL(`**/t/${threads[index]}`);
    await shown(page, chat);
    await prepare(page, content);
    const newest = await holdNewest(page, chat);
    await composer(page).press("Enter");
    await newest.asked();
    await newest.fail();
    await stands(page, content);
    await newest.release();
    await change(page);
    await field(page, "");
    await chooseThread(page, "Harvest", "General");
    await page.waitForURL("**/t/general");
    await chooseThread(page, "General", "Harvest");
    await page.waitForURL(`**/t/${threads[index]}`);
    for (const name of chipsOf(left)) await chip(page, name).waitFor();
    // Only the file that the person took away is deleted.
    const taken = (content.files?.length ?? 0) - (left.files?.length ?? 0);
    await until(() => harness.discarded.length >= taken, "the file to be deleted");
    expect(harness.discarded.length).toBe(taken);
    await composer(page).press("Enter");
    const message = (await sent(index + 1))[index]!;
    expect(message.body).toBe("");
    expect(message.attachments?.length ?? 0).toBe(left.files?.length ?? 0);
    expect(message.refs?.length ?? 0).toBe(left.element ? 1 : 0);
  }
  await close();
}, 120_000);

test("a message that could not be sent counts as thrown away when the person says so, and its file is deleted once", async () => {
  harness.reset();
  const cases = [
    ["empties the field", "words, a file and a reply"],
    ["takes the file away", "only one file"],
    ["takes the file away", "words, a file and a reply"],
    ["sends without it", "words, a file and a reply"],
  ] as const;
  const chats = addChats(cases.length);
  const threads = chats.map((chat) => harness.addThread(chat.id, { name: "Harvest", count: 120, unread: 100 }));
  const { page, close } = await load("/app/chat");
  for (const [index, [way, name]] of cases.entries()) {
    const chat = chats[index]!;
    const content = contents[name]!;
    await open(page, chat);
    await chooseThread(page, "All threads", "Harvest");
    await page.waitForURL(`**/t/${threads[index]}`);
    await shown(page, chat);
    await prepare(page, content);
    const newest = await holdNewest(page, chat);
    await composer(page).press("Enter");
    await newest.asked();
    await newest.fail();
    await chip(page, "plan.txt").waitFor();
    await field(page, content.words ?? "");
    await newest.release();
    expect(harness.discarded.length).toBe(index);
    if (way === "empties the field") await composer(page).fill("");
    await removeFile(page, "plan.txt");
    await until(() => harness.discarded.length > index, "the file to be deleted");
    if (way === "sends without it") {
      await composer(page).press("Enter");
      const message = (await sent(1))[0]!;
      expect(message.body).toBe(content.words!);
      expect(message.attachments ?? []).toEqual([]);
    }
    await chooseThread(page, "Harvest", "General");
    await page.waitForURL("**/t/general");
    await chooseThread(page, "General", "Harvest");
    await page.waitForURL(`**/t/${threads[index]}`);
    await shown(page, chat);
    expect(await visibleCount(chip(page, "plan.txt"))).toBe(0);
  }
  expect(harness.discarded.length).toBe(cases.length);
  expect(harness.posted.length).toBe(1);
  await close();
}, 120_000);

test("only a reply is no message: Enter keeps it in the field and asks nothing", async () => {
  harness.reset();
  const [a] = addChats(1) as [Chat];
  const harvest = harness.addThread(a.id, { name: "Harvest", count: 120, unread: 100 });
  const { page, close } = await load(`/app/chat/c/${a.id}/t/${harvest}`);
  await shown(page, a);
  await prepare(page, { reply: true });
  expect(await send(page).isDisabled()).toBe(true);
  await composer(page).press("Enter");
  await chip(page, answeredText).waitFor();
  expect(harness.posted).toEqual([]);
  await close();
}, 60_000);

/** Two ways that the table leaves out: a chat that shows before its answer, and the list beside the chat. */
for (const next of ["a chat that was open before opens", "the list of chats opens"] as const)
  test(`a message that fails on the way to another thread waits as a whole, and its notice names the place: ${next}`, async () => {
    harness.reset();
    const [a, b] = addChats(2) as [Chat, Chat];
    const harvest = harness.addThread(a.id, { name: "Harvest", count: 120, unread: 100 });
    const content = contents["words, a file and a reply"]!;
    const { page, close } = await load("/app/chat");
    if (next === "a chat that was open before opens") await open(page, b);
    await open(page, a);
    await chooseThread(page, "All threads", "Harvest");
    await page.waitForURL(`**/t/${harvest}`);
    await shown(page, a);
    await prepare(page, content);
    const newest = await holdNewest(page, a);
    const answers = await holdAnswers(page);
    await composer(page).press("Enter");
    await newest.asked();
    await chooseThread(page, "Harvest", "General");
    await answers.asked(a.id);
    await newest.fail();
    await stands(page, content);
    expect(await visibleCount(notices(page))).toBe(0);
    if (next === "the list of chats opens") await page.evaluate(() => history.go(-2));
    else {
      await row(page, b).click();
      await answers.answer(b.id);
      await page.waitForURL(`**/c/${b.id}`);
      await shown(page, b);
    }
    expect(await notSent(page)).toEqual(["Not sent", "Your message waits in “Harvest · Team A”."]);
    await answers.release();
    await open(page, a);
    await chooseThread(page, "All threads", "Harvest");
    await page.waitForURL(`**/t/${harvest}`);
    await stands(page, content);
    await close();
  }, 60_000);

test("on a phone, two messages on their way at once in one thread both come back with their files", async () => {
  harness.reset();
  const [a] = addChats(1) as [Chat];
  const thread = harness.addThread(a.id, { name: "Harvest", count: 120, unread: 100 });
  const { page, close } = await load(`/app/chat/c/${a.id}/t/${thread}`, { viewport: { width: 390, height: 844 } });
  await shown(page, a);
  const away = async () => {
    await page.getByRole("link", { name: "Back to the threads" }).click();
    await composer(page).waitFor({ state: "hidden" });
  };
  const back = async () => {
    await page.locator(`a[href$="/t/${thread}"]:visible`).first().click();
    await page.waitForURL(`**/t/${thread}`);
    await shown(page, a);
  };
  await attach(page, "one.txt");
  const newest = await holdNewest(page, a);
  await say(page, "first");
  await newest.asked();
  await away();
  await back();
  await attach(page, "two.txt");
  await say(page, "second");
  await newest.asked(2);
  await newest.fail();
  await field(page, "first");
  await away();
  await newest.fail();
  expect(await notSent(page)).toEqual(["Not sent", "Your message waits in “Harvest”."]);
  await back();
  await chip(page, "one.txt").waitFor();
  await chip(page, "two.txt").waitFor();
  expect(await composer(page).inputValue()).toBe("second\nfirst");
  expect(harness.discarded).toEqual([]);
  await close();
}, 60_000);

test("a message that fails after the session ended does not claim to wait, because its files went with the session", async () => {
  harness.reset();
  const [a] = addChats(1) as [Chat];
  const thread = harness.addThread(a.id, { name: "Harvest", count: 120, unread: 100 });
  const { page, close } = await load(`/app/chat/c/${a.id}/t/${thread}`);
  await shown(page, a);
  await attach(page, "plan.txt");
  const newest = await holdNewest(page, a);
  await say(page, "Here is the plan");
  await newest.asked();
  await chooseThread(page, "Harvest", "General");
  await page.waitForURL("**/t/general");
  // While a message is being prepared its reader stays in this chat, so another thread is the next request.
  const answers = await holdAnswers(page);
  await chooseThread(page, "General", "All threads");
  await answers.fail(a.id, 401);
  await page.getByText("The chat could not be opened. Try again.").first().waitFor();
  await newest.fail();
  await notices(page)
    .getByText(chatMessages.resolve(["en"]).t.liveStopped, { exact: true })
    .waitFor();
  expect(await visibleCount(page.getByText(/Your message waits/))).toBe(0);
  await close();
}, 60_000);

test("a message that fails in a chat its reader lost does not claim to wait there", async () => {
  harness.reset();
  const [a] = addChats(1) as [Chat];
  const thread = harness.addThread(a.id, { name: "Harvest", count: 120, unread: 100 });
  const { page, close } = await load(`/app/chat/c/${a.id}/t/${thread}`);
  await shown(page, a);
  const newest = await holdNewest(page, a);
  await say(page, "too late");
  await newest.asked();
  harness.revoke(a.id);
  const { noAccessDescription } = chatMessages.resolve(["en"]).t;
  await page.getByText(noAccessDescription).first().waitFor();
  await newest.fail();
  expect(await notSent(page)).toEqual(["Not sent", noAccessDescription]);
  await close();
}, 60_000);

for (const way of ["a chat the page knows", "a chat it does not know"] as const)
  test(`a file that waits for its chat does not outlive the session, which ends with the click on ${way}`, async () => {
    harness.reset();
    const known = way === "a chat the page knows";
    const [a, b, c] = addChats(3) as [Chat, Chat, Chat];
    const { page, close } = await load("/app/chat");
    for (const chat of known ? [a, c, b] : [c, b]) await open(page, chat);
    await attach(page, "still-open.txt");
    const answers = await holdAnswers(page);
    // One file waits since an ordinary failure, another one is attached when the server says that nobody is signed in.
    await row(page, c).click();
    await shown(page, c);
    await attach(page, "for-c.txt");
    await answers.fail(c.id);
    await shown(page, b);
    await row(page, a).click();
    if (known) {
      await shown(page, a);
      await attach(page, "for-a.txt");
    }
    await answers.fail(a.id, 401);
    await page.waitForFunction(
      () => !document.querySelector<HTMLTextAreaElement>('.chat-conversation__composer textarea:not([aria-hidden="true"])')?.disabled,
    );
    // The chat that was open all the time is as it was; nothing else of the session is left.
    await shown(page, b);
    await chip(page, "still-open.txt").waitFor();
    await answers.release();
    for (const [chat, name] of [
      [a, "for-a.txt"],
      [c, "for-c.txt"],
      [b, "still-open.txt"],
    ] as const) {
      await open(page, chat);
      await settledAway(page);
      expect(await visibleCount(chip(page, name))).toBe(0);
    }
    await close();
  }, 60_000);

test("a lost chat disappears with the answer and does not come back with Back; a failed one leads back", async () => {
  harness.reset();
  const [a, b, c] = addChats(3) as [Chat, Chat, Chat];
  const { page, close } = await load("/app/chat");
  for (const chat of [a, b, c]) await open(page, chat);
  const answers = await holdAnswers(page);
  await row(page, b).click();
  await shown(page, b);
  await composer(page).fill("kept for B");
  await answers.fail(b.id);
  await shown(page, c);
  expect(new URL(page.url()).pathname).toBe(`/app/chat/c/${c.id}`);
  expect(await composer(page).inputValue()).toBe("");
  await answers.release();
  await open(page, b);
  expect(await composer(page).inputValue()).toBe("kept for B");
  harness.revoke(a.id);
  await page.goBack();
  await page.goBack();
  await page.goBack();
  await page.waitForURL(`**/c/${a.id}`);
  await page.getByText(chatMessages.resolve(["en"]).t.noAccessDescription).waitFor();
  expect(await visibleCount(page.locator(`.k2b-virtual-feed__item[data-key^="${a.id}"]`))).toBe(0);
  await close();
}, 60_000);

test("quick clicks through ten chats end in the last one, with every draft in its own chat", async () => {
  harness.reset();
  // The eleventh is the one the person is in: a click on that one would ask the server nothing.
  const chats = addChats(11);
  const { page, errors, close } = await load("/app/chat");
  for (const chat of chats) {
    await open(page, chat);
    await composer(page).fill(`draft ${chat.name}`);
  }
  const answers = await holdAnswers(page);
  const clicked = chats.slice(0, 10);
  for (const chat of clicked) await row(page, chat).click();
  const last = clicked.at(-1)!;
  // Backwards, so every answer but the last chat's comes too late; one of them is broken off.
  for (const chat of [...clicked].reverse()) await (chat === chats[3] ? answers.fail(chat.id) : answers.answer(chat.id));
  await page.waitForURL(`**/c/${last.id}`);
  await answers.release();
  await settledAway(page);
  const keys = (await places(page)).map((item) => item.key!);
  expect(keys.length).toBeGreaterThan(5);
  expect(keys.every((key) => key.startsWith(last.id))).toBe(true);
  expect(await composer(page).inputValue()).toBe(`draft ${last.name}`);
  for (const chat of chats) {
    await open(page, chat);
    expect(await composer(page).inputValue()).toBe(`draft ${chat.name}`);
  }
  expect(errors).toEqual([]);
  await close();
}, 90_000);

/**
 * How often the browser may compute styles for one change of chat, until the page is still. Before #7286 it was 50: the
 * state arrived in pieces, and rows that had not changed were measured again. It is 41 now, five times out of five, and 38
 * on the way back. On a busy machine two frames that usually fall together can be separate, which was up to 3 more, so 4
 * are in reserve.
 * Whoever makes the number smaller lowers it here.
 */
const REACHED = 41 + 4;

// Only Chromium counts it. It is the work and not the time, so a slow machine gives the same numbers.
test.skipIf(browserName === "webkit")(
  "a change of chat computes styles no more often than now",
  async () => {
    harness.reset();
    const chats = addChats(6);
    // Without motion: the frames of a fade each compute styles, as many as the machine manages to draw.
    const { page, close } = await load("/app/chat", { reducedMotion: "reduce" });
    const session = await page.context().newCDPSession(page);
    await session.send("Performance.enable");
    const styles = async () =>
      (await session.send("Performance.getMetrics")).metrics.find((metric) => metric.name === "RecalcStyleCount")!.value;
    const still = async () => {
      for (let last = await styles(); ; ) {
        await page.evaluate(() => new Promise((done) => setTimeout(done, 250)));
        const now = await styles();
        if (now === last) return now;
        last = now;
      }
    };
    const change = async (chat: Chat) => {
      // The pointer's own styles on the row do not count.
      await row(page, chat).hover();
      const before = await still();
      await page.mouse.down();
      await page.mouse.up();
      await shown(page, chat);
      await page.waitForURL(`**/c/${chat.id}`);
      return (await still()) - before;
    };
    await change(chats[0]!);
    const next: number[] = [];
    for (const chat of chats.slice(1)) next.push(await change(chat));
    const back: number[] = [];
    for (const chat of chats.slice(0, 5)) back.push(await change(chat));
    // The least of five: a timer that happens to fall into one change adds to that one alone.
    console.info(`Styles computed for one change of chat: next ${next.join(", ")}; back ${back.join(", ")}`);
    expect(Math.min(...next)).toBeLessThanOrEqual(REACHED);
    expect(Math.min(...back)).toBeLessThanOrEqual(REACHED);
    await close();
  },
  60_000,
);
