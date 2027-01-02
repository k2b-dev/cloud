import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-color-wheel.client";
import type { ColorGradient } from ".";

// The picker of a `ColorInput` (test/v2-color-wheel.client.tsx): the wheel, the codes, the opacity and the gradient. What an
// application hears counts: each step at once, and one save for one change of a person.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "body { margin: 0; height: 100vh; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-color-wheel.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Setup = { width?: number; dark?: boolean; lang?: "en" | "de"; before?: () => void };
const withPage = async ({ width = 1440, dark, lang = "en", before }: Setup, run: (page: Page) => Promise<void>) => {
  const phone = width < 1024;
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    isMobile: phone,
    hasTouch: phone,
    reducedMotion: "reduce",
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    await page.setContent(
      `<!doctype html><html lang="${lang}" class="${dark ? "dark" : ""}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    if (dark) await page.evaluate(() => history.replaceState(null, "", "#theme=dark"));
    await page.evaluate(before ?? (() => Reflect.deleteProperty(window, "EyeDropper")));
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const field = (page: Page, name: string) =>
  page.locator(".k2-field", { has: page.locator(".k2-field-name", { hasText: new RegExp(`^${name}$`) }) });
const panel = (page: Page) => page.locator(".k2-color-pick");
const press = (page: Page, target: Locator) => ((page.viewportSize()?.width ?? 0) < 1024 ? target.tap() : target.click());
const open = async (page: Page, target: Locator) => {
  await press(page, target);
  await panel(page).waitFor();
  await settled(page);
};
const openPlain = (page: Page) => open(page, field(page, "Plain").getByRole("button", { name: "Pick a colour" }));
const openFill = (page: Page) => open(page, field(page, "Fill").getByRole("button", { name: "Custom colour" }));
const openRow = (page: Page) => open(page, field(page, "Row").getByRole("button", { name: "Custom colour" }));
const heard = (page: Page) => page.evaluate(() => window.__k2Heard?.splice(0) ?? []);
const saves = (all: string[]) => all.filter((what) => what.includes(" save "));
const slider = (page: Page, name: string) => panel(page).getByRole("slider", { name, exact: true });
const text = (page: Page, name: string) => panel(page).getByRole("textbox", { name, exact: true });
const give = (page: Page, name: string, value: string, gradient?: ColorGradient) =>
  page.evaluate(([to, next, second]) => window.__k2Set?.(to, next, second), [name, value, gradient] as const);
/** A place on the wheel: degrees with the clock from the right, and the share of its radius. */
const onWheel = async (page: Page, degrees: number, far: number) => {
  const box = await page.locator(".k2-color-wheel").boundingBox();
  if (!box) throw new Error("no wheel");
  const angle = (degrees * Math.PI) / 180;
  const radius = box.width / 2;
  return [box.x + radius + Math.cos(angle) * radius * far, box.y + radius + Math.sin(angle) * radius * far] as const;
};
const drag = async (page: Page, places: readonly (readonly [number, number])[], lift = true) => {
  const [first, ...rest] = places;
  await page.mouse.move(...first!);
  await page.mouse.down();
  // the steps of a drag arrive with the next frame, so a slow machine draws fewer of them: each place waits for its own
  await settled(page);
  for (const place of rest) {
    await page.mouse.move(...place, { steps: 4 });
    await settled(page);
  }
  if (lift) await page.mouse.up();
  await settled(page);
};

test("looking at a colour changes nothing: opening, a press on a handle, switching the numbers, closing", async () => {
  await withPage({}, async (page) => {
    await openPlain(page);
    for (const name of ["Hue", "Saturation and brightness"]) {
      await slider(page, name).click();
      expect(await slider(page, name).evaluate((handle) => handle === document.activeElement)).toBe(true);
    }
    for (const space of ["RGB", "HSL"]) await panel(page).getByRole("button", { name: space }).click();
    for (const name of ["Red", "Green", "Blue", "Colour code"]) {
      await text(page, name).focus();
      await page.keyboard.press("Enter");
    }
    await page.keyboard.press("Escape");
    await panel(page).waitFor({ state: "detached" });
    expect(await heard(page)).toEqual([]);
  });
});

for (const width of [1440, 390])
  test(`${width}: the handle under the pointer is the one that moves, and a click beside its middle changes nothing`, async () => {
    await withPage({ width }, async (page) => {
      await openPlain(page);
      const middleOf = async (name: string) => {
        await settled(page);
        const box = (await slider(page, name).boundingBox())!;
        return [box.x + box.width / 2, box.y + box.height / 2] as const;
      };
      // in the corners of the triangle its handle lies over the ring
      for (const colour of ["#ffffff", "#000000", "#ff0000", "#f8fff8", "#030302"]) {
        await give(page, "plain", colour);
        const [x, y] = await middleOf("Saturation and brightness");
        const [midX, midY] = await onWheel(page, 0, 0);
        const far = Math.hypot(x - midX, y - midY);
        const out = (by: number) => [x + ((x - midX) / far) * by, y + ((y - midY) / far) * by] as const;
        for (const by of [2, 8]) {
          await page.mouse.click(...out(by));
          await settled(page);
          expect([colour, by, await heard(page)]).toEqual([colour, by, []]);
        }
        const hue = await slider(page, "Hue").getAttribute("aria-valuenow");
        await drag(page, [out(8), out(-30)]);
        expect([colour, saves(await heard(page)).length]).toEqual([colour, 1]);
        expect([colour, await slider(page, "Hue").getAttribute("aria-valuenow")]).toEqual([colour, hue]);
      }
      await page.keyboard.press("Escape");
      await panel(page).waitFor({ state: "detached" });
      // every other handle, pressed beside its middle on each side
      await openFill(page);
      for (const name of ["Hue", "Saturation and brightness", "Opacity"]) {
        const [x, y] = await middleOf(name);
        for (const [across, down] of [
          [7, 0],
          [-7, 0],
          [0, 7],
          [0, -7],
        ] as const)
          await page.mouse.click(x + across, y + down);
        await settled(page);
        expect([name, await heard(page)]).toEqual([name, []]);
      }
      // the hand of the dial points to 130 degrees
      const [x, y] = await middleOf("Direction");
      for (const degrees of [122, 130, 138])
        await page.mouse.click(x + Math.sin((degrees * Math.PI) / 180) * 14, y - Math.cos((degrees * Math.PI) / 180) * 14);
      await settled(page);
      expect(await heard(page)).toEqual([]);
    });
  });

test("a drag shows every step and is saved once, a press on the wheel too", async () => {
  await withPage({}, async (page) => {
    await openPlain(page);
    await drag(page, [await onWheel(page, 0, 0.93), await onWheel(page, 60, 0.93), await onWheel(page, 120, 0.93)]);
    let all = await heard(page);
    expect(all.length).toBeGreaterThan(3);
    expect(saves(all)).toHaveLength(1);
    expect(all.at(-1)).toBe(all.at(-2)!.replace("change", "save"));
    expect(await slider(page, "Hue").getAttribute("aria-valuenow")).toBe("120");
    // into the triangle and far out of it: the handle stays at its edge
    await drag(page, [await onWheel(page, 120, 0.1), await onWheel(page, 120, 0.4), await onWheel(page, 120, 1.6)]);
    all = await heard(page);
    expect(saves(all)).toEqual(["plain save #00ff00"]);
    // a press on a place of the ring: one change, one save
    await page.mouse.click(...(await onWheel(page, 240, 0.93)));
    await settled(page);
    expect(await heard(page)).toEqual(["plain change #0000ff", "plain save #0000ff"]);
    expect(await text(page, "Colour code").inputValue()).toBe("#0000ff");
  });
});

test("Escape takes a drag back and the picker stays open; the next Escape closes it", async () => {
  await withPage({}, async (page) => {
    await openPlain(page);
    await drag(page, [await onWheel(page, 0, 0.93), await onWheel(page, 90, 0.93)], false);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await settled(page);
    const all = await heard(page);
    expect(saves(all)).toEqual([]);
    expect(all.at(-1)).toBe("plain change #1d4ed8");
    expect(await panel(page).count()).toBe(1);
    await page.keyboard.press("Escape");
    await panel(page).waitFor({ state: "detached" });
    expect(await heard(page)).toEqual([]);
  });
});

test("a drag that ends without a lifted button is saved once: the picker goes, the control is locked, the pointer is taken away", async () => {
  for (const [name, end] of [
    ["gone", (page: Page) => page.evaluate(() => window.__k2ShowPage?.(false))],
    ["locked", (page: Page) => page.evaluate(() => window.__k2Lock?.(true))],
    [
      "taken",
      (page: Page) =>
        page.evaluate(() => {
          const wheel = document.querySelector(".k2-color-wheel");
          // the pointer of a mouse has the id 1
          wheel?.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1, pointerType: "mouse", isPrimary: true, bubbles: true }));
        }),
    ],
  ] as const)
    await withPage({}, async (page) => {
      await openPlain(page);
      await drag(page, [await onWheel(page, 0, 0.93), await onWheel(page, 90, 0.93)], false);
      await end(page);
      await page.mouse.move(10, 10);
      await page.mouse.up();
      await settled(page);
      const all = await heard(page);
      expect([name, saves(all).length, all.at(-1)]).toEqual([name, 1, all.at(-2)!.replace("change", "save")]);
    });
});

test("a second finger leaves the drag of the first alone", async () => {
  await withPage({}, async (page) => {
    await openPlain(page);
    await drag(page, [await onWheel(page, 0, 0.93), await onWheel(page, 90, 0.93)], false);
    const place = await onWheel(page, 270, 0.93);
    await page.evaluate(([clientX, clientY]) => {
      const init = { pointerId: 7, pointerType: "touch", isPrimary: false, bubbles: true, cancelable: true, clientX, clientY };
      const wheel = document.querySelector(".k2-color-wheel");
      for (const type of ["pointerdown", "pointermove", "pointerup"]) wheel?.dispatchEvent(new PointerEvent(type, init));
    }, place);
    await settled(page);
    expect(await slider(page, "Hue").getAttribute("aria-valuenow")).toBe("90");
    await page.mouse.up();
    await settled(page);
    expect(saves(await heard(page))).toHaveLength(1);
  });
});

test("the arrows move every handle; a key that is held is one save, when it is let go", async () => {
  await withPage({}, async (page) => {
    await openFill(page);
    for (const name of ["Hue", "Saturation and brightness", "Opacity", "Direction"]) {
      await slider(page, name).focus();
      const key = name === "Opacity" ? "ArrowLeft" : "ArrowUp";
      for (let step = 0; step < 5; step++) await page.keyboard.down(key);
      expect([name, saves(await heard(page))]).toEqual([name, []]);
      await page.keyboard.up(key);
      expect([name, saves(await heard(page)).length]).toEqual([name, 1]);
    }
    // the focus that leaves ends it as well
    await slider(page, "Hue").focus();
    await page.keyboard.down("ArrowRight");
    await text(page, "Colour code").focus();
    expect(saves(await heard(page))).toHaveLength(1);
    await page.keyboard.up("ArrowRight");
    // and the numbers, where up and down step
    await text(page, "Opacity").focus();
    for (let step = 0; step < 3; step++) await page.keyboard.down("ArrowDown");
    await page.keyboard.up("ArrowDown");
    expect(await text(page, "Opacity").inputValue()).toBe("92");
    expect(saves(await heard(page))).toHaveLength(1);
  });
});

test("Escape takes a held key back and saves nothing; the picker stays open", async () => {
  await withPage({}, async (page) => {
    await openFill(page);
    for (const [name, key, back] of [
      ["Hue", "ArrowRight", "fill change #c2410c"],
      ["Saturation and brightness", "ArrowDown", "fill change #c2410c"],
      ["Opacity", "ArrowLeft", "fill change #c2410c"],
      ["Direction", "ArrowRight", "fill gradient #e0b100 130"],
    ] as const) {
      const handle = slider(page, name);
      const before = await handle.getAttribute("aria-valuetext");
      await handle.focus();
      for (let step = 0; step < 3; step++) await page.keyboard.down(key);
      await page.keyboard.press("Escape");
      await settled(page);
      const all = await heard(page);
      expect([name, all.length, all.at(-1), saves(all)]).toEqual([name, 4, back, []]);
      await page.keyboard.up(key);
      await settled(page);
      expect([name, await heard(page), await handle.getAttribute("aria-valuetext")]).toEqual([name, [], before]);
    }
    // a number that the arrows step is a held key too
    await text(page, "Opacity").focus();
    await page.keyboard.down("ArrowDown");
    await page.keyboard.press("Escape");
    await page.keyboard.up("ArrowDown");
    expect(await text(page, "Opacity").inputValue()).toBe("100");
    expect(saves(await heard(page))).toEqual([]);
    // with no key held, Escape closes the picker
    await page.keyboard.press("Escape");
    await panel(page).waitFor({ state: "detached" });
    expect(await heard(page)).toEqual([]);
  });
});

test("Escape gives the hue of a grey back after a held key", async () => {
  await withPage({}, async (page) => {
    await give(page, "plain", "#808080");
    await openPlain(page);
    const hue = slider(page, "Hue");
    await hue.focus();
    await page.keyboard.down("PageUp");
    await page.keyboard.press("Escape");
    await page.keyboard.up("PageUp");
    expect(await hue.getAttribute("aria-valuenow")).toBe("0");
    expect(await heard(page)).toEqual([]);
    expect(await panel(page).count()).toBe(1);
  });
});

test("a lock ends what somebody typed: every field shows the colour again", async () => {
  await withPage({}, async (page) => {
    const lock = async (to: boolean) => {
      await page.evaluate((locked) => window.__k2Lock?.(locked), to);
      await settled(page);
    };
    const lockSet = async (to: boolean) => {
      await page.evaluate((locked) => {
        const set = document.getElementById("set");
        if (set instanceof HTMLFieldSetElement) set.disabled = locked;
      }, to);
      await settled(page);
    };
    // the field on the page, locked by the application and by a fieldset around it
    for (const [name, change] of [
      ["Plain", lock],
      ["Set", lockSet],
    ] as const) {
      const code = field(page, name).getByRole("textbox");
      for (const typed of ["#aa5500", "#12"]) {
        await code.fill(typed);
        await change(true);
        await page.keyboard.press("Enter");
        await change(false);
        expect([name, typed, await code.inputValue()]).toEqual([name, typed, "#1d4ed8"]);
      }
    }
    // the code and the numbers in the picker
    await openFill(page);
    for (const name of ["Colour code", "Red", "Opacity", "Direction in degrees"]) {
      const input = text(page, name);
      const before = await input.inputValue();
      await input.fill("7");
      await lock(true);
      await lock(false);
      expect([name, await input.inputValue()]).toEqual([name, before]);
    }
    expect(await heard(page)).toEqual([]);
  });
});

test("the other ends of a held key: a press outside, a lock, a colour from elsewhere, the control that goes", async () => {
  for (const [name, end] of [
    ["outside", (page: Page) => page.mouse.click(1400, 880)],
    ["lock", (page: Page) => page.evaluate(() => window.__k2Lock?.(true))],
    ["elsewhere", (page: Page) => give(page, "plain", "#00ff00")],
    ["gone", (page: Page) => page.evaluate(() => window.__k2ShowPage?.(false))],
  ] as const)
    await withPage({}, async (page) => {
      await openPlain(page);
      await slider(page, "Hue").focus();
      await page.keyboard.down("ArrowRight");
      await end(page);
      await settled(page);
      await page.keyboard.up("ArrowRight");
      await settled(page);
      const all = await heard(page);
      // one save, of the colour that was told last
      expect([name, saves(all)]).toEqual([name, [all.at(-2)!.replace("change", "save")]]);
      expect([name, all.at(-1)]).toEqual([name, saves(all)[0]!]);
    });
});

test("the other ends of a typed code: a press outside, a colour from elsewhere, the control that goes", async () => {
  const taken = ["plain change #aa5500", "plain save #aa5500"];
  for (const [name, end] of [
    ["outside", (page: Page) => page.mouse.click(1400, 880)],
    [
      "elsewhere",
      async (page: Page) => {
        await give(page, "plain", "#00ff00");
        expect(await field(page, "Plain").getByRole("textbox").inputValue()).toBe("#aa5500");
        await page.keyboard.press("Enter");
      },
    ],
    ["gone", (page: Page) => page.evaluate(() => window.__k2ShowPage?.(false))],
  ] as const)
    await withPage({}, async (page) => {
      await field(page, "Plain").getByRole("textbox").fill("#aa5500");
      await end(page);
      await settled(page);
      // whether a field that is removed still hears that it lost the focus is the browser's choice
      expect(name === "gone" ? [[], taken] : [taken]).toContainEqual(await heard(page));
    });
});

test("a grey keeps the hue somebody chose, also after the picker was closed", async () => {
  await withPage({}, async (page) => {
    await give(page, "plain", "#808080");
    await openPlain(page);
    await slider(page, "Hue").focus();
    await page.keyboard.press("PageUp");
    await page.keyboard.press("PageUp");
    expect(await slider(page, "Hue").getAttribute("aria-valuenow")).toBe("72");
    // the code of a grey has no hue: there is nothing to save
    expect(await heard(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await panel(page).waitFor({ state: "detached" });
    await openPlain(page);
    expect(await slider(page, "Hue").getAttribute("aria-valuenow")).toBe("72");
    await slider(page, "Saturation and brightness").focus();
    await page.keyboard.press("End");
    expect(await slider(page, "Hue").getAttribute("aria-valuenow")).toBe("72");
    expect(await heard(page)).toEqual(["plain change #668000", "plain save #668000"]);
  });
});

test("RGB and HSL: a number typed is that number, and the other two stay", async () => {
  await withPage({}, async (page) => {
    await openPlain(page);
    const numbers = async (...names: string[]) => Promise.all(names.map((name) => text(page, name).inputValue()));
    expect(await numbers("Red", "Green", "Blue")).toEqual(["29", "78", "216"]);
    await text(page, "Green").fill("200");
    await page.keyboard.press("Enter");
    expect(await heard(page)).toEqual(["plain change #1dc8d8", "plain save #1dc8d8"]);
    // typing one number too many three times: each field leads to its reason, which takes the room of one
    const tops = () => panel(page).evaluate((picker) => Math.round(picker.getBoundingClientRect().height));
    await text(page, "Red").fill("256");
    await page.keyboard.press("Enter");
    await settled(page);
    const one = await tops();
    for (const name of ["Green", "Blue"]) {
      await text(page, name).fill("256");
      await page.keyboard.press("Enter");
    }
    await settled(page);
    expect(await tops()).toBe(one);
    for (const name of ["Red", "Green", "Blue"]) {
      const reason = await text(page, name).evaluate(
        (input) => document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent,
      );
      expect(reason).toBe(`${name} goes from 0 to 255.`);
    }
    for (const name of ["Red", "Green", "Blue"]) {
      await text(page, name).focus();
      await page.keyboard.press("Escape");
    }
    expect(await panel(page).getByRole("alert").count()).toBe(0);
    await panel(page).getByRole("button", { name: "RGB" }).click();
    expect(await panel(page).getByRole("button", { name: "HSL" }).count()).toBe(1);
    const [, saturation] = await numbers("Hue", "Saturation", "Lightness");
    // black and white do not lose the hue and the saturation on the way
    for (const lightness of ["0", "100", "50"]) {
      await text(page, "Lightness").fill(lightness);
      await page.keyboard.press("Enter");
      expect(await numbers("Hue", "Saturation", "Lightness")).toEqual(["185", saturation!, lightness]);
    }
    await heard(page);
    // a number out of its range stays with its reason, and the colour stays too
    await text(page, "Saturation").fill("101");
    await page.keyboard.press("Enter");
    expect(await panel(page).getByRole("alert").innerText()).toBe("Saturation goes from 0 to 100.");
    expect(await text(page, "Saturation").inputValue()).toBe("101");
    expect(await text(page, "Saturation").getAttribute("aria-invalid")).toBe("true");
    expect(await heard(page)).toEqual([]);
    await text(page, "Saturation").fill("10");
    expect(await panel(page).getByRole("alert").count()).toBe(0);
  });
});

/** What somebody types, what it becomes, and whether that is saved: as ever, a colour that loses its opacity is not. */
const codes: [typed: string, value: string | undefined, unsaved?: true][] = [
  ["#0F766E", "#0f766e"],
  ["0f766e", "#0f766e"],
  [" # 0f 76 6e ", "#0f766e"],
  ["#abc", "#aabbcc"],
  ["teal", "#008080"],
  ["rgb(15 118 110)", "#0f766e"],
  ["#0f766eff", "#0f766e"],
  ["#0f766e80", "#0f766e", true],
  ["transparent", "#000000", true],
  ["#12345", undefined],
  ["blueish", undefined],
  ["the colour is #0f766e, please", undefined],
];
for (const place of ["beside the swatch", "in the picker"])
  test(`a code ${place}: any way to write a colour is taken, other text stays with its reason`, async () => {
    await withPage({}, async (page) => {
      const inPicker = place === "in the picker";
      if (inPicker) await openPlain(page);
      const code = inPicker ? text(page, "Colour code") : field(page, "Plain").getByRole("textbox", { name: "Colour code" });
      const reason = (inPicker ? panel(page) : field(page, "Plain")).locator(".k2-field-message[data-error]");
      for (const [typed, value, unsaved] of codes) {
        await give(page, "plain", "#1d4ed8");
        await code.fill(typed);
        await page.keyboard.press("Enter");
        await settled(page);
        expect([typed, await heard(page)]).toEqual([
          typed,
          value ? [`plain change ${value}`, ...(unsaved ? [] : [`plain save ${value}`])] : [],
        ]);
        expect([typed, await code.inputValue()]).toEqual([typed, value ?? typed]);
        expect([typed, await code.getAttribute("aria-invalid")]).toEqual([typed, value ? null : "true"]);
        if (!value) {
          expect(await reason.innerText()).toBe("This is no colour code. Example: #2563eb");
          const described = await code.getAttribute("aria-describedby");
          expect(described?.split(" ")).toContain((await reason.getAttribute("id"))!);
          // Escape gives the last colour back, and only then belongs to the picker around the field
          await page.keyboard.press("Escape");
          expect(await code.inputValue()).toBe("#1d4ed8");
          expect(await code.getAttribute("aria-invalid")).toBeNull();
        }
      }
      // the colour it already has, written another way, is no change; one the page holds in capitals becomes the picker's
      for (const [has, types, hears] of [
        ["#1d4ed8", "#1D4ED8", []],
        ["#1D4ED8", "#1d4ed8", ["plain change #1d4ed8", "plain save #1d4ed8"]],
      ] as const) {
        await give(page, "plain", has);
        await code.fill(types);
        await page.keyboard.press("Enter");
        await settled(page);
        expect(await code.inputValue()).toBe("#1d4ed8");
        expect(await heard(page)).toEqual([...hears]);
      }
    });
  });

test("a colour from elsewhere: it shows at once, but waits for the end of a drag and of a field somebody types in", async () => {
  await withPage({}, async (page) => {
    await openPlain(page);
    const hue = () => slider(page, "Hue").getAttribute("aria-valuenow");
    await give(page, "plain", "#ff0000");
    expect(await hue()).toBe("0");
    const code = text(page, "Colour code");
    expect(await code.inputValue()).toBe("#ff0000");
    await code.focus();
    await code.fill("#00f");
    await give(page, "plain", "#00ff00");
    expect([await code.inputValue(), await hue()]).toEqual(["#00f", "0"]);
    await page.keyboard.press("Enter");
    const all = await heard(page);
    expect([all.at(-2), saves(all)]).toEqual(["plain change #0000ff", ["plain save #0000ff"]]);
    // left without a colour, the field shows what came meanwhile
    await code.fill("#f0");
    await give(page, "plain", "#00ff00");
    await page.keyboard.press("Escape");
    expect([await code.inputValue(), await hue(), await heard(page)]).toEqual(["#00ff00", "120", []]);
    await settled(page);
    await drag(page, [await onWheel(page, 300, 0.93), await onWheel(page, 30, 0.93)], false);
    const dragged = await hue();
    await give(page, "plain", "#ff0000");
    expect(await hue()).toBe(dragged);
    // taken back, the drag returns to the colour it began with
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(await code.inputValue()).toBe("#00ff00");
    const back = await heard(page);
    expect([back.at(-1), saves(back)]).toEqual(["plain change #00ff00", []]);
  });
});

test("a field somebody types in lets the colour go again when the control is locked or its form reset", async () => {
  await withPage({}, async (page) => {
    const ground = (name: string) =>
      field(page, name)
        .locator(".k2-color-fill")
        .evaluate((fill) => (fill instanceof HTMLElement ? fill.style.getPropertyValue("--k2-color-ground") : ""));
    await field(page, "Plain").getByRole("textbox").fill("#00f");
    await page.evaluate(() => window.__k2Lock?.(true));
    await give(page, "plain", "#00ff00");
    await settled(page);
    expect(await ground("Plain")).toContain("#00ff00");
    expect(await field(page, "Plain").getByRole("textbox").inputValue()).toBe("#00ff00");
    const own = field(page, "Own").getByRole("textbox");
    await own.fill("#aa5500");
    await own.blur();
    await own.fill("#12");
    await page.evaluate(() => document.querySelector<HTMLFormElement>("#form")?.reset());
    await settled(page);
    expect(await ground("Own")).toContain("#0f766e");
    expect(await own.inputValue()).toBe("#0f766e");
  });
});

test("an application that passes each colour back late: two quick changes are saved, each with its own colour", async () => {
  await withPage({}, async (page) => {
    const late = (on: boolean) => page.evaluate((to) => window.__k2ColourLate?.(to), on);
    const answer = (count = 1000) => page.evaluate((to) => window.__k2ColourAnswer?.(to), count);
    const shown = () =>
      page.locator(".k2-color-pick").evaluate((picker) => getComputedStyle(picker).getPropertyValue("--k2-color-now").trim());
    const inTriangle = () => onWheel(page, 200, 0.3);
    const onRing = (degrees: number) => onWheel(page, degrees, 0.93);
    const code = text(page, "Colour code");
    /** What was told and saved last are one colour, and the value and the picker end with it. */
    const agree = async (name: string) => {
      await answer();
      await settled(page);
      const all = await heard(page);
      const told = all.filter((what) => what.startsWith(`${name} change `)).at(-1);
      expect([all, saves(all).at(-1)]).toEqual([all, told?.replace("change", "save")]);
      expect([all, `${name} change ${await shown()}`]).toEqual([all, told!]);
      return all;
    };
    await openPlain(page);
    const first: Record<string, () => Promise<void>> = {
      "a press in the triangle": async () => page.mouse.click(...(await inTriangle())),
      "a key": () => slider(page, "Hue").press("ArrowRight"),
      "a typed code": async () => {
        await code.fill("#aa5500");
        await code.press("Enter");
      },
    };
    const second: Record<string, () => Promise<() => Promise<void>>> = {
      "a press on the ring": async () => {
        await page.mouse.move(...(await onRing(80)));
        await page.mouse.down();
        return () => page.mouse.up();
      },
      "a drag on the ring": async () => {
        await drag(page, [await onRing(80), await onRing(140)], false);
        return () => page.mouse.up();
      },
      "a key that is held": async () => {
        await slider(page, "Saturation and brightness").focus();
        await page.keyboard.down("ArrowDown");
        return () => page.keyboard.up("ArrowDown");
      },
    };
    for (const [one, begin] of Object.entries(first))
      for (const [two, hold] of Object.entries(second)) {
        await late(false);
        await give(page, "plain", "#1d4ed8");
        await settled(page);
        await heard(page);
        await late(true);
        await begin();
        const release = await hold();
        // the answer to the first change comes in the middle of the second one
        await answer(1);
        await settled(page);
        await release();
        await settled(page);
        expect([one, two, saves(await agree("plain")).length]).toEqual([one, two, 2]);
      }
  });
});

test("an application that keeps its own colour: what shows is what a turn and a swap save and Escape returns to", async () => {
  await withPage({}, async (page) => {
    const own = "#2563eb";
    await give(page, "fill", own, { to: "#e0b100", angle: 130 });
    await page.evaluate(() => window.__k2ColourLate?.(true));
    await openFill(page);
    const code = text(page, "Colour code");
    /** Asks for a colour the application does not take, and then does something else right away. */
    const after = async (act: () => Promise<void>) => {
      await code.fill("#00aa0080");
      await page.keyboard.press("Enter");
      expect(await heard(page)).toEqual(["fill change #00aa0080", "fill save #00aa0080"]);
      await settled(page);
      expect([await code.inputValue(), await text(page, "Opacity").inputValue()]).toEqual([own, "100"]);
      await act();
      await settled(page);
      expect(await code.inputValue()).toBe(own);
      return heard(page);
    };
    const turned = await after(() => slider(page, "Direction").press("ArrowRight"));
    expect(turned).toEqual(["fill gradient #e0b100 131", `fill save ${own}`]);
    const swapped = await after(() => panel(page).getByRole("button", { name: "Swap" }).click());
    expect(swapped).toEqual(["fill change #e0b100", `fill gradient ${own} 130`, "fill save #e0b100"]);
    const escaped = await after(async () => {
      await drag(page, [await onWheel(page, 80, 0.93), await onWheel(page, 140, 0.93)], false);
      await page.keyboard.press("Escape");
      await page.mouse.up();
    });
    expect([escaped.at(-1), saves(escaped)]).toEqual([`fill change ${own}`, []]);
  });
});

test("an application that keeps its own colour: each press and each code is told and saved, and the form sends the value", async () => {
  await withPage({}, async (page) => {
    await page.evaluate(() => window.__k2ColourLate?.(true));
    for (const [name, label, value, at, other] of [
      ["plain", "Plain", "#1d4ed8", undefined, ""],
      ["cut", "Cut", "#047857", 0, "#111827"],
      ["row", "Row", "", 2, "#dc2626"],
    ] as const) {
      const sent = () => page.locator(`input[name="${name}"]`).evaluate((input) => (input instanceof HTMLInputElement ? input.value : ""));
      if (at !== undefined) {
        const options = field(page, label).getByRole("option");
        // the same swatch again right after the first press
        for (const _ of [1, 2]) {
          await options.nth(at).click();
          expect([name, await heard(page), await sent()]).toEqual([name, [`${name} change ${other}`, `${name} save ${other}`], value]);
        }
        // the one the application holds is no change
        await give(page, name, other);
        await options.nth(at).click();
        expect([name, await heard(page)]).toEqual([name, []]);
        await give(page, name, value);
      }
      await open(page, field(page, label).getByRole("button", { name: label === "Plain" ? "Pick a colour" : "Custom colour" }));
      for (const _ of [1, 2]) {
        await text(page, "Colour code").fill("#00aa00");
        await page.keyboard.press("Enter");
        expect([name, await heard(page), await sent()]).toEqual([name, [`${name} change #00aa00`, `${name} save #00aa00`], value]);
      }
      await page.keyboard.press("Escape");
      await panel(page).waitFor({ state: "detached" });
    }
  });
});

