import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, settled, waitInPage } from "../../../../../../packages/ui/test/browser";
import { DRAFT_BODY } from "../lib/draft-document";
import { answerDraftRoom, storedDraftContent } from "./mail-draft-room.test-fixture";
import { MAIL_V2_PATH, mailV2Suite, startReply } from "./mail-v2-suite.test-fixture";

/**
 * Whoever sees a caret in a draft can write there. The draft's lock or its live document may still be on the way; the
 * keys pressed until then belong to the draft like all others. Each test holds one of the server's answers back, types
 * through it, and compares every character in the editor and in what the server holds afterwards (#6640).
 */
const suite = mailV2Suite();
const { open, errorsOf } = suite;

type Room = Awaited<ReturnType<typeof answerDraftRoom>>;
const WINDOW = '[data-mail-compose-window="DrfNew"]';
const REPLY = '[data-k2-part="Canvas"] [data-mail-reply-box="mail"]';
/** The answer that decides when a draft that is there already takes its first save. */
const opening = { lock: "GET /lease", shared: "GET /document" } as const;
/** The answer that opens a reply's draft in its box, right after its first save created it. */
const openingInBox = { lock: "POST /lease", shared: "GET /document" } as const;

const openWith = async (path: string, options: Parameters<typeof answerDraftRoom>[1], prepare?: (room: Room) => void, width = 1440) => {
  let room: Room | undefined;
  const page = await open(`${MAIL_V2_PATH}${path}`, width, undefined, async (page) => {
    room = await answerDraftRoom(page, options);
    prepare?.(room);
  });
  if (!room) throw new Error("The draft's API was not set up");
  return { page, room };
};

const textOf = (page: Page, scope: string) => page.locator(`${scope} .cm-content`).first();
/** The text as the editor holds it, read from its lines, so a placeholder never counts. */
const written = (page: Page, scope: string) =>
  textOf(page, scope).evaluate((content) =>
    [...content.querySelectorAll(".cm-line")]
      .map((line) => {
        const copy = line.cloneNode(true) as HTMLElement;
        for (const hint of copy.querySelectorAll(".cm-placeholder")) hint.remove();
        return copy.textContent ?? "";
      })
      .join("\n"),
  );
/** Every place the frame, its recipients, its subject and its text took, frame by frame, until `stop`. */
const watchPlaces = async (page: Page, scope: string) => {
  await settled(page);
  const watch = await page.evaluateHandle((scope) => {
    const parts = [scope, `${scope} .mail-inline-draft-recipients`, `${scope} .mail-compose-frame-subject`, `${scope} .cm-content`];
    const seen = new Set<string>();
    let next = 0;
    const look = () => {
      seen.add(
        parts
          .map((part) => {
            const place = document.querySelector(part)?.getBoundingClientRect();
            return place ? [place.x, place.y, place.width, place.height].map(Math.round).join(" ") : "none";
          })
          .join(" | "),
      );
      next = requestAnimationFrame(look);
    };
    look();
    return {
      stop: () => {
        cancelAnimationFrame(next);
        return [...seen];
      },
    };
  }, scope);
  return { stop: () => watch.evaluate((watch) => watch.stop()) };
};
const untilStored = async (room: Room, expected: Partial<ReturnType<typeof storedDraftContent>>) => {
  const deadline = performance.now() + 10_000;
  while (performance.now() < deadline) {
    const content = room.content();
    if (content && Object.entries(expected).every(([key, value]) => Bun.deepEquals(Reflect.get(content, key), value))) return;
    await Bun.sleep(25);
  }
  expect(room.content()).toMatchObject(expected);
};

const WRITTEN = "Danke, passt uns.";
/** Writes a reply and, once its first save got as far as `saved` says, puts the caret behind its first word. */
const writeReply = async (page: Page, saved: () => Promise<void>) => {
  await startReply(page);
  await textOf(page, REPLY).click();
  await page.keyboard.type(WRITTEN);
  await saved();
  for (let step = 0; step < " passt uns.".length; step++) await page.keyboard.press("ArrowLeft");
};
/**
 * Writes a reply whose draft its box opens. The box opens it with the same call as the window (`shared`), so the box has
 * asked before a test holds the window's: a hold keeps whoever asks next, and a held box never opens the window (#6706).
 */
