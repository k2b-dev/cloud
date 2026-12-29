import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import { launchBrowser } from "../../../ui/test/browser";
import { answered, chosen, createStage, type FakeApp, file, folder, poll, type Scene, type Stage } from "./choose-files.browser-fixture";
import { archive, boards, drive, letters } from "./choose-files.scenes";

// The options of `chooseFiles`, one by one, through the real window: user activation for the device's dialog, focus and
// the dialogs around it depend on a real engine.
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
  return page;
};
const attach = async (page: Page) => {
  await page.locator("#attach").click();
  await page.locator('[data-port="file-window"]').waitFor();
};
const option = (page: Page, name: string) => page.getByRole("option", { name });
/** One click on a file or folder that has stood there long enough to aim at. */
const click = async (page: Page, name: string) => {
  await option(page, name).first().waitFor();
  await page.waitForTimeout(320);
  // A file that is not possible answers a click with the reason, so it can be clicked although it is marked disabled.
  await option(page, name).first().click({ force: true });
};
/** A press on something that has just come, once a person can have seen and aimed at it. */
const press = async (page: Page, target: Locator) => {
  await target.waitFor();
  await page.waitForTimeout(320);
  await target.click();
};
const openPlace = async (page: Page, name: string) => {
  const place = page.locator(".fw-place", { hasText: name }).first();
  await place.waitFor();
  await page.waitForTimeout(320);
  await place.click();
  await page.locator(".fw-scroll:not([aria-busy])").waitFor();
};
const notice = (page: Page) => page.locator(".fw-notice > span").innerText();
const add = (page: Page, count = 1) => page.getByRole("button", { name: count > 1 ? `Add ${count}` : "Add", exact: true });
const local = (name: string, size: number, mimeType = "text/plain") => ({ name, mimeType, buffer: Buffer.alloc(size, "a") });
/** Drops or pastes files over an element of the window, as a browser does. */
const bring = (page: Page, how: "drop" | "paste", selector: string, files: { name: string; type: string; size: number }[]) =>
  page.evaluate(
    ({ how, selector, files }) => {
      const data = new DataTransfer();
      for (const { name, type, size } of files) data.items.add(new File(["a".repeat(size)], name, { type }));
      const target = document.querySelector(selector)!;
      if (how === "paste") {
        const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
        // WebKit leaves out the files of a made event.
        if (!event.clipboardData?.files.length) Object.defineProperty(event, "clipboardData", { value: data });
        target.dispatchEvent(event);
        return;
      }
      for (const type of ["dragenter", "dragover", "drop"])
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer: data }));
    },
    { how, selector, files },
  );
const sized: FakeApp = {
  id: "sized",
  name: "Sized",
  icon: "ti ti-ruler",
  maxBytes: 900,
  folders: {
    "": [
      file("a", "a.txt", { size: 400 }),
      file("b", "b.txt", { size: 500 }),
      file("c", "c.txt", { size: 300 }),
      file("big", "big.txt", { size: 5_000 }),
      file("picture", "picture.png", { size: 70 }),
    ],
  },
};
const fill = () => {
  for (const entry of sized.folders[""]!)
    if (entry.kind === "file" && entry.id !== "picture")
      s.stage.contents.set(`sized:${entry.id}`, entry.id.repeat(entry.size).slice(0, entry.size));
};