test("an application that is late, and a colour from elsewhere during a press: the colour told last is saved and stays", async () => {
  await withPage({}, async (page) => {
    await openFill(page);
    const press = async (x: number, y: number) => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      return () => page.mouse.up();
    };
    const pressBar = async (part: string, down: number) => {
      const box = (await page.locator(part).boundingBox())!;
      return press(box.x + box.width / 2 + 9, box.y + box.height / 2 + down);
    };
    const ways: Record<string, () => Promise<() => Promise<void>>> = {
      Hue: async () => press(...(await onWheel(page, 80, 0.93))),
      "Saturation and brightness": async () => press(...(await onWheel(page, 200, 0.3))),
      Opacity: () => pressBar(".k2-color-alpha", 0),
      Direction: () => pressBar(".k2-color-dial", 9),
      "a key that is held": async () => {
        await slider(page, "Hue").focus();
        await page.keyboard.down("ArrowRight");
        return () => page.keyboard.up("ArrowRight");
      },
    };
    for (const [name, begin] of Object.entries(ways))
      for (const first of [true, false]) {
        await page.evaluate(() => window.__k2ColourLate?.(false));
        await give(page, "fill", "#c2410c", { to: "#e0b100", angle: 10 });
        await settled(page);
        await page.evaluate(() => window.__k2ColourLate?.(true));
        await heard(page);
        const release = await begin();
        await settled(page);
        await give(page, "fill", "#00bb00", { to: "#e0b100", angle: 20 });
        // the answer to the press comes before it ends, or after that
        if (first) await page.evaluate(() => window.__k2ColourAnswer?.(9));
        await settled(page);
        await release();
        await page.evaluate(() => window.__k2ColourAnswer?.(9));
        await settled(page);
        const all = await heard(page);
        const told = all.filter((what) => what.startsWith("fill change ")).at(-1);
        const shown = await page
          .locator(".k2-color-pick")
          .evaluate((picker) => getComputedStyle(picker).getPropertyValue("--k2-color-now").trim());
        expect([name, first, told, saves(all)]).toEqual([name, first, `fill change ${shown}`, [`fill save ${shown}`]]);
        expect([name, shown === "#00bb00"]).toEqual([name, false]);
      }
  });
});

