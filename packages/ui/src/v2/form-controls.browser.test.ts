import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-form-controls.demo";
import { measureV2Layout } from "./testing";

// The form controls of v2 beyond text in a real engine, with v2.css: a field's reset deed in its label line, a locked
// select, tags, an image, a code, a disclosure and a folded group, each through the behaviour layer on the ui-sdk core.
// Runs in Chromium and in WebKit (TEST_BROWSER=webkit).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [bundle, markup, browser] = await Promise.all([demoBundle("../v2-form-controls"), serverMarkup("../v2-form-controls"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (
  run: (page: Page) => Promise<void>,
  width = 1440,
  options: { touch?: boolean; beforeMount?: (page: Page) => Promise<void> } = {},
) => {
  const touch = options.touch ?? width < 1024;
  const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: touch, hasTouch: touch });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
    );
    await options.beforeMount?.(page);
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const deeds = (page: Page) => page.evaluate(() => window.__deeds ?? []);
const field = (page: Page, label: string) => page.locator(".k2-field", { has: page.locator(".k2-field-label", { hasText: label }) });

for (const { width, touch } of [
  { width: 390, touch: true },
  { width: 390, touch: false },
  { width: 1440, touch: false },
  { width: 1440, touch: true },
])
  test(`fields at ${width} px (${touch ? "touch" : "pointer"}): server, mount, focus and typing keep their size`, async () => {
    const height = width < 1024 ? 44 : 36;
    const font = width < 1024 ? "16px" : "13px";
    const snapshot = (page: Page) =>
      page.locator(".k2-input, .k2-code-box").evaluateAll((controls) =>
        controls.map((control) => ({
          height: control.getBoundingClientRect().height,
          font: getComputedStyle(control.querySelector("input:not([type=hidden]), textarea") ?? control).fontSize,
        })),
      );
    let server: Awaited<ReturnType<typeof snapshot>> = [];
    await withPage(
      async (page) => {
        expect(await snapshot(page)).toEqual(server);
        for (const [label, value] of [
          ["Name", "Verbindung"],
          ["Passwort", "anderes-passwort"],
          ["Datum", "15.12.2026"],
          ["Uhrzeit", "10:45"],
          ["Akzentfarbe", "#2563eb"],
          ["Kopie", "anna@firma.example"],
        ] as const) {
          const control = field(page, label).locator(".k2-input").first();
          const input = control.locator("input:not([type=hidden])").first();
          const measure = () => control.evaluate((element) => element.getBoundingClientRect().height);
          expect(await measure()).toBe(height);
          expect(await input.evaluate((element) => getComputedStyle(element).fontSize)).toBe(font);
          await input.focus();
          await settled(page);
          expect(await measure()).toBe(height);
          await input.fill(value);
          await settled(page);
          expect(await measure()).toBe(height);
        }
        const select = field(page, "Sitzungsdauer").getByRole("combobox");
        const selectSize = () =>
          select.evaluate((element) => ({ height: element.getBoundingClientRect().height, font: getComputedStyle(element).fontSize }));
        expect(await selectSize()).toEqual({ height, font });
        await select.focus();
        await select.press("ArrowDown");
        await page.getByRole("option").first().waitFor();
        await page.keyboard.press("Escape");
        await settled(page);
        expect(await selectSize()).toEqual({ height, font });
        const textarea = field(page, "Beschreibung").locator("textarea");
        const textareaHeight = await textarea.evaluate((element) => element.getBoundingClientRect().height);
        expect(textareaHeight).toBe(60);
        expect(await textarea.evaluate((element) => getComputedStyle(element).fontSize)).toBe(font);
        await textarea.fill("Drei Zeilen bleiben frei.");
        await settled(page);
        expect(await textarea.evaluate((element) => element.getBoundingClientRect().height)).toBe(textareaHeight);
        const moment = field(page, "Zeitpunkt").locator(".k2-input");
        expect(await moment.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height))).toEqual([
          height,
          height,
        ]);
        for (const [input, desktopHeight] of [
          [page.getByRole("searchbox", { name: "Verbindungen suchen" }), 28],
          [field(page, "Person").getByRole("searchbox"), 32],
        ] as const) {
          const measure = () =>
            input.evaluate((element) => ({
              height: element.parentElement!.getBoundingClientRect().height,
              font: getComputedStyle(element).fontSize,
            }));
          const expected = { height: width < 1024 ? 44 : desktopHeight, font };
          expect(await measure()).toEqual(expected);
          await input.focus();
          await settled(page);
          expect(await measure()).toEqual(expected);
          await input.fill("Anna");
          await settled(page);
          expect(await measure()).toEqual(expected);
        }
        const searchBar = page.getByRole("button", { name: "Suchen", exact: true });
        expect(await searchBar.evaluate((element) => element.getBoundingClientRect().height)).toBe(28);
        expect(await searchBar.evaluate((element) => element.closest(".k2-bar")!.getBoundingClientRect().height)).toBe(
          width < 1024 ? 52 : 40,
        );
        const code = field(page, "Code vom anderen Gerät");
        expect(
          await code
            .locator(".k2-code-box")
            .first()
            .evaluate((element) => element.getBoundingClientRect().height),
        ).toBe(height);
        if (width < 1024) {
          expect(await code.locator("input").evaluate((element) => getComputedStyle(element).fontSize)).toBe("16px");
          expect(
            await code
              .locator(".k2-code-box")
              .first()
              .evaluate((element) => getComputedStyle(element).fontSize),
          ).toBe("16px");
        }
        await code.locator("input").fill("123456");
        await settled(page);
        expect(
          await code
            .locator(".k2-code-box")
            .first()
            .evaluate((element) => element.getBoundingClientRect().height),
        ).toBe(height);
        // A disabled select and an invalid password reserve the same field height; buttons keep their own scale.
        expect(
          await field(page, "Verfahren")
            .locator(".k2-input")
            .evaluate((element) => element.getBoundingClientRect().height),
        ).toBe(height);
        expect(
          await page
            .getByRole("button", { name: "Auf Standard zurücksetzen" })
            .evaluate((element) => element.getBoundingClientRect().height),
        ).toBe(20);
        expect(
          await page
            .locator(".k2-image-end .k2-btn")
            .first()
            .evaluate((element) => element.getBoundingClientRect().height),
        ).toBe(36);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      },
      width,
      {
        touch,
        beforeMount: async (page) => {
          server = await snapshot(page);
        },
      },
    );
  });

for (const touch of [false, true])
  test(`a Check with a hidden label keeps its name, box width, first render and hit area (${touch ? "touch" : "mouse"})`, async () => {
    let serverBox: { x: number; y: number; width: number; height: number } | null = null;
    await withPage(
      async (page) => {
        const input = page.getByRole("checkbox", { name: "Karte auswählen", exact: true });
        const check = page.locator('[data-k2-part="Check"][data-label-hidden]');
        const box = await check.boundingBox();
        const mark = await check.locator(".k2-check").boundingBox();
        expect(box).not.toBeNull();
        expect(mark).not.toBeNull();
        expect(Math.abs(box!.width - mark!.width)).toBeLessThanOrEqual(0.5);
        expect(box).toEqual(serverBox);
        expect(await input.isChecked()).toBe(false);
        const hit = await input.boundingBox();
        const plainHit = await page.getByRole("checkbox", { name: "Benachrichtigen", exact: true }).boundingBox();
        expect(hit?.width).toBe(plainHit?.width);
        expect(hit?.height).toBe(plainHit?.height);
        if (touch) {
          expect(await page.evaluate(() => matchMedia("(any-pointer: coarse)").matches)).toBe(true);
          await input.tap();
        } else await input.click();
        expect(await input.isChecked()).toBe(true);
        await settled(page);
        expect(await check.boundingBox()).toEqual(box);
      },
      touch ? 390 : 1440,
      {
        touch,
        beforeMount: async (page) => {
          await settled(page);
          serverBox = await page.locator('[data-k2-part="Check"][data-label-hidden]').boundingBox();
        },
      },
    );
  });

