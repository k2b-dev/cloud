import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describeV2Page, measureV2Layout, visibleCount } from "@k2b/ui/v2/testing";
import type { BrowserContextOptions, Download, Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled, waitInPage } from "../../../../../packages/ui/test/browser";
import { staticFile } from "../../../scripts/static-files";

// The built folder behind a plain static server, with every other origin blocked: the decoder has to run here too.
const heic = new Uint8Array(await Bun.file(new URL("../../image-intake/fixtures/sample-48x32.heic", import.meta.url)).arrayBuffer());
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQaPgPAAIzAZDtHsO2AAAAAElFTkSuQmCC", "base64");

let site: string;
let server: ReturnType<typeof Bun.serve>;
let origin: string;
let files: string;
let browser: Awaited<ReturnType<typeof launchBrowser>>;

beforeAll(async () => {
  site = await mkdtemp(join(tmpdir(), "tools-converter-site-"));
  files = await mkdtemp(join(tmpdir(), "tools-converter-files-"));
  const build = Bun.spawn([process.execPath, resolve(import.meta.dir, "../../../scripts/build.ts"), "--outdir", site], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  const [code, error] = await Promise.all([build.exited, new Response(build.stderr).text()]);
  if (code !== 0) throw new Error(error);
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => staticFile(site, request) });
  origin = `http://localhost:${server.port}`;
  browser = await launchBrowser();
}, 90_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
  await rm(site, { recursive: true, force: true });
  await rm(files, { recursive: true, force: true });
});

type Visit = {
  page: Page;
  /** The files of the site the page asked for, by their address. */
  loaded: string[];
  add: (chosen: { name: string; mimeType: string; buffer: Buffer }[] | string[]) => Promise<void>;
  /** The addresses of the loaded files that hold the decoder. */
  decoders: () => Promise<string[]>;
};

const visit = async (
  options: BrowserContextOptions & { locale?: "de" | "en"; init?: () => void },
  run: (visit: Visit) => Promise<void>,
) => {
  const { locale = "en", init, ...settings } = options;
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
    // only addresses of other servers are intercepted: WebKit would also hand over `blob:` addresses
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
    await page.goto(`${origin}/${locale}/image-converter/`);
    await waitInPage(page, "the page came alive", () => {
      const island = document.querySelector("solid-island");
      return Reflect.get(globalThis, Symbol.for("@k2b/ssr/islands"))?.mounted.has(island) === true;
    });
    const add: Visit["add"] = async (chosen) => {
      const chooser = page.waitForEvent("filechooser");
      await page
        .getByRole("button", { name: locale === "de" ? "Bilder hinzufügen" : "Add images" })
        .first()
        .click();
      await (await chooser).setFiles(chosen);
    };
    const decoders = async () => {
      const found: string[] = [];
      for (const path of loaded.filter((path) => path.endsWith(".js")))
        if ((await Bun.file(join(site, path)).text()).includes("wasmBinary")) found.push(path);
      return found;
    };
    await run({ page, loaded, add, decoders });
    expect(foreign).toEqual([]);
    expect(violations).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const rows = (page: Page) => page.locator('[data-k2-part="VirtualList"] [data-k2-part="Row"]');
const rowOf = (page: Page, name: string) => rows(page).filter({ hasText: name });
const exportButton = (page: Page, name: string | RegExp) => page.getByRole("button", { name }).last();
const downloaded = async (page: Page, click: () => Promise<void>) => {
  const download = page.waitForEvent("download");
  await click();
  const file: Download = await download;
  // `saveAs` also reaches a browser that runs elsewhere, as WebKit does in CI
  const path = join(files, `download-${crypto.randomUUID()}`);
  await file.saveAs(path);
  return { name: file.suggestedFilename(), bytes: await Bun.file(path).bytes() };
};
/** The names in a ZIP, from its central directory. */
const zipNames = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const names: string[] = [];
  for (let at = 0; at + 46 <= bytes.length; at += 1)
    if (view.getUint32(at, true) === 0x02014b50)
      names.push(new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + view.getUint16(at + 28, true))));
  return names;
};
/** The width and height a JPEG says it has. */
const jpegSize = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 2; at + 9 < bytes.length; at += 2 + view.getUint16(at + 2))
    if (view.getUint8(at + 1) >= 0xc0 && view.getUint8(at + 1) <= 0xc2) return [view.getUint16(at + 7), view.getUint16(at + 5)];
  return undefined;
};
const drawnPng = async (page: Page, width: number, height: number) => {
  const url = await page.evaluate(
    ([width, height]) => {
      const canvas = Object.assign(document.createElement("canvas"), { width, height });
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#0e7490";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = "#f59e0b";
      context.fillRect(0, 0, canvas.width / 2, canvas.height / 2);
      return canvas.toDataURL("image/png");
    },
    [width, height],
  );
  return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
};

