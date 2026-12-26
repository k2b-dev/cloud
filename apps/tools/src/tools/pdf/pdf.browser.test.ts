import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PDFDocument, PDFName, PDFString } from "@cantoo/pdf-lib";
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

type Visit = { page: Page; loaded: string[]; add: (chosen: [string, Uint8Array][]) => Promise<void> };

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
    const add: Visit["add"] = async (chosen) => {
      const chooser = page.waitForEvent("filechooser");
      await page
        .getByRole("button", { name: /^Add PDF/ })
        .first()
        .click();
      await (await chooser).setFiles(chosen.map(([name, bytes]) => ({ name, mimeType: "application/pdf", buffer: Buffer.from(bytes) })));
    };
    await run({ page, loaded, add });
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

const letters = async (): Promise<[string, Uint8Array][]> => [
  ["a.pdf", await fixtures.words(["A1", "A2", "A3"])],
  ["b.pdf", await fixtures.words(["B1", "B2"], [[842, 595]])],
];

/** Both files of `letters` stand: the second one is still being read when the pages of the first are there. */
const addLetters = async (page: Page, add: Visit["add"]) => {
  await add(await letters());
  await tile(page, "Page 5: page 2 of b.pdf").waitFor();
};

/**
 * Counts in the page what stays open for pictures: workers, documents in them (as pdf.js asks its reader to open and to
 * end them) and addresses of pictures. `breakNext` hands the next document to pdf.js damaged.
 */
const counted = () => {
  const running = new Map<Worker, number>();
  const pictures = new Set<string>();
  const Native = Worker;
  globalThis.Worker = class extends Native {
    constructor(address: string | URL, options?: WorkerOptions) {
      super(address, options);
      running.set(this, 0);
    }
    override postMessage(message: unknown, options?: StructuredSerializeOptions | Transferable[]): void {
      const action = typeof message === "object" && message !== null ? Reflect.get(message, "action") : undefined;
      if (action === "GetDocRequest") {
        running.set(this, (running.get(this) ?? 0) + 1);
        if (Reflect.get(globalThis, "breakNext")) {
          Reflect.set(globalThis, "breakNext", false);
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
  Reflect.set(globalThis, "resources", () => ({
    workers: running.size,
    documents: [...running.values()].reduce((sum, each) => sum + each, 0),
    pictures: pictures.size,
  }));
};
type Resources = { workers: number; documents: number; pictures: number };
const resources = (page: Page) => page.evaluate(() => Reflect.get(globalThis, "resources")() as Resources);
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
/** Scrolls to this part of the grid's way and waits until every page in view has its picture. */
const scrolledTo = async (page: Page, part: number) => {
  await page.evaluate((part) => {
    const grid = document.querySelector(".pdf-grid")!;
    for (let box = grid.parentElement; box; box = box.parentElement)
      if (box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))
        return box.scrollTo(0, (box.scrollHeight - box.clientHeight) * part);
    scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * part);
  }, part);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll(".pdf-tile")].every((tile) => {
        const box = tile.getBoundingClientRect();
        return box.bottom < 0 || box.top > innerHeight || tile.querySelector("img") !== null;
      }),
    undefined,
    { timeout: 60_000 },
  );
};
/** The worker of the PDF functions, and a pair of workers for each of at most three open files. */
const MOST_WORKERS = 7;

test("pages are chosen, moved, turned and taken back, and the saved PDF has them so", async () => {
  await visit({}, async ({ page, add, loaded }) => {
    expect(loaded.filter((path) => path.endsWith(".js")).length).toBeGreaterThan(0);
    const before = loaded.length;
    await addLetters(page, add);
    await drawn(page, 5);
    console.log(`${browserName} loads for the first file: ${loaded.slice(before).join(", ")}`);
    expect(await order(page)).toBe("a1 a2 a3 b1 b2");

    // the keyboard: choose with Space, move with Alt and an arrow, turn with R
    await tile(page, "Page 1: page 1 of a.pdf").focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("Alt+ArrowRight");
    expect(await order(page)).toBe("a2 a1 a3 b1 b2");
    // the selection and the focus stay with the page
    const moved = tile(page, "Page 2: page 1 of a.pdf");
    expect(await moved.getAttribute("aria-selected")).toBe("true");
    await page.keyboard.press("r");
    expect(await moved.getAttribute("aria-selected")).toBe("true");

    // the mouse: two chosen pages move together to the front
    await tile(page, "Page 4: page 1 of b.pdf").click();
    await settled(page);
    const target = (await tiles(page).first().boundingBox())!;
    const source = (await tile(page, "Page 4: page 1 of b.pdf").boundingBox())!;
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + 4, target.y + target.height / 2, { steps: 8 });
    await page.locator(".pdf-ghost").filter({ hasText: "2 pages" }).waitFor();
    await page.mouse.up();
    expect(await order(page)).toBe("a1 b1 a2 a3 b2");

    await page.getByRole("button", { name: "Undo" }).click();
    expect(await order(page)).toBe("a2 a1 a3 b1 b2");

    const dialog = await save(page);
    expect(await dialog.getByRole("textbox", { name: "Name of the new PDF" }).inputValue()).toBe("a-combined.pdf");
    await dialog.getByRole("textbox", { name: "Name of the new PDF" }).fill("new-name.pdf");
    const saved = await download(page);
    expect(saved.name).toBe("new-name.pdf");
    const { pages } = await readBack(saved.bytes);
    expect(pages.map(({ text, rotation }) => [text, rotation])).toEqual([
      ["A2", 0],
      ["A1", 90],
      ["A3", 0],
      ["B1", 0],
      ["B2", 0],
    ]);
  });
}, 120_000);