test("a held switch: a press asks its holder and the box stays as the holder keeps it", async () => {
  await withPage(async (page) => {
    const toggle = page.getByRole("switch", { name: "Erst fragen", exact: true });
    await page.locator("label").filter({ has: toggle }).click();
    expect(await deeds(page)).toEqual(["asked true"]);
    expect(await toggle.isChecked()).toBe(false);
    expect(await page.locator('[data-k2-part="Check"]', { has: toggle }).locator(".k2-switch").getAttribute("data-checked")).toBeNull();
    // the next press asks the same again, not the opposite of a box the holder never set
    await page.locator("label").filter({ has: toggle }).click();
    expect(await deeds(page)).toEqual(["asked true", "asked true"]);
  });
});

test("a held mixed box: a press by pointer or by Space asks its holder and the box stays mixed", async () => {
  await withPage(async (page) => {
    const box = page.getByRole("checkbox", { name: "Einige gewählt", exact: true });
    const mixedNow = () => box.evaluate((input) => (input as HTMLInputElement).indeterminate);
    const setNow = () => box.evaluate((input) => (input as HTMLInputElement).checked);
    expect(await mixedNow()).toBe(true);
    await page.locator("label").filter({ has: box }).click();
    expect(await mixedNow()).toBe(true);
    expect(await setNow()).toBe(false);
    await box.focus();
    await page.keyboard.press("Space");
    expect(await mixedNow()).toBe(true);
    expect(await setNow()).toBe(false);
    // the drawn minus and the box tell the same
    expect(await page.locator('[data-k2-part="Check"]', { has: box }).locator(".k2-check").getAttribute("data-checked")).toBe("");
    expect(await deeds(page)).toEqual(["mixed asked true", "mixed asked true"]);
  });
});

test("server markup: the code is one named input under drawn boxes, the folded group's content is not sent", () => {
  expect(markup).toContain('autocomplete="one-time-code"');
  expect(markup).toContain('maxlength="6"');
  expect(markup.match(/class="k2-code-box ?"/g)?.length).toBe(6);
  expect(markup).toContain('data-k2-part="TagsInput"');
  expect(markup).toContain('aria-label="Fertig"');
  expect(markup).toContain(">werkstatt.example<");
  expect(markup).toContain('aria-expanded="false"');
  expect(markup).not.toContain("Drei Pakete");
  // a closed answer is not sent: the server and the first render show the same closed disclosure
  expect(markup).not.toContain("Sie gelten bis zu ihrem Ende weiter.");
});

test("field action: in the 20 px label line, the field keeps its height, a press runs it", async () => {
  await withPage(async (page) => {
    const session = field(page, "Sitzungsdauer");
    const plain = field(page, "Tarif");
    const [withAction, without] = [await session.boundingBox(), await plain.boundingBox()];
    expect(withAction?.height).toBe(without?.height);
    const action = page.getByRole("button", { name: "Auf Standard zurücksetzen" });
    const [label, button] = [await session.locator(".k2-field-label").boundingBox(), await action.boundingBox()];
    expect(button?.height).toBe(20);
    expect(Math.round((button?.y ?? 0) - (label?.y ?? 0))).toBe(0);
    await action.focus();
    await page.keyboard.press("Enter");
    expect(await deeds(page)).toEqual(["reset"]);
    expect(await session.locator(".k2-input-value").textContent()).toBe("24 Stunden");
  });
});

test("field action with an address reads as a link in the link colour; an error carries its sign before its words", async () => {
  await withPage(async (page) => {
    const password = field(page, "Passwort");
    const link = password.getByRole("link", { name: "Passwort vergessen?" });
    const deed = page.getByRole("button", { name: "Auf Standard zurücksetzen" });
    const colour = (locator: typeof link) => locator.evaluate((element) => getComputedStyle(element).color);
    const blueInk = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--k2-blue-ink)";
      document.querySelector(".k2-ui")!.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    });
    // a way elsewhere is a link in the link colour; a deed of the field keeps the quiet text colour
    expect(await link.getAttribute("href")).toBe("#forgot");
    expect(await colour(link)).toBe(blueInk);
    expect(await colour(deed)).not.toBe(blueInk);
    // the error: its sign first, on the line of its words, which stay the message's whole text
    const message = password.locator(".k2-field-message[data-error]");
    expect(await message.textContent()).toBe("Benutzername oder Passwort stimmt nicht.");
    const [sign, words] = await message.evaluate((element) => {
      const icon = element.firstElementChild!;
      const range = document.createRange();
      range.selectNodeContents(element.lastChild!);
      return [icon.getBoundingClientRect(), range.getBoundingClientRect()].map((box) => ({
        left: box.left,
        right: box.right,
        top: box.top,
      }));
    });
    expect(await message.locator(":scope > [data-k2-part=Icon]").getAttribute("data-name")).toBe("alert-circle");
    expect(sign!.right).toBeLessThanOrEqual(words!.left);
    expect(Math.abs(sign!.top - words!.top)).toBeLessThanOrEqual(3);
  });
});