test("a HEIC photo is converted with a decoder that loads only for it", async () => {
  await visit({}, async ({ page, add, decoders }) => {
    await add([{ name: "logo.png", mimeType: "image/png", buffer: png }]);
    await rowOf(page, "logo.png").filter({ hasText: "1 × 1" }).waitFor();
    expect(await decoders()).toEqual([]);
    await add([{ name: "photo.heic", mimeType: "image/heic", buffer: Buffer.from(heic) }]);
    await rowOf(page, "photo.heic").filter({ hasText: "48 × 32" }).waitFor({ timeout: 30_000 });
    const found = await decoders();
    // Safari reads HEIC itself on Apple's systems; the engine in these tests may or may not
    if (browserName === "chromium") expect(found).toHaveLength(1);
    console.log(`${browserName} loaded for the HEIC photo: ${found.join(", ") || "no decoder"}`);
    await page.getByRole("radio", { name: "JPEG" }).check();
    await page.getByRole("button", { name: "Actions for logo.png" }).click();
    await page.getByRole("menuitem", { name: "Remove logo.png" }).click();
    const one = await downloaded(page, () => exportButton(page, "Export 1 image").click());
    expect(one.name).toBe("photo.jpg");
    expect(jpegSize(one.bytes)).toEqual([48, 32]);
  });
}, 90_000);

test("a broken and a too large file say so at their rows, and the good one still finishes", async () => {
  const large = join(files, "huge.heic");
  await Bun.write(large, heic);
  await truncate(large, 64 * 1024 * 1024 + 1);
  const broken = join(files, "broken.heic");
  await Bun.write(broken, heic.subarray(0, 64));
  const good = join(files, "good.heic");
  await Bun.write(good, heic);
  await visit({}, async ({ page, add }) => {
    await add([broken, large, good]);
    await rowOf(page, "good.heic").filter({ hasText: "48 × 32" }).waitFor({ timeout: 30_000 });
    await rowOf(page, "broken.heic").filter({ hasText: "This image could not be read." }).waitFor();
    await rowOf(page, "huge.heic").filter({ hasText: "This photo is too large to convert here." }).waitFor();
    await page.getByRole("button", { name: "Export 1 image" }).last().waitFor();
  });
}, 90_000);

test("mixed intake keeps every outcome in the order of the files without moving the first row", async () => {
  // holds what goes to the decoder until the loading rows are measured
  const hold = () => {
    const Native = Worker;
    const pending: (() => void)[] = [];
    let released = false;
    globalThis.Worker = class extends Native {
      override postMessage(message: unknown, transfer: Transferable[] | StructuredSerializeOptions = {}): void {
        const send = () => (Array.isArray(transfer) ? super.postMessage(message, transfer) : super.postMessage(message, transfer));
        if (released) send();
        else pending.push(send);
      }
    };
    Reflect.set(globalThis, "releaseDecodes", () => {
      released = true;
      for (const send of pending.splice(0)) send();
    });
  };
  await visit({ init: hold }, async ({ page, add }) => {
    await add([
      { name: "first.heic", mimeType: "image/heic", buffer: Buffer.from(heic) },
      { name: "second.png", mimeType: "image/png", buffer: png },
      { name: "broken.heic", mimeType: "image/heic", buffer: Buffer.from(heic.subarray(0, 64)) },
    ]);
    await waitInPage(page, "the rows", () => document.querySelectorAll('[data-k2-part="VirtualList"] [data-k2-part="Row"]').length >= 2);
    const firstRow = () =>
      page.evaluate(() => {
        const box = document.querySelector('[data-k2-part="VirtualList"] [data-k2-part="Row"]')?.getBoundingClientRect();
        return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
      });
    const before = await firstRow();
    expect(before?.height ?? 0).toBeGreaterThan(0);
    await page.evaluate(() => Reflect.get(globalThis, "releaseDecodes")());
    await rowOf(page, "broken.heic").filter({ hasText: "could not be read" }).waitFor({ timeout: 30_000 });
    const texts = await rows(page).allTextContents();
    expect(texts).toHaveLength(3);
    expect(texts[0]).toContain("first.heic");
    expect(texts[1]).toContain("second.png");
    expect(texts[2]).toContain("Export it again from the source app");
    expect(await rowOf(page, "broken.heic").getByRole("button", { name: "Remove broken.heic" }).count()).toBe(1);
    expect(await firstRow()).toEqual(before);
  });
}, 90_000);

