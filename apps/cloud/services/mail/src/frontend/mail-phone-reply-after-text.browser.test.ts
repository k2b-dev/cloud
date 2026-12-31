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
/** Where text typed while an earlier reply waits to send is kept on this device. */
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
/**
 * Keeps the timer that sets the editor up without the text from running, so an editor that appears did not need it, on
 * a machine of any speed. `runLimit` runs it, unless the page has cleared it meanwhile.
 */
const holdLimit = (limit: number) => {
  if (window !== window.top) return;
  const { setTimeout: set, clearTimeout: clear } = window;
  const held = new Map<number, () => void>();
  let count = 0;
  const hold = (run: TimerHandler, delay?: number, ...values: unknown[]) => {
    if (delay !== limit || typeof run !== "function") return set(run, delay, ...values);
    // Its number comes from a timer that does nothing.
    const id = set(() => undefined, delay);
    held.set(id, () => run(...values));
    count++;
    return id;
  };
  const drop = (id?: number) => {
    if (id !== undefined) held.delete(id);
    clear(id);
  };
  Object.assign(window, {
    setTimeout: hold,
    clearTimeout: drop,
    limitsHeld: () => count,
    runLimit: () => {
      for (const run of held.values()) run();
    },
  });
};
/** How many timers of that length were held; none means that the page waits with another one now. */
const limitsHeld = (page: Page) => page.evaluate(() => (window as unknown as { limitsHeld: () => number }).limitsHeld());
const letTextStand = (page: Page) => page.evaluate(() => (window as unknown as { letTextStand: () => void }).letTextStand());