test("a changed arrangement is asked about before the page is left through a link", async () => {
  await visit({}, async ({ page, add }) => {
    await addLetters(page, add);
    await tile(page, "Page 1: page 1 of a.pdf").focus();
    await page.keyboard.press("r");
    const link = page.getByRole("link", { name: "Speed test" }).first();
    await link.click();
    const question = page.getByRole("alertdialog", { name: "Leave this page?" });
    await question.getByRole("button", { name: "Cancel" }).click();
    await question.waitFor({ state: "hidden" });
    expect(await order(page)).toBe("a1 a2 a3 b1 b2");
    await link.click();
    await question.getByRole("button", { name: "Leave page" }).click();
    await page.waitForURL((url) => !url.pathname.endsWith("/pdf/"));
  });
}, 90_000);

test("the undo key takes back a step on the pages, and typing in the name of the new PDF", async () => {
  await visit({}, async ({ page, add }) => {
    await addLetters(page, add);
    // as the shortcut itself decides between the two keys
    const key = `${await page.evaluate(() => (/mac/i.test(navigator.userAgent) ? "Meta" : "Control"))}+z`;
    await tile(page, "Page 1: page 1 of a.pdf").focus();
    await page.keyboard.press("Alt+ArrowRight");
    expect(await order(page)).toBe("a2 a1 a3 b1 b2");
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
    expect(await order(page)).toBe("a2 a1 a3 b1 b2");
    await page.keyboard.press(key);
    expect(await order(page)).toBe("a1 a2 a3 b1 b2");
  });
}, 90_000);

test("undo takes back a step taken while a file was read, not that file", async () => {
  // the second file is read only when the test says so
  const init = () => {
    const read = Blob.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name === "b.pdf") await new Promise((release) => Reflect.set(globalThis, "release", release));
      return read.call(this);
    };
  };
  await visit({ init }, async ({ page, add }) => {
    await add(await letters());
    await tile(page, "Page 1: page 1 of a.pdf").focus();
    await page.keyboard.press("Alt+ArrowRight");
    expect(await order(page)).toBe("a2 a1 a3");
    await page.evaluate(() => Reflect.get(globalThis, "release")());
    await tile(page, "Page 5: page 2 of b.pdf").waitFor();
    expect(await order(page)).toBe("a2 a1 a3 b1 b2");
    const back = page.getByRole("button", { name: "Undo" });
    await back.click();
    expect(await order(page)).toBe("a1 a2 a3 b1 b2");
    await back.click();
    expect(await order(page)).toBe("a1 a2 a3");
  });
}, 90_000);

test("what was downloaded is not called lost, until the pages change again", async () => {
  await visit({}, async ({ page, add }) => {
    await addLetters(page, add);
    await save(page);
    await download(page);
    // the toast, which a screen reader also hears
    await page.getByText("PDF downloaded").first().waitFor();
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
    await page.getByRole("link", { name: "Speed test" }).first().click();
    await page.waitForURL((url) => !url.pathname.endsWith("/pdf/"));
  });
}, 90_000);