for (const width of [1440, 390])
  test(`select at ${width} px: a long address keeps its ends in the field and the whole address as a hint and accessible name`, async () => {
    const full = "Annabelle Wohlgemuth-Lindqvist <annabelle.wohlgemuth-lindqvist@tischlerei-wohlgemuth-lindqvist.example>";
    await withPage(async (page) => {
      // what a box shows of a value: its words, whether its start and its domain stand whole in it, and its hint
      const shown = (selector: string) =>
        page
          .locator(selector)
          .first()
          .evaluate((box) => {
            const inner = box.getBoundingClientRect();
            const clipped = (element: Element | null) => !element || element.scrollWidth > element.clientWidth + 1;
            const domain = box.querySelector("[data-end]");
            const end = domain?.getBoundingClientRect();
            const style = domain && getComputedStyle(domain);
            return {
              text: box.querySelector(".k2-hidden-text")?.textContent ?? box.textContent,
              title: box.querySelector("[title]")?.getAttribute("title") ?? box.getAttribute("title"),
              start: (box.querySelector("[data-start]")?.textContent ?? "").slice(0, 9),
              domain: domain?.textContent ?? "",
              domainWhole: !clipped(domain) && !!end && end.right <= inner.right + 1,
              domainSafe:
                !!end &&
                end.width > 0 &&
                end.right <= inner.right + 1 &&
                (!clipped(domain) || (style?.overflow === "hidden" && style.textOverflow === "ellipsis")),
            };
          });
      const trigger = field(page, "Absender").locator(".k2-input-value");
      const value = await shown(".k2-field:has(.k2-field-name:text-is('Absender')) .k2-input-value");
      expect(value).toMatchObject({
        text: full,
        title: full,
        start: "Annabelle",
        domain: "@tischlerei-wohlgemuth-lindqvist.example>",
        domainSafe: true,
      });
      // At 16 px the domain may need ellipsis, depending on the engine's font metrics; never require clipping.
      if (width >= 1024) expect(value.domainWhole).toBe(true);
      expect(await trigger.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      await trigger.click();
      await page.locator('[role="option"]').first().waitFor();
      // assistive technology hears each address whole, as written
      expect(await page.getByRole("listbox", { name: "Absender" }).ariaSnapshot()).toContain(`- option "${full}" [selected]`);
      expect(await shown('[role="option"]')).toMatchObject({ title: full, start: "Annabelle", domainWhole: true });
    }, width);
  });

for (const width of [1440, 390])
  test(`choice with faces at ${width} px: each option leads with its person, named by its words alone; one or several, by keys, sent with the form`, async () => {
    await withPage(async (page) => {
      const owner = field(page, "Zuständig");
      const team = field(page, "Beteiligt");
      // the names stay the words of the options; the face says nothing a second time
      expect(await owner.ariaSnapshot()).toContain('- radio "Jonas Wolf"');
      expect(await team.ariaSnapshot()).toContain('- checkbox "Jonas Wolf" [checked]');
      expect(await team.getByRole("group").count()).toBeGreaterThan(0);
      // the face stands before the words, 20 px on the line of the words, and the mark stays first
      const line = await owner
        .locator(".k2-choice")
        .first()
        .evaluate((choice) => {
          const mark = choice.querySelector(".k2-mark")!.getBoundingClientRect();
          const face = choice.querySelector(".k2-av")!.getBoundingClientRect();
          const text = choice.querySelector(".k2-choice-text")!.getBoundingClientRect();
          return {
            size: [Math.round(face.width), Math.round(face.height)],
            order: mark.right <= face.left && face.right <= text.left,
            middle: Math.abs(face.top + face.height / 2 - (text.top + 10)) <= 1,
          };
        });
      expect(line).toEqual({ size: [20, 20], order: true, middle: true });
      // keys: an arrow moves the one choice, Space adds another person
      await owner.getByRole("radio", { name: "Anna Berg" }).focus();
      await page.keyboard.press("ArrowDown");
      expect(await owner.getByRole("radio", { name: "Jonas Wolf" }).isChecked()).toBe(true);
      await team.getByRole("checkbox", { name: "Mia Lindqvist-Oswald" }).focus();
      await page.keyboard.press("Space");
      expect(entriesOf((await sent(page)).entries, "owner")).toEqual(["jonas"]);
      expect(entriesOf((await sent(page)).entries, "team")).toEqual(["jonas", "mia"]);
      // the form's reset puts both back
      await reset(page);
      await page.waitForFunction(() => document.querySelectorAll('#sent input[name="team"]:checked').length === 1);
      expect(entriesOf((await sent(page)).entries, "owner")).toEqual(["anna"]);
      expect(entriesOf((await sent(page)).entries, "team")).toEqual(["jonas"]);
    }, width);
  });

for (const width of [1440, 390])
  test(`slider at ${width} px: a unit reads after the number and is heard with it; on the phone the thumb takes a finger (44 px)`, async () => {
    await withPage(async (page) => {
      const corners = field(page, "Ecken");
      const thumb = corners.getByRole("slider", { name: "Ecken" });
      expect(await corners.locator(".k2-slider-value").textContent()).toBe("12 px");
      expect(await thumb.getAttribute("aria-valuetext")).toBe("12 px");
      await thumb.focus();
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(() => document.querySelectorAll(".k2-slider-value")[0]?.textContent === "13 px");
      expect(await thumb.getAttribute("aria-valuetext")).toBe("13 px");
      // the press area is the control (a press anywhere on it sets the thumb there): 36 px high, 44 px on the phone,
      // where a finger takes it; points around the thumb reach the control
      const out = width < 1024 ? 21 : 17;
      const area = await corners.locator(".k2-slider-control").evaluate((control, reach) => {
        const thumb = control.querySelector(".k2-slider-thumb")!.getBoundingClientRect();
        const x = thumb.left + thumb.width / 2;
        const y = thumb.top + thumb.height / 2;
        return {
          height: Math.round(control.getBoundingClientRect().height),
          reached: [
            [x, y - reach],
            [x, y + reach],
          ].every(([px, py]) => control.contains(document.elementFromPoint(px!, py!))),
        };
      }, out);
      expect(area).toEqual({ height: width < 1024 ? 44 : 36, reached: true });
      // a press near the start of the control, away from the thumb, sets the thumb there
      const control = await corners.locator(".k2-slider-control").boundingBox();
      await page.mouse.click((control?.x ?? 0) + 2, (control?.y ?? 0) + (control?.height ?? 0) / 2);
      await page.waitForFunction(() => {
        const range = [...document.querySelectorAll<HTMLInputElement>('input[type="range"]')].find((input) =>
          input.getAttribute("aria-valuetext")?.endsWith("px"),
        );
        return Number(range?.getAttribute("aria-valuenow")) <= 1;
      });
    }, width);
  });

test("choice held by the page: after a form's reset the boxes and the entries sent are what the page holds", async () => {
  await withPage(async (page) => {
    const notify = field(page, "Benachrichtigen");
    await notify.getByRole("checkbox", { name: "Auf dem Telefon" }).click();
    expect(entriesOf((await sent(page)).entries, "notify")).toEqual(["mail", "push"]);
    await reset(page);
    // one task later the boxes show the page's choice again
    await page.waitForFunction(() => document.querySelectorAll('#sent input[name="notify"]:checked').length === 2);
    expect(entriesOf((await sent(page)).entries, "notify")).toEqual(["mail", "push"]);
  });
});

test("choice of several that is required: the form cannot be sent until one is chosen", async () => {
  await withPage(async (page) => {
    const crew = field(page, "Mannschaft");
    const valid = () => page.evaluate(() => document.querySelector<HTMLInputElement>('input[name="crew"]')?.validity.valid);
    expect(await valid()).toBe(false);
    // the reason asks for one of them, and no box is marked as mandatory on its own
    expect(await page.evaluate(() => document.querySelector<HTMLInputElement>('input[name="crew"]')?.validationMessage)).toBe(
      "Mindestens eine Option auswählen.",
    );
    expect(await page.evaluate(() => document.querySelectorAll('input[name="crew"][required]').length)).toBe(0);
    await crew.getByRole("checkbox", { name: "Jonas Wolf" }).click();
    expect(await valid()).toBe(true);
    // one box is enough: the second is never asked for
    expect(
      await page.evaluate(() => [...document.querySelectorAll<HTMLInputElement>('input[name="crew"]')].every((box) => box.validity.valid)),
    ).toBe(true);
    // with none chosen again the field asks again, in the language of the page
    await page.evaluate(() => {
      document.documentElement.lang = "en";
    });
    await crew.getByRole("checkbox", { name: "Jonas Wolf" }).click();
    await page.waitForFunction(
      () => document.querySelector<HTMLInputElement>('input[name="crew"]')?.validationMessage === "Choose at least one option.",
    );
  });
});

test("select in a right-to-left page: an address keeps its own order, name first and domain last", async () => {
  await withPage(async (page) => {
    const order = await page.locator('[dir="rtl"] .k2-ends').evaluate((ends) => {
      const start = ends.querySelector("[data-start]")!.getBoundingClientRect();
      const end = ends.querySelector("[data-end]")!.getBoundingClientRect();
      return start.left < end.left;
    });
    expect(order).toBe(true);
    // a value that is no address carries no hint of its own
    expect(await field(page, "Tarif").locator(".k2-input-value [title]").count()).toBe(0);
  });
});

test("select: a locked select takes no focus and opens nothing; a dimmed option is skipped", async () => {
  await withPage(async (page) => {
    const locked = field(page, "Verfahren").locator("[data-select]");
    expect(await locked.isDisabled()).toBe(true);
    await locked.click({ force: true });
    expect(await page.locator('[data-slot="select-content"]:visible').count()).toBe(0);
    const plan = field(page, "Tarif").locator("[data-select]");
    await plan.focus();
    await page.keyboard.press("ArrowDown");
    await page.getByRole("listbox", { name: "Tarif" }).waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    expect(await deeds(page)).toEqual(["plan:pro"]);
  });
});

for (const width of [390, 1440])
  test(`tags at ${width} px: long values wrap inside their chip and keep the remove button contained`, async () => {
    await withPage(async (page) => {
      const tags = field(page, "Erlaubte Domains").locator("[data-tags]");
      const input = tags.locator("input:not([type=hidden])").first();
      const value = `Bestand · 李明 🚲 ${"ErsatzteilversorgungBodensee".repeat(4)}`;
      await input.fill(value);
      await input.press("Enter");
      const chip = tags.locator(":scope > .k2-chip", { hasText: value });
      await chip.waitFor();
      const geometry = await chip.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const field = element.parentElement!.getBoundingClientRect();
        const remove = element.querySelector("button")!.getBoundingClientRect();
        const inside = (rect: DOMRect, bounds: DOMRect) =>
          rect.left >= bounds.left - 0.5 &&
          rect.right <= bounds.right + 0.5 &&
          rect.top >= bounds.top - 0.5 &&
          rect.bottom <= bounds.bottom + 0.5;
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        const words: DOMRect[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent?.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          words.push(...range.getClientRects());
        }
        return {
          contained: inside(box, field),
          wordsContained: words.every((rect) => inside(rect, box) && rect.right <= remove.left),
          removeContained: inside(remove, box),
          removeWidth: remove.width,
          wraps: box.height > 24,
          font: getComputedStyle(element).fontSize,
        };
      });
      expect(geometry).toEqual({
        contained: true,
        wordsContained: true,
        removeContained: true,
        removeWidth: 20,
        wraps: true,
        font: width < 1024 ? "16px" : "13px",
      });
      expect(await chip.textContent()).toBe(value);
      await chip.getByRole("button").click();
      await chip.waitFor({ state: "detached" });
      expect((await deeds(page)).at(-1)).toBe("tags:werkstatt.example");
    }, width);
  });