test("without one of the new options the keys give the colours they always gave", async () => {
  await withPage({}, async (page) => {
    await openPlain(page);
    for (const [colour, name, key, value] of [
      ["#1d4ed8", "Saturation and brightness", "ArrowLeft", "#1e4fd9"],
      ["#1d4ed8", "Saturation and brightness", "ArrowDown", "#1c4dd6"],
      ["#000000", "Saturation and brightness", "ArrowUp", "#030303"],
      ["#ff0000", "Hue", "ArrowRight", "#ff0400"],
      // the hue is a circle: before its first step comes the last one
      ["#ff0000", "Hue", "ArrowLeft", "#ff0004"],
    ] as const) {
      // black and grey after a colour: they take nothing over from it
      await give(page, "plain", "#1d4ed9");
      await give(page, "plain", colour);
      await slider(page, name).focus();
      await page.keyboard.press(key);
      expect([colour, key, await heard(page)]).toEqual([colour, key, [`plain change ${value}`, `plain save ${value}`]]);
    }
  });
});

test("a swatch with an opacity the picker does not have: its colour without it, and no second change", async () => {
  await withPage({}, async (page) => {
    const swatch = field(page, "Cut").getByRole("option").nth(1);
    for (const expected of [["cut change #7c3aed"], [], []]) {
      await swatch.click();
      await settled(page);
      expect(await heard(page)).toEqual(expected);
    }
    // the code in the picker of the row
    await open(page, field(page, "Cut").getByRole("button", { name: "Custom colour" }));
    for (const expected of [["cut change #00ff77"], []]) {
      await text(page, "Colour code").fill("#0f76");
      await page.keyboard.press("Enter");
      await settled(page);
      expect(await heard(page)).toEqual(expected);
    }
  });
});