const writeOpenReply = async (page: Page, room: Room, mode: keyof typeof openingInBox) => {
  const box = room.hold(openingInBox[mode]);
  try {
    await writeReply(page, () => box.reached);
  } finally {
    box.release();
  }
  await untilStored(room, { body: WRITTEN });
};
/** Presses the entry of "More" that has the focus and goes on typing at once: no step here waits for the box or the window. */
const writeLargeAndType = async (page: Page, ...keys: string[]) => {
  await (await largeEntry(page)).focus();
  await page.keyboard.press("Enter");
  for (const key of keys) await (key.length === 1 || key.includes(" ") ? page.keyboard.type(key) : page.keyboard.press(key));
};
const caretOf = (page: Page) =>
  page.evaluate(() => {
    const selection = getSelection();
    const line = selection?.focusNode?.parentElement?.closest(".cm-line");
    if (!selection?.focusNode || !line) return null;
    const before = document.createRange();
    before.setStart(line, 0);
    before.setEnd(selection.focusNode, selection.focusOffset);
    return before.toString();
  });
const createdDrafts = (room: Room) => room.calls.filter((call) => call === "POST /draft-seeds/materialize").length;
/** Opens "More" of the reply box and returns "Write large" there; a press waits until the draft lets the entry be chosen. */
const largeEntry = async (page: Page) => {
  await page.locator(REPLY).getByRole("button", { name: "Mehr", exact: true }).click();
  await page.getByRole("menuitem", { name: "Groß schreiben" }).waitFor();
  return page.getByRole("menuitem", { name: "Groß schreiben", disabled: false });
};
const caretInWindow = async (page: Page) => {
  try {
    await waitInPage(page, "the caret in the large window", () =>
      Boolean(document.activeElement?.closest('[data-mail-compose-window="DrfNew"] .cm-content')),
    );
  } catch (cause) {
    const found = await page.evaluate(() => {
      const focused = document.activeElement;
      const name = focused?.getAttribute("aria-label") ?? "";
      return `the focus is on <${focused?.tagName.toLowerCase()} class="${focused?.className}"> "${name}", large windows: ${document.querySelectorAll("[data-mail-compose-window]").length}`;
    });
    throw new Error(`${cause instanceof Error ? cause.message : String(cause)}\n${found}`, { cause });
  }
};