test("tags: Enter adds the typed text as a chip, Backspace in the empty field takes it back, a chip's x removes it", async () => {
  await withPage(async (page) => {
    const input = field(page, "Erlaubte Domains").locator("input:not([type=hidden])").first();
    await input.click();
    await page.keyboard.type("k2b.example");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector("[data-tags]")?.querySelectorAll(":scope > .k2-chip").length === 2);
    expect(await deeds(page)).toEqual(["tags:werkstatt.example,k2b.example"]);
    expect(await input.inputValue()).toBe("");
    await input.focus();
    await page.keyboard.press("Backspace");
    await page.waitForFunction(() => document.querySelector("[data-tags]")?.querySelectorAll(":scope > .k2-chip").length === 1);
    // each value is sent under the field's name
    expect(
      await page
        .locator('input[type="hidden"][name="domains"]')
        .evaluateAll((inputs) => inputs.map((input) => (input instanceof HTMLInputElement ? input.value : ""))),
    ).toEqual(["werkstatt.example"]);
    await page.getByRole("button", { name: "werkstatt.example entfernen", exact: true }).click();
    await page.waitForFunction(() => document.querySelector("[data-tags]")?.querySelectorAll(":scope > .k2-chip").length === 0);
    expect((await deeds(page)).at(-1)).toBe("tags:");
  });
});

for (const width of [390, 1440])
  test(`tags at ${width} px: replacing a partial match with an existing tag never toggles the chip`, async () => {
    await withPage(async (page) => {
      const tags = field(page, "Schlagwörter");
      const input = tags.getByRole("combobox");
      await input.click();
      await input.pressSequentially("Früh");
      await page.getByRole("option", { name: "Frühling" }).waitFor();
      await input.fill("ARCHIV");
      await input.press("Enter");
      expect(await deeds(page)).toEqual([]);
      expect(await tags.locator(".k2-chip").allTextContents()).toEqual(["Archiv"]);
      expect(await input.inputValue()).toBe("");
    }, width);
  });

test("tags: Enter adds a partial match as typed, arrows and a click pick suggestions", async () => {
  await withPage(async (page) => {
    const input = field(page, "Schlagwörter").getByRole("combobox");
    await input.click();
    await input.fill("Früh");
    await page.getByRole("option", { name: "Frühling" }).waitFor();
    await input.press("Enter");
    expect(await deeds(page)).toEqual(["labels:Archiv,Früh"]);
    await input.fill("Frü");
    await input.press("ArrowDown");
    await input.press("Enter");
    expect((await deeds(page)).at(-1)).toBe("labels:Archiv,Früh,Frühling");
    await input.fill("FRÜHLING");
    await page.getByRole("option", { name: "Frühling" }).waitFor({ state: "hidden" });
    await input.press("Enter");
    expect(await deeds(page)).toHaveLength(2);
    await input.fill("Jahr");
    await page.getByRole("option", { name: "Jahresende" }).click();
    expect((await deeds(page)).at(-1)).toBe("labels:Archiv,Früh,Frühling,Jahresende");
  });
});

test("tags: Enter during composition leaves the query and the highlighted suggestion alone", async () => {
  await withPage(async (page) => {
    const input = field(page, "Schlagwörter").getByRole("combobox");
    await input.fill("Früh");
    await page.getByRole("option", { name: "Frühling" }).waitFor();
    await input.press("ArrowDown");
    for (const safari of [false, true]) {
      const untouched = await input.evaluate((element, safari) => {
        const event = new KeyboardEvent("keydown", { key: "Enter", isComposing: !safari, bubbles: true, cancelable: true });
        if (safari) Object.defineProperty(event, "keyCode", { value: 229 });
        return element.dispatchEvent(event);
      }, safari);
      expect(untouched).toBe(true);
      expect(await input.inputValue()).toBe("Früh");
      expect(await deeds(page)).toEqual([]);
    }
    await input.press("Enter");
    expect(await deeds(page)).toEqual(["labels:Archiv,Frühling"]);
  });
});

for (const width of [320, 1440])
  test(`tags at ${width} px: the check adds the draft, stays clear of wrapped chips and finishes only when empty`, async () => {
    await withPage(async (page) => {
      const tags = field(page, "Schlagwörter").locator("[data-tags]");
      const input = tags.getByRole("combobox");
      const done = tags.getByRole("button", { name: "Fertig", exact: true });
      await input.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await settled(page);
      expect(await done.getAttribute("type")).toBe("button");
      expect(await done.locator(".ti-check").getAttribute("aria-hidden")).toBe("true");
      expect(await field(page, "Erlaubte Domains").locator(".k2-input-end").count()).toBe(0);
      const press = () => (width < 1024 ? done.tap() : done.click());
      await input.fill("Früh");
      await page.getByRole("option", { name: "Frühling" }).waitFor();
      await press();
      expect(await deeds(page)).toEqual(["labels:Archiv,Früh"]);
      expect(await input.inputValue()).toBe("");
      expect(await input.evaluate((element) => document.activeElement === element)).toBe(true);
      await input.fill("ARCHIV");
      await press();
      expect(await deeds(page)).toEqual(["labels:Archiv,Früh"]);
      const long = "ÜberregionalerAusstellungsbestand".repeat(4);
      await input.fill(long);
      await press();
      await tags.locator(".k2-chip", { hasText: long }).waitFor();
      await settled(page);
      const geometry = await done.evaluate(
        (button, target) => {
          const box = button.getBoundingClientRect();
          const field = button.closest("[data-tags]")!;
          const frame = field.getBoundingClientRect();
          const cells = [...field.querySelectorAll(".k2-chip,input")];
          const input = cells.at(-1)!.getBoundingClientRect();
          const hit = (x: number, y: number) => button.contains(document.elementFromPoint(frame.right - 1 - x, frame.bottom - 1 - y));
          return {
            wrap: frame.height > 44,
            right: frame.right - box.right,
            clear: cells.every((el) => el.getBoundingClientRect().right <= box.left - 4),
            beside: input.top >= box.top && input.bottom <= box.bottom,
            overflow: field.scrollWidth - field.clientWidth,
            target: [1, target - 1].every((edge) => hit(edge, target / 2) && hit(target / 2, edge)),
          };
        },
        width < 1024 ? 44 : 36,
      );
      expect(geometry).toEqual({ wrap: true, right: 4, clear: true, beside: true, overflow: 0, target: true });
      await press();
      expect(await deeds(page)).toEqual(["labels:Archiv,Früh", `labels:Archiv,Früh,${long}`, "labels:done"]);
    }, width);
  });

test("tags: Tab takes the draft to the check and an outstanding change cannot end the edit", async () => {
  await withPage(async (page) => {
    const tags = field(page, "Schlagwörter");
    const input = tags.getByRole("combobox");
    const done = tags.getByRole("button", { name: "Fertig" });
    await page.evaluate(() => {
      window.__k2Gate = new Promise((done) => {
        Reflect.set(window, "__k2Open", done);
      });
    });
    await input.fill("Früh");
    await page.getByRole("option", { name: "Frühling" }).waitFor();
    await input.press("Tab");
    expect(await done.evaluate((button) => button === document.activeElement)).toBe(true);
    expect(await input.inputValue()).toBe("Früh");
    await page.keyboard.press("Enter");
    await tags.locator("button[aria-label=Fertig]:disabled").waitFor();
    expect(await input.inputValue()).toBe("Früh");
    await done.dispatchEvent("click");
    expect(await deeds(page)).toEqual(["labels:Archiv,Früh"]);
    await page.evaluate(() => Reflect.get(window, "__k2Open")?.());
    await tags.locator(".k2-chip", { hasText: "Früh" }).waitFor();
    expect(await input.inputValue()).toBe("");
    await input.press("Enter");
    expect(await deeds(page)).toEqual(["labels:Archiv,Früh", "labels:done"]);
  });
});