test("a code without a field around it: a wrong one stays, and the browser says why", async () => {
  await withPage({}, async (page) => {
    await page.evaluate(() => {
      const report = HTMLInputElement.prototype.reportValidity;
      HTMLInputElement.prototype.reportValidity = function () {
        window.__k2Heard?.push(this.validationMessage);
        return report.call(this);
      };
    });
    const code = page.getByRole("group", { name: "Alone" }).getByRole("textbox", { name: "Colour code" });
    await code.fill("nope");
    await code.press("Enter");
    expect(await code.inputValue()).toBe("nope");
    expect(await code.getAttribute("aria-invalid")).toBe("true");
    expect(await heard(page)).toEqual(["This is no colour code. Example: #2563eb"]);
    // once more at the next Enter, and no more with a colour; in a field the field says it
    await code.press("Enter");
    expect(await heard(page)).toHaveLength(1);
    await code.fill("teal");
    await code.press("Enter");
    expect(await code.inputValue()).toBe("#008080");
    await field(page, "Plain").getByRole("textbox").fill("nope");
    await page.keyboard.press("Enter");
    expect(await heard(page)).toEqual([]);
  });
});

test("without a colour the wheel starts at blue, its first press changes something, and the fields are empty", async () => {
  await withPage({}, async (page) => {
    await openRow(page);
    expect(await text(page, "Colour code").inputValue()).toBe("");
    expect(await text(page, "Red").inputValue()).toBe("");
    expect(await slider(page, "Hue").getAttribute("aria-valuetext")).toBe("221 degrees, sky blue");
    // even where the handle stands: the blue it shows becomes the colour
    await slider(page, "Saturation and brightness").click();
    expect(await heard(page)).toEqual(["row change #2563eb", "row save #2563eb"]);
    expect(await text(page, "Colour code").inputValue()).toBe("#2563eb");
    expect(await field(page, "Row").getByRole("option", { selected: true }).getAttribute("aria-label")).toBe("Blue");
    await settled(page);
    await page.mouse.click(...(await onWheel(page, 300, 0.93)));
    await settled(page);
    expect(saves(await heard(page))).toHaveLength(1);
    await page.keyboard.press("Escape");
    // an own colour stands on the palette button, and a swatch takes its place
    const button = field(page, "Row").getByRole("button", { name: "Custom colour" });
    expect(await button.getAttribute("data-own")).toBe("");
    await field(page, "Row").getByRole("option", { name: "Ink" }).click();
    expect(await button.getAttribute("data-own")).toBeNull();
    expect(await button.getAttribute("aria-description")).toBe("Colour #111827");
    expect(await heard(page)).toEqual(["row change #111827", "row save #111827"]);
  });
});

