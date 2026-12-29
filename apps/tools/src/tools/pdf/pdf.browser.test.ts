import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PDFDocument } from "@cantoo/pdf-lib";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { BrowserContextOptions, Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled, waitInPage } from "../../../../../packages/ui/test/browser";
import { staticFile } from "../../../scripts/static-files";
import * as fixtures from "./fixtures";
import { readBack } from "./read-back";

// The built folder behind a plain static server, with every other origin blocked: the workers have to run here too.
let site: string;
let server: ReturnType<typeof Bun.serve>;
let origin: string;
let files: string;
let browser: Awaited<ReturnType<typeof launchBrowser>>;

beforeAll(async () => {
  site = await mkdtemp(join(tmpdir(), "tools-pdf-site-"));
  files = await mkdtemp(join(tmpdir(), "tools-pdf-files-"));
  const build = Bun.spawn([process.execPath, resolve(import.meta.dir, "../../../scripts/build.ts"), "--outdir", site], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  const [code, error] = await Promise.all([build.exited, new Response(build.stderr).text()]);
  if (code !== 0) throw new Error(error);
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => staticFile(site, request) });
  origin = `http://localhost:${server.port}`;
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
  await rm(site, { recursive: true, force: true });
  await rm(files, { recursive: true, force: true });
});

type Visit = { page: Page; loaded: string[]; open: (name: string, bytes: Uint8Array) => Promise<void> };

const visit = async (options: BrowserContextOptions & { init?: () => void }, run: (visit: Visit) => Promise<void>) => {
  const { init, ...settings } = options;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", ...settings });
  const loaded: string[] = [];
  const foreign: string[] = [];
  const violations: string[] = [];
  try {
    const page = await context.newPage();
    const errors = pageErrors(page);
    await page.exposeFunction("reportViolation", (violation: string) => violations.push(violation));
    await page.addInitScript(() =>
      document.addEventListener("securitypolicyviolation", (event) =>
        Reflect.get(globalThis, "reportViolation")(`${event.violatedDirective} ${event.blockedURI}`),
      ),
    );
    if (init) await page.addInitScript(init);
    await context.route(
      (url) => url.protocol.startsWith("http") && url.origin !== origin,
      (route) => {
        foreign.push(route.request().url());
        return route.abort();
      },
    );
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.protocol !== "blob:") loaded.push(url.pathname);
    });
    await page.goto(`${origin}/en/pdf/`);
    await waitInPage(page, "the page came alive", () => {
      const island = document.querySelector("solid-island");
      return Reflect.get(globalThis, Symbol.for("@k2b/ssr/islands"))?.mounted.has(island) === true;
    });
    const open: Visit["open"] = async (name, bytes) => {
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Open PDF" }).first().click();
      await (await chooser).setFiles({ name, mimeType: "application/pdf", buffer: Buffer.from(bytes) });
    };
    await run({ page, loaded, open });
    expect(foreign).toEqual([]);
    expect(violations).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const tiles = (page: Page) => page.getByRole("listbox", { name: "Pages of the new PDF" }).getByRole("option");
const tile = (page: Page, from: string) => page.getByRole("option", { name: from });
/** The pages in their order, as "a1 b2". */
const order = (page: Page) =>
  tiles(page).evaluateAll((all) =>
    all
      .map((each) => {
        const label = each.getAttribute("aria-label") ?? "";
        const found = /^Page (\d+): page (\d+) of (.+?)\.pdf$/.exec(label)!;
        return { place: Number(found[1]), name: `${found[3]}${found[2]}` };
      })
      .sort((a, b) => a.place - b.place)
      .map((each) => each.name)
      .join(" "),
  );
const drawn = (page: Page, count: number) =>
  page.waitForFunction((count) => document.querySelectorAll(".pdf-grid img").length >= count, count, { timeout: 30_000 });

/** As the shortcut itself decides between the two keys. */
/**
 * The notices with this text, wherever the tool writes them. A search by the text alone also finds, for a moment, the copy
 * that only a screen reader gets, and two matches end the test.
 */
const noticeText = (page: Page, text: string | RegExp) => page.locator('.k2-toasts, [data-k2-part="Notice"]').getByText(text);
const undoKey = async (page: Page) => ((await page.evaluate(() => /mac/i.test(navigator.userAgent))) ? "Meta+z" : "Control+z");

const save = async (page: Page) => {
  await page.getByRole("button", { name: "Save PDF" }).last().click();
  const dialog = page.getByRole("dialog", { name: "Save PDF" });
  await dialog.getByRole("textbox", { name: "Name of the new PDF" }).waitFor();
  return dialog;
};
const download = async (page: Page) => {
  const dialog = page.getByRole("dialog", { name: "Save PDF" });
  const started = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download" }).click();
  const file = await started;
  const path = join(files, `saved-${crypto.randomUUID()}.pdf`);
  await file.saveAs(path);
  return { name: file.suggestedFilename(), bytes: await Bun.file(path).bytes() };
};

/** A finger needs 44 px: across and down there are two points 42 px apart around the middle that hit the button. */
const fingerSized = async (page: Page, where: string) => {
  const small = await page.locator("button:visible, a.k2-btn:visible").evaluateAll((all) =>
    all.flatMap((each) => {
      // behind a dialog nothing can be hit
      const dialog = document.querySelector('dialog[open], [role="dialog"]:not([hidden])');
      if (dialog && !dialog.contains(each)) return [];
      each.scrollIntoView({ block: "center" });
      const box = each.getBoundingClientRect();
      const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
      const hits = (dx: number, dy: number) => each.contains(document.elementFromPoint(x + dx, y + dy));
      // the area need not be centred: beside the edge of the screen it reaches further the other way
      const reaches = (dx: number, dy: number) =>
        [15, 18, 21, 24, 27].some((back) => hits(-back * dx, -back * dy) && hits((42 - back) * dx, (42 - back) * dy));
      const missed = [!reaches(1, 0) && "across", !reaches(0, 1) && "down"].filter(Boolean);
      return missed.length === 0 ? [] : [`${each.getAttribute("aria-label") ?? each.textContent}: ${missed}; ${box.width}x${box.height}`];
    }),
  );
  expect(small, where).toEqual([]);
};

/** Five pages: three upright ones and two wide ones. */
const letters = () => fixtures.words(["A1", "A2", "A3", "A4", "A5"], [fixtures.A4, fixtures.A4, fixtures.A4, [842, 595], [842, 595]]);
const openLetters = async (page: Page, open: Visit["open"]) => {
  await open("a.pdf", await letters());
  await tile(page, "Page 5: page 5 of a.pdf").waitFor();
};

/** Drops these files on the page, all at once. */
const drop = (page: Page, files: { name: string; type?: string; bytes?: Uint8Array }[]) =>
  page.evaluate(
    (files) => {
      const data = new DataTransfer();
      for (const { name, type, base64 } of files)
        data.items.add(new File([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], name, { type }));
      document.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
    },
    files.map(({ name, type = "application/pdf", bytes = new Uint8Array() }) => ({
      name,
      type,
      base64: Buffer.from(bytes).toString("base64"),
    })),
  );

/**
 * Counts in the page what stays open for pictures: workers, documents in them (as pdf.js asks its reader to open and to
 * end them) and addresses of pictures, and the most workers and documents there ever were at once. `breakNext` hands
 * that many next documents to pdf.js damaged.
 */
const counted = () => {
  const running = new Map<Worker, number>();
  const pictures = new Set<string>();
  const most = { workers: 0, documents: 0 };
  const count = () => {
    const documents = [...running.values()].reduce((sum, each) => sum + each, 0);
    most.workers = Math.max(most.workers, running.size);
    most.documents = Math.max(most.documents, documents);
    return { workers: running.size, documents, pictures: pictures.size };
  };
  const Native = Worker;
  globalThis.Worker = class extends Native {
    constructor(address: string | URL, options?: WorkerOptions) {
      super(address, options);
      running.set(this, 0);
      count();
    }
    override postMessage(message: unknown, options?: StructuredSerializeOptions | Transferable[]): void {
      const action = typeof message === "object" && message !== null ? Reflect.get(message, "action") : undefined;
      if (action === "GetDocRequest") {
        running.set(this, (running.get(this) ?? 0) + 1);
        count();
        Reflect.set(globalThis, "opened", Number(Reflect.get(globalThis, "opened") ?? 0) + 1);
        const broken = Number(Reflect.get(globalThis, "breakNext") ?? 0);
        if (broken > 0) {
          Reflect.set(globalThis, "breakNext", broken - 1);
          Reflect.set(Reflect.get(message as object, "data"), "data", new Uint8Array([1, 2, 3]));
        }
      }
      if (action === "Terminate") running.set(this, (running.get(this) ?? 0) - 1);
      if (Array.isArray(options)) super.postMessage(message, options);
      else super.postMessage(message, options);
    }
    override terminate() {
      running.delete(this);
      super.terminate();
    }
  };
  const create = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  URL.createObjectURL = (object) => {
    const address = create(object);
    if (object instanceof Blob && object.type === "image/jpeg") pictures.add(address);
    return address;
  };
  URL.revokeObjectURL = (address) => {
    pictures.delete(address);
    revoke(address);
  };
  Reflect.set(globalThis, "resources", count);
  Reflect.set(globalThis, "mostResources", most);
};
type Resources = { workers: number; documents: number; pictures: number };
const most = (page: Page) => page.evaluate(() => Reflect.get(globalThis, "mostResources") as { workers: number; documents: number });
/** Workers and documents end a moment after what made them go. */
const comesTo = (page: Page, expected: Partial<Resources>) =>
  page.waitForFunction(
    (expected) => {
      const now = Reflect.get(globalThis, "resources")() as Record<string, number>;
      return Object.entries(expected).every(([key, value]) => now[key] === value);
    },
    expected,
    { timeout: 10_000 },
  );