test("a file that cannot be added keeps its reason and its removal, from a phone up", async () => {
  for (const locale of ["en", "de"] as const)
    for (const width of [320, 390, 1440])
      await visit({ locale, viewport: { width, height: 900 } }, async ({ page }) => {
        const chooser = page.waitForEvent("filechooser");
        await page
          .getByRole("button", { name: locale === "de" ? "Bilder hinzufügen" : "Add images" })
          .first()
          .click();
        await (await chooser).setFiles([
          { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("text") },
          { name: "broken.png", mimeType: "image/png", buffer: Buffer.from("text") },
        ]);
        await waitInPage(
          page,
          "both failed",
          () => document.querySelectorAll('[data-k2-part="VirtualList"] button .ti-trash').length === 2,
        );
        // the whole reason and the way out stand in the row: nothing is cut, and the button lies beside the words
        const found = await page.evaluate(() =>
          Array.from(document.querySelectorAll('[data-k2-part="VirtualList"] [data-k2-part="Row"]'), (row) => {
            const button = row.querySelector("button")!.getBoundingClientRect();
            const box = row.getBoundingClientRect();
            const words = Array.from(row.querySelectorAll<HTMLElement>('[data-k2-part="Text"]'), (word) => ({
              word,
              text: word.getBoundingClientRect(),
            }));
            return {
              cut: words.some(
                ({ word, text }) =>
                  word.scrollWidth > word.clientWidth || word.scrollHeight > word.clientHeight || text.bottom > box.bottom,
              ),
              covered: words.some(({ text }) => button.left < text.right && button.top < text.bottom && button.bottom > text.top),
            };
          }),
        );
        expect(found, `${locale} ${width}`).toEqual([
          { cut: false, covered: false },
          { cut: false, covered: false },
        ]);
        // the line under a failed row stands below its words and does not cross the row
        expect(await rowOf(page, "notes.txt").evaluate((row) => getComputedStyle(row, "::after").gridRowStart)).toBe("4");
        // each row ends before the next one starts
        const [first, second] = await rows(page).evaluateAll((elements) =>
          elements.map((element) => element.getBoundingClientRect()).map(({ top, bottom }) => ({ top, bottom })),
        );
        expect(second!.top).toBeGreaterThanOrEqual(first!.bottom - 1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      });
}, 90_000);

test("a failed row is spaced like a good one, and a transparent picture shows no symbol through it", async () => {
  for (const width of [390, 1440])
    await visit({ viewport: { width, height: 900 } }, async ({ page, add }) => {
      // one transparent pixel
      const clear = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==";
      await add([
        { name: "clear.png", mimeType: "image/png", buffer: Buffer.from(clear, "base64") },
        { name: "broken.png", mimeType: "image/png", buffer: Buffer.from("text") },
        { name: "last.png", mimeType: "image/png", buffer: Buffer.from(clear, "base64") },
      ]);
      await waitInPage(
        page,
        "one picture shown and one failed",
        () =>
          document.querySelector('[data-k2-part="VirtualList"] .k2-mk[data-image="shown"]') !== null &&
          document.querySelector('[data-k2-part="VirtualList"] button .ti-trash') !== null,
      );
      await settled(page);
      const places = (name: string) =>
        rowOf(page, name).evaluate((row) => {
          const top = row.getBoundingClientRect().top;
          return [".k2-mk", ".k2-row-title", "button"].map((part) => row.querySelector(part)!.getBoundingClientRect().top - top);
        });
      const [good, failed, last] = [await places("clear.png"), await places("broken.png"), await places("last.png")];
      // Symbol and name within the half pixel by which a row of set height centres its lines. A button on its own is
      // centred, one beside words stands on their baseline, and WebKit rounds that to the next pixel.
      for (const row of [failed, last])
        for (const [index, place] of good.entries())
          expect(Math.abs(row[index]! - place), `${width}: ${row} ${good}`).toBeLessThanOrEqual(index === 2 ? 1 : 0.5);
      const symbol = rowOf(page, "clear.png").locator(".k2-mk > .k2-icon");
      expect(await symbol.evaluate((icon) => getComputedStyle(icon).visibility)).toBe("hidden");
    });
}, 90_000);

test("several pictures go into one ZIP with unique names, turned and resized as set", async () => {
  await visit({}, async ({ page, add }) => {
    const wide = await drawnPng(page, 400, 200);
    await add([
      { name: "plan.png", mimeType: "image/png", buffer: wide },
      { name: "plan.gif", mimeType: "image/png", buffer: wide },
    ]);
    await rowOf(page, "plan.gif").filter({ hasText: "400 × 200" }).waitFor();
    await page.getByRole("button", { name: "Actions for plan.png" }).click();
    await page.getByRole("menuitem", { name: "Rotate plan.png clockwise" }).click();
    await rowOf(page, "plan.png").filter({ hasText: "200 × 400" }).waitFor();
    await page.getByRole("radio", { name: "JPEG" }).check();
    await page.getByRole("spinbutton", { name: /Width at most/ }).fill("100");
    await rowOf(page, "plan.png").filter({ hasText: "JPEG · 100 × 200" }).waitFor();
    const zip = await downloaded(page, () => exportButton(page, "Export 2 images").click());
    expect(zip.name).toBe("converted-images.zip");
    expect(zipNames(zip.bytes)).toEqual(["plan.jpg", "plan-2.jpg"]);
    // one selected picture alone comes as a file under its own name, in the size of its row
    await page.getByRole("button", { name: "Actions for plan.png" }).click();
    await page.getByRole("menuitem", { name: "Select plan.png" }).click();
    const one = await downloaded(page, () => exportButton(page, "Export 1 selected").click());
    expect(one.name).toBe("plan.jpg");
    expect(jpegSize(one.bytes)).toEqual([100, 200]);
  });
}, 90_000);

test("a picture the format cannot hold is named, and the others are exported", async () => {
  await visit({}, async ({ page, add }) => {
    // WebP ends at 16383 pixels a side
    await add([
      { name: "panorama.png", mimeType: "image/png", buffer: await drawnPng(page, 17_000, 8) },
      { name: "logo.png", mimeType: "image/png", buffer: png },
    ]);
    await rowOf(page, "logo.png").filter({ hasText: "1 × 1" }).waitFor();
    const one = await downloaded(page, () => exportButton(page, "Export 2 images").click());
    expect(one.name).toBe("logo.webp");
    await page.locator('[data-k2-part="Pane"]').getByText("Not converted: panorama.png.").waitFor();
    // the progress of the finished export is gone
    await page.getByRole("progressbar").waitFor({ state: "detached" });
  });
}, 90_000);

/** The notice of the last export lies on the screen, on top of everything, and has the focus. */
const noticeOnScreen = async (page: Page, words: string) => {
  const notice = page.locator('[data-k2-part="Notice"]').filter({ hasText: words });
  await notice.waitFor();
  await waitInPage(page, "the notice has the focus", () => document.activeElement?.getAttribute("data-k2-part") === "Notice");
  await settled(page);
  const seen = await notice.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const covered = [box.top + 2, box.top + box.height / 2, box.bottom - 2].some(
      (y) => !element.contains(document.elementFromPoint(box.left + box.width / 2, y)),
    );
    return { inside: box.top >= 0 && box.bottom <= innerHeight, covered };
  });
  expect(seen).toEqual({ inside: true, covered: false });
};

