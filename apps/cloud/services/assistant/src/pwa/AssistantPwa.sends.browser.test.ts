import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, settled, waitInPage } from "../../../../../../packages/ui/test/browser";
import { startAssistantPwaHarness } from "./AssistantPwa.browser-fixture";

// From the tap on Send until the server has the message, its words are on the phone or on the server, wherever the app
// ends. Each walk sends once. The page notes what the phone and the server hold at every request and at every write on the
// phone, which is what an app that ends there leaves behind. Each different one is opened in a new app that looks for the
// words. So a step that somebody adds to the send is a place where the app ends here too.
//
// Only the short tests run side by side, at most seven. Fifteen at once shared the machine, and the last ones took up to
// their whole limit of 30 seconds.

let browser: Browser;
let harness: Awaited<ReturnType<typeof startAssistantPwaHarness>>;
beforeAll(async () => {
  [browser, harness] = await Promise.all([launchBrowser(), startAssistantPwaHarness()]);
}, 120_000);
afterAll(async () => {
  await browser?.close();
  harness?.close();
});

type Left = { at: string; phone: string; server: string };
type Harness = {
  requests: string[];
  left: Left[];
  note: (at: string) => void;
  elsewhere: (chat: string, text: string, ...more: object[]) => void;
  fail: Set<string>;
  hold: Set<string>;
  release: () => void;
  stored: (chat: string) => string;
  hear: (chat: string) => void;
  sent: () => Array<{ chat: string; key: string; content?: unknown }>;
};
const inHarness = <T>(page: Page, use: (harness: Harness) => T) => page.evaluate(`(${use.toString()})(window.harness)`) as Promise<T>;

const WORDS = "Was steht auf dem Etikett?";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const field = (page: Page) => page.locator("textarea[aria-label]:visible");
const message = (page: Page) => page.locator(".k2b-chat-message[data-role='user']", { hasText: WORDS });
const sendAgain = (page: Page) => message(page).getByRole("button", { name: "Erneut senden" });
const tapSend = (page: Page) => page.click("button.k2b-chat-composer__send:visible");
const attach = (page: Page) =>
  page
    .locator("input[type=file]")
    .first()
    .setInputFiles([{ name: "Etikett.png", mimeType: "image/png", buffer: PNG }]);
const newContext = async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    locale: "de-DE",
    reducedMotion: "reduce",
  });
  await context.route("**/empty", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  return context;
};
const show = async (page: Page, query: string): Promise<Page> => {
  await page.goto(`${harness.url}?${query}`);
  await page.waitForSelector("body[data-ready]", { state: "attached" });
  return page;
};
const open = async (context: BrowserContext, query: string): Promise<Page> => {
  const page = await context.newPage();
  await page.clock.install({ time: "2026-11-04T09:41:00.000Z" });
  return show(page, query);
};
const keepsNothing = () => Object.keys(localStorage).every((key) => !key.includes("assistant.unsent"));
/** Lets the page's timers of the next seconds come due, such as the save of the field. */
const passTime = async (page: Page) => {
  await page.clock.fastForward(3_000);
  await settled(page);
};
const arrived = () =>
  (window as unknown as { harness: Harness }).harness.sent().length === 1 &&
  Object.keys(localStorage).every((key) => !key.includes("assistant.unsent"));

