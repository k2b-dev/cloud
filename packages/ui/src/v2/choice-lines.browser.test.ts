import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { paintedContrast } from "../../test/painted-contrast";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-choice-lines.client";
import type { Scene } from "../../test/v2-choice-lines.fixture";

// Options of a Choice with an end, a quiet line people should notice, and one that is locked with its reason: as points,
// as boxes and as cards. Made on the server and hydrated, so every test starts from the picture a person sees first.
const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
const testCss = "html, body { margin: 0; } #root { padding: 16px; } .ti { display: inline-block; width: 1em; height: 1em; }";
const kinds = ["points", "boxes", "cards"] as const;

let browser: Browser;
let client: string;
let server: (scene: Scene) => { html: string; script: string };
beforeAll(async () => {
  const file = resolve(mkdtempSync(resolve(tmpdir(), "k2-choice-lines-")), "server.js");
  await Bun.write(file, await bundleV2Entry("v2-choice-lines.server.tsx", "ssr"));
  const [{ render }, bundled, launched] = await Promise.all([
    import(file) as Promise<{ render: (scene: Scene) => { html: string; script: string } }>,
    bundleV2Entry("v2-choice-lines.client.tsx", "dom"),
    launchBrowser(),
  ]);
  [server, client, browser] = [render, bundled, launched];
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Options = { width?: number; dark?: boolean; touch?: boolean; scale?: number };
const boxesOf = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-k2-part="Choice"] label, [data-k2-part="Choice"] label *')].map((part) =>
      JSON.stringify(part.getBoundingClientRect()),
    ),
  );
const withScene = async (scene: Scene, run: (page: Page) => Promise<void>, options: Options = {}) => {
  const { width = 640, dark = false, touch = false, scale = 1 } = options;
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch, deviceScaleFactor: scale });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    const { html, script } = server(scene);
    await page.setContent(
      `<!doctype html><html lang="${scene.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${dark ? ' data-theme="dark"' : ""}><div id="root">${html}</div></body></html>`,
    );
    await settled(page);
    const first = await boxesOf(page);
    await page.evaluate((scene) => {
      window.__k2ChoiceScene = scene;
    }, scene);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Live === true);
    await settled(page);
    // nothing jumps when the page becomes live
    expect(await boxesOf(page)).toEqual(first);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const option = (page: Page, value: string) => page.locator(`input[value="${value}"]`);
const card = (page: Page, value: string) => page.locator("label", { has: option(page, value) });
/** What the form sends now, what `onChange` was called with, and which options show as chosen. */
const state = async (page: Page) => {
  await settled(page);
  return page.evaluate(() => ({
    sent: new FormData(document.querySelector("form")!).getAll("invoice"),
    calls: window.__choice.calls,
    shown: [...document.querySelectorAll("label")]
      .filter((label) => label.querySelector(".k2-mark [data-checked]"))
      .map((label) => label.querySelector("input")!.value),
  }));
};
const focused = (page: Page) =>
  page.evaluate(() => (document.activeElement instanceof HTMLInputElement ? document.activeElement.value : document.activeElement?.role));

