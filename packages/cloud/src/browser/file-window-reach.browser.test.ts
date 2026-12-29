import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchBrowser } from "../../../ui/test/browser";
import { answered, createStage, moved, person, poll, type Scene, type Stage, spots, until } from "./choose-files.browser-fixture";
import { archive, boards, drive, letters, rooms } from "./choose-files.scenes";

// Search, keys, small windows and slow applications: how a person reaches a file without the usual way of clicking.
let s: Stage;
beforeAll(async () => {
  s = await createStage(launchBrowser);
}, 60_000);
afterAll(async () => s?.close());
const contexts: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
  s.stage.reset();
});
const start = async (scene: Scene) => {
  const { page, context } = await s.open(scene);
  contexts.push(context);
  return { page, ...person(page) };
};
const heads = (page: Page) => page.locator(".fw-scroll h3").allInnerTexts();
const names = (page: Page) => page.locator(".fw-scroll [role=option] .fw-name").allInnerTexts();
const marked = (page: Page) => page.locator("[data-mark]").getAttribute("aria-label");

describe("search", () => {
  test("one field finds files and folders in every application, five each, and late hits move nothing", async () => {
    const late = Promise.withResolvers<void>();
    s.stage.gates.set("boards/search", late.promise);
    const { page, attach, click } = await start({ apps: [drive, rooms, boards] });
    await attach();
    await until(page, "Fleet");
    await page.keyboard.type("fair");
    await until(page, "Trade fairs overview.pdf");
    // The place of the late application is known already; its search is not.
    expect(await heads(page)).toEqual(["Boards", "Drive", "Rooms"]);
    expect(await names(page)).toEqual(["Fair 2027", "Fair 2027", "Trade fairs", "Trade fairs overview.pdf"]);
    await page.getByRole("combobox").fill("library");
    await until(page, "Library");
    await page.waitForTimeout(600);
    const before = await spots(page);
    late.resolve();
    await until(page, "Shelf plan library.pdf");
    expect(await names(page)).toEqual(["Library rebuild", "Library", "Shelf plan library.pdf"]);
    expect(moved(before, await spots(page))).toEqual([]);
    // A place that was found opens with one click.
    await click("Library rebuild");
    await until(page, "Reading corner draft.jpg");
    expect(await page.locator(".fw-here").last().innerText()).toBe("Library rebuild");
    expect(await page.getByRole("combobox").inputValue()).toBe("");
  }, 45_000);

  test("more than five hits of an application wait behind Show all", async () => {
    const { page, attach, click } = await start({ apps: [drive, rooms] });
    await attach();
    await until(page, "Notes.txt");
    await page.keyboard.type("photo");
    await until(page, "Show all 25");
    expect((await names(page)).length).toBe(5);
    await page.waitForTimeout(320);
    await page.getByRole("option", { name: "Show all 25" }).click();
    await poll(async () => (await names(page)).length === 25);
    await click("Photo 24.jpg");
    await click("Add", { where: "button" });
    expect(await answered(page)).toEqual(["Photo 24.jpg"]);
  }, 45_000);

  test("an application that can search only one folder is named with this folder, and a silent one with what is missing", async () => {
    s.stage.errors.set("drive/search", 503);
    const { page, attach, click } = await start({ apps: [archive, drive] });
    await attach();
    await click("2026", { where: "place" });
    await until(page, "Annual report.pdf");
    await page.keyboard.type("annual");
    await until(page, "Archive searches only “2026”, not its subfolders.");
    await page.getByText("Drive is not responding. Its results are missing.").waitFor();
    expect(await names(page)).toEqual(["Annual report.pdf"]);
    await page.keyboard.press("Escape");
    await page.keyboard.type("nothing like this");
    await until(page, "No file or folder is called “nothing like this”.");
  }, 45_000);

  test("an application that left folders out of its search shows its hits and says so", async () => {
    const { page, attach } = await start({ apps: [{ ...drive, skips: true }] });
    await attach();
    await until(page, "Notes.txt");
    await page.keyboard.type("notes");
    await until(page, "Drive could not search some folders.");
    expect(await names(page)).toContain("Notes.txt");
  }, 45_000);
});