const CHAT = "screen=chat-x&chat=pflege";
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
  /** The chat in which the words can be after a restart. The start's field is one more place. */
  chat: string;
};
const WALKS: readonly Walk[] = [
  { name: "an open chat", query: "screen=chat-x&chat=pflege", chat: "pflege" },
  { name: "an open chat with a photo that still uploads", query: "screen=chat-x&chat=pflege&upload=wait", photo: true, chat: "pflege" },
  { name: "a chat that answers, so the message joins the queue", query: "screen=chat-x&chat=weber", chat: "weber" },
  { name: "the start", query: "screen=start", chat: "neu-1" },
  { name: "the start with a photo", query: "screen=start", photo: true, chat: "neu-1" },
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
    chat: "lieferanten",
  },
  ...[
    { name: "Send again", query: "screen=chat-x&chat=pflege&fail=/turns:422" },
    // The words are stored already, but the phone does not know that.
    {
      name: "Send again after a save without its answer",
      query: "screen=chat-x&chat=pflege&fail=PUT /api/ai/conversations/pflege/draft:lost",
    },
  ].map((walk) => ({
    ...walk,
    before: async (page: Page) => {
      await field(page).fill(WORDS);
      await tapSend(page);
      await sendAgain(page).waitFor();
      await inHarness(page, (harness) => harness.fail.clear());
    },
    tap: (page: Page) => sendAgain(page).click(),
    chat: "pflege",
  })),
  {
    name: "Send again after a restart while the draft still holds the words",
    query: CHAT,
    before: async (page) => {
      await field(page).fill(WORDS);
      await passTime(page);
      expect(await inHarness(page, (harness) => harness.stored("pflege"))).toBe(WORDS);
      await inHarness(page, (harness) => harness.left.splice(0));
      await tapSend(page);
      await waitInPage(page, "the message arrives", arrived);
      // The app ended right after the tap: the phone keeps the message, and the server knows nothing of it.
      const left = await inHarness(page, (harness) => harness.left);
      await restart(page, CHAT, left.find(({ at }) => at.includes("assistant.unsent"))!);
      await sendAgain(page).waitFor();
    },
    tap: (page) => sendAgain(page).click(),
    chat: "pflege",
  },
  // A recording leaves the words in the field and puts its own behind them.
  ...[
    { name: "a recording in an open chat", query: "screen=chat-x&chat=pflege&record=1", chat: "pflege" },
    { name: "a recording at the start", query: "screen=start&record=1", chat: "neu-1" },
  ].map((walk) => ({
    ...walk,
    tap: async (page: Page) => {
      await page.getByRole("button", { name: "Diktieren" }).click();
      await page.getByRole("button", { name: "Aufnahme stoppen" }).click();
    },
    done: () => Boolean(document.querySelector<HTMLTextAreaElement>("textarea[aria-label]")?.value.includes("Verschick")),
  })),
];

/** Opens the app with what another one left behind. */
const restart = async (page: Page, query: string, { phone, server }: Left) => {
  await page.goto(new URL("/empty", harness.url).href);
  await page.evaluate(
    ([phone, server]) => {
      for (const [storage, held] of [
        [localStorage, phone],
        [sessionStorage, server],
      ] as const) {
        storage.clear();
        for (const [key, value] of Object.entries<string>(JSON.parse(held))) storage.setItem(key, value);
      }
    },
    [phone, server] as const,
  );
  await show(page, query);
};
/** Where the words are after a restart: in the field, or once for each message that the chat says was not sent. */
const seenIn = async (page: Page, query: string, state: Left): Promise<string[]> => {
  await restart(page, query, state);
  // The app asks the server about each message that it kept.
  await waitInPage(page, "every kept message has its answer", () => !document.querySelector(".k2b-chat-message[data-status='pending']"));
  // Opening the app sends nothing by itself.
  expect(await inHarness(page, (harness) => harness.sent())).toEqual(JSON.parse(JSON.parse(state.server)["harness-sent"] ?? "[]"));
  const inField = (await field(page).count()) > 0 && (await field(page).inputValue()).includes(WORDS);
  return [...(inField ? [`field of ${query}`] : []), ...Array(await message(page).count()).fill(`not sent in ${query}`)];
};
const sentWith = ({ server }: Left): Array<{ chat: string }> =>
  JSON.parse(JSON.parse(server)["harness-sent"] ?? "[]").filter((sent: object) => JSON.stringify(sent).includes(WORDS));
