import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, settled, waitInPage } from "../../../../../../packages/ui/test/browser";
import { answerDraftRoom } from "./mail-draft-room.test-fixture";
import { MAIL_V2_PATH, mailV2Suite, rowLink } from "./mail-v2-suite.test-fixture";

/**
 * On a phone the text of an opened message comes first; the reply editor nobody sees yet is set up after it (#7382).
 * Whoever taps Reply before that writes into a plain field until the editor takes the text over. Each test holds the
 * text's height or the reply's first answer back, so the moment between the two lasts as long as the test needs it.
 */
const suite = mailV2Suite();
const { open, errorsOf } = suite;

const EDITOR = '.reply [data-mail-reply-box="mail"] .cm-content';
/** Where words that no draft has yet are kept on this device. */
const KEPT = "cloud:user:user-mira:mail:reply-box:Box001:Demo01:pending";
const FIRST = ".reply .mail-first-words textarea";
const LIMIT_MS = 3_000;

type Room = Awaited<ReturnType<typeof answerDraftRoom>>;

/** Keeps the heights that the message frames report from the page until `letTextStand`. */
const holdText = () => {
  if (window !== window.top) return;
  const held: MessageEvent[] = [];
  let holding = true;
  window.addEventListener(
    "message",
    (event) => {
      if (!holding || event.data?.source !== "cloud-mail-message" || event.data.type !== "height") return;
      event.stopImmediatePropagation();
      held.push(event);
    },
    true,
  );
  Object.assign(window, {
    letTextStand: () => {
      holding = false;
      for (const { data, source } of held) window.dispatchEvent(new MessageEvent("message", { data, source }));
    },
  });
};
const letTextStand = (page: Page) => page.evaluate(() => (window as unknown as { letTextStand: () => void }).letTextStand());

/** Opens a page and counts the replies it prepares; `hold` keeps their answers until `release`. */
const openPhone = async (
  options: { path?: string; width?: number; text?: "held"; hold?: boolean; stored?: Record<string, string>; fail?: number } = {},
) => {
  const seeds: number[] = [];
  let failures = options.fail ?? 0;
  const answer = Promise.withResolvers<void>();
  if (!options.hold) answer.resolve();
  let room: Room | undefined;
  const page = await open(`${MAIL_V2_PATH}${options.path ?? "?conversation=Demo01"}`, options.width ?? 390, undefined, async (page) => {
    room = await answerDraftRoom(page, { mode: "lock" });
    if (options.text === "held") await page.addInitScript(holdText);
    if (options.stored)
      await page.addInitScript((stored) => {
        for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
      }, options.stored);
    await page.route("**/draft-seeds", async (route) => {
      seeds.push(performance.now());
      await answer.promise;
      if (failures-- > 0) return route.fulfill({ status: 503, json: { message: "Bitte später noch einmal." } });
      await route.fallback();
    });
  });
  if (!room) throw new Error("The draft's API was not set up");
  return { page, room, seeds, release: () => answer.resolve() };
};
const tapReply = (page: Page) => page.locator(".mail-start").getByRole("button", { name: "Antworten", exact: true }).click();
const written = (page: Page) =>
  page
    .locator(EDITOR)
    .first()
    .evaluate((content) =>
      [...content.querySelectorAll(".cm-line")]
        .map((line) => {
          const copy = line.cloneNode(true) as HTMLElement;
          for (const hint of copy.querySelectorAll(".cm-placeholder")) hint.remove();
          return copy.textContent ?? "";
        })
        .join("\n"),
    );
const editorHasFocus = (page: Page) =>
  waitInPage(page, "the caret in the reply's editor", () =>
    Boolean(document.activeElement?.matches('.reply [data-mail-reply-box="mail"] .cm-content')),
  );
const editorStands = (page: Page) => page.locator(EDITOR).first().waitFor({ state: "attached" });
const untilStored = async (room: Room, body: string) => {
  const deadline = performance.now() + 10_000;
  while (performance.now() < deadline && room.content()?.body !== body) await Bun.sleep(25);
  expect(room.content()?.body).toBe(body);
};
const createdDrafts = (room: Room) => room.calls.filter((call) => call === "POST /draft-seeds/materialize").length;
/** Where the message below the reply begins; the editor that replaces the first field must not move it. */
const messageTop = (page: Page) => page.locator(".mail-stream").evaluate((stream) => stream.getBoundingClientRect().top + window.scrollY);
const places = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".mail-start button, .mail-stream")].map((element) => {
      const { x, y, width } = element.getBoundingClientRect();
      return [x, y, width].map(Math.round).join(" ");
    }),
  );

