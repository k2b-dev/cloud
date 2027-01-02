import { expect, test } from "bun:test";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Locator, Page } from "playwright";
import { settled } from "../../../../../../../packages/ui/test/browser";
import { shoot, threadServer, visit } from "./agent-threads.browser.test-fixture";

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
    await visit({ width }, async (page) => {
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

      if (width === 1440) {
        await link.evaluate((element) => element.blur());
        await row.hover();
        const hovered = await look();
        expect(hovered.lines).toEqual([surface]);
        expect([hovered.ends[0], hovered.ends[3]]).toEqual([surface, surface]);
        expect(hovered.ends[1]).toBe(hovered.ends[2]!);
        expect([surface, focused.ends[1]]).not.toContain(hovered.ends[1]);
        await shoot(page, "hover");
      }
    });
}, 40_000);

/** The control with the focus, its frame, and what cuts the frame. */
const controlsOf = (page: Page) =>
  page.evaluate(async () => {
    type Box = { left: number; top: number; right: number; bottom: number };
    const round = ({ left, top, right, bottom }: Box) => [left, top, right, bottom].map((value) => Math.round(value * 2) / 2);
    const active = document.activeElement as HTMLElement;
    const area = active.closest<HTMLElement>(".at, .k2-pager")!;
    const near: HTMLElement[] = [active, ...active.querySelectorAll<HTMLElement>("*")];
    for (let at = active.parentElement; at && area.contains(at) && at !== area; at = at.parentElement) near.push(at);
    const frameOf = (element: HTMLElement): Box | null => {
      const style = getComputedStyle(element);
      if (style.outlineStyle === "none" || !Number.parseFloat(style.outlineWidth)) return null;
      const out = Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth);
      const box = element.getBoundingClientRect();
      return { left: box.left - out, top: box.top - out, right: box.right + out, bottom: box.bottom + out };
    };
    const framed = near.find((element) => frameOf(element));
    const frame = framed ? frameOf(framed)! : null;
    const cut: string[] = [];
    if (framed && frame)
      for (let at = framed.parentElement; at; at = at.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(at);
        const box = at.getBoundingClientRect();
        if (overflowX !== "visible" && (frame.left < box.left - 0.1 || frame.right > box.right + 0.1)) cut.push(`${at.className} x`);
        if (overflowY !== "visible" && (frame.top < box.top - 0.1 || frame.bottom > box.bottom + 0.1)) cut.push(`${at.className} y`);
      }
    return { name: active.getAttribute("aria-label") ?? active.innerText.split("\n")[0], frame: frame && round(frame), cut };
  });

test("every control that Tab reaches shows its whole focus frame", async () => {
  for (const width of WIDTHS)
    for (const at of width === 1440 ? ["/today-2"] : ["", "/today-2"])
      await visit({ width, at }, async (page) => {
        const seen: { name: string | null | undefined; frame: number[] | null; cut: string[] }[] = [];
        const controls = page.locator(".at, .k2-pager").locator("a[href], button, input").filter({ visible: true });
        const count = await controls.count();
        // From the first control with Tab alone, so that the browser shows every frame.
        await controls.first().focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        for (let turn = 0; turn < 120 && seen.length < count; turn++) {
          if (await page.evaluate(() => !!document.activeElement?.closest(".at, .k2-pager"))) {
            await settled(page);
            seen.push(await controlsOf(page));
          }
          await page.keyboard.press("Tab");
        }
        expect(seen.map(({ name }) => name)).toHaveLength(count);
        expect(seen.filter(({ frame, cut }) => !frame || cut.length)).toEqual([]);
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
