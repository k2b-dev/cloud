import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { launchBrowser } from "../../../ui/test/browser";
import { createStage, person, poll, type Scene, type Stage, until } from "./choose-files.browser-fixture";
import { boards, drive } from "./choose-files.scenes";

// Where the focus goes when the thing that had it goes needs a real engine: each one gives it up in its own way.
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
  return { page, context, ...person(page) };
};
describe("a button that goes gives the focus back to the search", () => {
  const cases: { name: string; scene?: Partial<Scene>; before?: () => unknown; button: string | RegExp }[] = [
    { name: "Try again in the sidebar", before: () => s.stage.errors.set("boards", 503), button: "Boards: Try again" },
    { name: "Try again under the recent files", before: () => s.stage.errors.set("boards/recent", 503), button: "Try again" },
    {
      name: "Try again of a folder",
      before: () => s.stage.errors.set("drive/office", 500),
      button: "Try again",
    },
    { name: "Try again under a search", before: () => s.stage.errors.set("drive/search", 503), button: "Try again" },
    { name: "Back to Recent", before: () => s.stage.errors.set("drive/office", 403), button: "Back to Recent" },
    { name: "closing a notice", scene: { query: "?max=10" }, button: "Close" },
    { name: "leaving out a file", scene: { query: "?maxTotal=30" }, button: /^Leave out/ },
    { name: "taking a file back", button: "Remove Notes.txt" },
    { name: "clearing the search", button: "Clear search" },
  ];
  for (const { name, scene, before, button } of cases)
    test(name, async () => {
      for (const how of ["pointer", "keyboard"] as const) {
        s.stage.reset();
        before?.();
        const { page, attach, click } = await start({ apps: [drive, boards], ...scene });
        await attach();
        if (name.includes("folder") || name.startsWith("Back")) await click("Office", { where: "place" });
        if (name.endsWith("search")) await page.keyboard.type("plan");
        if (name.includes("notice")) {
          await until(page, "Notes.txt");
          await page.waitForTimeout(320);
          await page.getByRole("option", { name: "Notes.txt" }).click({ force: true });
        }
        if (name.startsWith("taking") || name.startsWith("leaving")) await click("Notes.txt");
        if (name.startsWith("leaving")) await click("Front view oak.jpg");
        const target = page.getByRole("button", { name: button, exact: typeof button === "string" });
        await target.waitFor();
        await page.waitForTimeout(320);
        // What is asked again gets no answer, so the button is gone for good.
        for (const app of ["drive", "boards"]) s.stage.gates.set(app, new Promise(() => {}));
        if (how === "pointer") await target.click();
        else {
          await target.focus();
          await page.keyboard.press("Enter");
        }
        await target.waitFor({ state: "detached" });
        await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "combobox");
      }
    }, 45_000);

  test("on a phone the focus goes to the files, so no keyboard opens", async () => {
    s.stage.errors.set("drive/office", 403);
    const { page, attach, click } = await start({ apps: [drive], phone: true });
    await attach();
    await until(page, "Notes.txt");
    await page.waitForTimeout(320);
    await page.getByRole("tab", { name: "Places" }).click();
    await click("Office", { where: "place" });
    await click("Back to Recent", { where: "button" });
    await page.waitForFunction(() => document.activeElement?.classList.contains("fw-scroll"));
  }, 30_000);

  test("the large view gives the focus back first, and a place the person moved to elsewhere keeps it", async () => {
    const { page, attach, click } = await start({ apps: [drive] });
    await attach();
    await click("Notes.txt");
    const chip = page.getByRole("button", { name: "View Notes.txt large" }).last();
    await chip.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Selected", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await poll(async () => (await page.locator("dialog[open]").count()) === 1);
    // Three frames later nothing has moved the focus out of the window.
    const inWindow = () =>
      page.evaluate(async () => {
        for (let frame = 0; frame < 3; frame++) await new Promise((done) => requestAnimationFrame(done));
        return document.activeElement?.closest('[data-port="file-window"]') !== null;
      });
    expect(await inWindow()).toBe(true);
    // Tab moves on from a button that stays; the rule takes nothing from it.
    const layout = page.getByRole("button", { name: "Show as list" });
    await layout.focus();
    await page.keyboard.press("Enter");
    await page.locator(".fw-row").first().waitFor();
    await inWindow();
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("BUTTON");
  }, 30_000);
});
