import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, settled, waitInPage } from "../../../../../../packages/ui/test/browser";
import { pinAssistantPwaClock, startAssistantPwaHarness } from "./AssistantPwa.browser-fixture";

// From the tap on Send until the server has the message, its words are on the phone or on the server, wherever the app
// ends. Each walk sends once and notes every request up to the one that hands the words over. Then it sends again for each
// of them, ends the app exactly there, opens it again and looks for the words. So a step that somebody adds to the send is a place where the app ends here too.

let browser: Browser;
let harness: Awaited<ReturnType<typeof startAssistantPwaHarness>>;
beforeAll(async () => {
  [browser, harness] = await Promise.all([launchBrowser(), startAssistantPwaHarness()]);
}, 120_000);
afterAll(async () => {
  await browser?.close();
  harness?.close();
});

type Stop = { step: string; nth: number; after: boolean };
type Harness = {
  requests: string[];
  steps: string[];
  stop: Stop | null;
  stopped: boolean;
  fail: Set<string>;
  release: () => void;
  stored: (chat: string) => string;
  sent: () => Array<{ chat: string; key: string; content?: unknown }>;
};
const inHarness = <T>(page: Page, use: (harness: Harness) => T) => page.evaluate(`(${use.toString()})(window.harness)`) as Promise<T>;

const WORDS = "Was steht auf dem Etikett?";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const field = (page: Page) => page.locator("textarea[aria-label]:visible");
const message = (page: Page) => page.locator(".k2b-chat-message[data-role='user']", { hasText: WORDS });
const tapSend = (page: Page) => page.click("button.k2b-chat-composer__send:visible");
const attach = (page: Page) =>
  page
    .locator("input[type=file]")
    .first()
    .setInputFiles([{ name: "Etikett.png", mimeType: "image/png", buffer: PNG }]);
const newContext = () => browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: "de-DE" });
/** `server` is what the server held when the app ended; it lies in the session, which a new tab does not have. */
const open = async (context: BrowserContext, query: string, server: Record<string, string> = {}): Promise<Page> => {
  const page = await context.newPage();
  await page.addInitScript(pinAssistantPwaClock, Date.parse("2026-11-04T09:41:00.000Z"));
  await page.addInitScript((held) => {
    for (const [key, value] of Object.entries(held)) if (sessionStorage.getItem(key) === null) sessionStorage.setItem(key, value);
  }, server);
  await page.goto(`${harness.url}?${query}`);
  await page.waitForSelector("body[data-ready]", { state: "attached" });
  return page;
};
/** The app ends as when the phone closes it: the page cannot do anything any more. */
const end = async (page: Page) => {
  const server = await page.evaluate(() => ({ ...sessionStorage }));
  await page.close();
  return server;
};
const keepsNothing = () => Object.keys(localStorage).every((key) => !key.includes("assistant.unsent"));
const arrived = () =>
  (window as unknown as { harness: Harness }).harness.sent().length === 1 &&
  Object.keys(localStorage).every((key) => !key.includes("assistant.unsent"));

