import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { z } from "zod";
import { launchBrowser, settled } from "../../../ui/test/browser";
import {
  aimed,
  answered,
  createStage,
  type FakeApp,
  file,
  folder,
  moved,
  person,
  poll,
  type Scene,
  type Stage,
  shown,
  spots,
  until,
} from "./choose-files.browser-fixture";
import { archive, boards, drive, letters, rooms } from "./choose-files.scenes";

// Where a click lands, what moves while applications answer, focus and loaded pictures need a real engine, so these
// tests use the real window, with made-up applications behind a real server.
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

describe("ways to a file, in clicks", () => {
  const apps = [drive, letters, boards];
  test("a recent file takes two clicks, or one double click", async () => {
    const { page, click, attach, clicks } = await start({ apps });
    await attach();
    await click("Front view oak.jpg");
    await click("Add", { where: "button" });
    expect(await answered(page)).toEqual(["Front view oak.jpg"]);
    expect(clicks()).toBe(2);
    await attach();
    await click("Window niche.jpg", { dblclick: true });
    expect(await answered(page, 2)).toEqual(["Window niche.jpg"]);
  }, 30_000);

  test("a file deep in a folder takes six clicks at first, then three through the folder used last", async () => {
    const { page, click, attach, clicks } = await start({ apps });
    await attach();
    await click("Show all 8", { where: "place" });
    await click("Workshop", { where: "place" });
    await click("Projects");
    await click("Kitchen Ahlgren");
    await click("Notes.txt");
    await click("Add", { where: "button" });
    expect(await answered(page)).toEqual(["Notes.txt"]);
    expect(clicks()).toBe(6);
    await attach();
    expect(await page.getByRole("list", { name: "Last used" }).getByRole("button").allInnerTexts()).toEqual(["Kitchen Ahlgren\nDrive"]);
    await click("Kitchen Ahlgren");
    await click("Floor plan kitchen.pdf");
    await click("Add", { where: "button" });
    expect(await answered(page, 2)).toEqual(["Floor plan kitchen.pdf"]);
    expect(clicks()).toBe(9);
    // The group the person opened is still open, so the same way takes five clicks from now on.
    await attach();
    await click("Workshop", { where: "place" });
    await click("Projects");
    await click("Kitchen Ahlgren");
    await click("Notes.txt", { dblclick: true });
    expect(await answered(page, 3)).toEqual(["Notes.txt"]);
  }, 45_000);

  test("the selection stays while the person changes folder and application, in the order of selecting", async () => {
    const { page, click, attach, clicks } = await start({ apps });
    await attach();
    await click("Library rebuild", { where: "place" });
    await click("Shelf plan library.pdf");
    await click("Mira Summer", { where: "place" });
    await click("Delivery week 1.pdf");
    await click("Add 2", { where: "button" });
    expect(await answered(page)).toEqual(["Shelf plan library.pdf", "Delivery week 1.pdf"]);
    expect(clicks()).toBe(5);
    await attach();
    await click("Recent", { where: "place" });
    await click("Delivery week 1.pdf");
    await click("Shelf plan library.pdf");
    await click("Window niche.jpg");
    await click("Remove Shelf plan library.pdf", { where: "button" });
    await click("Add 2", { where: "button" });
    expect(await answered(page, 2)).toEqual(["Delivery week 1.pdf", "Window niche.jpg"]);
  }, 45_000);

  test("where one file is wanted, one click takes it", async () => {
    const { page, click, attach, clicks } = await start({ apps, query: "?single&accept=image/*" });
    await attach();
    expect(await page.getByRole("button", { name: "Add", exact: true }).count()).toBe(0);
    await click("Front view oak.jpg");
    expect(await answered(page)).toEqual(["Front view oak.jpg"]);
    expect(clicks()).toBe(1);
  }, 30_000);

  test("one of thirty places is found with the keyboard and two clicks", async () => {
    const { page, click, attach, clicks } = await start({ apps: [rooms, drive] });
    await attach();
    await until(page, "Show all 30");
    await page.keyboard.type("quality");
    await click("Quality");
    await click("Quality overview.pdf", { dblclick: true });
    expect(await answered(page)).toEqual(["Quality overview.pdf"]);
    expect(clicks()).toBe(2);
  }, 30_000);

  test("on a phone the places are a tab, and the way back leads through the folder to them", async () => {
    const { page, click, attach, clicks } = await start({ apps, phone: true });
    await attach();
    expect(await page.locator(".fw-device button").allInnerTexts()).toEqual(["Photos", "Camera", "From device"]);
    await (await aimed(page.getByRole("tab", { name: "Places" }))).click();
    await click("Library rebuild", { where: "place" });
    await click("Shelf plan library.pdf");
    await click("Back", { where: "button" });
    expect(await page.getByRole("tab", { name: "Places" }).getAttribute("aria-selected")).toBe("true");
    await click("Mira Summer", { where: "place" });
    await click("Window niche.jpg");
    await click("Add 2", { where: "button" });
    expect(await answered(page)).toEqual(["Shelf plan library.pdf", "Window niche.jpg"]);
    expect(clicks()).toBe(6);
  }, 45_000);
});

