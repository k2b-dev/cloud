import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, settled } from "../../test/browser";
import { card, focused, kinds, type Option, option, state, useChoiceScenes, withScene } from "../../test/v2-choice-lines.harness";

// What a locked option of a Choice does to presses, keys, marks, focus and the form, as points, as boxes and as cards.
// The long walk that mixes all of it stands in choice-lines.browser.test.ts.
useChoiceScenes();

/** The three ways in which a page can lock an option that is there. */
const ways = [
  ["in place", { kept: true }, false],
  ["with one new option object", {}, false],
  ["with new objects for all options", {}, true],
] as const;
const lock = (page: Page, values: string[], all = false) =>
  page.evaluate(({ values, all }) => window.__choice.lock(values, all), { values, all });
const answer = (page: Page, refuses?: "silent") => page.evaluate((refuses) => window.__choice.answer(refuses), refuses);
const marked = (page: Page) =>
  page
    .locator("label input")
    .evaluateAll((all) => all.flatMap((one) => (one instanceof HTMLInputElement && one.checked ? [one.value] : [])));
const valid = (page: Page) => page.evaluate(() => document.querySelector("form")!.checkValidity());
const button = (page: Page, name: string) => page.getByRole("button", { name });
/** What has the focus: the value of an option, or the words of a button. */
const place = async (page: Page) =>
  page.evaluate(() => {
    const now = document.activeElement;
    return now instanceof HTMLInputElement ? now.value : now instanceof HTMLButtonElement ? now.textContent : "";
  });

