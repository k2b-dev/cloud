import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchBrowser } from "../../../ui/test/browser";
import {
  aimed,
  answered,
  bring,
  chosen,
  createStage,
  file,
  moved,
  person,
  poll,
  type Scene,
  type Stage,
  spots,
  switchPerson,
  until,
} from "./choose-files.browser-fixture";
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
  await (await aimed(page.getByRole("tab", { name }))).click();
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
const appsFailed = "The apps could not be loaded. Files from this device are still possible.";
const personChanged = "The signed-in person has changed, so nothing was added. Choose the files again.";
/** The window closed by itself, said why, and answered with no files. */
const closedFor = async (page: Page, results = 1) => {
  await until(page, personChanged);
  await page.locator('[data-port="file-window"]').waitFor({ state: "detached" });
  await poll(async () => (await chosen(page)).length === results);
  expect((await chosen(page)).at(-1)).toEqual([]);
};
/** What `endUserStorage` does as the first person signs out in another tab. */
const signOutElsewhere = async (page: Page, context: Awaited<ReturnType<typeof start>>["context"]) => {
  const second = await context.newPage();
  await second.goto(page.url());
  await second.evaluate(() => {
    localStorage.setItem("cloud:user-epoch:person-1", "ended");
    localStorage.setItem("cloud:sign-out-generation", "ended");
    localStorage.removeItem("cloud:user:person-1:file-window");
  });
  await page.bringToFront();
};