describe("keyboard", () => {
  test("arrows, typing, space, enter and escape reach everything without the pointer", async () => {
    const { page } = await start({ apps: [drive, letters] });
    await page.locator("#attach").focus();
    await page.keyboard.press("Enter");
    await until(page, "Notes.txt");
    await page.waitForTimeout(600);
    await page.keyboard.press("ArrowDown");
    expect(await marked(page)).toContain("Front view oak.jpg");
    expect(await page.getByRole("combobox").getAttribute("aria-activedescendant")).toBe(
      await page.locator("[data-mark]").getAttribute("id"),
    );
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    expect(await page.locator("[data-chosen]").count()).toBe(1);
    const second = await page.locator("[data-chosen] .fw-name").innerText();
    // Space shows the marked file large, Escape leads back to the same tile.
    await page.keyboard.press("Space");
    await page.getByRole("button", { name: "Selected", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Selected", exact: true }).waitFor({ state: "detached" });
    expect(await page.locator("[data-mark]").getAttribute("data-chosen")).toBe("");
    // Typing searches; Enter opens the folder that was found, Alt+Left leads up again.
    await page.keyboard.type("kitchen ahl");
    await page.locator("[data-mark]", { hasText: "Kitchen Ahlgren" }).waitFor();
    await page.waitForTimeout(320);
    await page.keyboard.press("Enter");
    await page.locator(".fw-here", { hasText: "Kitchen Ahlgren" }).waitFor();
    await until(page, "Orders");
    await page.keyboard.press("Control+a");
    await page.getByRole("button", { name: /^Add \d$/ }).waitFor();
    // Which file stood second depends on the application that answered first; it may lie in this folder too.
    const here = await page.locator("[data-chosen]").evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute("title") ?? ""));
    expect(here.length).toBe(5);
    await page.keyboard.press("Control+Enter");
    const all = await answered(page);
    expect(all[0]).toBe(second.replace("\n", ""));
    expect(all.toSorted()).toEqual([...new Set([...all.slice(0, 1), ...here])].toSorted());
    await page.waitForFunction(() => document.activeElement?.id === "attach");
  }, 60_000);

  test("the places are one stop, and arrows walk through them", async () => {
    const { page, attach } = await start({ apps: [drive, letters] });
    await attach();
    await until(page, "Mira Summer");
    await page.locator(".fw-side-places button").first().focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Training 2027");
    await page.keyboard.press("End");
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Workshop desk");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await until(page, "Delivery week 1.pdf");
    expect(await page.locator(".fw-side-places [tabindex='0']").count()).toBe(1);
  }, 45_000);
});

describe("slow applications and small windows", () => {
  test("an application that needs five seconds comes in without moving anything, and without a message", async () => {
    s.stage.gates.set("letters", Bun.sleep(5_000));
    const { page, attach, click } = await start({ apps: [drive, letters, boards] });
    await attach();
    await click("Notes.txt");
    await page.waitForTimeout(600);
    const before = await spots(page);
    await until(page, "Mira Summer");
    await page.locator(".fw-newer").waitFor();
    expect(moved(before, await spots(page))).toEqual([]);
    expect(await page.getByText("Not responding").count()).toBe(0);
    await click("Add", { where: "button" });
    expect(await answered(page)).toEqual(["Notes.txt"]);
  }, 45_000);

  test("on a phone five applications stand below each other, and a silent one says so while the others work", async () => {
    s.stage.errors.set("letters", 503);
    const { page, attach, click } = await start({ apps: [drive, letters, boards, archive, rooms], phone: true });
    await attach();
    await until(page, "Notes.txt");
    await page.getByText("Letters is not responding. Its recent files are missing.").waitFor();
    await page.getByRole("tab", { name: "Places" }).click();
    await until(page, "Show all 30");
    expect(await heads(page)).toEqual(["Archive", "Boards", "Drive", "Letters", "Rooms"]);
    const group = page.getByRole("region", { name: "Letters", exact: true });
    await group.getByText("Not responding").waitFor();
    await page.waitForTimeout(600);
    const before = await spots(page);
    s.stage.reset();
    await group.getByRole("button", { name: "Letters: Try again" }).click();
    await until(page, "Mira Summer");
    expect(moved(before, await spots(page))).toEqual([]);
    await click("Library rebuild", { where: "place" });
    await click("Shelf plan library.pdf");
    await click("Add", { where: "button" });
    expect(await answered(page)).toEqual(["Shelf plan library.pdf"]);
  }, 45_000);

  test("in a low window and above an open keyboard the files and Add stay in reach", async () => {
    for (const scene of [
      { size: { width: 1100, height: 420 } },
      { size: { width: 390, height: 400 }, phone: true },
      { size: { width: 320, height: 568 }, phone: true },
    ]) {
      const { page, attach, click } = await start({ apps: [drive, letters], ...scene });
      await attach();
      await click("Front view oak.jpg");
      const reach = await page.evaluate(() => {
        const add = [...document.querySelectorAll("dialog button")].find((button) => button.textContent === "Add")!.getBoundingClientRect();
        const files = document.querySelector(".fw-scroll")!.getBoundingClientRect();
        return {
          add: add.top >= 0 && add.bottom <= innerHeight && add.right <= innerWidth,
          files: Math.round(files.height),
          wide: document.documentElement.scrollWidth - innerWidth,
        };
      });
      expect(reach.add).toBe(true);
      expect(reach.wide).toBeLessThanOrEqual(0);
      expect(reach.files).toBeGreaterThan(110);
      await click("Add", { where: "button" });
      expect(await answered(page)).toEqual(["Front view oak.jpg"]);
    }
  }, 60_000);

  test("once its code is there, the window shows what it knows in the next frame, before an application answers", async () => {
    const { page, attach, click } = await start({ apps: [drive, letters] });
    await attach();
    await until(page, "Mira Summer");
    await click("Cancel", { where: "button" });
    await answered(page);
    const held = Promise.withResolvers<void>();
    for (const app of ["drive", "letters"]) s.stage.gates.set(app, held.promise);
    const there = await page.evaluate(async () => {
      document.querySelector<HTMLButtonElement>("#attach")!.click();
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const files = [...document.querySelectorAll('dialog[open] [role="option"]')].filter((tile) => tile.checkVisibility()).length;
      return { files, places: document.querySelectorAll("dialog[open] .fw-side-places .fw-place").length };
    });
    expect(there.files).toBeGreaterThan(10);
    expect(there.places).toBeGreaterThan(5);
    held.resolve();
  }, 45_000);
});