for (const width of [390, 1440])
  test(`${width}: whoever presses Export sees what was left out, without scrolling`, async () => {
    // how many pictures, and how many of them the format cannot hold
    for (const [count, wide] of [
      [14, 1],
      [14, 14],
      [1, 1],
      [40, 40],
    ] as const)
      await visit({ viewport: { width, height: width === 390 ? 844 : 900 } }, async ({ page, add }) => {
        const panorama = await drawnPng(page, 17_000, 8);
        await add(
          Array.from({ length: count }, (_, index) => ({
            name: `picture-${index + 1}.png`,
            mimeType: "image/png",
            buffer: index < wide ? panorama : png,
          })),
        );
        const button = exportButton(page, count === 1 ? "Export 1 image" : `Export ${count} images`);
        const all = count === 1 ? "1 image ·" : `${count} images ·`;
        await page.getByText(all).first().waitFor();
        if (wide < count) await downloaded(page, () => button.click());
        else await button.click();
        await noticeOnScreen(page, "Not converted: picture-1.png");
        if (wide > 8) await noticeOnScreen(page, `${wide - 8} more`);
        if (process.env.SHOTS) await page.screenshot({ path: `tmp-out/left-out-${width}-${count}-${wide}.png` });
        // each one says it at its row too, and no other does
        // the list draws the rows near the screen, so go back up to them
        await page.evaluate(() => {
          for (const element of document.querySelectorAll("*")) element.scrollTop = 0;
        });
        await rowOf(page, "picture-1.png").first().getByText("Not converted").waitFor();
        if (wide < count) expect(await rowOf(page, "picture-2.png").getByText("Not converted").count()).toBe(0);
      });
  }, 150_000);