/** What an open file holds: the two workers of its pictures, one document in them and a picture of each page. */
const oneFile = (pages: number): Resources => ({ workers: 2, documents: 1, pictures: pages });
const nothing: Resources = { workers: 0, documents: 0, pictures: 0 };
/** The document with this number was handed to pdf.js, so the page is waiting for a drawing in it. */
const openedNumber = (page: Page, number: number) =>
  page.waitForFunction((number) => Reflect.get(globalThis, "opened") === number, number, { timeout: 10_000 });
/** Two workers for the pictures of the open file and one that reads the next. */
const MOST_WORKERS = 3;
const loadAgain = (page: Page) => page.getByRole("button", { name: "Load previews again" });

/**
 * A page that the test can put behind another tab. Playwright keeps every page visible, in Chromium and in WebKit, so this
 * replaces what the browser changes then: `document.hidden`, its event, and the frames, which wait until the page is back.
 * The time is Playwright's clock; with `still` it moves only when the test says so.
 */
const tab = async (page: Page, { still = false } = {}) => {
  await page.clock.install({ time: new Date("2026-12-24T10:00:00Z") });
  await page.evaluate(() => {
    const native = Reflect.get(globalThis, "__pwClock").builtins as Pick<Window, "requestAnimationFrame" | "cancelAnimationFrame">;
    const { requestAnimationFrame: frame, cancelAnimationFrame: cancel } = native;
    const held = new Map<number, FrameRequestCallback>();
    let hidden = false;
    let last = 0;
    globalThis.requestAnimationFrame = (callback) => {
      if (!hidden) return frame(callback);
      held.set(--last, callback);
      return last;
    };
    globalThis.cancelAnimationFrame = (id) => {
      if (!held.delete(id)) cancel(id);
    };
    Object.defineProperty(document, "hidden", { get: () => hidden });
    Object.defineProperty(document, "visibilityState", { get: () => (hidden ? "hidden" : "visible") });
    Reflect.set(globalThis, "setHidden", (next: boolean) => {
      hidden = next;
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
      if (hidden) return;
      for (const callback of held.values()) frame(callback);
      held.clear();
    });
  });
  const goOn = async () => {
    if (!still) await page.clock.resume();
  };
  if (still) await page.clock.pauseAt(new Date("2026-12-24T10:05:00Z"));
  await goOn();
  const set = (hidden: boolean) => page.evaluate((hidden) => Reflect.get(globalThis, "setHidden")(hidden), hidden);
  return {
    hide: () => set(true),
    show: () => set(false),
    pass: (seconds: number) => page.clock.runFor(seconds * 1000).then(goOn),
    /** The clock goes on in one step, as after a sleep or on a phone whose screen was off. */
    jump: (seconds: number) => page.clock.fastForward(seconds * 1000).then(goOn),
  };
};

test("pages are chosen, moved, turned and taken back, and the saved PDF has them so", async () => {
  await visit({}, async ({ page, open, loaded }) => {
    expect(loaded.filter((path) => path.endsWith(".js")).length).toBeGreaterThan(0);
    const before = loaded.length;
    await openLetters(page, open);
    await drawn(page, 5);
    console.log(`${browserName} loads for the first file: ${loaded.slice(before).join(", ")}`);
    expect(await order(page)).toBe("a1 a2 a3 a4 a5");

    // the keyboard: choose with Space, move with Alt and an arrow, turn with R
    await tile(page, "Page 1: page 1 of a.pdf").focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("Alt+ArrowRight");
    expect(await order(page)).toBe("a2 a1 a3 a4 a5");
    // the selection and the focus stay with the page
    const moved = tile(page, "Page 2: page 1 of a.pdf");
    expect(await moved.getAttribute("aria-selected")).toBe("true");
    await page.keyboard.press("r");
    expect(await moved.getAttribute("aria-selected")).toBe("true");

    // the mouse: two chosen pages move together to the front
    await tile(page, "Page 4: page 4 of a.pdf").click();
    await settled(page);
    const target = (await tiles(page).first().boundingBox())!;
    const source = (await tile(page, "Page 4: page 4 of a.pdf").boundingBox())!;
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + 4, target.y + target.height / 2, { steps: 8 });
    await page.locator(".pdf-ghost").filter({ hasText: "2 pages" }).waitFor();
    await page.mouse.up();
    expect(await order(page)).toBe("a1 a4 a2 a3 a5");

    await page.getByRole("button", { name: "Undo" }).click();
    expect(await order(page)).toBe("a2 a1 a3 a4 a5");

    const dialog = await save(page);
    expect(await dialog.getByRole("textbox", { name: "Name of the new PDF" }).inputValue()).toBe("a-edited.pdf");
    await dialog.getByRole("textbox", { name: "Name of the new PDF" }).fill("new-name.pdf");
    const saved = await download(page);
    expect(saved.name).toBe("new-name.pdf");
    const { pages } = await readBack(saved.bytes);
    expect(pages.map(({ text, rotation }) => [text, rotation])).toEqual([
      ["A2", 0],
      ["A1", 90],
      ["A3", 0],
      ["A4", 0],
      ["A5", 0],
    ]);
  });
}, 120_000);

test("a changed arrangement is asked about before the page is left through a link", async () => {
  await visit({}, async ({ page, open }) => {
    await openLetters(page, open);
    await tile(page, "Page 1: page 1 of a.pdf").focus();
    await page.keyboard.press("r");
    const link = page.getByRole("link", { name: "Speed test" }).first();
    await link.click();
    const question = page.getByRole("alertdialog", { name: "Leave this page?" });
    await question.getByRole("button", { name: "Cancel" }).click();
    await question.waitFor({ state: "hidden" });
    expect(await order(page)).toBe("a1 a2 a3 a4 a5");
    await link.click();
    await question.getByRole("button", { name: "Leave page" }).click();
    await page.waitForURL((url) => !url.pathname.endsWith("/pdf/"));
  });
}, 90_000);

test("the undo key takes back a step on the pages, and typing in the name of the new PDF", async () => {
  await visit({}, async ({ page, open }) => {
    await openLetters(page, open);
    const key = await undoKey(page);
    await tile(page, "Page 1: page 1 of a.pdf").focus();
    await page.keyboard.press("Alt+ArrowRight");
    expect(await order(page)).toBe("a2 a1 a3 a4 a5");
    const dialog = await save(page);
    const field = dialog.getByRole("textbox", { name: "Name of the new PDF" });
    await field.click();
    await field.press("End");
    await field.pressSequentially("abc");
    const typed = await field.inputValue();
    await page.evaluate(() =>
      window.addEventListener("keydown", (event) => {
        if (event.key === "z") Reflect.set(globalThis, "undoKeyTaken", event.defaultPrevented);
      }),
    );
    await page.keyboard.press(key);
    expect(await page.evaluate(() => Reflect.get(globalThis, "undoKeyTaken"))).toBe(false);
    // the WebKit of the tests has no key for undoing typing
    if (browserName === "chromium") expect(await field.inputValue()).not.toBe(typed);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "hidden" });
    expect(await order(page)).toBe("a2 a1 a3 a4 a5");
    await page.keyboard.press(key);
    expect(await order(page)).toBe("a1 a2 a3 a4 a5");
  });
}, 90_000);

