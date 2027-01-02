import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Locator, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled, touchTargetMin } from "../../../ui/test/browser";
import { buildEditorPage, type EditorPage } from "../../test/editor-page";
import { png } from "../../test/files";

setDefaultTimeout(60_000);
let browser: Browser;
let host: EditorPage;
beforeAll(async () => {
  [browser, host] = await Promise.all([launchBrowser(), buildEditorPage()]);
}, launchHookMs);
afterAll(() => browser?.close());

/** An empty sheet, so that every pixel that is not white belongs to a mark. */
const sheet = png(800, 600, () => [255, 255, 255, 255]);
const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const open = async (options: Parameters<EditorPage["open"]>[2] = {}, query: Record<string, string> = {}) => {
  const opened = await host.open(browser, { file: "sheet", ...query }, { ...options, files: { sheet } });
  await opened.page.locator(".luma-picture canvas").first().waitFor();
  await opened.page.keyboard.press("3");
  await opened.page.locator(".luma-marks").waitFor();
  await settled(opened.page);
  return opened;
};
type Place = readonly [x: number, y: number];
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });
const frame = (page: Page) => page.getByRole("button", { name: /^Selected: / });
/** One of the tools, colors and sizes. A shape has two colors of each name, and that of its line comes first. */
const option = (page: Page, name: string) => page.getByRole("radio", { name, exact: true }).first();
const choose = (page: Page, name: string) => option(page, name).check({ force: true });
const chooseShape = async (page: Page, name: string) => {
  await button(page, /^(Shape )?Shape: /).click();
  await page.getByRole("menuitemradio", { name, exact: true }).click();
};
/** The tool for text. A person looks for a place first, and meanwhile the font arrives. A test is faster than that. */
const fontArrived = (page: Page, name: string) =>
  page.waitForFunction((name) => [...document.fonts].some(({ family }) => family.replaceAll('"', "") === `Luma ${name}`), name);
const takeText = async (page: Page) => {
  await page.keyboard.press("t");
  await fontArrived(page, "Plain");
};
const chooseFont = async (page: Page, name: string) => {
  await button(page, /^Font: /).click();
  await page.getByRole("dialog", { name: "Font" }).getByRole("button", { name, exact: true }).click();
  await button(page, `Font: ${name}`).waitFor();
  await settled(page);
};
/** How many fonts of the editor are there. The page has those of its icons as well. */
const fontsArrived = (page: Page, count: number) =>
  page.waitForFunction((count) => [...document.fonts].filter(({ family }) => family.includes("Luma")).length === count, count);
/** The rows of the list from the top. */
const rows = (page: Page) => page.locator(".luma-layers .k2-row-title").allInnerTexts();
const row = (page: Page, name: string) => page.locator(".luma-layers").getByRole("button", { name, exact: true });
/** A place of the picture on the page, from shares of the picture. */
const on = async (page: Page, [x, y]: Place) => {
  await settled(page);
  const box = (await page.locator(".luma-marks").boundingBox())!;
  return [box.x + x * box.width, box.y + y * box.height] as const;
};
const drag = async (page: Page, ...places: Place[]) => {
  const [first, ...rest] = await Promise.all(places.map((place) => on(page, place)));
  await page.mouse.move(...first!);
  await page.mouse.down();
  for (const place of rest) await page.mouse.move(...place, { steps: 4 });
  await page.mouse.up();
};
const click = async (page: Page, place: Place) => page.mouse.click(...(await on(page, place)));

const boxOf = async (page: Page, part: Locator) => {
  await settled(page);
  return (await part.boundingBox())!;
};
/** Made-up fingers, because Playwright has only a tap. */
const fingers = (page: Page) => {
  const touch = async (type: "down" | "move" | "up", place: Place, pointerId = 1) => {
    const [clientX, clientY] = await on(page, place);
    await page.evaluate(
      ([type, clientX, clientY, pointerId]) => {
        const target = (type === "down" ? document.elementFromPoint(clientX, clientY) : window.held?.get(pointerId)) ?? document.body;
        window.held ??= new Map();
        if (type === "down") window.held.set(pointerId, target);
        target.setPointerCapture = () => {};
        target.dispatchEvent(
          new PointerEvent(`pointer${type}`, {
            bubbles: true,
            cancelable: true,
            pointerType: "touch",
            pointerId,
            isPrimary: pointerId === 1,
            clientX,
            clientY,
          }),
        );
      },
      [type, clientX, clientY, pointerId] as const,
    );
  };
  const swipe = async (from: Place, to: Place) => {
    await touch("down", from);
    await touch("move", [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]);
    await touch("move", to);
    await touch("up", to);
  };
  const tap = async (place: Place) => {
    await touch("down", place);
    await touch("up", place);
  };
  return { touch, swipe, tap };
};

/** What the preview or the last saved file has at some places, and the box of everything that is not white, in hundredths. */
const look = async (page: Page, from: "preview" | "file" = "preview", places: Place[] = []) => {
  await settled(page);
  return page.evaluate(
    async ([from, places]) => {
      const source =
        from === "preview"
          ? document.querySelector<HTMLCanvasElement>(".luma-picture canvas")!
          : await createImageBitmap(window.host.saved.at(-1)!.blob);
      const canvas = document.createElement("canvas");
      const width = 400;
      const height = Math.round((400 * source.height) / source.width);
      Object.assign(canvas, { width, height });
      const context = canvas.getContext("2d")!;
      context.imageSmoothingQuality = "high";
      context.drawImage(source, 0, 0, width, height);
      const { data } = context.getImageData(0, 0, width, height);
      const box = { left: width, top: height, right: 0, bottom: 0 };
      for (let pixel = 0; pixel < width * height; pixel++) {
        if (Math.min(...data.subarray(pixel * 4, pixel * 4 + 3)) > 200) continue;
        const [x, y] = [pixel % width, Math.floor(pixel / width)];
        box.left = Math.min(box.left, x);
        box.right = Math.max(box.right, x + 1);
        box.top = Math.min(box.top, y);
        box.bottom = Math.max(box.bottom, y + 1);
      }
      const names = { red: [220, 38, 38], blue: [37, 99, 235], green: [22, 163, 74], black: [9, 9, 11], white: [255, 255, 255] };
      const colorAt = ([x, y]: Place) => {
        const at = (Math.floor(y * height) * width + Math.floor(x * width)) * 4;
        const apart = (color: number[]) => color.reduce((sum, value, channel) => sum + Math.abs(value - data[at + channel]!), 0);
        return Object.entries(names).sort(([, a], [, b]) => apart(a) - apart(b))[0]![0];
      };
      return {
        ink:
          box.right > 0
            ? [box.left / width, box.top / height, box.right / width, box.bottom / height].map((share) => Math.round(share * 100))
            : undefined,
        colors: places.map(colorAt),
      };
    },
    [from, places] as const,
  );
};
/** The picture follows with a later frame, so a test asks until it is there. */
const shows = async (page: Page, wanted: number[] | undefined, by = 1) => {
  let found: number[] | undefined;
  for (let turn = 0; turn < 40; turn++) {
    found = (await look(page)).ink;
    if (found?.length === wanted?.length && (found ?? []).every((share, side) => Math.abs(share - wanted![side]!) <= by)) return;
    await Bun.sleep(50);
  }
  expect(found).toEqual(wanted);
};
const shownColors = async (page: Page, places: Place[], wanted: string[]) => {
  let found: string[] = [];
  for (let turn = 0; turn < 40; turn++) {
    found = (await look(page, "preview", places)).colors;
    if (found.join() === wanted.join()) return;
    await Bun.sleep(50);
  }
  expect(found).toEqual(wanted);
};
const save = async (page: Page) => {
  const before = await page.evaluate(() => window.host.saved.length);
  await page.keyboard.press("Control+s");
  await page.waitForFunction((before) => window.host.saved.length > before, before);
  // A press while it still says that it saves would do nothing.
  await page.locator(".luma-state[data-turning]").waitFor({ state: "detached" });
};
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("aria-label"));