/** The same state is opened once, whenever it comes up. */
const placesOf = (walk: Walk) => {
  const known = new Map<string, Promise<string[]>>();
  const waiting: Array<(page: Page) => Promise<unknown>> = [];
  return {
    of: async (state: Left) => {
      const seen = ["screen=start", `screen=chat-x&chat=${walk.chat}`].map((query) => {
        // The start shows only what this phone kept, and nothing of a chat.
        const ofStart = Object.entries(JSON.parse(state.phone)).filter(([key]) => !key.endsWith(encodeURIComponent(`:${walk.chat}`)));
        const id = JSON.stringify([query, ...(query === "screen=start" ? ofStart : [state.phone, state.server])]);
        const places =
          known.get(id) ??
          new Promise<string[]>((resolve, reject) => waiting.push((page) => seenIn(page, query, state).then(resolve, reject)));
        known.set(id, places);
        return places;
      });
      return [...(await Promise.all(seen)).flat(), ...sentWith(state).map(({ chat }) => `sent to ${chat}`)];
    },
    /** Four phones open the app again and again. A page keeps the memory of the pages before it, so each walk has its own. */
    open: () =>
      Promise.all(
        Array.from({ length: 4 }, async () => {
          const context = await newContext();
          const page = await context.newPage();
          for (let next = waiting.shift(); next; next = waiting.shift()) await next(page);
          await context.close();
        }),
      ),
  };
};

/** Sends once, and returns every state that an app could have left behind. */
const sendOnce = async (walk: Walk): Promise<Left[]> => {
  const context = await newContext();
  const page = await open(context, walk.query);
  await walk.before?.(page);
  if (!walk.name.startsWith("Send again")) await field(page).fill(WORDS);
  if (walk.photo) {
    await attach(page);
    await page.locator(".k2b-chat-composer__attachment").first().waitFor();
  }
  await inHarness(page, (harness) => {
    harness.left.length = 0;
    harness.note("the tap");
  });
  await (walk.tap ?? tapSend)(page);
  await walk.meanwhile?.(page);
  const uploads = walk.query.includes("upload=wait");
  if (uploads) await inHarness(page, (harness) => harness.note("the photo uploads"));
  await inHarness(page, (harness) => harness.release());
  await waitInPage(page, "nothing waits any more", walk.done ?? arrived);
  // The field saves itself once more.
  await passTime(page);
  const left = await inHarness(page, (harness) => harness.left);
  await context.close();
  return left;
};
const sends = new Map<Walk | undefined, Promise<Left[]>>();
/** The next walk already sends while the phones open the states of this one. */
const sendAhead = (walk: Walk | undefined): Promise<Left[]> | undefined => {
  if (walk && !sends.has(walk)) sends.set(walk, sendOnce(walk));
  // The test of the walk reports a failure.
  sends.get(walk)?.catch(() => {});
  return sends.get(walk);
};