test("a dropped file that is not a PDF is named, and the PDFs beside it are added", async () => {
  await visit({}, async ({ page, add }) => {
    await add([["a.pdf", await fixtures.words(["A1"])]]);
    await drawn(page, 1);
    const pdf = Buffer.from(await fixtures.words(["B1"])).toString("base64");
    await page.evaluate((pdf) => {
      const data = new DataTransfer();
      data.items.add(new File(["x"], "photo.jpg", { type: "image/jpeg" }));
      data.items.add(new File([Uint8Array.from(atob(pdf), (char) => char.charCodeAt(0))], "b.pdf", { type: "application/pdf" }));
      data.items.add(new File(["x"], "letter.docx"));
      document.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
    }, pdf);
    await page.getByText("photo.jpg is not a PDF file.").waitFor();
    await page.getByText("letter.docx is not a PDF file.").waitFor();
    await tile(page, "Page 2: page 1 of b.pdf").waitFor();
  });
}, 90_000);

test("a finger drags a page after a short rest and only chooses it with a tap", async () => {
  await visit({ viewport: { width: 390, height: 844 }, hasTouch: true }, async ({ page, add }) => {
    await addLetters(page, add);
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
    expect(await order(page)).toBe("a3 a1 a2 b1 b2");
  });
}, 90_000);

test("a form file comes first or not at all, and a protected or broken file is named while the others stay", async () => {
  await visit({}, async ({ page, add }) => {
    await add([
      ["plain.pdf", await fixtures.words(["PLAIN"])],
      ["secret.pdf", await fixtures.protectedByPassword()],
      ["cut.pdf", await fixtures.cutOff()],
      ["form.pdf", await fixtures.form("FIRST")],
      ["other.pdf", await fixtures.form("SECOND")],
    ]);
    await page.getByText("form.pdf has form fields", { exact: true }).waitFor();
    await page.getByText(/^secret\.pdf opens only with a password/).waitFor();
    await page.getByText(/^cut\.pdf is damaged or cut off/).waitFor();
    expect(await order(page)).toBe("plain1");
    await page.getByRole("button", { name: "Put it first" }).first().click();
    expect(await order(page)).toBe("form1 plain1");
    await page.getByText("other.pdf and form.pdf both have form fields, so they cannot be put into one PDF.").waitFor();
    // pages of the form file may move back; the saved PDF keeps its field
    await tile(page, "Page 1: page 1 of form.pdf").focus();
    await page.keyboard.press("Alt+ArrowRight");
    await save(page);
    const saved = await download(page);
    expect((await readBack(saved.bytes)).pages.map(({ text }) => text)).toEqual(["PLAIN", "FIRST"]);
    const fields = (await PDFDocument.load(saved.bytes)).getForm().getFields();
    expect(fields.map((field) => field.getName())).toEqual(["FIRST.name"]);
  });
}, 120_000);

test("of two form files only one can be used, and the page says so before the choice", async () => {
  await visit({}, async ({ page, add }) => {
    const only = page.getByText("Only one of these files can be used: form.pdf, other.pdf.");
    await add([
      ["plain.pdf", await fixtures.words(["PLAIN"])],
      ["form.pdf", await fixtures.form("FIRST")],
      ["other.pdf", await fixtures.form("SECOND")],
    ]);
    await page.getByText("other.pdf has form fields", { exact: true }).waitFor();
    expect(await only.count()).toBe(2);
    await page.getByRole("button", { name: "Leave it out" }).first().click();
    expect(await only.count()).toBe(0);
  });

  // the file in front was taken back while a form file waited: the next form file stands first, and no other can
  await visit({}, async ({ page, add }) => {
    await add([["plain.pdf", await fixtures.words(["PLAIN"])]]);
    await tiles(page).first().waitFor();
    await add([["form.pdf", await fixtures.form("FIRST")]]);
    await page.getByText("form.pdf has form fields", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Undo" }).click();
    await add([["other.pdf", await fixtures.form("SECOND")]]);
    await page.getByText("form.pdf and other.pdf both have form fields, so they cannot be put into one PDF.").waitFor();
    expect(await page.getByRole("button", { name: "Put it first" }).count()).toBe(0);
    expect(await order(page)).toBe("other1");
  });
}, 120_000);

test("what is not kept is said before saving, and a setting that spreads stands out", async () => {
  const lang = async (word: string, language: string) => {
    const doc = await PDFDocument.load(await fixtures.words([word]));
    doc.catalog.set(PDFName.of("Lang"), PDFString.of(language));
    doc.setTitle(word);
    return doc.save();
  };
  await visit({}, async ({ page, add }) => {
    await add([
      ["de.pdf", await lang("DE", "de")],
      ["en.pdf", await lang("EN", "en")],
    ]);
    await drawn(page, 2);
    const dialog = await save(page);
    await dialog.getByText("Look at this before you save").waitFor();
    await dialog.getByText(/A setting of de\.pdf now also applies to the pages of the other files: the language/).waitFor();
    await dialog.getByText(/The title, author, and other details of en\.pdf are not taken over/).waitFor();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "hidden" });
    expect(await order(page)).toBe("de1 en1");
  });
}, 90_000);

