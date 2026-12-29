import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchBrowser, settled } from "../../../ui/test/browser";
import {
  aimed,
  chosen,
  createStage,
  type FakeApp,
  file,
  folder,
  person,
  poll,
  type Scene,
  type Stage,
  shown,
} from "./choose-files.browser-fixture";

// One rule: a press counts only for what stood under the pointer, at this place, for 300 ms before the press began.
// Every way in which a file can come under the pointer is tried with one file and with several wanted, by mouse in a
// wide window and by finger on a phone: once in the very frame in which the file appears, then at random moments
// around it. The page itself measures how long the file stood there, so a slow machine changes no result.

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

/** The same numbers in every run. */
const createRandom = (seed: number) => {
  let state = seed;
  return () => {
    state = (Math.imul(state ^ (state >>> 15), state | 1) + 0x6d2b79f5) | 0;
    return ((state ^ (state >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const contracts = Array.from({ length: 300 }, (_, index) => file(`contract-${index}`, `Contract ${index + 1}.pdf`));
const houses: FakeApp = {
  id: "houses",
  name: "Houses",
  icon: "ti ti-home",
  offers: ["tree", "recent", "parts"],
  folders: {
    "": [folder("streets", "Streets"), folder("archive", "Archive"), folder("pages", "Pages")],
    streets: Array.from({ length: 40 }, (_, index) => folder(index ? `house-${index}` : "house-a", index ? `House ${index}` : "House A")),
    "house-a": contracts.slice(0, 40),
    archive: contracts,
    pages: Array.from({ length: 150 }, (_, index) => file(`page-${index}`, `Page ${index + 1}.pdf`)),
  },
  recent: Array.from({ length: 40 }, (_, index) => shown("houses", `recent-${index}`, `Recent ${index + 1}.pdf`, 10 + index)),
};
const late: FakeApp = {
  id: "late",
  name: "Late",
  icon: "ti ti-clock",
  offers: ["recent", "parts"],
  folders: { "": [folder("box", "Box")] },
  recent: Array.from({ length: 5 }, (_, index) => shown("late", `new-${index}`, `New ${index + 1}.pdf`, index)),
};

type Point = { x: number; y: number };
/**
 * `least` and `most` are the time the file stood there when the press began: the page looks in every frame and after
 * every change. The press that the page makes itself comes with the file, so its time is 0.
 */
type Press = { key: string; least: number; most: number; pointer: string; trusted: boolean };
type Log = { presses: Press[]; details: number[] };
/** What a file of any application here has in its key. */
const FILE = /contract|page|recent|new/;
/** Notes in the page, frame by frame, what stands at a point, and for each press how long it stood there. */
const watch = (page: Page, point: Point, atOnce: boolean) =>
  page.evaluate(
    ({ point, atOnce, files }) => {
      const isFile = new RegExp(files);
      const keyAt = ({ x, y }: { x: number; y: number }) =>
        document.elementFromPoint(x, y)?.closest('[role="option"][data-aim]')?.getAttribute("data-aim") ?? "";
      const log = { presses: [] as Press[], details: [] as number[], stop: () => {} };
      Reflect.set(window, "aimLog", log);
      let key = keyAt(point);
      let since = Number.NEGATIVE_INFINITY;
      let before = Number.NEGATIVE_INFINITY;
      let looked = performance.now();
      let frame = 0;
      let forced = false;
      const down = (event: PointerEvent) => {
        const hit = keyAt({ x: event.clientX, y: event.clientY });
        const began = event.timeStamp;
        const least = hit === key ? began - since : 0;
        const most = event.isTrusted ? began - (hit === key ? before : looked) : least;
        log.presses.push({ key: hit, least, most, pointer: event.pointerType, trusted: event.isTrusted });
      };
      const click = (event: MouseEvent) => {
        if (event.isTrusted) log.details.push(event.detail);
      };
      const look = () => {
        const now = keyAt(point);
        if (now !== key) {
          key = now;
          before = looked;
          since = performance.now();
          if (atOnce && !forced && isFile.test(key)) {
            forced = true;
            const target = document.elementFromPoint(point.x, point.y)!;
            const at = { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, detail: 1 };
            target.dispatchEvent(new PointerEvent("pointerdown", at));
            target.dispatchEvent(new MouseEvent("click", at));
          }
        }
        looked = performance.now();
      };
      const next = () => {
        look();
        frame = requestAnimationFrame(next);
      };
      const changes = new MutationObserver(look);
      changes.observe(document.body, { childList: true, subtree: true });
      window.addEventListener("pointerdown", down, true);
      window.addEventListener("click", click, true);
      frame = requestAnimationFrame(next);
      log.stop = () => {
        changes.disconnect();
        cancelAnimationFrame(frame);
        window.removeEventListener("pointerdown", down, true);
        window.removeEventListener("click", click, true);
      };
    },
    { point, atOnce, files: FILE.source },
  );
const noted = (page: Page) =>
  page.evaluate(() => {
    const { presses, details } = Reflect.get(window, "aimLog") as Log;
    return { presses, details };
  });

const center = async (page: Page, name: string): Promise<Point> => {
  const tile = await aimed(page.getByRole("option", { name }).first());
  await settled(page);
  const box = (await tile.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + 40 };
};
const places = async (page: Page, phone: boolean) => {
  if (phone) await (await aimed(page.getByRole("tab", { name: "Places" }))).click();
};

type Case = {
  name: string;
  apps?: FakeApp[];
  /** Before the window opens. */
  before?: (gate: Promise<void>) => void;
  /** Until the file is about to come; answers with the place where the person presses, and with what brings the file. */
  ready: (page: Page, phone: boolean) => Promise<{ point: Point; bring?: () => Promise<unknown> }>;
  /** The window opens as the last step before the press. */
  opens?: boolean;
};
const cases: Case[] = [
  {
    name: "a slow folder opens below the tile that was pressed",
    before: (gate) => s.stage.gates.set("houses/house-a", gate),
    ready: async (page, phone) => {
      await places(page, phone);
      await person(page).click("Streets", { where: "place" });
      const point = await center(page, "House A");
      return { point, bring: () => (phone ? page.touchscreen.tap(point.x, point.y) : page.mouse.click(point.x, point.y)) };
    },
  },
  {
    name: "the first hits of a search replace the placeholders",
    before: (gate) => s.stage.gates.set("houses/search", gate),
    ready: async (page) => {
      const point = await center(page, "Recent 1.pdf");
      return { point, bring: () => page.getByRole("combobox").fill("contract") };
    },
  },
  {
    name: "the window opens with the recent files",
    before: (gate) => s.stage.gates.set("me", gate),
    opens: true,
    ready: async (page) => {
      await person(page).attach();
      const point = await center(page, "Recent 1.pdf");
      await close(page);
      return { point };
    },
  },
  {
    name: "more rows come while the person scrolls",
    ready: async (page, phone) => {
      await places(page, phone);
      await person(page).click("Archive", { where: "place" });
      const point = await center(page, "Contract 1.pdf");
      return { point, bring: () => page.locator(".fw-scroll").evaluate((area) => area.scrollBy(0, 2_000)) };
    },
  },
  {
    name: "a further page fills the empty end of a folder",
    apps: [{ ...houses, page: 4 }],
    before: (gate) => s.stage.gates.set("houses/more", gate),
    ready: async (page, phone) => {
      await places(page, phone);
      await person(page).click("Pages", { where: "place" });
      const [first, second, last] = [await center(page, "Page 1.pdf"), await center(page, "Page 2.pdf"), await center(page, "Page 4.pdf")];
      // The fifth place: beside the last file, or on a phone below the second one.
      return { point: { x: last.y > first.y ? second.x : last.x + second.x - first.x, y: last.y } };
    },
  },
  {
    name: "the person comes back to Recent",
    ready: async (page, phone) => {
      const point = await center(page, "Recent 1.pdf");
      await places(page, phone);
      await person(page).click("Archive", { where: "place" });
      await center(page, "Contract 1.pdf");
      if (phone) await person(page).click("Back", { where: "button" });
      const recent = await aimed(
        phone ? page.getByRole("tab", { name: "Recent" }) : page.getByRole("button", { name: "Recent", exact: true }),
      );
      return { point, bring: () => recent.click() };
    },
  },
  {
    name: "newer files change the order",
    apps: [houses, late],
    before: (gate) => s.stage.gates.set("late/recent", gate),
    ready: async (page) => {
      const point = await center(page, "Recent 1.pdf");
      s.stage.gates.delete("late/recent");
      return { point, bring: () => page.locator(".fw-newer").click() };
    },
  },
];
/** Closes the window, whatever it shows. */
const close = (page: Page) =>
  poll(async () => {
    if ((await page.locator('[data-port="file-window"]').count()) === 0) return true;
    await page.keyboard.press("Escape");
    await page.waitForTimeout(50);
    return false;
  });

const sizes = [
  { phone: false, by: "mouse" },
  { phone: true, by: "touch" },
];
for (const { phone, by } of sizes)
  describe(phone ? "by finger, 390 px" : "by mouse, 1440 px", () => {
    for (const [index, { name, apps = [houses], before, ready, opens }] of cases.entries())
      for (const single of [true, false])
        test(`${name}, ${single ? "one file" : "several files"} wanted`, async () => {
          const random = createRandom(1_000 * index + (phone ? 100 : 0) + (single ? 10 : 0) + 7_093);
          const { page, attach } = await start({ apps, phone, query: single ? "?single" : "" });
          const taken = async () => (await chosen(page)).length + (await page.locator(".fw-chip").count());
          for (const round of [0, 1]) {
            const atOnce = round === 0;
            s.stage.reset();
            // Every round starts like the first one, without the recent files that this browser keeps.
            await page.evaluate(() => localStorage.clear());
            const gate = Promise.withResolvers<void>();
            // Placeholders come after 300 ms. Another 400 ms later nothing else stood there for longer than the rule asks.
            const slow = atOnce ? 700 : Math.round(random() * 700);
            if (!opens) {
              before?.(gate.promise);
              await attach();
            }
            const { point, bring } = await ready(page, phone);
            const already = (await chosen(page)).length;
            if (opens) before?.(gate.promise);
            if (name.startsWith("newer files")) {
              gate.resolve();
              await page.locator(".fw-newer").waitFor();
              await aimed(page.locator(".fw-newer"));
            }
            await watch(page, point, atOnce);
            if (opens) await attach();
            await bring?.();
            await page.waitForTimeout(slow);
            gate.resolve();
            const count = (await noted(page)).presses.length;
            if (atOnce) await poll(async () => (await noted(page)).presses.some(({ trusted }) => !trusted));
            else {
              await page.waitForTimeout(random() * 450);
              if (phone) await page.touchscreen.tap(point.x, point.y);
              else await page.mouse.click(point.x, point.y);
              await poll(async () => (await noted(page)).presses.length > count);
            }
            const { presses, details } = await noted(page);
            const last = presses.findLast(({ trusted }) => trusted !== atOnce)!;
            // The rule keeps nobody from what has stood there; everything else gets the time to go wrong.
            const counts = last.least > 450 && FILE.test(last.key);
            if (counts) await poll(async () => (await taken()) > already);
            else await page.waitForTimeout(300);
            const took = (await taken()) - already;
            const story = `round ${round}, ${slow} ms slow: ${JSON.stringify(last)} took ${took}`;
            if (last.most < 300 && took !== 0) throw new Error(`A press on something new counted: ${story}`);
            // Only a click without a pointer has a detail of 0, and that one always counts.
            expect(details.every((detail) => detail > 0)).toBe(true);
            if (!atOnce) expect(last.pointer).toBe(by);
            await page.evaluate(() => Reflect.get(window, "aimLog").stop());
            await close(page);
          }
        }, 90_000);
  });

for (const phone of [false, true])
  test(`the buttons for this device count as soon as the window stands, and no other one, ${phone ? "390" : "1440"} px`, async () => {
    const { page, attach } = await start({ apps: [houses], phone });
    // In the very moment in which the window comes, before a person could see it.
    const first = page.evaluate(
      () =>
        new Promise<{ opened: string[]; names: string[] }>((done) => {
          const opened: string[] = [];
          const press = (button: Element, detail: number) => {
            const { left, top } = button.getBoundingClientRect();
            const at = { bubbles: true, cancelable: true, clientX: left + 5, clientY: top + 5, detail };
            button.dispatchEvent(new PointerEvent("pointerdown", at));
            button.dispatchEvent(new MouseEvent("click", at));
          };
          const changes = new MutationObserver(() => {
            const frame = document.querySelector('[data-port="file-window"]');
            const free = [...(frame?.querySelectorAll("[data-opens-device]") ?? [])];
            if (!frame || free.length === 0) return;
            changes.disconnect();
            for (const input of frame.querySelectorAll("input[type=file]"))
              input.addEventListener("click", (event) => {
                event.preventDefault();
                opened.push(input.getAttribute("data-picker") ?? "");
              });
            // The second half of a double click that began on the page is none of them.
            press(free[0]!, 2);
            opened.push("then");
            for (const button of free) press(button, 1);
            for (const button of frame.querySelectorAll("button:not([data-opens-device])")) press(button, 1);
            done({ opened, names: free.map((button) => button.textContent?.trim() ?? "") });
          });
          changes.observe(document.body, { childList: true, subtree: true });
        }),
    );
    await attach();
    const { opened, names } = await first;
    expect(names).toEqual(phone ? ["Photos", "Camera", "From device"] : ["From this device"]);
    expect(opened).toEqual(phone ? ["then", "photos", "camera", "device"] : ["then", "device"]);
    await page.waitForTimeout(300);
    expect(await page.locator('[data-port="file-window"]').count()).toBe(1);
    expect(await chosen(page)).toEqual([]);
  }, 30_000);

test("a press and an Enter that a busy page hears late count for what stood there when they began", async () => {
  const { page, click, attach } = await start({ apps: [houses] });
  await attach();
  await click("Streets", { where: "place" });
  const point = await center(page, "House A");
  await click("Recent", { where: "button" });
  await center(page, "Recent 1.pdf");
  /** Events that are made now and that the page hears of later, as after it was busy. */
  const make = () =>
    page.evaluateHandle(({ x, y }) => {
      const at = { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1 };
      const press = [new PointerEvent("pointerdown", at), new MouseEvent("click", at)];
      return { press, enter: new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }) };
    }, point);
  type Events = Awaited<ReturnType<typeof make>>;
  const tap = (events: Events) =>
    events.evaluate(({ press }, { x, y }) => {
      const target = document.elementFromPoint(x, y)!;
      for (const event of press) target.dispatchEvent(event);
    }, point);
  const enter = (events: Events) => events.evaluate(({ enter }) => document.activeElement!.dispatchEvent(enter));
  const here = () => page.locator(".fw-here").filter({ visible: true }).first().innerText();

  const early = await make();
  await click("Streets", { where: "place" });
  await center(page, "House A");
  await tap(early);
  await page.waitForTimeout(200);
  expect(await here()).toBe("Streets");
  await tap(await make());
  await poll(async () => (await here()) === "House A");

  const before = await make();
  await page.keyboard.type("house 1");
  await page.locator("[data-mark]", { hasText: "House 1" }).waitFor();
  await page.waitForTimeout(320);
  await enter(before);
  await page.waitForTimeout(200);
  expect(await page.getByRole("combobox").inputValue()).toBe("house 1");
  await enter(await make());
  await poll(async () => (await here()) === "House 1");
}, 45_000);

/** Waits until the window has stood in one place for as long as the rule asks, measured in the page. */
const stands = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        const spot = () => JSON.stringify(document.querySelector('[data-port="file-window"]')!.getBoundingClientRect());
        let [last, since] = [spot(), performance.now()];
        const look = () => {
          const now = spot();
          if (now !== last) [last, since] = [now, performance.now()];
          if (performance.now() - since > 320) return done();
          requestAnimationFrame(look);
        };
        look();
      }),
  );