describe("options", () => {
  test("accept: a file of another type stays in view with the reason, and other files are counted where only pictures are possible", async () => {
    fill();
    const page = await start({ apps: [sized], query: "?accept=.txt" });
    await attach(page);
    await click(page, "picture.png");
    expect(await notice(page)).toBe("picture.png: This file type is not possible here");
    expect(await option(page, "picture.png").getAttribute("aria-disabled")).toBe("true");
    const pictures = await start({ apps: [sized], query: "?accept=image/*" });
    await attach(pictures);
    await option(pictures, "picture.png").waitFor();
    expect(await pictures.getByRole("option").filter({ visible: true }).count()).toBe(1);
    await pictures.getByText("4 other files are hidden. Only pictures are possible here.").waitFor();
  }, 30_000);

  test("maxBytes and the application's own limit: a larger file shows the smaller limit and is not added", async () => {
    fill();
    const page = await start({ apps: [sized], query: "?max=450" });
    await attach(page);
    await option(page, "b.txt").getByText("Over 450 bytes").or(option(page, "b.txt").getByText("Over 450 B")).waitFor();
    await click(page, "a.txt");
    await add(page).click();
    expect(await answered(page)).toEqual(["a.txt"]);
    const own = await start({ apps: [sized] });
    await attach(own);
    await click(own, "big.txt");
    expect(await notice(own)).toMatch(/^big\.txt: Too large, up to 900/);
    expect(await own.locator("[data-chosen]").count()).toBe(0);
  }, 30_000);

  test("maxFiles and maxTotalBytes count over all applications, say why and take nothing away", async () => {
    fill();
    const page = await start({ apps: [sized, archive], query: "?maxFiles=2&maxTotal=800" });
    await attach(page);
    await openPlace(page, "All files");
    await click(page, "Index.pdf");
    await page.locator(".fw-app", { hasText: "Sized" }).locator(".fw-place").click();
    await click(page, "a.txt");
    await click(page, "c.txt");
    expect(await notice(page)).toBe("Up to 2 files are possible here.");
    expect(await add(page, 3).isDisabled()).toBe(true);
    await page.getByRole("button", { name: "Remove Index.pdf" }).click();
    expect(await page.locator(".fw-notice").count()).toBe(0);
    await click(page, "c.txt");
    await click(page, "b.txt");
    expect(await notice(page)).toMatch(/^The files are 900 .+ together\. Up to 800 .+ together is possible\.$/);
    expect(await add(page, 2).isDisabled()).toBe(true);
    await press(page, page.getByRole("button", { name: "Leave out “b.txt”" }));
    await add(page).click();
    expect(await answered(page)).toEqual(["a.txt"]);
  }, 40_000);

  test("context reaches only an application that accepts it, whose matching files are one click away", async () => {
    const page = await start({ apps: [drive, letters], query: "?customer=customer-1&noMatching=Nothing%20for%20this%20customer" });
    await attach(page);
    await page.locator(".fw-app", { hasText: "Letters" }).locator(".fw-place", { hasText: "All files" }).click();
    await click(page, "Measurements.csv");
    await add(page).click();
    expect(await answered(page)).toEqual(["Measurements.csv"]);
    expect(s.stage.lists.filter((call) => call.app === "drive").every((call) => call.input.context === undefined)).toBe(true);
    expect(s.stage.lists.filter((call) => call.app === "letters").every((call) => call.input.context?.refs[0]?.id === "customer-1")).toBe(
      true,
    );
    const none = await start({
      apps: [{ ...letters, offers: ["context"], folders: { "": [] } }],
      query: "?customer=other&noMatching=Nothing%20for%20this%20customer",
    });
    await attach(none);
    await none.getByText("Nothing for this customer").waitFor();
  }, 30_000);

  test("signal closes the window and answers with no files", async () => {
    const page = await start({ apps: [drive] });
    await attach(page);
    await page.evaluate(() => (Reflect.get(window, "abortChoosing") as () => void)());
    expect(await answered(page)).toEqual([]);
    await page.locator("dialog[open]").waitFor({ state: "hidden" });
  }, 30_000);

  test("a second choice while the window is open gets its own window and its own answer", async () => {
    const page = await start({ apps: [drive] });
    await attach(page);
    await page.evaluate(() => (document.querySelector("#attach") as HTMLElement).click());
    await poll(async () => (await page.locator('[data-port="file-window"]').count()) === 2);
    await page.keyboard.press("Escape");
    expect(await answered(page)).toEqual([]);
    await click(page, "Notes.txt");
    await add(page).click();
    expect(await answered(page, 2)).toEqual(["Notes.txt"]);
  }, 30_000);
});