test("while another PDF is read the open one can be changed, and nothing is lost without a question", async () => {
  // the other file is read only when the test says so
  const init = () => {
    const read = Blob.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name === "b.pdf") await new Promise((release) => Reflect.set(globalThis, "release", release));
      return read.call(this);
    };
  };
  await visit({ init }, async ({ page, open }) => {
    await openLetters(page, open);
    const other = await fixtures.words(["B1", "B2"]);
    const release = () => page.evaluate(() => Reflect.get(globalThis, "release")());
    const back = page.getByRole("button", { name: "Undo" });
    const question = page.getByRole("alertdialog", { name: "Open another PDF?" });
    await open("b.pdf", other);
    await page.getByText("Reading the file").waitFor();
    // a save or a start over would now be about a file that is about to go
    for (const name of ["Save PDF", "Start over"]) expect(await page.getByRole("button", { name }).first().isDisabled(), name).toBe(true);
    await tile(page, "Page 1: page 1 of a.pdf").focus();
    await page.keyboard.press("Alt+ArrowRight");
    await page.keyboard.press("r");
    expect(await order(page)).toBe("a2 a1 a3 a4 a5");
    await back.click();
    await release();
    await question.waitFor();
    // behind the question the undo key changes nothing
    await page.keyboard.press(await undoKey(page));
    await question.getByRole("button", { name: "Cancel" }).click();
    await question.waitFor({ state: "hidden" });
    // the change is still there, and so is the step before it
    expect(await order(page)).toBe("a2 a1 a3 a4 a5");
    await back.click();
    expect(await order(page)).toBe("a1 a2 a3 a4 a5");

    await tile(page, "Page 1: page 1 of a.pdf").focus();
    await page.keyboard.press("Alt+ArrowRight");
    await open("b.pdf", other);
    await page.getByText("Reading the file").waitFor();
    await release();
    await question.getByRole("button", { name: "Open the other PDF" }).click();
    await tile(page, "Page 2: page 2 of b.pdf").waitFor();
    expect(await order(page)).toBe("b1 b2");
    expect(await back.isDisabled()).toBe(true);

    // a cancel while it is read, then the late answer: the open file stays
    await open("b.pdf", await fixtures.words(["LATE"]));
    await page.getByRole("button", { name: "Cancel" }).click();
    await release();
    await page.getByText("Reading the file").waitFor({ state: "hidden" });
    expect(await order(page)).toBe("b1 b2");
  });
}, 90_000);

test("what was downloaded is not called lost, until the pages change again", async () => {
  await visit({}, async ({ page, open }) => {
    await openLetters(page, open);
    await save(page);
    await download(page);
    await noticeText(page, "PDF downloaded").waitFor();
    const warns = () =>
      page.evaluate(() => {
        const event = new Event("beforeunload", { cancelable: true });
        return !dispatchEvent(event);
      });
    expect(await warns()).toBe(false);
    await tile(page, "Page 1: page 1 of a.pdf").focus();
    await page.keyboard.press("r");
    expect(await warns()).toBe(true);
    // a step back leads to the saved pages again
    await page.getByRole("button", { name: "Undo" }).click();
    expect(await warns()).toBe(false);
    // so another file opens without a question
    await open("b.pdf", await fixtures.words(["B1"]));
    await tile(page, "Page 1: page 1 of b.pdf").waitFor();
    await page.getByRole("link", { name: "Speed test" }).first().click();
    await page.waitForURL((url) => !url.pathname.endsWith("/pdf/"));
  });
}, 90_000);

test("of several files none opens, a file that is no PDF is named, and the open one stays", async () => {
  await visit({}, async ({ page, open }) => {
    const several = page.locator(".k2-toasts").getByText("This tool opens one PDF at a time. Choose one of the files.");
    const [b, c] = [await fixtures.words(["B1"]), await fixtures.words(["C1"])];
    const photo = { name: "photo.jpg", type: "image/jpeg" };
    await drop(page, [
      { name: "b.pdf", bytes: b },
      { name: "c.pdf", bytes: c },
    ]);
    await several.waitFor();
    expect(await tiles(page).count()).toBe(0);

    await openLetters(page, open);
    await page.locator(".k2-toasts").getByText("This tool opens one PDF").waitFor({ state: "hidden" });
    await tile(page, "Page 1: page 1 of a.pdf").focus();
    await page.keyboard.press("Alt+ArrowRight");
    for (const files of [
      [
        { name: "b.pdf", bytes: b },
        { name: "c.pdf", bytes: c },
      ],
      [{ name: "b.pdf", bytes: b }, photo],
    ]) {
      await drop(page, files);
      await several.waitFor();
      expect(await order(page)).toBe("a2 a1 a3 a4 a5");
      await page.getByRole("button", { name: "Close" }).click();
    }
    await drop(page, [photo]);
    await noticeText(page, "photo.jpg is not a PDF file.").waitFor();
    expect(await order(page)).toBe("a2 a1 a3 a4 a5");
    // the change is still there to be taken back
    await page.getByRole("button", { name: "Undo" }).click();
    await drop(page, [{ name: "b.pdf", bytes: b }]);
    await tile(page, "Page 1: page 1 of b.pdf").waitFor();
  });
}, 90_000);

test("a finger drags a page after a short rest and only chooses it with a tap", async () => {
  await visit({ viewport: { width: 390, height: 844 }, hasTouch: true }, async ({ page, open }) => {
    await openLetters(page, open);
    await drawn(page, 3);
    await tile(page, "Page 2: page 2 of a.pdf").tap();
    expect(await tile(page, "Page 2: page 2 of a.pdf").getAttribute("aria-selected")).toBe("true");
    await tile(page, "Page 2: page 2 of a.pdf").tap();
    await settled(page);
    await page.evaluate(async () => {
      const [first, , third] = [...document.querySelectorAll<HTMLElement>(".pdf-tile")];
      const at = (element: HTMLElement, x: number) => {
        const box = element.getBoundingClientRect();
        return { clientX: box.left + box.width * x, clientY: box.top + box.height / 2 };
      };
      const fire = (type: string, point: { clientX: number; clientY: number }) =>
        third!.dispatchEvent(
          new PointerEvent(type, { ...point, bubbles: true, pointerId: 7, pointerType: "touch", isPrimary: true, button: 0 }),
        );
      fire("pointerdown", at(third!, 0.5));
      await new Promise((done) => setTimeout(done, 450));
      // the label that follows the finger stays whole on the screen, also at its right edge
      for (const x of [20, innerWidth / 2 + 1, innerWidth - 20]) {
        fire("pointermove", { clientX: x, clientY: at(first!, 0.5).clientY });
        const box = document.querySelector(".pdf-ghost")!.getBoundingClientRect();
        if (box.left < 0 || box.right > innerWidth || box.height > 30)
          throw new Error(`label cut at ${x}: ${box.left} ${box.right} ${box.height}`);
      }
      fire("pointermove", at(first!, 0.1));
      fire("pointerup", at(first!, 0.1));
    });
    expect(await order(page)).toBe("a3 a1 a2 a4 a5");
  });
}, 90_000);

test("a protected or broken file is named while the open one stays, and a form keeps its fields", async () => {
  await visit({}, async ({ page, open }) => {
    await open("form.pdf", await fixtures.form("FORM"));
    await tiles(page).first().waitFor();
    await open("secret.pdf", await fixtures.protectedByPassword());
    await noticeText(page, /^secret\.pdf opens only with a password/).waitFor();
    await open("cut.pdf", await fixtures.cutOff());
    await noticeText(page, /^cut\.pdf is damaged or cut off/).waitFor();
    expect(await noticeText(page, /^secret\.pdf/).count()).toBe(0);
    expect(await order(page)).toBe("form1");
    await tiles(page).first().focus();
    await page.keyboard.press("r");
    await save(page);
    const saved = await download(page);
    expect((await readBack(saved.bytes)).pages.map(({ text, rotation }) => [text, rotation])).toEqual([["FORM", 90]]);
    const fields = (await PDFDocument.load(saved.bytes)).getForm().getFields();
    expect(fields.map((field) => field.getName())).toEqual(["FORM.name"]);
  });
}, 120_000);

test("what is not kept is said before saving, and a lost signature stands out", async () => {
  await visit({}, async ({ page, open }) => {
    await open("signed.pdf", await fixtures.signed("Approval"));
    await tiles(page).first().waitFor();
    // an unchanged file keeps its signature
    const dialog = await save(page);
    await dialog.getByText("Everything in your file is kept.").waitFor();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "hidden" });
    await tiles(page).first().focus();
    await page.keyboard.press("Alt+ArrowRight");
    await save(page);
    await dialog.getByText("Look at this before you save").waitFor();
    await dialog.getByText(/^The signature “Approval” in signed\.pdf will no longer be valid/).waitFor();
    await dialog.getByText("Not taken over from signed.pdf: the rights that a signature granted (Perms).").waitFor();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "hidden" });
    expect(await order(page)).toBe("signed2 signed1");
  });
}, 90_000);