for (const mode of ["shared", "lock"] as const)
  describe(`the first keys of a draft, ${mode === "shared" ? "written together" : "one writer at a time"}`, () => {
    test("a new message keeps its recipient, subject and text typed before the draft is ready", async () => {
      let held: ReturnType<Room["hold"]> | undefined;
      const { page, room } = await openWith("?compose=choose", { mode }, (room) => {
        held = room.hold(opening[mode]);
      });
      try {
        await held!.reached;
        // The demo's new message brings a recipient and a subject; what is typed adds to both.
        await page.locator(`${WINDOW} .mail-inline-draft-recipients input`).first().click();
        await page.keyboard.type("lea@example.org");
        await page.keyboard.press("Enter");
        await page.locator(`${WINDOW} input.mail-compose-frame-subject, ${WINDOW} .mail-compose-frame-subject input`).first().click();
        await page.keyboard.press("End");
        await page.keyboard.type(" KW 49");
        await textOf(page, WINDOW).click();
        await page.keyboard.type("Hallo Lea, anbei ");
        held!.release();
        await page.keyboard.type("der Plan für die Montage.");
        expect(await written(page, WINDOW)).toBe("Hallo Lea, anbei der Plan für die Montage.");
        await untilStored(room, {
          to: [
            { name: null, address: "petra.lindqvist@example.org" },
            { name: null, address: "lea@example.org" },
          ],
          subject: "Termin Küche KW 49",
          body: "Hallo Lea, anbei der Plan für die Montage.",
        });
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        held?.release();
        await page.close();
      }
    }, 60_000);

    test("a reply keeps what is typed while its first save creates the draft", async () => {
      const { page, room } = await openWith("?conversation=Demo01", { mode });
      const created = room.hold("POST /draft-seeds/materialize");
      const ready = room.hold(mode === "shared" ? "GET /document" : "POST /lease");
      try {
        await startReply(page);
        await textOf(page, REPLY).click();
        await page.keyboard.type("Guten Tag");
        await created.reached;
        await page.keyboard.type(" Herr Brandt,");
        const places = await watchPlaces(page, REPLY);
        created.release();
        await ready.reached;
        await page.keyboard.type(" KW 49 passt");
        ready.release();
        await page.keyboard.type(" uns gut.");
        expect(await written(page, REPLY)).toBe("Guten Tag Herr Brandt, KW 49 passt uns gut.");
        await untilStored(room, { body: "Guten Tag Herr Brandt, KW 49 passt uns gut." });
        expect(await places.stop()).toEqual([expect.not.stringMatching(/^none|none$/)]);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        created.release();
        ready.release();
        await page.close();
      }
    }, 60_000);

    test("a reply written large goes on where its caret stood", async () => {
      const { page, room } = await openWith("?conversation=Demo01", { mode });
      let held: ReturnType<Room["hold"]> | undefined;
      try {
        await writeOpenReply(page, room, mode);
        const large = await largeEntry(page);
        held = room.hold(opening[mode]);
        await large.press("Enter");
        await held.reached;
        await caretInWindow(page);
        await page.keyboard.type(" KW 49");
        held.release();
        await page.keyboard.type(" und 50");
        expect(await written(page, WINDOW)).toBe("Danke, KW 49 und 50 passt uns.");
        await untilStored(room, { body: "Danke, KW 49 und 50 passt uns." });
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        held?.release();
        await page.close();
      }
    }, 60_000);

    test("a reply written large goes on where its caret stood, also when the draft opens under the menu", async () => {
      const { page, room } = await openWith("?conversation=Demo01", { mode });
      const ready = room.hold(openingInBox[mode]);
      try {
        await writeReply(page, () => ready.reached);
        await textOf(page, REPLY).evaluate((content) => content.setAttribute("data-before", ""));
        const large = await largeEntry(page);
        ready.release();
        // The live document brings a text field of its own, while the focus is in the menu.
        if (mode === "shared") await page.locator(`${REPLY} .cm-content:not([data-before])`).waitFor();
        await large.press("Enter");
        await caretInWindow(page);
        await page.keyboard.type(" KW 49");
        expect(await written(page, WINDOW)).toBe("Danke, KW 49 passt uns.");
        await untilStored(room, { body: "Danke, KW 49 passt uns." });
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        ready.release();
        await page.close();
      }
    }, 60_000);

    test("a reply written large before its first save is answered goes on where its caret stood", async () => {
      const { page, room } = await openWith("?conversation=Demo01", { mode });
      const created = room.hold("POST /draft-seeds/materialize");
      try {
        await writeReply(page, () => created.reached);
        const large = await largeEntry(page);
        await large.press("Enter");
        await large.waitFor({ state: "detached" });
        expect(await page.locator(WINDOW).count()).toBe(0);
        created.release();
        await caretInWindow(page);
        await page.keyboard.type(" KW 49");
        expect(await written(page, WINDOW)).toBe("Danke, KW 49 passt uns.");
        await untilStored(room, { body: "Danke, KW 49 passt uns." });
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        created.release();
        await page.close();
      }
    }, 60_000);

    for (const width of [1440, 390]) {
      test(`keys typed right after "Write large" go on where the caret stood while the first save runs, ${width} px`, async () => {
        const { page, room } = await openWith("?conversation=Demo01", { mode }, undefined, width);
        const created = room.hold("POST /draft-seeds/materialize");
        try {
          await writeReply(page, () => created.reached);
          // "Danke," is what the person pastes below.
          await page.keyboard.press("Shift+Home");
          await page.keyboard.press("ControlOrMeta+c");
          await page.keyboard.press("ArrowRight");
          await writeLargeAndType(page, " KW 48", "Backspace", "9", "Enter", "und 50 ", "ControlOrMeta+v", " ");
          await page.getByRole("menu").waitFor({ state: "detached" });
          expect(await page.locator(WINDOW).count()).toBe(0);
          // Enter takes the space after the caret away, as everywhere in the editor.
          expect(await written(page, REPLY)).toBe("Danke, KW 49\nund 50 Danke, passt uns.");
          created.release();
          // Whoever types on does not wait for the window either.
          const typedOn = "oder 51, gern auch am Nachmittag oder am Abend ";
          await page.keyboard.type(typedOn, { delay: 12 });
          await caretInWindow(page);
          expect(await written(page, WINDOW)).toBe(`Danke, KW 49\nund 50 Danke, ${typedOn}passt uns.`);
          expect(await caretOf(page)).toBe(`und 50 Danke, ${typedOn}`);
          await page.keyboard.type("sicher ");
          await untilStored(room, { body: `Danke, KW 49\nund 50 Danke, ${typedOn}sicher passt uns.` });
          expect(await written(page, WINDOW)).toBe(`Danke, KW 49\nund 50 Danke, ${typedOn}sicher passt uns.`);
          expect(createdDrafts(room)).toBe(1);
          expect(errorsOf.get(page)).toEqual([]);
        } finally {
          created.release();
          await page.close();
        }
      }, 60_000);

      test(`keys typed right after "Write large" stay in the reply box when the first save fails, ${width} px`, async () => {
        const { page, room } = await openWith("?conversation=Demo01", { mode }, undefined, width);
        const created = room.hold("POST /draft-seeds/materialize");
        room.fail("POST /draft-seeds/materialize");
        try {
          await writeReply(page, () => created.reached);
          await writeLargeAndType(page, " KW 49");
          created.release();
          const failed = page.locator(`${REPLY} [data-mail-write-large-failed]`);
          await failed.waitFor();
          await page.keyboard.type(" und 50");
          expect(await written(page, REPLY)).toBe("Danke, KW 49 und 50 passt uns.");
          expect(await page.locator(WINDOW).count()).toBe(0);
          await failed.getByRole("button").click();
          await caretInWindow(page);
          await page.keyboard.type(" oder 51");
          await untilStored(room, { body: "Danke, KW 49 und 50 oder 51 passt uns." });
          expect(await written(page, WINDOW)).toBe("Danke, KW 49 und 50 oder 51 passt uns.");
        } finally {
          created.release();
          await page.close();
        }
      }, 60_000);
    }

    test("a reply written large has the caret, also when the menu gives the focus back after the window stands", async () => {
      const { page, room } = await openWith("?conversation=Demo01", { mode });
      try {
        await writeOpenReply(page, room, mode);
        const large = await largeEntry(page);
        // The menu gives the focus back in a microtask of the key press: those wait here until the window stands.
        await page.evaluate((scope) => {
          const queue = window.queueMicrotask;
          const waiting: VoidFunction[] = [];
          window.addEventListener("keydown", () => (window.queueMicrotask = (run) => void waiting.push(run)), {
            capture: true,
            once: true,
          });
          window.addEventListener("keydown", () => (window.queueMicrotask = queue), { once: true });
          const windows = new MutationObserver(() => {
            if (!document.querySelector(scope)) return;
            windows.disconnect();
            const focused = document.activeElement;
            for (const run of waiting) run();
            Object.assign(window, { cameBackLate: document.activeElement !== focused });
          });
          windows.observe(document.body, { childList: true, subtree: true });
        }, WINDOW);
        await large.press("Enter");
        await caretInWindow(page);
        expect(await page.evaluate(() => Reflect.get(window, "cameBackLate"))).toBe(true);
        await page.keyboard.type(" KW 49");
        expect(await written(page, WINDOW)).toBe("Danke, KW 49 passt uns.");
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

    test("a press into the subject of a reply written large keeps the caret there when the draft opens", async () => {
      const { page, room } = await openWith("?conversation=Demo01", { mode });
      let held: ReturnType<Room["hold"]> | undefined;
      try {
        await writeOpenReply(page, room, mode);
        const large = await largeEntry(page);
        held = room.hold(opening[mode]);
        await large.press("Enter");
        const subject = page.locator(`${WINDOW} input.mail-compose-frame-subject, ${WINDOW} .mail-compose-frame-subject input`).first();
        await subject.click();
        await page.keyboard.press("End");
        const before = await subject.inputValue();
        await page.keyboard.type(" KW");
        await held.reached;
        held.release();
        await untilStored(room, { subject: `${before} KW` });
        await page.keyboard.type(" 49");
        expect(await subject.inputValue()).toBe(`${before} KW 49`);
        expect(await written(page, WINDOW)).toBe(WRITTEN);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        held?.release();
        await page.close();
      }
    }, 60_000);

    test("a draft that is opened again takes keys at once and keeps what it held", async () => {
      let held: ReturnType<Room["hold"]> | undefined;
      const { page, room } = await openWith(
        "?draft=DrfNew",
        { mode, stored: storedDraftContent({ subject: "Lieferung", body: "Guten Tag,\n\nViele Grüße" }) },
        (room) => {
          held = room.hold(opening[mode]);
        },
      );
      try {
        await held!.reached;
        await textOf(page, WINDOW).click();
        await page.keyboard.press("ControlOrMeta+End");
        await page.keyboard.type(" aus");
        const places = await watchPlaces(page, WINDOW);
        held!.release();
        await page.keyboard.type(" Ulm");
        expect(await written(page, WINDOW)).toBe("Guten Tag,\n\nViele Grüße aus Ulm");
        await untilStored(room, { subject: "Lieferung", body: "Guten Tag,\n\nViele Grüße aus Ulm" });
        expect(await places.stop()).toEqual([expect.not.stringMatching(/^none|none$/)]);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        held?.release();
        await page.close();
      }
    }, 60_000);
  });

test("keys typed before a shared draft is ready join what another person wrote there meanwhile", async () => {
  let held: ReturnType<Room["hold"]> | undefined;
  const { page, room } = await openWith(
    "?draft=DrfNew",
    {
      mode: "shared",
      stored: storedDraftContent({ body: "Guten Tag,\n\nViele Grüße" }),
      peer: (doc) => doc.getText(DRAFT_BODY).insert("Guten Tag,\n".length, "der Termin steht.\n"),
    },
    (room) => {
      held = room.hold("GET /document");
    },
  );
  try {
    await held!.reached;
    await textOf(page, WINDOW).click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" aus");
    held!.release();
    await page.keyboard.type(" Ulm");
    const both = "Guten Tag,\nder Termin steht.\n\nViele Grüße aus Ulm";
    await untilStored(room, { body: both });
    expect(await written(page, WINDOW)).toBe(both);
    expect(errorsOf.get(page)).toEqual([]);
  } finally {
    held?.release();
    await page.close();
  }
}, 60_000);

test("a shared draft that fails to open keeps the first keys and saves them with the next try", async () => {
  let held: ReturnType<Room["hold"]> | undefined;
  const { page, room } = await openWith("?draft=DrfNew", { mode: "shared", stored: storedDraftContent({ body: "Hallo" }) }, (room) => {
    held = room.hold("GET /document");
    room.fail("GET /document");
  });
  try {
    await held!.reached;
    await textOf(page, WINDOW).click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" Lea");
    held!.release();
    const retry = page.locator(WINDOW).getByRole("button", { name: "Speichern erneut versuchen", exact: true });
    await retry.waitFor();
    expect(await written(page, WINDOW)).toBe("Hallo Lea");
    await retry.click();
    await untilStored(room, { body: "Hallo Lea" });
    expect(await written(page, WINDOW)).toBe("Hallo Lea");
  } finally {
    held?.release();
    await page.close();
  }
}, 60_000);

test("a draft another person writes in says so and takes no more keys, and keeps those typed before the answer", async () => {
  let held: ReturnType<Room["hold"]> | undefined;
  const { page, room } = await openWith(
    "?draft=DrfNew",
    { mode: "lock", stored: storedDraftContent({ body: "Hallo" }), heldBy: "Grace Hopper" },
    (room) => {
      held = room.hold("GET /lease");
    },
  );
  try {
    await held!.reached;
    await textOf(page, WINDOW).click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" Lea");
    held!.release();
    const conflict = page.getByRole("dialog", { name: "Grace Hopper bearbeitet diesen Entwurf" });
    await conflict.waitFor();
    expect(await textOf(page, WINDOW).getAttribute("contenteditable")).toBe("false");
    expect(await written(page, WINDOW)).toBe("Hallo Lea");
    // Taking over is a question to the server: no caret stands in the text before its answer.
    const takeover = room.hold("POST /lease");
    try {
      await conflict.getByRole("button", { name: "Bearbeitung übernehmen", exact: true }).click();
      await takeover.reached;
      await conflict.waitFor({ state: "detached" });
      expect(await textOf(page, WINDOW).getAttribute("contenteditable")).toBe("false");
    } finally {
      takeover.release();
    }
  } finally {
    held?.release();
    await page.close();
  }
}, 60_000);

