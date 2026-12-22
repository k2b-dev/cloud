import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { describeV2Page, measureV2Layout } from "../src/v2/testing";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../test/browser";
import { bundleV2Entry } from "./v2-bundle";

const css = readFileSync(resolve(import.meta.dir, "../src/v2/v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-settings-dialog.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const focused = (locator: Locator) => locator.evaluate((el) => el === document.activeElement);
const box = async (locator: Locator) => {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error("Missing box for " + locator);
  return rect;
};

const withDialog = async (width: number, theme: string, run: (page: Page) => Promise<void>, options: { limited?: boolean } = {}) => {
  const phone = width < 1024;
  const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: phone, reducedMotion: "reduce" });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en" class="${theme}"><head><style>${css}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    if (options.limited) await page.locator("#root").evaluate((root) => root.setAttribute("data-limited", ""));
    await page.addScriptTag({ content: client });
    await page.getByRole("button", { name: "Open settings" }).press("Enter");
    await page.getByRole("dialog", { name: "Project settings" }).waitFor();
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const toggleAccess = async (page: Page) => {
  await page.evaluate(() => window.dispatchEvent(new Event("change-access")));
  await settled(page);
};

for (const width of [1440, 390]) {
  const phone = width === 390;
  test(`a shortcut at ${width} focuses the section control and respects changes to access`, async () => {
    await withDialog(width, "light", async (page) => {
      const dialog = page.getByRole("dialog");
      const link = dialog.getByRole("button", { name: "Open access" });
      const name = dialog.getByRole("textbox", { name: "Name" });
      const picker = dialog.getByRole("combobox");
      await name.fill("West");
      const panelWidth = () => dialog.getByRole(phone ? "region" : "tabpanel").evaluate((panel) => panel.clientWidth);
      const longPanel = await panelWidth();
      await link.press("Enter");
      await dialog.getByRole("textbox", { name: "Invite" }).waitFor();
      expect(await panelWidth()).toBe(longPanel);
      expect(await focused(phone ? picker : dialog.getByRole("tab", { name: "Access", selected: true }))).toBe(true);
      expect(await dialog.getByRole("heading", { name: "Project access" }).count()).toBe(phone ? 0 : 1);
      if (phone) expect(await picker.inputValue()).toBe("access");
      await toggleAccess(page);
      expect(await name.inputValue()).toBe("West");
      await link.press("Enter");
      expect(await focused(link)).toBe(true);
      await name.waitFor({ state: "visible" });
    });
  }, 15000);

  for (const theme of ["light", "dark"]) {
    test(`settings at ${width} in ${theme} keep navigation, inputs and failed changes together`, async () => {
      await withDialog(width, theme, async (page) => {
        const dialog = page.getByRole("dialog");
        const close = dialog.getByRole("button", { name: "Close" });
        const save = dialog.getByRole("button", { name: "Save" });
        const discard = dialog.getByRole("button", { name: "Discard" });
        const picker = dialog.getByRole("combobox", { name: "Project settings sections" });
        const general = dialog.getByRole("tab", { name: "General" });
        const panel = dialog.getByRole(phone ? "region" : "tabpanel", { name: "General" });
        const name = dialog.getByRole("textbox", { name: "Name" });
        const frame = await box(dialog);
        const x = await box(close);
        expect(x.y - frame.y).toBeLessThan(24);
        expect(frame.x + frame.width - x.x - x.width).toBeLessThan(24);
        if (phone) {
          expect(x.width).toBeGreaterThanOrEqual(44);
          expect(x.height).toBeGreaterThanOrEqual(44);
        }
        expect(await dialog.locator('[data-slot="head"], [data-slot="foot"]').count()).toBe(0);
        expect(await dialog.getByRole("heading", { name: "General" }).count()).toBe(phone ? 0 : 1);
        expect(await save.count()).toBe(0);
        expect(await discard.count()).toBe(0);
        expect(await focused(phone ? picker : general)).toBe(true);
        if (phone) {
          expect(await picker.inputValue()).toBe("general");
          expect(await dialog.getByRole("tablist").count()).toBe(0);
        } else {
          const rail = dialog.getByRole("tablist");
          const nav = await box(rail);
          expect(nav.y).toBe(frame.y);
          expect(nav.height).toBe(frame.height);
          expect(await rail.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
          expect(await rail.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(
            await dialog.evaluate((el) => getComputedStyle(el).backgroundColor),
          );
        }
        expect(await describeV2Page(page)).not.toContain("Problems (");
        expect((await measureV2Layout(page, { root: ".k2-dialog" })).problems).toEqual([]);
        await name.fill("");
        expect(await save.isDisabled()).toBe(true);
        await name.fill("South");
        await settled(page);
        const saveBox = await box(save);
        expect(frame.x + frame.width - saveBox.x - saveBox.width).toBeLessThan(30);
        expect(frame.y + frame.height - saveBox.y - saveBox.height).toBeLessThan(24);
        expect((await box(discard)).x).toBeLessThan(saveBox.x);
        await save.click();
        await dialog.getByRole("alert").filter({ hasText: "Access changed" }).waitFor();
        const top = await panel.evaluate((el) => el.scrollTop);
        expect(top).toBeGreaterThan(0);
        if (phone) await picker.selectOption("access");
        else await general.press("Home");
        expect(await dialog.getByRole("textbox", { name: "Owner" }).isDisabled()).toBe(true);
        expect(await dialog.getByRole("alert").textContent()).toContain("Access changed");
        if (phone) await picker.selectOption("general");
        else await page.keyboard.press("End");
        expect(await name.inputValue()).toBe("South");
        expect(await panel.evaluate((el) => el.scrollTop)).toBe(top);
        await save.press("Enter");
        await save.waitFor({ state: "detached" });
        expect(await dialog.getByRole("alert").count()).toBe(0);
        expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
        await name.fill("East");
        await discard.press("Enter");
        expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
        expect(await name.inputValue()).toBe("South");
        expect(await save.count()).toBe(0);
      });
    }, 15000);
  }
  test(`settings at ${width} keep a draft, error and focus when access to another category changes`, async () => {
    await withDialog(width, "light", async (page) => {
      const dialog = page.getByRole("dialog");
      const name = dialog.getByRole("textbox", { name: "Name" });
      const panel = dialog.getByRole(phone ? "region" : "tabpanel", { name: "General" });
      const general = dialog.getByRole("tab", { name: "General" });
      const picker = dialog.getByRole("combobox");
      const access = dialog.getByRole(phone ? "option" : "tab", { name: "Access" });
      const error = dialog.getByRole("alert").filter({ hasText: "Access changed" });
      await name.fill("South");
      await dialog.getByRole("button", { name: "Save" }).click();
      await error.waitFor();
      await name.focus();
      await settled(page);
      const field = await name.elementHandle();
      const offset = await panel.evaluate((el) => el.scrollTop);
      expect(offset).toBeGreaterThan(0);
      for (const available of [false, true]) {
        await toggleAccess(page);
        await access.waitFor({ state: available ? "attached" : "detached" });
        expect(await field.evaluate((el) => el.isConnected && document.activeElement === el)).toBe(true);
        expect(await name.inputValue()).toBe("South");
        expect(await panel.evaluate((el) => el.scrollTop)).toBe(offset);
        await error.waitFor();
        if (phone) expect(await picker.inputValue()).toBe("general");
        else expect(await general.getAttribute("aria-selected")).toBe("true");
      }

      if (phone) {
        await picker.focus();
        await picker.selectOption("access");
      } else await general.press("ArrowUp");
      const owner = dialog.getByRole("textbox", { name: "Owner" });
      await owner.waitFor();
      await toggleAccess(page);
      await owner.waitFor({ state: "detached" });
      expect(await focused(phone ? picker : general)).toBe(true);
      expect(await name.inputValue()).toBe("South");
      await error.waitFor();
      if (phone) expect(await picker.inputValue()).toBe("general");
      else expect(await general.getAttribute("aria-selected")).toBe("true");
      await toggleAccess(page);
      await access.waitFor({ state: "attached" });
      expect(await focused(phone ? picker : general)).toBe(true);
      expect(await name.inputValue()).toBe("South");
      expect(await dialog.getByLabel("Owner").count()).toBe(0);
    });
  }, 15000);
  test(`settings at ${width} keep the default category when another appears before it and drop revoked changes`, async () => {
    await withDialog(
      width,
      "light",
      async (page) => {
        const dialog = page.getByRole("dialog");
        const name = dialog.getByRole("textbox", { name: "Name" });
        const picker = dialog.getByRole("combobox");
        const general = dialog.getByRole("tab", { name: "General" });
        const save = dialog.getByRole("button", { name: "Save" });
        await name.focus();
        await toggleAccess(page);
        if (phone) expect(await picker.inputValue()).toBe("general");
        else expect(await general.getAttribute("aria-selected")).toBe("true");
        expect(await focused(name)).toBe(true);

        if (phone) await picker.selectOption("access");
        else await general.press("Home");
        const invite = dialog.getByRole("textbox", { name: "Invite" });
        await invite.fill("Leo");
        await save.waitFor();
        expect(await focused(invite)).toBe(true);
        await toggleAccess(page);
        await invite.waitFor({ state: "detached" });
        await save.waitFor({ state: "detached" });
        expect(await focused(phone ? picker : general)).toBe(true);
        await toggleAccess(page);
        if (phone) await picker.selectOption("access");
        else await general.press("Home");
        expect(await invite.inputValue()).toBe("");
      },
      { limited: true },
    );
  }, 15000);
  test(`settings at ${width} protect drafts and return focus after a detail, Escape and close`, async () => {
    await withDialog(width, "light", async (page) => {
      const dialog = page.getByRole("dialog");
      const details = dialog.getByRole("button", { name: "Details" });
      await details.press("Enter");
      await dialog.getByRole("button", { name: "Back" }).press("Enter");
      expect(await focused(details)).toBe(true);
      const name = dialog.getByRole("textbox", { name: "Name" });
      await name.fill("East");
      await page.keyboard.press("Escape");
      const cancel = dialog.getByRole("button", { name: "Cancel" });
      await cancel.waitFor();
      expect(await focused(cancel)).toBe(true);
      await page.keyboard.press("Escape");
      expect(await focused(name)).toBe(true);
      expect(await name.inputValue()).toBe("East");
      await dialog.getByRole("button", { name: "Close" }).press("Enter");
      await cancel.waitFor();
      await dialog.getByRole("button", { name: "Discard" }).press("Enter");
      await dialog.waitFor({ state: "detached" });
      expect(await focused(page.getByRole("button", { name: "Open settings" }))).toBe(true);
    });
  }, 15000);
}

test("the rail has one tab stop and links only the active tab to its panel", async () => {
  await withDialog(1440, "light", async (page) => {
    const rail = page.getByRole("tablist", { name: "Project settings sections" });
    expect(await rail.getAttribute("aria-orientation")).toBe("vertical");
    for (const [key, label] of [
      ["ArrowRight", "Access"],
      ["ArrowLeft", "General"],
      ["Home", "Access"],
      ["ArrowDown", "General"],
      ["ArrowUp", "Access"],
      ["End", "General"],
    ] as const) {
      await page.keyboard.press(key);
      const current = rail.getByRole("tab", { selected: true, name: label });
      const other = rail.getByRole("tab", { selected: false });
      expect(await focused(current)).toBe(true);
      expect(await current.getAttribute("tabindex")).toBe("0");
      expect(await other.getAttribute("tabindex")).toBe("-1");
      expect(await other.getAttribute("aria-controls")).toBeNull();
      const panel = page.getByRole("tabpanel", { name: label });
      expect(await current.getAttribute("aria-controls")).toBe(await panel.getAttribute("id"));
      expect(await panel.getAttribute("aria-labelledby")).toBe(await current.getAttribute("id"));
    }
    await page.keyboard.press("Tab");
    expect(await focused(page.getByRole("button", { name: "Close" }))).toBe(true);
  });
});

test.skipIf(browserName === "webkit")("forced colours separate the rail and mark the selected category", async () => {
  await withDialog(1440, "light", async (page) => {
    await page.emulateMedia({ forcedColors: "active" });
    await settled(page);
    const rail = page.getByRole("tablist");
    expect(await rail.evaluate((el) => getComputedStyle(el).borderInlineEndStyle)).toBe("solid");
    const selected = rail.getByRole("tab", { selected: true });
    expect(await selected.evaluate((el) => getComputedStyle(el).textDecorationLine)).toContain("underline");
  });
});

test("a phone keyboard and the new actions leave the focused last field in view", async () => {
  await withDialog(390, "dark", async (page) => {
    const field = page.getByRole("textbox", { name: "Name" });
    await field.focus();
    await page.evaluate(() => {
      const view = window.visualViewport!;
      Object.defineProperty(view, "height", { value: 320 });
      view.dispatchEvent(new Event("resize"));
    });
    await page.keyboard.type("!");
    await settled(page);
    const input = await box(field);
    const save = await box(page.getByRole("button", { name: "Save" }));
    expect(await focused(field)).toBe(true);
    expect(input.y).toBeGreaterThanOrEqual(60);
    expect(input.y + input.height).toBeLessThanOrEqual(save.y);
    expect(save.y + save.height).toBeLessThanOrEqual(320);
  });
});