describe(`marks in the photo editor (${browserName})`, () => {
  test("each tool draws what the pointer does, as one step that can be undone", async () => {
    const { page, errors } = await open();
    const gestures: [name: string, key: string, places: Place[], ink: number[]][] = [
      [
        "Pen",
        "p",
        [
          [0.2, 0.2],
          [0.4, 0.6],
          [0.6, 0.3],
        ],
        [20, 20, 60, 60],
      ],
      [
        "Marker",
        "m",
        [
          [0.2, 0.5],
          [0.7, 0.5],
        ],
        [19, 49, 71, 51],
      ],
      [
        "Arrow",
        "a",
        [
          [0.2, 0.7],
          [0.7, 0.3],
        ],
        [20, 30, 70, 70],
      ],
    ];
    await page.getByText("No marks yet").waitFor();
    for (const [name, key, places, ink] of gestures) {
      await page.keyboard.press(key);
      expect([name, await option(page, name).isChecked()]).toEqual([name, true]);
      await drag(page, ...places);
      await shows(page, ink, 2);
      expect(await rows(page)).toEqual([name]);
      await button(page, "Undo").click();
      await shows(page, undefined);
      expect(await rows(page)).toEqual([]);
      expect(await button(page, "Undo").isDisabled()).toBe(true);
      await button(page, "Redo").click();
      await shows(page, ink, 2);
      await button(page, "Undo").click();
    }
    for (const name of ["Star", "Heart", "Triangle", "Ellipse", "Rectangle"]) {
      await chooseShape(page, name);
      // From the bottom right to the top left.
      await drag(page, [0.6, 0.7], [0.3, 0.3]);
      await shows(page, [30, 30, 60, 70], 2);
      expect(await rows(page)).toEqual([name]);
      await button(page, "Undo").click();
      await shows(page, undefined);
      // The letter takes the shape that was chosen last.
      await page.keyboard.press("h");
      await page.keyboard.press("s");
      expect(await button(page, /Shape: .*, chosen/).textContent()).toContain(name);
    }
    // A click draws nothing, and Escape or a second pointer takes a drawing back.
    await click(page, [0.5, 0.5]);
    await page.mouse.down();
    await page.mouse.move(...(await on(page, [0.8, 0.8])));
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await shows(page, undefined);
    expect(await button(page, "Undo").isDisabled()).toBe(true);
    expect(await page.evaluate(() => window.host.closed)).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("color and size are those of the next mark and of the selected one, and selecting is no step", async () => {
    const { page, errors } = await open();
    await choose(page, "Blue");
    await page.keyboard.press("s");
    await drag(page, [0.2, 0.2], [0.8, 0.5]);
    await shownColors(
      page,
      [
        [0.5, 0.2],
        [0.5, 0.35],
      ],
      ["blue", "white"],
    );
    await click(page, [0.5, 0.2]);
    expect(await frame(page).getAttribute("aria-label")).toBe("Selected: Rectangle");
    await choose(page, "Green");
    await shownColors(page, [[0.5, 0.2]], ["green"]);
    const edge: Place[] = [[0.5, 0.208]];
    await shownColors(page, edge, ["white"]);
    await choose(page, "Extra bold");
    await shownColors(page, edge, ["green"]);
    // The brackets change the size as well.
    await page.keyboard.press("[");
    expect(await option(page, "Bold").isChecked()).toBe(true);
    // Without a selection, they belong to the next mark.
    await page.keyboard.press("Escape");
    expect(await frame(page).count()).toBe(0);
    expect(await option(page, "Green").isChecked()).toBe(true);
    await choose(page, "Red");
    await drag(page, [0.2, 0.7], [0.8, 0.9]);
    await shownColors(
      page,
      [
        [0.5, 0.2],
        [0.5, 0.7],
      ],
      ["green", "red"],
    );
    expect(await rows(page)).toEqual(["Rectangle 2", "Rectangle 1"]);
    // Two marks, one color and two sizes are five steps.
    for (let step = 0; step < 5; step++) await button(page, "Undo").click();
    expect(await button(page, "Undo").isDisabled()).toBe(true);
    await shows(page, undefined);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the pointer moves and resizes the selected mark, each as one step", async () => {
    const { page, errors } = await open();
    await page.keyboard.press("s");
    await drag(page, [0.2, 0.2], [0.4, 0.4]);
    await click(page, [0.2, 0.3]);
    // Inside of its frame, a drag moves it, although the middle of the rectangle is empty.
    await drag(page, [0.3, 0.3], [0.5, 0.5]);
    await shows(page, [40, 40, 60, 60]);
    const corner = async (index: number) => {
      await settled(page);
      const box = (await page.locator(".luma-mark-corner").nth(index).boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const pull = async (index: number, dx: number, dy: number, release = true) => {
      const { x, y } = await corner(index);
      const { width, height } = (await page.locator(".luma-marks").boundingBox())!;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx * width, y + dy * height, { steps: 4 });
      if (release) await page.mouse.up();
    };
    await pull(2, 0.2, 0.1);
    await shows(page, [40, 40, 80, 70]);
    await pull(0, -0.1, 0.1);
    await shows(page, [30, 50, 80, 70]);
    // Shift keeps the shape: 50 to 20 stays 25 to 10.
    await page.keyboard.down("Shift");
    await pull(2, -0.25, -0.1);
    await page.keyboard.up("Shift");
    await shows(page, [30, 50, 55, 60]);
    await pull(2, 0.3, 0.3, false);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await shows(page, [30, 50, 55, 60]);
    for (const ink of [
      [30, 50, 80, 70],
      [40, 40, 80, 70],
      [40, 40, 60, 60],
      [20, 20, 40, 40],
    ]) {
      await button(page, "Undo").click();
      await shows(page, ink);
    }
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the top row is drawn on top, and buttons, keys and the grip change the order", async () => {
    const { page, errors } = await open();
    await choose(page, "Extra bold");
    // Three lines that cross at one place.
    for (const [color, from, to] of [
      ["Red", [0.2, 0.5], [0.8, 0.5]],
      ["Green", [0.5, 0.2], [0.5, 0.8]],
      ["Blue", [0.2, 0.2], [0.8, 0.8]],
    ] as [string, Place, Place][]) {
      await choose(page, color);
      await page.keyboard.press("p");
      await drag(page, from, to);
    }
    const crossing: Place[] = [[0.5, 0.5]];
    expect(await rows(page)).toEqual(["Pen 3", "Pen 2", "Pen 1"]);
    await shownColors(page, crossing, ["blue"]);
    await row(page, "Pen 1").click();
    expect(await focused(page)).toBe("Selected: Pen 1");
    await button(page, "Move up").click();
    expect(await rows(page)).toEqual(["Pen 3", "Pen 1", "Pen 2"]);
    // Also from the frame on the photo.
    await frame(page).focus();
    await page.keyboard.press("Alt+ArrowUp");
    expect(await rows(page)).toEqual(["Pen 1", "Pen 3", "Pen 2"]);
    await shownColors(page, crossing, ["red"]);
    expect(await button(page, "Move up").isDisabled()).toBe(true);
    // In the list, the keys walk the rows, and with Alt they take the row along.
    await row(page, "Pen 1").focus();
    await page.keyboard.press("End");
    await page.keyboard.press("Alt+ArrowUp");
    await page.keyboard.press("Alt+ArrowUp");
    expect(await rows(page)).toEqual(["Pen 2", "Pen 1", "Pen 3"]);
    await shownColors(page, crossing, ["green"]);
    await save(page);
    expect((await look(page, "file", crossing)).colors).toEqual(["green"]);
    const grips = page.locator(".luma-grip");
    const [first, last] = [(await grips.first().boundingBox())!, (await grips.last().boundingBox())!];
    await page.mouse.move(first.x + 10, first.y + 10);
    await page.mouse.down();
    await page.mouse.move(last.x + 10, last.y + 10, { steps: 5 });
    await page.mouse.up();
    expect(await rows(page)).toEqual(["Pen 1", "Pen 3", "Pen 2"]);
    await shownColors(page, crossing, ["red"]);
    await button(page, "Undo").click();
    expect(await rows(page)).toEqual(["Pen 2", "Pen 1", "Pen 3"]);
    // Deleting goes on with the next row. Numbers count in the order of drawing, without a gap.
    await row(page, "Pen 2").focus();
    await page.keyboard.press("Delete");
    expect(await rows(page)).toEqual(["Pen 1", "Pen 2"]);
    expect(await page.evaluate(() => document.activeElement?.closest(".k2-row")?.querySelector(".k2-row-title")?.textContent)).toBe(
      "Pen 1",
    );
    await button(page, "Remove all").click();
    expect(await rows(page)).toEqual([]);
    await shows(page, undefined);
    await button(page, "Undo").click();
    expect(await rows(page)).toEqual(["Pen 1", "Pen 2"]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a hidden mark is not saved, and the editor says so before saving", async () => {
    const { page, errors } = await open();
    await page.keyboard.press("s");
    await drag(page, [0.1, 0.1], [0.3, 0.3]);
    await drag(page, [0.6, 0.6], [0.9, 0.9]);
    const notice = page.getByText("Hidden marks are not exported.");
    expect(await notice.count()).toBe(0);
    await button(page, "Hide Rectangle 1").click();
    await shows(page, [60, 60, 90, 90]);
    // It stands in short beside the name, where "Save" is, and above the button that exports as well.
    const note = page.locator(".luma-facts").getByText("Without hidden marks");
    for (const key of ["1", "2", "3", "4"]) {
      await page.keyboard.press(key);
      await note.waitFor();
      expect([key, await notice.count()]).toEqual([key, key === "4" ? 1 : 0]);
    }
    await page.keyboard.press("3");
    await save(page);
    expect((await look(page, "file")).ink).toEqual((await look(page)).ink);
    // Nobody can click on it, but the list still selects it.
    await click(page, [0.1, 0.2]);
    expect(await frame(page).count()).toBe(0);
    await row(page, "Rectangle 1").click();
    expect(await frame(page).count()).toBe(0);
    await button(page, "Show Rectangle 1").click();
    expect(await frame(page).count()).toBe(1);
    expect(await note.count()).toBe(0);
    await shows(page, [10, 10, 90, 90]);
    await button(page, "Undo").click();
    await shows(page, [60, 60, 90, 90]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the keyboard alone places, moves, resizes and deletes a mark", async () => {
    const { page, errors } = await open();
    await page.keyboard.press("s");
    await page.keyboard.press("Enter");
    expect(await focused(page)).toBe("Selected: Rectangle");
    const start = (await look(page)).ink!;
    // In the middle of what the person sees.
    expect(Math.abs(start[0]! + start[2]! - 100)).toBeLessThanOrEqual(1);
    expect(Math.abs(start[1]! + start[3]! - 100)).toBeLessThanOrEqual(1);
    for (let press = 0; press < 5; press++) await page.keyboard.press("ArrowRight");
    await settled(page);
    const step = (5 * 8 * 100) / (await page.locator(".luma-marks").boundingBox())!.width;
    const moved = [start[0]! + step, start[1]!, start[2]! + step, start[3]!];
    await shows(page, moved, 1.1);
    // All the keys of a series are one step, and after a rest a new one begins.
    await Bun.sleep(900);
    for (let press = 0; press < 5; press++) await page.keyboard.press("Shift+ArrowRight");
    await shows(page, [moved[0]!, moved[1]!, moved[2]! + step, moved[3]!], 1.1);
    await page.keyboard.press("Control+z");
    await shows(page, moved, 1.1);
    await page.keyboard.press("Control+z");
    await shows(page, start);
    // Another edit does not become a part of the series.
    await page.keyboard.press("ArrowDown");
    await choose(page, "Blue");
    await page.keyboard.press("Control+z");
    expect(await option(page, "Red").isChecked()).toBe(true);
    await page.keyboard.press("Control+z");
    await shows(page, start);
    await frame(page).focus();
    await page.keyboard.press("Delete");
    await shows(page, undefined);
    // The keyboard goes on: the photo has the focus, and a tool places its mark with Enter as well.
    await page.keyboard.press("a");
    await page.keyboard.press("Enter");
    expect(await rows(page)).toEqual(["Arrow"]);
    await page.keyboard.press("Escape");
    expect(await frame(page).count()).toBe(0);
    await option(page, "Arrow").focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Enter");
    expect(await rows(page)).toEqual(["Marker", "Arrow"]);
    expect(await page.evaluate(() => window.host.closed)).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("text is written on the photo, can be changed, and shares undo with everything else", async () => {
    const { page, errors } = await open();
    const field = page.getByRole("textbox", { name: "Text on the picture" });
    await takeText(page);
    await click(page, [0.3, 0.4]);
    // A space and the keys of the editor write here.
    await page.keyboard.type("To go: r1");
    await field.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    expect(await field.count()).toBe(1);
    await page.keyboard.press("Enter");
    expect(await rows(page)).toEqual(["“To go: r1”"]);
    expect(await focused(page)).toBe("Selected: “To go: r1”");
    const { ink } = await look(page);
    expect(Math.abs(ink![0]! - 30)).toBeLessThanOrEqual(1);
    // Escape takes back what was typed since the field opened, and neither the selection nor the editor closes.
    await page.keyboard.press("Enter");
    await field.fill("Nothing");
    await page.keyboard.press("Escape");
    expect(await rows(page)).toEqual(["“To go: r1”"]);
    // A click on selected text opens the field, a click beside it keeps the words.
    await click(page, [0.32, 0.43]);
    await field.fill("Gate");
    await click(page, [0.8, 0.8]);
    expect(await field.inputValue()).toBe("");
    expect(await rows(page)).toEqual(["“Gate”"]);
    await page.keyboard.press("Escape");
    expect(await field.count()).toBe(0);
    await click(page, [0.32, 0.43]);
    await page.keyboard.press("Enter");
    // The arrow keys make it larger, always in its proportions.
    const text = async () => {
      await settled(page);
      const { width, height } = (await frame(page).boundingBox())!;
      return { width: width - 12, height: height - 12 };
    };
    const before = await text();
    for (let press = 0; press < 6; press++) await page.keyboard.press("Shift+ArrowDown");
    const larger = await text();
    expect(larger.height).toBeGreaterThan(before.height * 1.2);
    expect(larger.width / larger.height / (before.width / before.height)).toBeCloseTo(1, 1);
    // Without words, there is no text.
    await page.keyboard.press("Enter");
    await field.fill(" ");
    await page.keyboard.press("Enter");
    expect(await rows(page)).toEqual([]);
    for (const name of ["“Gate”", "“Gate”", "“To go: r1”"]) {
      await page.keyboard.press("Control+z");
      expect(await rows(page)).toEqual([name]);
    }
    await page.keyboard.press("Control+z");
    expect(await rows(page)).toEqual([]);
    expect(await button(page, "Undo").isDisabled()).toBe(true);
    // What stands in the field is saved, also while the field is still open.
    await click(page, [0.3, 0.4]);
    await page.keyboard.type("Now");
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => window.host.saved.length === 1);
    expect((await look(page, "file")).ink![0]).toBeGreaterThan(28);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("with the tool for text, whatever a person types after a click or a tap is text", async () => {
    // Every letter of these words is a key of the editor.
    const words = ["Map", "Era", "Oat", "Tap", "Rat"];
    for (const isPhone of [false, true]) {
      const { page, errors } = await open(isPhone ? phone : {});
      const press = async (place: Place) => {
        const [x, y] = await on(page, place);
        await (isPhone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
      };
      await choose(page, "Text");
      await fontArrived(page, "Plain");
      await press([0.1, 0.1]);
      await page.keyboard.type(words[0]!);
      // After a text that Enter finished, and after one whose field is still open.
      await page.keyboard.press("Enter");
      await press([0.1, 0.3]);
      await page.keyboard.type(words[1]!);
      if (!isPhone) {
        // A press that Escape takes back leaves the open text alone.
        await page.mouse.move(...(await on(page, [0.1, 0.5])));
        await page.mouse.down();
        await page.keyboard.press("Escape");
        await page.mouse.up();
        expect(await rows(page)).toEqual(["“Era”", "“Map”"]);
      }
      await press([0.1, 0.5]);
      await page.keyboard.type(words[2]!);
      expect(await rows(page)).toEqual(["“Oat”", "“Era”", "“Map”"]);
      // At the end of a finished text, the click goes on writing there.
      await press([0.16, 0.33]);
      await page.keyboard.type("s");
      expect(await rows(page)).toEqual(["“Oat”", "“Eras”", "“Map”"]);
      await page.keyboard.press("Enter");
      await page.keyboard.press("s");
      await drag(page, [0.5, 0.5], [0.9, 0.9]);
      await choose(page, "Text");
      // Also when a drawing is selected and the click is inside its frame.
      await row(page, "Rectangle").click();
      await press([0.7, 0.7]);
      await page.keyboard.type(words[3]!);
      expect(await rows(page)).toEqual(["“Tap”", "Rectangle", "“Oat”", "“Eras”", "“Map”"]);
      // With the keyboard, the letter of the tool and Enter begin the next text.
      await page.keyboard.press("Enter");
      await takeText(page);
      await page.keyboard.press("Enter");
      await page.keyboard.type(words[4]!);
      await page.keyboard.press("Enter");
      expect((await rows(page))[0]).toBe("“Rat”");
      expect(await page.getByRole("radio", { name: "Text", exact: true }).isChecked()).toBe(true);
      // A drag still moves a text, also while another one is written.
      await press([0.1, 0.7]);
      await drag(page, [0.12, 0.13], [0.42, 0.13]);
      expect(await frame(page).getAttribute("aria-label")).toBe("Selected: “Map”");
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  test("a person sees what they write, also at an edge, after the photo was moved away, and when it is longer than the photo", async () => {
    const places: [options: typeof phone | object, query: Record<string, string>][] = [
      [{}, {}],
      [phone, {}],
      [{}, { place: "700x500" }],
    ];
    for (const [options, query] of places) {
      const { page, errors } = await open(options, query);
      const field = page.getByRole("textbox", { name: "Text on the picture" });
      /** Whether nothing covers the field, whether the end of its words is in sight, and whether the browser moved the stage. */
      const seen = async () => {
        await settled(page);
        return field.evaluate((element) => {
          const input = element as HTMLInputElement;
          const { left, top, right, bottom } = input.getBoundingClientRect();
          const isFree = [left + 2, right - 2].every((x) => [top + 2, bottom - 2].every((y) => document.elementFromPoint(x, y) === input));
          const isAtEnd = input.scrollWidth - input.clientWidth - input.scrollLeft < 3;
          return { isFree, isAtEnd, scrolled: document.querySelector(".luma-stage")!.scrollLeft };
        });
      };
      const good = { isFree: true, isAtEnd: true, scrolled: 0 };
      await takeText(page);
      for (const isMoved of [false, true]) {
        await click(page, [0.94, 0.97]);
        for (const words of ["Look", " at this one over here", " and at all the others that stand behind it".repeat(3)]) {
          if (isMoved) {
            const [x, y] = await on(page, [0.5, 0.5]);
            await page.evaluate(
              ([x, y]) => {
                const wheel = new WheelEvent("wheel", { deltaX: -900, deltaY: 7, clientX: x, clientY: y, bubbles: true, cancelable: true });
                document.elementFromPoint(x!, y!)!.dispatchEvent(wheel);
              },
              [x, y],
            );
            expect((await seen()).isFree).toBe(false);
          }
          await page.keyboard.insertText(words);
          expect([query, isMoved, words, await seen()]).toEqual([query, isMoved, words, good]);
        }
        await page.keyboard.press("Enter");
        await page.keyboard.press("Delete");
        await page.keyboard.press("Shift+Digit1");
      }
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  /** The box around the dark letters on the screen, in pixels of the page, and where the picture ends. */
  const letters = async (page: Page) => {
    await settled(page);
    const { x, y, width, height } = (await page.locator(".luma-marks").boundingBox())!;
    const { width: right, height: bottom } = page.viewportSize()!;
    const clip = { x: Math.max(0, x), y: Math.max(0, y), width: 0, height: 0 };
    clip.width = Math.min(right, x + width) - clip.x;
    clip.height = Math.min(bottom, y + height) - clip.y;
    // Only the photo and the letters: without the bars, the frame, and the edge of the field.
    const style = `.luma-editor > :not(.luma-stage), .luma-mark-frame { opacity: 0 !important; }
      .luma-text { background: none !important; outline: 0 !important; box-shadow: none !important; }`;
    const shot = (await page.screenshot({ clip, style, scale: "css" })).toString("base64");
    const box = await page.evaluate(async (shot) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot}`)).blob());
      const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);
      const box = { left: image.width, top: image.height, right: 0, bottom: 0 };
      for (let pixel = 0; pixel < data.length / 4; pixel++) {
        if (data[pixel * 4]! > 140) continue;
        const [x, y] = [pixel % image.width, Math.floor(pixel / image.width)];
        box.left = Math.min(box.left, x);
        box.right = Math.max(box.right, x + 1);
        box.top = Math.min(box.top, y);
        box.bottom = Math.max(box.bottom, y + 1);
      }
      return box;
    }, shot);
    return {
      box: { left: clip.x + box.left, top: clip.y + box.top, right: clip.x + box.right, bottom: clip.y + box.bottom },
      picture: { left: x, top: y, right: x + width, bottom: y + height },
    };
  };
  /** The picture follows with a later frame, so this asks until the letters stand at the place. */
  const standsAt = async (page: Page, wanted: Awaited<ReturnType<typeof letters>>["box"], name: string) => {
    const apart = (box: typeof wanted) =>
      Math.max(...(["left", "top", "right", "bottom"] as const).map((side) => Math.abs(box[side] - wanted[side])));
    let { box } = await letters(page);
    for (let turn = 0; turn < 20 && apart(box) > 1.5; turn++) {
      await Bun.sleep(50);
      ({ box } = await letters(page));
    }
    if (apart(box) > 1.5) expect({ name, ...box }).toEqual({ name, ...wanted });
  };

  const long = "Ein langer Satz über den See und die Berge";
  /** What a person did before they write: the photo is turned, cut or enlarged. */
  const before: Record<string, (page: Page) => Promise<void>> = {
    "as it is": async () => {},
    "turned and mirrored": async (page) => {
      await page.keyboard.press("r");
      await button(page, "Mirror").click();
    },
    straightened: async (page) => {
      await page.getByRole("slider", { name: "Straighten" }).press("Shift+ArrowRight");
    },
    "cut to 1:1": async (page) => {
      await page.getByRole("radio", { name: "1:1" }).check({ force: true });
    },
    enlarged: async (page) => {
      await page.keyboard.press("3");
      await page.keyboard.press("Shift+Digit0");
      await page.keyboard.press("+");
    },
  };
  type Written = [place: Place, words: string, size: string, font?: string];
  const everywhere: Written[] = [
    [[0.5, 0.7], long, "Medium"],
    [[0.94, 0.5], "Hallo See", "Medium"],
    [[0.3, 0.98], "Hallo See", "Medium"],
    [[0.2, 0.3], "Hallo", "Extra bold"],
  ];
  const some = everywhere.slice(0, 2);
  const otherFonts = ["Serif", "Monospace", "Handwriting", "Felt-tip pen", "Headline"];
  const written = (font: string): Written[] => [
    [[0.2, 0.3], "Größe äöü ß €", "Extra bold", font],
    [[0.94, 0.98], "Größe äöü ß €", "Bold", font],
  ];
  test.each([
    ["1440 px", "as it is", everywhere],
    ["390 px", "as it is", everywhere],
    ["1440 px", "turned and mirrored", some],
    ["1440 px", "straightened", some],
    ["390 px", "cut to 1:1", some],
    ["1440 px", "enlarged", some],
    ...otherFonts.flatMap((font) => ["1440 px", "390 px"].map((width) => [width, `in the font ${font}`, written(font)])),
  ] as [string, string, Written[]][])("text stays exactly where a person wrote it: %s, %s", async (width, state, written) => {
    const { page, errors } = await open(width === "390 px" ? phone : {});
    await page.keyboard.press("1");
    await before[state]?.(page);
    await page.keyboard.press("3");
    await choose(page, "Black");
    for (const [place, words, size, font] of written) {
      const name = `${words} at ${place} ${font ?? ""}`;
      await takeText(page);
      if (font) await chooseFont(page, font);
      await choose(page, size);
      await settled(page);
      // Of an enlarged photo, only the middle is seen, so the place is one of the part in sight.
      const free = state === "enlarged" ? { x: 40, y: 80, width: 1040, height: 740 } : (await page.locator(".luma-marks").boundingBox())!;
      await page.mouse.click(free.x + place[0] * free.width, free.y + place[1] * free.height);
      await page.keyboard.insertText(words);
      const { box, picture } = await letters(page);
      expect(box.right).toBeGreaterThan(box.left);
      expect([name, box.left >= picture.left, box.right <= picture.right, box.bottom <= picture.bottom]).toEqual([name, true, true, true]);
      await page.keyboard.press("Enter");
      await standsAt(page, box, `${name}, finished`);
      // Opened again, and closed again.
      await page.keyboard.press("Enter");
      await page.getByRole("textbox", { name: "Text on the picture" }).waitFor();
      await standsAt(page, box, `${name}, opened again`);
      await page.keyboard.press("Enter");
      await standsAt(page, box, `${name}, finished again`);
      await page.keyboard.press("Control+z");
      expect(await rows(page)).toEqual([]);
      await page.keyboard.press("Control+Shift+Z");
      await standsAt(page, box, `${name}, after redo`);
      // The saved file has it at the same place of the picture.
      await save(page);
      const [left, top, right, bottom] = (await look(page, "file")).ink!;
      const share = (at: number, from: number, to: number) => ((at - from) / (to - from)) * 100;
      const wanted = [
        share(box.left, picture.left, picture.right),
        share(box.top, picture.top, picture.bottom),
        share(box.right, picture.left, picture.right),
        share(box.bottom, picture.top, picture.bottom),
      ];
      for (const [side, found] of [left, top, right, bottom].entries())
        expect([name, side, Math.abs(found! - wanted[side]!) <= 1.2]).toEqual([name, side, true]);
      await row(page, `“${words}”`).click();
      await page.keyboard.press("Delete");
      expect(await rows(page)).toEqual([]);
    }
    expect(errors).toEqual([]);
    await page.close();
  });

  const enlarging: Record<string, (page: Page) => Promise<void>> = {
    "the button": async (page) => {
      await page.keyboard.press("Enter");
      await choose(page, "Bold");
    },
    "the button while the field is open": (page) => choose(page, "Bold"),
    "the key": async (page) => {
      await page.keyboard.press("Enter");
      await page.keyboard.press("]");
    },
    "the arrow keys": async (page) => {
      await page.keyboard.press("Enter");
      for (let press = 0; press < 5; press++) await page.keyboard.press("Shift+ArrowRight");
    },
    "a corner": async (page) => {
      await page.keyboard.press("Enter");
      await settled(page);
      const { x, y, width, height } = (await page.locator(".luma-mark-corner").nth(2).boundingBox())!;
      await page.mouse.move(x + width / 2, y + height / 2);
      await page.mouse.down();
      await page.mouse.move(x + 30, y + 30, { steps: 4 });
      await page.mouse.move(x + 60, y + 30, { steps: 4 });
      await page.mouse.up();
    },
  };
  // One test for each way, because WebKit needs several seconds for each place.
  const waysAndWidths = Object.keys(enlarging).flatMap((way) => [[way, "1440 px"] as const, [way, "390 px"] as const]);
  test.each(waysAndWidths)("text at an edge stays in the picture as a whole when it gets larger: %s, %s", async (way, width) => {
    const { page, errors } = await open(width === "390 px" ? phone : {});
    await choose(page, "Black");
    const field = page.getByRole("textbox", { name: "Text on the picture" });
    const sizes = ({ left, top, right, bottom }: Awaited<ReturnType<typeof letters>>["box"]) => [right - left, bottom - top] as const;
    for (const place of [
      [0.94, 0.5],
      [0.3, 0.98],
      [0.94, 0.98],
    ] as const) {
      const name = `${way} at ${place}`;
      await takeText(page);
      await choose(page, "Medium");
      await click(page, place);
      await page.keyboard.insertText("Hallo See");
      const small = await letters(page);
      await enlarging[way]!(page);
      await field.waitFor({ state: "detached" });
      await settled(page);
      // The frame shows how much larger the whole text is, also what would lie outside the picture.
      const wanted = await page.evaluate(() => {
        const { width } = document.querySelector(".luma-mark-frame")!.getBoundingClientRect();
        return width - 12;
      });
      const times = way === "the arrow keys" || way === "a corner" ? wanted / sizes(small.box)[0] : 11 / 6;
      expect([name, times > 1.1]).toEqual([name, true]);
      const isWhole = async () => {
        const [wide, high] = sizes((await letters(page)).box);
        const [smallWide, smallHigh] = sizes(small.box);
        return Math.abs(wide - smallWide * times) < 0.04 * wide + 3 && Math.abs(high - smallHigh * times) < 0.04 * high + 3;
      };
      let whole = await isWhole();
      for (let turn = 0; turn < 20 && !whole; turn++) {
        await Bun.sleep(50);
        whole = await isWhole();
      }
      expect([name, whole]).toEqual([name, true]);
      // A person reaches every corner of the frame.
      const corners = await page.evaluate(() =>
        [...document.querySelectorAll(".luma-mark-corner")].map((corner) => {
          const { x, y, width, height } = corner.getBoundingClientRect();
          return document.elementFromPoint(x + width / 2, y + height / 2) === corner;
        }),
      );
      expect([name, corners]).toEqual([name, [true, true, true, true]]);
      const { ink } = await look(page);
      await save(page);
      const file = (await look(page, "file")).ink!;
      for (const [side, share] of ink!.entries()) expect([name, side, Math.abs(share - file[side]!) <= 1]).toEqual([name, side, true]);
      await page.keyboard.press("Control+z");
      await standsAt(page, small.box, `${name}, after undo`);
      await row(page, "“Hallo See”").click();
      await page.keyboard.press("Delete");
      expect(await rows(page)).toEqual([]);
    }
    expect(errors).toEqual([]);
    await page.close();
  });

  const writeAt = async (page: Page, place: Place) => {
    await choose(page, "Black");
    await takeText(page);
    await click(page, place);
    await page.keyboard.insertText("Hallo See");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    return letters(page);
  };
  const edges: Place[] = [
    [0.01, 0.5],
    [0.94, 0.5],
    [0.3, 0.98],
    [0.94, 0.98],
  ];
  const edgesAndWidths = edges.flatMap((place) => [[place, "1440 px"] as const, [place, "390 px"] as const]);
  test.each(edgesAndWidths)("text at an edge stays in the picture when the photo is turned or mirrored: %j, %s", async (place, width) => {
    const { page, errors } = await open(width === "390 px" ? phone : {});
    /** Whether the words are in the picture as a whole, compared with their size before. */
    const isWhole = async (name: string, long: number) => {
      const share = async () => {
        const { box, picture } = await letters(page);
        // The picture may be shown larger or smaller after a turn, and the text with it.
        return ((box.right - box.left) / (box.bottom - box.top)) * Number(box.right <= picture.right && box.left >= picture.left);
      };
      let found = await share();
      for (let turn = 0; turn < 20 && Math.abs(found - long) > 0.08 * long + 0.4; turn++) {
        await Bun.sleep(50);
        found = await share();
      }
      expect([name, Math.abs(found - long) <= 0.08 * long + 0.4]).toEqual([name, true]);
    };
    const { box } = await writeAt(page, place);
    const long = (box.right - box.left) / (box.bottom - box.top);
    let steps = 0;
    for (const way of ["Mirror", "Flip", "Rotate right", "Rotate right", "Rotate left"]) {
      await page.keyboard.press("1");
      await button(page, way).click();
      await page.keyboard.press("3");
      steps++;
      await isWhole(`${way} at ${place}`, long);
    }
    for (let step = 0; step < steps; step++) await page.keyboard.press("Control+z");
    await standsAt(page, box, `at ${place}, after undo`);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a turn does not bring back the part of a text that a person cut off", async () => {
    const { page, errors } = await open();
    // The whole sheet shows where the text stands.
    const { box } = await writeAt(page, [0.01, 0.5]);
    await page.keyboard.press("1");
    await page.getByRole("radio", { name: "1:1" }).check({ force: true });
    for (let turn = 0; turn < 2; turn++) await button(page, "Mirror").click();
    await page.getByRole("radio", { name: "Original" }).check({ force: true });
    await page.keyboard.press("3");
    await standsAt(page, box, "after it was cut off");
    expect(errors).toEqual([]);
    await page.close();
  });

  type Edge = "left" | "top" | "right" | "bottom";
  /** For each edge two commands, the command that leads back, and where the subject beside the edge is then. */
  const turns: Record<Edge, [command: string, back: string, there: Edge][]> = {
    left: [
      ["Mirror", "Mirror", "right"],
      ["Rotate right", "Rotate left", "top"],
    ],
    right: [
      ["Mirror", "Mirror", "left"],
      ["Rotate left", "Rotate right", "top"],
    ],
    top: [
      ["Flip", "Flip", "bottom"],
      ["Rotate right", "Rotate left", "right"],
    ],
    bottom: [
      ["Flip", "Flip", "top"],
      ["Rotate left", "Rotate right", "right"],
    ],
  };
  const turn = async (page: Page, command: string) => {
    await page.keyboard.press("1");
    await button(page, command).click();
    await page.keyboard.press("3");
    await settled(page);
  };
  /** The letters that are seen, once they stand at this edge, and which share of their width or height that is. */
  const atEdge = async (page: Page, edge: Edge, full: { width: number; height: number }, name: string) => {
    const read = async () => {
      const { box, picture } = await letters(page);
      // Pixels of the page for a pixel of the sheet, however the sheet lies.
      const scale = Math.max(picture.right - picture.left, picture.bottom - picture.top) / 800;
      const isAcross = edge === "left" || edge === "right";
      const seen = isAcross ? (box.right - box.left) / full.width : (box.bottom - box.top) / full.height;
      // The cut may fall into the space between the words, so the letters stand less than half a line from the edge.
      return { share: seen / scale, gap: Math.abs(box[edge] - picture[edge]) / (full.height * scale) };
    };
    const isThere = ({ share, gap }: Awaited<ReturnType<typeof read>>) => share > 0.3 && share < 0.8 && gap < 0.5;
    let found = await read();
    for (let ask = 0; ask < 20 && !isThere(found); ask++) {
      await Bun.sleep(50);
      found = await read();
    }
    if (!isThere(found)) expect({ name, ...found }).toEqual({ name, share: 0.55, gap: 0 });
  };
  /** Writes a text and drags it over an edge, until a little less than half of its letters are cut off. */
  const hang = async (page: Page, edge: Edge) => {
    await choose(page, "Extra bold");
    const { box, picture } = await writeAt(page, [0.5, 0.5]);
    const scale = Math.max(picture.right - picture.left, picture.bottom - picture.top) / 800;
    const full = { width: (box.right - box.left) / scale, height: (box.bottom - box.top) / scale };
    const cut = edge === "left" || edge === "top" ? 0.45 : -0.45;
    const by = {
      x: edge === "left" || edge === "right" ? picture[edge] - box[edge] - cut * (box.right - box.left) : 0,
      y: edge === "top" || edge === "bottom" ? picture[edge] - box[edge] - cut * (box.bottom - box.top) : 0,
    };
    const from = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 6 });
    await page.mouse.up();
    await atEdge(page, edge, full, `${edge}, dragged`);
    return full;
  };

  test.each(["1440 px", "390 px"])(
    "a text that hangs over an edge stays there when the photo is turned or mirrored: %s",
    async (width) => {
      const { page, errors } = await open(width === "390 px" ? phone : {});
      for (const edge of ["left", "right", "top", "bottom"] as const) {
        const full = await hang(page, edge);
        const { box } = await letters(page);
        for (const [command, back, there] of turns[edge]) {
          await turn(page, command);
          await atEdge(page, there, full, `${edge}, ${command}`);
          await turn(page, back);
          await standsAt(page, box, `${edge}, ${command} and ${back}`);
        }
        await row(page, "“Hallo See”").click();
        await page.keyboard.press("Delete");
        expect(await rows(page)).toEqual([]);
      }

      // The saved file shows what the preview shows. A key that turns the photo is a letter while a person writes.
      await hang(page, "left");
      const { box: hanging } = await letters(page);
      await turn(page, "Mirror");
      await page.keyboard.press("Control+z");
      await standsAt(page, hanging, "mirrored, undone");
      await turn(page, "Mirror");
      const { ink } = await look(page);
      await save(page);
      const file = (await look(page, "file")).ink!;
      for (const [side, share] of ink!.entries()) expect([side, Math.abs(share - file[side]!) <= 1]).toEqual([side, true]);
      await row(page, "“Hallo See”").click();
      await page.keyboard.press("Enter");
      await page.keyboard.press("End");
      await page.keyboard.type("r");
      await page.keyboard.press("Enter");
      expect(await rows(page)).toEqual(["“Hallo Seer”"]);
      expect((await look(page)).ink![3]).toBeCloseTo(ink![3]!, -1);
      await page.keyboard.press("Escape");
      await row(page, "“Hallo Seer”").click();
      await page.keyboard.press("Delete");

      // A crop cuts through the first letters: what it cut off stays cut off, and the rest is still there.
      await page.keyboard.press("1");
      await page.getByRole("radio", { name: "1:1" }).check({ force: true });
      await page.keyboard.press("3");
      const full = await hang(page, "left");
      const { box } = await letters(page);
      await turn(page, "Mirror");
      await atEdge(page, "right", full, "cut through, Mirror");
      await turn(page, "Mirror");
      await standsAt(page, box, "cut through, mirrored twice");
      expect(errors).toEqual([]);
      await page.close();
      // Some twenty turns, which take WebKit more than a minute on a busy machine.
    },
    180_000,
  );

  test("text has its real size while it is written, and no phone zooms into the field", async () => {
    for (const options of [phone, {}]) {
      const { page, errors } = await open(options);
      const field = page.getByRole("textbox", { name: "Text on the picture" });
      for (const size of ["Fine", "Extra bold"]) {
        await takeText(page);
        await choose(page, size);
        await click(page, [0.1, 0.4]);
        await page.keyboard.type("Exit");
        await settled(page);
        const { width } = (await page.locator(".luma-marks").boundingBox())!;
        const { height } = (await field.boundingBox())!;
        // Six times the line, in thousandths of the long edge, and a line of the plain font is 1.275 times as high.
        const real = (width * 1.275 * 6 * (size === "Fine" ? 3 : 18)) / 1000;
        expect(Math.abs(height - real)).toBeLessThan(0.5);
        expect(await field.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
        await field.fill("");
        await page.keyboard.press("Enter");
      }
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  test("the hand comes first: a drag moves the photo, also over a mark, and a click selects", async () => {
    const { page, errors } = await open();
    expect(await option(page, "Hand").isChecked()).toBe(true);
    await page.keyboard.press("s");
    await drag(page, [0.3, 0.3], [0.7, 0.7]);
    await shows(page, [30, 30, 70, 70]);
    // Back in this area, the hand is there again.
    await page.keyboard.press("1");
    await page.keyboard.press("3");
    expect(await option(page, "Hand").isChecked()).toBe(true);
    const stands = async () => {
      const { x, y } = await boxOf(page, page.locator(".luma-marks"));
      return [Math.round(x), Math.round(y)] as const;
    };
    const [x, y] = await stands();
    const line = await on(page, [0.5, 0.3]);
    await page.mouse.move(...line);
    await page.mouse.down();
    await page.mouse.move(line[0] + 40, line[1] + 30, { steps: 4 });
    await page.mouse.up();
    expect(await stands()).toEqual([x + 40, y + 30]);
    expect(await frame(page).count()).toBe(0);
    await shows(page, [30, 30, 70, 70]);
    // The middle of a shape without a fill is empty. Its line selects it, and then a drag moves the mark.
    await click(page, [0.5, 0.5]);
    expect(await frame(page).count()).toBe(0);
    await click(page, [0.5, 0.3]);
    expect(await frame(page).getAttribute("aria-label")).toBe("Selected: Rectangle");
    await drag(page, [0.5, 0.5], [0.6, 0.6]);
    await shows(page, [40, 40, 80, 80]);
    expect(await stands()).toEqual([x + 40, y + 30]);
    await click(page, [0.1, 0.1]);
    expect(await frame(page).count()).toBe(0);
    // With the hand, Enter makes nothing.
    await page.keyboard.press("Enter");
    expect(await rows(page)).toEqual(["Rectangle"]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("on a phone all six tools are in sight, and a finger with the hand moves the photo and not a mark", async () => {
    for (const width of [390, 360]) {
      const { page, errors } = await open({ ...phone, viewport: { width, height: 844 } });
      const tiles = await page.locator(".luma-mark-tools > *").all();
      expect(tiles.length).toBe(6);
      for (const tile of tiles) {
        const box = await boxOf(page, tile);
        expect([width, box.width >= touchTargetMin, box.height >= touchTargetMin]).toEqual([width, true, true]);
        expect([width, box.x >= 0, box.x + box.width <= width]).toEqual([width, true, true]);
      }
      const { swipe, tap } = fingers(page);
      await chooseShape(page, "Heart");
      const reached = async (name: RegExp) => {
        const box = await boxOf(page, button(page, name));
        expect([width, String(name), box.width >= touchTargetMin, box.height >= touchTargetMin]).toEqual([width, String(name), true, true]);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
      };
      await reached(/^Line color: /);
      await reached(/^Fill color: /);
      await button(page, /^Fill color: /).tap();
      await page.getByRole("dialog", { name: "Fill color" }).getByRole("button", { name: "Blue" }).tap();
      await button(page, "Fill color: Blue").waitFor();
      await swipe([0.3, 0.3], [0.7, 0.7]);
      await shownColors(page, [[0.5, 0.5]], ["blue"]);
      await choose(page, "Hand");
      const before = await boxOf(page, page.locator(".luma-marks"));
      await swipe([0.5, 0.5], [0.6, 0.6]);
      const after = await boxOf(page, page.locator(".luma-marks"));
      expect(after.x - before.x).toBeGreaterThan(10);
      expect(after.y - before.y).toBeGreaterThan(10);
      expect(await frame(page).count()).toBe(0);
      await shownColors(page, [[0.5, 0.5]], ["blue"]);
      await tap([0.5, 0.5]);
      expect(await frame(page).getAttribute("aria-label")).toBe("Selected: Heart");
      await choose(page, "Text");
      await reached(/^Font: /);
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  test("the menu of the shapes works with the keyboard, and the tool keeps the shape", async () => {
    const { page, errors } = await open();
    const tool = button(page, /^(Shape )?Shape: /);
    await tool.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitemradio", { name: "Rectangle", exact: true }).waitFor();
    for (let press = 0; press < 3; press++) await page.keyboard.press("ArrowDown");
    await page.locator('[role="menuitemradio"]:focus', { hasText: "Star" }).waitFor();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitemradio").first().waitFor({ state: "detached" });
    expect(await tool.textContent()).toContain("Star, chosen");
    // The button has the focus again, where Enter opens the menu. On the photo, it places the shape.
    await page.locator(".luma-stage").focus();
    await page.keyboard.press("Enter");
    expect(await rows(page)).toEqual(["Star"]);
    expect(await focused(page)).toBe("Selected: Star");
    // Escape closes only the menu.
    await tool.click();
    await page.keyboard.press("Escape");
    await page.getByRole("menuitemradio").first().waitFor({ state: "detached" });
    expect(await page.evaluate(() => window.host.closed)).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("line and fill are two colors, one of them can be missing, and a filled shape is selected by its area", async () => {
    const { page, errors } = await open();
    const part = (title: string, name: string) => page.getByRole("radiogroup", { name: title }).getByRole("radio", { name, exact: true });
    const pick = (title: string, name: string) => part(title, name).check({ force: true });
    const chosen = async () => {
      const names = [];
      for (const title of ["Line color", "Fill color"])
        names.push(
          await page
            .getByRole("radiogroup", { name: title })
            .locator("input:checked")
            .evaluate((input) => input.closest("label")?.textContent || input.getAttribute("aria-label")),
        );
      return names.map((name) => name?.trim());
    };
    await page.keyboard.press("s");
    await choose(page, "Extra bold");
    expect(await chosen()).toEqual(["Red", "None"]);
    await drag(page, [0.2, 0.2], [0.8, 0.8]);
    const spots: Place[] = [
      [0.5, 0.2],
      [0.5, 0.5],
    ];
    await shownColors(page, spots, ["red", "white"]);
    await click(page, [0.5, 0.5]);
    expect(await frame(page).count()).toBe(0);
    await click(page, [0.5, 0.2]);
    await pick("Fill color", "Blue");
    await shownColors(page, spots, ["red", "blue"]);
    await pick("Line color", "None");
    await shownColors(page, spots, ["blue", "blue"]);
    // Without a line there is nothing for the size to change, so it says so.
    expect(await option(page, "Fine").isDisabled()).toBe(true);
    // Taking away the last color hands it over to the other part, in the same step.
    await pick("Fill color", "None");
    expect(await chosen()).toEqual(["Blue", "None"]);
    await shownColors(page, spots, ["blue", "white"]);
    expect(await option(page, "Fine").isDisabled()).toBe(false);
    await pick("Line color", "None");
    expect(await chosen()).toEqual(["None", "Blue"]);
    await shownColors(page, spots, ["blue", "blue"]);
    // Every change was one step.
    for (const colors of [
      ["blue", "white"],
      ["blue", "blue"],
      ["red", "blue"],
      ["red", "white"],
    ]) {
      await button(page, "Undo").click();
      await shownColors(page, spots, colors);
    }
    for (let step = 0; step < 4; step++) await button(page, "Redo").click();
    await page.keyboard.press("Escape");
    expect(await frame(page).count()).toBe(0);
    await click(page, [0.5, 0.5]);
    expect(await frame(page).getAttribute("aria-label")).toBe("Selected: Rectangle");
    // The next shape begins with the values used last.
    await page.keyboard.press("Escape");
    await chooseShape(page, "Ellipse");
    await drag(page, [0.82, 0.82], [0.98, 0.98]);
    await shownColors(page, [[0.9, 0.9]], ["blue"]);
    expect(await rows(page)).toEqual(["Ellipse", "Rectangle"]);
    await save(page);
    expect((await look(page, "file", [...spots, [0.9, 0.9]])).colors).toEqual(["blue", "blue", "blue"]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("another font changes the selected text in one step, and each name stands in its own font", async () => {
    const { page, errors } = await open();
    await takeText(page);
    await click(page, [0.2, 0.4]);
    await page.keyboard.insertText("Größe äöü ß €");
    await page.keyboard.press("Enter");
    const wide = async () => {
      await settled(page);
      return Math.round((await frame(page).boundingBox())!.width);
    };
    const plain = await wide();
    await button(page, "Font: Plain").click();
    const names = page.getByRole("dialog", { name: "Font" }).getByRole("button");
    await fontsArrived(page, 6);
    const families = await names.evaluateAll((names) =>
      names
        .filter((name) => name.hasAttribute("aria-pressed"))
        .map((name) => getComputedStyle(name).fontFamily.split(",")[0]!.replaceAll('"', "")),
    );
    expect(families).toEqual(["Plain", "Serif", "Mono", "Handwriting", "Marker", "Headline"].map((name) => `Luma ${name}`));
    await names.filter({ hasText: "Handwriting" }).click();
    await button(page, "Font: Handwriting").waitFor();
    const narrow = await wide();
    expect(narrow).toBeLessThan(plain * 0.9);
    await page.keyboard.press("Control+z");
    expect(await wide()).toBe(plain);
    await page.keyboard.press("Control+Shift+Z");
    expect(await wide()).toBe(narrow);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a font that cannot be loaded is said, keeps the text and its font, and can be tried again", async () => {
    const { page, errors } = await open();
    const blocked = (url: URL) => url.pathname.includes("anton");
    await page.route(blocked, (route) => route.abort());
    await takeText(page);
    await click(page, [0.2, 0.4]);
    await page.keyboard.insertText("Größe");
    await page.keyboard.press("Enter");
    const { ink } = await look(page);
    await button(page, "Font: Plain").click();
    await page.getByText("Some fonts could not be loaded.").waitFor();
    await page.getByRole("dialog", { name: "Font" }).getByRole("button", { name: "Headline", exact: true }).click();
    await page.getByText("The font “Headline” could not be loaded.").waitFor();
    expect(await rows(page)).toEqual(["“Größe”"]);
    expect((await look(page)).ink).toEqual(ink);
    await button(page, "Try again").click();
    await page.getByText("The font “Headline” could not be loaded.").waitFor();
    await page.unroute(blocked);
    await button(page, "Try again").click();
    await page.getByText("could not be loaded").waitFor({ state: "hidden" });
    await fontArrived(page, "Headline");
    // The picture is drawn once more after the file is there. Without that, this waits until the test's own timeout.
    while (String((await look(page)).ink) === String(ink)) await Bun.sleep(50);
    // It was one step, although it took three tries.
    await button(page, "Undo").click();
    await button(page, "Font: Plain").waitFor();
    // Only the files say that they were blocked.
    expect(errors.filter((error) => !/load|ERR_FAILED|blocked/i.test(error))).toEqual([]);
    await page.close();
  });

  /** A finished text "Hello", and how a person opens it again and presses something in the panel. */
  const withOpenText = async (options: Parameters<typeof open>[0]) => {
    const { page, errors } = await open(options);
    const field = page.getByRole("textbox", { name: "Text on the picture" });
    const tile = (name: string) =>
      page
        .locator(".luma-mark-look [role=radiogroup] > *")
        .filter({ has: option(page, name) })
        .first();
    /** Presses as a person does, who holds the button for a moment, and says how far the part moved until they let go. */
    const press = async (part: Locator) => {
      await part.scrollIntoViewIfNeeded();
      const { x, y, width, height } = await boxOf(page, part);
      await page.mouse.move(x + width / 2, y + height / 2);
      await page.mouse.down();
      await Bun.sleep(80);
      const held = await boxOf(page, part);
      await page.mouse.up();
      return [Math.round(held.x - x), Math.round(held.y - y)];
    };
    let words = "Hello";
    await takeText(page);
    await click(page, [0.1, 0.4]);
    await page.keyboard.insertText(words);
    await page.keyboard.press("Enter");
    const openAnd = async (letter: string) => {
      await row(page, `“${words}”`).click();
      await page.keyboard.press("Enter");
      await field.waitFor();
      // At once, the panel is about this text and not about the tool.
      const ofText = [button(page, /^Font: /), page.getByRole("radiogroup", { name: "Color", exact: true })];
      const ofShape = [button(page, /^(Line|Fill) color: /), page.getByRole("radiogroup", { name: /^(Line|Fill) color$/ })];
      expect(await Promise.all([...ofText, ...ofShape].map((part) => part.count()))).toEqual([1, 1, 0, 0]);
      await page.keyboard.type(letter);
      words += letter;
    };
    const isSelected = () => button(page, `Selected: “${words}”`).waitFor();
    return { page, errors, field, tile, press, openAnd, isSelected };
  };
  const tools = [
    ["the hand and the pen", "hp"],
    ["the marker and the arrow", "ma"],
    ["a shape and text", "st"],
  ] as const;
  test.each(tools.flatMap(([names, keys]) => [["1440 px", names, keys, {}] as const, ["390 px", names, keys, phone] as const]))(
    "one press in the panel changes a text that is open, and nothing moves under it: %s, %s",
    async (_width, _names, keys, options) => {
      const { page, errors, tile, press, openAnd, isSelected } = await withOpenText(options);
      for (const [index, tool] of [...keys].entries()) {
        const [color, size, font] = index % 2 ? (["Red", "Medium", "Monospace"] as const) : (["Blue", "Bold", "Serif"] as const);
        await page.keyboard.press("Escape");
        await page.keyboard.press(tool);
        for (const name of [color, size]) {
          await openAnd(tool);
          expect([tool, name, await option(page, name).isChecked()]).toEqual([tool, name, false]);
          expect([tool, name, await press(tile(name))]).toEqual([tool, name, [0, 0]]);
          await isSelected();
          expect([tool, name, await option(page, name).isChecked()]).toEqual([tool, name, true]);
        }
        await openAnd(tool);
        expect([tool, await press(button(page, /^Font: /))]).toEqual([tool, [0, 0]]);
        await page.getByRole("dialog", { name: "Font" }).getByRole("button", { name: font, exact: true }).click();
        await button(page, `Font: ${font}`).waitFor();
        await isSelected();
      }
      expect(errors).toEqual([]);
      await page.close();
    },
  );

  test("a tap in the panel changes a text that is open, and one without its words goes away without moving the panel", async () => {
    const { page, errors, field, tile, press, openAnd, isSelected } = await withOpenText(phone);
    await page.keyboard.press("h");
    await openAnd("!");
    await tile("Green").tap();
    await isSelected();
    expect(await option(page, "Green").isChecked()).toBe(true);
    // The words are one step, and the color is another one.
    await button(page, "Undo").click();
    await isSelected();
    expect(await option(page, "Red").isChecked()).toBe(true);
    await openAnd("?");
    await field.fill("");
    expect(await press(tile("Black"))).toEqual([0, 0]);
    expect([await rows(page), await option(page, "Black").isChecked()]).toEqual([[], true]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the sentence below the tools takes the same room whatever it says, in both languages", async () => {
    for (const lang of ["en", "de"]) {
      const { page, errors } = await open({ lang });
      const heights: Record<string, number> = {};
      const hint = page.locator(".luma-mark-tools + .luma-hint");
      const measure = async () => {
        heights[await hint.innerText()] = (await boxOf(page, hint)).height;
      };
      for (const tool of ["h", "t", "a"]) {
        await page.keyboard.press(tool);
        await measure();
      }
      await page.keyboard.press("Enter");
      await measure();
      expect([lang, Object.keys(heights).length, new Set(Object.values(heights)).size]).toEqual([lang, 4, 1]);
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  /** Two texts, and fonts that arrive only when the test says so. */
  const withLateFonts = async () => {
    const { page, errors } = await open();
    const field = page.getByRole("textbox", { name: "Text on the picture" });
    const files = { Serif: "lora", Mono: "geist-mono", Handwriting: "caveat", Marker: "permanent-marker", Headline: "anton" };
    type Late = keyof typeof files;
    const gates = Object.fromEntries(Object.entries(files).map(([name, file]) => [name, { file, ...Promise.withResolvers<void>() }]));
    for (const { file, promise } of Object.values(gates))
      await page.route(
        (url) => url.pathname.includes(file),
        async (route) => {
          await promise;
          await route.fallback();
        },
      );
    const arrive = async (name: Late) => {
      gates[name]!.resolve();
      await fontArrived(page, name);
      await settled(page);
    };
    const labels: Partial<Record<Late, string>> = { Mono: "Monospace", Marker: "Felt-tip pen" };
    const pick = async (name: Late) => {
      await button(page, /^Font: /).click();
      await page
        .getByRole("dialog", { name: "Font" })
        .getByRole("button", { name: labels[name] ?? name, exact: true })
        .click();
    };
    const family = () => field.evaluate((field) => getComputedStyle(field).fontFamily.split(",")[0]!.replaceAll('"', ""));
    const openText = async (words: string) => {
      await row(page, `“${words}”`).click();
      await page.keyboard.press("Enter");
      await field.waitFor();
    };
    await choose(page, "Black");
    for (const [place, words] of [
      [[0.2, 0.8], "Other"],
      [[0.2, 0.3], "Hello you"],
    ] as const) {
      await takeText(page);
      await click(page, place);
      await page.keyboard.insertText(words);
      await page.keyboard.press("Enter");
    }
    await page.keyboard.press("h");
    await row(page, "“Hello you”").click();
    return { page, errors, field, arrive, pick, family, openText };
  };

  test("a font that arrives late is that of its text, also while the person writes in it", async () => {
    const { page, errors, field, arrive, pick, family, openText } = await withLateFonts();
    /** The finished text stands where the person saw it in the field. */
    const finishInPlace = async (name: string) => {
      const { box } = await letters(page);
      await page.keyboard.press("Enter");
      await standsAt(page, box, name);
    };
    const all = async () => (await rows(page)).map((name) => name.replace(/[“”]/g, "")).join(", ");

    // The person goes on writing. The field takes the font, keeps the words and the caret, and the next letter keeps the font.
    await pick("Serif");
    await openText("Hello you");
    await page.keyboard.type(" and");
    expect(await family()).toBe("Luma Plain");
    await arrive("Serif");
    expect([await family(), await field.inputValue(), await focused(page)]).toEqual(["Luma Serif", "Hello you and", "Text on the picture"]);
    await finishInPlace("without another letter");
    await openText("Hello you and");
    await page.keyboard.type(" me");
    expect(await family()).toBe("Luma Serif");
    await finishInPlace("with more letters");
    await button(page, "Font: Serif").waitFor();
    // The font is one step, and it came before the words.
    await button(page, "Undo").click();
    await button(page, "Undo").click();
    expect([await all(), await button(page, "Font: Serif").count()]).toEqual(["Hello you, Other", 1]);
    await button(page, "Undo").click();
    expect([await all(), await button(page, "Font: Plain").count()]).toEqual(["Hello you, Other", 1]);

    // Escape takes back the words and not the font.
    await pick("Mono");
    await openText("Hello you");
    await page.keyboard.type(" too");
    await arrive("Mono");
    await page.keyboard.type("!");
    expect(await family()).toBe("Luma Mono");
    await page.keyboard.press("Escape");
    expect([await all(), await button(page, "Font: Monospace").count()]).toEqual(["Hello you, Other", 1]);

    // The font comes while the field is empty.
    await pick("Handwriting");
    await openText("Hello you");
    await field.fill("");
    await arrive("Handwriting");
    expect(await family()).toBe("Luma Handwriting");
    await page.keyboard.type("Bye");
    await finishInPlace("with other words");
    expect([await all(), await button(page, "Font: Handwriting").count()]).toEqual(["Bye, Other", 1]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a font that arrives late is that of its text, also during a drag and in another area", async () => {
    const { page, errors, arrive, pick, family, openText } = await withLateFonts();
    const isWrittenIn = async (words: string, font: string) => {
      await openText(words);
      expect([words, await family()]).toEqual([words, `Luma ${font}`]);
      await page.keyboard.press("Enter");
    };
    // Two texts wait for a font each. The first one comes during a drag, which goes on.
    await pick("Headline");
    await row(page, "“Other”").click();
    await pick("Marker");
    await row(page, "“Hello you”").click();
    const { x, y, width, height } = await boxOf(page, frame(page));
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + 40, y + height / 2 + 40, { steps: 4 });
    await arrive("Headline");
    await page.mouse.move(x + width / 2 + 80, y + height / 2 + 80, { steps: 4 });
    await page.mouse.up();
    await button(page, "Font: Headline").waitFor();
    const moved = await boxOf(page, frame(page));
    expect([Math.round(moved.x - x), Math.round(moved.y - y)]).toEqual([80, 80]);

    // The other one comes while the person looks at another area.
    await page.keyboard.press("2");
    await arrive("Marker");
    await page.keyboard.press("3");
    await isWrittenIn("Other", "Marker");
    await isWrittenIn("Hello you", "Headline");
    expect(errors).toEqual([]);
    await page.close();
  });

  test("under the rules of the tools website, a page loads a font only when a person needs it", async () => {
    // The page of the test fetches its photo, so it may also reach its own server.
    const policy =
      "default-src 'self'; font-src 'self' data:; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self'";
    const { page, errors, requests } = await host.open(browser, {}, { policy });
    const fonts = () =>
      requests.filter((name) => name.endsWith(".woff2") && !name.startsWith("icon-font/")).map((name) => name.replace(/-latin.*/, ""));
    await button(page, "Edit the photo").click();
    await page.locator(".luma-picture canvas").first().waitFor();
    await page.keyboard.press("3");
    await page.locator(".luma-marks").waitFor();
    await page.keyboard.press("s");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(fonts()).toEqual([]);
    await takeText(page);
    expect(fonts()).toEqual(["onest"]);
    await button(page, "Font: Plain").click();
    await fontsArrived(page, 6);
    expect(fonts().toSorted()).toEqual(["anton", "caveat", "geist-mono", "lora", "onest", "permanent-marker"]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("in a dialog, Escape takes back the text and the selection before it closes anything", async () => {
    const { page, errors } = await open({}, { place: "dialog" });
    const editor = page.locator(".luma-editor");
    const question = page.getByRole("dialog", { name: "Save changes?" });
    const field = page.getByRole("textbox", { name: "Text on the picture" });
    await page.keyboard.press("s");
    await drag(page, [0.2, 0.2], [0.6, 0.6]);
    await takeText(page);
    await click(page, [0.3, 0.8]);
    await page.keyboard.type("Hello");
    await page.keyboard.press("Escape");
    expect(await rows(page)).toEqual(["Rectangle"]);
    expect([await field.count(), await question.count()]).toEqual([0, 0]);
    // What is open in the editor closes first, and the mark stays selected.
    await row(page, "Rectangle").click();
    const panel = page.getByRole("dialog", { name: "Keyboard shortcuts", exact: true });
    await button(page, "Keyboard shortcuts").click();
    await panel.waitFor();
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    expect(await frame(page).count()).toBe(1);
    await page.keyboard.press("Escape");
    expect([await frame(page).count(), await question.count()]).toEqual([0, 0]);
    // The next one means the dialog, and it asks because of the rectangle.
    await page.keyboard.press("Escape");
    await question.waitFor();
    await page.keyboard.press("Escape");
    await question.waitFor({ state: "hidden" });
    await save(page);
    await row(page, "Rectangle").click();
    // A key that is held clears the selection and does not go on to the dialog.
    await page.keyboard.down("Escape");
    await page.keyboard.down("Escape");
    await page.keyboard.up("Escape");
    await settled(page);
    expect([await frame(page).count(), await question.count(), await editor.count()]).toEqual([0, 0, 1]);
    await page.keyboard.press("Escape");
    await editor.waitFor({ state: "detached" });
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the line between before and after moves in every area that has it, and draws nothing", async () => {
    const { page, errors } = await open();
    await page.keyboard.press("s");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Shift+O");
    const grip = page.getByRole("slider", { name: "Line between before and after" });
    const middle = async () => {
      await settled(page);
      const { x, y, width, height } = (await grip.boundingBox())!;
      return { x: x + width / 2, y: y + height / 2 };
    };
    // The rectangle is selected at first, so its frame lies around the grip as well.
    for (const key of ["", "2", "3"]) {
      if (key) await page.keyboard.press(key);
      for (const way of [128, -128]) {
        const { x, y } = await middle();
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + way, y, { steps: 4 });
        await page.mouse.up();
        expect([key, Math.round((await middle()).x - x)]).toEqual([key, way]);
      }
    }
    expect(await rows(page)).toEqual(["Rectangle"]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("marks stay on their place of the photo through crop, turns and zoom, and the file looks like the preview", async () => {
    const { page, errors } = await open();
    await page.keyboard.press("s");
    await drag(page, [0.4, 0.4], [0.6, 0.6]);
    await page.keyboard.press("1");
    await page.keyboard.press("r");
    await button(page, "Mirror").click();
    await page.getByRole("radio", { name: "1:1" }).check({ force: true });
    await page.keyboard.press("2");
    await page.getByRole("radio", { name: "Mono", exact: true }).check({ force: true });
    await page.keyboard.press("3");
    // 600 × 800 pixels, of which the crop shows 600 × 600: the rectangle is 120 × 160 pixels in the middle.
    await shows(page, [40, 37, 60, 63], 2);
    // Zoomed in, a mark lands where the pointer is.
    await page.keyboard.press("Shift+Digit0");
    await page.keyboard.press("a");
    await drag(page, [0.3, 0.2], [0.7, 0.2]);
    await shows(page, [30, 18, 70, 63], 2);
    await click(page, [0.5, 0.2]);
    await settled(page);
    const held = (await frame(page).boundingBox())!;
    const [left, top] = await on(page, [0.3, 0.2]);
    expect(Math.abs(held.x - left)).toBeLessThan(14);
    expect(Math.abs(held.y + held.height / 2 - top)).toBeLessThan(3);
    // Text is upright on a photo that is turned and mirrored.
    await takeText(page);
    await click(page, [0.2, 0.75]);
    await page.keyboard.type("Way out");
    await settled(page);
    const written = (await page.getByRole("textbox").boundingBox())!;
    await page.keyboard.press("Enter");
    await settled(page);
    const wide = (await frame(page).boundingBox())!;
    expect(Math.abs(wide.x + 6 - written.x)).toBeLessThan(3);
    expect(wide.width).toBeGreaterThan(wide.height * 1.5);
    await save(page);
    const [preview, file] = [await look(page), await look(page, "file")];
    for (const [side, share] of preview.ink!.entries()) expect(Math.abs(share - file.ink![side]!)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("beside the picture a drag still moves the photo, and comparing shows it without marks", async () => {
    const { page, errors } = await open();
    await page.keyboard.press("a");
    await drag(page, [0.2, 0.7], [0.7, 0.3]);
    await settled(page);
    const before = (await page.locator(".luma-marks").boundingBox())!;
    await page.mouse.move(before.x + before.width / 2, before.y - 20);
    await page.mouse.down();
    await page.mouse.move(before.x + before.width / 2 + 60, before.y - 20, { steps: 3 });
    await page.mouse.up();
    await settled(page);
    expect(Math.round((await page.locator(".luma-marks").boundingBox())!.x - before.x)).toBe(60);
    expect(await rows(page)).toEqual(["Arrow"]);
    await page.keyboard.down("o");
    await page.locator(".luma-before canvas").first().waitFor();
    await settled(page);
    const colors = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>(".luma-before canvas")!;
      const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
      return new Set(new Uint32Array(data.buffer)).size;
    });
    expect(colors).toBe(1);
    await page.keyboard.up("o");
    expect(errors).toEqual([]);
    await page.close();
  });

  test("every row can be reached in a low place, before and after the caller refused a file", async () => {
    const { page, errors } = await open({ viewport: { width: 1000, height: 600 } });
    await page.keyboard.press("a");
    for (let mark = 0; mark < 10; mark++) await drag(page, [0.05 + mark * 0.09, 0.2], [0.1 + mark * 0.09, 0.8]);
    const hiddenRows = async () => {
      await settled(page);
      return page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".luma-layers .k2-row")].flatMap((row) => {
          row.scrollIntoView({ block: "nearest" });
          const { left, top, width, height } = row.getBoundingClientRect();
          return [0.1, 0.9].every((share) => row.contains(document.elementFromPoint(left + width * 0.3, top + height * share)))
            ? []
            : [row.textContent];
        }),
      );
    };
    expect((await rows(page)).length).toBe(10);
    expect(await hiddenRows()).toEqual([]);
    await page.evaluate(() => {
      window.host.answer = "refuse";
    });
    await page.keyboard.press("Control+s");
    await button(page, "Try again").waitFor();
    expect(await hiddenRows()).toEqual([]);
    expect((await rows(page)).length).toBe(10);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("on a phone a finger draws, selects, moves and reaches every row", async () => {
    const { page, errors } = await open(phone);
    const { touch, swipe, tap } = fingers(page);
    const place = await page.locator(".luma-marks").boundingBox();
    await chooseShape(page, "Rectangle");
    for (let index = 0; index < 5; index++) await swipe([0.05 + index * 0.15, 0.1], [0.15 + index * 0.15, 0.3]);
    await swipe([0.2, 0.5], [0.6, 0.9]);
    expect((await rows(page)).length).toBe(6);
    await shows(page, [5, 10, 75, 90], 2);
    // A second finger means the photo and takes the drawing back.
    await touch("down", [0.2, 0.4]);
    await touch("move", [0.5, 0.45]);
    await touch("down", [0.8, 0.8], 2);
    await touch("up", [0.8, 0.8], 2);
    await touch("up", [0.5, 0.45]);
    expect((await rows(page)).length).toBe(6);
    // A tap near a line is enough, and its row comes into sight.
    const list = page.locator(".luma-layers-list");
    expect(await list.evaluate((element) => element.scrollTop)).toBe(0);
    await tap([0.05, 0.2]);
    expect(await frame(page).getAttribute("aria-label")).toBe("Selected: Rectangle 1");
    expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
    await tap([0.5, 0.97]);
    await tap([0.2, 0.7]);
    await swipe([0.4, 0.7], [0.5, 0.7]);
    await shows(page, [5, 10, 75, 90], 2);
    await shownColors(
      page,
      [
        [0.3, 0.7],
        [0.7, 0.7],
      ],
      ["red", "red"],
    );
    // The handles are as large as a finger, and the photo has not moved.
    for (const corner of await page.locator(".luma-mark-corner").all())
      expect((await corner.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    expect(await page.locator(".luma-marks").boundingBox()).toEqual(place);
    expect(errors).toEqual([]);
    await page.close();
  });
});

declare global {
  interface Window {
    /** What each finger of the test pressed. */
    held?: Map<number, Element>;
  }
}
