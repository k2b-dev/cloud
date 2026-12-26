import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { browserName, hoverInPlace, launchBrowser, launchHookMs, missedByFinger, offLook, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-segmented.client";
import type {} from "../../test/v2-segmented-look.client";
import { measureV2Layout } from "./testing";

// A few values side by side, one chosen (SegmentedControl, test/v2-segmented.client.tsx): a radio group on one track
// with one Tab stop; the arrows move and choose; the chosen value takes a fill and nothing moves; the form sends the
// value under its name, also the one a field names. The look, which v1's control shares, is at the end
// (test/v2-segmented-look.client.tsx).

const ui = resolve(import.meta.dir, "../..");
const css = shippedV2Sheet(ui);
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } #root > form { display: contents; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
let lookClient: string;
beforeAll(async () => {
  [client, lookClient, browser] = await Promise.all([
    bundleV2Entry("v2-segmented.client.tsx", "dom"),
    bundleV2Entry("v2-segmented-look.client.tsx", "dom"),
    launchBrowser(),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>, hasTouch = false) => {
  const page = await browser.newPage({ hasTouch, viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Where each value of the group stands, and how it looks: its box, its weight and whether it has a fill. */
const boxes = (page: Page, name: string) =>
  page.getByRole("radiogroup", { name }).evaluate((group) =>
    [group, ...group.querySelectorAll<HTMLElement>('[role="radio"]')].map((each) => {
      const box = each.getBoundingClientRect();
      const style = getComputedStyle(each);
      return {
        box: [Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)].join(" "),
        weight: style.fontWeight,
        fill: style.backgroundColor !== "rgba(0, 0, 0, 0)",
      };
    }),
  );

for (const width of [1440, 1024, 390])
  test(`${width} px: one Tab stop, the arrows choose, the chosen value fills and nothing moves, the form sends it`, async () => {
    await withPage(width, async (page) => {
      const format = page.getByRole("radiogroup", { name: "Format" });
      expect(await format.getByRole("radio").count()).toBe(3);
      expect(await format.getByRole("radio", { checked: true }).textContent()).toBe("WebP");
      // one track, as high as a field at this width, its values side by side
      const before = await boxes(page, "Format");
      expect(before[0]!.box.split(" ")[3]).toBe(width < 1024 ? "44" : "36");
      expect(new Set(before.slice(1).map((each) => each.box.split(" ")[1])).size).toBe(1);
      // the chosen value alone has a fill; every value keeps the same weight
      expect(before.slice(1).map((each) => each.fill)).toEqual([false, false, true]);
      expect(new Set(before.slice(1).map((each) => each.weight)).size).toBe(1);
      // one Tab stop: on the chosen value
      const stops = await format
        .getByRole("radio")
        .evaluateAll((radios) => radios.map((radio) => radio.getAttribute("tabindex")).filter((index) => index === "0").length);
      expect(stops).toBe(1);
      // the arrows move and choose
      await format.getByRole("radio", { checked: true }).focus();
      await page.keyboard.press("ArrowLeft");
      await settled(page);
      expect(await page.evaluate(() => window.__k2Format)).toBe("png");
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("PNG");
      // a press chooses
      await format.getByRole("radio", { name: "JPEG" }).click();
      await settled(page);
      expect(await page.evaluate(() => window.__k2Format)).toBe("jpeg");
      // nothing moved: every value and the frame stand where they stood
      const after = await boxes(page, "Format");
      expect(after.map((each) => each.box)).toEqual(before.map((each) => each.box));
      expect(after.slice(1).map((each) => each.fill)).toEqual([true, false, false]);
      // a field names its control and gives it its name; the form sends both values
      const unit = page.getByRole("radiogroup", { name: "Einheit" });
      expect(await unit.getByRole("radio").count()).toBe(2);
      // as wide as its values, also in a field's grid: the frame ends after its last value
      const ends = await unit.evaluate((group) => {
        const last = group.querySelector<HTMLElement>('[role="radio"]:last-of-type')!.getBoundingClientRect().right;
        return Math.round(group.getBoundingClientRect().right - last);
      });
      expect(ends).toBeLessThanOrEqual(3);
      const sent = await page.evaluate(() => Object.fromEntries(new FormData(document.querySelector<HTMLFormElement>("#settings")!)));
      expect(sent).toEqual({ format: "jpeg", unit: "px" });
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

for (const width of [1440, 390])
  test(`${width} px: values with an address are links, the chosen one current, filling the whole width: each its words and an equal share of the rest`, async () => {
    await withPage(width, async (page) => {
      const found = await page.evaluate(() => {
        const control = document.querySelector('nav.k2-seg[aria-label="Kontoart"]')!;
        const items = [...control.querySelectorAll<HTMLAnchorElement>(":scope > a.k2-seg-item")];
        const section = control.parentElement!.getBoundingClientRect();
        const box = control.getBoundingClientRect();
        return {
          links: items.map((item) => [item.textContent, item.getAttribute("href"), item.getAttribute("aria-current")]),
          // what each value has beside its words: its padding and an equal share of the track's rest
          beside: items.map((item) => {
            const words = document.createRange();
            words.selectNodeContents(item);
            return item.getBoundingClientRect().width - words.getBoundingClientRect().width;
          }),
          height: Math.round(box.height),
          // inside its section on the text edge, filling it but for the edges
          room: Math.round(section.width - box.width),
          radios: control.querySelectorAll("input").length,
        };
      });
      expect(found.links).toEqual([
        ["Cloud-Konto", "?method=cloud", "true"],
        ["FreeIPA", "?method=freeipa", null],
      ]);
      expect(Math.abs(found.beside[0]! - found.beside[1]!)).toBeLessThanOrEqual(1);
      expect(found.height).toBe(width < 1024 ? 44 : 36);
      expect(found.room).toBeLessThanOrEqual(2 * 24);
      expect(found.radios).toBe(0);
    });
  });

test("disabled segment links keep their names and selection but cannot open an address", async () => {
  await withPage(390, async (page) => {
    const group = page.getByRole("navigation", { name: "Kontoart" });
    const links = group.getByRole("link");
    const box = await group.boundingBox();
    await page.evaluate(() => window.__disableSegments(true));
    await settled(page);
    expect(await group.getByRole("link", { disabled: true }).allTextContents()).toEqual(["Cloud-Konto", "FreeIPA"]);
    expect(await links.first().getAttribute("aria-current")).toBe("true");
    expect(await group.locator("[href]").count()).toBe(0);
    expect(await group.boundingBox()).toEqual(box);
    await links.last().focus();
    expect(await group.locator(":focus").count()).toBe(0);
    await page.getByRole("radiogroup", { name: "Einheit" }).getByRole("radio", { checked: true }).focus();
    await page.keyboard.press("Tab");
    expect(await group.locator(":focus").count()).toBe(0);
    await page.evaluate(() => window.__disableSegments(false));
    await settled(page);
    expect(await links.last().getAttribute("href")).toBe("?method=freeipa");
    expect(await group.getByRole("link", { disabled: true }).count()).toBe(0);
  });
});

for (const touch of [false, true])
  test(`compact segments keep the radio and link tracks at ${touch ? "44 px on touch" : "32 px on desktop"}`, async () => {
    await withPage(
      touch ? 390 : 1440,
      async (page) => {
        const radio = page.getByRole("radiogroup", { name: "Format" });
        const links = page.getByRole("navigation", { name: "Kontoart" });
        await page.evaluate(() => window.__compactSegments(true));
        await settled(page);
        for (const group of [radio, links]) {
          const size = await group.evaluate((track) => ({
            track: track.clientHeight,
            item: track.querySelector(".k2-seg-item")?.clientHeight,
            fits: track.scrollWidth <= track.clientWidth,
          }));
          expect(size).toEqual(touch ? { track: 44, item: 40, fits: true } : { track: 32, item: 28, fits: true });
          if (touch) expect(await missedByFinger(group.locator(".k2-seg-item"))).toEqual([]);
        }
        const option = radio.getByRole("radio", { name: "PNG" });
        if (touch) {
          const box = (await option.boundingBox())!;
          // the edge of the track above the option belongs to it too
          await page.touchscreen.tap(box.x + box.width / 2, box.y - 1);
        } else {
          await radio.getByRole("radio", { name: "WebP" }).focus();
          await page.keyboard.press("ArrowLeft");
        }
        expect(await option.getAttribute("aria-checked")).toBe("true");
        expect(await links.getByRole("link", { name: "Cloud-Konto" }).getAttribute("aria-current")).toBe("true");
        await page.evaluate(() => window.__compactSegments(false));
        await settled(page);
        expect(await radio.evaluate((track) => track.clientHeight)).toBe(touch ? 44 : 36);
        expect(await option.getAttribute("aria-checked")).toBe("true");
      },
      touch,
    );
  });

test("an icon-only option keeps its accessible name and hint for radios and links", async () => {
  await withPage(390, async (page) => {
    await page.evaluate(() => window.__compactSegments(true));
    const words = page.getByRole("link", { name: "Cloud-Konto", exact: true });
    expect(await words.textContent()).toBe("Cloud-Konto");
    // its tip has the words and stays silent while they stand there in full
    expect(await words.getAttribute("data-k2-tip")).toBe("Cloud-Konto");
    for (const [role, name] of [
      ["radio", "Prozent"],
      ["link", "FreeIPA"],
    ] as const) {
      const target = page.getByRole(role, { name, exact: true });
      // an empty tip says the control's own name
      expect(await target.getAttribute("data-k2-tip")).toBe("");
      expect(await target.textContent()).toBe("");
    }
  });
});

// ── The look: one for both libraries, from src/styles/segmented-tokens.css ──

const bothCss = `${readFileSync(resolve(ui, "dist/styles.css"), "utf8")}\n${css}`;
/** The two controls on one page, in one font, so their words are equally wide. */
const lookPage = async (options: BrowserContextOptions, run: (page: Page) => Promise<void>, html = "") => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en" ${html}><head><meta charset="utf-8"><style>${bothCss}</style><style>*{font-family:sans-serif!important}body{margin:0}#root>div{padding:12px}[data-cell]{margin-block:12px}</style></head><body><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: lookClient });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};
const libraries = ["v1", "v2"] as const;
const cell = (page: Page, name: string) => page.locator(`[data-cell="${name}"]`);
const option = (page: Page, name: string, label: string) => cell(page, name).getByRole("radio", { name: label });

/** What a person sees of a control: its track, the chosen value and one that is not chosen. */
const look = (page: Page, name: string) =>
  cell(page, name)
    .getByRole("radiogroup")
    .evaluate((track) => {
      const paint = (element: Element) => {
        const css = getComputedStyle(element);
        return {
          background: css.backgroundColor,
          color: css.color,
          radius: css.borderTopLeftRadius,
          shadow: css.boxShadow,
          text: `${css.fontSize} ${css.fontWeight}`,
          edge: css.borderTopWidth,
          height: element.getBoundingClientRect().height,
        };
      };
      const css = getComputedStyle(track);
      const { background, radius, shadow, edge, height } = paint(track);
      const values = [...track.querySelectorAll('[role="radio"]')].map((value) => value.getBoundingClientRect());
      return {
        track: { background, radius, shadow, edge, height, inset: css.paddingTop, opacity: css.opacity },
        // the room between two values, and between the track's edge and the first
        gaps: [values[0]!.left - track.getBoundingClientRect().left, values[1]!.left - values[0]!.right],
        chosen: paint(track.querySelector('[aria-checked="true"]')!),
        quiet: paint(track.querySelector('[aria-checked="false"]')!),
      };
    });

const approved = {
  light: {
    track: "rgb(236, 238, 241)",
    chosen: "rgb(255, 255, 255)",
    ink: "rgb(27, 30, 36)",
    quiet: "rgb(98, 102, 111)",
    shadow: "rgba(27, 30, 36, 0.08) 0px 0px 0px 0.5px, rgba(27, 30, 36, 0.14) 0px 1px 2px 0px",
  },
  dark: {
    track: "rgb(32, 36, 42)",
    chosen: "rgb(62, 68, 78)",
    ink: "rgb(250, 250, 250)",
    quiet: "rgb(161, 164, 173)",
    shadow: "rgba(255, 255, 255, 0.08) 0px 0px 0px 0.5px, rgba(0, 0, 0, 0.4) 0px 1px 2px 0px",
  },
};
for (const theme of ["light", "dark"] as const)
  test(`${theme}: both libraries draw the approved look, also compact and under an app's accent`, async () => {
    await lookPage(
      {},
      async (page) => {
        const want = approved[theme];
        for (const [name, height] of [
          ["v1-words", 36],
          ["v2-words", 36],
          ["v1-compact", 32],
          ["v2-compact", 32],
          ["v2-accent", 32],
        ] as const) {
          const value = { radius: "6px", text: "13px 500", edge: "0px", height: height - 4 };
          expect(await look(page, name), name).toEqual({
            track: { background: want.track, radius: "8px", shadow: "none", edge: "0px", height, inset: "2px", opacity: "1" },
            gaps: [2, 2],
            chosen: { ...value, background: want.chosen, color: want.ink, shadow: want.shadow },
            quiet: { ...value, background: "rgba(0, 0, 0, 0)", color: want.quiet, shadow: "none" },
          });
        }
      },
      theme === "dark" ? 'class="dark"' : "",
    );
  });

for (const width of [1440, 390])
  test(`${width} px: a control is as high as the field and the button beside it`, async () => {
    await lookPage({ viewport: { width, height: 900 } }, async (page) => {
      const beside = (library: string) =>
        cell(page, `${library}-beside`).evaluate((place) => {
          const input = place.querySelector("input")!;
          // the field is the box with the edge around the input
          const field = [
            input,
            ...(function* () {
              for (let up = input.parentElement; up && up !== place; up = up.parentElement) yield up;
            })(),
          ].find((each) => Number.parseFloat(getComputedStyle(each).borderTopWidth) > 0)!;
          return { field: field.getBoundingClientRect().height, button: place.querySelector("button")!.getBoundingClientRect().height };
        });
      const height = async (name: string) => (await look(page, name)).track.height;
      // v1 keeps its boxes at every width (a finger gets 44 px of hit area): a field of 36 px, a button of 32 px
      const v1 = await beside("v1");
      expect(v1).toEqual({ field: 36, button: 32 });
      expect([await height("v1-words"), await height("v1-compact")]).toEqual([v1.field, v1.button]);
      // v2 has one height for both, 44 px on the phone, where only the button in a row keeps 36 px
      const v2 = await beside("v2");
      expect(v2).toEqual({ field: width < 1024 ? 44 : 36, button: 36 });
      expect([await height("v2-words"), await height("v2-compact")]).toEqual([v2.field, 32]);
    });
  });

for (const direction of ["ltr", "rtl"])
  test(`${direction}: choosing moves no word and changes no width, and both libraries set the same words alike`, async () => {
    await lookPage(
      {},
      async (page) => {
        const words = (name: string) =>
          cell(page, name)
            .getByRole("radio")
            .evaluateAll((values) => {
              const start = values[0]!.parentElement!.getBoundingClientRect().left;
              return values.map((value) => {
                const range = document.createRange();
                range.selectNodeContents(value);
                const [text, box] = [range.getBoundingClientRect(), value.getBoundingClientRect()];
                return [text.left, text.width, box.left, box.width].map((each, at) => (at % 2 ? each : each - start));
              });
            });
        const seen = [];
        for (const library of libraries) {
          const before = await words(`${library}-words`);
          for (const label of ["Month", "Day", "Work week"]) {
            await option(page, `${library}-words`, label).click();
            await settled(page);
            expect(await option(page, `${library}-words`, label).getAttribute("aria-checked")).toBe("true");
            expect(await words(`${library}-words`), `${library}: ${label}`).toEqual(before);
          }
          seen.push(before);
        }
        expect(seen[0]!.flat().map((each) => Math.round(each * 10))).toEqual(seen[1]!.flat().map((each) => Math.round(each * 10)));
      },
      `dir="${direction}"`,
    );
  });

test("hover and press tint a value that is not chosen, the keyboard's focus is a 2 px blue ring, disabled is dimmed", async () => {
  await lookPage({}, async (page) => {
    const paint = (name: string, label: string) =>
      option(page, name, label).evaluate((value) => {
        const css = getComputedStyle(value);
        return {
          background: css.backgroundColor,
          ring: `${css.outlineStyle} ${css.outlineWidth} ${css.outlineColor}`,
          shadow: css.boxShadow,
        };
      });
    for (const library of libraries) {
      const name = `${library}-words`;
      const chosen = await paint(name, "Work week");
      await hoverInPlace(option(page, name, "Work week"));
      await settled(page);
      expect(await paint(name, "Work week"), `${library}: the chosen value keeps its look`).toEqual(chosen);
      await hoverInPlace(option(page, name, "Day"));
      await settled(page);
      expect((await paint(name, "Day")).background).toBe("rgba(27, 30, 36, 0.035)");
      await page.mouse.down();
      await settled(page);
      expect((await paint(name, "Day")).background).toBe("rgba(27, 30, 36, 0.07)");
      // away before the release, so nothing is chosen
      await page.mouse.move(1400, 880);
      await page.mouse.up();
      await option(page, name, "Work week").evaluate((value: HTMLElement) => value.focus());
      await page.keyboard.press("ArrowRight");
      await settled(page);
      const focused = await paint(name, "Month");
      expect(focused.ring, library).toBe("solid 2px rgb(37, 99, 235)");
      // the ring stands beside the chosen look and replaces no part of it
      expect(focused.shadow).toBe(approved.light.shadow);
      expect((await look(page, `${library}-disabled`)).track.opacity).toBe("0.5");
      expect(await option(page, `${library}-disabled`, "Work week").evaluate((value) => getComputedStyle(value).opacity)).toBe("1");
    }
    const opacity = (label: string) => option(page, "v1-one-disabled", label).evaluate((value) => getComputedStyle(value).opacity);
    expect([await opacity("Day"), await opacity("Month")]).toEqual(["1", "0.45"]);
  });
});

for (const reducedMotion of ["no-preference", "reduce"] as const)
  test(`the change takes 150 ms, and none with reduced motion (${reducedMotion})`, async () => {
    await lookPage({ reducedMotion }, async (page) => {
      for (const library of libraries) {
        const css = await option(page, `${library}-words`, "Day").evaluate((value) => {
          const { transitionDuration, transitionProperty } = getComputedStyle(value);
          return { longest: Math.max(...transitionDuration.split(",").map(Number.parseFloat)), transitionProperty };
        });
        if (reducedMotion === "reduce") expect(css.longest, library).toBeLessThan(0.002);
        else expect(css, library).toEqual({ longest: 0.15, transitionProperty: "background-color, box-shadow, color" });
      }
    });
  });

for (const width of [1440, 390])
  test(`${width} px: only a word that is cut ends with "…" and says itself in full in a tooltip`, async () => {
    await lookPage({ viewport: { width, height: 900 } }, async (page) => {
      for (const [library, tip] of [
        ["v1", ".k2b-tooltip:popover-open"],
        ["v2", ".k2-tip:not([hidden])"],
      ] as const) {
        const name = `${library}-long`;
        const found = await cell(page, name).evaluate((place) => ({
          over: place.querySelector('[role="radiogroup"]')!.getBoundingClientRect().right - place.getBoundingClientRect().right,
          cut: [...place.querySelectorAll('[role="radio"] > span')].map((label) => ({
            cut: label.scrollWidth > label.clientWidth + 1,
            ends: getComputedStyle(label).textOverflow,
          })),
        }));
        expect(found.over, library).toBeLessThanOrEqual(0);
        expect(found.cut, library).toEqual([
          { cut: false, ends: "ellipsis" },
          { cut: true, ends: "ellipsis" },
        ]);
        await hoverInPlace(option(page, name, "Everything from all departments"));
        await page.locator(tip).waitFor();
        expect(await page.locator(tip).textContent()).toBe("Everything from all departments");
        await page.mouse.move(width - 5, 890);
        await page.locator(tip).waitFor({ state: "hidden" });
        await hoverInPlace(option(page, name, "Mine"));
        // longer than either library waits before it shows a tip
        await page.waitForTimeout(900);
        expect(await page.locator(tip).count(), library).toBe(0);
        await page.mouse.move(width - 5, 890);
      }
    });
  });

for (const width of [1440, 390])
  test(`${width} px: a finger gets 44 × 44 px on every value, also on a compact control, on symbols and where the place cuts`, async () => {
    await lookPage({ viewport: { width, height: 900 }, hasTouch: true }, async (page) => {
      const names = libraries.flatMap((library) => ["words", "compact", "long", "cut", "cut-compact"].map((name) => `${library}-${name}`));
      for (const name of [...names, "v2-icons", "v2-accent"]) {
        const control = cell(page, name);
        expect(await missedByFinger(control.getByRole("radio")), name).toEqual([]);
        const track = await control.getByRole("radiogroup").evaluate((group) => group.getBoundingClientRect().height);
        expect(track, name).toBe(44);
      }
      // the choice of views in a head is drawn as the same control, with pressed buttons
      expect(await missedByFinger(cell(page, "v2-tools").getByRole("button"))).toEqual([]);
    });
  });

for (const [place, options] of [
  ["390 px with touch", { viewport: { width: 390, height: 844 }, hasTouch: true }],
  ["1440 px with a mouse", { viewport: { width: 1440, height: 900 } }],
] as const)
  test(`${place}: a row of choices in a menu, the choice of views in a head and every control have the one look`, async () => {
    await lookPage(options, async (page) => {
      const names = libraries.flatMap((library) => ["words", "compact", "long", "cut", "cut-compact"].map((name) => `${library}-${name}`));
      for (const name of [...names, "v2-icons", "v2-accent"]) expect(await offLook(cell(page, name).getByRole("radio")), name).toEqual([]);
      expect(await offLook(cell(page, "v2-tools").getByRole("button"))).toEqual([]);
      await cell(page, "v1-menu").getByRole("button").click();
      const choices = page.getByRole("menuitemradio").filter({ visible: true });
      await choices.nth(1).waitFor();
      // a phone opens the menu as a sheet
      const sheet = page.locator(".k2b-gesture-menu__sheet-menu").filter({ visible: true });
      expect(await sheet.count()).toBe("hasTouch" in options ? 1 : 0);
      await page.mouse.move(options.viewport.width - 2, 2);
      await settled(page);
      expect(await offLook(choices)).toEqual([]);
    });
  });

// WebKit has no forced colours
test.skipIf(browserName === "webkit")("forced colours keep the track and show the chosen value in the system's selection", async () => {
  await lookPage({ forcedColors: "active" }, async (page) => {
    const highlight = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.cssText = "forced-color-adjust:none;background:Highlight";
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    for (const library of libraries) {
      const { chosen, quiet } = await look(page, `${library}-words`);
      expect(chosen.background, library).toBe(highlight);
      expect(quiet.background, library).not.toBe(highlight);
      const edge = await cell(page, `${library}-words`)
        .getByRole("radiogroup")
        .evaluate((track) => getComputedStyle(track).outlineStyle);
      expect(edge, library).toBe("solid");
    }
  });
});