test("the opacity stands in the value below 100 %, and a code typed without one keeps it", async () => {
  await withPage({}, async (page) => {
    await open(page, page.getByRole("button", { name: "Line of the box" }));
    expect(await slider(page, "Opacity").getAttribute("aria-valuetext")).toBe("50 %");
    await text(page, "Colour code").fill("#dc2626");
    await page.keyboard.press("Enter");
    expect(await heard(page)).toEqual(["line change #dc262680", "line save #dc262680"]);
    // the same percent is no change, although 0x7f and 0x80 both read 50
    // an opacity in the code is taken, 100 % too, also for the colour that is there already
    for (const [typed, value] of [
      ["#00ff00ff", "#00ff00"],
      ["#00ff0040", "#00ff0040"],
      ["rgb(0 255 0 / 1)", "#00ff00"],
      ["rgba(1, 2, 3, 0.5)", "#01020380"],
      ["#010203ff", "#010203"],
    ] as const) {
      await text(page, "Colour code").fill(typed);
      await page.keyboard.press("Enter");
      expect([typed, await heard(page)]).toEqual([typed, [`line change ${value}`, `line save ${value}`]]);
    }
    await give(page, "line", "#dc26267f");
    await text(page, "Opacity").fill("50 %");
    await page.keyboard.press("Enter");
    expect(await heard(page)).toEqual([]);
    await panel(page).getByRole("option", { name: "Ink" }).click();
    expect(await heard(page)).toEqual(["line change #1118277f", "line save #1118277f"]);
    for (const [key, value] of [
      ["Home", "#11182700"],
      ["End", "#111827"],
    ] as const) {
      await slider(page, "Opacity").focus();
      await page.keyboard.press(key);
      expect(await heard(page)).toEqual([`line change ${value}`, `line save ${value}`]);
    }
    await settled(page);
    const track = (await page.locator(".k2-color-alpha").boundingBox())!;
    const middle = track.y + track.height / 2;
    await drag(page, [
      [track.x + track.width - 2, middle],
      [track.x + track.width / 2, middle],
      [track.x - 60, middle],
    ]);
    const all = await heard(page);
    expect(saves(all)).toEqual(["line save #11182700"]);
    // no colour is the first of the swatches in the picker
    await panel(page).getByRole("option", { name: "No colour" }).click();
    expect(await heard(page)).toEqual(["line change ", "line save "]);
  });
});