for (const kind of kinds) {
  const several = kind === "boxes";

  test(`${kind}: keys and presses pass over locked options, and no form sends them`, () =>
    withScene({ kind, lang: "en", value: ["b"], locked: ["a", "c"] }, async (page) => {
      await button(page, "before").focus();
      await page.keyboard.press("Tab");
      expect(await focused(page)).toBe("b");
      await page.keyboard.press(several ? "Tab" : "ArrowDown");
      if (several) await page.keyboard.press("Space");
      expect(await focused(page)).toBe("d");
      const both = several ? ["b", "d"] : ["d"];
      expect(await state(page)).toEqual({ sent: both, calls: [several ? both : "d"], shown: both });
      if (!several) {
        await page.keyboard.press("ArrowUp");
        expect(await focused(page)).toBe("b");
      }
      const before = await state(page);
      for (const part of [".k2-choice-end", ".k2-choice-reason", ".k2-choice-meta", ".k2-mark"])
        await card(page, "a").locator(part).click({ force: true });
      expect(await state(page)).toEqual(before);
    }));

  test(`${kind}: a chosen option that is locked from the start shows as chosen, is not sent, and hides no other from the keys`, () =>
    withScene({ kind, lang: "en", value: ["c"], locked: ["c"], required: true }, async (page) => {
      expect(await state(page)).toEqual({ sent: [], calls: [], shown: ["c"] });
      expect(await marked(page)).toEqual(["c"]);
      expect(await valid(page)).toBe(true);
      // the browser counts only its own group, so each point says its place among all of them
      expect(await page.locator("label input").evaluateAll((all) => all.map((one) => `${one.ariaPosInSet} of ${one.ariaSetSize}`))).toEqual(
        ["1 of 4", "2 of 4", "3 of 4", "4 of 4"].map((words) => (several ? "null of null" : words)),
      );
      await button(page, "before").focus();
      await page.keyboard.press("Tab");
      // no point of the browser's group is chosen, so the browser picks the open one it enters
      expect(["a", "b", "d"]).toContain(String(await focused(page)));
      await option(page, "b").focus();
      await page.keyboard.press("Space");
      const next = several ? ["b", "c"] : ["b"];
      expect(await state(page)).toEqual({ sent: ["b"], calls: [several ? next : "b"], shown: next });
      expect(await marked(page)).toEqual(next);
    }));

  for (const [way, how, all] of ways) {
    test(`${kind}: the chosen option gets locked ${way}, and a person chooses its neighbour, several times in a row`, () =>
      withScene({ kind, lang: "en", options: "plain", value: ["a"], required: true, ...how }, async (page) => {
        let chosen = ["a"];
        for (const [step, next] of ["b", "c", "b", "a", "d", "c", "d"].entries()) {
          const calls = (await state(page)).calls;
          const closed = chosen;
          await lock(page, closed, all);
          expect(await state(page)).toEqual({ sent: [], calls, shown: chosen });
          expect(await marked(page)).toEqual(chosen);
          expect(await valid(page)).toBe(true);
          if (step % 2) {
            await option(page, next).focus();
            await page.keyboard.press("Space");
          } else await card(page, next).click();
          chosen = several ? [...chosen, next].sort() : [next];
          const now = await state(page);
          expect(now.shown).toEqual(chosen);
          expect(now.sent).toEqual([next]);
          expect(await marked(page)).toEqual(chosen);
          if (several) {
            // the page takes the locked ones out itself
            await page.evaluate((next) => window.__choice.update(undefined, [next]), next);
            chosen = [next];
          }
        }
      }));

    test(`${kind}: the page answers a press by locking the pressed option ${way}, and the form sends the one that shows`, () =>
      withScene({ kind, lang: "en", options: "plain", value: ["a"], required: true, late: true, ...how }, async (page) => {
        const calls: (string | string[])[] = [];
        const locked: string[] = [];
        for (const next of ["b", "d"]) {
          await card(page, next).click();
          calls.push(several ? ["a", next] : next);
          locked.push(next);
          await lock(page, locked, all);
          await answer(page, "silent");
          expect(await state(page)).toEqual({ sent: ["a"], calls, shown: ["a"] });
          expect(await marked(page)).toEqual(["a"]);
          expect(await valid(page)).toBe(true);
        }
        // and it stays so when they can be chosen again
        await lock(page, [], all);
        expect(await state(page)).toEqual({ sent: ["a"], calls, shown: ["a"] });
        await card(page, "b").click();
        await answer(page);
        expect((await state(page)).sent).toEqual(several ? ["a", "b"] : ["b"]);
      }));
  }

  // a box stays as the person left it, as with every page that never answers a press
  if (!several)
    for (const [way, how, all] of ways)
      test(`${kind}: the page answers a press by locking the chosen option ${way}, and the form sends nothing`, () =>
        withScene({ kind, lang: "en", options: "plain", value: ["a"], required: true, late: true, ...how }, async (page) => {
          await card(page, "b").click();
          await lock(page, ["a"], all);
          await answer(page, "silent");
          expect(await state(page)).toEqual({ sent: [], calls: ["b"], shown: ["a"] });
          expect(await marked(page)).toEqual(["a"]);
          // the page hears a second press on the same option
          await card(page, "b").click();
          await answer(page);
          expect(await state(page)).toEqual({ sent: ["b"], calls: ["b", "b"], shown: ["b"] });
        }));

  for (const [way, how, all] of ways.slice(0, 2))
    test(`${kind}: a person changes their mind while the page has not answered, and another option gets locked ${way} in between`, () =>
      withScene({ kind, lang: "en", options: "plain", value: ["a"], late: true, ...how }, async (page) => {
        await card(page, "b").click();
        await lock(page, ["c"], all);
        await card(page, several ? "b" : "a").click();
        await answer(page);
        expect(await state(page)).toEqual({ sent: ["a"], calls: several ? [["a", "b"], ["a"]] : ["b", "a"], shown: ["a"] });
      }));

  for (const dialog of [undefined, "usual"] as const) {
    const where = dialog ? "in a dialog" : "on a page";
    for (const [way, how] of ways.slice(0, 2))
      test(`${kind}: the next Tab goes on from an option that gets locked ${way} while it has the focus, ${where}`, () =>
        withScene(
          { kind, lang: "en", value: ["c"], dialog, ...how },
          async (page) => {
            await option(page, "c").focus();
            await lock(page, ["c"]);
            await settled(page);
            await page.keyboard.press("Tab");
            // after a new row, as every new option object brings one, WebKit goes on from the option before it
            expect(await place(page)).toBe(way === "in place" || browserName !== "webkit" ? "d" : "b");
          },
          { drawn: !!dialog },
        ));

    test(`${kind}: the next Shift and Tab go back from an option that gets locked while it has the focus, ${where}`, () =>
      withScene(
        { kind, lang: "en", value: ["a"], dialog, kept: true },
        async (page) => {
          await option(page, "b").focus();
          await lock(page, ["b"]);
          await settled(page);
          await page.keyboard.press("Shift+Tab");
          expect(await place(page)).toBe("a");
        },
        { drawn: !!dialog },
      ));
  }

  test(`${kind}: a required choice asks at the first open option, and one with every option locked holds up no form`, () =>
    withScene({ kind, lang: "en", value: [], locked: ["a"], required: true, own: true }, async (page) => {
      const asked = () =>
        page
          .locator("label input")
          .evaluateAll((all) => all.find((one): one is HTMLInputElement => one instanceof HTMLInputElement && !one.checkValidity())?.value);
      expect(await asked()).toBe("b");
      await lock(page, ["a", "b"]);
      expect(await asked()).toBe("c");
      await card(page, "c").click();
      expect(await valid(page)).toBe(true);
      // a chosen one that is locked answers the question
      await lock(page, ["a", "b", "c"]);
      expect(await valid(page)).toBe(true);
      // a reset takes the choice back to its start, where nothing was chosen
      await button(page, "reset").click();
      expect((await state(page)).shown).toEqual([]);
      expect(await asked()).toBe("d");
      await lock(page, ["a", "b", "c", "d"]);
      expect(await valid(page)).toBe(true);
      // everyone sees why nothing can be chosen
      expect(await page.locator(".k2-choice-reason").count()).toBe(4);
      for (const reason of await page.locator(".k2-choice-reason").all()) await reason.waitFor({ state: "visible" });
    }));

  for (const own of [true, false])
    test(`${kind}: a reset with a chosen option that is locked, ${own ? "the choice" : "the page"} holds the value`, () =>
      withScene({ kind, lang: "en", value: ["d"], locked: ["d"], own }, async (page) => {
        await card(page, "a").click();
        const chosen = several ? ["a", "d"] : ["a"];
        const { calls } = await state(page);
        expect((await state(page)).shown).toEqual(chosen);
        await button(page, "reset").click();
        // the page's own value stays, as with every choice
        const back = own ? ["d"] : chosen;
        await page.waitForFunction(
          (back) => [...document.querySelectorAll<HTMLInputElement>("label input:checked")].map((one) => one.value).join() === back,
          back.join(),
        );
        expect(await state(page)).toEqual({ sent: own ? [] : ["a"], calls, shown: back });
      }));

  for (const disabled of ["choice", "form"] as const)
    test(`${kind}: a locked option is dimmed as the others while the whole ${disabled} is disabled`, () =>
      withScene({ kind, lang: "en", value: ["b"], locked: ["d"], disabled }, async (page) => {
        const strengths = await page
          .locator("label")
          .evaluateAll((all) =>
            all.map((label) => [label, label.querySelector(".k2-mark")!].map((part) => getComputedStyle(part).opacity)),
          );
        expect(strengths).toEqual(Array.from({ length: 4 }, () => ["0.5", "1"]));
      }));
}