type Walk = {
  name: string;
  query: string;
  /** Everything before the tap that is not the words and the photo. */
  before?: (page: Page) => Promise<void>;
  photo?: boolean;
  /** What the person does while the app waits. */
  meanwhile?: (page: Page) => Promise<void>;
  /** The tap; Send if nothing else is said. */
  tap?: (page: Page) => Promise<void>;
  /** Runs in the page: nothing waits any more. Without it, the server has the message and the phone keeps nothing. */
  done?: () => boolean;
  /** The chats in which the words can be after a restart. The start's field is one more place. */
  chats: readonly string[];
};
const WALKS: readonly Walk[] = [
  { name: "an open chat", query: "screen=chat-x&chat=pflege", chats: ["pflege"] },
  { name: "an open chat with a photo that still uploads", query: "screen=chat-x&chat=pflege&upload=wait", photo: true, chats: ["pflege"] },
  { name: "a chat that answers, so the message joins the queue", query: "screen=chat-x&chat=weber", chats: ["weber"] },
  { name: "the start", query: "screen=start", chats: ["neu-1"] },
  { name: "the start with a photo", query: "screen=start", photo: true, chats: ["neu-1"] },
  {
    name: "a photo that still uploads while the person goes back to the start",
    query: "screen=start&upload=wait",
    before: async (page) => {
      await page.click("a[href='/pwa/assistant/c/lieferanten']");
      await page.locator(".assistant-pwa-chat__composer textarea:visible").waitFor();
      await page.locator(".assistant-pwa-chat-skeleton").waitFor({ state: "detached" });
    },
    photo: true,
    meanwhile: async (page) => {
      await page.goBack();
      await page.locator(".assistant-pwa-row").first().waitFor();
    },
    chats: ["lieferanten"],
  },
  {
    name: "Send again",
    query: "screen=chat-x&chat=pflege&fail=/turns:422",
    before: async (page) => {
      await field(page).fill(WORDS);
      await tapSend(page);
      await page.locator(".k2b-chat-message[data-status='error']").waitFor();
      await inHarness(page, (harness) => harness.fail.clear());
    },
    tap: (page) => message(page).getByRole("button", { name: "Erneut senden" }).click(),
    chats: ["pflege"],
  },
  // A recording leaves the words in the field and puts its own behind them.
  ...[
    { name: "a recording in an open chat", query: "screen=chat-x&chat=pflege&record=1", chats: ["pflege"] },
    { name: "a recording at the start", query: "screen=start&record=1", chats: ["neu-1"] },
  ].map((walk) => ({
    ...walk,
    tap: async (page: Page) => {
      await page.getByRole("button", { name: "Diktieren" }).click();
      const stop = page.getByRole("button", { name: "Aufnahme stoppen" });
      await waitInPage(
        page,
        "the recording runs or the app stands still",
        () => (window as unknown as { harness: Harness }).harness.stopped || Boolean(document.querySelector(".assistant-recording-footer")),
      );
      if (await stop.count()) await stop.click();
    },
    done: () => Boolean(document.querySelector<HTMLTextAreaElement>("textarea[aria-label]")?.value.includes("Verschick")),
  })),
];

/** Sends in a new app. `stop` names where the app stands still; without it the message arrives. */
const sendIn = async (context: BrowserContext, walk: Walk, stop: Stop | null, photoStuck = false): Promise<Page> => {
  const page = await open(context, walk.query);
  await walk.before?.(page);
  await page.evaluate(`window.walkDone = ${(walk.done ?? arrived).toString()}`);
  if (walk.name !== "Send again") await field(page).fill(WORDS);
  if (walk.photo) {
    await attach(page);
    await page.locator(".k2b-chat-composer__attachment").first().waitFor();
  }
  await page.evaluate((stop) => {
    const { harness } = window as unknown as { harness: Harness };
    harness.steps.length = 0;
    harness.stop = stop;
  }, stop);
  await (walk.tap ?? tapSend)(page);
  await walk.meanwhile?.(page);
  if (!photoStuck) await inHarness(page, (harness) => harness.release());
  return page;
};
/** Everywhere the words are after a restart, once each. */
const placesOf = async (context: BrowserContext, walk: Walk, server: Record<string, string>) => {
  const places: string[] = [];
  for (const query of ["screen=start", ...walk.chats.map((chat) => `screen=chat-x&chat=${chat}`)]) {
    const page = await open(context, query, server);
    if (await page.locator(".assistant-pwa-chat__composer, .assistant-pwa-start__composer").count()) {
      // The app asks the server about each message that it kept.
      await waitInPage(
        page,
        "every kept message has its answer",
        () => !document.querySelector(".k2b-chat-message[data-status='pending']"),
      );
      await settled(page);
      if ((await field(page).count()) && (await field(page).inputValue()).includes(WORDS)) places.push(`field of ${query}`);
      for (let index = 0; index < (await message(page).count()); index++) places.push(`not sent in ${query}`);
    }
    // Opening the app sends nothing by itself.
    const sent = await inHarness(page, (harness) => harness.sent());
    expect(sent).toEqual(JSON.parse(server["harness-sent"] ?? "[]"));
    await page.close();
  }
  for (const sent of JSON.parse(server["harness-sent"] ?? "[]"))
    if (JSON.stringify(sent).includes(WORDS)) places.push(`sent to ${sent.chat}`);
  return places;
};

