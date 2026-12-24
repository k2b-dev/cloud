import { expect, test } from "bun:test";
import { settled } from "../../../../../packages/ui/test/browser";
import { button, type Page, pwaFixture } from "./pwa-fixture";

const open = pwaFixture();
const tap = (page: Page, name: string) => button(page, name).tap();
const heading = (page: Page, title: string) => page.getByRole("heading", { name: title, exact: true });
const choose = (page: Page, name: RegExp) => page.getByRole("button", { name }).tap();
const handOver = (page: Page) => page.getByRole("dialog", { name: "Review handover" }).getByRole("button", { name: "Hand over" }).tap();
async function signByName(page: Page) {
  await tap(page, "Type your name");
  const field = page.getByRole("textbox", { name: "Full name" });
  await field.fill("Lina Vogt");
  await field.press("Enter");
  await button(page, "Edit name").waitFor();
}
async function resume(page: Page) {
  await tap(page, "For the team");
  await tap(page, "Simulate sign-in");
  await button(page, "Open menu").waitFor();
}
async function neutral(page: Page, saved: boolean) {
  await button(page, "For the team").waitFor();
  await settled(page);
  const text = await page.locator("body").innerText();
  expect(text).toContain(saved ? "Thank you." : "Session ended.");
  expect(text).not.toMatch(/Lina|Stoneware|example.org|R 4382/);
  expect(await page.locator("input, .k2-signature, .k2-signature-pad, .k2-signature-preview").count()).toBe(0);
  expect(await button(page, "Open menu").count()).toBe(0);
  expect(
    await page.evaluate(() =>
      [location.href, JSON.stringify(history.state), JSON.stringify(localStorage), JSON.stringify(sessionStorage)].join(" "),
    ),
  ).not.toMatch(/Lina|example.org|<svg/);
}
test("a sample label opens only its own item and never transfers another selection", async () => {
  await open("flows.html#returns", 320, 680, async (page) => {
    const vase = page.getByRole("checkbox", { name: "Stoneware vase", exact: true });
    await vase.tap();
    const scan = button(page, "Scan item");
    await scan.tap();
    await tap(page, "Cancel");
    expect(await vase.isChecked()).toBe(true);
    await scan.tap();
    await choose(page, /^R 4381/);
    await heading(page, "Detail").waitFor();
    await tap(page, "Hand over");
    const dialog = page.getByRole("dialog", { name: "Review handover" });
    await dialog.getByText("Brass lamp").waitFor();
    expect(await dialog.innerText()).not.toContain("Stoneware vase");
    await tap(page, "Cancel");
    await tap(page, "Back");
    await scan.waitFor();
    await settled(page);
    expect(await scan.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await vase.isChecked()).toBe(true);
    await tap(page, "Details for Framed landscape");
    await heading(page, "Detail").waitFor();
    expect(await button(page, "Hand over").count()).toBe(0);
    await tap(page, "Back");
    await scan.tap();
    await choose(page, /^R 4381/);
    await tap(page, "Hand over");
    await handOver(page);
    await tap(page, "Continue");
    await signByName(page);
    await tap(page, "Confirm receipt");
    await neutral(page, true);
    await resume(page);
    await heading(page, "Returns").waitFor();
    expect(new URL(page.url()).hash).toBe("#returns");
    expect(await button(page, "Details for Brass lamp").count()).toBe(0);
    await vase.waitFor();
  });
}, 60000);

for (const [width, height] of [
  [390, 844],
  [820, 1180],
]) {
  test(`returns at ${width} px keep the selection, owner and item locations separate from guest access`, async () => {
    await open("flows.html#returns", width, height, async (page) => {
      const checked = (item: string) => page.getByRole("checkbox", { name: item, exact: true }).first();
      const vase = checked("Stoneware vase");
      await vase.tap();
      await tap(page, "Details for Stoneware vase");
      await tap(page, "View photo +2 more");
      await page.locator(".k2-lightbox-image").waitFor();
      await tap(page, "Next file");
      await page.getByRole("img", { name: "Glazed rim" }).waitFor();
      await tap(page, "Close");
      await choose(page, /^Move to location/);
      await page.getByRole("option", { name: "Shelf A5" }).waitFor();
      await page.getByRole("searchbox").last().fill("b2");
      await page.getByRole("option", { name: "Shelf A5" }).waitFor({ state: "detached" });
      await page.getByRole("option", { name: "Shelf B2" }).tap();
      await tap(page, "Move to Shelf B2");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await tap(page, "Back");
      await vase.waitFor();
      expect(await vase.isChecked()).toBe(true);
      await checked("Upholstered chair, terracotta").tap();
      await tap(page, "Hand over");
      const dialog = page.getByRole("dialog", { name: "Review handover" });
      await dialog.getByText(/one owner/).waitFor();
      expect(await dialog.getByRole("button", { name: "Hand over" }).count()).toBe(0);
      await tap(page, "Cancel");
      await checked("Upholstered chair, terracotta").tap();
      await checked("Brass lamp").tap();
      await tap(page, "Hand over");
      await tap(page, "Cancel");
      expect(await vase.isChecked()).toBe(true);
      await tap(page, "Hand over");
      await handOver(page);
      await heading(page, "Your receipt").waitFor();
      expect(await button(page, "Open menu").count()).toBe(0);
      expect(await button(page, "Undo").count()).toBe(0);
      expect(await page.locator("body").innerText()).not.toContain("Framed landscape");
      await tap(page, "Continue");
      expect(await button(page, "Confirm receipt").isDisabled()).toBe(true);
      await signByName(page);
      await tap(page, "Back");
      await heading(page, "Are these the right items?").waitFor();
      await tap(page, "Continue");
      await tap(page, "Confirm receipt");
      await neutral(page, true);
      await resume(page);
      await checked("Upholstered chair, terracotta").waitFor();
      expect(await vase.count()).toBe(0);
      expect(await checked("Brass lamp").count()).toBe(0);
      expect(await page.getByRole("checkbox", { checked: true }).count()).toBe(0);
    });
  }, 65000);
}