describe("whose files the window shows and keeps", () => {
  for (const nameless of [false, true])
    test(`someone else signed in before the window opens, on a page that names ${nameless ? "nobody" : "the first person"}`, async () => {
      const { page, attach } = await start({ apps: [drive, letters], nameless });
      await useOffice(page);
      const before = await kept(page);
      s.stage.signIn("person-2");
      await page.locator("#attach").click();
      await closedFor(page, 2);
      const held = Promise.withResolvers<void>();
      for (const app of ["drive", "letters"]) s.stage.gates.set(app, held.promise);
      await attach();
      await until(page, "Drive");
      expect(await page.getByRole("option").filter({ visible: true }).count()).toBe(0);
      expect(await lastUsed(page).count()).toBe(0);
      held.resolve();
      await until(page, "Notes.txt");
      await until(page, "Mira Summer");
      // The window belongs to the second person now, and keeps for them.
      await poll(async () => (await kept(page, "person-2"))?.apps.letters !== undefined);
      expect(await kept(page)).toEqual(before);
    }, 45_000);

  type Moment = {
    name: string;
    hold?: string;
    error?: number;
    ready?: (page: Page) => Promise<void>;
    change: (page: Page) => Promise<unknown>;
  };
  const place = (page: Page, name: string) => person(page).click(name, { where: "place" });
  const button = (page: Page, name: string) => person(page).click(name, { where: "button" });
  const visitOffice = async (page: Page) => {
    await place(page, "Office");
    await until(page, "Holidays 2027.xlsx");
  };
  const moments: Moment[] = [
    { name: "between two answers", hold: "letters", change: async () => {} },
    { name: "before a folder opens", change: (page) => place(page, "Office") },
    {
      name: "before a folder opens that the window already read",
      ready: async (page) => {
        await visitOffice(page);
        await button(page, "Recent");
      },
      change: (page) => place(page, "Office"),
    },
    { name: "before the person comes back to Recent", ready: visitOffice, change: (page) => button(page, "Recent") },
    { name: "before a search", change: (page) => page.keyboard.type("photo") },
    { name: "before the large view reads a file", change: (page) => page.keyboard.press(" ") },
    { name: "before Add", change: (page) => button(page, "Add") },
    {
      name: "before Add, with a file that the large view already read",
      ready: async (page) => {
        await page.keyboard.press(" ");
        await page.getByText("drive notes").waitFor();
        await page.keyboard.press("Escape");
        await page.locator("dialog[open]").nth(1).waitFor({ state: "detached" });
      },
      change: (page) => button(page, "Add"),
    },
    { name: "and the person comes back to the tab", change: (page) => page.evaluate(() => window.dispatchEvent(new Event("focus"))) },
    {
      name: "before Try again",
      error: 503,
      change: async (page) => {
        s.stage.errors.clear();
        await person(page).click("Letters: Try again", { where: "button" });
      },
    },
    {
      name: "before the person changes the view",
      change: (page) => person(page).click("Show as list", { where: "button" }),
    },
  ];
  for (const { name, hold, error, ready, change } of moments)
    test(`someone else signs in ${name}: the window closes, says why, hands nothing over and keeps nothing more`, async () => {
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
        return written("drive") && (hold !== undefined || error !== undefined || written("letters"));
      });
      await ready?.(page);
      const before = await kept(page);
      expect(await page.locator(".fw-chip").count()).toBe(1);
      const [asked, catalogs] = [s.stage.lists.length, s.stage.catalogs];
      await switchPerson(s.stage, page, "person-2");
      await change(page);
      gate.resolve();
      await closedFor(page);
      // The focus goes back in the frame after the window went.
      await poll(() => page.evaluate(() => document.activeElement?.id === "attach"));
      expect(await kept(page)).toEqual(before);
      // The next window begins as on a new page: with the applications of the person who is signed in, asked anew.
      await attach();
      await poll(() => s.stage.lists.length >= asked + 4);
      expect(s.stage.catalogs).toBe(catalogs + 1);
      expect(await page.locator(".fw-chip").count()).toBe(0);
      await click("Notes.txt");
      await click("Add", { where: "button" });
      expect(await answered(page, 2)).toEqual(["Notes.txt"]);
      expect(await kept(page)).toEqual(before);
    }, 45_000);

  test("files of two people are never handed over together, however late the server says who is signed in", async () => {
    const { page, attach, click } = await start({ apps: [drive, letters] });
    await attach();
    await click("Notes.txt");
    await until(page, "Mira Summer");
    await poll(async () => Object.keys((await kept(page))?.apps ?? {}).length === 2);
    await switchPerson(s.stage, page, "person-2");
    const silent = Promise.withResolvers<void>();
    s.stage.gates.set("me", silent.promise);
    await click("Office", { where: "place" });
    await until(page, "Holidays 2027.xlsx");
    await click("Recent", { where: "button" });
    await click("Office", { where: "place" });
    await click("Holidays 2027.xlsx");
    await click("Add 2", { where: "button" });
    await poll(() => s.stage.reads.length === 2);
    await page.waitForTimeout(300);
    expect(await chosen(page)).toEqual([]);
    silent.resolve();
    await closedFor(page);
  }, 45_000);

  test("every window belongs to one person, also when the first one comes back", async () => {
    const { page, attach, click } = await start({ apps: [drive, letters] });
    for (const [index, next] of ["person-2", null, "person-1"].entries()) {
      await attach();
      await click("Notes.txt");
      expect(await page.locator(".fw-chip").count()).toBe(1);
      // Every answer of an application sets off a question, so all of them have to be there before the person changes.
      await page.waitForFunction(() => !document.querySelector(".fw-side [data-waits], .fw-turns"));
      await until(page, "Mira Summer");
      await switchPerson(s.stage, page, next);
      await click("Office", { where: "place" });
      await closedFor(page, index + 1);
    }
  }, 45_000);

  for (const phone of [false, true])
    for (const how of ["says nothing", "answers late"] as const)
      test(`a page that names nobody shows no application before the server has named the person, who changes while it ${how}, ${phone ? "390" : "1440"} px`, async () => {
        const late = Promise.withResolvers<void>();
        if (how === "answers late") s.stage.gates.set("me", late.promise);
        else s.stage.errors.set("me", 503);
        const { page, attach, click } = await start({ apps: [drive, letters], nameless: true, phone, query: "?accept=.txt,.xlsx" });
        await attach();
        if (how === "says nothing") await page.getByText(appsFailed).waitFor();
        await poll(() => s.stage.asked > 0 && s.stage.catalogs > 0);
        // Longer than the window waits for what it keeps.
        await page.waitForTimeout(1_300);
        expect(await page.getByRole("option").filter({ visible: true }).count()).toBe(0);
        expect(s.stage.lists).toEqual([]);
        // Nor does it hold files of this device for somebody it does not know.
        await bring(page, "drop", ".fw-main", [
          { name: "mine.txt", type: "text/plain", size: 4 },
          { name: "mine.png", type: "image/png", size: 4 },
        ]);
        await until(page, "It is unclear who is signed in, so nothing was added.");
        expect(await page.locator(".fw-chip").count()).toBe(0);
        s.stage.signIn("person-2");
        s.stage.errors.delete("me");
        late.resolve();
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await click("Notes.txt");
        await click("Stock list.xlsx");
        await click("Add 2", { where: "button" });
        expect(await answered(page)).toEqual(["Notes.txt", "Stock list.xlsx"]);
        expect(await kept(page)).toBeNull();
      }, 45_000);

  test("a page that names nobody offers Try again when the server cannot say who it is", async () => {
    s.stage.errors.set("me", 503);
    const { page, attach, click } = await start({ apps: [drive], nameless: true });
    await attach();
    await page.getByText(appsFailed).waitFor();
    await click("Try again", { where: "button" });
    await page.getByText(appsFailed).waitFor();
    s.stage.errors.delete("me");
    await click("Try again", { where: "button" });
    await click("Notes.txt");
    await click("Add", { where: "button" });
    expect(await answered(page)).toEqual(["Notes.txt"]);
  }, 45_000);

  test("after a sign-out, the next window shows nothing until the server has named somebody", async () => {
    const { page, context, attach, click } = await start({ apps: [drive, letters] });
    await attach();
    await click("Notes.txt");
    await until(page, "Mira Summer");
    await signOutElsewhere(page, context);
    await closedFor(page);
    s.stage.errors.set("me", 503);
    s.stage.signIn("person-2");
    await attach();
    await page.getByText(appsFailed).waitFor();
    expect(await page.getByRole("option").filter({ visible: true }).count()).toBe(0);
    s.stage.signIn("person-3");
    s.stage.errors.delete("me");
    await click("Try again", { where: "button" });
    await click("Notes.txt");
    await click("Add", { where: "button" });
    expect(await answered(page, 2)).toEqual(["Notes.txt"]);
  }, 45_000);

  test("the applications of the first person are gone, also when those of the next one cannot be loaded", async () => {
    s.stage.allowed.set("person-1", ["drive", "boards"]);
    s.stage.allowed.set("person-2", ["letters"]);
    const { page, attach, click } = await start({ apps: [drive, boards, letters] });
    await attach();
    await until(page, "Boards");
    await switchPerson(s.stage, page, "person-2");
    await click("Office", { where: "place" });
    await closedFor(page);
    s.stage.catalog = 503;
    await attach();
    await page.getByText("The apps could not be loaded.").waitFor();
    expect(await page.locator(".fw-app").count()).toBe(0);
    s.stage.catalog = 200;
    await click("Try again", { where: "button" });
    await until(page, "Mira Summer");
    expect(await page.locator(".fw-app h3").allInnerTexts()).toEqual(["Letters"]);
  }, 45_000);

  test("the applications of the first person that are still under way never reach the next window", async () => {
    s.stage.allowed.set("person-1", ["drive", "boards"]);
    s.stage.allowed.set("person-2", ["letters"]);
    const { page, attach } = await start({ apps: [drive, boards, letters] });
    const [me, first] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    s.stage.gates.set("me", me.promise);
    s.stage.catalogGate = first.promise;
    await attach();
    await poll(() => s.stage.catalogs === 1);
    s.stage.signIn("person-2");
    me.resolve();
    await closedFor(page);
    s.stage.catalogGate = undefined;
    await attach();
    await until(page, "Mira Summer");
    first.resolve();
    await page.waitForTimeout(300);
    expect(await page.locator(".fw-app h3").allInnerTexts()).toEqual(["Letters"]);
    await page.keyboard.press("Escape");
    await attach();
    await until(page, "Mira Summer");
    expect(await page.locator(".fw-app h3").allInnerTexts()).toEqual(["Letters"]);
  }, 45_000);

  for (const phone of [false, true])
    test(`a page that names nobody asks the server: the view and the last folder come back, ${phone ? "390" : "1440"} px`, async () => {
      const { page, context, attach, click } = await start({ apps: [drive, letters], nameless: true, phone });
      await useOffice(page, phone);
      await attach();
      await click("Show as list", { where: "button" });
      await poll(async () => /"view":"list"/.test(JSON.stringify(await kept(page))));
      const next = await start({ apps: [drive, letters], nameless: true, phone, context: await context.storageState() });
      await next.attach();
      await next.page.locator(".fw-row").first().waitFor();
      if (phone) await tab(next.page, "Places");
      await lastUsed(next.page).filter({ visible: true, hasText: "Office" }).waitFor();
      if (phone) await tab(next.page, "Recent");
      await next.click("Notes.txt");
      await switchPerson(s.stage, next.page, "person-2");
      await next.click("Add", { where: "button" });
      await closedFor(next.page);
    }, 45_000);

  test("a visitor of a page without a person costs one question", async () => {
    s.stage.signIn(null);
    s.stage.catalog = 401;
    const { page, attach } = await start({ apps: [], nameless: true, userId: null });
    await attach();
    await page.getByText("No app offers files.").waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await bring(page, "drop", ".fw-main", [
      { name: "one.txt", type: "text/plain", size: 4 },
      { name: "two.txt", type: "text/plain", size: 4 },
    ]);
    expect(await answered(page)).toEqual(["one.txt", "two.txt"]);
    expect(s.stage.asked).toBe(1);
  }, 30_000);

  test("while the server cannot say who is signed in, nothing is handed over, and Try again does it", async () => {
    const { page, attach, click } = await start({ apps: [drive] });
    await attach();
    await click("Notes.txt");
    s.stage.errors.set("me", 503);
    await click("Office", { where: "place" });
    await click("Holidays 2027.xlsx");
    await click("Add 2", { where: "button" });
    await until(page, "It is unclear who is signed in, so nothing was added.");
    expect(await chosen(page)).toEqual([]);
    expect(await page.locator(".fw-chip").count()).toBe(2);
    s.stage.errors.delete("me");
    await click("Try again", { where: "button" });
    expect(await answered(page)).toEqual(["Notes.txt", "Holidays 2027.xlsx"]);
    expect(s.stage.reads.length).toBe(2);
  }, 45_000);

  test("a sign-out in a second tab closes the open window at once, and leaves nothing behind", async () => {
    const { page, context, attach, click } = await start({ apps: [drive, letters] });
    await attach();
    await click("Notes.txt");
    await poll(async () => (await kept(page))?.apps.letters !== undefined);
    // Also when the server says nothing any more.
    s.stage.gates.set("me", new Promise(() => {}));
    await signOutElsewhere(page, context);
    await closedFor(page);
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
 * of the points where something stands then, because a point can lie in the gap between two tiles. `comes` says that the
 * element is still to come.
 */
const pressOnceGone = (page: Page, selector: string, points: { x: number; y: number }[], comes = false) =>
  page.evaluate(
    ({ selector, points, comes }) =>
      new Promise<string>((done) => {
        let came = !comes;
        const press = () => {
          const stands = document.querySelector(selector) !== null;
          came ||= stands;
          if (stands || !came) return;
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
    { selector, points, comes },
  );
const middle = async (page: Page, selector: string) => {
  const box = (await page.locator(selector).first().boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

describe("something goes and the rest takes its place", () => {
  test("an application that refuses right after opening takes its group away, and a press on what follows does nothing", async () => {
    s.stage.gates.set("boards", new Promise(() => {}));
    s.stage.errors.set("boards", 403);
    const slow = Promise.withResolvers<void>();
    s.stage.gates.set("me", slow.promise);
    const { page, attach, click } = await start({ apps: [boards, drive] });
    await attach();
    await until(page, "Training 2027");
    // Drive stands below Boards, so its first places come up to where the ones of Boards were.
    const point = await middle(page, '.fw-side [aria-label="Boards"] h3');
    await page.keyboard.press("Escape");
    await page.locator('[data-port="file-window"]').waitFor({ state: "detached" });
    // A refusal takes the group away only while the sidebar is still new. So it comes by itself this time, soon after the
    // answer of Drive, and does not wait for a test on a slow machine.
    const asked = () => s.stage.lists.filter(({ app }) => app === "drive").length;
    const before = asked();
    s.stage.gates.set(
      "boards",
      poll(() => asked() > before).then(() => Bun.sleep(200)),
    );
    const pressed = pressOnceGone(page, '.fw-side [aria-label="Boards"]', [{ x: point.x, y: point.y + 60 }], true);
    await attach();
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
      await (await aimed(lastUsed(page))).click();
      await page.getByText("“Office” no longer exists.").waitFor();
      await click("Back to Recent", { where: "button" });
      await until(page, "Notes.txt");
      if (phone) await tab(page, "Places");
      await until(page, "Mira Summer");
      expect(await lastUsed(page).count()).toBe(0);
    }
  }, 60_000);
});

describe("an application leaves the list while the window is open", () => {
  /** A second window that shows the applications it knows, until `answer` lets the catalog answer without Drive. */
  const second = async (phone: boolean, apps: Scene["apps"] = [drive, letters], query?: string) => {
    const started = await start({ apps, phone, query });
    const { page, attach } = started;
    await attach();
    await until(page, "Notes.txt");
    await until(page, "Window niche.jpg");
    await page.keyboard.press("Escape");
    await page.locator('[data-port="file-window"]').waitFor({ state: "detached" });
    const catalog = Promise.withResolvers<void>();
    s.stage.catalogGate = catalog.promise;
    s.stage.allowed.set("person-1", ["letters"]);
    const answer = async () => {
      const response = page.waitForResponse("**/api/capabilities/v1/catalog*");
      catalog.resolve();
      await (await response).finished();
    };
    /** Goes on once the window took the answer in: the group in the sidebar is gone, or keeps its rows and says so. */
    const leave = async () => {
      // The window has stood for a moment, so the files keep their places.
      await page.waitForTimeout(600);
      await answer();
      const group = page.locator('.fw-side [aria-label="Drive"]');
      if (!phone) return group.getByText("Not available").waitFor();
      await tab(page, "Places");
      await group.waitFor({ state: "detached" });
      await tab(page, "Recent");
    };
    await attach();
    return { ...started, answer, leave };
  };

  for (const phone of [false, true]) {
    const size = phone ? "390 px" : "1440 px";
    test(`a file that was selected from it before is still added, ${size}`, async () => {
      const { page, click, leave } = await second(phone);
      await click("Notes.txt");
      await click("Window niche.jpg");
      await leave();
      await click("Add 2", { where: "button" });
      expect(await answered(page, 2)).toEqual(["Notes.txt", "Window niche.jpg"]);
    }, 45_000);

    test(`its file is named when it can no longer be loaded, and the others are added without it, ${size}`, async () => {
      s.stage.errors.set("read/drive:notes", 500);
      const { page, click, leave } = await second(phone);
      await click("Notes.txt");
      await click("Window niche.jpg");
      await leave();
      await click("Add 2", { where: "button" });
      await page.getByText("Loading “Notes.txt” failed.").waitFor();
      expect(await page.locator(".fw-chip").count()).toBe(2);
      await click("Add the others", { where: "button" });
      expect(await answered(page, 2)).toEqual(["Window niche.jpg"]);
    }, 45_000);
  }

  test("a single file is still added, and a file above the limit of the application stays blocked, on a phone", async () => {
    const small = { ...drive, maxBytes: 1_000 };
    const { page, click, leave } = await second(true, [small, letters], "?single=1");
    await until(page, "Notes.txt");
    await leave();
    expect(await page.getByRole("option", { name: /^Tour of the hall/ }).getAttribute("aria-disabled")).toBe("true");
    await click("Notes.txt");
    expect(await answered(page, 2)).toEqual(["Notes.txt"]);
  }, 45_000);

  test("an open folder of it keeps its name in the path and reads its next page, on a phone", async () => {
    const photos = Array.from({ length: 80 }, (_, index) => file(`scan-${index}`, `Scan ${index + 1}.jpg`));
    const paged = { ...drive, page: 60, folders: { ...drive.folders, photos } };
    const { page, click, answer } = await second(true, [paged, letters]);
    await page.getByRole("combobox").fill("photos");
    await click("Photos");
    await until(page, "Scan 1.jpg");
    await answer();
    // Nothing on the screen may change now, so there is no sign to wait for.
    await page.waitForTimeout(400);
    expect(await page.locator(".fw-two small").innerText()).toBe("Drive");
    expect(s.stage.lists.some(({ app, input }) => app === "drive" && input.cursor)).toBe(false);
    await page.locator(".fw-scroll").evaluate((area) => area.scrollTo(0, area.scrollHeight));
    await poll(() => s.stage.lists.some(({ app, input }) => app === "drive" && input.cursor === "60"));
    await page.locator(".fw-scroll").evaluate((area) => area.scrollTo(0, area.scrollHeight));
    await until(page, "Scan 80.jpg");
  }, 45_000);
});
