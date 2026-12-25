import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { viewTransitionEnded } from "../../../../../../packages/ui/test/browser";
import { answerDraftRoom } from "./mail-draft-room.test-fixture";
import { waitForMailV2 } from "./mail-v2-ready.test-fixture";
import { MAIL_V2_PATH, mailV2Suite, rowLink, startReply } from "./mail-v2-suite.test-fixture";

/**
 * A shared reply keeps its text while its conversation is assigned, another one opens and the first comes back (#3845).
 * Twice a reply lost its whole text around that moment, so each test compares the page and the server at every step.
 */
const suite = mailV2Suite();
const { open, errorsOf } = suite;

type Room = Awaited<ReturnType<typeof answerDraftRoom>>;
const REPLY = '[data-k2-part="Canvas"] [data-mail-reply-box="mail"]';
const WRITTEN = "Guten Tag Herr Brandt, KW 49 passt uns gut.";

const textOf = (page: Page) => page.locator(`${REPLY} .cm-content`).first();
/** The lines of the text, without what the editor draws into them: the placeholder and another person's caret. */
const written = (page: Page) =>
  textOf(page).evaluate((content) =>
    [...content.querySelectorAll(".cm-line")]
      .map((line) => {
        const copy = line.cloneNode(true) as HTMLElement;
        for (const drawn of copy.querySelectorAll(".cm-placeholder, .cm-ySelectionCaret")) drawn.remove();
        return copy.textContent ?? "";
      })
      .join("\n"),
  );
const until = async (read: () => Promise<string | undefined> | string | undefined, expected: string) => {
  const deadline = performance.now() + 15_000;
  let last = await read();
  while (last !== expected && performance.now() < deadline) {
    await Bun.sleep(25);
    last = await read();
  }
  expect(last).toBe(expected);
};
const stored = (room: Room, expected: string) => until(() => room.content()?.body, expected);
const shown = (page: Page, expected: string) => until(() => written(page).catch(() => undefined), expected);

const openFirst = async (mode: "lock" | "shared" = "shared") => {
  let room: Room | undefined;
  const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 1440, undefined, async (page) => {
    room = await answerDraftRoom(page, { mode });
  });
  if (!room) throw new Error("The draft's API was not set up");
  return { page, room };
};
/** A second person, in a browser context of their own, reads the same reply and writes in it. */
const openSecond = (room: Room) => open(MAIL_V2_PATH, 1440, undefined, room.join);

const assign = async (page: Page) => {
  await page.locator('[data-k2-part="RecordHead"]').getByRole("button", { name: "Mira Solberg", exact: true }).click();
  const answered = page.waitForResponse((response) => response.url().endsWith("/conversations/assign"));
  await page.getByRole("dialog").getByText("Mir zuweisen", { exact: true }).click();
  await answered;
};
/** Opens a conversation and waits for the end of the open reply box itself: the next conversation has one of its own. */
const closingBox = async (page: Page, open: () => Promise<unknown>) => {
  const box = await page.locator(REPLY).elementHandle();
  await open();
  await page.waitForFunction((closed) => !closed?.isConnected, box);
  await viewTransitionEnded(page);
};
const openAnother = (page: Page) =>
  closingBox(page, async () => {
    await rowLink(page, "Jonas Hartwig").click();
    await page.waitForURL(/conversation=Demo02/);
  });
const comeBack = async (page: Page) => {
  await rowLink(page, "Holzwerk Brandt").click();
  await textOf(page).waitFor();
};
const neverEmptied = (room: Room) => expect(room.published().filter(({ before, after }) => before > 0 && after === 0)).toEqual([]);