test("a scanned JBIG2 page is drawn, which needs WebAssembly in the worker", async () => {
  await visit({}, async ({ page, open }) => {
    await open("scan.pdf", await fixtures.scanned());
    await drawn(page, 1);
    const middle = await page.evaluate(async () => {
      const image = document.querySelector<HTMLImageElement>(".pdf-grid img")!;
      await image.decode();
      const canvas = Object.assign(document.createElement("canvas"), { width: image.naturalWidth, height: image.naturalHeight });
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const at = (x: number) => context.getImageData(Math.round(canvas.width * x), Math.round(canvas.height / 2), 1, 1).data[0]!;
      return [at(0.1), at(0.5), at(0.9)];
    });
    expect(middle[1]).toBeLessThan(60);
    expect(Math.min(middle[0]!, middle[2]!)).toBeGreaterThan(200);
  });
}, 90_000);

test("an embedded font and a picture are painted in the painting worker", async () => {
  const ui = resolve(import.meta.dir, "../../../../../packages/ui");
  const ttf = await Bun.file(Bun.resolveSync("@tabler/icons-webfont/dist/fonts/tabler-icons.ttf", ui)).bytes();
  await visit({}, async ({ page, open }) => {
    await open("embedded.pdf", await fixtures.embedded(ttf));
    await drawn(page, 1);
    const shares = await page.evaluate(async () => {
      const image = document.querySelector<HTMLImageElement>(".pdf-grid img")!;
      await image.decode();
      const { naturalWidth: width, naturalHeight: height } = image;
      const context = Object.assign(document.createElement("canvas"), { width, height }).getContext("2d")!;
      context.drawImage(image, 0, 0);
      /** The part of a band of the page that is not white paper. */
      const inked = (from: number, to: number) => {
        const data = context.getImageData(0, Math.round(height * from), width, Math.round(height * (to - from))).data;
        let count = 0;
        for (let at = 0; at < data.length; at += 4) if (data[at]! + data[at + 1]! + data[at + 2]! < 720) count++;
        return count / (data.length / 4);
      };
      return { text: inked(0.1, 0.4), picture: inked(0.55, 0.95) };
    });
    expect(shares.text).toBeGreaterThan(0.03);
    expect(shares.picture).toBeGreaterThan(0.9);
  });
}, 90_000);

test("a browser that cannot paint in a worker shows no preview and never paints on the page", async () => {
  const init = () => Reflect.deleteProperty(globalThis, "OffscreenCanvas");
  await visit({ init }, async ({ page, open }) => {
    await openLetters(page, open);
    await page.getByText("No preview").first().waitFor();
    expect(await page.locator(".pdf-grid img").count()).toBe(0);
    await tile(page, "Page 1: page 1 of a.pdf").click();
    await save(page);
  });
}, 90_000);

test("cancel ends a function that hangs, the open file stays, and a new worker does the next one", async () => {
  // the worker that reads the second file never answers
  const hang = () => {
    const Native = Worker;
    let asked = 0;
    globalThis.Worker = class extends Native {
      override postMessage(message: unknown, options?: StructuredSerializeOptions | Transferable[]): void {
        if (typeof message === "object" && message !== null && Reflect.get(message, "type") === "inspect" && ++asked === 2) return;
        if (Array.isArray(options)) super.postMessage(message, options);
        else super.postMessage(message, options);
      }
      override terminate(): void {
        Reflect.set(globalThis, "ended", Number(Reflect.get(globalThis, "ended") ?? 0) + 1);
        super.terminate();
      }
    };
  };
  await visit({ init: hang }, async ({ page, open }) => {
    await open("a.pdf", await fixtures.words(["A1"]));
    await drawn(page, 1);
    await open("b.pdf", await fixtures.words(["B1"]));
    const ended = () => page.evaluate(() => Number(Reflect.get(globalThis, "ended")));
    const before = await ended();
    await page.getByRole("button", { name: "Cancel" }).click();
    expect(await ended()).toBe(before + 1);
    expect(await order(page)).toBe("a1");
    await open("c.pdf", await fixtures.words(["C1"]));
    await tile(page, "Page 1: page 1 of c.pdf").locator("img").waitFor();
    expect(await order(page)).toBe("c1");
  });
}, 90_000);

test("a file made to cause harm leaves the page reacting and is cancelled at once", async () => {
  await visit({}, async ({ page, open }) => {
    await open("a.pdf", await fixtures.words(["A1"]));
    await drawn(page, 1);
    const bytes = fixtures.harmful();
    await open("harm.pdf", bytes);
    const cancel = page.getByRole("button", { name: "Cancel" });
    await cancel.waitFor();
    // frames keep coming while the worker is busy with the file
    const longest = await page.evaluate(async () => {
      let last = performance.now();
      let gap = 0;
      for (let frame = 0; frame < 30; frame++) {
        await new Promise(requestAnimationFrame);
        gap = Math.max(gap, performance.now() - last);
        last = performance.now();
      }
      return gap;
    });
    const busy = await cancel.isVisible();
    const started = performance.now();
    if (busy) await cancel.click();
    await cancel.waitFor({ state: "hidden" });
    console.log(
      `${browserName}: ${Math.round(bytes.length / 1e6)} MB harmful file, longest frame ${Math.round(longest)} ms, busy when cancelled ${busy}, gone after ${Math.round(performance.now() - started)} ms`,
    );
    expect(longest).toBeLessThan(1000);
    expect(await order(page)).toBe("a1");
  });
}, 120_000);

