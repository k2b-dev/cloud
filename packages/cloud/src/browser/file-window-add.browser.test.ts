import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchBrowser } from "../../../ui/test/browser";
import { aimed, answered, bring, chosen, createStage, person, poll, type Scene, type Stage, until } from "./choose-files.browser-fixture";
import { drive, letters } from "./choose-files.scenes";

// From the selection to the caller: what a transfer still takes, what Enter hands over, and what Add waits for.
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
const local = (name: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from("text") });
const refused = (name: string) => `“${name}” was not added, because other files are being added. Choose it again afterwards.`;

describe("while files are being added", () => {
  for (const phone of [false, true])
    for (const single of [false, true])
      test(`nothing new is taken, and nothing goes without a word: ${single ? "one file" : "several files"}, ${phone ? "390" : "1440"} px`, async () => {
        const held = Promise.withResolvers<void>();
        s.stage.readGate = held.promise;
        const { page, click, attach } = await start({ apps: [drive], phone, query: single ? "?single" : "" });
        await attach();
        const devices = page.locator("[data-opens-device]");
        const names = phone ? ["Photos", "Camera", "From device"] : ["From this device"];
        expect((await devices.allInnerTexts()).map((name) => name.trim())).toEqual(names);
        await click("Notes.txt");
        if (!single) await click("Add", { where: "button" });
        await poll(() => s.stage.reads.length === 1);
        for (const device of await devices.all()) expect(await device.isDisabled()).toBe(true);
        expect(Number(await devices.first().evaluate((button) => getComputedStyle(button).opacity))).toBeLessThan(0.6);
        // A dialog of the device that was already open, a paste and a drop: each file is named, none is taken.
        for (const picker of phone ? ["photos", "camera", "device"] : ["device"]) {
          await page.locator(`[data-picker="${picker}"]`).setInputFiles(local(`${picker}.txt`));
          await until(page, refused(`${picker}.txt`));
        }
        await bring(page, "paste", ".fw-scroll", [{ name: "pasted.txt", type: "text/plain", size: 4 }]);
        await until(page, refused("pasted.txt"));
        await bring(page, "drop", ".fw-main", [{ name: "dropped.txt", type: "text/plain", size: 4 }]);
        await until(page, refused("dropped.txt"));
        expect(await page.locator("[data-dragging]").count()).toBe(0);
        // Neither do keys and rows take anything.
        const entry = page.getByRole("option", { name: /^Stock list/ });
        await (await aimed(entry)).click();
        await page.keyboard.press("Enter");
        await page.keyboard.press("Control+a");
        expect(await page.locator(".fw-chip").count()).toBe(single ? 0 : 1);
        held.resolve();
        expect(await answered(page)).toEqual(["Notes.txt"]);
        expect(s.stage.reads.length).toBe(1);
      }, 45_000);

  test("the large view of a chosen file changes nothing either, and after Cancel everything is possible again", async () => {
    s.stage.readGate = new Promise(() => {});
    const { page, click, attach } = await start({ apps: [drive] });
    await attach();
    await click("Notes.txt");
    await click("Add", { where: "button" });
    await poll(() => s.stage.reads.length === 1);
    await (await aimed(page.locator(".fw-chip-open"))).click();
    const large = page.locator('[data-port="file-window-large"] button');
    await large.waitFor();
    expect(await large.isDisabled()).toBe(true);
    await page.keyboard.press("Escape");
    await large.waitFor({ state: "detached" });
    await click("Cancel", { where: "button" });
    expect(await page.locator("[data-opens-device]").isDisabled()).toBe(false);
    await page.locator('[data-picker="device"]').setInputFiles(local("mine.txt"));
    await poll(async () => (await page.locator(".fw-chip").count()) === 2);
    expect(await chosen(page)).toEqual([]);
  }, 45_000);
});