for (const people of ["one person", "two people"] as const)
  for (const moment of ["during its first save", "right after typing", "over a slow connection", "over a lost connection"] as const)
    test(`${people}: a shared reply keeps its text when the conversation is assigned ${moment}, another one is opened and it is loaded again`, async () => {
      const { page, room } = await openFirst();
      const first = moment === "during its first save" ? room.hold("POST /draft-seeds/materialize") : undefined;
      let second: Page | undefined;
      let text = WRITTEN;
      try {
        await startReply(page);
        await textOf(page).click();
        await page.keyboard.type(WRITTEN);
        if (first) await first.reached;
        else await stored(room, WRITTEN);
        if (people === "two people" && !first) {
          second = await openSecond(room);
          await comeBack(second);
          await shown(second, text);
          await textOf(second).click();
          await second.keyboard.press("ControlOrMeta+End");
          await second.keyboard.type(" Ada ist dabei.");
          text += " Ada ist dabei.";
          await shown(page, text);
          await page.keyboard.press("ControlOrMeta+End");
        }
        if (moment === "over a slow connection") room.pause(page);
        if (moment === "over a lost connection") await room.drop(page);
        if (moment !== "during its first save") {
          await page.keyboard.type(" Bis bald.");
          text += " Bis bald.";
        }
        await assign(page);
        await openAnother(page);
        first?.release();
        // The composer that closed during its first save still brings what was typed since to the server.
        if (first) await stored(room, text);
        if (first && people === "two people") {
          second = await openSecond(room);
          await comeBack(second);
          await shown(second, text);
        }
        room.resume(page);
        await comeBack(page);
        await shown(page, text);
        await stored(room, text);
        if (second) await shown(second, text);
        neverEmptied(room);
        await page.goto(new URL(MAIL_V2_PATH, page.url()).href);
        await waitForMailV2(page);
        await comeBack(page);
        await shown(page, text);
        expect(errorsOf.get(page)).toEqual([]);
        if (second) expect(errorsOf.get(second)).toEqual([]);
      } finally {
        first?.release();
        await second?.close();
        await page.close();
      }
    }, 60_000);

/** Types a reply and leaves its conversation while the first save still runs. */
const leaveDuringFirstSave = async (mode?: "lock" | "shared") => {
  const { page, room } = await openFirst(mode);
  const first = room.hold("POST /draft-seeds/materialize");
  await startReply(page);
  await textOf(page).click();
  await page.keyboard.type(WRITTEN);
  await first.reached;
  await page.keyboard.type(" Bis bald.");
  await assign(page);
  await openAnother(page);
  return { page, room, first, text: `${WRITTEN} Bis bald.` };
};
const openAgain = async (page: Page) => {
  await rowLink(page, "Holzwerk Brandt").click();
  await page.waitForURL(/conversation=Demo01/);
};

test("a shared reply shows its text again when its conversation is loaded while the first save still runs", async () => {
  const { page, room, first, text } = await leaveDuringFirstSave();
  try {
    await openAgain(page);
    first.release();
    await textOf(page).waitFor();
    await shown(page, text);
    await stored(room, text);
    await textOf(page).click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" Mira");
    await stored(room, `${text} Mira`);
    neverEmptied(room);
    expect(errorsOf.get(page)).toEqual([]);
  } finally {
    first.release();
    await page.close();
  }
}, 60_000);

test("a shared reply whose first save fails after its conversation closed comes back with its text and is saved then", async () => {
  const { page, room, first, text } = await leaveDuringFirstSave();
  try {
    await openAgain(page);
    room.fail("POST /draft-seeds/materialize");
    first.release();
    await textOf(page).waitFor();
    await shown(page, text);
    await stored(room, text);
    expect(errorsOf.get(page)).toEqual([]);
  } finally {
    first.release();
    await page.close();
  }
}, 60_000);

test("a shared reply comes back with its text when the page reloads before the first save of its closed conversation reaches the server", async () => {
  const { page, room, first, text } = await leaveDuringFirstSave();
  try {
    // Here the server never sees the request; the tests below cover a server that stored it.
    room.fail("POST /draft-seeds/materialize");
    await page.goto(new URL(MAIL_V2_PATH, page.url()).href);
    first.release();
    await waitForMailV2(page);
    await comeBack(page);
    await shown(page, text);
    await stored(room, text);
    expect(errorsOf.get(page)).toEqual([]);
  } finally {
    first.release();
    await page.close();
  }
}, 60_000);