test("a gradient: each of its colours, its direction and the swap are one save each", async () => {
  await withPage({}, async (page) => {
    await openFill(page);
    const first = panel(page).getByRole("radio", { name: "First colour" });
    const second = panel(page).getByRole("radio", { name: "Second colour" });
    expect(await first.getAttribute("aria-checked")).toBe("true");
    await second.click();
    expect(await text(page, "Colour code").inputValue()).toBe("#e0b100");
    await text(page, "Colour code").fill("#1e3a8a");
    await page.keyboard.press("Enter");
    // `value` is the first colour, and stays it
    expect(await heard(page)).toEqual(["fill gradient #1e3a8a 130", "fill save #c2410c"]);
    await panel(page).getByRole("button", { name: "Swap colours" }).click();
    expect(await heard(page)).toEqual(["fill change #1e3a8a", "fill gradient #c2410c 130", "fill save #1e3a8a"]);
    // the dial: a drag rests at the eighths, a key and the field reach each degree
    const dial = slider(page, "Direction");
    await settled(page);
    const box = (await dial.boundingBox())!;
    const at = (degrees: number) => {
      const angle = ((degrees - 90) * Math.PI) / 180;
      return [box.x + box.width / 2 + Math.cos(angle) * 15, box.y + box.height / 2 + Math.sin(angle) * 15] as const;
    };
    await drag(page, [at(200), at(230), at(268)]);
    expect(await dial.getAttribute("aria-valuetext")).toBe("270 degrees, to the left");
    expect(saves(await heard(page))).toEqual(["fill save #1e3a8a"]);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    expect(await text(page, "Direction in degrees").inputValue()).toBe("286");
    await text(page, "Direction in degrees").fill("360");
    await page.keyboard.press("Enter");
    const reason = panel(page).getByRole("alert");
    expect(await reason.innerText()).toBe("Direction goes from 0 to 359.");
    expect(await text(page, "Direction in degrees").getAttribute("aria-describedby")).toBe(await reason.getAttribute("id"));
    await text(page, "Direction in degrees").fill("359");
    await page.keyboard.press("Enter");
    await dial.focus();
    await page.keyboard.press("ArrowRight");
    expect(await dial.getAttribute("aria-valuenow")).toBe("0");
    await heard(page);
    // one colour and a gradient again: the second colour and the direction are back
    await panel(page).getByRole("radio", { name: "Solid" }).click();
    expect(await heard(page)).toEqual(["fill gradient none", "fill save #1e3a8a"]);
    expect(await dial.count()).toBe(0);
    await panel(page).getByRole("radio", { name: "Gradient" }).click();
    expect(await heard(page)).toEqual(["fill gradient #c2410c 0", "fill save #1e3a8a"]);
    expect(await second.getAttribute("aria-checked")).toBe("true");
    await page.keyboard.press("Escape");
    await panel(page).waitFor({ state: "detached" });
    // a swatch of the row is one colour
    await field(page, "Fill").getByRole("option", { name: "Ink" }).click();
    expect(await heard(page)).toEqual(["fill change #111827", "fill gradient none", "fill save #111827"]);
  });
});

