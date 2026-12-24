import { describe, expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import { pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { MAIL_V2_NOW, pinPageClock } from "./mail-v2.browser-clock";
import { mailV2Page, waitForMailV2 } from "./mail-v2-ready.test-fixture";
import { answerReplyApi, MAIL_V2_PATH, mailV2Suite, startReply } from "./mail-v2-suite.test-fixture";

/**
 * To, Cc and Bcc grow with their recipients and move what stands below. Nothing of them ever lies over the subject, so
 * a tap on the subject reaches the subject and no recipient goes missing (#6649).
 */
const suite = mailV2Suite();
/** `MAIL_V2_SCREENSHOTS=<dir>` keeps light pictures for review. */
const shots = process.env.MAIL_V2_SCREENSHOTS;
type Place = "new message" | "reply";

/** The fields of a new message in its window, or of a reply in the conversation, with Cc and Bcc shown. */
const openFields = async (place: Place, width: number) => {
  const touch = width < 1024;
  const page = await mailV2Page(suite.browser, suite.server, {
    viewport: { width, height: touch ? 844 : 900 },
    isMobile: touch,
    hasTouch: touch,
    // this suite is about room, not motion: a row that grows moves under the resting pointer, and its hover would fade in
    reducedMotion: "reduce",
  });
  const errors = pageErrors(page);
  await answerReplyApi(page);
  await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
  await page.goto(`${suite.server.url}${MAIL_V2_PATH}?${place === "reply" ? "conversation=Demo01" : "compose=choose"}`);
  await waitForMailV2(page);
  if (place === "reply") {
    await startReply(page);
    await page.locator(".mail-address-toggle button").click();
  }
  const fields = page.locator(place === "reply" ? ".mail-write" : '[data-mail-compose-window="DrfNew"]');
  await fields.locator(".mail-recipient-pill").first().waitFor();
  await fields.getByRole("button", { name: "Cc", exact: true }).click();
  // the reply shows Bcc by a button of its own
  if (place === "reply") await fields.getByRole("button", { name: "Bcc", exact: true }).click();
  await fields.locator(".mail-recipient-control").nth(2).waitFor();
  /** A press where a person sees the middle of the element, whatever lies there. */
  const press = async (target: Locator) => {
    const box = (await target.boundingBox())!;
    const at = [box.x + Math.min(60, box.width / 2), box.y + box.height / 2] as const;
    if (touch) await page.touchscreen.tap(...at);
    else await page.mouse.click(...at);
  };
  return { page, fields, errors, press };
};

const add = async (field: Locator, addresses: string[]) => {
  const input = field.locator("input").last();
  await input.click();
  for (const address of addresses) {
    const count = await field.locator(".mail-recipient-pill").count();
    await input.fill(address);
    await input.press("Enter");
    await field.locator(".mail-recipient-pill").nth(count).waitFor();
  }
};
const names = (fields: Locator) => fields.locator(".mail-recipient-pill").allTextContents();
const subjectOf = (fields: Locator) => fields.getByRole("textbox", { name: "Betreff", exact: true });
/** Whether the element itself is what a person hits there: its middle line, 60 px in. */
const reached = (page: Page, target: Locator) =>
  target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return document.elementFromPoint(box.left + Math.min(60, box.width / 2), box.top + box.height / 2) === element;
  });
/** The recipient rows from top to bottom: how many lines each has, and whether its chips and its field stay inside it. */
const rows = (fields: Locator) =>
  fields.evaluate((root) => {
    const all = [...root.querySelectorAll<HTMLElement>(".mail-recipient-control")].map((control) => {
      const row = control.closest(".k2-composer-field, .mail-address, .mail-copy")!.getBoundingClientRect();
      const parts = [control, ...control.querySelectorAll(".mail-recipient-pill-shell")].map((part) => part.getBoundingClientRect());
      return {
        top: row.top,
        bottom: row.bottom,
        lines: new Set(parts.slice(1).map((part) => Math.round(part.top))).size,
        starts: new Set(
          parts
            .slice(1)
            .filter((part, index, chips) => part.top !== chips[index - 1]?.top)
            .map((part) => Math.round(part.left)),
        ).size,
        inside: parts.every((part) => part.top >= row.top && part.bottom <= row.bottom && part.left >= row.left && part.right <= row.right),
      };
    });
    const subject = root.querySelector(".mail-inline-draft-subject")!.getBoundingClientRect();
    return {
      lines: all.map((row) => row.lines),
      // the first chip of every line stands on one edge
      starts: all.map((row) => row.starts),
      inside: all.map((row) => row.inside),
      stacked: all.every((row, index) => (all[index + 1]?.top ?? subject.top) >= row.bottom - 0.5),
    };
  });