describe("files from this device", () => {
  test("alone they are the whole answer; with files of an application they join the selection", async () => {
    const page = await start({ apps: [drive] });
    await attach(page);
    const picker = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "From this device" }).click();
    const dialog = await picker;
    expect(dialog.isMultiple()).toBe(true);
    await dialog.setFiles([local("one.txt", 3), local("two.txt", 3)]);
    expect(await answered(page)).toEqual(["one.txt", "two.txt"]);
    await attach(page);
    await click(page, "Notes.txt");
    const again = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "From this device" }).click();
    await (await again).setFiles([local("three.txt", 3)]);
    await add(page, 2).click();
    expect(await answered(page, 2)).toEqual(["Notes.txt", "three.txt"]);
  }, 30_000);

  test("dropped and pasted files are taken over the whole window, over a tile and the sidebar too", async () => {
    const page = await start({ apps: [drive] });
    for (const [index, [how, selector]] of (
      [
        ["drop", ".fw-tile"],
        ["drop", ".fw-side .fw-place"],
        ["paste", ".fw-scroll"],
      ] as const
    ).entries()) {
      await attach(page);
      await option(page, "Notes.txt").waitFor();
      await bring(page, how, selector, [{ name: `${how}-${index}.txt`, type: "text/plain", size: 4 }]);
      expect(await answered(page, index + 1)).toEqual([`${how}-${index}.txt`]);
    }
  }, 30_000);

  test("they meet the same limits, and the window says why and stays", async () => {
    const page = await start({ apps: [drive], query: "?accept=image/*&max=100&maxFiles=2" });
    await attach(page);
    await option(page, "Front view oak.jpg").waitFor();
    await bring(page, "drop", ".fw-main", [{ name: "text.txt", type: "text/plain", size: 4 }]);
    expect(await notice(page)).toBe("“text.txt” cannot be added. Only pictures are possible here.");
    await bring(page, "drop", ".fw-main", [{ name: "large.png", type: "image/png", size: 400 }]);
    expect(await notice(page)).toMatch(/^“large\.png” is too large\. Up to 100 .+ per file is possible\.$/);
    await bring(
      page,
      "drop",
      ".fw-main",
      [1, 2, 3].map((index) => ({ name: `${index}.png`, type: "image/png", size: 4 })),
    );
    expect(await notice(page)).toBe("Up to 2 files are possible here.");
    expect(await add(page, 3).isDisabled()).toBe(true);
    expect(await chosen(page)).toEqual([]);
  }, 30_000);

  test("without applications a known empty list opens the device's dialog, and a choice above the limits says why", async () => {
    const page = await start({ apps: [], query: "?max=10" });
    await attach(page);
    await page.getByText("No app offers files.").waitFor();
    await page.keyboard.press("Escape");
    await answered(page);
    const picker = page.waitForEvent("filechooser");
    await page.locator("#attach").click();
    await (await picker).setFiles(local("large.txt", 40));
    expect(await answered(page, 2)).toEqual([]);
    await page
      .getByText(/“large\.txt” is too large, up to 10/)
      .first()
      .waitFor();
  }, 30_000);
});

describe("the device's own dialog", () => {
  test("a choice stopped while it is open answers with no files, and a later pick is dropped", async () => {
    const page = await start({ apps: [] });
    await attach(page);
    await page.getByText("No app offers files.").waitFor();
    await page.keyboard.press("Escape");
    await answered(page);
    const picker = page.waitForEvent("filechooser");
    await page.locator("#attach").click();
    const device = await picker;
    await page.evaluate(() => Reflect.get(window, "abortChoosing")());
    expect(await answered(page, 2)).toEqual([]);
    await device.setFiles(local("late.txt", 10));
    await page.waitForTimeout(300);
    expect((await chosen(page)).length).toBe(2);
  }, 30_000);
});