describe("the reply editor of a phone comes after the text", () => {
  test("nothing of it is set up before the text stands, and nothing moves when it is", async () => {
    const { page, seeds } = await openPhone({ text: "held" });
    try {
      await page.locator(".mail-start").waitFor();
      // fixed wait: the editor that comes too early would ask for its reply right away
      await page.waitForTimeout(700);
      expect(seeds).toHaveLength(0);
      expect(await page.locator(EDITOR).count()).toBe(0);
      await letTextStand(page);
      await settled(page);
      const before = await places(page);
      await editorStands(page);
      expect(await places(page)).toEqual(before);
      expect(seeds).toHaveLength(1);
      await tapReply(page);
      await editorHasFocus(page);
      expect(await page.locator(FIRST).count()).toBe(0);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a text that never reports holds the editor back three seconds at most", async () => {
    const opened = performance.now();
    const { page, seeds } = await openPhone({ text: "held" });
    try {
      await editorStands(page);
      expect(seeds).toHaveLength(1);
      expect(seeds[0]! - opened).toBeGreaterThan(LIMIT_MS - 100);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the desktop and the chat set it up at once, also when a phone turns wide meanwhile", async () => {
    const wide = await openPhone({ text: "held", width: 1440 });
    try {
      await editorStands(wide.page);
      expect(wide.seeds).toHaveLength(1);
    } finally {
      await wide.page.close();
    }
    for (const change of ["wide", "chat"] as const) {
      const { page, seeds } = await openPhone({ text: "held" });
      try {
        await page.locator(".mail-start").waitFor();
        if (change === "wide") await page.setViewportSize({ width: 1280, height: 844 });
        else await page.getByRole("button", { name: "Chatansicht", exact: true }).click();
        await page.locator(EDITOR).first().waitFor({ state: "attached", timeout: 2_000 });
        expect(seeds).toHaveLength(1);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  test("words kept on this device come back at once", async () => {
    const stored = { [KEPT]: "Noch nicht gespeichert" };
    const { page } = await openPhone({ text: "held", stored });
    try {
      await page.locator(EDITOR).first().waitFor();
      await waitInPage(page, "the kept words", () =>
        Boolean(document.querySelector('.reply [data-mail-reply-box="mail"] .cm-content')?.textContent?.includes("Noch nicht gespeichert")),
      );
    } finally {
      await page.close();
    }
  }, 60_000);
});

describe("the first words of a reply on a phone", () => {
  test("what is typed, pasted and corrected between the tap and the editor arrives once, in order, with the caret", async () => {
    const { page, room, seeds, release } = await openPhone({ text: "held", hold: true });
    try {
      await page.evaluate(() => {
        Object.assign(window, { focusInTap: null });
        document.addEventListener("click", () => {
          Object.assign(window, { focusInTap: document.activeElement?.localName });
        });
      });
      await tapReply(page);
      // A phone opens its keyboard only for a focus set within the tap.
      expect(await page.evaluate(() => Reflect.get(window, "focusInTap"))).toBe("textarea");
      await page.keyboard.type("Guten Tagg");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Enter");
      await page.keyboard.type("KW 49 passt");
      await page.keyboard.press("Shift+Home");
      await page.keyboard.press("ControlOrMeta+c");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Enter");
      await page.keyboard.press("ControlOrMeta+v");
      for (let step = 0; step < "passt".length; step++) await page.keyboard.press("ArrowLeft");
      expect(seeds).toHaveLength(1);
      await settled(page);
      const below = await messageTop(page);
      release();
      await page.keyboard.type("uns gut, ", { delay: 15 });
      await editorHasFocus(page);
      await page.keyboard.type("Montag ");
      const text = "Guten Tag\nKW 49 passt\nKW 49 uns gut, Montag passt";
      expect(await written(page)).toBe(text);
      await settled(page);
      expect(Math.abs((await messageTop(page)) - below)).toBeLessThanOrEqual(1);
      await untilStored(room, text);
      expect(createdDrafts(room)).toBe(1);
      expect(await page.evaluate((kept) => localStorage.getItem(kept), KEPT)).toBeNull();
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test("sixty characters of a fast typist arrive in order, wherever the editor comes in between", async () => {
    const text = "Vielen Dank, der Termin am Montag passt uns gut, bis dann 123";
    for (const pause of [0, 120, 300]) {
      const { page, room, release } = await openPhone({ hold: true });
      try {
        await tapReply(page);
        const typing = page.keyboard.type(text, { delay: 8 });
        // fixed wait: where in the text the editor comes in is what differs between the rounds
        await Bun.sleep(pause);
        release();
        await typing;
        await editorHasFocus(page);
        expect(await written(page)).toBe(text);
        await untilStored(room, text);
        expect(createdDrafts(room)).toBe(1);
      } finally {
        release();
        await page.close();
      }
    }
  }, 120_000);

  test.skipIf(browserName !== "chromium")(
    "a word that is still composed keeps the field, and stays whole when it takes too long",
    async () => {
      for (const end of ["finished", "left open"] as const) {
        const { page, room, release } = await openPhone({ hold: true });
        try {
          await tapReply(page);
          const input = await page.context().newCDPSession(page);
          await page.keyboard.type("Hallo ");
          await input.send("Input.imeSetComposition", { text: "Fr", selectionStart: 2, selectionEnd: 2 });
          release();
          for (const word of ["Fra", "Frau"]) {
            // fixed wait: a person goes on writing the word while the editor is ready to come
            await page.waitForTimeout(400);
            await input.send("Input.imeSetComposition", { text: word, selectionStart: word.length, selectionEnd: word.length });
            expect(await page.locator(FIRST).inputValue()).toBe(`Hallo ${word}`);
          }
          if (end === "finished") await input.send("Input.insertText", { text: "Frau" });
          await editorHasFocus(page);
          await page.keyboard.type(" Lind");
          expect(await written(page)).toBe("Hallo Frau Lind");
          await untilStored(room, "Hallo Frau Lind");
          expect(errorsOf.get(page)).toEqual([]);
        } finally {
          release();
          await page.close();
        }
      }
    },
    60_000,
  );

  test("a reply that cannot be prepared keeps the words and takes them along on the next try", async () => {
    const { page, room, release } = await openPhone({ hold: true, fail: 1 });
    try {
      await tapReply(page);
      await page.keyboard.type("Guten Tag");
      release();
      const retry = page.locator('.reply [data-mail-reply-box="pending"]').getByRole("button");
      await retry.waitFor();
      await page.locator(FIRST).click();
      await page.keyboard.type(" Herr Brandt");
      await retry.click();
      await editorStands(page);
      expect(await written(page)).toBe("Guten Tag Herr Brandt");
      await untilStored(room, "Guten Tag Herr Brandt");
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test("whoever leaves before the editor stands finds the words again, and the next message gets none of them", async () => {
    const { page, room, seeds, release } = await openPhone({ path: "", hold: true });
    try {
      await rowLink(page, "Holzwerk Brandt").click();
      await tapReply(page);
      await page.keyboard.type("Guten Tag");
      await page.goBack();
      await page.locator(".mail-start").waitFor({ state: "detached" });
      await rowLink(page, "Jonas Hartwig").click();
      await page.waitForURL(/conversation=Demo02/);
      await page.locator(".mail-start").waitFor();
      release();
      await editorStands(page);
      expect(await written(page)).toBe("");
      await page.locator(".mail-start").waitFor({ state: "visible" });
      expect(room.content()).toBeUndefined();
      expect(seeds).toHaveLength(2);
      await page.goBack();
      await page.locator(".mail-start").waitFor({ state: "detached" });
      await rowLink(page, "Holzwerk Brandt").click();
      await page.locator(EDITOR).first().waitFor();
      await untilStored(room, "Guten Tag");
      expect(await written(page)).toBe("Guten Tag");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test("a message that is left while its text is on the way prepares no reply", async () => {
    const { page, seeds } = await openPhone({ path: "", text: "held" });
    try {
      await rowLink(page, "Holzwerk Brandt").click();
      await page.locator(".mail-start").waitFor();
      await page.goBack();
      await page.locator(".mail-start").waitFor({ state: "detached" });
      await letTextStand(page);
      // fixed wait: longer than the editor would have waited for the text
      await page.waitForTimeout(LIMIT_MS + 500);
      expect(seeds).toHaveLength(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Forward and the internal note end the wait", async () => {
    for (const name of ["Weiterleiten", "Interne Notiz"]) {
      const { page, seeds } = await openPhone({ text: "held" });
      try {
        await page.locator(".mail-start").getByRole("button", { name, exact: true }).click();
        const place = name === "Weiterleiten" ? "[data-mail-compose-window]" : '[data-mail-reply-box="note"] textarea:focus';
        await page.locator(place).first().waitFor();
        if (name !== "Weiterleiten") await editorStands(page);
        expect(seeds).toHaveLength(1);
        expect(await page.locator(FIRST).count()).toBe(0);
      } finally {
        await page.close();
      }
    }
  }, 60_000);
});
