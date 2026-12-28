import { expect, test } from "bun:test";
import { browserName, settled } from "../../../../../packages/ui/test/browser";
import { button, origin, type Page, pwaFixture } from "./pwa-fixture";

const open = pwaFixture();
async function draw(page: Page) {
  await page.locator(".k2-signature-pad > svg").waitFor();
  await settled(page);
  await page.mouse.move(8, 205);
  await page.mouse.down();
  await page.mouse.move(135, 125, { steps: 8 });
  await page.mouse.up();
  await page.locator(".k2-signature-pad > svg path").waitFor();
}

for (const [width, height] of [
  [1180, 820],
  [390, 844],
]) {
  test(`PWA gallery at ${width} px fills the viewport, changes pictures and restores focus`, async () => {
    await open("showcase.html#lightbox", width, height, async (page) => {
      const trigger = button(page, "View photo +2 more");
      await trigger.tap();
      const stage = page.locator(".k2-lightbox-stage");
      await page.locator(".k2-lightbox").getByRole("img", { name: "Stoneware vase" }).waitFor();
      await settled(page);
      // the panel with the details stands beside the photo where there is room for both
      const room = width > 1120 ? width - 316 : width;
      expect(await stage.boundingBox()).toEqual({ x: 0, y: 0, width: room, height });
      const photo = await stage.locator("img").boundingBox();
      expect(Math.max(photo!.width / room, photo!.height / height)).toBeCloseTo(1, 2);
      for (const name of ["Previous file", "Next file", "Close", "Zoom in"]) {
        const box = await button(page, name).boundingBox();
        expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(48);
      }
      await button(page, "Next file").tap();
      await page.locator(".k2-lightbox").getByRole("img", { name: "Glazed rim" }).waitFor();
      await page.keyboard.press("ArrowRight");
      await page.locator(".k2-lightbox").getByRole("img", { name: "Maker’s mark" }).waitFor();
      await button(page, "Previous file").tap();
      await page.getByRole("button", { name: /2 \/ 3$/ }).tap();
      // The list marks the shown picture. A choice shows its picture and closes the list.
      expect(await page.locator('[role="menuitemradio"][aria-checked="true"]').innerText()).toBe("Glazed rim");
      await page.getByRole("menuitemradio", { name: "Stoneware vase" }).tap();
      await page.getByRole("menu").waitFor({ state: "hidden" });
      await stage.locator("img[alt='Stoneware vase']").waitFor();
      await button(page, "Zoom in").tap();
      await stage.locator(".k2-lightbox-sheet[data-larger]").waitFor();
      await page.keyboard.press("Escape");
      await stage.waitFor({ state: "detached" });
      expect(await trigger.evaluate((el) => el === document.activeElement)).toBe(true);
    });
  }, 30_000);

  test(`PWA signing at ${width} px draws beside the guide and keeps the accepted signature on cancel`, async () => {
    await open("showcase.html#signatureinput", width, height, async (page) => {
      const pad = page.locator(".k2-signature-pad > svg");
      const sign = button(page, "Sign");
      await sign.waitFor();
      expect(await pad.count()).toBe(0);
      await sign.tap();
      await pad.waitFor();
      await settled(page);
      expect(await pad.boundingBox()).toEqual({ x: 0, y: 0, width, height });
      const done = button(page, "Done");
      await page.touchscreen.tap(8, 215);
      expect(await done.isDisabled()).toBe(true);
      await draw(page);
      const path = await pad.locator("path").getAttribute("d");
      await done.tap();
      const edit = button(page, "Edit signature");
      await edit.waitFor();
      expect(await edit.evaluate((el) => el === document.activeElement)).toBe(true);
      await edit.tap();
      await button(page, "Clear drawing").tap();
      expect(await done.isDisabled()).toBe(true);
      await page.keyboard.press("Escape");
      await pad.waitFor({ state: "detached" });
      expect(await page.locator(".k2-signature-preview path").getAttribute("d")).toBe(path);
      await button(page, "Remove signature").tap();
      await button(page, "Type your name").tap();
      await page.getByLabel("Full name").fill("Lina Vogt");
      await button(page, "Use name").tap();
      await page.getByText("Name applied to the sample.", { exact: false }).waitFor();
    });
  }, 30_000);
}