for (const kind of kinds) {
  test(`${kind}: the ends stand beside the words in every option or below them in every option, at every width`, () =>
    withScene({ kind, lang: "de" }, async (page) => {
      const found = await page.evaluate(() => {
        const root = document.getElementById("root")!;
        const at = (width: number) => {
          root.style.width = `${width}px`;
          const labels = [...document.querySelectorAll("label")];
          const edge = (part: Element) => Math.round(part.getBoundingClientRect().right * 10) / 10;
          const forms = labels.map((label) => {
            const words = label.querySelector(".k2-choice-text, .k2-tile-button-title")!.getBoundingClientRect();
            const end = label.querySelector<HTMLElement>(".k2-choice-end")!;
            const box = end.getBoundingClientRect();
            const whole = label.getBoundingClientRect();
            const cut =
              box.right > whole.right || box.left < whole.left || end.scrollWidth > end.clientWidth + 1 || box.bottom > whole.bottom;
            const lines = end.firstElementChild!.getClientRects()[0]!.height > 25 ? "wrapped" : "";
            const thin = words.width < 100 && label.innerText.length > 100 ? "thin" : "";
            return `${box.top >= words.bottom ? "below" : box.top === words.top ? "beside" : "between"}${cut ? " cut" : ""}${lines}${thin}`;
          });
          const line = new Set(labels.map((label) => edge(label.querySelector(".k2-choice-end")!) - edge(label))).size;
          const wide = document.documentElement.scrollWidth > innerWidth ? " page scrolls" : "";
          return `${[...new Set(forms)].join("|")}${forms[0] === "beside" ? ` ${line}` : ""}${wide}`;
        };
        const range = (from: number, to: number, step: number) =>
          Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, index) => from + index * step);
        const coarse = range(260, 600, 10);
        // every pixel around the place where they change
        const flip = coarse.find((width) => at(width).startsWith("beside"))!;
        const widths = [...new Set([...coarse, ...range(flip - 20, flip + 10, 1)])].sort((one, other) => one - other);
        const up = widths.map(at);
        const down = [...widths].reverse().map(at).reverse();
        return { up, down };
      });
      expect(found.down).toEqual(found.up);
      // one form and then the other, and the ends of all options on one line
      expect(found.up.filter((form, index) => form !== found.up[index - 1])).toEqual(["below", "beside 1"]);
    }));

  test(`${kind}: keys, pointer and form data with one locked option`, () =>
    withScene({ kind, lang: "en", value: ["b"], locked: ["a", "c"] }, async (page) => {
      const several = kind === "boxes";
      await page.getByRole("button", { name: "before" }).focus();
      await page.keyboard.press("Tab");
      expect(await focused(page)).toBe("b");
      if (several) {
        await page.keyboard.press("Tab");
        expect(await focused(page)).toBe("d");
        await page.keyboard.press("Space");
      } else {
        // the arrows step over the locked one
        await page.keyboard.press("ArrowDown");
      }
      expect(await focused(page)).toBe("d");
      const both = several ? ["b", "d"] : ["d"];
      expect(await state(page)).toEqual({ sent: both, calls: [several ? both : "d"], shown: both });
      if (!several) {
        // and back over the locked one; at the last option Chromium goes on at the first one, and WebKit stays
        await page.keyboard.press("ArrowUp");
        expect(await focused(page)).toBe("b");
        await page.keyboard.press("ArrowDown");
      }
      const before = await state(page);
      // a press on the words, the end, the reason or the mark of a locked option does nothing
      for (const part of [".k2-choice-end", ".k2-choice-reason", ".k2-choice-meta", ".k2-mark"])
        await card(page, "a").locator(part).click({ force: true });
      expect(await state(page)).toEqual(before);
      await card(page, "b").locator(".k2-choice-end").click();
      expect((await state(page)).shown).toEqual(several ? ["d"] : ["b"]);
    }));

  test(`${kind}: a chosen option that is locked stays as it is until a person or the page changes it`, () =>
    withScene({ kind, lang: "en", value: ["c"], locked: [] }, async (page) => {
      const several = kind === "boxes";
      const places = await boxesOf(page);
      await option(page, "c").focus();
      await page.evaluate(() => window.__choice.lock(["a", "c"]));
      // it shows as chosen, the form leaves it out, and nobody was told of a change
      expect(await state(page)).toEqual({ sent: [], calls: [], shown: ["c"] });
      // the focus goes to the next one that is open, not to the page
      expect(await focused(page)).toBe("d");
      // the Tab key reaches the group although its chosen option takes no focus
      await page.getByRole("button", { name: "before" }).focus();
      await page.keyboard.press("Tab");
      // no point of the native group is chosen, so the browser picks which of its open ones it enters
      expect(["b", "d"]).toContain(String(await focused(page)));
      await option(page, "b").focus();
      await page.keyboard.press("Space");
      const next = several ? ["b", "c"] : ["b"];
      expect(await state(page)).toEqual({ sent: ["b"], calls: [several ? next : "b"], shown: next });
      if (several) {
        await page.keyboard.press("Space");
        expect((await state(page)).calls.at(-1)).toEqual(["c"]);
      }
      // back to the locked one, and away from it again: the page's value is what shows and what is sent
      await page.evaluate(() => window.__choice.setValue(["c"]));
      expect(await state(page)).toMatchObject({ sent: [], shown: ["c"] });
      await page.evaluate(() => window.__choice.setValue(["d"]));
      expect(await state(page)).toMatchObject({ sent: ["d"], shown: ["d"] });
      await page.evaluate(() => {
        window.__choice.setValue(["c"]);
        window.__choice.lock([]);
      });
      expect(await state(page)).toMatchObject({ sent: ["c"], shown: ["c"] });
      await page.locator("form").evaluate((form: HTMLFormElement) => form.querySelector<HTMLElement>("button")!.focus());
      await settled(page);
      expect(await boxesOf(page)).toEqual(places);
    }));

  test(`${kind}: the focus stays with its option when the order changes, and with the group when all are locked`, () =>
    withScene({ kind, lang: "en", value: ["b"], locked: [] }, async (page) => {
      await option(page, "b").focus();
      await page.evaluate(() => window.__choice.setOptions((all) => [...all].reverse()));
      await settled(page);
      expect(await page.locator("label input").evaluateAll((all) => all.map((one) => (one as HTMLInputElement).value))).toEqual([
        "d",
        "c",
        "b",
        "a",
      ]);
      expect(await focused(page)).toBe("b");
      await page.evaluate(() => window.__choice.setOptions((all) => all.filter((one) => one.value !== "b")));
      await settled(page);
      expect(await focused(page)).toBe("a");
      await page.evaluate(() => window.__choice.lock(["a", "c", "d"]));
      await settled(page);
      expect(await focused(page)).toBe(kind === "boxes" ? "group" : "radiogroup");
      expect(await page.locator(".k2-choice-reason").count()).toBe(3);
      await page.evaluate(() => window.__choice.lock(["c"]));
      await settled(page);
      await page.keyboard.press("Tab");
      expect(["a", "d"]).toContain(String(await focused(page)));
      // a person who went elsewhere is left alone
      await page.getByRole("button", { name: "after" }).focus();
      await page.evaluate(() => window.__choice.lock(["d"]));
      await settled(page);
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("after");
    }));

  test(`${kind}: a required choice asks at the first open option, and one with every option locked holds up no form`, () =>
    withScene({ kind, lang: "en", value: [], locked: ["a"], required: true, own: true }, async (page) => {
      const valid = () => page.evaluate(() => document.querySelector("form")!.checkValidity());
      const wrong = () =>
        page.evaluate(
          () => [...document.querySelectorAll<HTMLInputElement>("label input")].filter((one) => !one.checkValidity())[0]?.value,
        );
      expect(await wrong()).toBe("b");
      await page.evaluate(() => window.__choice.lock(["a", "b"]));
      await settled(page);
      expect(await wrong()).toBe("c");
      await card(page, "c").click();
      expect(await valid()).toBe(true);
      // a chosen one that is locked answers the question
      await page.evaluate(() => window.__choice.lock(["a", "b", "c"]));
      await settled(page);
      expect(await valid()).toBe(true);
      // a reset takes the choice back to its start, where nothing was chosen
      await page.getByRole("button", { name: "reset" }).click();
      expect((await state(page)).shown).toEqual([]);
      expect(await wrong()).toBe("d");
      await page.evaluate(() => window.__choice.lock(["a", "b", "c", "d"]));
      await settled(page);
      expect(await valid()).toBe(true);
    }));

  test(`${kind}: a reset gives a locked option back that was chosen at the start`, () =>
    withScene({ kind, lang: "en", value: ["d"], own: true }, async (page) => {
      const several = kind === "boxes";
      expect(await state(page)).toEqual({ sent: [], calls: [], shown: ["d"] });
      await card(page, "a").click();
      expect(await state(page)).toEqual({ sent: ["a"], calls: [], shown: several ? ["a", "d"] : ["a"] });
      await page.getByRole("button", { name: "reset" }).click();
      expect(await state(page)).toEqual({ sent: [], calls: [], shown: ["d"] });
      expect(await page.locator("input:checked").evaluateAll((all) => all.map((one) => (one as HTMLInputElement).value))).toEqual(["d"]);
    }));

  test(`${kind}: a finger has 44 px for every option and chooses with a tap anywhere on it`, () =>
    withScene(
      { kind, lang: "de", value: [] },
      async (page) => {
        expect(await page.locator("label").evaluateAll((all) => all.every((one) => one.getBoundingClientRect().height >= 44))).toBe(true);
        await card(page, "d").locator(".k2-choice-reason").tap({ force: true });
        expect(await state(page)).toEqual({ sent: [], calls: [], shown: [] });
        await card(page, "c").locator(".k2-choice-end").tap();
        expect((await state(page)).sent).toEqual(["c"]);
      },
      { width: 390, touch: true },
    ));

  test(`${kind}: a screen reader hears the words as the name, and the end, the line, the reason, the error once each`, () =>
    withScene({ kind, lang: "en", error: "Choose an open invoice." }, async (page) => {
      const heard = (value: string) =>
        option(page, value).evaluate((input) => ({
          name: input.getAttribute("aria-label"),
          about: (input.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent),
        }));
      expect(await heard("b")).toEqual({
        name: "Invoice 2026-121 for the collective order of the bicycle workshop with spare parts",
        about: [
          "€1,234.50 → €1,254.50",
          "12 → 13 articles",
          "Different address: 3 Harbour Street, 54321 Exampleton",
          "Choose an open invoice.",
        ],
      });
      expect(await heard("d")).toEqual({
        name: "Invoice 2026-130",
        about: [
          "−€44.00",
          "1 article",
          "14 Linden Road, 12345 Sampletown",
          "Created outside the application. Nothing can be added to it, not even by an administrator.",
          "Choose an open invoice.",
        ],
      });
      // what measures the room is no text of the page
      expect(await page.getByText("€1,234.50", { exact: false }).count()).toBe(1);
      expect(await page.locator(".k2-choice-need").evaluate((need) => [need.textContent, need.ariaHidden, need.clientHeight])).toEqual([
        "",
        "true",
        0,
      ]);
    }));
}