test("no colour becomes one with the first gradient, and the two are not the same", async () => {
  await withPage({}, async (page) => {
    await give(page, "fill", "");
    await openFill(page);
    await panel(page).getByRole("radio", { name: "Gradient" }).click();
    const all = await heard(page);
    expect(all[0]).toBe("fill change #2563eb");
    expect(all[1]).toMatch(/^fill gradient #[0-9a-f]{6} 135$/);
    expect(all[1]).not.toContain("#2563eb");
    expect(all[2]).toBe("fill save #2563eb");
  });
});

test("only swatches: both colours of a gradient are some of them", async () => {
  await withPage({}, async (page) => {
    await open(page, page.getByRole("button", { name: "Colour of the series" }));
    for (const [start, first, second] of [
      ["#2563eb", "#2563eb", "#7c3aed"],
      ["#7c3aed", "#7c3aed", "#111827"],
      ["", "#111827", "#dc2626"],
    ] as const) {
      await give(page, "pick", start);
      await panel(page).getByRole("radio", { name: "Gradient" }).click();
      expect(await heard(page)).toEqual([...(start ? [] : [`pick change ${first}`]), `pick gradient ${second} 135`, `pick save ${first}`]);
      await page.keyboard.press("Escape");
      await panel(page).waitFor({ state: "detached" });
      await give(page, "pick", "");
      await open(page, page.getByRole("button", { name: "Colour of the series" }));
    }
  });
});

test("the eyedropper: no button where the browser has none, its colour is one save, leaving it changes nothing, a failure is said", async () => {
  await withPage({}, async (page) => {
    await openPlain(page);
    expect(await panel(page).getByRole("button", { name: "Pick from the screen" }).count()).toBe(0);
  });
  await withPage(
    {
      before: () => {
        const answers = [
          () => Promise.resolve({ sRGBHex: "#ff8800" }),
          () => Promise.reject(new DOMException("left", "AbortError")),
          () => Promise.reject(new DOMException("no", "OperationError")),
        ];
        Reflect.set(
          window,
          "EyeDropper",
          class {
            open = () => answers.shift()?.();
          },
        );
      },
    },
    async (page) => {
      await openPlain(page);
      const button = panel(page).getByRole("button", { name: "Pick from the screen" });
      await button.click();
      await settled(page);
      expect(await heard(page)).toEqual(["plain change #ff8800", "plain save #ff8800"]);
      await button.click();
      await settled(page);
      expect(await panel(page).getByRole("alert").count()).toBe(0);
      await button.click();
      expect(await panel(page).getByRole("alert").innerText()).toBe("No colour could be picked from the screen.");
      expect(await heard(page)).toEqual([]);
    },
  );
});

test("without one of the new options a form gets the values and the events it always got", async () => {
  await withPage({}, async (page) => {
    const form = page.locator("#began");
    await form.evaluate((element) => {
      // Enter in the only text field of a form sends it, which would load the page again
      element.addEventListener("submit", (event) => event.preventDefault());
      for (const type of ["input", "change"])
        element.addEventListener(type, (event) => {
          if (event.target instanceof HTMLInputElement && event.target.type === "hidden") window.__k2Heard?.push(type);
        });
    });
    const sent = () => form.evaluate((element: HTMLFormElement) => Object.fromEntries(new FormData(element)));
    const reset = async () => {
      await form.evaluate((element: HTMLFormElement) => element.reset());
      await settled(page);
    };
    expect(await sent()).toEqual({ faint: "#0F766E80", bare: "" });
    await reset();
    expect(await sent()).toEqual({ faint: "#0f766e80", bare: "" });
    const code = page.getByRole("group", { name: "Faint" }).getByRole("textbox");
    for (const [typed, value, events] of [
      ["teal", "#008080", ["input", "change"]],
      ["#abcdef80", "#abcdef", []],
    ] as const) {
      await code.fill(typed);
      await code.press("Enter");
      await settled(page);
      expect(await sent()).toEqual({ faint: value, bare: "" });
      expect(await heard(page)).toEqual([...events]);
    }
    await reset();
    expect(await sent()).toEqual({ faint: "#0f766e", bare: "" });
    await heard(page);
    // a code typed while there is no colour
    await open(page, page.getByRole("group", { name: "Bare" }).getByRole("button", { name: "Custom colour" }));
    await text(page, "Colour code").fill("#123456");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await sent()).toEqual({ faint: "#0f766e", bare: "#123456" });
    expect(await heard(page)).toEqual([]);
    await reset();
    expect(await sent()).toEqual({ faint: "#0f766e", bare: "" });
  });
});

