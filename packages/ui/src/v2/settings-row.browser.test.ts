import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { Told } from "../../test/v2-settings-row.fixture";
import { measureV2Layout } from "./testing/measure-v2-layout";

// The rows of a settings page (`Setting` in a `SettingsCategory`): nothing that a person or the server does to one row
// moves another. Measured at the widths a page has, and in a narrow column of a wide window.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
let render: (scene: string) => { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-v2-settings-row-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-settings-row.server.tsx", "ssr"));
  ({ render } = await import(serverFile));
  [client, browser] = await Promise.all([bundleV2Entry("v2-settings-row.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

/** Every row and the head of the fold, by name: where it stands and how high it is. */
const places = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-k2-part='Setting'], .k2-disc-head")]
      .filter((row) => row.checkVisibility({ contentVisibilityAuto: true }))
      .map((row) => {
        const box = row.getBoundingClientRect();
        const name = row.querySelector(".k2-field-name, .k2-disc-title")?.textContent;
        return `${name} ${Math.round(box.top * 10) / 10}+${Math.round(box.height * 10) / 10}`;
      }),
  );

const withRows = async (
  scene: string,
  width: number,
  run: (page: Page, hydrate: () => Promise<void>) => Promise<void>,
  early?: (page: Page) => Promise<void>,
) => {
  const phone = width < 600;
  const page = await browser.newPage({ viewport: { width, height: 1400 }, hasTouch: phone, reducedMotion: "reduce" });
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    const server = render(scene);
    await page.setContent(
      `<!doctype html><html lang="${scene.slice(0, 2)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${server.script}<style>${css}
      html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }
      </style></head><body class="k2-ui"><div id="root" data-scene="${scene}">${server.html}</div></body></html>`,
    );
    const hydrate = async () => {
      await page.addScriptTag({ content: client });
      await page.locator("#root[data-hydrated]").waitFor();
      await settled(page);
    };
    if (early) await early(page);
    else await hydrate();
    await run(page, hydrate);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const tell = async (page: Page, told: Told) => {
  await page.evaluate((detail) => window.dispatchEvent(new CustomEvent("tell", { detail })), told);
  await settled(page);
};
const row = (page: Page, name: string) =>
  page.locator("[data-k2-part='Setting']").filter({ has: page.locator(".k2-field-name", { hasText: new RegExp(`^${name}$`) }) });

/** The texts that show outside their row or on its control, and those that lie over another text of their row. */
const wrongTexts = (page: Page) =>
  page.evaluate(() => {
    const kind = (element: Element) => element.closest("[data-kind]")?.getAttribute("data-kind") ?? "";
    const outside = [...document.querySelectorAll<HTMLElement>(".k2-field-message[data-error] > span, .k2-field-was > span")]
      .filter((text) => text.checkVisibility({ visibilityProperty: true }))
      .filter((text) => {
        const box = text.getBoundingClientRect();
        const row = text.closest("[data-k2-part='Setting']")!;
        const bounds = row.getBoundingClientRect();
        const control = row
          .querySelector(":scope > :not(.k2-field-label, .k2-field-message, .k2-field-was, .k2-field-action)")!
          .getBoundingClientRect();
        const over =
          box.left < control.right - 1 && box.right > control.left + 1 && box.top < control.bottom - 1 && box.bottom > control.top + 1;
        return over || box.top < bounds.top || box.bottom > bounds.bottom + 1 || box.right > bounds.right;
      })
      .map((text) => `${kind(text)} ${text.textContent}`.trim());
    const over = [...document.querySelectorAll<HTMLElement>("[data-k2-part='Setting']")]
      .filter((row) => row.checkVisibility({ contentVisibilityAuto: true }))
      .flatMap((row) => {
        const lines = [
          ...row.querySelectorAll<HTMLElement>(".k2-field-name, .k2-field-message > span, .k2-field-was > span, .k2-field-action"),
        ]
          .filter((text) => text.checkVisibility({ visibilityProperty: true }))
          .map((text) => {
            const range = document.createRange();
            range.selectNodeContents(text);
            const box = text.getBoundingClientRect();
            const words = range.getBoundingClientRect();
            return {
              text: text.textContent,
              left: Math.max(box.left, words.left),
              right: Math.min(box.right, words.right),
              top: Math.max(box.top, words.top),
              bottom: Math.min(box.bottom, words.bottom),
            };
          });
        return lines.flatMap((one, index) =>
          lines
            .slice(index + 1)
            .filter((two) => one.left < two.right - 1 && two.left < one.right - 1 && one.top < two.bottom - 1 && two.top < one.bottom - 1)
            .map((two) => `${kind(row)} ${one.text} / ${two.text}`.trim()),
        );
      });
    return { outside, over };
  });

const oneLine = "Enter a name.";
const twoLines = "This name is taken by another workspace. Choose a name that nobody uses yet, or ask its owner to change it first.";
const endless = `${twoLines} ${twoLines} ${twoLines} ${twoLines} ${twoLines}`;

const columns = [
  { name: "1440", width: 1440, scene: "" },
  { name: "390", width: 390, scene: "" },
  { name: "a narrow column of 1440", width: 1440, scene: ":side" },
  { name: "960", width: 960, scene: "" },
  { name: "a dialog at 1440", width: 1440, scene: ":dialog" },
  { name: "a dialog at 390", width: 390, scene: ":dialog" },
];

for (const { name, width, scene } of columns)
  for (const locale of ["en", "de"])
    test(`no row moves another at ${name} in ${locale}`, async () => {
      await withRows(`${locale}${scene}`, width, async (page) => {
        const rest = await places(page);
        expect(rest.length).toBe(10);
        // an empty text of several lines has the three lines of every Input, also one that asks for a single line
        for (const several of ["About", "Motto"])
          expect(
            await row(page, several)
              .locator("textarea")
              .evaluate((text) => [text.getBoundingClientRect().height, text.parentElement!.getBoundingClientRect().height]),
          ).toEqual([60, 80]);
        const still = async (step: string) => {
          await settled(page);
          expect({ step, places: await places(page) }).toEqual({ step, places: rest });
          expect({ step, ...(await wrongTexts(page)) }).toEqual({ step, outside: [], over: [] });
        };
        const input = (label: string) => row(page, label).locator("input, textarea");
        await input("Name").fill("South");
        await still("a change, which brings the save bar");
        for (const [step, error] of [
          ["one line", oneLine],
          ["two lines", twoLines],
          ["far too long", endless],
        ] as const) {
          await tell(page, { name: error, fresh: error, hours: error });
          await still(`an error of ${step}`);
        }
        await tell(page, { name: undefined, fresh: undefined, hours: undefined });
        await still("the errors gone");
        await input("Stay signed in").fill("99999");
        await still("a deed that comes with the change");
        await row(page, "Stay signed in").getByRole("button", { name: "Reset" }).click();
        await still("a reset");
        await input("Address").fill("https://a.example.org");
        await still("a previous value of 200 characters");
        await input("Short name").fill("s");
        await input("About").fill("one\ntwo\nthree\nfour\nfive\nsix");
        await still("a text of six lines");
        await input("Start").fill("nonsense");
        await input("Start").blur();
        await still("a date that nobody can read");
        await input("Start").fill("");
        await row(page, "Alerts").getByRole("switch").press("Space");
        await still("a switch");
        await page.getByRole("button", { name: locale === "de" ? "Verwerfen" : "Discard" }).click();
        await still("everything discarded, and the save bar gone");
        expect(await page.locator(".k2-field-was:not([data-default])").count()).toBe(0);
      });
    }, 20_000);

for (const width of [1440, 960, 820, 700, 620, 390])
  test(`a row of every kind keeps its height and its texts inside at ${width}, also with a name of two lines`, async () => {
    await withRows("de:kinds", width, async (page) => {
      const heights = () =>
        page.locator("[data-kind]").evaluateAll((kinds) => kinds.map((kind) => `${kind.getAttribute("data-kind")} ${kind.clientHeight}`));
      const rest = await heights();
      expect(rest.length).toBe(192);
      const wrong: string[] = [];
      for (const told of [
        { was: undefined, error: undefined },
        { was: "An", error: undefined },
        { was: "An", error: oneLine },
        { was: undefined, error: twoLines },
      ]) {
        await tell(page, told);
        const { outside, over } = await wrongTexts(page);
        const moved = (await heights()).flatMap((height, index) => (height === rest[index] ? [] : [`${rest[index]} → ${height}`]));
        for (const [what, found] of Object.entries({ moved, outside, over }))
          wrong.push(...found.map((each) => `${JSON.stringify(told)} ${what}: ${each}`));
      }
      expect(wrong).toEqual([]);
    });
  }, 15_000);

test("the previous value takes the place of the default value, on a phone that of the sentence, and an error comes first", async () => {
  const shown = (page: Page, name: string) =>
    row(page, name).evaluate((element) =>
      [...element.querySelectorAll<HTMLElement>(":scope > .k2-field-message, :scope > .k2-field-was")]
        .filter((text) => text.checkVisibility({ visibilityProperty: true }))
        .map((text) => text.textContent)
        .sort(),
    );
  for (const [width, both] of [
    [1440, true],
    [390, false],
  ] as const)
    await withRows("en", width, async (page) => {
      const hint = "Shown on every page.";
      expect(await shown(page, "Stay signed in")).toEqual(["Default: 12 h", hint]);
      await row(page, "Stay signed in").locator("input").fill("8");
      await settled(page);
      expect(await shown(page, "Stay signed in")).toEqual(both ? [hint, "changed · was 12"].sort() : ["changed · was 12"]);
      await tell(page, { hours: oneLine });
      expect(await shown(page, "Stay signed in")).toEqual(both ? [oneLine, "changed · was 12"].sort() : [oneLine]);
      await tell(page, { hours: undefined });
      await row(page, "Stay signed in").getByRole("button", { name: "Reset" }).click();
      await settled(page);
      expect(await shown(page, "Stay signed in")).toEqual(["Default: 12 h", hint]);
    });
  await withRows("de", 1440, async (page) => {
    expect(await shown(page, "Stay signed in")).toContain("Standard: 12 h");
    await row(page, "Name").locator("input").fill("Süd");
    await settled(page);
    expect(await shown(page, "Name")).toContain("geändert · vorher North");
  });
}, 20_000);

test("a cut text is whole for the pointer, the keys and assistive technology, and closes again", async () => {
  for (const width of [1440, 390])
    await withRows("en", width, async (page) => {
      const address = row(page, "Address");
      const longAddress = await address.locator("input").inputValue();
      expect(longAddress.length).toBe(200);
      await address.locator("input").fill("https://a.example.org");
      await settled(page);
      const was = address.locator(".k2-field-was > span");
      const words = `changed · was ${longAddress}`;
      expect(await was.textContent()).toBe(words);
      expect(await was.getAttribute("title")).toBe(words);
      expect(await address.locator("input").getAttribute("aria-describedby")).toContain(
        (await address.locator(".k2-field-was").getAttribute("id"))!,
      );
      const whole = () => was.evaluate((text) => text.scrollHeight <= text.clientHeight + 1 && text.scrollWidth <= text.clientWidth + 1);
      const rest = await places(page);
      expect(await whole()).toBe(false);
      await address.locator("input").focus();
      await page.keyboard.press("Tab");
      expect(await was.evaluate((text) => text === document.activeElement)).toBe(true);
      expect(await whole()).toBe(true);
      await settled(page);
      expect(await places(page)).toEqual(rest);
      // what it lies over does not show through
      await settled(page);
      expect(
        await was.evaluate((text) => {
          const box = text.getBoundingClientRect();
          return document.elementFromPoint(box.left + 6, box.bottom - 6) === text;
        }),
      ).toBe(true);
      await page.keyboard.press("Shift+Tab");
      expect(await whole()).toBe(false);
      // a text that fits is no stop for the Tab key
      await row(page, "Name").locator("input").fill("South");
      await settled(page);
      expect(await row(page, "Name").locator(".k2-field-was > span").getAttribute("tabindex")).toBeNull();
    });
}, 20_000);

for (const scene of ["en", "en:dialog"])
  test(`a folded setting says that it changed, and an error of the server opens the fold and takes the focus (${scene})`, async () => {
    await withRows(scene, 1440, async (page) => {
      const fold = page.getByRole("button", { name: /^More settings/ });
      expect(await fold.getAttribute("aria-expanded")).toBe("false");
      // with the keys alone
      await fold.focus();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("30");
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Enter");
      expect(await fold.getAttribute("aria-expanded")).toBe("false");
      expect(await fold.textContent()).toBe("More settings1 changed");
      const devices = row(page, "Devices").locator("input");
      await devices.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "Save" }).click();
      await page.locator(".k2-field-message[data-error]", { hasText: "The server allows 20 devices at most." }).waitFor();
      await settled(page);
      expect(await fold.getAttribute("aria-expanded")).toBe("true");
      expect(await devices.evaluate((input) => input === document.activeElement)).toBe(true);
      // corrected, it stays open under the hand
      await tell(page, { devices: undefined });
      expect(await fold.getAttribute("aria-expanded")).toBe("true");
    });
  }, 15_000);

const foldOpen = (page: Page) => page.getByRole("button", { name: /^More settings/ }).getAttribute("aria-expanded");
const inFocus = (page: Page) =>
  page.evaluate(() => document.activeElement?.closest("[data-k2-part='Setting']")?.querySelector(".k2-field-name")?.textContent);
/** Gives the folded setting a value that the server refuses, and folds it again. */
const tooMany = async (page: Page) => {
  const fold = page.getByRole("button", { name: /^More settings/ });
  await fold.click();
  await row(page, "Devices").locator("input").fill("30");
  await fold.click();
  await row(page, "Devices").waitFor({ state: "hidden" });
};

for (const scene of ["en", "en:dialog"]) {
  test(`with an error in sight and one in the fold, the first of them takes the focus (${scene})`, async () => {
    await withRows(scene, 1440, async (page) => {
      await tooMany(page);
      await row(page, "Name").locator("input").fill("");
      await page.getByRole("button", { name: "Save" }).click();
      await row(page, "Devices").locator("[data-error]").waitFor();
      await settled(page);
      expect([await foldOpen(page), await inFocus(page)]).toEqual(["true", "Name"]);
    });
  }, 15_000);

  test(`on a phone the wrong setting shows with its name and its error, not its field alone (${scene})`, async () => {
    for (const height of [844, 1000, 620])
      for (const first of ["Name", "Devices"])
        await withRows(scene, 390, async (page) => {
          await page.setViewportSize({ width: 390, height });
          await tooMany(page);
          if (first === "Name") await row(page, "Name").locator("input").fill("");
          await page.getByRole("button", { name: /^More settings/ }).scrollIntoViewIfNeeded();
          await settled(page);
          await page.getByRole("button", { name: "Save" }).click();
          await row(page, "Devices").locator("[data-error]").waitFor();
          await settled(page);
          expect(await inFocus(page)).toBe(first);
          const hidden = await row(page, first).evaluate((wrong) =>
            [".k2-field-name", ".k2-field-message", ".k2-input"].filter((part) => {
              const box = wrong.querySelector(part)!.getBoundingClientRect();
              return [box.top + 1, box.bottom - 1].some((y) => !wrong.contains(document.elementFromPoint(box.left + 12, y)));
            }),
          );
          expect({ height, first, hidden }).toEqual({ height, first, hidden: [] });
        });
  }, 30_000);

  test(`an error that a choice or a switch causes in the fold takes the focus from nobody (${scene})`, async () => {
    await withRows(scene, 1440, async (page) => {
      await row(page, "Language").getByRole("combobox").click();
      await page.getByRole("option", { name: "Deutsch" }).click();
      await row(page, "Devices").locator("[data-error]").waitFor();
      await settled(page);
      expect([await foldOpen(page), await inFocus(page)]).toEqual(["true", "Language"]);
    });
    // Safari gives a pressed switch no focus
    await withRows(scene, 1440, async (page) => {
      await row(page, "Alerts").locator(".k2-switch").click();
      await tell(page, { devices: oneLine });
      expect(await foldOpen(page)).toBe("true");
      expect(await inFocus(page)).not.toBe("Devices");
    });
  }, 15_000);
}

// a settings dialog cannot be typed in while it saves
test("an answer that comes between two key presses takes the focus from nobody", async () => {
  await withRows("en", 1440, async (page) => {
    await tooMany(page);
    await tell(page, { hold: true });
    await page.getByRole("button", { name: "Save" }).click();
    const short = row(page, "Short name").locator("input");
    await short.click();
    await page.keyboard.type("7");
    await tell(page, { hold: false });
    await row(page, "Devices").locator("[data-error]").waitFor();
    await settled(page);
    await page.keyboard.type("7");
    expect([await foldOpen(page), await inFocus(page)]).toEqual(["true", "Short name"]);
    expect([await short.inputValue(), await row(page, "Devices").locator("input").inputValue()]).toEqual(["77", "30"]);
  });
}, 15_000);

test("an error that typing elsewhere causes in the fold opens it and leaves the focus where the person types", async () => {
  await withRows("de", 1440, async (page) => {
    const name = row(page, "Name").locator("input");
    await page.evaluate(() =>
      document
        .querySelector("input")!
        .addEventListener("input", () => window.dispatchEvent(new CustomEvent("tell", { detail: { devices: "Zu viele Geräte." } }))),
    );
    await name.focus();
    await page.keyboard.type("x");
    await settled(page);
    expect(await page.getByRole("button", { name: "Weitere Einstellungen" }).getAttribute("aria-expanded")).toBe("true");
    expect(await name.evaluate((input) => input === document.activeElement)).toBe(true);
  });
});

test("numbers have one width and are named with their unit once; a secret shows neither its value nor its default", async () => {
  for (const width of [1440, 390])
    await withRows("en", width, async (page) => {
      await page.getByRole("button", { name: "More settings" }).click();
      await settled(page);
      const widths = await page
        .locator(".k2-input:has(> input[type=number])")
        .evaluateAll((inputs) => inputs.map((input) => Math.round(input.getBoundingClientRect().width)));
      expect(widths).toEqual([168, 168]);
      expect(await page.getByRole("spinbutton", { name: "Stay signed in h", exact: true }).count()).toBe(1);
      expect(await row(page, "Stay signed in").locator(".k2-input-end").getAttribute("aria-hidden")).toBe("true");
      const token = row(page, "Token");
      expect(await token.textContent()).not.toContain("secret-default");
      await token.locator("input").fill("new");
      expect(await token.locator(".k2-field-was").textContent()).toBe("changed");
    });
});

for (const scene of ["en", "de", "en:failed", "de:side"])
  test(`the server's page of ${scene} is the first page of the browser`, async () => {
    for (const width of [1440, 390]) {
      const drawn = async (page: Page) => ({
        places: await places(page),
        text: await page.locator("#root").evaluate((root) => (root as HTMLElement).innerText),
        open: await page.locator(".k2-disc-head").getAttribute("aria-expanded"),
      });
      let server: Awaited<ReturnType<typeof drawn>>;
      await withRows(
        scene,
        width,
        async (page, hydrate) => {
          await hydrate();
          expect(await drawn(page)).toEqual(server);
          expect(server.open).toBe(scene === "en:failed" ? "true" : "false");
          // an error that was there from the start takes nobody's focus
          expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
        },
        async (page) => {
          await settled(page);
          server = await drawn(page);
        },
      );
    }
  }, 15_000);

test("a card whose top edge is all that a window still shows draws no line of its first row", async () => {
  // the second card starts with its warning, the first row of any kind
  for (const width of [1440, 1024, 390])
    await withRows("en", width, async (page) => {
      const cards = page.locator(".k2-setcat-card");
      expect(await cards.count()).toBe(2);
      // the warning's ground reaches both sides of its card
      const notice = await page.locator(".k2-setcat-rows > .k2-notice").evaluate((element) => {
        const box = element.getBoundingClientRect();
        const card = element.closest(".k2-setcat-card")!.getBoundingClientRect();
        return [box.left - card.left, card.right - box.right];
      });
      expect(notice).toEqual([1, 1]);
      const tops = await cards.evaluateAll((found) => found.map((card) => Math.round(card.getBoundingClientRect().top)));
      for (const top of tops)
        for (const seen of [2, 12, 23, 38, 60]) {
          await page.setViewportSize({ width, height: top + seen });
          await settled(page);
          // only lines: with less than 40 px of a card in sight the measure does not know its sides, so it takes the
          // warning's ground for a band of the whole column
          const lines = (await measureV2Layout(page, { root: "#root" })).edge.filter((problem) => problem.startsWith("line "));
          expect({ width, top, seen, lines }).toEqual({ width, top, seen, lines: [] });
        }
    });
}, 30_000);