test("a page that takes forever to paint freezes nothing, and the next file still gets its picture", async () => {
  const bytes = await fixtures.endlessDrawing();
  await visit({ init: counted }, async ({ page, open }) => {
    await open("plain.pdf", await fixtures.words(["PLAIN"]));
    await drawn(page, 1);
    await page.evaluate(() => {
      let last = performance.now();
      const frame = () => {
        const gap = performance.now() - last;
        last += gap;
        Reflect.set(globalThis, "longestFrame", Math.max(Reflect.get(globalThis, "longestFrame") ?? 0, gap));
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    const started = performance.now();
    await open("drawing.pdf", bytes);
    const drawing = tile(page, "Page 1: page 1 of drawing.pdf");
    await drawing.waitFor();
    await drawing.click();
    expect(await drawing.getAttribute("aria-selected")).toBe("true");
    // painted after all, or given up after the time a picture may take
    await drawing.locator("img").or(drawing.getByText("No preview")).waitFor({ timeout: 90_000 });
    const longest = await page.evaluate(() => Reflect.get(globalThis, "longestFrame") as number);
    console.log(
      `${browserName}: ${Math.round(bytes.length / 1e6)} MB drawing, longest frame ${Math.round(longest)} ms, ` +
        `${(await drawing.locator("img").count()) ? "painted" : "given up"} after ${Math.round(performance.now() - started)} ms`,
    );
    expect(longest).toBeLessThan(1000);
    // a drawing that was given up leaves nothing open
    if ((await drawing.locator("img").count()) === 0) await comesTo(page, nothing);
    await open("after.pdf", await fixtures.words(["AFTER"]));
    await tile(page, "Page 1: page 1 of after.pdf").locator("img").waitFor({ timeout: 30_000 });
  });
}, 180_000);

test("a file that is closed while its page takes forever to paint lets the next one have its picture at once", async () => {
  await visit({ init: counted }, async ({ page, open }) => {
    await open("drawing.pdf", await fixtures.endlessDrawing());
    await tiles(page).first().waitFor();
    await comesTo(page, { documents: 1 });
    await open("after.pdf", await fixtures.words(["AFTER"]));
    // long before the time that a picture may take is over
    await tile(page, "Page 1: page 1 of after.pdf").locator("img").waitFor({ timeout: 15_000 });
    await comesTo(page, oneFile(1));
    expect((await most(page)).workers).toBeLessThanOrEqual(3);
  });
}, 90_000);

test("time behind another tab does not count as painting, and the pictures come when the person is back", async () => {
  await visit({ init: counted }, async ({ page, open }) => {
    const { hide, show, pass, jump } = await tab(page, { still: true });
    await hide();
    await openLetters(page, open);
    await openedNumber(page, 1);
    await pass(19);
    await comesTo(page, { workers: 2, documents: 1, pictures: 0 });
    // no worker stays for ever behind another tab
    await pass(2);
    await comesTo(page, nothing);
    await pass(300);
    expect(await page.getByText("No preview").count()).toBe(0);
    await show();
    await drawn(page, 5);
    await comesTo(page, oneFile(5));
    expect(await loadAgain(page).count()).toBe(0);

    // the same on a phone whose screen was off: the clock goes on in one step
    await hide();
    await open("b.pdf", await fixtures.words(["B1", "B2"]));
    await openedNumber(page, 3);
    await jump(600);
    await jump(600);
    await comesTo(page, { workers: 2, documents: 1 });
    await show();
    await tile(page, "Page 2: page 2 of b.pdf").locator("img").waitFor();
    expect(await page.getByText("No preview").count()).toBe(0);
    expect(await most(page)).toEqual({ workers: MOST_WORKERS, documents: 1 });
  });
}, 90_000);

test("a painting worker that does not connect in time is replaced, and the pictures come", async () => {
  // pdf.js gives it 5 s, also while the page sleeps
  const init = () => {
    let first = true;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, options?: unknown) {
      if (first && typeof message === "object" && message !== null && Reflect.get(message, "action") === "Connect") {
        first = false;
        Reflect.set(globalThis, "unconnected", true);
        return;
      }
      Reflect.apply(post, this, [message, options]);
    };
  };
  await visit({ init: counted }, async ({ page, open }) => {
    await page.evaluate(init);
    const { jump } = await tab(page, { still: true });
    await openLetters(page, open);
    await page.waitForFunction(() => Reflect.get(globalThis, "unconnected") === true);
    await jump(600);
    await drawn(page, 5);
    await openedNumber(page, 2);
    await comesTo(page, oneFile(5));
    expect(await page.getByText("No preview").count()).toBe(0);
    expect((await most(page)).documents).toBe(1);
  });
}, 90_000);

test("a drawing made to cause harm ends after its time in view, however often the page was hidden", async () => {
  const bytes = await fixtures.endlessDrawing();
  await visit({ init: counted }, async ({ page, open }) => {
    const { hide, show, pass, jump } = await tab(page, { still: true });
    await open("harm.pdf", bytes);
    const harm = tile(page, "Page 1: page 1 of harm.pdf");
    await openedNumber(page, 1);
    // a jump of the clock is one second
    await jump(600);
    await pass(7);
    await hide();
    await pass(10);
    await show();
    await pass(8);
    // away for so long that the workers end; the time before still counts
    await hide();
    await pass(21);
    await comesTo(page, nothing);
    await pass(300);
    await show();
    await openedNumber(page, 2);
    await pass(3);
    expect(await harm.getByText("No preview").count()).toBe(0);
    await comesTo(page, { workers: 2, documents: 1 });
    await pass(1);
    await harm.getByText("No preview").waitFor();
    await pass(1);
    await comesTo(page, nothing);
    // nothing starts by itself, only when the person asks, and then with the same limit
    await hide();
    await pass(60);
    await show();
    await pass(60);
    await comesTo(page, nothing);
    await loadAgain(page).click();
    await openedNumber(page, 3);
    await pass(20);
    await harm.getByText("No preview").waitFor();
    await pass(1);
    await comesTo(page, nothing);
    expect(await most(page)).toEqual({ workers: 2, documents: 1 });
  });
}, 120_000);

test("a page that takes too long does not take the pictures of the others", async () => {
  const one = await fixtures.endlessDrawing({ pages: 1, plain: 3 });
  const two = await fixtures.endlessDrawing({ pages: 3, plain: 2 });
  await visit({ init: counted }, async ({ page, open }) => {
    const { pass } = await tab(page, { still: true });
    const missing = () => page.locator(".pdf-tile").filter({ hasText: "No preview" }).count();
    await open("one.pdf", one);
    await openedNumber(page, 1);
    await pass(20);
    await drawn(page, 3);
    expect(await missing()).toBe(1);
    await comesTo(page, oneFile(3));
    // the second such page ends the drawing of a file, so it does not go on for every page
    await open("two.pdf", two);
    await openedNumber(page, 3);
    await pass(20);
    await openedNumber(page, 4);
    await pass(20);
    await tile(page, "Page 5: page 5 of two.pdf").getByText("No preview").waitFor();
    expect(await missing()).toBe(5);
    await pass(1);
    await comesTo(page, nothing);
    // asked again, the pages that did not take too long come first
    await loadAgain(page).click();
    await openedNumber(page, 5);
    await pass(20);
    await drawn(page, 2);
    expect(await most(page)).toEqual({ workers: MOST_WORKERS, documents: 1 });
  });
}, 120_000);

test("loading the previews again keeps the order, the turns, the selection, the steps back and the place", async () => {
  await visit({ viewport: { width: 390, height: 500 }, hasTouch: true, init: counted }, async ({ page, open }) => {
    await page.evaluate(() => Reflect.set(globalThis, "breakNext", 2));
    await openLetters(page, open);
    await loadAgain(page).waitFor();
    await tile(page, "Page 1: page 1 of a.pdf").focus();
    await page.keyboard.press("Alt+ArrowRight");
    await page.keyboard.press("r");
    const moved = tile(page, "Page 2: page 1 of a.pdf");
    await moved.click();
    await tile(page, "Page 5: page 5 of a.pdf").scrollIntoViewIfNeeded();
    await settled(page);
    await fingerSized(page, "with the button that loads the previews again");
    await tile(page, "Page 5: page 5 of a.pdf").scrollIntoViewIfNeeded();
    await settled(page);
    expect((await measureV2Layout(page)).problems).toEqual([]);
    const top = async () => Math.round((await moved.boundingBox())!.y);
    const before = await top();
    await loadAgain(page).click();
    await drawn(page, 5);
    await settled(page);
    expect(await top()).toBe(before);
    expect(await loadAgain(page).count()).toBe(0);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("option");
    expect(await order(page)).toBe("a2 a1 a3 a4 a5");
    expect(await moved.getAttribute("aria-selected")).toBe("true");
    expect(await moved.locator("img").evaluate((image) => image.style.transform)).toBe("rotate(90deg)");
    const key = await undoKey(page);
    for (let step = 0; step < 2; step++) await page.keyboard.press(key);
    expect(await order(page)).toBe("a1 a2 a3 a4 a5");
  });
}, 90_000);

test("the page can be hidden at every moment: opening, scrolling, saving, another file and cancel", async () => {
  // the reading of a file waits until the test lets it go on
  const init = () => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      await Reflect.get(globalThis, "readOn");
      return read.call(this);
    };
  };
  const hold = (page: Page) =>
    page.evaluate(() => {
      const { promise, resolve } = Promise.withResolvers<void>();
      Reflect.set(globalThis, "readOn", promise);
      Reflect.set(globalThis, "goOn", resolve);
    });
  const goOn = (page: Page) => page.evaluate(() => Reflect.get(globalThis, "goOn")());
  await visit({ viewport: { width: 390, height: 844 }, hasTouch: true, init: counted }, async ({ page, open }) => {
    await page.evaluate(init);
    const { hide, show, pass, jump } = await tab(page);
    const away = async () => {
      await hide();
      await pass(60);
      await jump(600);
      await show();
    };
    // while the file is read
    await hold(page);
    await open("long.pdf", await fixtures.pictures(60));
    await page.getByText("Reading the file").waitFor();
    await away();
    await goOn(page);
    // as soon as the pages stand, and again while their pictures come
    await tiles(page).first().waitFor();
    await away();
    await drawn(page, 1);
    await away();
    // right after a scroll to pages without a picture
    await tiles(page).first().focus();
    await page.keyboard.press("End");
    await tile(page, "Page 60: page 60 of long.pdf").waitFor();
    await away();
    await tile(page, "Page 60: page 60 of long.pdf").locator("img").waitFor({ timeout: 30_000 });
    await page.keyboard.press("r");
    // while the PDF is made, and with the save dialog open
    await page.getByRole("button", { name: "Save PDF" }).last().click();
    await away();
    await page.getByRole("dialog", { name: "Save PDF" }).getByRole("textbox", { name: "Name of the new PDF" }).waitFor();
    await away();
    expect((await readBack((await download(page)).bytes)).pages.length).toBe(60);
    // while another file is read, cancelled and read again
    await hold(page);
    await open("b.pdf", await letters());
    await page.getByRole("button", { name: "Cancel" }).waitFor();
    await away();
    await page.getByRole("button", { name: "Cancel" }).click();
    await goOn(page);
    expect(await tile(page, "Page 60: page 60 of long.pdf").count()).toBe(1);
    await hold(page);
    await open("b.pdf", await letters());
    await hide();
    await goOn(page);
    await tile(page, "Page 5: page 5 of b.pdf").waitFor();
    await pass(60);
    await show();
    await drawn(page, 5);
    expect(await page.getByText("No preview").count()).toBe(0);
    await comesTo(page, oneFile(5));
    expect(await most(page)).toEqual({ workers: MOST_WORKERS, documents: 1 });
  });
}, 180_000);

