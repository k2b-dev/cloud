import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { waitInPage } from "../../../../../../packages/ui/test/browser";
import {
  addressed,
  answered,
  answers,
  CUSTOMER,
  close,
  copies,
  EDITOR,
  editorHasFocus,
  letter,
  type Mail,
  MESSAGE,
  mailWithLateAnswers,
  NOTE,
  notice,
  openOther,
  pressUndo,
  reply,
  send,
  shows,
  startNote,
  storeNow,
  TEAM,
  toast,
  undoOnItsWay,
  untilStored,
  WIDTHS,
  written,
} from "./mail-reply-late.test-fixture";
import { mailV2Suite, rowLink } from "./mail-v2-suite.test-fixture";

/**
 * Undo answers late, with an error or not at all, while the person already writes on (#7716). Words stay in the reply they
 * were written for.
 */
const { open, errorsOf } = mailV2Suite();
const openMail = mailWithLateAnswers(open);

describe("an Undo whose answer comes while the person writes to somebody else", () => {
  for (const width of WIDTHS)
    for (const outcome of ["late", "failed", "none"] as const)
      test(`leaves the open reply, its words and its caret alone at ${width} px: ${outcome}`, async () => {
        const mail = await openMail(width);
        const { page, room, replies } = mail;
        try {
          const undo = await undoOnItsWay(mail, "customer");
          await reply(page, MESSAGE.team);
          await editorHasFocus(page);
          await page.keyboard.type("Hallo zusammen, passt", { delay: 15 });
          for (let step = 0; step < "passt".length; step++) await page.keyboard.press("ArrowLeft");
          await undo.answer(outcome);
          if (outcome === "late") await openOther(page).waitFor();
          else await toast(page, outcome === "failed" ? "Mail antwortet gerade nicht." : "Mail hat nicht geantwortet.").waitFor();
          await page.keyboard.type("Montag ", { delay: 15 });
          await editorHasFocus(page);
          const words = "Hallo zusammen, Montag passt";
          expect({ to: await addressed(page), text: await written(page) }).toEqual({ to: TEAM.name, text: words });
          await storeNow(page);
          // fixed wait: a save that stores these words in the other reply has asked for it by then
          await page.waitForTimeout(200);
          expect(replies.filter(({ to, body }) => to === CUSTOMER.address && body !== "" && body !== "Schon weg")).toEqual([]);
          expect(room.content()?.body).toBe("Schon weg");
          if (outcome === "late") {
            // Its text has room beside or above the way to the other reply, which one step back with the keyboard reaches.
            await openOther(page).waitFor();
            expect((await notice(page).locator("span").first().boundingBox())!.width).toBeGreaterThan(220);
            await page.keyboard.press("Shift+Tab");
            await waitInPage(page, "the focus on the way to the other reply", () =>
              Boolean(document.activeElement?.closest(".mail-inline-draft-notice")),
            );
            await page.keyboard.press("Enter");
            await shows(page, "Schon weg");
            await answers(page, CUSTOMER.name);
            expect(await written(page)).toBe("Schon weg");
            await copies(page).getByText(words).waitFor();
          }
          expect(errorsOf.get(page)).toEqual([]);
        } finally {
          await close(page);
        }
      }, 60_000);

  for (const width of WIDTHS)
    test(`opens the returned reply with the caret in it when nobody writes, at ${width} px`, async () => {
      const mail = await openMail(width);
      const { page } = mail;
      try {
        const undo = await undoOnItsWay(mail, "customer");
        await undo.answer("late");
        await shows(page, "Schon weg");
        await answers(page, CUSTOMER.name);
        await editorHasFocus(page);
        expect(await notice(page).count()).toBe(0);
      } finally {
        await close(page);
      }
    }, 60_000);

  for (const width of WIDTHS)
    test(`leaves an internal note alone and offers the returned reply beside it, at ${width} px`, async () => {
      const mail = await openMail(width);
      const { page, room } = mail;
      try {
        const undo = await undoOnItsWay(mail, "customer");
        await startNote(page);
        await page.keyboard.type("Nur für", { delay: 15 });
        await undo.answer("late");
        await openOther(page).waitFor();
        await page.keyboard.type(" uns", { delay: 15 });
        expect(await page.locator(NOTE).inputValue()).toBe("Nur für uns");
        expect(room.content()?.body).toBe("Schon weg");
        await openOther(page).click();
        await shows(page, "Schon weg");
        await answers(page, CUSTOMER.name);
      } finally {
        await close(page);
      }
    }, 60_000);

  test("a reply that is still being prepared for the chosen message stays that reply", async () => {
    const mail = await openMail(1440);
    const { page } = mail;
    try {
      const undo = await undoOnItsWay(mail, "team");
      const seed = mail.hold("/draft-seeds");
      await reply(page, MESSAGE.customer);
      await seed.reached;
      await undo.answer("late");
      await seed.answer("late");
      await openOther(page).waitFor();
      await answers(page, CUSTOMER.name);
      await page.keyboard.type("Guten Tag");
      expect(await written(page)).toBe("Guten Tag");
      await openOther(page).click();
      await shows(page, "Schon weg");
      await answers(page, TEAM.name);
      await copies(page).getByText("Guten Tag").waitFor();
    } finally {
      await close(page);
    }
  }, 60_000);

  for (const width of WIDTHS)
    test(`Reply pressed right after Send answers the chosen message, not the one that Mail prepared, at ${width} px`, async () => {
      const mail = await openMail(width);
      const { page, room } = mail;
      try {
        await reply(page, MESSAGE.team);
        await editorHasFocus(page);
        await page.keyboard.type("Schon weg");
        await untilStored(page, room, "Schon weg");
        const seed = mail.hold("/draft-seeds");
        await send(page);
        await seed.reached;
        await reply(page, MESSAGE.customer);
        await seed.answer("late");
        await answers(page, CUSTOMER.name);
        await editorHasFocus(page);
        await page.keyboard.type("Guten Tag");
        expect({ to: await addressed(page), text: await written(page) }).toEqual({ to: CUSTOMER.name, text: "Guten Tag" });
        expect(room.content()?.body).toBe("Schon weg");
      } finally {
        await close(page);
      }
    }, 60_000);

  for (const outcome of ["failed", "none"] as const)
    test(`an Undo that does not work says so after the conversation was left: ${outcome}`, async () => {
      const mail = await openMail(1440);
      const { page } = mail;
      try {
        const undo = await undoOnItsWay(mail, "customer");
        await rowLink(page, "Lackfabrik Nordhaus").click();
        await letter(page, MESSAGE.customer).waitFor({ state: "detached" });
        await undo.answer(outcome);
        await toast(page, outcome === "failed" ? "Mail antwortet gerade nicht." : "Mail hat nicht geantwortet.").waitFor();
      } finally {
        await close(page);
      }
    }, 60_000);

  test("what was started comes back after the conversation was left and opened again", async () => {
    const mail = await openMail(1440);
    const { page } = mail;
    try {
      const undo = await undoOnItsWay(mail, "customer");
      await reply(page, MESSAGE.team);
      await page.keyboard.type("Hallo zusammen");
      await undo.answer("late");
      await openOther(page).waitFor();
      await rowLink(page, "Lackfabrik Nordhaus").click();
      await letter(page, MESSAGE.customer).waitFor({ state: "detached" });
      await page.goBack();
      await shows(page, "Schon weg");
      await answers(page, CUSTOMER.name);
      await copies(page).getByText("Hallo zusammen").waitFor();
    } finally {
      await close(page);
    }
  }, 60_000);
});

