import { expect } from "bun:test";
import type { Locator } from "playwright";
import { settled } from "./browser";

/** A flush row inside a 24px gutter. Hover shades the inner half on both sides without moving its content. */
export async function expectRowHover(row: Locator) {
  const tab = row.page();
  await row.scrollIntoViewIfNeeded();
  await settled(tab);
  const columns = () => row.locator(":scope > *").evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().x));
  const before = await columns();
  expect(before.length).toBeGreaterThan(0);
  await row.hover();
  await settled(tab);
  expect(await columns()).toEqual(before);

  // Sample above the text. A cell's computed background cannot tell us where the tint actually ends.
  const box = await row.boundingBox();
  if (!box) throw new Error("Missing row");
  const strip = await tab.screenshot({ clip: { x: box.x - 20, y: box.y + 5, width: box.width + 40, height: 1 } });
  const colors = await tab.evaluate(async (png) => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Missing pixel buffer");
    ctx.drawImage(image, 0, 0);
    const pixel = (x: number) => [...ctx.getImageData(x, 0, 1, 1).data];
    return { outside: pixel(2), left: pixel(12), inside: pixel(32), right: pixel(image.width - 12), end: pixel(image.width - 2) };
  }, strip.toString("base64"));
  expect(colors.inside).not.toEqual(colors.outside);
  expect(colors.left).toEqual(colors.inside);
  expect(colors.right).toEqual(colors.inside);
  expect(colors.end).toEqual(colors.outside);
}
