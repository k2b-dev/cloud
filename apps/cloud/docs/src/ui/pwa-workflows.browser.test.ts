import { expect, test } from "bun:test";
import { qr } from "@k2b/stdlib/qr";
import { measureV2Layout } from "../../../../../packages/ui/src/v2/testing";
import { settled } from "../../../../../packages/ui/test/browser";
import { button, type Page, pwaFixture } from "./pwa-fixture";

const open = pwaFixture();
const tap = (page: Page, name: string) => button(page, name).tap();
const choose = (page: Page, name: RegExp) => page.getByRole("button", { name }).tap();

test("admission uses the same guest list for sample codes and manual search and counts a guest once", async () => {
  await open("flows.html#admission", 390, 844, async (page) => {
    await tap(page, "Scan ticket");
    await choose(page, /^Invalid ticket/);
    await page.getByRole("dialog").getByRole("alert").waitFor();
    await choose(page, /^Already admitted/);
    await page.getByRole("dialog", { name: "Already admitted" }).waitFor();
    expect(await button(page, "Admit").count()).toBe(0);
    await tap(page, "Scan next");
    await choose(page, /^New guest/);
    await page.getByRole("dialog", { name: "Ticket valid" }).waitFor();
    await tap(page, "Admit");
    await page.getByText("5 of 12 inside").waitFor();
    await tap(page, "Scan ticket");
    await choose(page, /^Already admitted/);
    await page.getByRole("dialog", { name: "Already admitted" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.getByRole("searchbox", { name: "Name or ticket number" }).tap();
    const search = page.getByRole("searchbox");
    await search.fill("E-1265");
    await tap(page, "Admit Nora Pfeil");
    await page.getByText("6 of 12 inside").waitFor();
    await tap(page, "Undo");
    await button(page, "Admit Nora Pfeil").waitFor();
    expect(await search.inputValue()).toBe("E-1265");
  });
}, 45000);

test("only a deliberate start asks for a camera, and every refusal keeps manual admission available", async () => {
  await open("flows.html#admission", 820, 1180, async (page) => {
    await page.evaluate(() => {
      let attempts = 0;
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia: async () => {
            attempts++;
            document.body.dataset.attempts = String(attempts);
            throw new DOMException(
              "Test camera",
              attempts === 1 ? "NotAllowedError" : attempts <= 7 ? "NotFoundError" : "NotReadableError",
            );
          },
        },
      });
    });
    const attempts = () => page.locator("body").getAttribute("data-attempts");
    await tap(page, "Scan ticket");
    await page.getByText("Start camera").waitFor();
    expect(await attempts()).toBeNull();
    await choose(page, /^Start camera/);
    await page.getByText(/Camera access was denied/).waitFor();
    expect(await attempts()).toBe("1");
    await choose(page, /^Retry camera/);
    await page.getByText(/No camera found/).waitFor();
    await choose(page, /^Retry camera/);
    await page.getByText(/camera is busy/).waitFor();
    await tap(page, "Guest list");
    await tap(page, "Admit Ada Kern");
    await page.getByText("5 of 12 inside").waitFor();
  });
}, 45000);

test("the scanner keeps its instructions, ticket result and next step together on phone and tablet", async () => {
  await open("flows.html#admission", 1008, 768, async (page) => {
    const dialog = page.getByRole("dialog");
    const font = (item: ReturnType<typeof button>) => item.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
    const check = async (action: string) => {
      await settled(page);
      const box = await dialog.boundingBox();
      const target = button(page, action);
      const rect = await target.boundingBox();
      if (!box || !rect) throw new Error("Missing dialog or action");
      expect(box.width).toBeLessThanOrEqual(480);
      expect(Math.abs(box.x + box.width / 2 - (page.viewportSize()?.width ?? 0) / 2)).toBeLessThan(1);
      expect(rect.height).toBeGreaterThanOrEqual(48);
      expect(await font(target)).toBeGreaterThanOrEqual(16);
      expect(await target.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect((await measureV2Layout(page, { root: "#view", columns: ".k2-dialog" })).problems).toEqual([]);
    };
    await page.evaluate(async (code) => {
      const picture = document.createElement("canvas");
      picture.width = picture.height = 640;
      const context = picture.getContext("2d")!;
      const ticket = new Image();
      ticket.src = "data:image/svg+xml," + encodeURIComponent(code);
      await ticket.decode();
      let scanning = false;
      window.addEventListener(
        "present-ticket",
        () => {
          scanning = true;
        },
        { once: true },
      );
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia: async () => {
            const stream = picture.captureStream(20);
            Object.defineProperty(stream.getVideoTracks()[0]!, "label", { value: "" });
            const paint = () => {
              if (!stream.active) return;
              context.fillStyle = "#fff";
              context.fillRect(0, 0, picture.width, picture.height);
              if (scanning) context.drawImage(ticket, 146, 146, 348, 348);
              requestAnimationFrame(paint);
            };
            paint();
            await new Promise((ready) => requestAnimationFrame(() => requestAnimationFrame(ready)));
            return stream;
          },
        },
      });
    }, qr.toSvg("E-9999"));
    expect(await font(button(page, "Admit Ada Kern"))).toBeGreaterThanOrEqual(16);
    await tap(page, "Scan ticket");
    await tap(page, "Start camera");
    const hint = dialog.getByText("Point the camera at a ticket.");
    await hint.waitFor();
    for (const [width, height] of [
      [1008, 768],
      [320, 568],
      [568, 320],
    ]) {
      await page.setViewportSize({ width, height });
      await check("Stop camera");
      const video = await dialog.locator("video").boundingBox();
      if (!video) throw new Error("Missing camera preview");
      if (height === 320) {
        expect((await hint.boundingBox())?.x).toBeGreaterThan(video.x + video.width);
      } else {
        expect(Math.abs(video.x + video.width / 2 - width / 2)).toBeLessThan(1);
      }
      expect(await font(hint)).toBeGreaterThanOrEqual(18);
      expect(await font(dialog.locator(".k2-qr-privacy"))).toBeGreaterThanOrEqual(16);
    }
    const preview = dialog.locator("video");
    const before = await preview.boundingBox();
    await page.evaluate(() => window.dispatchEvent(new Event("present-ticket")));
    await dialog.getByRole("alert").filter({ hasText: "Invalid ticket. Scan another." }).waitFor();
    await check("Stop camera");
    expect(await preview.boundingBox()).toEqual(before);
    expect(await dialog.locator(".k2-dialog-body").evaluate((body) => body.scrollHeight <= body.clientHeight + 1)).toBe(true);
    await tap(page, "Stop camera");
    await page.setViewportSize({ width: 320, height: 568 });
    await choose(page, /^Invalid ticket/);
    const alert = dialog.getByRole("alert");
    await alert.waitFor();
    await check("Start camera");
    expect(await font(alert.getByText("Invalid ticket"))).toBeGreaterThanOrEqual(18);
    expect(await font(alert.getByText(/Try another code/))).toBeGreaterThanOrEqual(16);
    await choose(page, /^Already admitted/);
    await check("Scan next");
    expect(await dialog.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await font(dialog.getByRole("heading", { name: "Already admitted" }))).toBeGreaterThanOrEqual(24);
    await button(page, "Scan next").press("Enter");
    await page.getByRole("button", { name: /^New guest/ }).press("Enter");
    await check("Admit");
    expect(await dialog.evaluate((el) => el === document.activeElement)).toBe(true);
    await page.keyboard.press("Enter");
    await page.getByRole("dialog", { name: "Ticket valid" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByText("4 of 12 inside").waitFor();
  });
}, 45000);