/** The ways back from the message itself, beside the one in the notification. */
const AT_THE_MESSAGE = {
  undo: { name: "Rückgängig", path: "/cancel" },
  scheduled: { name: "Senden abbrechen", path: "/cancel" },
  retrying: { name: "Erneuten Versuch abbrechen und bearbeiten", path: "/cancel" },
  partial: { name: "Übrige Empfänger prüfen", path: "/recovery-draft" },
} as const;
/** Sends a reply to the customer and presses the way back that stands in the message, whose answer waits. */
const takenBackAtTheMessage = async (mail: Mail, delivery: keyof typeof AT_THE_MESSAGE) => {
  const { page } = mail;
  const { name, path } = AT_THE_MESSAGE[delivery];
  await answered(mail, "customer");
  await send(page);
  const way = letter(page, "DemoSent").getByRole("button", { name, exact: true });
  await way.waitFor();
  const back = mail.hold(`/scheduled-sends/Dlv001${path}`);
  await way.click();
  await back.reached;
  return back;
};

describe("a draft that comes back from the sent message itself", () => {
  for (const [width, delivery, outcome] of [
    [390, "undo", "late"],
    [1440, "undo", "late"],
    [1440, "undo", "failed"],
    [1440, "undo", "none"],
    [1440, "retrying", "late"],
    [390, "partial", "late"],
    [1440, "partial", "late"],
  ] as const)
    test(`leaves an internal note alone, at ${width} px: ${delivery}, ${outcome}`, async () => {
      const mail = await openMail(width, { delivery });
      const { page, room } = mail;
      try {
        const back = await takenBackAtTheMessage(mail, delivery);
        await startNote(page);
        await page.keyboard.type("Nur intern: ", { delay: 15 });
        await back.answer(outcome);
        if (outcome === "late") await openOther(page).waitFor();
        else await toast(page, outcome === "failed" ? "Mail antwortet gerade nicht." : "Mail hat nicht geantwortet.").waitFor();
        await page.keyboard.type("Kunde zahlt nie", { delay: 15 });
        expect(await page.locator(NOTE).inputValue()).toBe("Nur intern: Kunde zahlt nie");
        expect(room.content()?.body).toBe("Schon weg");
        if (outcome === "late") {
          await openOther(page).click();
          await shows(page, "Schon weg");
          await answers(page, CUSTOMER.name);
        }
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await close(page);
      }
    }, 60_000);

  for (const [width, delivery] of [
    [390, "undo"],
    [1440, "undo"],
    [1440, "scheduled"],
  ] as const)
    test(`leaves the caret in a reply to somebody else, at ${width} px: ${delivery}`, async () => {
      const mail = await openMail(width, { delivery });
      const { page, room } = mail;
      try {
        const back = await takenBackAtTheMessage(mail, delivery);
        await reply(page, MESSAGE.team);
        await back.answer("late");
        await openOther(page).waitFor();
        await answers(page, TEAM.name);
        await editorHasFocus(page);
        await page.keyboard.type("Hallo zusammen", { delay: 15 });
        expect({ to: await addressed(page), text: await written(page) }).toEqual({ to: TEAM.name, text: "Hallo zusammen" });
        expect(room.content()?.body).toBe("Schon weg");
      } finally {
        await close(page);
      }
    }, 60_000);

  for (const delivery of ["undo", "scheduled"] as const)
    test(`opens with the caret in it when nobody writes: ${delivery}`, async () => {
      const mail = await openMail(1440, { delivery });
      const { page } = mail;
      try {
        const back = await takenBackAtTheMessage(mail, delivery);
        await back.answer("late");
        await shows(page, "Schon weg");
        await answers(page, CUSTOMER.name);
        await editorHasFocus(page);
      } finally {
        await close(page);
      }
    }, 60_000);
});