test("Continue hands keyboard focus to signing before the primary action becomes unavailable", async () => {
  await open("flows.html#reception", 390, 844, async (page) => {
    await page.getByRole("button", { name: /^Sign for a handover/ }).press("Enter");
    await button(page, "Hand over").press("Enter");
    await button(page, "Continue").press("Enter");
    await settled(page);
    expect(await button(page, "Sign").evaluate((el) => el === document.activeElement)).toBe(true);
    await page.keyboard.press("Tab");
    expect(await button(page, "Type your name").evaluate((el) => el === document.activeElement)).toBe(true);
    await page.keyboard.press("Enter");
    const name = page.getByRole("textbox", { name: "Full name" });
    await name.fill("Lina Vogt");
    await name.press("Enter");
    await button(page, "Confirm receipt").press("Enter");
    await neutral(page, true);
  });
}, 35_000);

test("contact validation focuses the first error and a successful correction closes the visit", async () => {
  await open("flows.html#reception", 320, 640, async (page) => {
    await choose(page, /^Collect contact details/);
    await handOver(page);
    await tap(page, "Submit details");
    const first = page.getByRole("textbox", { name: "First name" });
    expect(await first.evaluate((el) => el === document.activeElement)).toBe(true);
    await first.fill("Lina");
    await first.press("Enter");
    const last = page.getByRole("textbox", { name: "Last name" });
    expect(await last.evaluate((el) => el === document.activeElement)).toBe(true);
    await last.fill("Vogt");
    const mail = page.getByRole("textbox", { name: "Email address" });
    await mail.fill("invalid");
    await tap(page, "Submit details");
    expect(await mail.getAttribute("aria-invalid")).toBe("true");
    expect(await last.inputValue()).toBe("Vogt");
    await mail.fill("guest@example.org");
    await tap(page, "Submit details");
    await neutral(page, true);
    await resume(page);
    await choose(page, /^Confirm a drop-off/);
    await handOver(page);
    await tap(page, "Confirm");
    await neutral(page, true);
  });
}, 45000);

test("a lost reply checks status once, a new document revision throws away the signature", async () => {
  await open("flows.html#unconfirmed", 768, 1024, async (page) => {
    await signByName(page);
    await tap(page, "Confirm receipt");
    await button(page, "Check status").waitFor();
    expect(await button(page, "Confirm receipt").count()).toBe(0);
    expect(await button(page, "Edit name").count()).toBe(0);
    await tap(page, "Check status");
    await neutral(page, true);
    await resume(page);
    await choose(page, /^Receipt changed/);
    await signByName(page);
    await tap(page, "Confirm receipt");
    await page.getByText(/Revision 2/).waitFor();
    await tap(page, "Continue");
    expect(await button(page, "Confirm receipt").isDisabled()).toBe(true);
    expect(await page.locator(".k2-signature-name").count()).toBe(0);
    await tap(page, "End session");
    await tap(page, "End");
    await neutral(page, false);
  });
}, 45000);

test("a visit locks on page exit, history navigation, lost visibility or connection, even mid-stroke", async () => {
  for (const exit of ["visibilitychange", "pagehide", "offline", "history"]) {
    await open("flows.html#signature", 390, 844, async (page) => {
      await signByName(page);
      await tap(page, "Sign");
      const pad = page.locator(".k2-signature-pad");
      await pad.waitFor();
      await settled(page);
      await page.mouse.move(8, 150);
      await page.mouse.down();
      await page.mouse.move(115, 210, { steps: 5 });
      await pad.locator("path").first().waitFor();
      await page.evaluate((cause) => {
        if (cause === "visibilitychange") {
          Object.defineProperty(document, "hidden", { value: true, configurable: true });
          document.dispatchEvent(new Event(cause));
        } else if (cause === "history") location.hash = "admission";
        else {
          if (cause === "offline") Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
          window.dispatchEvent(new Event(cause));
        }
      }, exit);
      await page.mouse.up();
      await neutral(page, false);
      if (exit === "offline") {
        await tap(page, "For the team");
        expect(await button(page, "Simulate sign-in").isDisabled()).toBe(true);
      }
    });
  }
}, 65000);