describe("the window moves as a whole", () => {
  type Move = { name: string; phone?: boolean; move: (page: Page, round: number) => Promise<unknown> };
  const shift = (page: Page, value: string) =>
    page.evaluate((value) => {
      // Without an event: something else on the page pushes it aside.
      document.querySelector<HTMLElement>("dialog[open]")!.style.translate = value;
    }, value);
  const moves: Move[] = [
    {
      name: "the browser gets another width",
      move: (page, round) => page.setViewportSize({ width: round % 2 ? 1440 : 1220, height: 900 }),
    },
    { name: "something else on the page pushes it", move: (page, round) => shift(page, round % 2 ? "0px 0px" : "-130px 0px") },
    {
      name: "the keyboard of a phone moves the page on the screen",
      phone: true,
      move: (page, round) =>
        page.evaluate(
          (offset) => {
            Object.defineProperty(window.visualViewport!, "offsetTop", { value: offset, configurable: true });
          },
          round % 2 ? 0 : 160,
        ),
    },
  ];
  for (const { name, phone, move } of moves)
    test(`${name}: at once a press does nothing, and 300 ms later 10 of 10 first presses count`, async () => {
      const { page, attach } = await start({ apps: [houses], phone });
      await attach();
      const tile = page.getByRole("option", { name: "Recent 1.pdf" }).first();
      await aimed(tile);
      const press = async () => {
        const box = (await tile.boundingBox())!;
        const [x, y] = [box.x + box.width / 2, box.y + 40];
        if (phone) await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
      };
      const counted: boolean[] = [];
      for (let round = 0; round < 10; round++) {
        const before = await page.locator(".fw-chip").count();
        await move(page, round);
        await stands(page);
        await page.waitForTimeout(320);
        await press();
        await page.waitForTimeout(100);
        counted.push((await page.locator(".fw-chip").count()) !== before);
      }
      expect(counted).toEqual(Array.from({ length: 10 }, () => true));
      // In the frame after the move, faster than anyone aims.
      const before = await page.locator(".fw-chip").count();
      // The page watches before the window moves; a watcher that comes later would wait for a move that is over.
      // settled: the frame in which the window moves is the subject
      const early = await page.evaluateHandle(() => {
        const viewport = window.visualViewport!;
        const spot = () => `${document.querySelector('[data-port="file-window"]')!.getBoundingClientRect().left} ${viewport.offsetTop}`;
        const first = spot();
        const pressed = new Promise<void>((done) => {
          const look = () => {
            if (spot() === first) return void requestAnimationFrame(look);
            const target = document.querySelector('[role="option"][data-aim]')!;
            const { left, top, width } = target.getBoundingClientRect();
            const at = { bubbles: true, cancelable: true, clientX: left + width / 2, clientY: top + 40, detail: 1 };
            target.dispatchEvent(new PointerEvent("pointerdown", at));
            target.dispatchEvent(new MouseEvent("click", at));
            done();
          };
          look();
        });
        return { pressed };
      });
      await move(page, 0);
      await early.evaluate(({ pressed }) => pressed);
      await page.waitForTimeout(200);
      expect(await page.locator(".fw-chip").count()).toBe(before);
    }, 60_000);
});