for (const width of [390, 1440])
  test(`${width}: a ZIP that cannot be made says so on the screen`, async () => {
    await visit({ viewport: { width, height: width === 390 ? 844 : 900 } }, async ({ page, add }) => {
      await add(Array.from({ length: 14 }, (_, index) => ({ name: `picture-${index + 1}.png`, mimeType: "image/png", buffer: png })));
      await waitInPage(page, "all pictures are ready", () => document.body.textContent?.includes("14 images ·") === true);
      // as when the memory does not hold the archive
      await page.evaluate(() => {
        Blob.prototype.arrayBuffer = () => Promise.reject(new RangeError("Array buffer allocation failed"));
        Blob.prototype.stream = () => {
          throw new RangeError("Array buffer allocation failed");
        };
      });
      await exportButton(page, "Export 14 images").click();
      await noticeOnScreen(page, "The ZIP file could not be made.");
    });
  }, 90_000);

test("a browser that cannot write WebP gets JPEG and PNG, and says why", async () => {
  const withoutWebp = () => {
    const toDataURL = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (type, quality) {
      return toDataURL.call(this, type === "image/webp" ? "image/png" : type, quality);
    };
  };
  await visit({ init: withoutWebp }, async ({ page, add }) => {
    await add([{ name: "logo.png", mimeType: "image/png", buffer: png }]);
    await page.getByText("This browser cannot save WebP.").waitFor();
    expect(await page.getByRole("radio", { name: "WebP" }).count()).toBe(0);
    expect(await page.getByRole("radio", { name: "JPEG" }).isChecked()).toBe(true);
    const one = await downloaded(page, () => exportButton(page, "Export 1 image").click());
    expect(one.name).toBe("logo.jpg");
    expect([...one.bytes.subarray(0, 2)]).toEqual([0xff, 0xd8]);
  });
}, 90_000);

test("a setting that is not valid says what is wrong at its field and holds the export", async () => {
  await visit({}, async ({ page, add }) => {
    await add([{ name: "logo.png", mimeType: "image/png", buffer: png }]);
    const width = page.getByRole("spinbutton", { name: /Width at most/ });
    await width.fill("0");
    await page.getByText("Enter a whole number from 1, or leave it empty.").waitFor();
    expect(await exportButton(page, "Export 1 image").isDisabled()).toBe(true);
    await width.fill("");
    expect(await exportButton(page, "Export 1 image").isDisabled()).toBe(false);
  });
}, 90_000);