describe("the way into the choice", () => {
  test("at most three files are read at once, each shows its progress, and stopping keeps the selection", async () => {
    const gate = Promise.withResolvers<void>();
    s.stage.readGate = gate.promise;
    const page = await start({ apps: [drive] });
    await attach(page);
    const names = ["Front view oak.jpg", "Floor plan kitchen.pdf", "Notes.txt", "Stock list.xlsx", "Holidays 2027.xlsx"];
    for (const name of names) await click(page, name);
    await add(page, 5).click();
    await poll(() => s.stage.reads.length === 3);
    await page.waitForTimeout(150);
    expect(s.stage.reads.length).toBe(3);
    await page.getByText("0 of 5 files loaded").waitFor({ state: "attached" });
    await page.keyboard.press("Escape");
    expect(await page.locator(".fw-chip").count()).toBe(5);
    gate.resolve();
    s.stage.readGate = undefined;
    await add(page, 5).click();
    expect(await answered(page)).toEqual(names);
    expect(s.stage.peakReads).toBe(3);
  }, 40_000);

  test("a file that fails is named, and the others can still be added", async () => {
    s.stage.errors.set("read/drive:stock", 500);
    const page = await start({ apps: [drive] });
    await attach(page);
    await click(page, "Notes.txt");
    await click(page, "Stock list.xlsx");
    await add(page, 2).click();
    await page.getByText("Loading “Stock list.xlsx” failed.").waitFor();
    expect(await page.locator(".fw-chip[data-failed]").count()).toBe(1);
    await press(page, page.getByRole("button", { name: "Try again" }));
    await poll(() => s.stage.reads.filter((id) => id === "drive:stock").length === 2);
    await page.getByText("Loading “Stock list.xlsx” failed.").waitFor();
    await press(page, page.getByRole("button", { name: "Add the others" }));
    expect(await answered(page)).toEqual(["Notes.txt"]);
    // What was read once is not read again.
    expect(s.stage.reads.filter((id) => id === "drive:notes").length).toBe(1);
  }, 30_000);

  for (const late of ["a", "c"])
    test(`a file that grew over the limit for all together is the one named, also when ${late}.txt is announced last`, async () => {
      fill();
      s.stage.contents.set("sized:a", "a".repeat(600));
      const gate = Promise.withResolvers<void>();
      s.stage.gates.set(`announce/sized:${late}`, gate.promise);
      const page = await start({ apps: [sized], query: "?maxTotal=800" });
      await attach(page);
      await click(page, "c.txt");
      await click(page, "a.txt");
      await add(page, 2).click();
      // The size a read announces decides, before any byte moves: both are asked for at once, and one is held back.
      await poll(() => s.stage.announced.length === 2);
      await page.waitForTimeout(150);
      gate.resolve();
      await page.getByText("“a.txt” is larger than listed and cannot be added.").waitFor();
      expect(await chosen(page)).toEqual([]);
      expect(s.stage.reads).toEqual(["sized:c"]);
      await press(page, page.getByRole("button", { name: "Add the others" }));
      expect(await answered(page)).toEqual(["c.txt"]);
    }, 30_000);

  test("an ID that an application repeats stays one file", async () => {
    const twice = { ...sized, folders: { "": [file("a", "a.txt"), file("a", "a.txt"), file("b", "b.txt")] } };
    const page = await start({ apps: [twice] });
    await attach(page);
    await option(page, "b.txt").waitFor();
    expect(await page.getByRole("option").filter({ visible: true }).count()).toBe(2);
  }, 30_000);
});

describe("what goes on while files are read", () => {
  test("closing the window stops every read, and answers that arrive afterwards change nothing", async () => {
    const gate = Promise.withResolvers<void>();
    s.stage.readGate = gate.promise;
    const page = await start({ apps: [drive] });
    await attach(page);
    await click(page, "Notes.txt");
    await click(page, "Stock list.xlsx");
    await add(page, 2).click();
    await poll(() => s.stage.reads.length === 2);
    expect(s.stage.ended).toEqual([]);
    await page.evaluate(() => (Reflect.get(window, "abortChoosing") as () => void)());
    expect(await answered(page)).toEqual([]);
    await poll(() => s.stage.ended.length === 2);
    gate.resolve();
    await page.waitForTimeout(200);
    expect(await chosen(page)).toEqual([[]]);
  }, 30_000);

  test("a file that grew since it was listed is read again after the large view, with the size it has now", async () => {
    fill();
    s.stage.contents.set("sized:a", "a".repeat(600));
    const page = await start({ apps: [sized], query: "?maxTotal=700" });
    await attach(page);
    await option(page, "a.txt").hover();
    await page.waitForTimeout(320);
    await page.getByRole("button", { name: "View a.txt large" }).click();
    await page.getByText("a".repeat(600)).waitFor();
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.keyboard.press("Escape");
    expect(s.stage.reads).toEqual(["sized:a"]);
    // Together with c.txt it would fit as it was listed, not as it is.
    await click(page, "c.txt");
    await add(page, 2).click();
    await page.getByText("“a.txt” is larger than listed and cannot be added.").waitFor();
    await page.getByRole("button", { name: "Remove c.txt" }).click();
    await add(page).click();
    expect(await answered(page)).toEqual(["a.txt"]);
    expect((await chosen(page))[0]![0]!.size).toBe(600);
    expect(s.stage.reads.filter((id) => id === "sized:a").length).toBe(2);
  }, 30_000);

  test("two applications that use the same ID keep their files apart, also after stopping", async () => {
    const twin: FakeApp = { ...sized, id: "twin", name: "Twin", folders: { "": [file("a", "other.txt")] } };
    const plain: FakeApp = { ...sized, folders: { "": [file("a", "a.txt")] } };
    const gate = Promise.withResolvers<void>();
    s.stage.gates.set("read/twin:a", gate.promise);
    const page = await start({ apps: [plain, twin] });
    await attach(page);
    await click(page, "a.txt");
    await page.getByRole("region", { name: "Twin", exact: true }).getByText("All files").click();
    await click(page, "other.txt");
    await add(page, 2).click();
    await poll(() => s.stage.reads.length === 2);
    await page.keyboard.press("Escape");
    s.stage.gates.clear();
    gate.resolve();
    await add(page, 2).click();
    expect(await answered(page)).toEqual(["a.txt", "other.txt"]);
    expect((await chosen(page))[0]!.map((entry) => entry.text.replaceAll(".", ""))).toEqual(["sized a", "twin a"]);
  }, 30_000);
});

