import { expect, test } from "bun:test";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Locator, Page } from "playwright";
import { settled } from "../../../../../../../packages/ui/test/browser";
import { exampleThreads, shoot, threadServer, visit } from "./agent-threads.browser.test-fixture";

// The edges of the list and the frames of its controls, measured in the browser: with the mouse, with the keyboard, on a
// wide screen and on a phone.

const WIDTHS = [1440, 390] as const;

/** The colors of the page at these points, from one picture of it. */
const colorsAt = async (page: Page, points: { x: number; y: number }[]): Promise<string[]> => {
  const picture = (await page.screenshot()).toString("base64");
  return page.evaluate(
    async ({ picture, points }) => {
      const bytes = Uint8Array.from(atob(picture), (letter) => letter.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
      canvas.drawImage(image, 0, 0);
      const scale = image.width / window.innerWidth;
      return points.map(({ x, y }) =>
        [...canvas.getImageData(Math.floor(x * scale), Math.floor(y * scale), 1, 1).data.slice(0, 3)].join(" "),
      );
    },
    { picture, points },
  );
};

const boxOf = async (locator: Locator) => (await locator.boundingBox())!;

test("the list is at most 820 px wide, with 28 px beside it, and 20 px where its room is narrow", async () => {
  const room = (page: Page) =>
    page.locator(".at").evaluate((area) => {
      const outer = area.getBoundingClientRect();
      const head = area.querySelector(".at-head")!.getBoundingClientRect();
      const bar = area.querySelector(".at-bar")!.getBoundingClientRect();
      const row = area.querySelector(".at-row")!.getBoundingClientRect();
      const left = [head, bar].map((box) => box.left - outer.left);
      const right = [head, bar].map((box) => outer.right - box.right);
      // The words of a row start at the edge, so its ground reaches 8 px past it.
      return {
        width: head.width,
        left: [...left, row.left + 8 - outer.left],
        right: [...right, outer.right - row.right + 8],
        outer: outer.width,
      };
    });
  for (const [width, at] of [
    [1440, ""],
    [1440, "/wait-1"],
    [390, ""],
  ] as const)
    await visit({ width, at }, async (page) => {
      const { width: words, left, right, outer } = await room(page);
      const beside = outer < 900 ? 20 : 28;
      const edge = Math.max(beside, (outer - 820) / 2);
      for (const side of [...left, ...right]) expect(Math.abs(side - edge)).toBeLessThanOrEqual(0.5);
      expect(words).toBeLessThanOrEqual(820);
      if (width === 1440 && !at) expect(words).toBe(820);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect(layout.problems).toEqual([]);
    });
}, 40_000);

test("the ground and the focus frame of a row are one box with 8 px of air, and no line runs through it", async () => {
  for (const width of WIDTHS)
    await visit({ width, touch: false }, async (page) => {
      const row = page.locator(".at-row").filter({ hasText: "Compare three suppliers" });
      const link = row.getByRole("link");
      const box = await boxOf(row);
      const middle = box.y + box.height / 2;
      const inside = [box.x + 20, box.x + box.width / 2, box.x + box.width - 20];
      const points = [
        ...inside.map((x) => ({ x, y: box.y - 0.5 })),
        ...inside.map((x) => ({ x, y: box.y + box.height + 0.5 })),
        // just outside and just inside of the left and the right end
        { x: box.x - 1.5, y: middle },
        { x: box.x + 1.5, y: middle },
        { x: box.x + box.width - 2, y: middle },
        { x: box.x + box.width + 1.5, y: middle },
      ];
      const look = async () => {
        await settled(page);
        const colors = await colorsAt(page, points);
        return { lines: [...new Set(colors.slice(0, 6))], ends: colors.slice(6) };
      };

      await page.mouse.move(0, 0);
      const quiet = await look();
      const surface = quiet.ends[0]!;
      expect(quiet.ends).toEqual([surface, surface, surface, surface]);
      // Without this, the test below would not see a line at all.
      expect(quiet.lines.length).toBe(1);
      expect(quiet.lines).not.toContain(surface);

      const air = await row.evaluate((element) => {
        const own = element.getBoundingClientRect();
        const dot = element.querySelector(".at-dot")!.getBoundingClientRect();
        const time = element.querySelector(".at-time")!.getBoundingClientRect();
        return [dot.left - own.left, own.right - time.right];
      });
      expect(air).toEqual([8, 8]);

      await page.locator(".at-row").filter({ hasText: "Reply to Ben" }).getByRole("link").focus();
      await page.keyboard.press("Tab");
      expect(await link.evaluate((element) => element === document.activeElement)).toBe(true);
      const focused = await look();
      expect(await boxOf(link)).toEqual(box);
      expect(focused.lines).toEqual([surface]);
      expect([focused.ends[0], focused.ends[3]]).toEqual([surface, surface]);
      expect(focused.ends[1]).toBe(focused.ends[2]!);
      expect(focused.ends[1]).not.toBe(surface);
      await shoot(page, `focus-${width}`);

      await link.evaluate((element) => element.blur());
      await row.hover();
      const hovered = await look();
      expect(hovered.lines).toEqual([surface]);
      expect([hovered.ends[0], hovered.ends[3]]).toEqual([surface, surface]);
      expect(hovered.ends[1]).toBe(hovered.ends[2]!);
      expect([surface, focused.ends[1]]).not.toContain(hovered.ends[1]);
      await shoot(page, `hover-${width}`);
    });
}, 40_000);

type Box = [left: number, top: number, right: number, bottom: number];
/**
 * How a control looks now: the grounds of its parts, the frame around it, and whether something cuts them. The boxes are
 * measured from the corner of the list, which scrolls.
 */
const lookOf = (control: Element) => {
  const area = control.closest(".at, .k2-pager")!;
  const parts = [control, ...control.querySelectorAll("*")];
  for (let part = control.parentElement; part && part !== area; part = part.parentElement) parts.push(part);
  const grounds: { color: string; box: Box; cut: boolean }[] = [];
  const corner = area.getBoundingClientRect();
  const fromCorner = ([left, top, right, bottom]: Box): Box => [
    left - corner.left,
    top - corner.top,
    right - corner.left,
    bottom - corner.top,
  ];
  let frame: { box: Box; cut: boolean } | null = null;
  const boxOfPart = (part: Element, out: number): Box => {
    const { left, top, right, bottom } = part.getBoundingClientRect();
    return [left - out, top - out, right + out, bottom + out];
  };
  const isCut = (part: Element, [left, top, right, bottom]: Box) => {
    for (let around = part.parentElement; around; around = around.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(around);
      const box = around.getBoundingClientRect();
      if (overflowX !== "visible" && (left < box.left - 0.1 || right > box.right + 0.1)) return true;
      if (overflowY !== "visible" && (top < box.top - 0.1 || bottom > box.bottom + 0.1)) return true;
    }
    return false;
  };
  for (const part of parts) {
    const { backgroundColor, outlineStyle, outlineWidth, outlineOffset, boxShadow } = getComputedStyle(part);
    grounds.push({ color: backgroundColor, box: fromCorner(boxOfPart(part, 0)), cut: isCut(part, boxOfPart(part, 0)) });
    // A frame is an outline, or a ring without blur around a field.
    const ring = /\) 0px 0px 0px ([\d.]+)px(?! inset)/.exec(boxShadow)?.[1];
    const out =
      outlineStyle !== "none" && Number.parseFloat(outlineWidth)
        ? Number.parseFloat(outlineWidth) + Number.parseFloat(outlineOffset)
        : ring;
    if (out === undefined || frame) continue;
    const box = boxOfPart(part, Number(out));
    frame = { box: fromCorner(box), cut: isCut(part, box) };
  }
  return { name: control.getAttribute("aria-label") || (control.textContent ?? "").slice(0, 30), grounds, frame };
};