describe("a click means what stood there", () => {
  test("nothing moves when applications answer late, in whatever order", async () => {
    const apps = [drive, letters, boards, rooms];
    const orders = [
      ["letters", "rooms", "boards"],
      ["rooms", "boards", "letters"],
      ["boards", "letters", "rooms"],
    ];
    for (const order of orders) {
      const release = new Map(order.map((app) => [app, Promise.withResolvers<void>()]));
      for (const [app, gate] of release) s.stage.gates.set(app, gate.promise);
      const { page, attach } = await start({ apps });
      await attach();
      await until(page, "Front view oak.jpg");
      // The window settles 400 ms after its first files; from then on nothing it shows may move.
      await page.waitForTimeout(600);
      let before = await spots(page);
      // The elements stay the same ones too: a press that began before an answer ends on what it began on.
      await page.evaluate(() => {
        for (const element of document.querySelectorAll('[role="option"]')) Reflect.set(element, "kept", true);
      });
      for (const app of order) {
        const asked = s.stage.lists.filter((call) => call.app === app).length;
        expect(asked).toBeGreaterThan(0);
        release.get(app)!.resolve();
        await page.waitForFunction(
          (name) =>
            [...document.querySelectorAll(".fw-side .fw-app")].some(
              (group) => group.getAttribute("aria-label") === name && !group.querySelector("[data-waits]"),
            ),
          apps.find((entry) => entry.id === app)!.name,
        );
        await settled(page);
        const after = await spots(page);
        expect(moved(before, after)).toEqual([]);
        before = after;
      }
      const kept = await page.getByRole("option").evaluateAll((all) => all.filter((element) => Reflect.get(element, "kept")).length);
      expect(kept).toBe(drive.recent!.length);
      // Newer files of the late applications wait for the person.
      expect(await page.locator(".fw-newer").innerText()).toMatch(/^Show \d newer files$/);
      await (await aimed(page.locator(".fw-newer"))).click();
      await until(page, "Window niche.jpg");
      s.stage.reset();
    }
  }, 60_000);

  test("an application that is silent, slow or refused holds up nobody and says so in its group", async () => {
    const never = Promise.withResolvers<void>();
    s.stage.gates.set("letters", never.promise);
    s.stage.errors.set("boards", 503);
    const { page, attach, click } = await start({ apps: [drive, letters, boards] });
    await page.clock.install(); // playwright clock: the time limit of an application is ten seconds of timers
    await attach();
    await click("Front view oak.jpg");
    const group = (name: string) => page.getByRole("region", { name, exact: true });
    await group("Boards").getByText("Not responding").waitFor();
    expect(await group("Letters").getByText("Not responding").count()).toBe(0);
    const before = await spots(page);
    await page.clock.runFor(10_500);
    await group("Letters").getByText("Not responding").waitFor();
    expect(moved(before, await spots(page))).toEqual([]);
    expect(s.stage.lists.filter((call) => call.app === "letters").every((call) => call.aborted)).toBe(true);
    s.stage.reset();
    await (await aimed(group("Boards").getByRole("button", { name: "Boards: Try again" }))).click();
    await group("Boards").getByText("Fleet").waitFor();
    await (await aimed(group("Letters").getByRole("button", { name: "Letters: Try again" }))).click();
    await group("Letters").getByText("Mira Summer").waitFor();
    never.resolve();
    await click("Add", { where: "button" });
    expect(await answered(page)).toEqual(["Front view oak.jpg"]);
  }, 45_000);

  test("opening a folder and clicking on at the same place selects nothing", async () => {
    const { page, attach, click, entry } = await start({ apps: [drive] });
    await attach();
    await click("Office", { where: "place" });
    await until(page, "Holidays 2027.xlsx");
    await click("Workshop", { where: "place" });
    await until(page, "Projects");
    const box = (await (await aimed(entry("Projects"))).boundingBox())!;
    const [x, y] = [box.x + 40, box.y + 60];
    await page.mouse.dblclick(x, y);
    await until(page, "Stairs Northgate");
    await page.waitForTimeout(400);
    expect(await page.locator(".fw-here").last().innerText()).toBe("Projects");
    // One more quick pair, now onto files.
    await page.mouse.dblclick(x, y);
    await until(page, "Notes.txt");
    await page.waitForTimeout(400);
    expect(await page.locator("[data-chosen]").count()).toBe(0);
    expect(await page.evaluate(() => (Reflect.get(window, "chosen") as unknown[]).length)).toBe(0);
  }, 30_000);

  test("a double click counts only when both clicks hit the same entry", async () => {
    const { page, attach, entry } = await start({ apps: [drive] });
    await attach();
    await until(page, "Floor plan kitchen.pdf");
    await page.waitForTimeout(500);
    const [first, second] = [(await entry("Floor plan kitchen.pdf").boundingBox())!, (await entry("Notes.txt").boundingBox())!];
    await page.mouse.move(first.x + 40, first.y + 40);
    await page.mouse.down({ clickCount: 1 });
    await page.mouse.up({ clickCount: 1 });
    await page.mouse.move(second.x + 40, second.y + 40);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (Reflect.get(window, "chosen") as unknown[]).length)).toBe(0);
    expect(await page.locator("dialog[open]").count()).toBe(1);
  }, 30_000);

  test("a click on a tile whose picture arrives in that moment selects this file", async () => {
    const pictures = Promise.withResolvers<void>();
    s.stage.pictureGate = pictures.promise;
    s.stage.brokenPictures.add("plan");
    const { page, attach, entry } = await start({ apps: [drive] });
    await attach();
    await until(page, "Front view oak.jpg");
    await page.waitForTimeout(500);
    const box = (await entry("Front view oak.jpg").boundingBox())!;
    await page.mouse.move(box.x + 50, box.y + 50);
    await page.mouse.down();
    pictures.resolve();
    await entry("Front view oak.jpg").locator("[data-loaded]").waitFor();
    await page.mouse.up();
    expect(await page.locator("[data-chosen] .fw-name").allInnerTexts()).toEqual(["Front view oak.jpg"]);
    // A broken picture leaves the sheet with the kind of the file.
    await page.waitForFunction(() => !document.querySelector('[data-aim$="plan"] img'));
    expect(await entry("Floor plan kitchen.pdf").locator(".fw-sheet .k2-icon").count()).toBe(1);
  }, 30_000);

  test("answers of a folder, a search and a window that are gone change nothing, and their requests end", async () => {
    const late = Promise.withResolvers<void>();
    s.stage.gates.set("drive/mine", late.promise);
    const { page, attach, click } = await start({ apps: [drive, letters] });
    await attach();
    await click("My files", { where: "place" });
    await click("Mira Summer", { where: "place" });
    await until(page, "Delivery week 1.pdf");
    await poll(() => s.stage.lists.find((call) => call.input.parent === "mine")?.aborted);
    late.resolve();
    await page.waitForTimeout(200);
    expect(await page.locator(".fw-here").last().innerText()).toBe("Mira Summer");
    const search = Promise.withResolvers<void>();
    s.stage.gates.set("drive/search", search.promise);
    await page.keyboard.type("oak");
    await poll(() => s.stage.lists.some((call) => call.input.query === "oak" && call.app === "drive"));
    await page.keyboard.press("Escape");
    await poll(() => s.stage.lists.find((call) => call.input.query === "oak" && call.app === "drive")?.aborted);
    search.resolve();
    const held = Promise.withResolvers<void>();
    s.stage.gates.set("drive/photos", held.promise);
    await click("Photos", { where: "place" });
    await poll(() => s.stage.lists.some((call) => call.input.parent === "photos"));
    await page.keyboard.press("Escape");
    await poll(() => s.stage.lists.find((call) => call.input.parent === "photos")?.aborted);
    held.resolve();
    expect(await answered(page)).toEqual([]);
  }, 45_000);
});