test("the inspection picture keeps its width as a pointer viewport crosses the scroll threshold", async () => {
  await open(
    "flows.html#inspection",
    390,
    844,
    async (page) => {
      const pane = page.locator(".k2-scroll").filter({ has: page.getByRole("heading", { name: "Is the escape route clear?" }) });
      const widths = [];
      for (const height of [900, 760, 844]) {
        await page.setViewportSize({ width: 390, height });
        await settled(page);
        widths.push(await pane.evaluate((el) => el.clientWidth));
      }
      expect(new Set(widths).size).toBe(1);
      expect((await measureV2Layout(page, { root: "#view" })).problems).toEqual([]);
    },
    { hasTouch: false },
  );
}, 40000);

test("inspection validates, preserves a note through rotation and supports corrections before finishing", async () => {
  await open("flows.html#inspection", 768, 1024, async (page) => {
    const note = page.getByRole("textbox", { name: "What did you notice?" });
    const issue = () => choose(page, /^Report an issue/);
    const good = () => choose(page, /^All good/);
    await issue();
    await tap(page, "Save");
    await page.getByText("Describe the issue briefly.").waitFor();
    await note.fill("Two boxes");
    await page.setViewportSize({ width: 1024, height: 768 });
    await settled(page);
    expect(await note.inputValue()).toBe("Two boxes");
    await tap(page, "Save");
    await tap(page, "Back");
    await issue();
    await note.fill("Not saved");
    await tap(page, "Cancel");
    await issue();
    expect(await note.inputValue()).toBe("Two boxes");
    await note.fill("One box");
    await tap(page, "Save");
    for (let i = 0; i < 3; i++) await good();
    await page.getByText("One issue was recorded.").waitFor();
    await choose(page, /^Clear exit/);
    await good();
    await page.getByText("All checkpoints are fine.").waitFor();
    await tap(page, "Finish");
    await tap(page, "View log");
    expect(await page.getByRole("list", { name: "Log" }).getByRole("button").count()).toBe(0);
    await tap(page, "Close log");
    await tap(page, "New round");
    await page.getByText("Checkpoint 1 of 4").waitFor();
    await issue();
    expect(await note.inputValue()).toBe("");
  });
}, 50000);

for (const [width, height] of [
  [320, 680],
  [1180, 820],
]) {
  test(`café at ${width} px keeps exact amounts, direct quantities and a single final order`, async () => {
    await open("flows.html#cafe", width, height, async (page) => {
      const cart = async () => {
        if (width < 1024) await tap(page, "View order");
      };
      for (let i = 0; i < 3; i++) await tap(page, "Espresso");
      await tap(page, "Cheesecake");
      await page.getByText("4 · €11.60").waitFor();
      await cart();
      await tap(page, "Remove one Cheesecake");
      await tap(page, "Add one Espresso");
      await page.getByText("4 · €9.60").waitFor();
      expect(await button(page, "Remove one Cheesecake").count()).toBe(0);
      await tap(page, "Clear order");
      await page.getByRole("dialog").getByRole("button", { name: "Back" }).tap();
      await tap(page, "Place order");
      await page.getByRole("dialog").getByText("4 × Espresso").waitFor();
      await page.setViewportSize({ width: height, height: width });
      await settled(page);
      await button(page, "Confirm").evaluate((el) => {
        if (!(el instanceof HTMLButtonElement)) throw new Error("Missing confirm button");
        el.click();
        el.click();
      });
      await page.getByText("Table 4 · Order 1").waitFor();
      await tap(page, "New order");
      await page.setViewportSize({ width, height });
      await tap(page, "Croissant");
      await cart();
      await tap(page, "Remove one Croissant");
      await button(page, "Espresso").waitFor();
      expect(await button(page, "Place order").count()).toBe(0);
      expect(await button(page, "View order").count()).toBe(0);
    });
  }, 55000);
}