test("with pictures in it, the page has no layout problem and its fields start and end on the same edges", async () => {
  for (const width of [1440, 1024, 390])
    for (const locale of ["de", "en"] as const)
      await visit({ locale, viewport: { width, height: 900 }, colorScheme: "light" }, async ({ page, add }) => {
        await add([
          { name: "Gartenfest im Sommer mit einem sehr langen Dateinamen.png", mimeType: "image/png", buffer: png },
          { name: "broken.png", mimeType: "image/png", buffer: Buffer.from("text") },
        ]);
        await rows(page).filter({ hasText: "1 × 1" }).waitFor();
        await page.getByRole("radio", { name: "JPEG" }).check();
        // the floating action of the phone may lie over a field while the page is scrolled, never at its end
        await page.evaluate(() => {
          for (const element of document.querySelectorAll("*")) element.scrollTop = element.scrollHeight;
        });
        await settled(page);
        const outline = await describeV2Page(page);
        expect(outline.includes("Problems") ? outline : "", `${locale} ${width}`).toBe("");
        expect((await measureV2Layout(page)).problems, `${locale} ${width}`).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        const edges = await page.evaluate(() => {
          const panel = document.querySelector('input[type="radio"]')!.closest('[data-k2-part="Pane"]')!;
          const bounds = panel.getBoundingClientRect();
          const controls = '[data-k2-part="Choice"], [data-k2-part="Slider"], [data-k2-part="ColorInput"], [data-k2-part="Input"]';
          return Array.from(panel.querySelectorAll(controls))
            .filter((control) => !control.parentElement?.closest(controls))
            .map((control) => {
              const box = control.getBoundingClientRect();
              return { left: Math.round(box.left - bounds.left), right: Math.round(bounds.right - box.right) };
            });
        });
        // format, quality, background and the two limits, which share a row where there is room
        expect(edges.length).toBe(5);
        const left = Math.min(...edges.map((edge) => edge.left));
        const right = Math.min(...edges.map((edge) => edge.right));
        expect(left).toBe(right);
        for (const edge of edges)
          expect(edge.left === left || edge.right === right, `${locale} ${width} ${JSON.stringify(edges)}`).toBe(true);
        for (const edge of edges.slice(0, 3)) expect(edge, `${locale} ${width} ${JSON.stringify(edges)}`).toEqual({ left, right });
        // the head has one menu of more actions, not two that look alike
        if (width === 390) expect(await visibleCount(page.locator('[data-k2-part="Bar"] button:has(.ti-dots)'))).toBeLessThan(2);
      });
}, 120_000);

for (const width of [1440, 390])
  test(`${width}: a batch of 300 images keeps a window of rows and remembers each edit beyond the window`, async () => {
    await visit({ viewport: { width, height: 900 } }, async ({ page }) => {
      page.setDefaultTimeout(30_000);
      await page.evaluate(async (base64) => {
        const bytes = Uint8Array.from(atob(base64), (value) => value.charCodeAt(0));
        const transfer = new DataTransfer();
        for (let index = 1; index <= 300; index += 1)
          transfer.items.add(new File([bytes], `IMG_${String(index).padStart(4, "0")}.png`, { type: "image/png" }));
        document.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
      }, png.toString("base64"));
      const list = page.getByRole("list", { name: "Images to convert" });
      await waitInPage(page, "all images are ready", () => document.body.textContent?.includes("300 images") === true, undefined, {
        timeout: 60_000,
      });
      const first = list.getByText("IMG_0001.png", { exact: true });
      const last = list.getByText("IMG_0300.png", { exact: true });
      const mounted = () => list.evaluate((element) => element.querySelectorAll('[data-k2-part="Row"]').length);
      const scrollToRow = async (end: boolean) => {
        // VirtualList retains the focused row. Move to the batch control before testing removal from the DOM.
        await page.getByRole("checkbox", { name: "Select all", exact: true }).focus();
        await settled(page);
        await list.evaluate((element, atEnd) => {
          let pane = element.parentElement;
          while (pane && !/(auto|scroll)/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
          if (!pane) throw new Error("Missing image batch scroll container");
          pane.scrollTop = atEnd
            ? Math.max(0, element.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom + pane.scrollTop)
            : 0;
        }, end);
        await (end ? last : first).waitFor();
        await (end ? first : last).waitFor({ state: "detached" });
        expect(await mounted()).toBeLessThan(50);
      };
      await first.waitFor();
      expect(await mounted()).toBeLessThan(50);
      await list.getByRole("button", { name: "Actions for IMG_0001.png" }).click();
      await page.getByRole("menuitem", { name: "Rotate IMG_0001.png clockwise" }).click();
      await list.getByText(/90°/).waitFor();
      await scrollToRow(true);
      await list.getByRole("button", { name: "Actions for IMG_0300.png" }).click();
      await page.getByRole("menuitem", { name: "Select IMG_0300.png" }).click();
      await page.getByRole("button", { name: "Export 1 selected" }).first().waitFor();
      await scrollToRow(false);
      await list.getByText(/90°/).waitFor();
      await scrollToRow(true);
      expect(await list.getByRole("listitem").filter({ hasText: "IMG_0300.png" }).getByRole("checkbox").isChecked()).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
  }, 120_000);