test("tags: a rejected change keeps the draft for another press without retyping", async () => {
  await withPage(async (page) => {
    const tags = field(page, "Schlagwörter");
    const input = tags.getByRole("combobox");
    const done = tags.getByRole("button", { name: "Fertig" });
    await page.evaluate(() => {
      window.__k2Gate = new Promise((_, reject) => {
        Reflect.set(window, "__rejectTag", reject);
      });
    });
    const draft = "Neue    Gebu\u0308hr";
    await input.fill(draft);
    await done.tap();
    await tags.locator("button[aria-label=Fertig]:disabled").waitFor();
    await page.evaluate(() => {
      Reflect.get(window, "__rejectTag")(new Error("Save failed"));
      delete window.__k2Gate;
    });
    await tags.getByText("Schlagwort nicht gespeichert.").waitFor();
    expect(await input.inputValue()).toBe(draft);
    expect(await tags.locator(".k2-chip").allTextContents()).toEqual(["Archiv"]);
    await done.tap();
    await tags.locator(".k2-chip", { hasText: "Neue Gebühr" }).waitFor();
    expect(await input.inputValue()).toBe("");
    expect(await deeds(page)).toEqual([`labels:Archiv,${draft}`, `labels:Archiv,${draft}`]);
    await done.tap();
    expect((await deeds(page)).at(-1)).toBe("labels:done");
  }, 390);
});

test("tags: distinct spacing survives in an ordinary field", async () => {
  await withPage(async (page) => {
    const tags = field(page, "Erlaubte Domains");
    const input = tags.getByRole("combobox");
    for (const value of ["A B", "A   B"]) {
      await input.fill(value);
      await input.press("Enter");
    }
    expect(await tags.locator(".k2-chip").allTextContents()).toEqual(["werkstatt.example", "A B", "A   B"]);
  });
});

test("tags: composition, a disabled field and an invalid address never signal completion", async () => {
  await withPage(async (page) => {
    const fieldDone = (label: string) => field(page, label).getByRole("button", { name: "Fertig", exact: true });
    const locked = fieldDone("Gesperrte Server");
    expect(await locked.isDisabled()).toBe(true);
    await locked.dispatchEvent("click");
    const tags = field(page, "Schlagwörter").getByRole("combobox");
    await tags.focus();
    await tags.dispatchEvent("compositionstart");
    await fieldDone("Schlagwörter").click();
    await tags.dispatchEvent("compositionend");
    const address = field(page, "Kopie").getByRole("combobox");
    await address.fill("kein-at");
    await fieldDone("Kopie").click();
    expect(await address.getAttribute("aria-invalid")).toBe("true");
    expect(await address.inputValue()).toBe("kein-at");
    await address.fill("lea@example.org");
    await fieldDone("Kopie").click();
    await field(page, "Kopie").locator(".k2-chip", { hasText: "lea@example.org" }).waitFor();
    expect(await deeds(page)).toEqual([]);
    await fieldDone("Kopie").press("Space");
    expect(await deeds(page)).toEqual(["cc:done"]);
  });
});

test("image: a picked file becomes the value through transform, the preview shows it, remove clears it", async () => {
  await withPage(async (page) => {
    const logo = field(page, "Logo");
    expect(await logo.getAttribute("role")).toBe("group");
    await logo.locator('input[type="file"]').setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: Buffer.from("logo") });
    await logo.locator(".k2-image-preview > img").waitFor();
    expect(await deeds(page)).toEqual(["image:set"]);
    expect(await logo.getByRole("button", { name: "Bild ändern" }).count()).toBe(1);
    await logo.getByRole("button", { name: "Bild entfernen" }).click();
    await logo.locator(".k2-image-preview > img").waitFor({ state: "detached" });
    expect(await deeds(page)).toEqual(["image:set", "image:none"]);
    // a file that `accept` rules out says so at the field
    await logo.locator('input[type="file"]').setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
    await logo.getByRole("alert").waitFor();
  });
});

for (const width of [320, 390, 1440]) {
  test(`code at ${width} px: every drawn box passes a click or tap through to the one real input`, async () => {
    await withPage(async (page) => {
      const code = page.getByRole("textbox", { name: "Code vom anderen Gerät" });
      if (width === 320) await page.addStyleTag({ content: ".k2-ui .k2-code { max-width: 258px }" });
      await code.scrollIntoViewIfNeeded();
      const boxes = page.locator(".k2-code-box");
      expect(await boxes.count()).toBe(6);
      const input = await code.boundingBox();
      const last = await boxes.last().boundingBox();
      expect(last!.x + last!.width).toBeLessThanOrEqual(input!.x + input!.width + 0.5);
      expect(last!.height).toBe(width < 1024 ? 44 : 36);
      for (const box of await boxes.all()) {
        const { x, y } = await box.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        });
        if (width < 1024) await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
        expect(await code.evaluate((el) => el === document.activeElement)).toBe(true);
        await code.blur();
      }
    }, width);
  });
}

test("code: typing fills the boxes, the last box completes it, the input is the one named control", async () => {
  await withPage(async (page) => {
    const code = page.getByRole("textbox", { name: "Code vom anderen Gerät" });
    await code.focus();
    await page.keyboard.type("12a3456");
    await page.waitForFunction(() => (window.__deeds ?? []).some((deed) => deed.startsWith("code:")));
    expect(await deeds(page)).toEqual(["code:123456"]);
    expect(await page.locator(".k2-code-box").allTextContents()).toEqual(["1", "2", "3", "4", "5", "6"]);
  });
});

test("slider: named by its field, arrows step it, the end of a key press commits, the number reads at the end", async () => {
  await withPage(async (page) => {
    const slider = page.getByRole("slider", { name: "Abdunkeln" });
    expect(await slider.inputValue()).toBe("30");
    await slider.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("End");
    await page.waitForFunction(() => (window.__deeds ?? []).includes("dim:100"));
    expect(await field(page, "Abdunkeln").locator(".k2-slider-value").textContent()).toBe("100");
    const [control, thumb] = [
      await field(page, "Abdunkeln").locator(".k2-slider").boundingBox(),
      await field(page, "Abdunkeln").locator(".k2-slider-thumb").boundingBox(),
    ];
    expect(control?.height).toBe(36);
    expect(thumb?.width).toBe(16);
  });
});

test("slider: a double-click on the thumb or track resets to the current photo's value and commits it once", async () => {
  await withPage(async (page) => {
    const zoom = field(page, "Zoom");
    const input = zoom.getByRole("slider");
    const thumb = zoom.locator(".k2-slider-thumb");
    await thumb.dblclick();
    expect(await input.inputValue()).toBe("20");
    expect(await deeds(page)).toEqual(["zoom:20", "saved:20"]);
    await page.getByRole("button", { name: "Foto wechseln" }).click();
    expect(await input.inputValue()).toBe("60");
    await zoom.locator(".k2-slider-control").dblclick({ position: { x: 8, y: 18 } });
    expect(await input.inputValue()).toBe("80");
    expect(await zoom.locator(".k2-slider-value").textContent()).toBe("80");
    expect(entriesOf((await sent(page)).entries, "zoom")).toEqual(["80"]);
    expect((await deeds(page)).slice(-2)).toEqual(["zoom:80", "saved:80"]);
    const after = await deeds(page);
    await thumb.dblclick();
    expect(await deeds(page)).toEqual(after);
    await input.press("ArrowRight");
    expect((await deeds(page)).slice(-2)).toEqual(["zoom:90", "saved:90"]);
    await page.getByRole("button", { name: "Zoom sperren" }).click();
    await thumb.dispatchEvent("dblclick");
    expect(await input.inputValue()).toBe("90");
    expect((await deeds(page)).slice(-2)).toEqual(["zoom:90", "saved:90"]);
  });
});

test("slider: double-click accepts zero for an uncontrolled slider and leaves its form default alone", async () => {
  await withPage(async (page) => {
    const level = field(page, "Stufe");
    await level.locator(".k2-slider-thumb").dblclick();
    expect(await level.getByRole("slider").inputValue()).toBe("0");
    expect(await deeds(page)).toEqual(["level:0"]);
    expect(entriesOf((await sent(page)).entries, "level")).toEqual(["0"]);
    await reset(page);
    await page.waitForFunction(() => document.querySelector("#sent .k2-slider-value")?.textContent === "30");
    expect(entriesOf((await sent(page)).entries, "level")).toEqual(["30"]);
    const ordinary = field(page, "Ecken");
    await ordinary.locator(".k2-slider-thumb").dblclick();
    expect(await ordinary.getByRole("slider").inputValue()).toBe("12");
  }, 390);
});