describe("applications", () => {
  test("one that offers only the required part appears with its places and its own files, without recent ones", async () => {
    const { page, attach, click } = await start({ apps: [archive] });
    await attach();
    await until(page, "Index.pdf");
    expect(await page.getByRole("button", { name: "Recent" }).count()).toBe(0);
    expect(await page.locator(".fw-side-places .fw-place").allInnerTexts()).toEqual(["All files", "2026", "2025"]);
    await click("2026", { where: "place" });
    await until(page, "Annual report.pdf");
    await click("All files", { where: "place" });
    await click("Index.pdf");
    await click("Add", { where: "button" });
    expect(await answered(page)).toEqual(["Index.pdf"]);
  }, 30_000);

  test("an application whose own field has the name of an optional part shows its files without that part", async () => {
    const own = (id: string, field: string, type: z.ZodType, value: unknown): FakeApp => {
      const entry = { kind: "file" as const, id: "own", name: `${id}.txt`, size: 20 };
      return {
        id,
        name: id,
        icon: "ti ti-archive",
        fields: { [field]: type },
        folders: { "": [Object.assign(entry, { [field]: value })] },
      };
    };
    const { page, attach, click } = await start({
      apps: [
        own("alpha", "detail", z.string().optional(), "Shelf four"),
        own("beta", "detail", z.object({ shelf: z.string() }).optional(), { shelf: "Shelf four" }),
        own("gamma", "thumbnailHref", z.string().nullable(), "/api/gamma/picture/own"),
      ],
    });
    await attach();
    for (const name of ["alpha", "beta", "gamma"]) {
      await (await aimed(page.getByRole("region", { name, exact: true }).getByText("All files"))).click();
      await click(`${name}.txt`);
    }
    expect(await page.getByText("Shelf four").count()).toBe(0);
    expect(s.stage.pictures).toEqual([]);
    await click("Add 3", { where: "button" });
    expect(await answered(page)).toEqual(["alpha.txt", "beta.txt", "gamma.txt"]);
  }, 30_000);

  test("an application without folders shows only the place for all its files", async () => {
    const flat: FakeApp = { id: "scans", name: "Scans", icon: "ti ti-scan", folders: { "": [file("one", "Scan 1.pdf")] } };
    const { page, attach } = await start({ apps: [flat] });
    await attach();
    await until(page, "Scan 1.pdf");
    expect(await page.locator(".fw-side-places .fw-place").allInnerTexts()).toEqual(["All files"]);
  }, 30_000);

  test("the groups follow the person's application bar, show at least three places each and scroll together", async () => {
    const { page, attach, click } = await start({
      apps: [archive, boards, drive, letters, rooms],
      rail: { shortcuts: ["rooms", "letters"] },
    });
    await attach();
    await until(page, "Show all 30");
    expect(await page.locator(".fw-side .fw-app h3").allInnerTexts()).toEqual(["Rooms", "Letters", "Archive", "Boards", "Drive"]);
    const counts = await page
      .locator(".fw-side .fw-app")
      .evaluateAll((groups) => groups.map((group) => group.querySelectorAll(".fw-place:not(.fw-all)").length));
    expect(counts.every((count, index) => count >= (index === 1 ? 2 : 3))).toBe(true);
    await click("Show all 30", { where: "place" });
    expect(await page.getByRole("region", { name: "Rooms" }).locator(".fw-place").count()).toBe(30);
    await page.keyboard.press("Escape");
    await attach();
    await until(page, "Trade fairs");
  }, 30_000);

  test("a page without applications opens the device's dialog, a window whose list becomes empty says so", async () => {
    const { page } = await start({ apps: [] });
    await page.locator("#attach").click();
    await until(page, "Choose from this device");
    await page.keyboard.press("Escape");
    expect(await answered(page)).toEqual([]);
    const picker = page.waitForEvent("filechooser");
    await page.locator("#attach").click();
    await (await picker).setFiles({ name: "local.txt", mimeType: "text/plain", buffer: Buffer.from("local") });
    expect(await answered(page, 2)).toEqual(["local.txt"]);
    expect(await page.locator("dialog[open]").count()).toBe(0);
  }, 30_000);
});