for (const kind of ["points", "cards"] as const)
  for (const from of ["a", "b", "c"])
    test(`${kind}: a new list, a new value and new locks in one update, whichever options are the same objects, from ${from}`, () =>
      withScene({ kind, lang: "en", options: "plain", value: ["a"], required: true }, async (page) => {
        const wrong = await page.evaluate((from) => {
          const found: string[] = [];
          const values = ["a", "b", "c"];
          const make = (value: string, locked: string): Option => ({
            value,
            label: `Invoice ${value}`,
            unavailable: value === locked ? "Closed" : undefined,
          });
          const form = document.querySelector("form")!;
          for (const to of values)
            for (const lockedBefore of ["", from])
              for (const lockedAfter of ["", ...values])
                for (let mix = 0; mix < 8; mix++)
                  for (const turned of [false, true]) {
                    const before = values.map((value) => make(value, lockedBefore));
                    window.__choice.update(before, [from]);
                    const after = before.map((option, index) => (mix & (1 << index) ? option : make(option.value, lockedAfter)));
                    const open = after.some((option) => option.value === to && option.unavailable === undefined);
                    window.__choice.update(turned ? after.reverse() : after, [to]);
                    const inputs = [...document.querySelectorAll<HTMLInputElement>("label input")];
                    const list = (some: HTMLInputElement[]) => some.map((one) => one.value).join();
                    const shown = list(inputs.filter((one) => one.closest("label")!.querySelector(".k2-mark [data-checked]")));
                    const now = `shows ${shown} holds ${list(inputs.filter((one) => one.checked))} sends ${new FormData(form).getAll("invoice")} ${form.checkValidity()}`;
                    if (now !== `shows ${to} holds ${to} sends ${open ? to : ""} true`)
                      found.push(
                        `${from} to ${to}, locked ${lockedBefore} then ${lockedAfter}, mix ${mix}${turned ? " turned" : ""}: ${now}`,
                      );
                  }
          return found.slice(0, 5);
        }, from);
        expect(wrong).toEqual([]);
      }));