test("a colour the picker keeps itself: the form hears its events, sends it and resets it", async () => {
  await withPage({}, async (page) => {
    await page.evaluate(() => {
      for (const type of ["input", "change"])
        document.getElementById("form")?.addEventListener(type, (event) => {
          if (event.target instanceof HTMLInputElement && event.target.type === "hidden") window.__k2Heard?.push(type);
        });
    });
    const sent = () => page.locator("#form").evaluate((form: HTMLFormElement) => new FormData(form).getAll("own"));
    await open(page, field(page, "Own").getByRole("button", { name: "Pick a colour" }));
    await page.mouse.click(...(await onWheel(page, 240, 0.93)));
    await settled(page);
    expect(await heard(page)).toEqual(["input", "change"]);
    expect(await sent()).not.toEqual(["#0f766e"]);
    await page.keyboard.press("Escape");
    await page.locator("#form").evaluate((form: HTMLFormElement) => form.reset());
    await settled(page);
    expect(await sent()).toEqual(["#0f766e"]);
    const code = field(page, "Own").getByRole("textbox");
    expect(await code.inputValue()).toBe("#0f766e");
    // a form that saves at each `change` does not save for a text that is no colour
    await page.evaluate(() => {
      document.getElementById("form")?.addEventListener("change", () => window.__k2Heard?.push("any change"));
      // Enter in the only text field of a form sends it, which would load the page again
      document.getElementById("form")?.addEventListener("submit", (event) => event.preventDefault());
      window.__k2Heard?.splice(0);
    });
    for (const nothing of ["nonsense", ""]) {
      await code.fill(nothing);
      await code.press("Enter");
      await settled(page);
      expect(await heard(page)).toEqual([]);
    }
  });
});

for (const width of [1440, 390, 320])
  test(`${width}: the fields and the bars of the picker share one left and one right edge, and nothing runs out of it`, async () => {
    await withPage({ width }, async (page) => {
      await openFill(page);
      const shape = await panel(page).evaluate((picker) => {
        const box = picker.getBoundingClientRect();
        const edges = (selector: string) => {
          const part = picker.querySelector(selector)?.getBoundingClientRect();
          return part && [Math.round(part.left - box.left), Math.round(box.right - part.right)];
        };
        const around = picker.closest(".k2-pop");
        return {
          kind: edges(".k2-seg"),
          gradient: edges(".k2-color-gradient"),
          ends: edges(".k2-color-ends")?.[0],
          opacity: edges(".k2-color-opacity"),
          alpha: edges(".k2-color-alpha")?.[0],
          values: edges(".k2-color-values")?.[1],
          code: edges(".k2-color-code")?.[1],
          over: [picker, around].map((part) => (part ? part.scrollWidth - part.clientWidth : 0)),
          page: document.documentElement.scrollWidth - innerWidth,
          // the two fields with a unit stand under one another
          numbers: new Set([...picker.querySelectorAll(".k2-color-number")].map((number) => number.getBoundingClientRect().left)).size,
        };
      });
      expect(shape).toEqual({
        kind: [0, 0],
        gradient: [0, 0],
        ends: 0,
        opacity: [0, 0],
        alpha: 0,
        values: 0,
        code: 0,
        over: [0, 0],
        page: 0,
        numbers: 1,
      });
    });
  });

test("a finger on the ring, in the triangle or at a handle drags, and beside them it scrolls", async () => {
  await withPage({ width: 390 }, async (page) => {
    await openFill(page);
    await page.locator(".k2-color-wheel").scrollIntoViewIfNeeded();
    await settled(page);
    const hue = Number(await slider(page, "Hue").getAttribute("aria-valuenow"));
    const kept = async (degrees: number, far: number) => {
      const place = await onWheel(page, hue + degrees, far);
      return page.evaluate(([x, y]) => {
        const hit = document.elementFromPoint(x!, y!);
        return [getComputedStyle(hit!).touchAction, !!hit?.closest("[data-drawer-no-drag]")];
      }, place);
    };
    for (const [what, degrees, far] of [
      ["ring", 180, 0.93],
      ["triangle", 180, 0.2],
      ["handle of the ring", 0, 0.93],
    ] as const)
      expect([what, ...(await kept(degrees, far))]).toEqual([what, "none", true]);
    for (const [what, degrees, far] of [
      ["between ring and triangle", 180, 0.65],
      ["a corner of the square", 45 - hue, 1.3],
    ] as const)
      expect([what, ...(await kept(degrees, far))]).toEqual([what, "auto", false]);
  });
});

test("each handle says its value in words, in German too", async () => {
  await withPage({ lang: "de" }, async (page) => {
    await open(page, field(page, "Fill").getByRole("button", { name: "Eigene Farbe" }));
    const words = await panel(page)
      .getByRole("slider")
      .evaluateAll((handles) => handles.map((handle) => [handle.getAttribute("aria-label"), handle.getAttribute("aria-valuetext")]));
    expect(words).toEqual([
      ["Richtung", "130 Grad, nach rechts unten"],
      ["Farbton", "17 Grad, Orange"],
      ["Sättigung und Helligkeit", "Sättigung 94 %, Helligkeit 76 %"],
      ["Deckkraft", "100 %"],
    ]);
    expect(await field(page, "Fill").getByRole("button", { name: "Eigene Farbe" }).getAttribute("aria-description")).toBe(
      "Verlauf von #c2410c zu #e0b100",
    );
  });
});

for (const dark of [false, true])
  test(`${dark ? "dark" : "light"}: the words of every tag and the title of every box reach 4.5 to 1`, async () => {
    await withPage({ dark }, async (page) => {
      const pairs = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const pen = canvas.getContext("2d", { willReadFrequently: true });
        const drawn = (colour: string) => {
          if (!pen) throw new Error("no canvas");
          pen.clearRect(0, 0, 1, 1);
          pen.fillStyle = colour;
          pen.fillRect(0, 0, 1, 1);
          return [...pen.getImageData(0, 0, 1, 1).data.slice(0, 3)];
        };
        const light = (rgb: number[]) => {
          const [r, g, b] = rgb.map((channel) => {
            const share = channel / 255;
            return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        const ratio = (a: number[], b: number[]) => {
          const [more, less] = [light(a), light(b)].sort((x, y) => y - x);
          return (more! + 0.05) / (less! + 0.05);
        };
        const tags = [...document.querySelectorAll(".k2-chip[data-kind=tag]")].map((tag) => {
          const style = getComputedStyle(tag);
          return [`${tag.textContent} ${tag.getAttribute("style")?.slice(0, 16)}`, ratio(drawn(style.color), drawn(style.backgroundColor))];
        });
        const boxes = [...document.querySelectorAll(".box")].map((box) => {
          const style = getComputedStyle(box);
          // the two ends of the ground and the steps between them, as the browser mixes them
          const ends = style.backgroundImage.match(/rgba?\([^)]*\)/g) ?? [];
          const grounds = [0, 25, 50, 75, 100].map((share) => drawn(`color-mix(in srgb, ${ends[1]} ${share}%, ${ends[0]})`));
          return [style.backgroundImage, Math.min(...grounds.map((ground) => ratio(drawn(style.color), ground)))];
        });
        return { tags, boxes };
      });
      // two in the text and one in the field, for each colour
      expect(pairs.tags).toHaveLength(24);
      expect(pairs.boxes).toHaveLength(5);
      for (const [what, ratio] of [...pairs.tags, ...pairs.boxes]) expect([what, Number(ratio) >= 4.5]).toEqual([what, true]);
    });
  });