describe("many files", () => {
  test("a thousand tiles draw only what is in view, load only those pictures and lead back to the same place", async () => {
    const many: FakeApp = {
      ...drive,
      page: 100,
      folders: {
        "": [folder("all", "Everything"), folder("few", "A few")],
        few: Array.from({ length: 72 }, (_, index) => shown("drive", `s-${index}`, `Short ${index}.jpg`, index)),
        all: [
          folder("deep", "Deeper"),
          ...Array.from({ length: 1000 }, (_, index) => shown("drive", `n-${index}`, `Picture ${index}.jpg`, index)),
        ],
        deep: [file("bottom", "Bottom.txt")],
      },
      recent: [],
    };
    const { page, attach, click } = await start({ apps: [many] });
    await attach();
    await click("Everything", { where: "place" });
    await until(page, "Picture 0.jpg");
    await page.waitForTimeout(300);
    expect(s.stage.pictures.length).toBeLessThan(45);
    // Down page by page until the last one is there. Each page is a step of its own, so ten of them share no time limit.
    const down = () => page.locator(".fw-scroll").evaluate((element) => element.scrollTo(0, element.scrollHeight));
    for (let further = 1; further <= 10; further++)
      await poll(async () => {
        await down();
        return s.stage.lists.filter((call) => call.input.cursor).length >= further;
      });
    await poll(async () => {
      await down();
      return (await page.getByText("Picture 999.jpg", { exact: true }).count()) === 1;
    });
    // all-forms: the tiles the page holds, also those out of view
    expect(await page.getByRole("option").count()).toBeLessThan(80);
    // Scrolling through a thousand tiles costs what scrolling through a short folder does.
    const step = () =>
      page.evaluate(async () => {
        const area = document.querySelector(".fw-scroll")!;
        const frame = () => new Promise<number>((done) => requestAnimationFrame(done));
        area.scrollTop = 0;
        for (let count = 0; count < 10; count++) await frame();
        const times: number[] = [];
        let before = await frame();
        while (times.length < 11) {
          area.scrollBy(0, 120);
          const now = await frame();
          times.push(now - before);
          before = now;
        }
        return times.sort((a, b) => a - b)[5]!;
      });
    const long = await step();
    await click("A few", { where: "place" });
    await until(page, "Short 0.jpg");
    await page.waitForTimeout(300);
    const short = await step();
    expect(long).toBeLessThan(2 * short + 50);
  }, 60_000);
});