describe("folders and searches that fail", () => {
  const long: FakeApp = {
    ...drive,
    page: 100,
    folders: {
      "": [folder("all", "Everything")],
      all: Array.from({ length: 150 }, (_, index) => file(`n-${index}`, `Entry ${index}.txt`)),
    },
    recent: [],
  };
  test("a further page that fails keeps the files, says so and can be asked for again", async () => {
    s.stage.errors.set("drive/more", 503);
    const page = await start({ apps: [long] });
    await attach(page);
    await openPlace(page, "Everything");
    await page.locator(".fw-scroll").evaluate((area) => area.scrollTo(0, area.scrollHeight));
    await page.getByText("Loading more files failed.").waitFor();
    expect(await option(page, "Entry 99.txt").count()).toBe(1);
    const asked = s.stage.lists.filter((call) => call.input.cursor).length;
    await page.waitForTimeout(300);
    // It is not asked again by itself.
    expect(s.stage.lists.filter((call) => call.input.cursor).length).toBe(asked);
    s.stage.errors.clear();
    await press(page, page.getByRole("button", { name: "Try again" }));
    await poll(async () => {
      await page.locator(".fw-scroll").evaluate((area) => area.scrollTo(0, area.scrollHeight));
      return (await option(page, "Entry 149.txt").count()) === 1;
    });
    expect(await page.getByText("Loading more files failed.").count()).toBe(0);
  }, 30_000);

  test("a read that is refused in the large view can be tried again there", async () => {
    s.stage.errors.set("read/drive:notes", 500);
    const page = await start({ apps: [drive] });
    await attach(page);
    await option(page, "Notes.txt").hover();
    await page.waitForTimeout(320);
    await page.getByRole("button", { name: "View Notes.txt large" }).click();
    const retry = page.locator("dialog[open]").last().getByRole("button", { name: "Try again" });
    await retry.waitFor();
    s.stage.errors.clear();
    await retry.click();
    await page.getByText("drive notes").waitFor();
    expect(s.stage.reads).toEqual(["drive:notes", "drive:notes"]);
  }, 30_000);

  test("a search that an application refuses names it, and keeps its places and the hits of the others", async () => {
    s.stage.errors.set("drive/search", 403);
    const page = await start({ apps: [drive, boards] });
    await attach(page);
    await option(page, "Notes.txt").waitFor();
    await page.keyboard.type("fair");
    await page.getByText("Drive does not allow this search. Its results are missing.").waitFor();
    expect(await page.locator(".fw-scroll h3").allInnerTexts()).toEqual(["Boards", "Drive"]);
    await page.keyboard.press("Escape");
    await page.getByRole("region", { name: "Drive", exact: true }).getByText("Office").waitFor();
  }, 30_000);

  test("a hit says where it lies, and further hits of earlier words are not offered for new ones", async () => {
    const located: FakeApp = {
      ...long,
      folders: {
        "": [folder("all", "Everything")],
        all: Array.from({ length: 150 }, (_, index) => file(`n-${index}`, `Entry ${index}.txt`, { location: "Shelf / Box four" })),
      },
    };
    const page = await start({ apps: [located] });
    await attach(page);
    await page.getByRole("region", { name: "Drive", exact: true }).getByText("Everything").waitFor();
    await page.keyboard.type("entry");
    await page.getByText("More than 100 results").waitFor();
    await option(page, "Entry 0.txt").getByText("Shelf / Box four").waitFor();
    await press(page, option(page, "Show more"));
    await option(page, "Entry 99.txt").waitFor();
    await option(page, "Show more").waitFor();
    // The next words get no answer; the files that match them stay, without the way on through the earlier answer.
    s.stage.errors.set("drive/search", 503);
    await page.keyboard.type(" 9");
    await page.getByText("Drive is not responding. Its results are missing.").waitFor();
    await option(page, "Entry 9.txt").waitFor();
    expect(await option(page, "Show more").count()).toBe(0);
    expect(await page.locator(".fw-bar").innerText()).not.toContain("More than");
  }, 30_000);

  test("the path stands in one line, and each folder in it leads back there", async () => {
    const name = "A folder whose name is far too long for one line beside all the others";
    const deep: FakeApp = {
      ...drive,
      recent: [],
      folders: {
        "": [folder("one", `${name} 1`)],
        one: [folder("two", `${name} 2`), folder("side", "Beside")],
        two: [folder("three", `${name} 3`)],
        three: [file("end", "End.txt")],
      },
    };
    const page = await start({ apps: [deep] });
    await attach(page);
    for (const step of [1, 2, 3]) step === 1 ? await openPlace(page, `${name} 1`) : await click(page, `${name} ${step}`);
    await option(page, "End.txt").waitFor();
    const bar = await page.locator(".fw-bar").evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      fits: element.scrollWidth <= element.clientWidth,
      last: element.querySelector("strong.fw-here")!.getBoundingClientRect().width > 60,
    }));
    expect(bar).toEqual({ height: 48, fits: true, last: true });
    await press(page, page.locator(".fw-path button").first());
    await option(page, "Beside, Folder").waitFor();
    expect(await page.locator(".fw-here").last().innerText()).toBe(`${name} 1`);
    // The folder the person came from is marked.
    expect(await page.locator("[data-mark]").getAttribute("title")).toBe(`${name} 2`);
  }, 30_000);

  test("a folder says why it stays empty, at every width, and an empty one is no failure", async () => {
    for (const phone of [false, true]) {
      const page = await start({ apps: [drive], phone });
      await attach(page);
      const frame = () => page.locator("dialog[open]").boundingBox();
      const size = await frame();
      const open = async (name: string) => {
        if (phone) await press(page, page.getByRole("tab", { name: "Places" }));
        await openPlace(page, name);
      };
      for (const [status, words] of [
        [403, "You no longer have access to “Office”."],
        [404, "“Office” no longer exists."],
        [503, "Drive is not responding. Its files cannot be shown."],
        [500, "Loading “Office” failed."],
      ] as const) {
        s.stage.errors.set("drive/office", status);
        await open("Office");
        await page.getByText(words).waitFor();
        if (phone) await press(page, page.getByRole("button", { name: "Back", exact: true }));
        if (phone) await press(page, page.getByRole("tab", { name: "Recent" }));
        else await openPlace(page, "Recent");
        await option(page, "Notes.txt").waitFor();
        expect(await frame()).toEqual(size);
      }
      await open("Favourites");
      await page.getByText("This folder is empty.").waitFor();
      if (phone) await press(page, page.getByRole("button", { name: "Back", exact: true }));
      await page.context().setOffline(true);
      await openPlace(page, "Price lists");
      await page.getByText("No connection. Files from this device are still possible.").waitFor();
      expect(await frame()).toEqual(size);
      s.stage.reset();
    }
  }, 60_000);

  test("without words of the caller, a context without a match says so in the person's language", async () => {
    const none: FakeApp = { ...letters, offers: ["context"], folders: { "": [] } };
    for (const [query, words] of [
      ["?customer=other", "There is no matching file here."],
      ["?customer=other&lang=de", "Hier gibt es keine passende Datei."],
      ["", "This folder is empty."],
    ] as const) {
      const page = await start({ apps: [none], query });
      await attach(page);
      await page.getByText(words).waitFor();
    }
  }, 30_000);

  test("a slow folder keeps the shown files, marked as old, for a moment and shows placeholders after it", async () => {
    const page = await start({ apps: [drive] });
    await attach(page);
    await option(page, "Notes.txt").waitFor();
    s.stage.gates.set("drive/office", new Promise(() => {}));
    await page.waitForTimeout(320);
    // Read inside the page, frame by frame, so a busy machine changes nothing about the order.
    const { states, held } = await page.evaluate(async () => {
      const area = document.querySelector(".fw-scroll")!;
      [...document.querySelectorAll<HTMLElement>(".fw-side .fw-place")].find((place) => place.textContent === "Office")!.click();
      const seen: string[] = [];
      const pressed = performance.now();
      for (const end = pressed + 3_000; performance.now() < end; ) {
        const now = area.querySelector("[data-waits]") ? "placeholders" : area.hasAttribute("data-old") ? "old files" : "other";
        if (seen.at(-1) !== now) seen.push(now);
        if (now === "placeholders") break;
        await new Promise((done) => requestAnimationFrame(done));
      }
      return { states: seen, held: performance.now() - pressed };
    });
    expect(states).toEqual(["old files", "placeholders"]);
    // A timer never ends early, so a slow machine can only make this longer.
    expect(held).toBeGreaterThan(280);
  }, 30_000);
});