describe("Enter", () => {
  /** Presses Enter at once, after 450 ms and after 700 ms, as someone does who sees nothing happen. */
  const impatient = async (page: Page) => {
    for (const wait of [0, 450, 250]) {
      await page.waitForTimeout(wait);
      await page.keyboard.press("Enter");
    }
  };
  const nothing = async (page: Page, chips: number) => {
    await page.waitForTimeout(150);
    expect(await chosen(page)).toEqual([]);
    expect(await page.locator(".fw-chip").count()).toBe(chips);
  };
  type Loading = { name: string; gate: string; fails?: number; ready: (page: Page) => Promise<void>; shows: string };
  const cases: Loading[] = [
    {
      name: "a folder loads",
      gate: "drive/office",
      ready: async (page) => {
        await page.keyboard.type("office");
        await page.locator("[data-mark]", { hasText: "Office" }).waitFor();
        await page.waitForTimeout(320);
      },
      shows: "Holidays 2027.xlsx",
    },
    {
      name: "a folder loads that then fails",
      gate: "drive/office",
      fails: 500,
      ready: async (page) => {
        await page.keyboard.type("office");
        await page.locator("[data-mark]", { hasText: "Office" }).waitFor();
        await page.waitForTimeout(320);
      },
      shows: "Loading “Office” failed.",
    },
    {
      name: "a search runs",
      gate: "drive/search",
      ready: async (page) => page.keyboard.type("holidays"),
      shows: "Holidays 2027.xlsx",
    },
  ];
  for (const { name, gate, fails, ready, shows } of cases)
    test(`hands nothing over while ${name}, and does it once the person sees the answer`, async () => {
      const { page, click, attach } = await start({ apps: [drive] });
      await attach();
      await click("Notes.txt");
      const held = Promise.withResolvers<void>();
      s.stage.gates.set(gate, held.promise);
      if (fails) s.stage.errors.set(gate, fails);
      await ready(page);
      await impatient(page);
      await nothing(page, 1);
      // Also in the frame in which the answer comes.
      await page.evaluate(
        (words) => {
          const pressed = new Promise<void>((done) => {
            const look = () => {
              const there = [...document.querySelectorAll(".fw-scroll *")].some((element) => element.textContent?.includes(words));
              if (!there) return;
              changes.disconnect();
              document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
              done();
            };
            const changes = new MutationObserver(look);
            changes.observe(document.body, { childList: true, subtree: true, characterData: true });
          });
          Reflect.set(window, "pressed", pressed);
        },
        shows.replace(/\..*/, ""),
      );
      held.resolve();
      await page.evaluate(() => Reflect.get(window, "pressed") as Promise<void>);
      await nothing(page, 1);
      if (gate.endsWith("search")) await page.keyboard.press("Escape");
      await page.waitForTimeout(400);
      await page.keyboard.press("Enter");
      expect(await answered(page)).toEqual(["Notes.txt"]);
    }, 45_000);

  test("hands nothing over while a folder loads and the mark still stands on a selected file of the old list", async () => {
    s.stage.gates.set("drive/office", new Promise(() => {}));
    const { page, click, attach } = await start({ apps: [drive] });
    await attach();
    await click("Notes.txt");
    const place = await aimed(page.locator(".fw-side .fw-place", { hasText: "Office" }));
    // Both in one step: after 300 ms placeholders take the place of the old list.
    await place.evaluate((button: HTMLElement) => {
      button.click();
      document
        .querySelector('[role="combobox"]')!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await nothing(page, 1);
    await impatient(page);
    await nothing(page, 1);
  }, 45_000);

  test("hands nothing over before the first files are there; the button does, because it says what it adds", async () => {
    s.stage.gates.set("drive/recent", new Promise(() => {}));
    const { page, click, attach } = await start({ apps: [drive], query: "?accept=text/plain" });
    await attach();
    // Alone it would be the whole answer; beside a file that is not possible here it waits in the selection.
    await bring(page, "drop", ".fw-main", [
      { name: "mine.txt", type: "text/plain", size: 4 },
      { name: "other.png", type: "image/png", size: 4 },
    ]);
    await poll(async () => (await page.locator(".fw-chip").count()) === 1);
    await impatient(page);
    await nothing(page, 1);
    await click("Add", { where: "button" });
    expect(await answered(page)).toEqual(["mine.txt"]);
  }, 45_000);
});

describe("Add and the question whose session it is", () => {
  test("the question goes out as soon as the last file is asked for, not after the files", async () => {
    const { page, click, attach } = await start({ apps: [drive, letters] });
    await attach();
    await until(page, "Mira Summer");
    await click("Photos", { where: "place" });
    for (const index of [1, 2, 3, 4]) await click(`Photo ${index}.jpg`);
    await page.waitForFunction(() => (Reflect.get(window, "questions") as () => number)() === 0);
    const gates = [0, 1, 2, 3].map((index) => {
      const gate = Promise.withResolvers<void>();
      s.stage.gates.set(`read/drive:photo-${index}`, gate.promise);
      return gate;
    });
    const asked = s.stage.asked;
    await click("Add 4", { where: "button" });
    await poll(() => s.stage.reads.length === 3);
    // Three files at a time: the fourth is still to be asked for, so an answer now would not cover it.
    await page.waitForTimeout(200);
    expect(s.stage.asked).toBe(asked);
    gates[0]!.resolve();
    await poll(() => s.stage.asked === asked + 1);
    expect(await chosen(page)).toEqual([]);
    for (const gate of gates) gate.resolve();
    expect((await answered(page)).length).toBe(4);
  }, 45_000);

  /** Add has asked whose session it is and has its answer, while the bytes of the file are still held back. */
  const reading = async () => {
    const { page, context, click, attach } = await start({ apps: [drive, letters] });
    await attach();
    await until(page, "Mira Summer");
    await click("Notes.txt");
    const quiet = () => page.waitForFunction(() => (Reflect.get(window, "questions") as () => number)() === 0);
    await quiet();
    const file = Promise.withResolvers<void>();
    s.stage.readGate = file.promise;
    const asked = s.stage.asked;
    await click("Add", { where: "button" });
    await poll(() => s.stage.asked === asked + 1);
    await quiet();
    return { page, context, file, asked: asked + 1 };
  };
  const nothingAdded = async (page: Page) => {
    await until(page, "The signed-in person has changed, so nothing was added. Choose the files again.");
    await page.locator('[data-port="file-window"]').waitFor({ state: "detached" });
    await poll(async () => (await chosen(page)).length === 1);
    expect(await chosen(page)).toEqual([[]]);
  };

  test("a sign-out in another tab while a file is being read hands over nothing", async () => {
    const { page, context, file } = await reading();
    const second = await context.newPage();
    await second.goto(page.url());
    await second.evaluate(() => localStorage.setItem("cloud:sign-out-generation", "ended"));
    s.stage.signIn("person-2");
    // The window need not wait for the file to know it.
    await nothingAdded(page);
    file.resolve();
    await page.waitForTimeout(300);
    expect(await chosen(page)).toEqual([[]]);
  }, 45_000);

  test("a sign-out that no event told is seen in the step that hands over", async () => {
    const { page, file } = await reading();
    // In the same tab the browser sends no event.
    await page.evaluate(() => localStorage.setItem("cloud:sign-out-generation", "ended"));
    file.resolve();
    await nothingAdded(page);
  }, 45_000);

  test("files of this device are not handed over after a sign-out either", async () => {
    const { page, attach } = await start({ apps: [drive] });
    await attach();
    await until(page, "Notes.txt");
    // Right before the drop, so no answer of an application closes the window first.
    await page.evaluate(() => {
      const signOut = () => localStorage.setItem("cloud:sign-out-generation", "ended");
      document.addEventListener("drop", signOut, { capture: true, once: true });
    });
    await bring(page, "drop", ".fw-main", [{ name: "mine.txt", type: "text/plain", size: 4 }]);
    await nothingAdded(page);
  }, 45_000);

  test("a question that goes out after the one of Add has to be answered too", async () => {
    const { page, file, asked } = await reading();
    const late = Promise.withResolvers<void>();
    s.stage.gates.set("me", late.promise);
    s.stage.signIn("person-2");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await poll(() => s.stage.asked === asked + 1);
    file.resolve();
    await page.waitForTimeout(400);
    expect(await chosen(page)).toEqual([]);
    late.resolve();
    await nothingAdded(page);
  }, 45_000);

  test("after a longer transfer the window asks once more", async () => {
    const { page, file } = await reading();
    s.stage.signIn("person-2");
    await page.waitForTimeout(1_100);
    file.resolve();
    await nothingAdded(page);
  }, 45_000);

  test("an earlier question that hangs does not hold up Add", async () => {
    const { page, click, attach } = await start({ apps: [drive] });
    await attach();
    await click("Notes.txt");
    await page.waitForFunction(() => (Reflect.get(window, "questions") as () => number)() === 0);
    s.stage.gates.set("me", new Promise(() => {}));
    const asked = s.stage.asked;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await poll(() => s.stage.asked === asked + 1);
    s.stage.gates.delete("me");
    await click("Add", { where: "button" });
    expect(await answered(page)).toEqual(["Notes.txt"]);
  }, 45_000);
});