describe("an Undo pressed before the conversation has refreshed after Send", () => {
  for (const width of WIDTHS)
    test(`leaves an internal note alone, at ${width} px`, async () => {
      const mail = await openMail(width);
      const { page, room } = mail;
      try {
        await answered(mail, "customer");
        const refresh = await mail.silence("**/workspace-route**");
        await send(page);
        const undo = await pressUndo(mail);
        await startNote(page);
        await page.keyboard.type("Kunde zahlt", { delay: 15 });
        await undo.answer("late");
        await openOther(page).waitFor();
        await page.keyboard.type(" nie", { delay: 15 });
        refresh();
        await page.locator(EDITOR).first().waitFor({ state: "attached" });
        await page.keyboard.type(" pünktlich", { delay: 15 });
        expect(await page.locator(NOTE).inputValue()).toBe("Kunde zahlt nie pünktlich");
        expect(room.content()?.body).toBe("Schon weg");
        await openOther(page).click();
        await shows(page, "Schon weg");
        await answers(page, CUSTOMER.name);
      } finally {
        await close(page);
      }
    }, 60_000);

  for (const width of WIDTHS)
    test(`opens the reply that was chosen and offers the returned one, at ${width} px`, async () => {
      const mail = await openMail(width);
      const { page, room } = mail;
      try {
        await answered(mail, "customer");
        const refresh = await mail.silence("**/workspace-route**");
        await send(page);
        const undo = await pressUndo(mail);
        await reply(page, MESSAGE.team);
        await undo.answer("late");
        refresh();
        await openOther(page).waitFor();
        await answers(page, TEAM.name);
        await editorHasFocus(page);
        await page.keyboard.type("Hallo zusammen", { delay: 15 });
        expect({ to: await addressed(page), text: await written(page) }).toEqual({ to: TEAM.name, text: "Hallo zusammen" });
        expect(room.content()?.body).toBe("Schon weg");
      } finally {
        await close(page);
      }
    }, 60_000);

  for (const [width, mode] of [
    [390, "lock"],
    [1440, "lock"],
    [390, "shared"],
    [1440, "shared"],
  ] as const)
    test(`the returned reply keeps its editor and every letter when the conversation refreshes, at ${width} px: ${mode}`, async () => {
      const mail = await openMail(width, { mode });
      const { page, room } = mail;
      try {
        await answered(mail, "customer");
        const refresh = await mail.silence("**/workspace-route**");
        await send(page);
        const undo = await pressUndo(mail);
        await undo.answer("late");
        await shows(page, "Schon weg");
        await editorHasFocus(page);
        await page.keyboard.type("neu ", { delay: 15 });
        const editor = await page.locator(EDITOR).first().elementHandle();
        const refreshed = page.waitForResponse("**/workspace-route**");
        refresh();
        await refreshed;
        const digits = "1234567890123456789012345";
        await page.keyboard.type(digits, { delay: 60 });
        await editorHasFocus(page);
        expect(await written(page)).toBe(`neu ${digits}Schon weg`);
        expect(await editor!.evaluate((element) => element.isConnected)).toBe(true);
        await untilStored(page, room, `neu ${digits}Schon weg`);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await close(page);
      }
    }, 60_000);
});

