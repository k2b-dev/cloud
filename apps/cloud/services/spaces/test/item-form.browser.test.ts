import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { describeV2Page, visibleCount } from "@k2b/ui/v2/testing";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../packages/ui/test/browser";
import { FORM_NOW, findPeople } from "./item-form-data";
import { createScreenBrowser, phone, type View, wide } from "./v2-screen-browser";

/**
 * The dialogs for a task and an event in a real browser: what a person types and picks is what the item gets, and no
 * change of state moves a field that stays. Times are Berlin times; the clock stands on Wednesday, 6 January 2027.
 */
const screen = createScreenBrowser(resolve(import.meta.dir, "item-form-browser-fixture.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);

type Sent = Record<string, unknown> & { requestKey?: string };
/** Opens a dialog; `answer` settles the nth save, which goes through without one. */
const withForm = async (
  state: string,
  options: { view?: View; locale?: string; answer?: (attempt: number) => Promise<Response | undefined> | Response | undefined },
  run: (tab: Page, sent: Sent[]) => Promise<void>,
) => {
  const sent: Sent[] = [];
  const { context, tab, errors } = await screen.open(options.view ?? wide, "/app/spaces/Space1", {
    pages: ["/app/spaces/Space1"],
    locale: options.locale ?? "de",
    state,
    now: FORM_NOW,
    api: async (url, route) => {
      if (url.pathname.endsWith("/assignable-users")) return findPeople(url.searchParams.get("search") ?? "");
      sent.push(route.request().postDataJSON());
      return (await options.answer?.(sent.length)) ?? { id: "Item01" };
    },
  });
  try {
    await tab.getByRole("dialog").waitFor();
    await run(tab, sent);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};
const title = (tab: Page) => tab.locator('textarea[name="title"]');
const field = (tab: Page, name: string) => tab.locator('[data-k2-part="Field"]').filter({ has: tab.getByText(name, { exact: true }) });
/** The day and the time of a moment. */
const moment = async (tab: Page, name: string) =>
  field(tab, name)
    .locator('input:not([type="hidden"])')
    .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value).join(" "));
const write = async (tab: Page, name: string, part: "day" | "time", value: string) => {
  const input = field(tab, name)
    .locator('input:not([type="hidden"])')
    .nth(part === "day" ? 0 : 1);
  await input.fill(value);
  await input.press("Tab");
};
const pick = async (tab: Page, name: string, value: string) => {
  await field(tab, name).getByRole("combobox").click();
  await tab.getByRole("option", { name: value, exact: true }).click();
};
type Answer = string | number | null;
/** Waits until the page says what is expected; the last answer is what the failure shows. */
const until = async (read: () => Promise<Answer>, wanted: Answer) => {
  const deadline = performance.now() + 5000;
  let answer = await read();
  while (answer !== wanted && performance.now() < deadline) {
    await Bun.sleep(25);
    answer = await read();
  }
  expect(answer).toBe(wanted);
};
const hasFocus = (tab: Page) => tab.evaluate(() => (document.activeElement as HTMLInputElement | null)?.name ?? "");
const main = (tab: Page) => tab.getByRole("dialog").getByRole("button").last();
/** Where the dialog and everything named in it stands. */
const places = (tab: Page) =>
  tab.getByRole("dialog").evaluate((dialog) =>
    [dialog, ...dialog.querySelectorAll('[data-k2-part="Field"], .k2-input, [data-slot="foot"] button')].map((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return [x, y, width, height].map(Math.round).join(" ");
    }),
  );

describe("the dialogs for a task and an event", () => {
  test("an event's end follows its start, whole days give the hours back, and Enter in the title saves the series", async () => {
    await withForm("new-event", {}, async (tab, sent) => {
      await until(() => hasFocus(tab), "title");
      await tab.keyboard.type("Abstimmung mit der Agentur");
      // the length stays when the start moves, by the hour and by the day
      await tab.getByRole("button", { name: "1,5 Std." }).click();
      expect(await moment(tab, "Ende")).toBe("14.01.2027 11:30");
      await write(tab, "Beginn", "time", "14:00");
      expect(await moment(tab, "Ende")).toBe("14.01.2027 15:30");
      await tab.getByRole("button", { name: "Nächsten Montag" }).click();
      expect(await moment(tab, "Beginn")).toBe("11.01.2027 14:00");
      expect(await moment(tab, "Ende")).toBe("11.01.2027 15:30");
      expect(await tab.getByRole("button", { name: "1,5 Std." }).getAttribute("aria-pressed")).toBe("true");

      // whole days there and back
      const allDay = tab.getByRole("switch", { name: "Ganztägig" });
      await allDay.press("Space");
      expect(await moment(tab, "Erster Tag")).toBe("11.01.2027");
      expect(await moment(tab, "Letzter Tag")).toBe("11.01.2027");
      await allDay.press("Space");
      expect(await moment(tab, "Beginn")).toBe("11.01.2027 14:00");
      expect(await moment(tab, "Ende")).toBe("11.01.2027 15:30");

      // the series in one sentence
      const sentence = tab.getByRole("dialog").getByRole("status").filter({ hasText: "Alle" });
      await pick(tab, "Wiederholen", "Alle zwei Wochen");
      expect(await sentence.textContent()).toBe("Alle zwei Wochen am Montag");
      await tab.getByRole("checkbox", { name: "Donnerstag" }).press("Space");
      expect(await sentence.textContent()).toBe("Alle zwei Wochen am Montag und Donnerstag");
      await pick(tab, "Endet", "An einem Tag");
      await write(tab, "Letzter Termin", "day", "25.03.2027");
      expect(await sentence.textContent()).toBe("Alle zwei Wochen am Montag und Donnerstag, zuletzt am 25. März 2027");

      await title(tab).press("Enter");
      await tab.getByRole("dialog").waitFor({ state: "detached" });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        title: "Abstimmung mit der Agentur",
        startsAt: "2027-01-11T13:00:00.000Z",
        endsAt: "2027-01-11T14:30:00.000Z",
        allDay: false,
        recurrence: { rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;UNTIL=20270325T225959Z" },
      });
    });
  }, 30_000);

  test("a quick day takes the place of a day the field refused, also when it is the one from before", async () => {
    await withForm("new-event", {}, async (tab) => {
      const today = tab.getByRole("button", { name: "Heute", exact: true });
      await today.click();
      expect(await moment(tab, "Beginn")).toBe("06.01.2027 10:00");
      await write(tab, "Beginn", "day", "31.11.2026");
      expect(await moment(tab, "Beginn")).toBe("31.11.2026 10:00");
      await today.click();
      expect(await moment(tab, "Beginn")).toBe("06.01.2027 10:00");

      await tab.getByRole("switch", { name: "Ganztägig" }).press("Space");
      await write(tab, "Erster Tag", "day", "31.11.2026");
      await today.click();
      expect(await moment(tab, "Erster Tag")).toBe("06.01.2027");
    });
  }, 30_000);

  test("a failed save says so without moving anything, keeps what was typed, and the next attempt is the same one", async () => {
    let settle = () => {};
    const slow = new Promise<void>((done) => {
      settle = done;
    });
    const answer = async (attempt: number) => {
      if (attempt > 1) return undefined;
      await slow;
      return Response.json({ message: "Der Space ist gerade gesperrt." }, { status: 503 });
    };
    await withForm("new-task", { answer }, async (tab, sent) => {
      await title(tab).fill("Startseite: Texte gegenlesen");
      await tab.getByRole("button", { name: "2 Std." }).click();
      await settled(tab);
      const before = await places(tab);
      await main(tab).click();
      // while it saves, the dialog keeps its shape and cannot be left halfway
      await until(() => main(tab).getAttribute("aria-busy"), "true");
      await settled(tab);
      expect(await places(tab)).toEqual(before);
      expect(await tab.getByRole("button", { name: "Abbrechen" }).isDisabled()).toBe(true);
      settle();
      const failure = tab.getByText("Nicht gespeichert. Der Space ist gerade gesperrt.");
      await failure.waitFor();
      await settled(tab);
      expect(await title(tab).inputValue()).toBe("Startseite: Texte gegenlesen");
      // every field stands where it stood; only the main action has a longer name now
      const fields = (all: string[]) => all.slice(0, -2);
      expect(fields(await places(tab))).toEqual(fields(before));
      await tab.getByRole("button", { name: "Erneut versuchen" }).click();
      await tab.getByRole("dialog").waitFor({ state: "detached" });
      expect(sent).toHaveLength(2);
      expect(sent[1]).toEqual(sent[0]!);
      expect(sent[0]!.requestKey).toBeTruthy();
    });
  }, 30_000);

  for (const view of [wide, phone])
    test(`${view.name} px: what is missing stands under its field, which takes the focus and comes into view`, async () => {
      await withForm("edit-event", { view }, async (tab, sent) => {
        await write(tab, "Ende", "time", "09:00");
        await main(tab).click();
        const wrong = tab.getByText("Das Ende liegt vor dem Beginn.");
        await wrong.waitFor();
        expect(await field(tab, "Ende").evaluate((element) => element.contains(document.activeElement))).toBe(true);
        expect(
          await wrong.evaluate((element) => {
            const body = element.closest(".k2-dialog-body")!.getBoundingClientRect();
            const box = element.getBoundingClientRect();
            return box.top >= body.top && box.bottom <= body.bottom;
          }),
        ).toBe(true);
        await write(tab, "Ende", "time", "10:45");
        expect(await wrong.count()).toBe(0);
        // the title comes first, wherever the form was scrolled to
        await title(tab).fill("");
        await main(tab).click();
        await tab.getByText("Der Termin braucht einen Titel.").waitFor();
        expect(await hasFocus(tab)).toBe("title");
        expect(await title(tab).getAttribute("aria-invalid")).toBe("true");
        expect(sent).toEqual([]);
      });
    }, 30_000);

  for (const view of [wide, phone])
    test(`${view.name} px: a start with only its day or only its time asks for the other part, and nothing else does`, async () => {
      await withForm("edit-event", { view }, async (tab, sent) => {
        const parts = field(tab, "Beginn").locator('input:not([type="hidden"])');
        const none = tab.getByText("Der Termin braucht einen Beginn.");
        const [day, time] = (await moment(tab, "Beginn")).split(" ") as [string, string];
        for (const { part, index, filled, words } of [
          { part: "time", index: 1, filled: time, words: "Bitte auch eine Uhrzeit eingeben." },
          { part: "day", index: 0, filled: day, words: "Bitte auch einen Tag eingeben." },
        ] as const) {
          await write(tab, "Beginn", part, "");
          await main(tab).click();
          const half = tab.getByText(words);
          await half.waitFor();
          expect(await none.count()).toBe(0);
          expect(await parts.nth(index).evaluate((input) => input === document.activeElement)).toBe(true);
          await settled(tab);
          expect(
            await half.evaluate((element) => {
              const body = element.closest(".k2-dialog-body")!.getBoundingClientRect();
              const box = element.getBoundingClientRect();
              return box.top >= body.top && box.bottom <= body.bottom;
            }),
          ).toBe(true);
          await write(tab, "Beginn", part, filled);
        }
        await write(tab, "Beginn", "day", "");
        await write(tab, "Beginn", "time", "");
        await main(tab).click();
        await none.waitFor();
        expect(await tab.locator(".k2-field-message[role=alert]").count()).toBe(1);
        expect(sent).toEqual([]);
        await write(tab, "Beginn", "day", day);
        // another time than before: the same one would be no change, and nothing to send
        await write(tab, "Beginn", "time", "11:15");
        await main(tab).click();
        await tab.getByRole("dialog").waitFor({ state: "detached" });
        expect(sent).toHaveLength(1);
      });
    }, 30_000);

  test("a day that is none says so at its field and saves nothing", async () => {
    await withForm("edit-event", {}, async (tab, sent) => {
      await write(tab, "Beginn", "day", "31.11.2026");
      await main(tab).click();
      await tab.getByText(/^Kein gültiges Datum/).waitFor();
      expect(await tab.evaluate(() => (document.activeElement as HTMLInputElement).value)).toBe("31.11.2026");
      expect(sent).toEqual([]);
    });
  }, 30_000);

  test("people and tags: the list is open with the focus, a name is found by its start, and every pick is a chip", async () => {
    await withForm("edit-task-empty", {}, async (tab, sent) => {
      const people = field(tab, "Zuständig");
      expect(await people.locator(".ti-search").count()).toBe(0);
      await people.getByRole("combobox").focus();
      await tab.getByRole("option", { name: "Mara Seidel" }).waitFor();
      await tab.getByRole("option", { name: "Mara Seidel" }).click();
      await tab.keyboard.type("ay reu");
      await until(() => visibleCount(tab.getByRole("option")), 1);
      await tab.keyboard.press("Enter");
      await people.locator(".k2-chip", { hasText: "Aylin Reuter" }).waitFor();
      expect(await people.locator(".k2-chip .k2-av").count()).toBe(2);
      // Escape ends the list, not the dialog
      await tab.keyboard.press("Escape");
      await until(() => visibleCount(tab.getByRole("option")), 0);
      await tab.getByRole("dialog").waitFor();

      await field(tab, "Tags").getByRole("combobox").focus();
      await tab.getByRole("option", { name: "Barrierefreiheit" }).click();
      await tab.keyboard.press("Escape");
      expect(await field(tab, "Tags").locator(".k2-chip").allTextContents()).toEqual(["Barrierefreiheit"]);
      await main(tab).click();
      await tab.getByRole("dialog").waitFor({ state: "detached" });
      expect(sent[0]).toEqual({
        addAssigneeIds: ["00000000-0000-4000-8000-000000000000", "00000000-0000-4000-8000-000000000020"],
        removeAssigneeIds: [],
        tagIds: ["Tag006"],
      });
    });
  }, 30_000);

  test("a person nobody has says so in the list", async () => {
    await withForm("edit-task", { locale: "en" }, async (tab) => {
      await field(tab, "Assignees").getByRole("combobox").focus();
      await tab.keyboard.type("Zacharias");
      await until(() => visibleCount(tab.getByRole("option")), 0);
      await tab.getByText("Nobody found").first().waitFor();
    });
  }, 20_000);

  test("a long title wraps, and a pasted break is a space", async () => {
    await withForm("edit-task-many", { view: phone }, async (tab) => {
      const lines = () =>
        title(tab).evaluate((area) => Math.round(area.clientHeight / Number.parseFloat(getComputedStyle(area).lineHeight)));
      expect(await lines()).toBeGreaterThan(2);
      expect(await title(tab).evaluate((area) => area.scrollHeight <= area.clientHeight)).toBe(true);
      await title(tab).fill("Startseite:\n  Texte gegenlesen");
      expect(await title(tab).inputValue()).toBe("Startseite: Texte gegenlesen");
      await until(lines, 1);
    });
  }, 20_000);

  for (const view of [wide, phone])
    test(`${view.name} px: every dialog has its names and nothing wider than itself`, async () => {
      for (const state of ["new-task-short", "new-event", "edit-task-many", "edit-event-many"])
        await withForm(state, { view }, async (tab) => {
          expect([state, await describeV2Page(tab, '[role="dialog"]')].join("\n")).not.toContain("Problems (");
          const wider = await tab
            .getByRole("dialog")
            .evaluate((dialog) =>
              [dialog, ...dialog.querySelectorAll("*")]
                .filter((element) => element.getBoundingClientRect().right > dialog.getBoundingClientRect().right + 1)
                .map((element) => element.className),
            );
          expect([state, ...wider]).toEqual([state]);
        });
    }, 40_000);
});
