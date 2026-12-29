import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchBrowser } from "../../../ui/test/browser";
import { answered, createStage, moved, person, poll, type Scene, type Stage, spots, until } from "./choose-files.browser-fixture";
import { boards, drive, letters } from "./choose-files.scenes";

// What changes while the window is open: the signed-in person, and parts that come and go under the pointer.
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
type Kept = { apps: Record<string, { recent: unknown[]; folders: unknown[] }>; folders: { steps: { name: string }[] }[] };
const kept = (page: Page, userId = "person-1") =>
  page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), `cloud:user:${userId}:file-window`) as Promise<Kept | null>;
/** Opens a tab of the phone, once it has stood there long enough to aim at. */
const tab = async (page: Page, name: "Places" | "Recent") => {
  await page.getByRole("tab", { name }).waitFor();
  await page.waitForTimeout(320);
  await page.getByRole("tab", { name }).click();
};
const lastUsed = (page: Page) => page.getByRole("list", { name: "Last used" }).getByRole("button");
/** Leaves "Office" of Drive as the folder used last, and the window closed. */
const useOffice = async (page: Page, phone = false) => {
  const { click, attach } = person(page);
  await attach();
  if (phone) await tab(page, "Places");
  await click("Office", { where: "place" });
  await click("Holidays 2027.xlsx");
  await click("Add", { where: "button" });
  await answered(page);
  await poll(async () => (await kept(page))?.folders.length === 1);
};
const startedOver = "The signed-in person has changed. The window starts from the beginning.";