test("200 pages with pictures on a phone: only the pages near the view are drawn and kept", async () => {
  const bytes = await fixtures.pictures(200);
  await visit({ viewport: { width: 390, height: 844 }, hasTouch: true, init: counted }, async ({ page, open }) => {
    const chosen = performance.now();
    await open("long.pdf", bytes);
    await drawn(page, 1);
    const first = performance.now() - chosen;
    const kept = () =>
      page.evaluate(() => ({
        tiles: document.querySelectorAll(".pdf-tile").length,
        heap: Math.round((Reflect.get(performance, "memory")?.usedJSHeapSize ?? 0) / 1e6),
      }));
    /** Scrolls there and waits until every page in view has its picture. */
    const scrolled = async (part: number) => {
      const from = performance.now();
      await page.evaluate((part) => {
        const grid = document.querySelector(".pdf-grid")!;
        const top = grid.getBoundingClientRect().top + scrollY;
        let scroller: Element = document.scrollingElement!;
        for (let element = grid.parentElement; element; element = element.parentElement)
          if (element.scrollHeight > element.clientHeight && /auto|scroll/.test(getComputedStyle(element).overflowY)) {
            scroller = element;
            break;
          }
        const height = grid.getBoundingClientRect().height;
        scroller.scrollTop = scroller === document.scrollingElement ? top + height * part : height * part;
      }, part);
      await page.waitForFunction(
        () => {
          const shown = [...document.querySelectorAll(".pdf-tile")].filter((each) => {
            const box = each.getBoundingClientRect();
            return box.bottom > 0 && box.top < innerHeight;
          });
          return shown.length > 0 && shown.every((each) => each.querySelector("img"));
        },
        null,
        { timeout: 30_000 },
      );
      return Math.round(performance.now() - from);
    };
    const start = await kept();
    const times: number[] = [];
    const sizes = [];
    for (const part of [0.25, 0.5, 0.75, 0.98, 0.1, 0.6, 0.98, 0]) {
      times.push(await scrolled(part));
      sizes.push(await kept());
    }
    for (const size of sizes) expect(size.tiles).toBeLessThan(60);
    const { workers, documents } = await most(page);
    expect({ workers, documents }).toEqual({ workers: 2, documents: 1 });
    // the next file starts at its first page, wherever the one before stood
    await scrolled(0.98);
    await open("next.pdf", bytes);
    await tile(page, "Page 1: page 1 of next.pdf").locator("img").waitFor();
    await settled(page);
    const top = (await tile(page, "Page 1: page 1 of next.pdf").boundingBox())!.y;
    expect(top).toBeGreaterThan(0);
    expect(top).toBeLessThan(844);
    console.log(
      `${browserName} 200 pages, ${Math.round(bytes.length / 1e6)} MB, 390 px: first picture ${Math.round(first)} ms, scrolls ${times.join(", ")} ms, ` +
        `tiles ${start.tiles} then at most ${Math.max(...sizes.map((size) => size.tiles))}, page heap MB ${start.heap}, ${sizes.map((size) => size.heap).join(", ")}`,
    );
  });
}, 180_000);

test("many PDFs opened one after another, also quickly, never have more than three workers", async () => {
  const chosen: { name: string; bytes: Uint8Array }[] = [];
  for (let number = 1; number <= 30; number++)
    chosen.push({ name: `scan${number}.pdf`, bytes: await fixtures.words([`S${number}`, "more"]) });
  await visit({ viewport: { width: 390, height: 844 }, hasTouch: true, init: counted }, async ({ page }) => {
    // each one is there with its pictures before the next one comes
    for (const file of chosen.slice(0, 10)) {
      await drop(page, [file]);
      await tile(page, `Page 2: page 2 of ${file.name}`).locator("img").waitFor();
    }
    // the next one comes as soon as the pages stand, while their pictures are drawn
    for (const file of chosen.slice(10, 20)) {
      await drop(page, [file]);
      await tile(page, `Page 2: page 2 of ${file.name}`).waitFor();
    }
    // the next one comes while the one before is still read
    for (const file of chosen.slice(20)) await drop(page, [file]);
    await tile(page, "Page 2: page 2 of scan30.pdf").locator("img").waitFor();
    expect(await order(page)).toBe("scan301 scan302");
    await comesTo(page, oneFile(2));
    const found = await most(page);
    console.log(`${browserName}: 30 files one after another, at most ${JSON.stringify(found)}`);
    expect(found.workers).toBeLessThanOrEqual(MOST_WORKERS);
    expect(found.documents).toBe(1);
    await page.getByRole("button", { name: "Start over" }).click();
    await page.getByRole("alertdialog", { name: "Start over" }).getByRole("button", { name: "Start over" }).click();
    await comesTo(page, nothing);
  });
}, 180_000);

test("another file, a cancel, an error and a save leave nothing open", async () => {
  // the reading of the second file never answers
  const init = () => {
    let asked = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, options?: unknown) {
      if (typeof message === "object" && message !== null && Reflect.get(message, "type") === "inspect" && ++asked === 2) return;
      Reflect.apply(post, this, [message, options]);
    };
  };
  await visit({ init: counted }, async ({ page, open }) => {
    await page.evaluate(init);
    await openLetters(page, open);
    await comesTo(page, oneFile(5));
    await open("b.pdf", await fixtures.words(["B1"]));
    await comesTo(page, { workers: 3 });
    await page.getByRole("button", { name: "Cancel" }).click();
    await comesTo(page, oneFile(5));
    await open("cut.pdf", await fixtures.cutOff());
    await noticeText(page, /^cut\.pdf is damaged/).waitFor();
    await comesTo(page, oneFile(5));
    await tiles(page).first().focus();
    await page.keyboard.press("r");
    const dialog = await save(page);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await comesTo(page, oneFile(5));
    await page.getByRole("button", { name: "Undo" }).click();
    await open("c.pdf", await fixtures.words(["C1"]));
    await tile(page, "Page 1: page 1 of c.pdf").waitFor();
    await comesTo(page, oneFile(1));
    // pdf.js cannot open the file: it tries once more by itself, and then only when it is told to
    await page.evaluate(() => Reflect.set(globalThis, "breakNext", 1));
    await open("d.pdf", await fixtures.words(["D1"]));
    await tile(page, "Page 1: page 1 of d.pdf").locator("img").waitFor();
    await comesTo(page, oneFile(1));
    await page.evaluate(() => Reflect.set(globalThis, "breakNext", 2));
    await open("e.pdf", await fixtures.words(["E1"]));
    await tile(page, "Page 1: page 1 of e.pdf").getByText("No preview").waitFor({ timeout: 30_000 });
    await comesTo(page, nothing);
    await loadAgain(page).click();
    await tile(page, "Page 1: page 1 of e.pdf").locator("img").waitFor();
    await comesTo(page, oneFile(1));
    const { workers, documents } = await most(page);
    expect({ workers, documents }).toEqual({ workers: MOST_WORKERS, documents: 1 });
  });
}, 120_000);

/** Every place where `part` of a file name is written shows it whole: inside the screen, nothing hidden by its box. */
const namesWhole = async (page: Page, part: string, where: string) => {
  const cut = await page.evaluate((part) => {
    const found: string[] = [];
    let written = 0;
    for (const element of document.querySelectorAll<HTMLElement>("body *")) {
      // the copy of a notice that only a screen reader gets is written nowhere
      if (!element.checkVisibility() || element.closest("script, style, [data-k2b-live], [data-ui-sdk-announcer]")) continue;
      const own =
        element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement
          ? element.value
          : [...element.childNodes].flatMap((node) => (node.nodeType === Node.TEXT_NODE ? [node.textContent] : [])).join("");
      if (!own.includes(part)) continue;
      written++;
      const range = document.createRange();
      range.selectNodeContents(element);
      const right = Math.max(element.getBoundingClientRect().right, ...[...range.getClientRects()].map((box) => box.right));
      let hidden = false;
      for (let box: HTMLElement | null = element; box && box !== document.body; box = box.parentElement)
        if (box.scrollWidth > box.clientWidth + 1 && getComputedStyle(box).overflowX !== "visible") hidden = true;
      if (right > innerWidth + 1 || hidden) found.push(`${element.tagName} ${element.className}: ${Math.round(right)}`);
    }
    return written === 0 ? ["not written anywhere"] : found;
  }, part);
  expect(cut, where).toEqual([]);
};