test("colour: a swatch press sets it, a typed CSS colour becomes its code, the hue handle is named and steps", async () => {
  await withPage(async (page) => {
    const accent = field(page, "Akzentfarbe");
    const own = accent.getByRole("button", { name: "Eigene Farbe" });
    // the button says which colour the field holds
    expect(await own.getAttribute("aria-description")).toBe("Farbe #b45309");
    await accent.getByRole("option", { name: "Farbe #1d4ed8" }).click();
    expect(await own.getAttribute("aria-description")).toBe("Farbe #1d4ed8");
    // the code, the wheel and the values stand on a panel behind the button, so a settings row stays one line
    await own.click();
    const code = page.locator(".k2-color-pop").getByRole("textbox", { name: "Farbcode" });
    expect(await code.inputValue()).toBe("#1d4ed8");
    await code.fill("rgb(15, 118, 110)");
    await code.press("Enter");
    await page.waitForFunction(() => (window.__deeds ?? []).includes("accent:#0f766e"));
    expect(await accent.getByRole("option", { name: "Farbe #0f766e" }).getAttribute("aria-selected")).toBe("true");
    const hue = page.getByRole("slider", { name: "Farbton" });
    const before = await hue.getAttribute("aria-valuenow");
    await hue.focus();
    await page.keyboard.press("ArrowRight");
    expect(await hue.getAttribute("aria-valuenow")).not.toBe(before);
    const area = page.getByRole("slider", { name: "Sättigung und Helligkeit" });
    expect(await area.count()).toBe(1);
    // the values are said in the page's language
    expect(await hue.getAttribute("aria-valuetext")).toMatch(/^\d+ Grad, (Türkis|Cyan)$/);
    expect(await area.getAttribute("aria-valuetext")).toMatch(/^Sättigung \d+ %, Helligkeit \d+ %$/);
  });
});

test("disclosure and folded group open and close in place and say so", async () => {
  await withPage(async (page) => {
    const question = page.getByRole("button", { name: "Was passiert mit laufenden Sitzungen?" });
    expect(await question.getAttribute("aria-expanded")).toBe("false");
    await question.click();
    expect(await question.getAttribute("aria-expanded")).toBe("true");
    expect(await page.getByText("Sie gelten bis zu ihrem Ende weiter.").isVisible()).toBe(true);
    const fold = page.getByRole("button", { name: "Lieferung 4711" });
    expect(await fold.getAttribute("aria-expanded")).toBe("false");
    await fold.focus();
    await page.keyboard.press("Enter");
    await page.getByText("Drei Pakete").waitFor();
    expect(await page.locator(".k2-group").getAttribute("data-folded")).toBeNull();
    await page.keyboard.press("Enter");
    await page.getByText("Drei Pakete").waitFor({ state: "hidden" });
  });
});

// What a form sends and what its reset puts back, read as the browser sends it.
const sent = (page: Page) =>
  page.evaluate(() => {
    const form = document.getElementById("sent");
    if (!(form instanceof HTMLFormElement)) return { entries: [], valid: false };
    const entries = [...new FormData(form)].map(([name, value]) => ({
      name,
      value: typeof value === "string" ? value : `file:${value.name}`,
    }));
    return { entries, valid: form.checkValidity() };
  });
const reset = (page: Page) =>
  page.evaluate(() => {
    const form = document.getElementById("sent");
    if (form instanceof HTMLFormElement) form.reset();
  });
type Entry = { name: string; value: string };
const entriesOf = (entries: Entry[], name: string) => entries.filter((entry) => entry.name === name).map((entry) => entry.value);
const files = (entries: Entry[]) => entries.filter((entry) => entry.value.startsWith("file:"));

test("a form sends the tags one entry each, nothing of a locked list, the image's value and no file entry", async () => {
  await withPage(async (page) => {
    let form = await sent(page);
    expect(entriesOf(form.entries, "hosts")).toEqual(["mx1.example"]);
    expect(entriesOf(form.entries, "locked")).toEqual([]);
    expect(files(form.entries)).toEqual([]);
    // the image is required and still empty: the form is not valid
    expect(entriesOf(form.entries, "banner")).toEqual([""]);
    expect(form.valid).toBe(false);
    await field(page, "Banner")
      .locator('input[type="file"]')
      .setInputFiles({ name: "b.png", mimeType: "image/png", buffer: Buffer.from("b") });
    await field(page, "Banner").locator(".k2-image-preview > img").waitFor();
    form = await sent(page);
    expect(entriesOf(form.entries, "banner")).toEqual(["data:text/plain,b"]);
    expect(files(form.entries)).toEqual([]);
    expect(form.valid).toBe(true);
    // the picker said nothing in English
    expect(await page.evaluate(() => document.body.innerText)).not.toMatch(/accepted|rejected/i);
  });
});

/** Pastes text into a field's input, where its selection stands, as a person's paste does. */
const paste = (input: ReturnType<Page["locator"]>, text: string) =>
  input.evaluate((element, pasted) => {
    const data = new DataTransfer();
    data.setData("text/plain", pasted);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);

test("addresses: Enter, a comma or a paste turn addresses into chips, with quoted names too; a wrong one stays, with its reason", async () => {
  await withPage(async (page) => {
    const to = field(page, "An");
    const input = to.getByRole("combobox");
    const chips = () => to.locator(".k2-chip").evaluateAll((list) => list.map((chip) => chip.firstChild?.textContent ?? ""));
    expect(await input.getAttribute("inputmode")).toBe("email");
    // a comma ends an address
    await input.fill("");
    await input.pressSequentially("jonas@werkstatt.example,");
    await to.locator(".k2-chip").nth(1).waitFor();
    expect(await chips()).toEqual(["anna.berg@werkstatt.example", "jonas@werkstatt.example"]);
    expect(await input.inputValue()).toBe("");
    // a name being typed is no address yet: its comma stays as typed
    await input.pressSequentially("Mia Lindqvist,");
    expect(await input.inputValue()).toBe("Mia Lindqvist,");
    await input.fill("");
    // a paste: quoted names with a comma, a name with a comma before its <…>, the same address in other letters, and a
    // wrong one, which stays with its own separators and a sentence that keeps the form from being sent
    await paste(
      input,
      '"Lindqvist, Mia" <mia@lindqvist.example>; Berg, Paul <paul@werkstatt.example>\nANNA.BERG@werkstatt.example, kein-at-zeichen',
    );
    await to.locator(".k2-chip").nth(3).waitFor();
    expect(await chips()).toEqual([
      "anna.berg@werkstatt.example",
      "jonas@werkstatt.example",
      '"Lindqvist, Mia" <mia@lindqvist.example>',
      "Berg, Paul <paul@werkstatt.example>",
    ]);
    expect(await input.inputValue()).toBe("kein-at-zeichen");
    expect(await input.getAttribute("aria-invalid")).toBe("true");
    const reason = "„kein-at-zeichen“ ist keine E-Mail-Adresse.";
    expect(await to.locator(".k2-field-message[data-error]").textContent()).toBe(reason);
    expect(await input.evaluate((element) => (element as HTMLInputElement).validationMessage)).toBe(reason);
    expect((await sent(page)).valid).toBe(false);
    expect(await to.getByRole("status").textContent()).toBe("2 Adressen hinzugefügt.");
    // fixing it: the sentence goes while the text is edited
    await input.press("End");
    await input.press("Backspace");
    expect(await to.locator(".k2-field-message").count()).toBe(0);
    expect(await input.getAttribute("aria-invalid")).toBeNull();
    // a paste over a selection replaces it
    await input.fill("Hallo");
    await input.evaluate((element) => (element as HTMLInputElement).setSelectionRange(0, 5));
    await paste(input, "kai@werkstatt.example, lea@werkstatt.example");
    await to.locator(".k2-chip").nth(5).waitFor();
    expect(await input.inputValue()).toBe("");
    // each chip is sent, and taken away with its named button or with Backspace in the empty field
    expect(entriesOf((await sent(page)).entries, "to")).toHaveLength(6);
    await to.getByRole("button", { name: "jonas@werkstatt.example entfernen" }).click();
    await input.press("Backspace");
    await page.waitForFunction(() => !document.querySelector('.k2-chip-x[aria-label="lea@werkstatt.example entfernen"]'));
    expect(entriesOf((await sent(page)).entries, "to")).toHaveLength(4);
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[role="status"]')].some((status) => status.textContent === "1 Adresse entfernt."),
    );
    // the form's reset puts the first address back
    await reset(page);
    await page.waitForFunction(() => document.querySelectorAll('input[type="hidden"][name="to"]').length === 1);
  });
});