describe("whose files the window shows and keeps", () => {
  test("someone else signed in before the window opens: nothing of the first person is shown", async () => {
    const { page, attach } = await start({ apps: [drive, letters] });
    await useOffice(page);
    const before = await kept(page);
    s.stage.signIn("person-2");
    const held = Promise.withResolvers<void>();
    for (const app of ["drive", "letters"]) s.stage.gates.set(app, held.promise);
    await attach();
    await until(page, startedOver);
    expect(await page.getByRole("option").filter({ visible: true }).count()).toBe(0);
    expect(await lastUsed(page).count()).toBe(0);
    held.resolve();
    await until(page, "Notes.txt");
    await until(page, "Mira Summer");
    expect(await kept(page)).toEqual(before);
  }, 45_000);

  const moments: { name: string; hold: string; error?: number; change: (page: Page) => Promise<void> }[] = [
    { name: "between two answers", hold: "letters", change: async () => {} },
    {
      name: "before Try again",
      hold: "",
      error: 503,
      change: async (page) => {
        s.stage.errors.clear();
        await person(page).click("Letters: Try again", { where: "button" });
      },
    },
    {
      name: "before the person changes the view",
      hold: "",
      change: (page) => person(page).click("Show as list", { where: "button" }),
    },
  ];
  for (const { name, hold, error, change } of moments)
    test(`someone else signs in ${name}: the window starts over, without the selection, and keeps nothing more`, async () => {
      const gate = Promise.withResolvers<void>();
      if (hold) s.stage.gates.set(hold, gate.promise);
      if (error) s.stage.errors.set("letters", error);
      const { page, attach, click } = await start({ apps: [drive, letters] });
      await attach();
      await click("Notes.txt");
      if (error) await page.getByRole("button", { name: "Letters: Try again" }).waitFor();
      else if (!hold) await until(page, "Mira Summer");
      // Everything the first person was answered is written down before the session changes.
      await poll(async () => {
        const apps = (await kept(page))?.apps ?? {};
        const written = (app: string) => (apps[app]?.recent.length ?? 0) > 0 && (apps[app]?.folders.length ?? 0) > 0;
        return written("drive") && (hold !== "" || error !== undefined || written("letters"));
      });
      const before = await kept(page);
      expect(await page.locator(".fw-chip").count()).toBe(1);
      const asked = s.stage.lists.length;
      s.stage.signIn("person-2");
      await change(page);
      gate.resolve();
      await until(page, startedOver);
      expect(await page.locator(".fw-chip").count()).toBe(0);
      // The applications are asked again, now for the person who is signed in, and typing still searches.
      await poll(() => s.stage.lists.length >= asked + 4);
      await until(page, "Notes.txt");
      expect(await page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("combobox");
      await click("Show as list", { where: "button" });
      await page.locator(".fw-row").first().waitFor();
      expect(await kept(page)).toEqual(before);
    }, 45_000);

  test("a sign-out in a second tab: the open window starts over and leaves nothing behind", async () => {
    const { page, context, attach, click } = await start({ apps: [drive, letters] });
    await attach();
    await click("Notes.txt");
    await poll(async () => (await kept(page))?.apps.letters !== undefined);
    const second = await context.newPage();
    await second.goto(page.url());
    // What `endUserStorage` does as someone signs out there.
    await second.evaluate(() => {
      localStorage.setItem("cloud:user-epoch:person-1", "ended");
      localStorage.setItem("cloud:sign-out-generation", "ended");
      localStorage.removeItem("cloud:user:person-1:file-window");
    });
    s.stage.signIn(null);
    await page.bringToFront();
    await click("Show as list", { where: "button" });
    await until(page, startedOver);
    expect(await page.locator(".fw-chip").count()).toBe(0);
    expect(await kept(page)).toBeNull();
  }, 45_000);

  test("nothing that was asked with a caller's context is kept, neither places nor recent files nor its matching place", async () => {
    const { page, attach, click } = await start({ apps: [drive, letters], query: "?customer=customer-1" });
    await attach();
    await until(page, "Mira Summer");
    await click("All files", { where: "place" });
    await click("Measurements.csv");
    await click("Add", { where: "button" });
    expect(await answered(page)).toEqual(["Measurements.csv"]);
    await attach();
    await click("Office", { where: "place" });
    await click("Holidays 2027.xlsx");
    await click("Add", { where: "button" });
    await answered(page, 2);
    await poll(async () => (await kept(page))?.folders.length === 1);
    expect(s.stage.lists.filter((call) => call.app === "letters" && call.input.recent && call.input.context).length).toBe(2);
    const memory = (await kept(page))!;
    expect(Object.keys(memory.apps)).toEqual(["drive"]);
    expect(memory.folders.map((entry) => entry.steps.at(-1)?.name)).toEqual(["Office"]);
  }, 45_000);
});

/**
 * Presses as soon as an element is gone, in the same frame: faster than any person sees that it went. It takes the first
 * of the points where something stands then, because a point can lie in the gap between two tiles.
 */
const pressOnceGone = (page: Page, selector: string, points: { x: number; y: number }[]) =>
  page.evaluate(
    ({ selector, points }) =>
      new Promise<string>((done) => {
        const press = () => {
          if (document.querySelector(selector)) return;
          changes.disconnect();
          const hits = (at: { x: number; y: number }) => document.elementFromPoint(at.x, at.y)?.closest("[data-aim]");
          const point = points.find(hits) ?? points[0]!;
          const target = document.elementFromPoint(point.x, point.y)!;
          const at = { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, detail: 1 };
          target.dispatchEvent(new PointerEvent("pointerdown", at));
          target.dispatchEvent(new MouseEvent("click", at));
          // A tile also holds the button for its large view, so the name is the one of the tile.
          done(target.closest("[data-aim]")?.getAttribute("title") ?? "");
        };
        const changes = new MutationObserver(press);
        changes.observe(document.body, { childList: true, subtree: true });
        press();
      }),
    { selector, points },
  );
const middle = async (page: Page, selector: string) => {
  const box = (await page.locator(selector).first().boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

describe("something goes and the rest takes its place", () => {
  test("an application that refuses right after opening takes its group away, and a press on what follows does nothing", async () => {
    const refusal = Promise.withResolvers<void>();
    s.stage.gates.set("boards", refusal.promise);
    s.stage.errors.set("boards", 403);
    const slow = Promise.withResolvers<void>();
    s.stage.gates.set("me", slow.promise);
    const { page, attach, click } = await start({ apps: [boards, drive] });
    await attach();
    await until(page, "Training 2027");
    // Drive stands below Boards, so its first places come up to where the ones of Boards were.
    const point = await middle(page, '.fw-side [aria-label="Boards"] h3');
    const pressed = pressOnceGone(page, '.fw-side [aria-label="Boards"]', [{ x: point.x, y: point.y + 60 }]);
    refusal.resolve();
    expect(await pressed).not.toBe("");
    await page.waitForTimeout(350);
    expect(await page.locator(".fw-side-top [aria-current]").innerText()).toBe("Recent");
    slow.resolve();
    await click("Office", { where: "place" });
    await until(page, "Holidays 2027.xlsx");
  }, 45_000);

  test("a notice that goes leaves its place to the files below it, and a second press selects none of them", async () => {
    const { page, attach, click } = await start({ apps: [drive], query: "?maxTotal=50" });
    await attach();
    await click("Photos", { where: "place" });
    for (const name of ["Photo 1.jpg", "Photo 2.jpg", "Photo 3.jpg"]) await click(name);
    const button = (await page.locator(".fw-notice button").first().boundingBox())!;
    const across = [0.5, 0.2, 0.8].map((part) => ({ x: button.x + button.width * part, y: button.y + button.height / 2 }));
    await page.waitForTimeout(320);
    const pressed = pressOnceGone(page, ".fw-notice", across);
    await page.getByRole("button", { name: /^Leave out/ }).click();
    const photo = await pressed;
    expect(photo).toMatch(/^Photo \d+\.jpg$/);
    await page.waitForTimeout(350);
    expect(await page.locator(".fw-chip").count()).toBe(2);
    await click(photo);
    await poll(async () => (await page.locator(".fw-chip").count()) !== 2);
  }, 45_000);

  for (const phone of [false, true])
    test(`a last folder that goes while it is shown leaves its room and nothing moves, ${phone ? "in the tab of a phone" : "in a wide window"}`, async () => {
      const { page, attach, click } = await start({ apps: [drive, letters], phone });
      await useOffice(page, phone);
      const refusal = Promise.withResolvers<void>();
      s.stage.gates.set("drive/", refusal.promise);
      s.stage.errors.set("drive/", 403);
      await attach();
      if (phone) await tab(page, "Places");
      await until(page, "Mira Summer");
      await lastUsed(page).filter({ visible: true }).waitFor();
      await page.waitForTimeout(600);
      const before = await spots(page);
      refusal.resolve();
      await page.locator(".fw-last [data-gone]").waitFor({ state: "attached" });
      expect(moved(before, await spots(page))).toEqual([]);
      expect(await lastUsed(page).filter({ visible: true }).count()).toBe(0);
      // Shown anew, the list has no room for it any more.
      if (phone) await tab(page, "Recent");
      else await click("Mira Summer", { where: "place" });
      if (phone) await tab(page, "Places");
      else await click("Recent", { where: "place" });
      await page.locator(".fw-last").waitFor({ state: "detached" });
    }, 45_000);

  test("a last folder that no longer opens is missing afterwards, at every width", async () => {
    for (const phone of [false, true]) {
      s.stage.reset();
      const { page, attach, click } = await start({ apps: [drive, letters], phone });
      await useOffice(page, phone);
      s.stage.errors.set("drive/office", 404);
      await attach();
      if (phone) await tab(page, "Places");
      expect(await lastUsed(page).count()).toBe(1);
      await page.waitForTimeout(320);
      await lastUsed(page).click();
      await page.getByText("“Office” no longer exists.").waitFor();
      await click("Back to Recent", { where: "button" });
      await until(page, "Notes.txt");
      if (phone) await tab(page, "Places");
      await until(page, "Mira Summer");
      expect(await lastUsed(page).count()).toBe(0);
    }
  }, 60_000);
});