describe("what counts as writing while an Undo is on its way", () => {
  const ACTIONS = {
    "pasted text": { text: "Aus der Ablage", act: (page: Page) => putText(page, "paste", "Aus der Ablage") },
    "dropped text": { text: "Hergezogen", act: (page: Page) => putText(page, "drop", "Hergezogen") },
    "a press with the right button": { text: "", act: (page: Page) => page.locator(EDITOR).first().click({ button: "right" }) },
  };
  /** Gives the open reply a text the way the browser does after a menu's "Paste" or a drag: no key is pressed for it. */
  const putText = (page: Page, kind: "paste" | "drop", text: string) =>
    page
      .locator(EDITOR)
      .first()
      .evaluate(
        (content, { kind, text }) => {
          const data = new DataTransfer();
          data.setData("text/plain", text);
          const { left, top } = content.querySelector(".cm-line")!.getBoundingClientRect();
          const shared = { bubbles: true, cancelable: true };
          content.dispatchEvent(
            kind === "paste"
              ? new ClipboardEvent("paste", { ...shared, clipboardData: data })
              : new DragEvent("drop", { ...shared, dataTransfer: data, clientX: left + 2, clientY: top + 5 }),
          );
        },
        { kind, text },
      );
  for (const width of WIDTHS)
    for (const [name, { text, act }] of Object.entries(ACTIONS))
      test(`${name}, at ${width} px`, async () => {
        const mail = await openMail(width);
        const { page, room } = mail;
        try {
          const undo = await undoOnItsWay(mail, "customer");
          await act(page);
          expect(await written(page)).toBe(text);
          await undo.answer("late");
          await openOther(page).waitFor();
          expect({ to: await addressed(page), text: await written(page) }).toEqual({ to: TEAM.name, text });
          expect(room.content()?.body).toBe("Schon weg");
        } finally {
          await close(page);
        }
      }, 60_000);
});