test("a scanned JBIG2 page is drawn, which needs WebAssembly in the worker", async () => {
  await visit({}, async ({ page, add }) => {
    await add([["scan.pdf", await fixtures.scanned()]]);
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
  await visit({}, async ({ page, add }) => {
    await add([["embedded.pdf", await fixtures.embedded(ttf)]]);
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
  await visit({ init }, async ({ page, add }) => {
    await addLetters(page, add);
    await page.getByText("No preview").first().waitFor();
    expect(await page.locator(".pdf-grid img").count()).toBe(0);
    await tile(page, "Page 1: page 1 of a.pdf").click();
    await save(page);
  });
}, 90_000);

test("cancel ends a function that hangs, the open files stay, and a new worker does the next one", async () => {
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
  await visit({ init: hang }, async ({ page, add }) => {
    await add([["a.pdf", await fixtures.words(["A1"])]]);
    await drawn(page, 1);
    await add([["b.pdf", await fixtures.words(["B1"])]]);
    await page.getByRole("button", { name: "Cancel" }).click();
    expect(await page.evaluate(() => Reflect.get(globalThis, "ended"))).toBe(1);
    expect(await order(page)).toBe("a1");
    await add([["c.pdf", await fixtures.words(["C1"])]]);
    await drawn(page, 2);
    expect(await order(page)).toBe("a1 c1");
  });
}, 90_000);

test("a file made to cause harm leaves the page reacting and is cancelled at once", async () => {
  await visit({}, async ({ page, add }) => {
    await add([["a.pdf", await fixtures.words(["A1"])]]);
    await drawn(page, 1);
    const bytes = fixtures.harmful();
    await add([["harm.pdf", bytes]]);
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
  await visit({ init: counted }, async ({ page, add }) => {
    await add([["plain.pdf", await fixtures.words(["PLAIN"])]]);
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
    await add([["drawing.pdf", bytes]]);
    const drawing = tile(page, "Page 2: page 1 of drawing.pdf");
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
    // a drawing that was given up leaves only the other file open
    if ((await drawing.locator("img").count()) === 0) await comesTo(page, { documents: 1 });
    await add([["after.pdf", await fixtures.words(["AFTER"])]]);
    await tile(page, "Page 3: page 1 of after.pdf").locator("img").waitFor({ timeout: 30_000 });
  });
}, 180_000);

test("200 pages with pictures on a phone: only the pages near the view are drawn and kept", async () => {
  const bytes = await fixtures.pictures(200);
  await visit({ viewport: { width: 390, height: 844 }, hasTouch: true }, async ({ page, add }) => {
    const chosen = performance.now();
    await add([["long.pdf", bytes]]);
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
    console.log(
      `${browserName} 200 pages, ${Math.round(bytes.length / 1e6)} MB, 390 px: first picture ${Math.round(first)} ms, scrolls ${times.join(", ")} ms, ` +
        `tiles ${start.tiles} then at most ${Math.max(...sizes.map((size) => size.tiles))}, page heap MB ${start.heap}, ${sizes.map((size) => size.heap).join(", ")}`,
    );
  });
}, 180_000);

test("of 120 files of one page only a few are open at a time, also after scrolling through all of them", async () => {
  const chosen: [string, Uint8Array][] = [];
  for (let number = 1; number <= 120; number++) chosen.push([`scan${number}.pdf`, await fixtures.words([`S${number}`])]);
  await visit({ viewport: { width: 390, height: 844 }, hasTouch: true, init: counted }, async ({ page, add }) => {
    await add(chosen);
    await tile(page, "Page 1: page 1 of scan1.pdf").locator("img").waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Cancel" }).waitFor({ state: "hidden", timeout: 120_000 });
    const most = { workers: 0, documents: 0, pictures: 0 };
    for (let step = 0; step <= 20; step++) {
      await scrolledTo(page, step / 20);
      const now = await resources(page);
      for (const key of ["workers", "documents", "pictures"] as const) most[key] = Math.max(most[key], now[key]);
    }
    await tile(page, "Page 120: page 1 of scan120.pdf").locator("img").waitFor();
    console.log(`${browserName}: 120 files of one page, at most ${JSON.stringify(most)}`);
    expect(most.workers).toBeLessThanOrEqual(MOST_WORKERS);
    expect(most.documents).toBeLessThanOrEqual(3);
    // 60 kept besides the pages in view and around them, of which there are at most 34
    expect(most.pictures).toBeLessThanOrEqual(94);
    await page.getByRole("button", { name: "Start over" }).click();
    await page.getByRole("alertdialog", { name: "Start over" }).getByRole("button", { name: "Start over" }).click();
    await comesTo(page, { documents: 0, pictures: 0, workers: 1 });
  });
}, 300_000);

test("a file that is taken back, cancelled or cannot be drawn leaves nothing open", async () => {
  // the reading of the third file never answers
  const init = () => {
    let asked = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, options?: unknown) {
      if (typeof message === "object" && message !== null && Reflect.get(message, "type") === "inspect" && ++asked === 3) return;
      Reflect.apply(post, this, [message, options]);
    };
  };
  await visit({ init: counted }, async ({ page, add }) => {
    await page.evaluate(init);
    await add(await letters());
    await tile(page, "Page 5: page 2 of b.pdf").locator("img").waitFor();
    await comesTo(page, { documents: 2, pictures: 5 });
    await add([["c.pdf", await fixtures.words(["C1"])]]);
    await page.getByRole("button", { name: "Cancel" }).click();
    // the worker that hung is ended; the pairs of the two files stay
    await comesTo(page, { documents: 2, workers: 4 });
    const back = page.getByRole("button", { name: "Undo" }).last();
    await back.click();
    await comesTo(page, { documents: 1, pictures: 3 });
    await back.click();
    await comesTo(page, { documents: 0, pictures: 0, workers: 0 });
    await page.evaluate(() => Reflect.set(globalThis, "breakNext", true));
    await add([["d.pdf", await fixtures.words(["D1"])]]);
    await tile(page, "Page 1: page 1 of d.pdf").getByText("No preview").waitFor({ timeout: 30_000 });
    await comesTo(page, { documents: 0, pictures: 0, workers: 1 });
  });
}, 120_000);

/** Every place where `part` of a file name is written shows it whole: inside the screen, nothing hidden by its box. */
const namesWhole = async (page: Page, part: string, where: string) => {
  const cut = await page.evaluate((part) => {
    const found: string[] = [];
    let written = 0;
    for (const element of document.querySelectorAll<HTMLElement>("body *")) {
      if (!element.checkVisibility() || element.closest("script, style")) continue;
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

test("long names without a space stand whole on a phone, in every notice, in the list and in the save dialog", async () => {
  const long = (start: string, length: number) => `${start}_${"Rechnung_2026_12_24_Nr_004711_".repeat(5)}`.slice(0, length - 4) + ".pdf";
  for (const length of [60, 145]) {
    await visit({ viewport: { width: 390, height: 844 }, hasTouch: true }, async ({ page, add }) => {
      const [plain, broken, form, other] = ["Brief", "Kaputt", "Formular", "Zweites"].map((start) => long(start, length));
      await add([
        [plain!, await fixtures.words(["PLAIN"])],
        [broken!, new TextEncoder().encode("not a PDF")],
        [form!, await fixtures.form("F1")],
        [other!, await fixtures.form("F2")],
      ]);
      await page.getByText("has form fields").first().waitFor();
      await page.getByText("is damaged").waitFor();
      await settled(page);
      await namesWhole(page, "Kaputt_", `${length}: refused`);
      await namesWhole(page, "Formular_", `${length}: waiting form file`);
      await page.getByRole("button", { name: "Put it first" }).first().click();
      await page.getByText("cannot be put into one PDF").waitFor();
      await settled(page);
      await namesWhole(page, "Zweites_", `${length}: two forms`);
      await namesWhole(page, "Brief_", `${length}: list of files`);
      const dialog = await save(page);
      await settled(page);
      await namesWhole(page, "Formular_", `${length}: save dialog`);
      expect(await dialog.getByRole("textbox", { name: "Name of the new PDF" }).inputValue()).toContain("-combined.pdf");
      expect((await measureV2Layout(page)).problems, `${length}`).toEqual([]);
    });
  }
}, 180_000);

test("nothing is cut off and the grid starts and ends where the other parts do", async () => {
  for (const width of [1440, 390])
    for (const colorScheme of ["light", "dark"] as const)
      await visit({ viewport: { width, height: 900 }, colorScheme, hasTouch: width === 390 }, async ({ page, add }) => {
        await addLetters(page, add);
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
          await add([["form.pdf", await fixtures.form("first")]]);
          await page.getByRole("button", { name: "Put it first" }).first().waitFor();
          await settled(page);
          await fingerSized(page, `${where} form file`);
          await save(page);
          await settled(page);
          await fingerSized(page, `${where} save dialog`);
        }
        expect(edges.cut, where).toBe(0);
      });
}, 180_000);