/** Opens a page and counts the replies it prepares; `hold` keeps their answers until `release`. */
const openPhone = async (
  options: {
    path?: string;
    width?: number;
    /** `held`: the text does not stand until `letTextStand`, and no time limit ends the wait for it. */
    text?: "held" | "held, with the limit";
    hold?: boolean;
    stored?: Record<string, string>;
    fail?: number;
    beside?: Page;
  } = {},
) => {
  const seeds: number[] = [];
  const answered: string[] = [];
  let failures = options.fail ?? 0;
  const answer = Promise.withResolvers<void>();
  if (!options.hold) answer.resolve();
  let room: Room | undefined;
  const setup = async (page: Page) => {
    room = await answerDraftRoom(page, { mode: "lock" });
    if (options.text) await page.addInitScript(holdText);
    if (options.text === "held") await page.addInitScript(holdLimit, LIMIT_MS);
    if (options.stored)
      await page.addInitScript((stored) => {
        for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
      }, options.stored);
    await page.route("**/draft-seeds", async (route) => {
      seeds.push(performance.now());
      const { intent, sourceMessageId } = route.request().postDataJSON().origin.input;
      answered.push(`${intent} ${sourceMessageId}`);
      await answer.promise;
      if (failures-- > 0) return route.fulfill({ status: 503, json: { message: "Bitte später noch einmal." } });
      if (!options.path?.includes("forwarded=1")) return route.fallback();
      try {
        // The page's server names the customer for every message. Here the newest one is from the team, as Mail decides it.
        const response = await route.fetch();
        const seed = await response.json();
        const team = [{ name: "Team", address: "team@solberg-kramer.example" }];
        const to = intent === "forward" ? [] : sourceMessageId === "DemoMsg3" ? team : seed.content.to;
        await route.fulfill({ response, json: { ...seed, id: crypto.randomUUID(), content: { ...seed.content, to } } });
      } catch (error) {
        // A test can end while a reply that nobody waits for any more is still on its way.
        if (page.isClosed()) return;
        await page.waitForEvent("close", { timeout: 2_000 }).catch((stillOpen) => {
          throw new AggregateError([error, stillOpen], "The reply's answer failed on a page that stays open");
        });
      }
    });
  };
  const path = `${MAIL_V2_PATH}${options.path ?? "?conversation=Demo01"}`;
  const page = await open(path, options.width ?? 390, undefined, setup, options.beside);
  if (!room) throw new Error("The draft's API was not set up");
  return { page, room, seeds, answered, release: () => answer.resolve() };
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
/** Records in every frame from now on where the message below the open reply begins. */
const watchMessage = (page: Page) =>
  page.evaluate(() => {
    const tops: number[] = [];
    Object.assign(window, { messageTops: tops });
    const frame = () => {
      const open = document.querySelector(".reply [data-mail-reply-box]")?.checkVisibility();
      const stream = document.querySelector(".mail-stream");
      if (open && stream) tops.push(Math.round(stream.getBoundingClientRect().top + window.scrollY));
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
/** The places the message had, each once. */
const messageTops = (page: Page) => page.evaluate(() => [...new Set(Reflect.get(window, "messageTops") as number[])]);
/** The signature comes after the editor; two more frames then show what it moved. */
const signatureStands = async (page: Page) => {
  await page.locator(".reply [data-mail-draft-signature]").getByText("Tischlerei Solberg & Kramer").waitFor();
  await settled(page);
};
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
    const { page, seeds } = await openPhone({ text: "held, with the limit" });
    try {
      await editorStands(page);
      expect(seeds).toHaveLength(1);
      expect(seeds[0]! - opened).toBeGreaterThan(LIMIT_MS - 100);
    } finally {
      await page.close();
    }
  }, 60_000);

  for (const [name, width, change] of [
    ["the desktop", 1440, undefined],
    ["a phone that turns wide meanwhile", 390, (page: Page) => page.setViewportSize({ width: 1280, height: 844 })],
    ["the chat", 390, (page: Page) => page.getByRole("button", { name: "Chatansicht", exact: true }).click()],
  ] as const)
    test(`${name} sets it up without the text`, async () => {
      const { page, seeds } = await openPhone({ text: "held", width });
      try {
        await page.locator(".mail-start").waitFor();
        if (change) {
          expect(await limitsHeld(page)).toBeGreaterThan(0);
          expect(seeds).toHaveLength(0);
          await change(page);
        }
        await editorStands(page);
        expect(seeds).toHaveLength(1);
      } finally {
        await page.close();
      }
    }, 60_000);

  test("text that an earlier reply held back comes back at once", async () => {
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
      release();
      await page.keyboard.type("uns gut, ", { delay: 15 });
      await editorHasFocus(page);
      await page.keyboard.type("Montag ");
      const text = "Guten Tag\nKW 49 passt\nKW 49 uns gut, Montag passt";
      expect(await written(page)).toBe(text);
      await untilStored(room, text);
      expect(createdDrafts(room)).toBe(1);
      expect(await page.evaluate((kept) => localStorage.getItem(kept), KEPT)).toBeNull();
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test("a second tap, the Tab key and a tap on the recipient leave the caret in the reply, before and after the editor", async () => {
    for (const away of ["second tap", "Tab", "recipient"] as const) {
      const { page, room, release } = await openPhone({ hold: true });
      try {
        const reply = page.locator(".mail-start").getByRole("button", { name: "Antworten", exact: true });
        const box = await reply.boundingBox();
        if (!box) throw new Error("Reply has no place");
        const tap = () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await tap();
        await page.locator(FIRST).waitFor();
        if (away === "second tap") await tap();
        else if (away === "Tab") await page.keyboard.press("Tab");
        else await page.locator(".reply .mail-first-words .mail-target").click();
        await page.keyboard.type("Hallo ");
        expect(await page.locator(FIRST).inputValue()).toBe("Hallo ");
        // The focus is elsewhere again at the moment the editor comes.
        if (away === "Tab") await page.keyboard.press("Tab");
        else await page.evaluate(() => (document.activeElement as HTMLElement).blur());
        release();
        await editorHasFocus(page);
        await page.keyboard.type("Welt");
        expect(await written(page)).toBe("Hallo Welt");
        await untilStored(room, "Hallo Welt");
      } finally {
        release();
        await page.close();
      }
    }
  }, 60_000);

  for (const width of [390, 1440])
    test(`a double tap on Reply, Forward or Internal note chooses nothing else at ${width} px, also when the editor stands already`, async () => {
      for (const [name, taps] of [
        ["Antworten", 2],
        ["Antworten", 3],
        ["Weiterleiten", 2],
        ["Interne Notiz", 2],
      ] as const) {
        const { page } = await openPhone({ width });
        try {
          await editorStands(page);
          const box = await page.locator(".mail-start").getByRole("button", { name, exact: true }).boundingBox();
          if (!box) throw new Error(`${name} has no place`);
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { clickCount: taps });
          const note = '.reply [data-mail-reply-box="note"] textarea';
          const text = { Antworten: EDITOR, Weiterleiten: "[data-mail-compose-window] .cm-content", "Interne Notiz": note }[name];
          await page.locator(`${text}:focus`).first().waitFor();
          await page.keyboard.type("Hallo");
          if (name === "Interne Notiz") expect(await page.locator(note).inputValue()).toBe("Hallo");
          else expect(await page.locator(text).first().innerText()).toStartWith("Hallo");
          expect(await page.locator(note).count()).toBe(name === "Interne Notiz" ? 1 : 0);
          expect(await page.getByRole("button", { name: "Zusammenfassung speichern" }).count()).toBe(0);
        } finally {
          await page.close();
        }
      }
    }, 60_000);

  for (const width of [390, 1440])
    test(`a press on a way to answer counts once something is written, however quick it comes, at ${width} px`, async () => {
      for (const [open, typed, choose, chosen] of [
        ["Interne Notiz", "Notiz", "Zusammenfassung", "summary"],
        ["Interne Notiz", "", "Zusammenfassung", "note"],
        ["Antworten", "Hallo", "Interne Notiz", "note"],
        ["Antworten", "", "Interne Notiz", "reply"],
      ] as const) {
        const { page, release } = await openPhone({ width });
        try {
          await editorStands(page);
          // Both taps in one task: no machine is quicker, so the time between them never decides.
          await page.evaluate(
            ({ open, typed, choose }) => {
              const tap = (place: string, name: string) => {
                const buttons = [...document.querySelectorAll<HTMLElement>(`${place} button`)];
                const button = buttons.find((one) => (one.getAttribute("aria-label") ?? one.textContent)?.trim() === name);
                if (!button) throw new Error(`${place} has no ${name}`);
                button.focus();
                button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientX: 90, clientY: 150 }));
              };
              tap(".mail-start", open);
              const box = open === "Antworten" ? "mail" : "note";
              const field = document.querySelector<HTMLElement>(`.reply [data-mail-reply-box="${box}"] :is(.cm-content, textarea)`);
              if (!field) throw new Error("Nothing to write in");
              field.focus();
              if (typed) document.execCommand("insertText", false, typed);
              tap(".reply .mail-reply-modes", choose);
            },
            { open, typed, choose },
          );
          await settled(page);
          const note = page.locator('.reply [data-mail-reply-box="note"]');
          const shown = !(await note.isVisible())
            ? "reply"
            : (await note.getByRole("button", { name: "Zusammenfassung speichern" }).count())
              ? "summary"
              : "note";
          expect({ open, typed, choose, shown }).toEqual({ open, typed, choose, shown: chosen });
          // The caret is where the person writes, also after a tap that chose nothing.
          if (!typed)
            await page.locator(`${open === "Antworten" ? EDITOR : '.reply [data-mail-reply-box="note"] textarea'}:focus`).waitFor();
        } finally {
          release();
          await page.close();
        }
      }
    }, 60_000);

  for (const [choice, intent, name] of [
    ["the Reply button", "reply", "Holzwerk Brandt"],
    ["Reply all in the menu", "reply_all", "Holzwerk Brandt +1"],
  ] as const)
    test(`${choice} of an older message names its people from the first frame on, also after a failed try`, async () => {
      for (const reply of ["on its way", "failed"] as const) {
        // Two failures: the reply to the newest message, which Mail prepares by itself, and the one asked for.
        const { page, seeds, answered, release } = await openPhone({
          path: "?conversation=Demo01&forwarded=1&oldestCopy=1",
          hold: true,
          fail: reply === "failed" ? 2 : 0,
        });
        try {
          while (seeds.length === 0) await Bun.sleep(25);
          // The newest message is from "Team".
          expect(await page.locator(".reply").getAttribute("aria-label")).toBe("Antwort an Team");
          const oldest = page.locator('[data-letter="DemoMsg1"]');
          await page.evaluate(() => {
            const names = new Set<string>();
            Object.assign(window, { names });
            const frame = () => {
              const field = document.querySelector(".reply .mail-first-words .mail-target");
              if (field) names.add(`${field.textContent} | ${field.closest(".reply")?.getAttribute("aria-label")}`);
              requestAnimationFrame(frame);
            };
            requestAnimationFrame(frame);
          });
          if (intent === "reply") await oldest.getByRole("button", { name: "Antworten", exact: true }).click();
          else {
            await oldest.getByRole("button", { name: "Nachrichtenaktionen" }).click();
            await page.getByRole("menuitem", { name: "Allen antworten", exact: true }).click();
          }
          await page.locator(FIRST).waitFor();
          await settled(page);
          await page.locator(FIRST).click();
          await page.keyboard.type("Guten Tag");
          release();
          if (reply === "failed") {
            const retry = page.locator('.reply [data-mail-reply-box="pending"]').getByRole("button");
            await retry.waitFor();
            await settled(page);
            await retry.click();
          }
          await editorHasFocus(page);
          expect(await written(page)).toBe("Guten Tag");
          const names = await page.evaluate(() => [...(Reflect.get(window, "names") as Set<string>)]);
          expect({ reply, names }).toEqual({ reply, names: [`An ${name} | Antwort an Holzwerk Brandt`] });
          expect(await page.locator(".reply .mail-target strong").innerText()).toBe("Holzwerk Brandt");
          expect(await page.locator(".reply").getAttribute("aria-label")).toBe("Antwort an Holzwerk Brandt");
          const asked = `${intent} DemoMsg1`;
          expect(answered).toEqual(["reply DemoMsg3", asked, ...(reply === "failed" ? [asked] : [])]);
        } finally {
          release();
          await page.close();
        }
      }
    }, 60_000);

  test("whoever goes on writing in another field stays there", async () => {
    const { page, room, release } = await openPhone({ hold: true });
    try {
      await tapReply(page);
      await page.keyboard.type("Hallo");
      await page.evaluate(() => {
        const other = document.createElement("input");
        other.id = "other-field";
        document.body.append(other);
        other.focus();
      });
      release();
      await editorStands(page);
      await page.keyboard.type("Suche");
      expect(await page.locator("#other-field").inputValue()).toBe("Suche");
      expect(await written(page)).toBe("Hallo");
      await untilStored(room, "Hallo");
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  for (const signature of ["late", "none"] as const)
    test(`the message below keeps its place in every frame, with ${signature === "late" ? "a signature that comes late" : "no signature"}`, async () => {
      for (const layout of ["phone", "turned wide"] as const) {
        const { page, release } = await openPhone({ hold: true });
        try {
          if (signature === "late")
            await page.route("**/Box001/compose-signature", async (route) => {
              await Bun.sleep(300);
              await route.fallback();
            });
          else await page.route("**/Box001/compose-templates", (route) => route.fulfill({ json: [] }));
          await page.locator(".mail-start").waitFor();
          await settled(page);
          await watchMessage(page);
          await tapReply(page);
          await page.keyboard.type("Guten Tag");
          if (layout === "turned wide") {
            await page.keyboard.press("Enter");
            await page.setViewportSize({ width: 1440, height: 900 });
            await settled(page);
            await watchMessage(page);
          }
          release();
          await editorHasFocus(page);
          if (signature === "late") await signatureStands(page);
          // fixed wait: a late part of the editor would move the message only now
          await page.waitForTimeout(500);
          const tops = await messageTops(page);
          expect({ layout, tops }).toEqual({ layout, tops: tops.slice(0, 1) });
        } finally {
          release();
          await page.close();
        }
      }
    }, 60_000);

  test("the first field shows all its lines when the phone turns, also when the reply cannot be prepared", async () => {
    for (const reply of ["on its way", "failed"] as const) {
      const { page, room, release } = await openPhone({ hold: true, fail: reply === "failed" ? 1 : 0 });
      try {
        await tapReply(page);
        for (const line of ["Zeile eins", "zwei", "drei"]) {
          await page.keyboard.type(line);
          if (line !== "drei") await page.keyboard.press("Enter");
        }
        const retry = page.locator('.reply [data-mail-reply-box="pending"]').getByRole("button");
        if (reply === "failed") {
          release();
          await retry.waitFor();
        }
        for (const width of [1180, 390, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          await settled(page);
          const look = await page.locator(FIRST).evaluate((field) => {
            const style = getComputedStyle(field);
            const own = field.getBoundingClientRect();
            const around = field.closest(".mail-first-words")!.getBoundingClientRect();
            return {
              wide: Math.round(around.width - own.width),
              hidden: field.scrollHeight - field.clientHeight,
              room: own.height - 3 * Number.parseFloat(style.lineHeight) > 100,
              frame: `${style.borderTopWidth} ${style.outlineStyle} ${style.resize}`,
            };
          });
          expect(look).toEqual({ wide: 0, hidden: 0, room: true, frame: "0px none none" });
        }
        if (reply === "failed") await retry.click();
        else release();
        await editorStands(page);
        expect(await written(page)).toBe("Zeile eins\nzwei\ndrei");
        await untilStored(room, "Zeile eins\nzwei\ndrei");
      } finally {
        release();
        await page.close();
      }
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

  // The newest message is from the team, the oldest from the customer: words for the one must never reach the other.
  const TWO_PEOPLE = "?conversation=Demo01&forwarded=1";
  const letter = (page: Page, id: string) => page.locator(`[data-letter="${id}"]`);
  const replyTo = (page: Page, id: string) => letter(page, id).getByRole("button", { name: "Antworten", exact: true }).click();
  const notice = (page: Page) => page.locator(".reply [data-mail-reply-switch-failed]");
  const OTHER_OPEN = "Der vorhandene Entwurf bezieht sich auf eine andere Nachricht";
  /** What this device keeps of the words, under any name. */
  const onDevice = (page: Page) => page.evaluate(() => JSON.stringify({ ...localStorage }));
  const toCustomer = async (page: Page, room: Room) => {
    await untilStored(room, "Nur für Brandt");
    expect(recipients(room)).toEqual(["einkauf@holzwerk-brandt.example"]);
    expect(room.content()?.subject).toStartWith("Re:");
    expect(await page.locator(".reply .mail-target strong").innerText()).toBe("Holzwerk Brandt");
  };
  const recipients = (room: Room) => room.content()?.to.map((to) => to.address);
  const retryButton = (page: Page) => page.locator('.reply [data-mail-reply-box="pending"]').getByRole("button");

  test("whoever leaves or reloads before the editor stands loses the first words, and no reply gets them", async () => {
    for (const way of ["closed and opened again", "reloaded", "failed and reloaded"] as const) {
      const { page, room, seeds, release } = await openPhone({
        path: way === "closed and opened again" ? "" : TWO_PEOPLE,
        hold: true,
        fail: way === "failed and reloaded" ? 2 : 0,
      });
      try {
        if (way === "closed and opened again") await rowLink(page, "Holzwerk Brandt").click();
        while (seeds.length === 0) await Bun.sleep(25);
        await replyTo(page, "DemoMsg1");
        await page.keyboard.type("Nur für Brandt");
        if (way === "closed and opened again") {
          await page.goBack();
          await page.locator(".mail-start").waitFor({ state: "detached" });
          expect(await onDevice(page)).not.toContain("Nur für Brandt");
          await rowLink(page, "Holzwerk Brandt").click();
        } else {
          if (way === "failed and reloaded") {
            release();
            await retryButton(page).waitFor();
          }
          expect(await onDevice(page)).not.toContain("Nur für Brandt");
          await page.reload();
        }
        release();
        await editorStands(page);
        await settled(page);
        expect({ way, text: await written(page), copies: await page.locator("[data-mail-reply-meanwhile]").count() }).toEqual({
          way,
          text: "",
          copies: 0,
        });
        expect(room.content()).toBeUndefined();
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        release();
        await page.close();
      }
    }
  }, 60_000);

  for (const choice of ["Reply", "Forward"] as const)
    test(`${choice} on another message leaves the started reply, its words and its recipient as they are`, async () => {
      for (const reply of ["on its way", "failed"] as const) {
        const { page, room, seeds, answered, release } = await openPhone({
          path: TWO_PEOPLE,
          hold: true,
          fail: reply === "failed" ? 2 : 0,
        });
        try {
          while (seeds.length === 0) await Bun.sleep(25);
          await replyTo(page, "DemoMsg1");
          await page.keyboard.type("Nur für Brandt");
          if (reply === "failed") {
            release();
            await retryButton(page).waitFor();
          }
          if (choice === "Reply") await replyTo(page, "DemoMsg3");
          else {
            await letter(page, "DemoMsg3").getByRole("button", { name: "Nachrichtenaktionen" }).click();
            await page.getByRole("menuitem", { name: "Weiterleiten", exact: true }).click();
          }
          await notice(page).getByText(OTHER_OPEN).waitFor();
          expect(await page.locator(FIRST).inputValue()).toBe("Nur für Brandt");
          expect(await page.locator(".reply .mail-first-words .mail-target").textContent()).toBe("An Holzwerk Brandt");
          expect(await onDevice(page)).not.toContain("Nur für Brandt");
          if (reply === "failed") await retryButton(page).click();
          else release();
          await editorStands(page);
          await toCustomer(page, room);
          expect(await page.locator("[data-mail-compose-window]").count()).toBe(0);
          const asked = "reply DemoMsg1";
          expect(answered).toEqual(["reply DemoMsg3", asked, ...(reply === "failed" ? [asked] : [])]);
          expect(errorsOf.get(page)).toEqual([]);
        } finally {
          release();
          await page.close();
        }
      }
    }, 60_000);

  test("Reply all on the same message takes the words along and names everyone", async () => {
    const { page, seeds, answered, release } = await openPhone({ path: `${TWO_PEOPLE}&oldestCopy=1`, hold: true });
    try {
      while (seeds.length === 0) await Bun.sleep(25);
      await replyTo(page, "DemoMsg1");
      await page.keyboard.type("Nur für Brandt");
      await letter(page, "DemoMsg1").getByRole("button", { name: "Nachrichtenaktionen" }).click();
      await page.getByRole("menuitem", { name: "Allen antworten", exact: true }).click();
      expect(await page.locator(".reply .mail-first-words .mail-target").textContent()).toBe("An Holzwerk Brandt +1");
      expect(await page.locator(FIRST).inputValue()).toBe("Nur für Brandt");
      release();
      await editorStands(page);
      await page.locator(FIRST).waitFor({ state: "detached" });
      expect(await written(page)).toBe("Nur für Brandt");
      expect(answered).toEqual(["reply DemoMsg3", "reply DemoMsg1", "reply_all DemoMsg1"]);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test("the chat view keeps the first words", async () => {
    const { page, room, seeds, release } = await openPhone({ path: TWO_PEOPLE, hold: true });
    try {
      while (seeds.length === 0) await Bun.sleep(25);
      await replyTo(page, "DemoMsg1");
      await page.keyboard.type("Nur für Brandt");
      await page.getByRole("button", { name: "Chatansicht", exact: true }).click();
      await page.locator(".mail-rp[data-chat]").waitFor();
      expect(await page.locator(FIRST).inputValue()).toBe("Nur für Brandt");
      release();
      await editorStands(page);
      await toCustomer(page, room);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test("a Reply all that is answered late leaves the words for another person where they are", async () => {
    const { page, room, release } = await openPhone({ path: `${TWO_PEOPLE}&oldestCopy=1` });
    const team = Promise.withResolvers<void>();
    const all = { asked: Promise.withResolvers<void>(), answer: Promise.withResolvers<void>() };
    try {
      await replyTo(page, "DemoMsg1");
      await editorHasFocus(page);
      await page.route("**/draft-seeds", async (route) => {
        if (route.request().postDataJSON().origin.input.intent === "reply_all") {
          all.asked.resolve();
          await all.answer.promise;
        } else await team.promise;
        await route.fallback();
      });
      await letter(page, "DemoMsg1").getByRole("button", { name: "Nachrichtenaktionen" }).click();
      await page.getByRole("menuitem", { name: "Allen antworten", exact: true }).click();
      await all.asked.promise;
      await replyTo(page, "DemoMsg3");
      await replyTo(page, "DemoMsg3");
      await page.locator(FIRST).waitFor();
      await page.keyboard.type("Nur fürs Team");
      const answer = page.waitForResponse((response) => response.request().postData()?.includes('"reply_all"') ?? false);
      all.answer.resolve();
      await answer;
      await settled(page);
      expect(await page.locator(FIRST).inputValue()).toBe("Nur fürs Team");
      expect(await page.locator(".reply .mail-first-words .mail-target").textContent()).toBe("An Team");
      team.resolve();
      await editorStands(page);
      await untilStored(room, "Nur fürs Team");
      expect(recipients(room)).toEqual(["team@solberg-kramer.example"]);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      release();
      team.resolve();
      all.answer.resolve();
      await page.close();
    }
  }, 60_000);

  const chooseReplyAll = async (page: Page, id: string) => {
    await letter(page, id).getByRole("button", { name: "Nachrichtenaktionen" }).click();
    await page.getByRole("menuitem", { name: "Allen antworten", exact: true }).click();
  };

  for (const width of [390, 1440]) {
    test(`Reply while an earlier Reply all is on its way puts the caret into the editor and keeps the words, at ${width} px`, async () => {
      const { page, room, answered } = await openPhone({ path: `${TWO_PEOPLE}&oldestCopy=1`, width });
      const all = { asked: Promise.withResolvers<void>(), answer: Promise.withResolvers<void>() };
      try {
        await editorStands(page);
        await replyTo(page, "DemoMsg1");
        await editorHasFocus(page);
        await page.route("**/draft-seeds", async (route) => {
          all.asked.resolve();
          await all.answer.promise;
          await route.fallback();
        });
        await chooseReplyAll(page, "DemoMsg1");
        await all.asked.promise;
        await replyTo(page, "DemoMsg1");
        await page.keyboard.type("Hallo Herr ");
        expect(await written(page)).toBe("Hallo Herr ");
        await editorHasFocus(page);
        const answer = page.waitForResponse((response) => response.request().postData()?.includes('"reply_all"') ?? false);
        all.answer.resolve();
        await answer;
        await settled(page);
        await page.keyboard.type("Brandt");
        expect(await written(page)).toBe("Hallo Herr Brandt");
        await untilStored(room, "Hallo Herr Brandt");
        expect(recipients(room)).toEqual(["einkauf@holzwerk-brandt.example"]);
        expect(answered).toEqual(["reply DemoMsg3", "reply DemoMsg1", "reply_all DemoMsg1"]);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        all.answer.resolve();
        await page.close();
      }
    }, 60_000);

    // The server changes a stored draft itself, so its editor is given up meanwhile, as before.
    test(`Reply while a stored draft changes to Reply all follows that change, and the caret comes by itself, at ${width} px`, async () => {
      const { page, room } = await openPhone({ path: `${TWO_PEOPLE}&oldestCopy=1`, width });
      const change = room.hold("POST /intent");
      try {
        await editorStands(page);
        await replyTo(page, "DemoMsg1");
        await editorHasFocus(page);
        await page.keyboard.type("Hallo");
        await untilStored(room, "Hallo");
        await chooseReplyAll(page, "DemoMsg1");
        await change.reached;
        await replyTo(page, "DemoMsg1");
        const last = page.waitForResponse((response) => response.request().postData()?.includes('"intent":"reply"') ?? false);
        change.release();
        await last;
        await editorHasFocus(page);
        await page.keyboard.press("End");
        await page.keyboard.type(" Herr Brandt");
        await untilStored(room, "Hallo Herr Brandt");
        expect(await written(page)).toBe("Hallo Herr Brandt");
        expect(await notice(page).count()).toBe(0);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        change.release();
        await page.close();
      }
    }, 60_000);

    for (const undo of ["gives the reply back", "comes too late"] as const)
      test(`Reply while an Undo that ${undo} is on its way puts the caret into the editor and keeps the words, at ${width} px`, async () => {
        const { page, room } = await openPhone({ path: TWO_PEOPLE, width });
        const cancel = { asked: Promise.withResolvers<void>(), answer: Promise.withResolvers<void>() };
        await page.route("**/scheduled-sends/Dlv001/cancel", async (route) => {
          cancel.asked.resolve();
          await cancel.answer.promise;
          if (undo === "comes too late") await route.fulfill({ status: 409, json: { code: "CONFLICT", message: "Schon gesendet." } });
          else await route.fulfill({ json: { draftId: "DrfNew", state: "cancelled" } });
        });
        let save: ReturnType<Room["hold"]> | undefined;
        try {
          await editorStands(page);
          await replyTo(page, "DemoMsg1");
          await editorHasFocus(page);
          await page.keyboard.type("Nur für Brandt");
          await untilStored(room, "Nur für Brandt");
          await page.route("**/workspace-detail/Demo01**", (route) => route.continue());
          await page.locator(".reply").getByRole("button", { name: "Senden", exact: true }).click();
          await page.locator(".reply .mail-target strong").getByText("Team", { exact: true }).waitFor();
          await editorStands(page);
          // The first save of the next reply would find the one before it still in its place, so it waits.
          save = room.hold("POST /draft-seeds/materialize");
          await page.locator("[data-k2b-toast-container]").getByRole("button", { name: "Rückgängig" }).click();
          await cancel.asked.promise;
          await replyTo(page, "DemoMsg3");
          await page.keyboard.type("Hallo ");
          expect(await written(page)).toBe("Hallo ");
          await editorHasFocus(page);
          await page.keyboard.type("Team");
          const answer = page.waitForResponse("**/scheduled-sends/Dlv001/cancel");
          cancel.answer.resolve();
          await answer;
          await settled(page);
          await page.keyboard.type(" und Mira");
          expect(await written(page)).toBe("Hallo Team und Mira");
          expect(await page.locator(".reply .mail-target strong").innerText()).toBe("Team");
          if (undo === "gives the reply back") {
            save.release();
            // The first save finds the reply that came back and offers it; the new words then wait beside it.
            await page.locator(".reply").getByRole("button", { name: "Vorhandenen Antwortentwurf öffnen" }).click();
            await page.locator("[data-mail-reply-meanwhile]").getByText("Hallo Team und Mira").waitFor();
            await page.locator(".reply .mail-target strong").getByText("Holzwerk Brandt", { exact: true }).waitFor();
            await editorHasFocus(page);
            expect(await written(page)).toBe("Nur für Brandt");
            expect(room.content()?.body).toBe("Nur für Brandt");
          }
          expect(errorsOf.get(page)).toEqual([]);
        } finally {
          save?.release();
          cancel.answer.resolve();
          await page.close();
        }
      }, 60_000);
  }

  test("while the saved reply to one person loads, the key R opens no field for another", async () => {
    const { page, room } = await openPhone({ path: "?forwarded=1" });
    const save = room.hold("POST /draft-seeds/materialize");
    const draft = room.hold("GET /");
    try {
      await rowLink(page, "Holzwerk Brandt").click();
      await replyTo(page, "DemoMsg1");
      await editorHasFocus(page);
      await page.keyboard.type("Nur für Brandt");
      await save.reached;
      await page.goBack();
      await page.locator(".mail-start").waitFor({ state: "detached" });
      await rowLink(page, "Holzwerk Brandt").click();
      await letter(page, "DemoMsg3").waitFor();
      save.release();
      await draft.reached;
      await page.keyboard.press("r");
      await settled(page);
      expect(await page.locator(FIRST).count()).toBe(0);
      await page.keyboard.type("Hallo Team");
      draft.release();
      await editorHasFocus(page);
      expect(await written(page)).toBe("Nur für Brandt");
      await toCustomer(page, room);
      expect(await page.locator("[data-mail-reply-meanwhile]").count()).toBe(0);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      save.release();
      draft.release();
      await page.close();
    }
  }, 60_000);

  /** Two tabs on the conversation: words for the customer stand in the first, words for the team in the second. */
  const twoTabs = async (first: { fail: number }) => {
    const a = await openPhone({ path: TWO_PEOPLE, hold: true, fail: first.fail });
    try {
      const b = await openPhone({ path: TWO_PEOPLE, hold: true, beside: a.page });
      while (a.seeds.length === 0 || b.seeds.length === 0) await Bun.sleep(25);
      await replyTo(a.page, "DemoMsg1");
      await a.page.keyboard.type("Nur für Brandt");
      if (first.fail > 0) {
        a.release();
        await retryButton(a.page).waitFor();
      }
      await replyTo(b.page, "DemoMsg3");
      await b.page.keyboard.type("Hallo Team");
      const close = async () => {
        a.release();
        b.release();
        await b.page.close();
        await a.page.close();
      };
      return { a, b, close };
    } catch (error) {
      a.release();
      await a.page.close();
      throw error;
    }
  };

  test("two tabs with first words for different people each send their own, whatever is chosen in between", async () => {
    for (const choice of ["Reply on another message", "Try again"] as const) {
      const { a, b, close } = await twoTabs({ fail: choice === "Try again" ? 2 : 0 });
      try {
        if (choice === "Try again") await retryButton(a.page).click();
        else {
          await replyTo(a.page, "DemoMsg3");
          await notice(a.page).getByText(OTHER_OPEN).waitFor();
          expect(await a.page.locator(FIRST).inputValue()).toBe("Nur für Brandt");
          a.release();
        }
        await editorStands(a.page);
        await toCustomer(a.page, a.room);
        expect(await b.page.locator(FIRST).inputValue()).toBe("Hallo Team");
        expect(await onDevice(b.page)).not.toContain("Hallo Team");
        b.release();
        await editorStands(b.page);
        await untilStored(b.room, "Hallo Team");
        expect({ choice, to: recipients(b.room) }).toEqual({ choice, to: ["team@solberg-kramer.example"] });
        for (const { page } of [a, b]) expect(await page.locator("[data-mail-reply-meanwhile]").count()).toBe(0);
        expect([errorsOf.get(a.page), errorsOf.get(b.page)]).toEqual([[], []]);
      } finally {
        await close();
      }
    }
  }, 60_000);

  test("the next conversation gets none of the words that were left behind", async () => {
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
      expect(await limitsHeld(page)).toBeGreaterThan(0);
      await letTextStand(page);
      await page.evaluate(() => (window as unknown as { runLimit: () => void }).runLimit());
      // fixed wait: an editor that still comes would ask for its reply right away
      await page.waitForTimeout(700);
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