describe("The words of a message on the phone, wherever the app ends", () => {
  for (const walk of WALKS)
    test(`${walk.name}: a request does not arrive, or its answer is lost`, async () => {
      const once = await newContext();
      const page = await sendIn(once, walk, null);
      await waitInPage(page, "nothing waits any more", () => (window as unknown as { walkDone: () => boolean }).walkDone());
      const all = await inHarness(page, (harness) => harness.steps);
      expect(await placesOf(once, walk, await end(page))).toHaveLength(1);
      await once.close();
      // What follows the last of these is only asked for once the server has the words.
      const steps = all.slice(0, all.findLastIndex((step) => /^POST .*\/(turns|apply)$/.test(step)) + 1);
      expect(steps.length).toBeGreaterThan(0);

      const stops = steps.flatMap((step, index) =>
        [false, true].map((after) => ({ step, nth: steps.slice(0, index + 1).filter((other) => other === step).length, after })),
      );
      const found: Record<string, string[]> = {};
      const endAt = async (stop: Stop) => {
        const context = await newContext();
        const page = await sendIn(context, walk, stop);
        // A request that the send does not wait for changes nothing: then the message has arrived.
        await waitInPage(page, "the app stands still or nothing waits any more", () => {
          const { harness, walkDone } = window as unknown as { harness: Harness; walkDone: () => boolean };
          return harness.stopped || walkDone();
        });
        const place = `${stop.step} #${stop.nth}, ${stop.after ? "the answer is lost" : "it does not arrive"}`;
        found[place] = await placesOf(context, walk, await end(page));
        await context.close();
      };
      for (let index = 0; index < stops.length; index += 4) await Promise.all(stops.slice(index, index + 4).map(endAt));
      for (const [place, places] of Object.entries(found)) expect(places, place).toHaveLength(1);
    }, 120_000);

  test("the app ends while the photo uploads: the message says what is gone, and waits for the person", async () => {
    for (const walk of WALKS.filter(({ photo, query }) => photo && query.includes("upload=wait"))) {
      const context = await newContext();
      const page = await sendIn(context, walk, null, true);
      expect(await placesOf(context, walk, await end(page)), walk.name).toEqual([`not sent in screen=chat-x&chat=${walk.chats[0]}`]);
      await context.close();
    }
  }, 60_000);

  test("while a photo uploads the message stands in its chat, also after coming back, and no save empties the draft", async () => {
    const context = await newContext();
    const page = await open(context, "screen=start&upload=wait");
    try {
      await page.click("a[href='/pwa/assistant/c/lieferanten']");
      await page.locator(".assistant-pwa-chat__composer textarea:visible").waitFor();
      await page.locator(".assistant-pwa-chat-skeleton").waitFor({ state: "detached" });
      await field(page).fill(WORDS);
      // The words are the stored draft before the tap, as after a moment of writing.
      await waitInPage(page, "the draft is stored", () =>
        (window as unknown as { harness: Harness }).harness.stored("lieferanten").includes("Etikett"),
      );
      await attach(page);
      await page.locator(".k2b-chat-composer__attachment").waitFor();
      await tapSend(page);
      const waiting = page.locator(".k2b-chat-message[data-status='pending']", { hasText: WORDS });
      await waiting.waitFor();
      expect(await waiting.locator("[title='Etikett.png']").count()).toBe(1);
      await settled(page);
      const shots = process.env.GUSTAV_SCREENSHOTS?.trim();
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: resolve(shots, "390-phone-photo-uploads.png") });
      }
      // Leaving a chat saves its field, but not over words that are on their way.
      await page.goBack();
      await page.locator(".assistant-pwa-row").first().waitFor();
      expect(await inHarness(page, (harness) => harness.stored("lieferanten"))).toBe(WORDS);
      await page.click("a[href='/pwa/assistant/c/lieferanten']");
      await waiting.waitFor();
      expect(await message(page).count()).toBe(1);
      expect(await field(page).inputValue()).toBe("");

      await inHarness(page, (harness) => harness.release());
      await waitInPage(page, "the phone keeps no message any more", keepsNothing);
      const sent = JSON.stringify(await inHarness(page, (harness) => harness.sent()));
      expect(sent).toContain(WORDS);
      expect(sent).toContain("Etikett.png");
      expect(await inHarness(page, (harness) => harness.stored("lieferanten"))).toBe("");
    } finally {
      await context.close();
    }
  }, 30_000);
});