// A phone's keyboard composes every word, and so do accents and Asian scripts: the word under the caret belongs to the
// input method until it ends. Only Chromium lets a test drive that.
test.skipIf(browserName !== "chromium")(
  "a word an input method still composes survives the moment the draft is ready",
  async () => {
    const { page, room } = await openWith("?conversation=Demo01", { mode: "shared" });
    const ready = room.hold("GET /document");
    try {
      await startReply(page);
      await textOf(page, REPLY).click();
      await page.keyboard.type("Guten ");
      await ready.reached;
      const keyboard = await page.context().newCDPSession(page);
      const compose = (text: string) =>
        keyboard.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
      await compose("M");
      await compose("Mor");
      ready.release();
      await untilStored(room, { body: "Guten Mor" });
      await compose("Morgen");
      await keyboard.send("Input.insertText", { text: "Morgen" });
      await page.keyboard.type(", Lea");
      expect(await written(page, REPLY)).toBe("Guten Morgen, Lea");
      await untilStored(room, { body: "Guten Morgen, Lea" });
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      ready.release();
      await page.close();
    }
  },
  60_000,
);

test('the open "More" menu keeps the focus while a shared draft opens, 390 px', async () => {
  const { page, room } = await openWith("?conversation=Demo01", { mode: "shared" }, undefined, 390);
  const ready = room.hold("GET /document");
  try {
    await writeReply(page, () => ready.reached);
    await page.locator(REPLY).getByRole("button", { name: "Mehr", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Groß schreiben" }).waitFor();
    const entry = () => page.evaluate(() => document.activeElement?.closest('[role^="menuitem"]')?.textContent ?? null);
    for (let step = 0; step < 30 && (await entry()) !== "Groß schreiben"; step++) await page.keyboard.press("ArrowDown");
    expect(await entry()).toBe("Groß schreiben");
    ready.release();
    // The open draft brings its own entries into the menu, above the one with the focus.
    await page.getByRole("menuitem", { name: "Entwurf kopieren" }).waitFor();
    await settled(page);
    expect(await entry()).toBe("Groß schreiben");
    await page.keyboard.press("ArrowUp");
    expect(await entry()).toBe("Mit KI schreiben");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await caretInWindow(page);
    expect(errorsOf.get(page)).toEqual([]);
  } finally {
    ready.release();
    await page.close();
  }
}, 60_000);

// The keyboard of a phone keeps its last word open, and an accent waits for its letter: the window waits for both.
for (const mode of ["shared", "lock"] as const)
  test.skipIf(browserName !== "chromium")(
    `a word composed right after "Write large" arrives whole in the large window, ${mode === "shared" ? "written together" : "one writer at a time"}, 390 px`,
    async () => {
      const { page, room } = await openWith("?conversation=Demo01", { mode }, undefined, 390);
      const created = room.hold("POST /draft-seeds/materialize");
      try {
        await writeReply(page, () => created.reached);
        const keyboard = await page.context().newCDPSession(page);
        const compose = (text: string) =>
          keyboard.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
        await writeLargeAndType(page, " Ren");
        await compose("´");
        created.release();
        await untilStored(room, { body: "Danke, Ren´ passt uns." });
        expect(await page.locator(WINDOW).count()).toBe(0);
        await keyboard.send("Input.insertText", { text: "é" });
        await page.keyboard.type(" ");
        await compose("Mor");
        await caretInWindow(page);
        expect(await written(page, WINDOW)).toBe("Danke, René Mor passt uns.");
        await page.keyboard.type("gen");
        await untilStored(room, { body: "Danke, René Morgen passt uns." });
        expect(await written(page, WINDOW)).toBe("Danke, René Morgen passt uns.");
        expect(createdDrafts(room)).toBe(1);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        created.release();
        await page.close();
      }
    },
    60_000,
  );