test("addresses: a field takes no more than it may, and says so beside a refused text; values of every kind", async () => {
  await withPage(async (page) => {
    const cc = field(page, "Kopie");
    const input = cc.getByRole("combobox");
    // five addresses and a wrong text: three are taken, and both sentences stand under the chips
    await paste(input, "a@werkstatt.example, b@werkstatt.example, c@werkstatt.example, d@werkstatt.example, e@werkstatt.example, kaputt");
    await cc.locator(".k2-chip").nth(2).waitFor();
    expect(await cc.locator(".k2-chip").count()).toBe(3);
    expect(await cc.locator(".k2-field-message").textContent()).toBe(
      "„kaputt“ ist keine E-Mail-Adresse. Dieses Feld nimmt höchstens 3 Adressen; 2 wurden nicht übernommen.",
    );
    // a long wrong text is named in short in the sentence
    await input.fill("");
    await paste(input, `${"x".repeat(100)}, f@werkstatt.example`);
    const said = (await cc.locator(".k2-field-message[data-error]").textContent()) ?? "";
    const quoted = said.slice(said.indexOf("„") + 1, said.indexOf("“"));
    expect(quoted.endsWith("…")).toBe(true);
    expect(quoted.length).toBe(60);
    // removing the last chip there is: the focus goes to the field
    await input.fill("");
    for (const name of ["c", "b"]) await cc.getByRole("button", { name: `${name}@werkstatt.example entfernen` }).click();
    await cc.getByRole("button", { name: "a@werkstatt.example entfernen" }).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "combobox");
    // a field of other values keeps its own limit too
    const hosts = page.getByRole("combobox", { name: "Server", exact: true });
    await hosts.click();
    await page.keyboard.type("mx2.example");
    await page.keyboard.press("Enter");
    await page.keyboard.type("mx3.example");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".k2-field-message")].some((message) => message.textContent?.includes("höchstens 2 Werte")),
    );
    expect(entriesOf((await sent(page)).entries, "hosts")).toEqual(["mx1.example", "mx2.example"]);
    // what is left out is not held anywhere: Backspace in the empty field takes back the last chip that shows
    await page.keyboard.press("Backspace");
    await page.waitForFunction(() => document.querySelectorAll('input[type="hidden"][name="hosts"]').length === 1);
    expect(entriesOf((await sent(page)).entries, "hosts")).toEqual(["mx1.example"]);
  });
});

test("addresses: retyping a suggested address clears the query and keeps the original chip", async () => {
  await withPage(async (page) => {
    const bcc = field(page, "Weitere Empfänger");
    const input = bcc.getByRole("combobox");
    await input.click();
    await input.fill("tom");
    await page.getByRole("option", { name: "tom@werkstatt.example" }).click();
    for (const address of ["tom@werkstatt.example", "TOM@werkstatt.example"]) {
      await input.fill(address);
      await input.press("Enter");
      expect(await bcc.locator(".k2-chip").allTextContents()).toEqual(["tom@werkstatt.example"]);
      expect(await input.inputValue()).toBe("");
    }
  });
});

test("addresses: a press beside the open suggestions takes the typed address", async () => {
  await withPage(async (page) => {
    const bcc = field(page, "Weitere Empfänger");
    const input = bcc.getByRole("combobox");
    await input.click();
    await input.pressSequentially("tom@werkstatt.examp");
    await page.getByRole("option", { name: "tom@werkstatt.example" }).waitFor();
    // a press somewhere else on the page: the typed address becomes a chip, it is not lost
    await page.mouse.click(4, 4);
    await bcc.locator(".k2-chip").first().waitFor();
    expect(await bcc.locator(".k2-chip").evaluateAll((list) => list.map((chip) => chip.firstChild?.textContent))).toEqual([
      "tom@werkstatt.examp",
    ]);
    expect(await input.inputValue()).toBe("");
  });
});

test("addresses: sending with the focus in the field sends the typed address, and keeps a text that is no address", async () => {
  await withPage(async (page) => {
    await field(page, "Banner")
      .locator('input[type="file"]')
      .setInputFiles({ name: "b.png", mimeType: "image/png", buffer: Buffer.from("b") });
    await field(page, "Banner").locator(".k2-image-preview > img").waitFor();
    const to = field(page, "An").getByRole("combobox");
    await to.click();
    await to.pressSequentially("kai@werkstatt.example");
    const submitted = () =>
      page.evaluate(() => {
        const form = document.getElementById("sent");
        if (!(form instanceof HTMLFormElement)) return null;
        const seen: { to?: string[] } = {};
        const hear = () => {
          seen.to = [...new FormData(form)].filter(([name]) => name === "to").map(([, value]) => String(value));
        };
        form.addEventListener("submit", hear);
        form.requestSubmit();
        form.removeEventListener("submit", hear);
        return seen.to ?? null;
      });
    expect(await submitted()).toEqual(["anna.berg@werkstatt.example", "kai@werkstatt.example"]);
    expect(await to.inputValue()).toBe("");
    // a text that is no address is not sent: it stays with its reason
    await to.focus();
    await to.pressSequentially("kaputt");
    expect(await submitted()).toBeNull();
    expect(await to.inputValue()).toBe("kaputt");
    expect(await field(page, "An").locator(".k2-field-message[data-error]").textContent()).toBe("„kaputt“ ist keine E-Mail-Adresse.");
  });
});

test("addresses: while typing, an address is taken once a separator, Enter or leaving the field closes it; the same news is said again", async () => {
  await withPage(async (page) => {
    const to = field(page, "An");
    const input = to.getByRole("combobox");
    await input.fill("");
    // a name with a comma and an address still being typed: nothing is taken yet
    await input.pressSequentially("Mia Lindqvist, mia@lindqvist.e");
    expect(await to.locator(".k2-chip").count()).toBe(1);
    expect(await input.inputValue()).toBe("Mia Lindqvist, mia@lindqvist.e");
    await input.fill("kai@werkstatt.example");
    // leaving the field takes it
    await page.keyboard.press("Tab");
    await to.locator(".k2-chip").nth(1).waitFor();
    // the status is emptied before each news, so \"1 Adresse hinzugefügt.\" twice is heard twice
    await to.locator('.k2-hidden-text[role="status"]').evaluate((status) => {
      Reflect.set(window, "__k2Said", 0);
      new MutationObserver(() => {
        if (status.textContent) Reflect.set(window, "__k2Said", Number(Reflect.get(window, "__k2Said")) + 1);
      }).observe(status, { childList: true, characterData: true, subtree: true });
    });
    for (const address of ["lea@werkstatt.example, ", "tom@werkstatt.example, "]) await paste(input, address);
    await page.waitForFunction(() => Number(Reflect.get(window, "__k2Said")) >= 2);
  });
});

test("chip: its remove button is named for what it removes and takes it away, also from the keyboard, and the focus goes on", async () => {
  await withPage(async (page) => {
    const remove = page.getByRole("button", { name: "Anna Berg entfernen" });
    expect(await remove.count()).toBe(1);
    await remove.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window.__deeds ?? []).includes("unassign:Anna Berg"));
    expect(await page.getByRole("button", { name: "Anna Berg entfernen" }).count()).toBe(0);
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Jonas Wolf entfernen");
  });
});