test("the signature dialog can be retried if the first download fails", async () => {
  await open("showcase.html#signatureinput", 390, 844, async (page) => {
    await page.route("**/generated/pwa/signature-surface-*.js", (route) => route.abort(), { times: 1 });
    const sign = button(page, "Sign");
    await sign.tap();
    await page.getByText("Could not open. Tap again to retry.").waitFor();
    await sign.tap();
    await page.getByRole("dialog", { name: "Signature" }).waitFor();
    await page.locator(".k2-signature-pad > svg").waitFor();
  });
}, 30_000);

test("a single photo in Returns closes back to its item without gallery controls", async () => {
  await open("flows.html#item-1", 820, 1180, async (page) => {
    const trigger = button(page, "Enlarge image");
    await trigger.tap();
    await page.locator(".k2-lightbox").getByRole("img", { name: "Brass lamp" }).waitFor();
    expect(await page.locator(".k2-lightbox-strip").count()).toBe(0);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    expect(await trigger.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(page.url()).toEndWith("#item-1");
  });
}, 30_000);

test("applying a signature is separate from confirming a receipt, including a failed first attempt", async () => {
  await open("flows.html#outage", 390, 844, async (page) => {
    await button(page, "Sign").tap();
    await draw(page);
    await button(page, "Done").tap();
    await button(page, "Confirm receipt").tap();
    await page.getByRole("alert").filter({ hasText: "The receipt was not saved." }).waitFor();
    await page.locator(".k2-signature-preview path").waitFor();
    await button(page, "Try again").tap();
    await page.getByRole("heading", { name: "Thank you." }).waitFor();
    expect(await page.locator(".k2-signature-preview").count()).toBe(0);
  });
}, 30_000);

async function touchGestures(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  return async (x: number, y: number, dx: number, dy: number) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let i = 1; i <= 8; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / 8, y: y + (dy * i) / 8 }] });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settled(page);
  };
}

test.skipIf(browserName !== "chromium")(
  "a finger can scroll through selectable rows without choosing or opening one",
  async () => {
    await open("showcase.html#list", 390, 720, async (page) => {
      const swipe = await touchGestures(page);
      for (const scene of ["list", "table"]) {
        if (scene === "table") await page.goto(origin + "pwa/showcase.html#table");
        const item = page.getByRole("checkbox", { name: scene === "list" ? "Lina Vogt" : "Stoneware vase" });
        await item.waitFor();
        await settled(page);
        await swipe(174, 528, 0, -315);
        const area = page.locator("#view .k2-scroll").first();
        expect(await area.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
        expect(await page.locator("[data-selected], [data-touch-press], input:checked").count()).toBe(0);
        expect(new URL(page.url()).hash).toBe("#" + scene);
      }
    });
  },
  40000,
);

test.skipIf(browserName !== "chromium")(
  "an edge stroke cannot scroll the page and a tap immediately after a swipe still works",
  async () => {
    await open("showcase.html#signatureinput", 390, 560, async (page) => {
      const swipe = await touchGestures(page);
      await button(page, "Sign").tap();
      await page.locator(".k2-signature-pad > svg").waitFor();
      await settled(page);
      await swipe(8, 324, 126, -119);
      await swipe(180, 95, 10, 290);
      expect(await page.locator(".k2-signature-pad > svg path").count()).toBe(2);
      expect(await page.locator(".k2-signature-pad > svg").boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 560 });
      expect(
        await page
          .locator("#view .k2-scroll")
          .first()
          .evaluate((el) => el.scrollTop),
      ).toBe(0);
      await button(page, "Close").tap();
      await page.goto(origin + "pwa/showcase.html#lightbox");
      await button(page, "View photo +2 more").tap();
      await page.locator(".k2-lightbox-image").waitFor();
      await swipe(310, 280, -200, 8);
      await page.locator(".k2-lightbox").getByRole("img", { name: "Glazed rim" }).waitFor();
      await button(page, "Next file").tap();
      await page.locator(".k2-lightbox").getByRole("img", { name: "Maker’s mark" }).waitFor();
      await swipe(60, 280, 190, 0);
      await page.locator(".k2-lightbox").getByRole("img", { name: "Glazed rim" }).waitFor();
    });
  },
  30_000,
);