test("every control shows its whole frame with the keyboard, and with the mouse a whole ground inside of it", async () => {
  // All of them stand on one page, so nothing loads while the test goes from one to the next.
  const few = exampleThreads().slice(0, 10);
  // In a narrow window the thread covers the list, so each has its own turn.
  for (const width of WIDTHS)
    for (const at of width === 1440 ? ["/today-2"] : ["", "/today-2"])
      await visit({ width, at, touch: false, server: threadServer(few) }, async (page) => {
        const controls = page.locator(".at, .k2-pager").locator("a[href], button, input").filter({ visible: true });
        const all = await controls.all();
        expect(all.length).toBeGreaterThanOrEqual(at && width === 390 ? 2 : few.length + 6);
        await page.mouse.move(0, 0);
        await settled(page);
        const quiet = await Promise.all(all.map((control) => control.evaluate(lookOf)));
        expect(quiet.filter(({ frame }) => frame)).toEqual([]);

        // From the first control on with the keys alone, so that the browser shows every frame.
        await all[0]!.focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        const frames = new Map<number, Box>();
        for (let turn = 0; turn < 100 && frames.size < all.length; turn++) {
          const index = await controls.evaluateAll((elements) => elements.indexOf(document.activeElement!));
          if (index >= 0) {
            await settled(page);
            const { name, frame } = await all[index]!.evaluate(lookOf);
            if (!frame || frame.cut) throw new Error(`${name} at ${width} px: ${frame ? "its frame is cut" : "it has no frame"}`);
            frames.set(index, frame.box);
          }
          await page.keyboard.press("Tab");
        }
        expect(frames.size).toBe(all.length);

        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        let rows = 0;
        for (const [index, control] of all.entries()) {
          await control.hover();
          await settled(page);
          const { name, grounds } = await control.evaluate(lookOf);
          const [left, top, right, bottom] = frames.get(index)!;
          for (const [part, ground] of grounds.entries()) {
            if (ground.color === quiet[index]!.grounds[part]!.color) continue;
            const inside = [ground.box[0] - left, ground.box[1] - top, right - ground.box[2], bottom - ground.box[3]];
            if (ground.cut || Math.min(...inside) < -0.5) throw new Error(`${name} at ${width} px: its ground leaves its frame, ${inside}`);
          }
          const row = await control.evaluate((element) => {
            const around = element.closest(".at-row");
            if (!around) return null;
            const own = around.getBoundingClientRect();
            const corner = element.closest(".at")!.getBoundingClientRect();
            const [first, last] = [around.querySelector(".at-dot")!, around.querySelector(".at-time")!].map((part) =>
              part.getBoundingClientRect(),
            );
            return {
              box: [own.left - corner.left, own.top - corner.top, own.right - corner.left, own.bottom - corner.top],
              air: [first!.left - own.left, own.right - last!.right],
            };
          });
          if (!row) continue;
          rows++;
          // The ground of a row is its box, and the frame is drawn inside of it.
          const round = (numbers: number[]) => numbers.map((number) => Math.round(number * 10) / 10);
          expect({ name, box: round(row.box), air: round(row.air) }).toEqual({ name, box: round([left, top, right, bottom]), air: [8, 8] });
        }
        expect(rows).toBe(at && width === 390 ? 0 : few.length);
      });
}, 60_000);

test("the pictures of the list at both widths", async () => {
  for (const width of WIDTHS)
    for (const [name, at, server] of [
      ["list", "", undefined],
      ["open", "/wait-1", undefined],
      ["no-threads", "", threadServer([])],
    ] as const)
      await visit({ width, at, server }, (page) => shoot(page, `${name}-${width}`));
}, 40_000);