describe("recipients that need more than one line", () => {
  for (const place of ["new message", "reply"] as const)
    for (const width of [390, 1440])
      test(`${place} at ${width} px: To, Cc and Bcc push the subject down, and a press on it reaches it`, async () => {
        const { page, fields, errors, press } = await openFields(place, width);
        const picture = async (name: string) => {
          if (shots) await page.screenshot({ path: `${shots}/${width}-${place.replace(" ", "-")}-${name}.png` });
        };
        try {
          const subject = subjectOf(fields);
          for (const index of [0, 1, 2]) {
            await add(fields.locator(".mail-recipient-control").nth(index), [
              "petra.lindner@example.org",
              "lea.albrecht@example.org",
              "jonas.brandt@example.org",
            ]);
            // while the field is active
            expect(await reached(page, subject)).toBe(true);
          }
          await settled(page);
          await picture("empfaenger");
          const grown = await rows(fields);
          expect(grown).toEqual({ lines: grown.lines, starts: [1, 1, 1], inside: [true, true, true], stacked: true });
          expect(Math.min(...grown.lines)).toBeGreaterThan(1);

          const before = await names(fields);
          await press(subject);
          expect(await subject.evaluate((input) => input === document.activeElement)).toBe(true);
          expect(await names(fields)).toEqual(before);
          await picture("betreff");
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      }, 60_000);

  // Leaving the field takes the address still typed in it, or ends the change of a recipient. Either can add or remove a
  // line in the moment of the press, so the subject moves away from under the finger; the press still belongs to it.
  for (const width of [390, 1440])
    test(`at ${width} px a press on the subject counts while the field gains or loses a line`, async () => {
      const { page, fields, errors, press } = await openFields("new message", width);
      try {
        const to = fields.locator(".mail-recipient-control").first();
        const subject = subjectOf(fields);
        const height = () => to.evaluate((control) => control.getBoundingClientRect().height);
        // enough for a long recipient to need a line of its own, and a short one not
        const filled = ["lea@example.org"];
        await add(to, filled);
        await settled(page);
        const short = await height();
        await to.locator("input").last().pressSequentially("someone.with.a.long.name@workshop.example.org");
        await press(subject);
        await to.locator(".mail-recipient-pill").nth(2).waitFor();
        expect(await height()).toBeGreaterThan(short);
        expect(await subject.evaluate((input) => input === document.activeElement)).toBe(true);
        await page.keyboard.press("End");
        await page.keyboard.type(" im Januar");

        await settled(page);
        const long = await height();
        await to.locator(".mail-recipient-pill").nth(2).click();
        await to.locator(".mail-recipient-edit").fill("");
        await press(subject);
        await to.locator(".mail-recipient-edit").waitFor({ state: "detached" });
        expect(await height()).toBe(long);
        expect(await subject.evaluate((input) => input === document.activeElement)).toBe(true);

        await to.locator(".mail-recipient-pill").nth(2).click();
        await to.locator(".mail-recipient-edit").fill("a@b.example");
        await press(subject);
        await to.getByRole("button", { name: "a@b.example bearbeiten" }).waitFor();
        expect(await height()).toBeLessThan(long);
        expect(await subject.evaluate((input) => input === document.activeElement)).toBe(true);
        await page.keyboard.press("End");
        await page.keyboard.type(" 2027");
        expect(await subject.inputValue()).toBe("Termin Küche im Januar 2027");
        expect(await names(fields)).toEqual(["petra.lindqvist@example.org", ...filled, "a@b.example"]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const width of [390, 1440])
    test(`at ${width} px a long list scrolls in its field, so the subject and the text keep their room`, async () => {
      const { page, fields, errors, press } = await openFields("new message", width);
      try {
        const to = fields.locator(".mail-recipient-control").first();
        await add(
          to,
          Array.from({ length: width < 1024 ? 9 : 24 }, (_, index) => `person.${index + 1}@example.org`),
        );
        await settled(page);
        if (shots) await page.screenshot({ path: `${shots}/${width}-viele-empfaenger.png` });
        const seen = await fields.evaluate((root) => {
          const control = root.querySelector<HTMLElement>(".mail-recipient-control")!;
          const box = control.getBoundingClientRect();
          const input = control.querySelector(":scope > input")!.getBoundingClientRect();
          return {
            scrolls: control.scrollHeight > control.clientHeight,
            sideways: control.scrollWidth > control.clientWidth,
            caretInView: input.top >= box.top && input.bottom <= box.bottom,
            text: root.querySelector(".k2-composer-write")!.getBoundingClientRect().height,
          };
        });
        expect(seen).toEqual({ scrolls: true, sideways: false, caretInView: true, text: seen.text });
        expect(seen.text).toBeGreaterThan(120);
        const before = await names(fields);
        await press(subjectOf(fields));
        expect(await subjectOf(fields).evaluate((input) => input === document.activeElement)).toBe(true);
        expect(await names(fields)).toEqual(before);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
});