describe("keys", () => {
  test("Enter and Space take nothing that is still behind placeholders", async () => {
    const { page, click, attach } = await start({ apps: [houses], query: "?single" });
    s.stage.gates.set("houses/house-a", new Promise(() => {}));
    await attach();
    await click("Streets", { where: "place" });
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await click("House A");
    await page.locator(".fw-scroll [data-waits]").first().waitFor();
    for (const key of ["ArrowRight", "Enter", " "]) await page.keyboard.press(key);
    expect(await page.locator("dialog[open]").count()).toBe(1);
    expect(s.stage.lists.filter((call) => call.input.parent?.startsWith("house-")).map((call) => call.input.parent)).toEqual(["house-a"]);
    await close(page);
    // The recent files that this browser keeps wait for the answer whose session it is.
    s.stage.gates.set("me", new Promise(() => {}));
    await attach();
    await page.locator(".fw-scroll [data-waits]").first().waitFor();
    for (const key of ["ArrowRight", "Enter"]) await page.keyboard.press(key);
    await page.waitForTimeout(100);
    expect((await chosen(page)).flat()).toEqual([]);
  }, 45_000);

  test("a second Enter, or one that is held, does not hand over the selection", async () => {
    const { page, click, attach } = await start({ apps: [houses] });
    await attach();
    await click("Recent 1.pdf");
    await page.keyboard.type("house a");
    await page.locator("[data-mark]", { hasText: "House A" }).waitFor();
    await page.waitForTimeout(320);
    // The second one comes in the frame in which the folder opens.
    const twice = page.evaluate(async () => {
      const opened = () => [...document.querySelectorAll(".fw-here")].some((here) => here.textContent === "House A");
      while (!opened()) await new Promise((done) => requestAnimationFrame(done));
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await page.keyboard.press("Enter");
    await twice;
    await page.keyboard.type("house 1");
    await page.locator("[data-mark]", { hasText: "House 1" }).waitFor();
    await page.waitForTimeout(320);
    // Playwright repeats a key that is pressed down again before it was let go.
    await page.keyboard.down("Enter");
    await page.locator(".fw-here", { hasText: "House 1" }).waitFor();
    await page.waitForTimeout(400);
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await page.waitForTimeout(200);
    expect(await chosen(page)).toEqual([]);
    expect(await page.locator(".fw-chip").count()).toBe(1);
    await page.keyboard.press("Enter");
    await poll(async () => (await chosen(page)).length === 1);
  }, 45_000);
});