for (const dark of [false, true])
  test(`words, ends and reasons keep 4.5 : 1 in ${dark ? "dark" : "light"} mode, on a chosen and locked card too`, () =>
    withScene(
      { kind: "cards", lang: "en", value: ["b"], locked: ["b", "d"] },
      async (page) => {
        const parts = [
          ".k2-tile-button-title",
          ".k2-choice-end",
          ".k2-choice-end-meta",
          ".k2-choice-meta",
          ".k2-choice-strong",
          ".k2-choice-reason",
        ];
        const samples = ["a", "b", "d"].flatMap((value) =>
          parts
            .filter((part) => !(value === "a" && part === ".k2-choice-reason") && !(value !== "b" && part === ".k2-choice-strong"))
            .map((part) => ({
              name: `${value} ${part}`,
              selector: `label:has(input[value="${value}"]) ${part}`,
              ground: `label:has(input[value="${value}"])`,
            })),
        );
        const found = await paintedContrast(page, samples);
        expect(Object.entries(found).filter(([, contrast]) => contrast < 4.5)).toEqual([]);
        // nothing around the words takes their strength away
        expect(
          await page.locator(parts.join()).evaluateAll((all) =>
            all.every((one) => {
              for (let at: Element | null = one; at; at = at.parentElement) if (getComputedStyle(at).opacity !== "1") return false;
              return true;
            }),
          ),
        ).toBe(true);
      },
      { dark },
    ));