for (const mode of ["shared", "lock"] as const)
  test(`a kept reply that is deleted before it could be saved stays deleted when its conversation is loaded again (${mode})`, async () => {
    const { page, room, first, text } = await leaveDuringFirstSave(mode);
    try {
      room.fail("POST /draft-seeds/materialize", Number.POSITIVE_INFINITY);
      await openAgain(page);
      first.release();
      await textOf(page).waitFor();
      await shown(page, text);
      await textOf(page).click();
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.press("Delete");
      await shown(page, "");
      await openAnother(page);
      room.fail("POST /draft-seeds/materialize", 0);
      await closingBox(page, () => openAgain(page));
      await startReply(page);
      await textOf(page).click();
      // The next reply holds only what is typed now, on the page and on the server.
      await page.keyboard.type("Neu");
      await stored(room, "Neu");
      await shown(page, "Neu");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      first.release();
      await page.close();
    }
  }, 60_000);

const kept = (page: Page) => page.locator("[data-mail-reply-meanwhile]");
/** The server stores the first save, but the page never hears of it. Comes back to the conversation after that. */
const comeBackUnanswered = async (ending: "a reload" | "a lost connection" | "a gateway error", more: string) => {
  const { page, room } = await openFirst();
  const save = room.storeUnanswered(ending === "a gateway error" ? "error" : "lost");
  await startReply(page);
  await textOf(page).click();
  // Entered at once: the first save starts while someone types, and here it has to hold the whole sentence.
  await page.keyboard.insertText(WRITTEN);
  await save.reached;
  expect(room.content()?.body).toBe(WRITTEN);
  await page.keyboard.type(more);
  await openAnother(page);
  if (ending === "a reload") {
    await page.goto(new URL(MAIL_V2_PATH, page.url()).href);
    await waitForMailV2(page);
  }
  save.release();
  return { page, room, text: `${WRITTEN}${more}` };
};

for (const ending of ["a reload", "a lost connection", "a gateway error"] as const) {
  test(`a stored reply whose first save ends in ${ending} opens without a copy of what it already holds`, async () => {
    const { page, room } = await comeBackUnanswered(ending, "");
    try {
      await comeBack(page);
      await shown(page, WRITTEN);
      expect(await kept(page).count()).toBe(0);
      await stored(room, WRITTEN);
    } finally {
      await page.close();
    }
  }, 60_000);

  test(`a stored reply whose first save ends in ${ending} takes what was typed since once, beside another person's words`, async () => {
    const { page, room, text } = await comeBackUnanswered(ending, " Bis bald.");
    let second: Page | undefined;
    try {
      second = await openSecond(room);
      await comeBack(second);
      await shown(second, WRITTEN);
      await comeBack(page);
      await shown(page, WRITTEN);
      await textOf(second).click();
      await second.keyboard.press("ControlOrMeta+End");
      await second.keyboard.type(" Ada ist dabei.");
      await shown(page, `${WRITTEN} Ada ist dabei.`);
      expect(await kept(page).textContent()).toContain(`Dieser Text steht noch nicht vollständig in der Antwort. „${text}“`);
      await kept(page).getByRole("button", { name: "Änderungen wiederherstellen", exact: true }).click();
      await shown(page, `${text} Ada ist dabei.`);
      await stored(room, `${text} Ada ist dabei.`);
      await shown(second, `${text} Ada ist dabei.`);
      expect(await kept(page).count()).toBe(0);
      neverEmptied(room);
    } finally {
      await second?.close();
      await page.close();
    }
  }, 60_000);
}

test("a kept text follows the whole reply when another person changed what the first save had stored", async () => {
  const { page, room, text } = await comeBackUnanswered("a gateway error", " Bis bald.");
  let second: Page | undefined;
  try {
    second = await openSecond(room);
    await comeBack(second);
    await shown(second, WRITTEN);
    await textOf(second).click();
    await second.keyboard.press("ControlOrMeta+End");
    await second.keyboard.press("Backspace");
    await second.keyboard.type(" besser.");
    const changed = `${WRITTEN.slice(0, -1)} besser.`;
    await stored(room, changed);
    await comeBack(page);
    await shown(page, changed);
    await kept(page).getByRole("button", { name: "Änderungen wiederherstellen", exact: true }).click();
    await shown(page, `${changed}\n\n${text}`);
    await stored(room, `${changed}\n\n${text}`);
  } finally {
    await second?.close();
    await page.close();
  }
}, 60_000);