test("long names without a space stand whole on a phone, in every notice, with the file and in the save dialog", async () => {
  const long = (start: string, length: number) => `${start}_${"Rechnung_2026_12_24_Nr_004711_".repeat(5)}`.slice(0, length - 4) + ".pdf";
  for (const length of [60, 145]) {
    // the worker for a file named "Absturz" breaks
    const init = () => {
      const read = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = function () {
        return this.name.startsWith("Absturz") ? Promise.reject(new Error("made up")) : read.call(this);
      };
    };
    await visit({ viewport: { width: 390, height: 844 }, hasTouch: true, init }, async ({ page, open }) => {
      const notice = async (start: string, bytes: Uint8Array, text: string) => {
        await open(long(start, length), bytes);
        await noticeText(page, text).waitFor();
        await settled(page);
        await namesWhole(page, `${start}_`, `${length}: ${text}`);
        expect((await measureV2Layout(page)).problems, `${length}: ${text}`).toEqual([]);
      };
      await open(long("Brief", length), await fixtures.signed(long("Unterschrift", length)));
      await tiles(page).first().waitFor();
      await settled(page);
      await namesWhole(page, "Brief_", `${length}: the open file`);
      await notice("Kaputt", new TextEncoder().encode("not a PDF"), "is damaged");
      await notice("Geheim", await fixtures.protectedByPassword(), "opens only with a password");
      await notice("Absturz", await fixtures.words(["A1"]), "could not be processed. Try again.");
      await drop(page, [{ name: long("Foto", length).replace(".pdf", ".jpg"), type: "image/jpeg" }]);
      await noticeText(page, "is not a PDF file").waitFor();
      await settled(page);
      await namesWhole(page, "Foto_", `${length}: no PDF`);
      await tiles(page).first().focus();
      await page.keyboard.press("Alt+ArrowRight");
      const dialog = await save(page);
      await settled(page);
      await namesWhole(page, "Brief_", `${length}: save dialog`);
      await namesWhole(page, "Unterschrift_", `${length}: name of the signature`);
      expect(await dialog.getByRole("textbox", { name: "Name of the new PDF" }).inputValue()).toContain("-edited.pdf");
      expect((await measureV2Layout(page)).problems, `${length}`).toEqual([]);
    });
  }
}, 180_000);

test("nothing is cut off and the grid starts and ends where the other parts do", async () => {
  for (const width of [1440, 390])
    for (const colorScheme of ["light", "dark"] as const)
      await visit({ viewport: { width, height: 900 }, colorScheme, hasTouch: width === 390 }, async ({ page, open }) => {
        await openLetters(page, open);
        await drawn(page, 3);
        await tiles(page).nth(1).click();
        await settled(page);
        const where = `${width} ${colorScheme}`;
        expect((await measureV2Layout(page)).problems, where).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), where).toBe(true);
        const edges = await page.evaluate(() => {
          const grid = document.querySelector(".pdf-grid")!.getBoundingClientRect();
          const boxes = [...document.querySelectorAll(".pdf-tile")].map((each) => each.getBoundingClientRect());
          const heading = document.querySelector('[data-k2-part="Section"] h2')!.getBoundingClientRect();
          return {
            left: [grid.left, Math.min(...boxes.map((box) => box.left)), heading.left].map(Math.round),
            right: [grid.right, Math.max(...boxes.map((box) => box.right))].map(Math.round),
            cut: [...document.querySelectorAll(".pdf-label")].filter((each) => each.scrollWidth > each.clientWidth + 1).length,
          };
        });
        expect(new Set(edges.left).size, `${where} ${edges.left}`).toBe(1);
        if (width === 390) {
          expect(new Set(edges.right).size, `${where} ${edges.right}`).toBe(1);
          await fingerSized(page, where);
          await tiles(page).nth(1).focus();
          await page.keyboard.press("Escape");
          // the same for what comes with a refused file and in the save dialog
          await open("cut.pdf", await fixtures.cutOff());
          await noticeText(page, /^cut\.pdf is damaged/).waitFor();
          await settled(page);
          await fingerSized(page, `${where} refused file`);
          await save(page);
          await settled(page);
          await fingerSized(page, `${where} save dialog`);
        }
        expect(edges.cut, where).toBe(0);
      });
}, 180_000);

test("while something stands in front of the pages, no key changes them", async () => {
  await visit({}, async ({ page, open }) => {
    await openLetters(page, open);
    const key = await undoKey(page);
    const selectAll = key.replace("z", "a");
    const chosen = () => page.locator('.pdf-tile[aria-selected="true"]').count();
    await tile(page, "Page 1: page 1 of a.pdf").focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("Alt+ArrowRight");
    const moved = "a2 a1 a3 a4 a5";
    expect(await order(page)).toBe(moved);

    // the tool search: the key takes back typing
    await page.keyboard.press(key.replace("z", "k"));
    const search = page.locator(".k2-search-dialog input");
    await search.pressSequentially("pass");
    await page.keyboard.press(key);
    expect(await order(page)).toBe(moved);
    // the WebKit of the tests has no key for undoing typing
    if (browserName === "chromium") expect(await search.inputValue()).not.toBe("pass");
    // Escape belongs to the window in front: the chosen page stays chosen
    await page.keyboard.press("Escape");
    await page.locator(".k2-search-dialog").waitFor({ state: "hidden" });
    expect(await chosen()).toBe(1);
    // also where the focus is on no field
    await page.keyboard.press(key.replace("z", "k"));
    await search.pressSequentially("pass");
    // as after a press beside the field: the window itself has it
    await page.locator(".k2-search-dialog").focus();
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("INPUT");
    await page.keyboard.press(key);
    expect(await order(page)).toBe(moved);
    await page.keyboard.press("Escape");
    await page.locator(".k2-search-dialog").waitFor({ state: "hidden" });

    // a menu
    await page.getByRole("toolbar").getByRole("button", { name: "More" }).click();
    await page.getByRole("menu").waitFor();
    await page.keyboard.press(key);
    await page.keyboard.press("r");
    expect(await order(page)).toBe(moved);
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "hidden" });
    expect(await chosen()).toBe(1);

    // the save dialog, on a button
    const dialog = await save(page);
    await dialog.getByRole("button", { name: "Cancel" }).focus();
    await page.keyboard.press(key);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect(await order(page)).toBe(moved);
    expect(await chosen()).toBe(1);

    // a question
    await page.getByRole("button", { name: "Start over" }).focus();
    await page.keyboard.press("Enter");
    const question = page.getByRole("alertdialog", { name: "Start over" });
    await question.waitFor();
    await settled(page);
    await page.keyboard.press(key);
    await page.keyboard.press("Escape");
    await question.waitFor({ state: "hidden" });
    expect(await order(page)).toBe(moved);
    expect(await chosen()).toBe(1);

    // a window that the tool does not know, which leaves the focus on the page: none of its keys reaches them
    for (const kind of ["popover", "modal"] as const) {
      await tile(page, "Page 2: page 1 of a.pdf").focus();
      await page.evaluate((kind) => {
        const front = document.createElement(kind === "popover" ? "div" : "dialog");
        front.id = "front";
        front.textContent = "In front";
        document.body.append(front);
        const focused = document.activeElement as HTMLElement;
        if (front instanceof HTMLDialogElement) {
          front.showModal();
          // the browser moves the focus into a modal dialog; a key may still be on its way to the page
          focused.focus();
        } else {
          front.popover = "manual";
          front.showPopover();
        }
      }, kind);
      for (const press of [key, "r", "Alt+ArrowRight", selectAll]) await page.keyboard.press(press);
      expect(await order(page), kind).toBe(moved);
      expect(await chosen(), kind).toBe(1);
      await page.evaluate(() => document.getElementById("front")!.remove());
    }

    // a text field belongs to itself, also with nothing in front
    await page.evaluate(() => {
      const field = document.createElement("input");
      field.id = "field";
      document.body.append(field);
      field.focus();
    });
    await page.keyboard.press(key);
    expect(await order(page)).toBe(moved);
    await page.evaluate(() => document.getElementById("field")!.remove());

    // a tick box takes no typing, so the key stays the pages'
    const all = page.getByRole("checkbox", { name: "Select all pages" });
    await all.focus();
    await page.keyboard.press(key);
    expect(await order(page)).toBe("a1 a2 a3 a4 a5");
    await tile(page, "Page 1: page 1 of a.pdf").focus();
    await page.keyboard.press("Alt+ArrowRight");

    // a tooltip and a toast are no windows: the key is the pages' again
    await page.getByRole("button", { name: "Start over" }).focus();
    await page.getByRole("button", { name: "Search tools" }).first().hover();
    await page.locator(".k2-tip").filter({ hasText: "Search tools" }).waitFor();
    await drop(page, [{ name: "photo.jpg", type: "image/jpeg" }]);
    await noticeText(page, "photo.jpg is not a PDF file.").waitFor();
    await page.keyboard.press(key);
    expect(await order(page)).toBe("a1 a2 a3 a4 a5");
  });
}, 120_000);