/** The colour in the middle of each side of a card, just inside its edge. */
const sides = async (page: Page, target: Locator, scale: number) => {
  await settled(page);
  const box = (await target.boundingBox())!;
  const [left, top] = [Math.floor(box.x), Math.floor(box.y)];
  const clip = { x: left, y: top, width: Math.ceil(box.width) + 2, height: Math.ceil(box.height) + 2 };
  const png = (await page.screenshot({ clip })).toString("base64");
  return page.evaluate(
    async ({ png, box, scale }) => {
      const picture = new Image();
      picture.src = `data:image/png;base64,${png}`;
      await picture.decode();
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [picture.width, picture.height];
      const pixels = canvas.getContext("2d")!;
      pixels.drawImage(picture, 0, 0);
      // of the first two device pixels inside an edge the bluer one: an edge between two pixels is drawn on both
      const blue = (x: number, y: number, dx: number, dy: number) =>
        [0, 1].some((step) => {
          const [r = 0, , b = 0] = pixels.getImageData(Math.floor(x * scale) + dx * step, Math.floor(y * scale) + dy * step, 1, 1).data;
          return b - r > 60;
        });
      const [right, bottom] = [box.x + box.width - 1 / scale, box.y + box.height - 1 / scale];
      const [midX, midY] = [box.x + box.width / 2, box.y + box.height / 2];
      return [blue(box.x, midY, 1, 0), blue(right, midY, -1, 0), blue(midX, box.y, 0, 1), blue(midX, bottom, 0, -1)];
    },
    { png, box: { ...box, x: box.x - left, y: box.y - top }, scale },
  );
};