test("tags: named by their field's label; a form's reset puts the uncontrolled list back", async () => {
  await withPage(async (page) => {
    const input = page.getByRole("combobox", { name: "Server", exact: true });
    expect(await input.count()).toBe(1);
    await input.press("ArrowLeft");
    await settled(page);
    const chip = await page.evaluate(() => {
      const current = document.activeElement!;
      const style = getComputedStyle(current);
      return {
        focused: current.matches('.k2-chip[role="group"]:focus-visible'),
        ring: style.outlineStyle !== "none" || style.boxShadow !== "none",
        field: getComputedStyle(current.closest(".k2-input")!).boxShadow,
      };
    });
    expect(chip).toEqual({ focused: true, ring: true, field: "none" });
    await page.keyboard.press("ArrowRight");
    expect(await input.evaluate((element) => element === document.activeElement)).toBe(true);
    await input.click();
    await page.keyboard.type("mx2.example");
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      () => document.querySelectorAll('#sent [data-tags]:has(.k2-chip-x[aria-label^="mx"]) > .k2-chip').length === 3,
    );
    expect(entriesOf((await sent(page)).entries, "hosts")).toEqual(["mx1.example", "mx2.example"]);
    await reset(page);
    await page.waitForFunction(
      () => document.querySelectorAll('#sent [data-tags]:has(.k2-chip-x[aria-label^="mx"]) > .k2-chip').length === 2,
    );
    expect(entriesOf((await sent(page)).entries, "hosts")).toEqual(["mx1.example"]);
  });
});

test("slider: its thumb carries the field's label and hint; a form's reset puts the input, the number shown and the value sent back together", async () => {
  await withPage(async (page) => {
    const thumb = page.getByRole("slider", { name: "Stufe" });
    expect(await thumb.evaluate((el) => document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent)).toBe(
      "Wie stark abgedunkelt wird.",
    );
    await thumb.focus();
    await page.keyboard.press("End");
    await page.waitForFunction(() => document.querySelector("#sent .k2-slider-value")?.textContent === "100");
    expect(entriesOf((await sent(page)).entries, "level")).toEqual(["100"]);
    await reset(page);
    await page.waitForFunction(() => document.querySelector("#sent .k2-slider-value")?.textContent === "30");
    expect(await thumb.inputValue()).toBe("30");
    expect(entriesOf((await sent(page)).entries, "level")).toEqual(["30"]);
  });
});

test("image: while a picked image is still being read, the required field keeps the form from being sent", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      window.__k2Gate = new Promise((done) => {
        Reflect.set(window, "__k2Open", done);
      });
    });
    await field(page, "Banner")
      .locator('input[type="file"]')
      .setInputFiles({ name: "b.png", mimeType: "image/png", buffer: Buffer.from("b") });
    await page.waitForFunction(() => document.querySelector('#sent [data-k2-part="ImageInput"] [aria-busy="true"]'));
    expect((await sent(page)).valid).toBe(false);
    await page.evaluate(() => Reflect.get(window, "__k2Open")?.());
    await field(page, "Banner").locator(".k2-image-preview > img").waitFor();
    expect((await sent(page)).valid).toBe(true);
  });
});

test("image: a second image picked while the first is still read wins; the first one's value never arrives", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      window.__k2Gate = new Promise((done) => {
        Reflect.set(window, "__k2Open", done);
      });
    });
    const picker = field(page, "Banner").locator('input[type="file"]');
    await picker.setInputFiles({ name: "a.png", mimeType: "image/png", buffer: Buffer.from("a") });
    await page.waitForFunction(() => document.querySelector('#sent [data-k2-part="ImageInput"] [aria-busy="true"]'));
    await picker.setInputFiles({ name: "b.png", mimeType: "image/png", buffer: Buffer.from("b") });
    await page.evaluate(() => Reflect.get(window, "__k2Open")?.());
    await field(page, "Banner").locator(".k2-image-preview > img").waitFor();
    await page.waitForFunction(() => !document.querySelector('#sent [data-k2-part="ImageInput"] [aria-busy="true"]'));
    expect(entriesOf((await sent(page)).entries, "banner")).toEqual(["data:text/plain,b"]);
  });
});

test("slider held by the page: after a form reset the input, the number shown and the value sent all show the page's value", async () => {
  await withPage(async (page) => {
    const thumb = page.getByRole("slider", { name: "Zoom" });
    await thumb.focus();
    await page.keyboard.press("End");
    await page.waitForFunction(() => document.querySelectorAll("#sent .k2-slider-value")[1]?.textContent === "100");
    await reset(page);
    await page.evaluate(() => new Promise((done) => setTimeout(done, 50)));
    expect(await thumb.inputValue()).toBe("100");
    expect(await page.evaluate(() => document.querySelectorAll("#sent .k2-slider-value")[1]?.textContent)).toBe("100");
    expect(entriesOf((await sent(page)).entries, "zoom")).toEqual(["100"]);
  });
});

test("colour on black: a hue step says the hue the wheel holds, not the black of the code", async () => {
  await withPage(async (page) => {
    // the swatch is named for its deed and described by the code beside it, so it says which colour it holds
    const swatch = field(page, "Ton").getByRole("button", { name: "Farbe wählen" });
    const described = await swatch.getAttribute("aria-describedby");
    expect(described).toBeTruthy();
    expect(await field(page, "Ton").getByRole("textbox", { name: "Farbcode" }).getAttribute("id")).toBe(described);
    await swatch.click();
    const hue = page.getByRole("slider", { name: "Farbton" });
    await hue.focus();
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => document.querySelector('[aria-label="Farbton"]')?.getAttribute("aria-valuenow") === "1");
    expect(await hue.getAttribute("aria-valuetext")).toBe("1 Grad, Rot");
  });
});

test("colour: the button opens the wheel on a panel and says so; Escape closes it and gives the button the focus", async () => {
  await withPage(async (page) => {
    const accent = field(page, "Akzentfarbe");
    const own = accent.getByRole("button", { name: "Eigene Farbe" });
    // closed, the row is one line: the swatches and the button, no wheel in the page
    expect(await page.getByRole("slider", { name: "Farbton" }).count()).toBe(0);
    expect(await own.getAttribute("aria-expanded")).toBe("false");
    await own.click();
    await page.getByRole("slider", { name: "Farbton" }).waitFor();
    expect(await own.getAttribute("aria-expanded")).toBe("true");
    await page.getByRole("slider", { name: "Farbton" }).focus();
    await page.keyboard.press("Escape");
    await page.getByRole("slider", { name: "Farbton" }).waitFor({ state: "detached" });
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Eigene Farbe");
  });
});

test("a form reads down one column: a field in a wide pane is at most 600 px wide", async () => {
  await withPage(async (page) => {
    const widths = await page.evaluate(() =>
      [...document.querySelectorAll(".k2-pane .k2-field")].map((element) => Math.round(element.getBoundingClientRect().width)),
    );
    expect(widths.length).toBeGreaterThan(5);
    expect(widths.filter((width) => width > 600)).toEqual([]);
  });
});

test("a disclosure keeps its rounded keyboard focus, including in forced colours", async () => {
  await withPage(async (page) => {
    const head = page.locator(".k2-disc-head").first();
    await head.focus();
    await page.keyboard.press("Enter");
    await settled(page);
    const ring = await head.evaluate((element) => {
      const style = getComputedStyle(element);
      return { radius: style.borderRadius, control: style.getPropertyValue("--k2-r-control").trim(), shadow: style.boxShadow };
    });
    expect(ring.radius).toBe(ring.control);
    expect(ring.shadow).toContain("inset");
    await page.emulateMedia({ forcedColors: "active" });
    await settled(page);
    expect(await head.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("solid");
  });
});

test("a disclosure head is a plain line: no frame, no fill, no padding of a native button", async () => {
  await withPage(async (page) => {
    const head = page.locator(".k2-disc-head").first();
    const look = await head.evaluate((element) => {
      const style = getComputedStyle(element);
      const edge = getComputedStyle(element).getPropertyValue("--k2-edge").trim();
      return {
        border: style.borderTopWidth,
        background: style.backgroundColor,
        appearance: style.appearance,
        // its own padding, the line's 10 px and the edge of its surface, never the native button's
        padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
        expected: ["10px", edge, "10px", edge],
      };
    });
    expect(look).toEqual({
      border: "0px",
      background: "rgba(0, 0, 0, 0)",
      appearance: "none",
      padding: look.expected,
      expected: look.expected,
    });
  });
});

for (const width of [1440, 1024, 390])
  test(`layout at ${width} px: edges, lines, type roles and grips hold`, async () => {
    await withPage(async (page) => {
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect(layout.problems).toEqual([]);
    }, width);
  });
