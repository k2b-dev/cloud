import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { inlineIconSheet } from "../../test/icon-font";

// A long `Select` opens with a search at the top of its list, also as a field of `prompts.form`: from eight options on,
// decided when the list opens. The shipped browser build, with clicks and taps, in Chromium and in WebKit
// (TEST_BROWSER=webkit).
const ui = resolve(import.meta.dir, "../..");
const onest = readFileSync(resolve(ui, "dist/onest.css"), "utf8").replace(
  /url\((["']?)(\.\/[^"')]+)\1\)/g,
  (_, _quote: string, file: string) => `url(data:font/woff2;base64,${readFileSync(resolve(ui, "dist", file)).toString("base64")})`,
);
const css = `${inlineIconSheet()}\n${onest}` + readFileSync(resolve(ui, "dist/styles.css"), "utf8");
const shots = process.env.UI_FEATURE_SHOTS;
// Lives only in memory; its path makes bare imports resolve from this package.
const entry = resolve(import.meta.dir, "select-long.fixture.ts");
const fixture = `
import { createSignal } from "solid-js";
import { createComponent, render } from "solid-js/web";
import { Button, MultiSelectInput, prompts, Select } from ${JSON.stringify(resolve(ui, "dist/browser/index.js"))};

const names = ["Aachen", "Berlin", "Bremen", "Dresden", "Essen", "Freiburg", "Hamburg", "Köln", "Leipzig", "Mainz"];
const sites = (count) => names.slice(0, count).map((label) => ({ value: label.toLowerCase(), label }));
const none = { value: "", label: "Kein Standort" };
window.listAnswers = [];
const [count, setCount] = createSignal(7);
window.grow = () => setCount(count() + 2);
const stops = (list) => list.map((number) => ({ value: "stop-" + number, label: "Halt " + number }));
const [line, setLine] = createSignal(stops(Array.from({ length: 60 }, (_, index) => index + 1)));
window.prepend = () => setLine([...stops([0]), ...line()]);
const field = (label, options, props = {}) => {
  const [value, setValue] = createSignal(null);
  return createComponent(Select, {
    label, get options() { return typeof options === "function" ? options() : options; }, value,
    onValueChange: (next) => { window.listAnswers.push(label + "|" + next); setValue(next); }, ...props,
  });
};
render(
  () => [
    field("Sieben", [none, ...sites(7)]),
    field("Acht", [none, ...sites(8)]),
    field("Ohne Suche", sites(10), { searchable: false }),
    field("Mit Suche", sites(3), { searchable: true }),
    field("Wachsend", () => sites(count())),
    field("Linie", () => line()),
    field("Kennung", sites(9).map((site, index) => ({ ...site, value: "zz-" + index }))),
    field("Kennung bekannt", sites(9).map((site, index) => ({ ...site, value: "zz-" + index })), { searchable: true }),
    createComponent(Button, {
      children: "Auftrag",
      onClick: async () => window.listAnswers.push("dialog|" + JSON.stringify(await prompts.form({
        title: "Neuer Auftrag",
        fields: {
          site: { type: "select", label: "Standort", options: sites(10) },
          kind: { type: "select", label: "Art", options: sites(8), searchable: false },
        },
      }))),
    }),
    (() => {
      const form = document.createElement("form");
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        window.listAnswers.push("form");
      });
      const [value, setValue] = createSignal([]);
      const change = (next) => { window.listAnswers.push("Mehrere|" + next); setValue(next); };
      render(() => createComponent(MultiSelectInput, { label: "Mehrere", options: sites(10), value, onValueChange: change }), form);
      return form;
    })(),
    (() => {
      const low = document.createElement("div");
      low.style.cssText = "position:fixed;bottom:16px;right:16px;width:240px";
      render(() => field("Unten", sites(10)), low);
      return low;
    })(),
  ],
  document.getElementById("app"),
);
`;
const build = await Bun.build({ entrypoints: [entry], files: { [entry]: fixture }, target: "browser", format: "iife" });
if (!build.success) throw new AggregateError(build.logs, "Could not bundle the long select fixture for the browser.");
const script = await build.outputs[0]!.text();

declare global {
  interface Window {
    listAnswers?: string[];
    grow?: () => void;
    prepend?: () => void;
  }
}

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async ({ width = 1440, touch }: { width?: number; touch?: boolean }, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2, hasTouch: touch, reducedMotion: "reduce" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head>` +
        `<body class="k2b-ui"><main id="app" style="display:flex;flex-direction:column;align-items:stretch;gap:12px;padding:16px;max-width:360px"></main></body></html>`,
    );
    await page.addScriptTag({ content: script });
    await field(page, "Acht").waitFor();
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await settled(page);
  await page.screenshot({ path: resolve(shots, `${name}.png`) });
};
const field = (page: Page, name: string) => page.getByRole("combobox", { name, exact: true });
const list = (page: Page) => page.locator(".k2b-choice-popover:popover-open");
const search = (page: Page) => list(page).getByRole("searchbox");
const options = (page: Page) => list(page).getByRole("option");
const focused = (locator: ReturnType<Page["locator"]>) => locator.evaluate((element) => element === document.activeElement);
const open = async (page: Page, name: string, how: "click" | "tap" = "click") => {
  await field(page, name)[how]();
  await list(page).waitFor();
  await settled(page);
};
/** Whether the list shows the whole row, not scrolled out of it. */
const inView = (row: ReturnType<Page["locator"]>) =>
  row.evaluate((element) => {
    const [box, frame] = [element, element.closest("[role='listbox']")!].map((each) => each.getBoundingClientRect());
    return box!.top >= frame!.top - 1 && box!.bottom <= frame!.bottom + 1;
  });
const close = async (page: Page) => {
  await page.keyboard.press("Escape");
  await list(page).waitFor({ state: "hidden" });
};

test("eight options open with a search, seven do not; an entry that clears does not count, and what the page says wins", async () => {
  await withPage({}, async (page) => {
    for (const [name, entries, searches] of [
      ["Sieben", 8, 0],
      ["Acht", 9, 1],
      ["Ohne Suche", 10, 0],
      ["Mit Suche", 3, 1],
    ] as const) {
      await open(page, name);
      expect([name, await options(page).count(), await search(page).count()]).toEqual([name, entries, searches]);
      if (searches) expect(await focused(search(page))).toBe(true);
      await close(page);
      expect(await focused(field(page, name))).toBe(true);
    }
    await open(page, "Acht");
    await page.keyboard.type("köl");
    expect(await options(page).allTextContents()).toEqual(["Köln"]);
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.listAnswers)).toEqual(["Acht|köln"]);
    // the next opening starts with an empty search
    await open(page, "Acht");
    expect(await search(page).inputValue()).toBe("");
    expect(await options(page).count()).toBe(9);
  });
}, 30_000);

test("a list that grows while it is open gets its search with the next opening", async () => {
  await withPage({}, async (page) => {
    await open(page, "Wachsend");
    expect(await search(page).count()).toBe(0);
    await page.evaluate(() => window.grow!());
    expect(await options(page).count()).toBe(9);
    expect(await search(page).count()).toBe(0);
    await close(page);
    await open(page, "Wachsend");
    expect(await search(page).count()).toBe(1);
  });
}, 30_000);

test("Enter without a match chooses nothing and does not send the form around the field", async () => {
  await withPage({}, async (page) => {
    await page.getByRole("button", { name: "Auftrag", exact: true }).click();
    await page.locator("dialog[open]").waitFor();
    await settled(page);
    await open(page, "Standort");
    await page.keyboard.type("nirgends");
    await list(page).getByText("Keine Ergebnisse").waitFor();
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await list(page).count()).toBe(1);
    await close(page);
    await open(page, "Standort");
    await page.keyboard.type("leip");
    await page.keyboard.press("Enter");
    await page.locator("dialog[open] button[type='submit']").click();
    await page.waitForFunction(() => window.listAnswers!.length > 0);
    expect(await page.evaluate(() => window.listAnswers)).toEqual(['dialog|{"site":"leipzig"}']);
  });
}, 30_000);

test("the search a long list opens with finds what people read, never a value they cannot see", async () => {
  await withPage({}, async (page) => {
    for (const [name, found] of [
      ["Kennung", 0],
      ["Kennung bekannt", 9],
    ] as const) {
      await open(page, name);
      await search(page).fill("zz-");
      await settled(page);
      expect({ name, found: await options(page).count() }).toEqual({ name, found });
      await search(page).fill("ber");
      await options(page).getByText("Berlin").waitFor();
      await close(page);
    }
  });
});

test("the arrows keep the marked option in view, also in a narrowed list", async () => {
  await withPage({}, async (page) => {
    const marked = list(page).locator("[data-focused]");
    await open(page, "Linie");
    // 5, 15, 25, 35, 45, and 50 to 59: more than the list shows
    await page.keyboard.type("5");
    expect(await options(page).count()).toBe(15);
    for (let step = 0; step < 14; step += 1) await page.keyboard.press("ArrowDown");
    await settled(page);
    expect(await marked.textContent()).toBe("Halt 59");
    expect(await inView(marked)).toBe(true);
    await page.keyboard.press("Enter");
    // the chosen one is in view when the list opens again
    await open(page, "Linie");
    expect(await marked.textContent()).toBe("Halt 59");
    expect(await inView(marked)).toBe(true);
  });
}, 30_000);

test("options that change while the list is open leave the marked one marked", async () => {
  await withPage({}, async (page) => {
    const marked = list(page).locator("[data-focused]");
    await open(page, "Linie");
    await search(page).fill("halt");
    for (let step = 0; step < 3; step += 1) await page.keyboard.press("ArrowDown");
    expect(await marked.textContent()).toBe("Halt 4");
    await page.evaluate(() => window.prepend!());
    expect(await options(page).first().textContent()).toBe("Halt 0");
    expect(await marked.textContent()).toBe("Halt 4");
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.listAnswers)).toEqual(["Linie|stop-4"]);
  });
}, 30_000);

test("Enter in the search of a field with several values never sends the form around it", async () => {
  await withPage({}, async (page) => {
    await open(page, "Mehrere");
    await page.keyboard.type("nirgends");
    await list(page).getByText("Keine Ergebnisse").waitFor();
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await list(page).count()).toBe(1);
    await search(page).fill("leip");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.listAnswers)).toEqual(["Mehrere|leipzig"]);
  });
}, 30_000);

test("the list keeps its place and its height while someone types, also above its field", async () => {
  await withPage({}, async (page) => {
    for (const name of ["Acht", "Unten"]) {
      await open(page, name);
      const before = await list(page).boundingBox();
      if (name === "Unten") expect(before!.y + before!.height).toBeLessThan((await field(page, name).boundingBox())!.y);
      await page.keyboard.type("nirgends");
      await list(page).getByText("Keine Ergebnisse").waitFor();
      await settled(page);
      expect(await list(page).boundingBox()).toEqual(before);
      await close(page);
    }
  });
}, 30_000);

test("a tap opens the list without the on-screen keyboard; a tap on the search brings it", async () => {
  await withPage({ width: 390, touch: true }, async (page) => {
    await open(page, "Acht", "tap");
    expect(await search(page).count()).toBe(1);
    expect(await focused(search(page))).toBe(false);
    await search(page).tap();
    expect(await focused(search(page))).toBe(true);
    await page.keyboard.type("main");
    expect(await options(page).count()).toBe(0);
    await search(page).fill("ham");
    await options(page).first().tap();
    expect(await page.evaluate(() => window.listAnswers)).toEqual(["Acht|hamburg"]);
  });
}, 30_000);

for (const { width, touch } of [{ width: 1440 }, { width: 390, touch: true }])
  test(`${width} px: the select of a prompt follows the same rule and takes \`searchable\``, async () => {
    await withPage({ width, touch }, async (page) => {
      const how = touch ? "tap" : "click";
      await page.getByRole("button", { name: "Auftrag", exact: true })[how]();
      await page.locator("dialog[open]").waitFor();
      await settled(page);
      await open(page, "Art", how);
      expect(await search(page).count()).toBe(0);
      await options(page).filter({ hasText: "Essen" })[how]();
      await open(page, "Standort", how);
      expect(await search(page).count()).toBe(1);
      expect(await focused(search(page))).toBe(!touch);
      await shot(page, `prompt-${width}`);
      await search(page).fill("leip");
      await options(page).first()[how]();
      await page.locator("dialog[open] button[type='submit']")[how]();
      await page.waitForFunction(() => window.listAnswers!.length > 0);
      expect(await page.evaluate(() => window.listAnswers)).toEqual(['dialog|{"kind":"essen","site":"leipzig"}']);
    });
  }, 30_000);