describe("the large view", () => {
  test("space opens it, a button in it selects, and Escape leads back to the same file", async () => {
    const page = await start({ apps: [drive] });
    await attach(page);
    await option(page, "Front view oak.jpg").waitFor();
    for (const key of ["ArrowRight", "ArrowRight", "ArrowRight", "ArrowRight"]) await page.keyboard.press(key);
    const marked = () => page.locator("[data-mark] .fw-name").innerText();
    const name = await marked();
    await page.keyboard.press(" ");
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.getByRole("button", { name: "Selected", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await poll(async () => (await page.locator("dialog[open]").count()) === 1);
    expect(await marked()).toBe(name);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("combobox");
    expect(await page.locator(".fw-chip").count()).toBe(1);
    await press(page, add(page));
    expect(await answered(page)).toHaveLength(1);
  }, 30_000);

  test("it shows the text of a file through the application's stream, and adding uses these bytes", async () => {
    const page = await start({ apps: [drive] });
    await attach(page);
    await option(page, "Notes.txt").hover();
    await page.waitForTimeout(320);
    await page.getByRole("button", { name: "View Notes.txt large" }).click();
    await page.getByText("drive notes").waitFor();
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.keyboard.press("Escape");
    await press(page, add(page));
    expect(await answered(page)).toEqual(["Notes.txt"]);
    expect(s.stage.reads).toEqual(["drive:notes"]);
  }, 30_000);
});

describe("opening and closing", () => {
  test("a page asks nothing before the first choice; a list that cannot be loaded offers Try again and this device", async () => {
    s.stage.catalog = 503;
    const page = await start({ apps: [drive] });
    expect(s.stage.catalogs).toBe(0);
    await attach(page);
    await page.getByText("The apps could not be loaded. Files from this device are still possible.").waitFor();
    s.stage.catalog = 200;
    await page.getByRole("button", { name: "Try again" }).click();
    await option(page, "Notes.txt").waitFor();
  }, 30_000);

  test("while the code of the window loads, the frame stands, says so and can be cancelled", async () => {
    const code = Promise.withResolvers<void>();
    s.stage.codeGate = code.promise;
    const page = await start({ apps: [drive] });
    await page.locator("#attach").click();
    await page.getByText("Loading the files…").waitFor();
    const box = () => page.locator("dialog[open]").boundingBox();
    const before = await box();
    await page.getByRole("button", { name: "Cancel" }).click();
    expect(await answered(page)).toEqual([]);
    await page.locator("#attach").click();
    await page.getByText("Loading the files…").waitFor();
    code.resolve();
    await option(page, "Notes.txt").waitFor();
    expect(await box()).toEqual(before);
    // The search field has the focus as soon as it is there.
    expect(await page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("combobox");
  }, 30_000);

  test("Escape clears the search, then closes the window and gives the focus back; German words too", async () => {
    const page = await start({ apps: [drive], query: "?lang=de" });
    await attach(page);
    await page.getByPlaceholder("Dateien und Ordner suchen").fill("plan");
    await page.getByText("Treffer").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Zuletzt" }).waitFor();
    expect(await page.getByRole("combobox").inputValue()).toBe("");
    await page.keyboard.press("Escape");
    expect(await answered(page)).toEqual([]);
    // The shared dialog answers first and gives the focus back in the frame after.
    await page.waitForFunction(() => document.activeElement?.id === "attach");
  }, 30_000);

  test("over a form of a dialog and a popover, the window closes alone and the form keeps its words", async () => {
    for (const query of ["?form", "?popover"]) {
      const page = await start({ apps: [drive], query });
      if (query === "?form") await page.locator("#attach").click();
      else await page.getByRole("button", { name: "Add a receipt" }).click();
      await page.getByLabel("Subject").fill("Lunch");
      await page.getByRole("button", { name: "Choose a file" }).click();
      await click(page, "Notes.txt");
      expect(await answered(page)).toEqual(["Notes.txt"]);
      expect(await page.getByLabel("Subject").inputValue()).toBe("Lunch");
      await page.getByRole("button", { name: "Choose a file" }).click();
      await option(page, "Notes.txt").waitFor();
      await page.keyboard.press("Escape");
      await page.locator('[data-port="file-window"]').waitFor({ state: "detached" });
      expect(await page.getByLabel("Subject").inputValue()).toBe("Lunch");
    }
  }, 45_000);

  test("a dropzone inside a dialog hands its choice to the window and gets the files", async () => {
    const page = await start({ apps: [drive, boards], query: "?dropzone" });
    await page.locator("#attach").click();
    await page.getByText("Attach to the note").click();
    await click(page, "Notes.txt");
    await add(page).click();
    expect(await answered(page)).toEqual(["Notes.txt"]);
    expect(await page.locator("dialog[open]").count()).toBe(1);
  }, 30_000);

  test("the phone's Back closes the window, not the page", async () => {
    const page = await start({ apps: [drive], phone: true });
    await attach(page);
    await page.goBack();
    expect(await answered(page)).toEqual([]);
    expect(await page.locator("#attach").isVisible()).toBe(true);
  }, 30_000);
});

describe("what is kept for the person", () => {
  test("the view, open groups, last folders and last answers come back at once, before an application answers", async () => {
    const many = {
      ...drive,
      folders: {
        ...drive.folders,
        "": [...drive.folders[""]!, ...Array.from({ length: 20 }, (_, index) => folder(`more-${index}`, `Folder ${index}`))],
      },
    };
    const page = await start({ apps: [many] });
    await attach(page);
    await openPlace(page, "Show all 28");
    await page.getByRole("button", { name: "Show as list" }).click();
    await openPlace(page, "Office");
    await click(page, "Holidays 2027.xlsx");
    await add(page).click();
    await answered(page);
    await poll(() => page.evaluate(() => Object.keys(localStorage).some((key) => key === "cloud:user:person-1:file-window")));
    const held = Promise.withResolvers<void>();
    s.stage.gates.set("drive", held.promise);
    const context = await page.context().storageState();
    const next = await start({ apps: [many], context });
    await attach(next);
    await next.getByRole("list", { name: "Last used" }).getByText("Office").waitFor();
    await option(next, "Front view oak.jpg").waitFor();
    expect(await next.locator(".fw-row").count()).toBeGreaterThan(3);
    expect(await next.locator(".fw-side-places .fw-place").count()).toBe(28);
    held.resolve();
    // Another person in the same browser sees nothing of it, and changes nothing.
    s.stage.signIn("person-2");
    s.stage.gates.set("drive", new Promise(() => {}));
    const other = await start({ apps: [many], context, userId: "person-2" });
    await attach(other);
    await other.waitForTimeout(400);
    expect(await other.getByRole("option").filter({ visible: true }).count()).toBe(0);
    expect(await other.getByText("Office").count()).toBe(0);
    expect(await other.getByRole("list", { name: "Last used" }).count()).toBe(0);
  }, 60_000);

  test("a last folder that is gone or no longer allowed disappears without a word and moves nothing", async () => {
    const page = await start({ apps: [drive] });
    await attach(page);
    await openPlace(page, "Office");
    await click(page, "Holidays 2027.xlsx");
    await add(page).click();
    await answered(page);
    s.stage.errors.set("drive/office", 403);
    await attach(page);
    await page.waitForTimeout(320);
    await page.getByRole("list", { name: "Last used" }).getByRole("button").click();
    await page.getByText("You no longer have access to “Office”.").waitFor();
    await press(page, page.getByRole("button", { name: "Back to Recent" }));
    await option(page, "Notes.txt").waitFor();
    await page.keyboard.press("Escape");
    await answered(page, 2);
    await attach(page);
    await option(page, "Notes.txt").waitFor();
    expect(await page.getByRole("list", { name: "Last used" }).count()).toBe(0);
  }, 45_000);
});