describe("The words of a message on the phone, wherever the app ends", () => {
  for (const [index, walk] of WALKS.entries())
    test(walk.name, async () => {
      const left = (await sendAhead(walk))!;
      void sendAhead(WALKS[index + 1]);
      const apps = placesOf(walk);
      const found = left.map(async (state) => ({ state, places: await apps.of(state) }));
      await apps.open();
      for (const { state, places } of await Promise.all(found)) {
        // Between two writes on the phone the words can be in two places, but never in none.
        if (state.at.startsWith("write ")) expect(places, state.at).not.toEqual([]);
        else expect(places, state.at).toHaveLength(1);
        // The message is not sent and unsent at once: no device finds its words in the field.
        if (sentWith(state).length) expect(JSON.parse(state.server)["harness-drafts"] ?? "", state.at).not.toContain(WORDS);
        if (state.at === "the photo uploads") expect(places).toEqual([`not sent in screen=chat-x&chat=${walk.chat}`]);
      }
    }, 120_000);

  // A few at a time: each has its own phone.
  test.concurrent("while a photo uploads the message stands in its chat, also after coming back, and no save empties the draft", async () => {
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

  test.concurrent("Send again leaves a text alone that another device stored meanwhile", async () => {
    const context = await newContext();
    const page = await open(context, `${CHAT}&fail=/turns:422`);
    try {
      await field(page).fill(WORDS);
      await tapSend(page);
      await sendAgain(page).waitFor();
      await inHarness(page, (harness) => {
        harness.fail.clear();
        harness.elsewhere("pflege", "Vom Computer");
      });
      await sendAgain(page).click();
      await waitInPage(page, "the message arrives", arrived);
      await passTime(page);
      expect(await inHarness(page, (harness) => harness.stored("pflege"))).toBe("Vom Computer");
      expect(await field(page).inputValue()).toBe("Vom Computer");
    } finally {
      await context.close();
    }
  }, 30_000);

  for (const other of [true, false])
    test.concurrent(`a message that waits for a save ${other ? "does not go out over a text that another device stored meanwhile" : "goes out once the save is accepted"}`, async () => {
      const context = await newContext();
      const page = await open(context, `${CHAT}&hold=PUT /api/ai/conversations/pflege/draft`);
      const now = async () => ({
        stored: await inHarness(page, (harness) => harness.stored("pflege")),
        sent: (await inHarness(page, (harness) => harness.sent())).length,
        field: await field(page).inputValue(),
      });
      try {
        await field(page).fill(WORDS);
        await passTime(page);
        await waitInPage(page, "the field saves itself", () =>
          (window as unknown as { harness: Harness }).harness.requests.some((request) => request.startsWith("PUT ")),
        );
        if (other) await inHarness(page, (harness) => harness.elsewhere("pflege", "Vom Computer"));
        await tapSend(page);
        await message(page).waitFor();
        await inHarness(page, (harness) => {
          harness.hold.clear();
          harness.release();
        });
        await settled(page);
        await passTime(page);
        if (!other) return expect(await now()).toEqual({ stored: "", sent: 1, field: "" });
        expect(await now()).toEqual({ stored: "Vom Computer", sent: 0, field: "Vom Computer" });
        await sendAgain(page).click();
        await waitInPage(page, "the message arrives", arrived);
        await passTime(page);
        expect(await now()).toEqual({ stored: "Vom Computer", sent: 1, field: "Vom Computer" });
      } finally {
        await context.close();
      }
    }, 30_000);

  test.concurrent("Send again waits until the stored draft no longer holds the words", async () => {
    const context = await newContext();
    const page = await open(context, `${CHAT}&fail=/turns:422`);
    try {
      await field(page).fill(WORDS);
      await tapSend(page);
      await sendAgain(page).waitFor();
      await inHarness(page, (harness) => {
        harness.fail.clear();
        harness.fail.add("/draft:500");
        harness.requests.length = 0;
      });
      await sendAgain(page).click();
      await waitInPage(page, "the draft was asked for", () =>
        (window as unknown as { harness: Harness }).harness.requests.some((request) => request.endsWith("/draft")),
      );
      await sendAgain(page).waitFor();
      expect(await inHarness(page, (harness) => harness.sent())).toEqual([]);
      await inHarness(page, (harness) => harness.fail.clear());
      await sendAgain(page).click();
      await waitInPage(page, "the message arrives", arrived);
      expect(await inHarness(page, (harness) => harness.stored("pflege"))).toBe("");
    } finally {
      await context.close();
    }
  }, 30_000);

  /** One window sends a message whose photo still uploads. The other one opens the same chat. */
  const twoWindows = async (context: BrowserContext, query = CHAT) => {
    const sends = await open(context, `${CHAT}&upload=wait`);
    await field(sends).fill(WORDS);
    await attach(sends);
    await sends.locator(".k2b-chat-composer__attachment").waitFor();
    await tapSend(sends);
    await message(sends).waitFor();
    return { sends, other: await open(context, query) };
  };
  const discard = (page: Page) => page.getByRole("button", { name: "Nachricht verwerfen" });

  test("a message that one window discards comes back in no other one, and is not sent", async () => {
    const context = await newContext();
    try {
      const { sends, other: asks } = await twoWindows(context, `${CHAT}&hold=/sends/`);
      const [discards, shows] = [await open(context, CHAT), await open(context, CHAT)];
      await discard(shows).waitFor();
      await discard(discards).click();
      await message(discards).waitFor({ state: "detached" });
      // The answer to "did it arrive?" comes only now.
      await inHarness(asks, (harness) => harness.release());
      await message(asks).waitFor({ state: "detached" });
      await shows.getByRole("button", { name: "Nur den Text senden" }).click();
      await message(shows).waitFor({ state: "detached" });
      await inHarness(sends, (harness) => harness.release());
      await message(sends).waitFor({ state: "detached" });
      for (const page of [sends, asks, shows]) {
        await passTime(page);
        expect(await inHarness(page, (harness) => harness.sent())).toEqual([]);
      }
      expect(await sends.evaluate(keepsNothing)).toBe(true);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a phone whose storage is full says so while the person types and after a refused message", async () => {
    const context = await newContext();
    const page = await open(context, "screen=start&fail=/turns:422");
    const hint = page.locator(".assistant-pwa-hint:visible", { hasText: "Gerätespeicher voll. Text bleibt nur bis zum Schließen." });
    const shot = async (name: string) => {
      const shots = process.env.GUSTAV_SCREENSHOTS?.trim();
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: resolve(shots, name) });
    };
    try {
      await page.evaluate(() => {
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (this === localStorage && !document.body.dataset.space) throw new DOMException("Full", "QuotaExceededError");
          setItem.call(this, key, value);
        };
      });
      await field(page).fill(WORDS);
      await hint.waitFor();
      // The line has one row and cuts off what does not fit.
      expect(await hint.evaluate((line) => line.parentElement!.scrollWidth - line.parentElement!.clientWidth)).toBe(0);
      await shot("390-phone-storage-full-start.png");
      await tapSend(page);
      await sendAgain(page).waitFor();
      await passTime(page);
      expect(await hint.count()).toBe(1);
      await shot("390-phone-storage-full-not-sent.png");
      await page.evaluate(() => document.body.setAttribute("data-space", "1"));
      await inHarness(page, (harness) => harness.fail.clear());
      await sendAgain(page).click();
      await waitInPage(page, "the message arrives", arrived);
      await hint.waitFor({ state: "detached" });
    } finally {
      await context.close();
    }
  }, 30_000);

  test("Send again takes its words out of the draft, also after a restart with another text in the field", async () => {
    const context = await newContext();
    const page = await open(context, `${CHAT}&fail=/turns:net`);
    try {
      // The send stores the words itself, so the field does not know their version.
      await field(page).fill(WORDS);
      await tapSend(page);
      await page.getByText("Deine Nachricht ist nicht bestätigt.").waitFor();
      await field(page).fill("Und wie alt ist es?");
      // The second message waits for the first one, so its words come back into the field.
      await tapSend(page);
      await settled(page);
      expect(await field(page).inputValue()).toBe("Und wie alt ist es?");
      expect(await inHarness(page, (harness) => harness.stored("pflege"))).toBe(WORDS);
      await page.reload();
      await page.waitForSelector("body[data-ready]", { state: "attached" });
      await sendAgain(page).waitFor();
      await inHarness(page, (harness) => harness.fail.clear());
      await sendAgain(page).click();
      await waitInPage(page, "the message arrives", arrived);
      await passTime(page);
      expect(await inHarness(page, (harness) => harness.stored("pflege"))).toBe("Und wie alt ist es?");
      expect(await field(page).inputValue()).toBe("Und wie alt ist es?");
      expect(await page.getByText("Der gespeicherte Entwurf wurde geändert.").count()).toBe(0);
    } finally {
      await context.close();
    }
  }, 30_000);

  for (const after of ["in the open app", "after a restart"])
    test(`a photo and a quote that another device added to the words stay in the draft, ${after}`, async () => {
      const context = await newContext();
      const more = {
        photo: { type: "file", path: "/Rückseite.png", version: 1, mediaType: "image/png", size: 1 },
        quote: { type: "quote", messageId: "m1", from: "assistant", text: "Das Etikett klebt innen." },
      };
      const added = async (part: object) => {
        const page = await open(context, `${CHAT}&fail=/turns:net`);
        await field(page).fill(WORDS);
        await tapSend(page);
        const retry = page.locator(".assistant-pwa-hint--warning:visible button");
        await retry.waitFor();
        await page.evaluate(([words, part]) => (window as unknown as { harness: Harness }).harness.elsewhere("pflege", words, part), [
          WORDS,
          part,
        ] as const);
        if (after === "after a restart") {
          await page.reload();
          await page.waitForSelector("body[data-ready]", { state: "attached" });
        }
        await inHarness(page, (harness) => harness.fail.clear());
        // The server has a newer draft than the one that this message names, so it refuses it.
        if (after === "in the open app") await retry.click();
        await sendAgain(page).waitFor();
        const stored = () => page.evaluate(() => new Map(JSON.parse(sessionStorage.getItem("harness-drafts") ?? "[]")).get("pflege"));
        const both = { content: [{ type: "text", text: WORDS }, part] };
        await passTime(page);
        expect(await stored()).toMatchObject(both);
        await sendAgain(page).click();
        await waitInPage(page, "the message arrives", arrived);
        await passTime(page);
        expect(await stored()).toMatchObject(both);
        expect(await field(page).inputValue()).toBe(WORDS);
        await page.close();
      };
      try {
        await added(more.photo);
        await added(more.quote);
      } finally {
        await context.close();
      }
    }, 30_000);

  test("Send again after a restart takes its words and its photo out of the draft", async () => {
    const context = await newContext();
    const page = await open(context, `${CHAT}&fail=/turns:net`);
    try {
      await field(page).fill(WORDS);
      await attach(page);
      await page.locator(".k2b-chat-composer__attachment").waitFor();
      await tapSend(page);
      await page.getByText("Deine Nachricht ist nicht bestätigt.").waitFor();
      expect(await page.evaluate(() => sessionStorage.getItem("harness-drafts"))).toContain("Etikett.png");
      await page.reload();
      await page.waitForSelector("body[data-ready]", { state: "attached" });
      await inHarness(page, (harness) => harness.fail.clear());
      await sendAgain(page).click();
      await waitInPage(page, "the message arrives", arrived);
      await passTime(page);
      expect(await page.evaluate(() => sessionStorage.getItem("harness-drafts"))).not.toContain("Etikett");
      expect(await field(page).inputValue()).toBe("");
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a new photo or a removed quote keeps the unchanged words over a restart, beside a newer text", async () => {
    const context = await newContext();
    const quote = { type: "quote", messageId: "m1", from: "assistant", text: "Das Etikett klebt innen." };
    const store = (page: Page, text: string, ...more: object[]) =>
      page.evaluate(([text, more]) => (window as unknown as { harness: Harness }).harness.elsewhere("pflege", text, ...more), [
        text,
        more,
      ] as const);
    const restart = async (page: Page) => {
      await page.reload();
      await page.waitForSelector("body[data-ready]", { state: "attached" });
    };
    const changed = async (change: (page: Page) => Promise<void>) => {
      const page = await open(context, "screen=chat-offline&chat=pflege");
      await store(page, WORDS, quote);
      await restart(page);
      expect(await field(page).inputValue()).toBe(WORDS);
      await change(page);
      await passTime(page);
      await store(page, "Text vom Computer");
      await restart(page);
      await page.getByText("Der gespeicherte Entwurf wurde geändert.").waitFor();
      expect(await field(page).inputValue()).toBe(WORDS);
      await page.close();
    };
    try {
      await changed(async (page) => {
        await attach(page);
        await page.locator(".k2b-chat-composer__attachment").first().waitFor();
      });
      await changed((page) => page.getByRole("button", { name: "Zitat entfernen" }).click());
    } finally {
      await context.close();
    }
  }, 30_000);

  test("the words of a refused message that the person types again stay in the field", async () => {
    const context = await newContext();
    const page = await open(context, `${CHAT}&fail=/turns:422`);
    try {
      await field(page).fill(WORDS);
      await tapSend(page);
      await sendAgain(page).waitFor();
      await field(page).fill(WORDS);
      await passTime(page);
      expect(await inHarness(page, (harness) => harness.stored("pflege"))).toBe(WORDS);
      expect(await field(page).inputValue()).toBe(WORDS);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("the end of a send in one window leaves the text of another one on the phone", async () => {
    const context = await newContext();
    try {
      const { sends, other } = await twoWindows(context);
      await field(other).fill("Und wie alt ist es?");
      await inHarness(sends, (harness) => harness.release());
      await waitInPage(sends, "the message arrives", arrived);
      await settled(sends);
      expect(await sends.evaluate(() => JSON.stringify({ ...localStorage }))).toContain("Und wie alt ist es?");
    } finally {
      await context.close();
    }
  }, 30_000);
});

// What is stored or sent is always a text with the version that this text is based on. Each way that stores or sends is
// tried while the answer to a save is slow and the field, or another device, goes on.
describe("The text of a chat while a save is slow", () => {
  const DRAFT = "PUT /api/ai/conversations/pflege/draft";
  const TYPED = "Mach daraus eine Karte für A6";
  const MORE = " und schick sie bis Freitag an die Druckerei";
  const SPOKEN = "Verschick sie an alle.";
  const card = (page: Page) => page.getByText("Der gespeicherte Entwurf wurde geändert.");
  const now = async (page: Page) => ({
    field: await field(page).inputValue(),
    stored: await inHarness(page, (harness) => harness.stored("pflege")),
    cards: await card(page).count(),
  });
  const all = (text: string) => ({ field: text, stored: text, cards: 0 });
  const storedParts = (page: Page) =>
    page.evaluate(() =>
      (JSON.parse(sessionStorage.getItem("harness-drafts") ?? "[]") as Array<[string, { content: Array<{ type: string }> }]>).flatMap(
        ([, draft]) => draft.content.map((part) => part.type),
      ),
    );
  const saves = (page: Page) => inHarness(page, (harness) => harness.requests.filter((request) => request.startsWith("PUT ")).length);
  /** Holds the next save, `:answer` only its answer, starts it and returns once it is on its way. */
  const holdSave = async (page: Page, hold: string, start: () => Promise<unknown>) => {
    const before = await saves(page);
    await page.evaluate((hold) => (window as unknown as { harness: Harness }).harness.hold.add(hold), hold);
    await start();
    await page.waitForFunction(
      (before) =>
        (window as unknown as { harness: Harness }).harness.requests.filter((request) => request.startsWith("PUT ")).length > before,
      before,
    );
    await settled(page);
  };
  const release = async (page: Page) => {
    await inHarness(page, (harness) => {
      harness.hold.clear();
      harness.release();
    });
    await settled(page);
  };
  /** The text is stored and a recording runs; its end inserts it, which starts with a save. */
  const recording = async (page: Page) => {
    await field(page).fill(TYPED);
    await page.getByRole("button", { name: "Diktieren" }).click();
    await passTime(page);
    expect(await now(page)).toEqual(all(TYPED));
    return () => page.getByRole("button", { name: "Aufnahme stoppen" }).click();
  };
  const applied = (page: Page) => inHarness(page, (harness) => harness.requests.filter((request) => request.endsWith("/apply")).length);

  test.concurrent("words, a photo and a removed quote that come during a save are stored by the next one", async () => {
    const context = await newContext();
    const page = await open(context, CHAT);
    try {
      await inHarness(page, (harness) =>
        harness.elsewhere("pflege", "Mach daraus eine Karte für A6", {
          type: "quote",
          messageId: "m1",
          from: "assistant",
          text: "Das Etikett klebt innen.",
        }),
      );
      await inHarness(page, (harness) => harness.hear("pflege"));
      await page.locator(".k2b-chat-composer__quote").waitFor();
      await holdSave(page, `${DRAFT}:answer`, async () => {
        await field(page).fill(`${TYPED}!`);
        await passTime(page);
      });
      await field(page).fill(TYPED + MORE);
      await attach(page);
      await page.locator(".k2b-chat-composer__attachment").waitFor();
      await page.getByRole("button", { name: "Zitat entfernen" }).click();
      await release(page);
      await passTime(page);
      expect(await now(page)).toEqual(all(TYPED + MORE));
      expect(await storedParts(page)).toEqual(["text", "upload"]);
    } finally {
      await context.close();
    }
  }, 30_000);

  // The field saves itself after two seconds: with three, a second save waits when the first one is answered.
  for (const wait of [300, 3_000])
    test.concurrent(`words typed ${wait / 1000} s before the recording's save is answered stay in front of the recording`, async () => {
      const context = await newContext();
      const page = await open(context, `${CHAT}&record=1`);
      try {
        const stop = await recording(page);
        await holdSave(page, DRAFT, stop);
        await field(page).fill(TYPED + MORE);
        await page.clock.fastForward(wait);
        await release(page);
        await waitInPage(page, "the recording is inserted", () => !document.querySelector(".assistant-pwa-recording"));
        await settled(page);
        expect(await card(page).count()).toBe(0);
        await passTime(page);
        expect(await now(page)).toEqual(all(`${TYPED}${MORE}\n\n${SPOKEN}`));
        expect(await applied(page)).toBe(1);
      } finally {
        await context.close();
      }
    }, 30_000);

  test.concurrent("a photo that still uploads while a recording is inserted stays, and no other device is blamed", async () => {
    const context = await newContext();
    const page = await open(context, `${CHAT}&record=1&upload=wait`);
    try {
      const stop = await recording(page);
      await attach(page);
      await page.locator(".k2b-chat-composer__attachment").waitFor();
      await stop();
      await waitInPage(page, "the recording is inserted", () => !document.querySelector(".assistant-pwa-recording"));
      await settled(page);
      expect(await now(page)).toEqual(all(`${TYPED}\n\n${SPOKEN}`));
      await inHarness(page, (harness) => harness.release());
      await settled(page);
      await passTime(page);
      expect(await now(page)).toEqual(all(`${TYPED}\n\n${SPOKEN}`));
      expect(await storedParts(page)).toEqual(["text", "upload"]);
    } finally {
      await context.close();
    }
  }, 30_000);

  for (const heard of [true, false])
    test.concurrent(`a recording does not replace what another device stored meanwhile, ${heard ? "which the phone knows" : "of which the phone knows nothing"}`, async () => {
      const context = await newContext();
      const page = await open(context, `${CHAT}&record=1`);
      try {
        const stop = await recording(page);
        await holdSave(page, `${DRAFT}:answer`, stop);
        await inHarness(page, (harness) => harness.elsewhere("pflege", "Text vom Computer"));
        if (heard) await inHarness(page, (harness) => harness.hear("pflege"));
        await settled(page);
        await release(page);
        await waitInPage(page, "the recording is inserted or refused", () => {
          const recording = document.querySelector(".assistant-pwa-recording");
          return !recording || recording.querySelector("[role=alert]");
        });
        await passTime(page);
        expect(await now(page)).toEqual(all("Text vom Computer"));
        expect(await page.locator(".assistant-pwa-recording [role=alert]").textContent()).toContain(
          "Das Diktat konnte nicht eingefügt werden.",
        );

        await page.locator(".assistant-pwa-recording button").first().click();
        await page.getByRole("menuitem", { name: "Erneut versuchen" }).click();
        await page.locator(".assistant-pwa-recording").waitFor({ state: "detached" });
        await passTime(page);
        expect(await now(page)).toEqual(all(`Text vom Computer\n\n${SPOKEN}`));
      } finally {
        await context.close();
      }
    }, 30_000);

  test.concurrent("a text that is left for the list is stored with its own version, and both texts are shown later", async () => {
    const context = await newContext();
    const page = await open(context, "screen=start");
    const openChat = async () => {
      await page.click("a[href='/pwa/assistant/c/messe']");
      await page.waitForURL(/\/c\/messe$/);
      await page.locator(".assistant-pwa-chat__composer textarea:visible").waitFor();
      await page.locator(".assistant-pwa-chat-skeleton").waitFor({ state: "detached" });
    };
    try {
      await openChat();
      await holdSave(page, "PUT /api/ai/conversations/messe/draft:answer", async () => {
        await field(page).fill(TYPED);
        await passTime(page);
      });
      await field(page).fill(TYPED + MORE);
      await page.goBack();
      await page.locator(".assistant-pwa-row").first().waitFor();
      await inHarness(page, (harness) => harness.elsewhere("messe", "Text vom Computer"));
      await inHarness(page, (harness) => harness.hear("messe"));
      await release(page);
      await passTime(page);
      expect(await inHarness(page, (harness) => harness.stored("messe"))).toBe("Text vom Computer");
      await openChat();
      await card(page).waitFor();
      expect(await field(page).inputValue()).toBe(TYPED + MORE);
      expect(await page.locator("body").innerText()).toContain("Text vom Computer");
    } finally {
      await context.close();
    }
  }, 30_000);
});