test("a notice about a file is seen far down in a long PDF, and the place there stays", async () => {
  const bytes = await fixtures.words(Array.from({ length: 200 }, (_, index) => `W${index + 1}`));
  const cut = await fixtures.cutOff();
  for (const width of [1440, 820, 390, 320])
    await visit({ viewport: { width, height: width < 1024 ? 844 : 900 }, hasTouch: width < 1024 }, async ({ page, open }) => {
      await open("long.pdf", bytes);
      await tiles(page).first().waitFor();
      await page.mouse.move(width / 2, 500);
      await settled(page);
      const last = page.getByRole("option", { name: "Page 200: page 200 of long.pdf" });
      // with the wheel to the end: the last page stands in the view
      const end = () =>
        last
          .boundingBox({ timeout: 100 })
          .then((box) => box !== null && box.y < 700)
          .catch(() => false);
      for (let turn = 0; turn < 100 && !(await end()); turn++) {
        await page.mouse.wheel(0, 4000);
        await settled(page);
      }
      expect(await end()).toBe(true);
      await last.locator("img").waitFor();
      // one page is chosen, so the bar with its actions stands at the bottom
      await last.click();
      const bar = page.getByRole("toolbar", { name: /selection/i });
      await bar.waitFor();
      await settled(page);
      const place = async () => Math.round((await last.boundingBox())!.y);
      const before = await place();
      /** The words are on the screen, with nothing over them. */
      const toasts = page.locator(".k2-toasts");
      // wherever the tool writes it, but not the copy that only a screen reader gets
      const notices = page.locator('.k2-toasts, [data-k2-part="Notice"]');
      const inSight = async (text: string) => {
        const words = notices.getByText(text);
        await words.waitFor();
        await settled(page);
        expect(
          await words.evaluate((element) => {
            const box = element.getBoundingClientRect();
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return box.top >= 0 && box.bottom <= innerHeight && element.contains(hit);
          }),
          `${width}: ${text}`,
        ).toBe(true);
        expect(await place(), `${width}: ${text}`).toBe(before);
        // a notice stands above the bar or beside it, never on it, and both can be pressed
        expect(
          await bar.evaluate((bar) => {
            const acts = bar.getBoundingClientRect();
            const notices = [...document.querySelectorAll(".k2-toast")];
            const covered = notices.filter((notice) => {
              const box = notice.getBoundingClientRect();
              return box.left < acts.right && acts.left < box.right && box.top < acts.bottom && acts.top < box.bottom;
            });
            const buttons = [bar, ...notices].flatMap((part) => [...part.querySelectorAll("button")]);
            const blocked = buttons.filter((button) => {
              const box = button.getBoundingClientRect();
              if (box.width === 0 || getComputedStyle(button).visibility === "hidden") return false;
              return !button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
            });
            return {
              notices: notices.length > 0,
              covered: covered.length,
              blocked: blocked.map((button) => button.outerHTML.slice(0, 80)),
            };
          }),
          `${width}: ${text}`,
        ).toEqual({ notices: true, covered: 0, blocked: [] });
      };
      await drop(page, [{ name: "cut.pdf", bytes: cut }]);
      await inSight("cut.pdf is damaged or cut off");
      // a screen reader hears it once: one live region has it
      await page.waitForFunction(() =>
        [...document.querySelectorAll('[aria-live]:not([aria-live="off"]), [role="alert"], [role="status"]')].some((region) =>
          region.textContent?.includes("cut.pdf"),
        ),
      );
      expect(
        await page.evaluate(() =>
          [...document.querySelectorAll('[aria-live]:not([aria-live="off"]), [role="alert"], [role="status"]')]
            .filter((region) => region.textContent?.includes("cut.pdf"))
            .map((region) => region.outerHTML.slice(0, 120)),
        ),
      ).toHaveLength(1);
      const shots = process.env.SHOTS;
      if (shots) await page.screenshot({ path: join(shots, `notice-${width}-${browserName}.png`) });
      // the longest notice beside the widest bar, with all 200 pages chosen
      await page.keyboard.press((await undoKey(page)).replace("z", "a"));
      await page.getByText("200 selected", { exact: true }).first().waitFor({ state: "attached" });
      const long = "Delivery report of the northern warehouse for the third quarter, second corrected version";
      await drop(page, [{ name: `${long}.pdf`, bytes: cut }]);
      await inSight(`${long}.pdf is damaged or cut off`);
      // the next notice takes its place
      await drop(page, [{ name: "photo.jpg", type: "image/jpeg" }]);
      await inSight("photo.jpg is not a PDF file.");
      await drop(page, [
        { name: "b.pdf", bytes: cut },
        { name: "c.pdf", bytes: cut },
      ]);
      await inSight("This tool opens one PDF at a time.");
      await page.waitForFunction(() => document.querySelectorAll(".k2-toast").length === 1);
      // it stays until it is closed, unlike a report
      await page.waitForTimeout(6000);
      await inSight("This tool opens one PDF at a time.");
      await page.getByRole("button", { name: "Close" }).click();
      await toasts.getByText("This tool opens one PDF at a time.").waitFor({ state: "hidden" });
      // "Try again" asks for the file again
      await drop(page, [{ name: "photo.jpg", type: "image/jpeg" }]);
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Try again" }).click();
      await (await chooser).setFiles({ name: "next.pdf", mimeType: "application/pdf", buffer: Buffer.from(await letters()) });
      await tile(page, "Page 5: page 5 of next.pdf").waitFor();
      await toasts.getByText("photo.jpg").waitFor({ state: "hidden" });
      // nothing that stands on the page at this width counts as a window in front of it
      await tile(page, "Page 1: page 1 of next.pdf").focus();
      await page.keyboard.press("Alt+ArrowRight");
      await page.keyboard.press(await undoKey(page));
      expect(await order(page)).toBe("next1 next2 next3 next4 next5");
    });
}, 180_000);

/**
 * Presses the undo key in the moment a question is asked, before it is drawn: right after the click that asks, or for
 * the question about another file, which no press opens, when its reading has ended.
 */
const undoAsItAsks = (page: Page, when: "click" | "read", key: string) =>
  page.evaluate(
    ([when, mac]) => {
      const press = () =>
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { key: "z", metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }),
        );
      const note = () => {
        Reflect.set(globalThis, "drawn", document.querySelector('[role="alertdialog"]') !== null);
        press();
      };
      if (when === "click") return addEventListener("click", note, { once: true });
      let reading = false;
      const watch = new MutationObserver(() => {
        const now = document.body.innerText.includes("Reading the file");
        if (reading && !now) {
          watch.disconnect();
          note();
        }
        reading = now;
      });
      watch.observe(document.body, { childList: true, subtree: true });
    },
    [when, key.startsWith("Meta")] as const,
  );

for (const asks of ["start over", "leave", "replace"] as const)
  test(`${asks}: the undo key changes nothing from the moment the question is asked, also before it is drawn`, async () => {
    await visit({}, async ({ page, open }) => {
      await openLetters(page, open);
      const key = await undoKey(page);
      await tile(page, "Page 1: page 1 of a.pdf").focus();
      await page.keyboard.press("Alt+ArrowRight");
      const moved = "a2 a1 a3 a4 a5";
      const other = await fixtures.words(["B1"]);
      await undoAsItAsks(page, asks === "replace" ? "read" : "click", key);
      if (asks === "replace") await open("b.pdf", other);
      else {
        const asking =
          asks === "leave" ? page.getByRole("link", { name: "Speed test" }).first() : page.getByRole("button", { name: "Start over" });
        await asking.focus();
        await page.keyboard.press("Enter");
        await page.keyboard.press(key);
      }
      const question = page.getByRole("alertdialog");
      await question.waitFor();
      // the first question of a visit: it was not there yet when the key came
      expect(await page.evaluate(() => Reflect.get(globalThis, "drawn")), asks).toBe(false);
      await question.getByRole("button", { name: "Cancel" }).click();
      await question.waitFor({ state: "hidden" });
      expect(await order(page), asks).toBe(moved);
      // answered, the key is the pages' again
      await tile(page, "Page 2: page 1 of a.pdf").focus();
      await page.keyboard.press(key);
      expect(await order(page), asks).toBe("a1 a2 a3 a4 a5");
    });
  }, 90_000);

test("a menu takes the keys from the press that opens it", async () => {
  await visit({}, async ({ page, open }) => {
    await openLetters(page, open);
    const key = await undoKey(page);
    await tile(page, "Page 1: page 1 of a.pdf").focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("Alt+ArrowRight");
    await page.getByRole("toolbar").getByRole("button", { name: "More" }).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press(key);
    await page.getByRole("menu").waitFor();
    expect(await order(page)).toBe("a2 a1 a3 a4 a5");
  });
}, 90_000);