for (const scale of [1, 2]) {
  const scene: Scene = { kind: "cards", lang: "en", value: ["a"], locked: [] };
  const whole = [true, true, true, true];
  test(`the frame of a chosen card is whole beside others and while one is hovered, at ${scale * 100} %`, () =>
    withScene(
      scene,
      async (page) => {
        const none = [false, false, false, false];
        expect(await sides(page, card(page, "a"), scale)).toEqual(whole);
        for (const beside of ["b", "c"]) expect(await sides(page, card(page, beside), scale)).toEqual(none);
        for (const under of ["a", "b"]) {
          await hoverInPlace(card(page, under), { x: 40, y: 20 });
          expect(await sides(page, card(page, "a"), scale)).toEqual(whole);
        }
      },
      { width: 1200, scale },
    ));

  test(`the frame of a chosen card is whole while it has the focus and when it is locked, at ${scale * 100} %`, () =>
    withScene(
      scene,
      async (page) => {
        await option(page, "a").focus();
        await page.keyboard.press("ArrowDown");
        expect(await sides(page, card(page, "b"), scale)).toEqual(whole);
        await page.evaluate(() => window.__choice.lock(["b"]));
        expect(await sides(page, card(page, "b"), scale)).toEqual(whole);
      },
      { width: 1200, scale },
    ));
}

test("options that get an end later, and lose it again, keep their input and its focus", () =>
  withScene({ kind: "points", lang: "en", options: "plain", locked: [], value: ["b"] }, async (page) => {
    const plain = await boxesOf(page);
    await option(page, "b").focus();
    await option(page, "b").evaluate((input) => input.setAttribute("data-same", ""));
    await page.evaluate(() =>
      window.__choice.setOptions((all) => all.map((one) => ({ value: one.value, label: one.label, end: { text: "12 €" } }))),
    );
    await settled(page);
    expect(await page.locator(".k2-choice-end").count()).toBe(4);
    expect(await page.locator(":focus[data-same]").count()).toBe(1);
    await page.evaluate(() => window.__choice.setOptions((all) => all.map(({ value, label }) => ({ value, label }))));
    await settled(page);
    expect(await page.locator(":focus[data-same]").count()).toBe(1);
    await page.getByRole("button", { name: "before" }).focus();
    await settled(page);
    expect(await boxesOf(page)).toEqual(plain);
  }));

test("a line that can change keeps the height of the longer one, also when only one of them is stronger", () =>
  withScene(
    { kind: "points", lang: "en", options: "plain", locked: [], value: ["b"] },
    async (page) => {
      const show = (which: "quiet" | "strong") =>
        page.evaluate((which) => {
          const quiet = "As before";
          const strong = {
            icon: "map-pin",
            strong: "Different address, which needs far more room than the line before",
            text: "3 Harbour Street",
          };
          const [meta, reserve] = which === "quiet" ? [quiet, strong] : [strong, quiet];
          window.__choice.setOptions((all) => all.map((one) => ({ value: one.value, label: one.label, meta, reserve })));
        }, which);
      const heights = async () => {
        await settled(page);
        return page.locator("label").evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height));
      };
      await show("quiet");
      const quiet = await heights();
      expect(await card(page, "a").innerText()).toBe("Option a\nAs before");
      await show("strong");
      expect(await heights()).toEqual(quiet);
    },
    { width: 320 },
  ));
