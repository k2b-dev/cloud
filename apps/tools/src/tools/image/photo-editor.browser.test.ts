import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { BrowserContextOptions, Download, Page } from "playwright";
import { jpegWithExif, photo } from "../../../../../packages/luma/test/files";
import { browserName, launchBrowser, pageErrors, settled, waitInPage } from "../../../../../packages/ui/test/browser";
import { staticFile } from "../../../scripts/static-files";

// The built folder behind a plain static server, with every other origin blocked, as a person gets it.
const heic = Buffer.from(await Bun.file(new URL("../../image-intake/fixtures/sample-48x32.heic", import.meta.url)).arrayBuffer());
const sideways = Buffer.from(jpegWithExif(photo, 6));
const svg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="60" height="80" fill="#0e7490"/></svg>',
);
const text = Buffer.from("not a picture at all");
const searchKeys = browserName === "webkit" ? "Meta+k" : "Control+k";

let site: string;
let files: string;
let server: ReturnType<typeof Bun.serve>;
let origin: string;
let browser: Awaited<ReturnType<typeof launchBrowser>>;
/** Where to keep pictures of the page for the eye; none without it. */
const shots = process.env.TOOLS_PHOTO_SHOTS;

beforeAll(async () => {
  site = await mkdtemp(join(tmpdir(), "tools-photo-site-"));
  files = await mkdtemp(join(tmpdir(), "tools-photo-files-"));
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

type Visit = { page: Page; loaded: string[] };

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
    // Without it, a save is a download, which the tests read.
    await page.addInitScript(() => Reflect.deleteProperty(window, "showSaveFilePicker"));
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
      if (url.protocol !== "blob:" && url.protocol !== "data:") loaded.push(url.pathname);
    });
    await page.goto(`${origin}/${locale}/image/`);
    await alive(page);
    await run({ page, loaded });
    expect(foreign).toEqual([]);
    expect(violations).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const alive = (page: Page) =>
  waitInPage(page, "the page came alive", () => {
    const island = document.querySelector("solid-island");
    return Reflect.get(globalThis, Symbol.for("@k2b/ssr/islands"))?.mounted.has(island) === true;
  });

type Chosen = { name: string; mimeType: string; buffer: Buffer };
const jpeg: Chosen = { name: "harbour.jpg", mimeType: "image/jpeg", buffer: sideways };

/** A whole and valid PNG of 600 million pixels, one bit each, which no browser here draws. */
const hugePng = () => {
  const chunk = (name: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const [width, height] = [30_000, 20_000];
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([1, 0, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc((width / 8 + 1) * height))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

/** A transparent PNG with a filled corner, or a wide one, drawn by the browser itself. */
const drawnPng = async (page: Page, width: number, height: number) => {
  const url = await page.evaluate(
    ([width, height]) => {
      const canvas = Object.assign(document.createElement("canvas"), { width, height });
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#0e7490";
      context.fillRect(0, 0, width! / 2, height! / 2);
      context.fillStyle = "rgb(245 158 11 / 0.5)";
      context.fillRect(width! / 4, height! / 4, width! / 2, height! / 2);
      return canvas.toDataURL("image/png");
    },
    [width, height],
  );
  return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
};

/** Opens a file with the button of the page, which stands in the empty place or in the head. */
const choose = async (page: Page, file: Chosen) => {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: /^(Open photo|Foto öffnen)$/ }).click();
  await (await chooser).setFiles([file]);
};
const shown = (page: Page, name: string) => page.locator(".luma-name").filter({ hasText: name }).waitFor({ timeout: 30_000 });
const open = async (page: Page, file: Chosen) => {
  await choose(page, file);
  await shown(page, file.name);
  await page.locator(".luma-picture canvas").first().waitFor();
  await settled(page);
};
const editor = (page: Page) => page.locator(".luma-editor");
/** Turns the photo by a quarter, with the keys of the editor. */
const turn = async (page: Page) => {
  await editor(page).focus();
  await page.keyboard.press("1");
  await page.keyboard.press("r");
  await page.keyboard.press("2");
  await page.locator(".luma-dot").waitFor();
};
/** The area with the format, the size, the name and the button that exports, which has the same word. */
const exporting = (page: Page) => page.locator(".luma-tabs").getByRole("button", { name: "Export", exact: true }).click();
const exportButton = (page: Page) => page.locator(".luma-out").getByRole("button", { name: "Export", exact: true });
const save = async (page: Page, press: () => Promise<void>) => {
  const download = page.waitForEvent("download");
  await press();
  const file: Download = await download;
  const path = join(files, `download-${crypto.randomUUID()}`);
  await file.saveAs(path);
  return { name: file.suggestedFilename(), bytes: Buffer.from(await Bun.file(path).bytes()) };
};

/**
 * How far the saved file is from the preview: both drawn at the size of the preview on white, the mean difference of a
 * color channel. Also the size of the saved picture.
 */
const compare = async (page: Page, saved: Buffer) =>
  page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes]));
    const preview = document.querySelector<HTMLCanvasElement>(".luma-picture canvas")!;
    const pixels = (source: CanvasImageSource) => {
      const canvas = Object.assign(document.createElement("canvas"), { width: preview.width, height: preview.height });
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      return context.getImageData(0, 0, canvas.width, canvas.height).data;
    };
    const [one, two] = [pixels(preview), pixels(bitmap)];
    let sum = 0;
    for (let at = 0; at < one.length; at += 1) sum += Math.abs(one[at]! - two[at]!);
    return { difference: sum / one.length, width: bitmap.width, height: bitmap.height };
  }, saved.toString("base64"));

test("the editor and the HEIC decoder load only when a photo is opened", async () => {
  await visit({}, async ({ page, loaded }) => {
    const scripts = () => loaded.filter((path) => path.endsWith(".js"));
    const size = async (paths: readonly string[]) => {
      let bytes = 0;
      for (const path of paths) bytes += Bun.file(join(site, path)).size;
      return Math.round(bytes / 1024);
    };
    const containing = async (mark: string) => {
      const found: string[] = [];
      for (const path of scripts()) if ((await Bun.file(join(site, path)).text()).includes(mark)) found.push(path);
      return found;
    };
    const empty = scripts().length;
    console.log(`empty page: ${empty} scripts, ${await size(scripts())} KiB: ${scripts().join(", ")}`);
    expect(await containing("luma-stage")).toEqual([]);
    await open(page, { name: "plain.png", mimeType: "image/png", buffer: await drawnPng(page, 40, 30) });
    console.log(`for a PNG: ${await size(scripts().slice(empty))} KiB more: ${scripts().slice(empty).join(", ")}`);
    expect(await containing("luma-stage")).not.toEqual([]);
    expect(await containing("wasmBinary")).toEqual([]);
    const before = scripts().length;
    await open(page, { name: "beach.heic", mimeType: "image/heic", buffer: heic });
    console.log(`for a HEIC photo: ${await size(scripts().slice(before))} KiB more: ${scripts().slice(before).join(", ")}`);
  });
}, 90_000);

test("a close look at a large photo reads it again in a worker, as the policy of the page allows", async () => {
  await visit({}, async ({ page }) => {
    // More pixels than the preview holds, so that showing every pixel needs the photo once more.
    await open(page, { name: "wide.png", mimeType: "image/png", buffer: await drawnPng(page, 4000, 3000) });
    const started = page.waitForEvent("worker");
    await editor(page).focus();
    await page.keyboard.press("Shift+0");
    expect((await started).url()).toStartWith("blob:");
    await page.locator(".luma-detail").waitFor();
  });
}, 90_000);

test("on the built page, a slider around zero is filled from the middle to its handle", async () => {
  for (const [width, height, touch] of [
    [1440, 900, false],
    [390, 844, true],
  ] as const)
    await visit({ viewport: { width, height }, hasTouch: touch, isMobile: touch }, async ({ page }) => {
      await open(page, jpeg);
      // A narrow place shows one slider at a time, chosen by its tile.
      if (touch) await page.locator(".luma-pane").getByText("Brightness").click();
      const brightness = page.getByRole("slider", { name: "Brightness", exact: true });
      // The ends of the blue part and the middle of the handle, as percent of the track.
      const drawn = async (key: string, presses: number) => {
        await brightness.focus();
        for (let press = 0; press < presses; press += 1) await page.keyboard.press(key);
        await settled(page);
        return brightness.evaluate((input) => {
          const host = input.closest(".k2-slider")!;
          const box = (part: string) => host.querySelector(part)!.getBoundingClientRect();
          const track = box(".k2-slider-track");
          const at = (x: number) => Math.round(((x - track.left) / track.width) * 100);
          const [fill, thumb] = [box(".k2-slider-fill"), box(".k2-slider-thumb")];
          return { from: at(fill.left), to: at(fill.right), thumb: at(thumb.left + thumb.width / 2) };
        });
      };
      const picture = async (name: string) => {
        if (shots) await page.screenshot({ path: join(shots, `${name}-${width}.png`) });
      };
      expect(await drawn("ArrowRight", 40)).toEqual({ from: 50, to: 70, thumb: 70 });
      await picture("above");
      expect(await drawn("ArrowLeft", 80)).toEqual({ from: 30, to: 50, thumb: 30 });
      await picture("below");
    });
}, 90_000);

test("a saved file shows what the preview shows, for a turned JPEG, a transparent PNG, a HEIC photo and SVG", async () => {
  await visit({}, async ({ page }) => {
    const cases = [
      // Held sideways: the file has 1600 × 1067 pixels and shows 1067 × 1600; one turn of the person gives 1600 × 1067.
      { file: jpeg, name: "harbour.jpg", width: 1600, height: 1067 },
      { file: { name: "logo.png", mimeType: "image/png", buffer: await drawnPng(page, 40, 30) }, name: "logo.png", width: 30, height: 40 },
      { file: { name: "beach.heic", mimeType: "image/heic", buffer: heic }, name: "beach.jpg", width: 32, height: 48 },
      { file: { name: "shape.svg", mimeType: "image/svg+xml", buffer: svg }, name: "shape.png", width: 80, height: 120 },
    ];
    for (const { file, name, width, height } of cases) {
      await open(page, file);
      await turn(page);
      await exporting(page);
      const saved = await save(page, () => exportButton(page).click());
      expect(saved.name).toBe(name);
      expect(await page.getByRole("button", { name: "Save", exact: true }).count()).toBe(0);
      const result = await compare(page, saved.bytes);
      expect([result.width, result.height], file.name).toEqual([width, height]);
      expect(result.difference, file.name).toBeLessThan(3);
      // A download is only started: nothing says that the file arrived.
      await page.getByRole("button", { name: "Download started", exact: true }).waitFor();
      expect(await page.getByRole("button", { name: "Saved", exact: true }).count()).toBe(0);
    }
  });
}, 120_000);

test("another photo asks first, and a file that cannot be opened leaves the open one", async () => {
  await visit({}, async ({ page }) => {
    await choose(page, { name: "notes.jpg", mimeType: "image/jpeg", buffer: text });
    await page.getByText("notes.jpg could not be read.").waitFor();
    await open(page, jpeg);
    await turn(page);
    const second: Chosen = { name: "second.png", mimeType: "image/png", buffer: await drawnPng(page, 40, 30) };
    const question = page.getByRole("alertdialog").or(page.getByRole("dialog")).filter({ hasText: "not saved yet" });
    await choose(page, second);
    await question.getByRole("button", { name: "Keep editing" }).click();
    await shown(page, "harbour.jpg");
    await page.locator(".luma-dot").waitFor();
    for (const [file, sentence] of [
      [{ name: "broken.jpg", mimeType: "image/jpeg", buffer: sideways.subarray(0, 4000) }, "broken.jpg could not be read."],
      [{ name: "letter.txt", mimeType: "text/plain", buffer: text }, "letter.txt is not a picture"],
    ] as const) {
      await choose(page, file);
      await page.getByText(sentence).first().waitFor();
      await shown(page, "harbour.jpg");
      await page.locator(".luma-dot").waitFor();
    }
    // Larger than the decoder takes; too large for the test to hand over as bytes, so it comes from the disk.
    const huge = join(files, "huge.heic");
    await Bun.write(huge, heic);
    await truncate(huge, 64 * 1024 * 1024 + 1);
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Open photo" }).click();
    await (await chooser).setFiles(huge);
    await page.getByText("huge.heic is too large to edit here.").first().waitFor();
    await shown(page, "harbour.jpg");
    await page.locator(".luma-dot").waitFor();
    await choose(page, { name: "scan.png", mimeType: "image/png", buffer: hugePng() });
    await page.getByText("scan.png is too large to edit here.").first().waitFor();
    await shown(page, "harbour.jpg");
    await choose(page, second);
    await question.getByRole("button", { name: "Discard" }).click();
    await shown(page, "second.png");
  });
}, 90_000);

test("dropped and pasted photos open, and of several only the first with a sentence", async () => {
  await visit({}, async ({ page }) => {
    const give = async (kind: "drop" | "paste", names: string[]) =>
      page.evaluate(
        async ([kind, names, base64]) => {
          const bytes = Uint8Array.from(atob(base64 as string), (char) => char.charCodeAt(0));
          const data = new DataTransfer();
          for (const name of names as string[]) data.items.add(new File([bytes], name, { type: "image/png" }));
          let event: Event;
          if (kind === "drop") event = new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data });
          else {
            // WebKit does not take the files from the options of a `ClipboardEvent`.
            event = new Event("paste", { bubbles: true, cancelable: true });
            Object.defineProperty(event, "clipboardData", { value: data });
          }
          document.body.dispatchEvent(event);
        },
        [kind, names, (await drawnPng(page, 40, 30)).toString("base64")] as const,
      );
    await give("drop", ["first.png", "other.png"]);
    await shown(page, "first.png");
    await page.getByText("One photo at a time can be edited").first().waitFor();
    await give("paste", ["pasted.png"]);
    await shown(page, "pasted.png");
  });
}, 90_000);

test("a link, another language and leaving the page ask first", async () => {
  await visit({}, async ({ page }) => {
    await open(page, jpeg);
    await turn(page);
    const url = page.url();
    const question = page.getByRole("alertdialog").or(page.getByRole("dialog")).filter({ hasText: "not saved yet" });
    for (const link of [page.getByRole("link", { name: "Deutsch" }), page.getByRole("link", { name: "Colors" }).first()]) {
      await link.click();
      await question.getByRole("button", { name: "Keep editing" }).click();
      await question.waitFor({ state: "hidden" });
      expect(page.url()).toBe(url);
      await page.locator(".luma-dot").waitFor();
    }
    // Enter in the search of the site is a way out as well.
    const search = page.getByRole("combobox", { name: "Search tools" });
    await page.keyboard.press(searchKeys);
    await search.fill("colors");
    await page.keyboard.press("Enter");
    await question.getByRole("button", { name: "Keep editing" }).click();
    await question.waitFor({ state: "hidden" });
    expect(page.url()).toBe(url);
    // So is a click on a result, but not one that opens a new tab.
    const result = page.getByRole("option", { name: "Colors" });
    await result.click();
    await question.getByRole("button", { name: "Keep editing" }).click();
    await question.waitFor({ state: "hidden" });
    for (const press of [{ modifiers: ["ControlOrMeta" as const] }, { button: "middle" as const }]) {
      const tab = page.context().waitForEvent("page");
      await result.click(press);
      await (await tab).close();
      expect(await question.count()).toBe(0);
    }
    expect(page.url()).toBe(url);
    await search.press("Escape");
    await search.waitFor({ state: "hidden" });
    await page.locator(".luma-dot").waitFor();
    // Closing the tab, reloading and Back are the browser's own question.
    const asked = page.waitForEvent("dialog");
    const reloaded = page.evaluate(() => void setTimeout(() => location.reload()));
    const dialog = await asked;
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
    await reloaded;
    await page.locator(".luma-dot").waitFor();
    await page.getByRole("link", { name: "Deutsch" }).click();
    await question.getByRole("button", { name: "Discard" }).click();
    await page.waitForURL(`${origin}/de/image/`);
  });
}, 90_000);

test("Enter in the search opens the marked tool once the person discards the edits", async () => {
  await visit({}, async ({ page }) => {
    await open(page, jpeg);
    await turn(page);
    await page.keyboard.press(searchKeys);
    await page.getByRole("combobox", { name: "Search tools" }).fill("colors");
    await page.keyboard.press("Enter");
    const question = page.getByRole("alertdialog").or(page.getByRole("dialog")).filter({ hasText: "not saved yet" });
    await question.getByRole("button", { name: "Discard" }).click();
    await page.waitForURL(`${origin}/en/color/`);
  });
}, 90_000);

test("the browser's Back asks first", async () => {
  await visit({}, async ({ page }) => {
    await page.getByRole("link", { name: "Deutsch" }).click();
    await page.waitForURL(`${origin}/de/image/`);
    await alive(page);
    await open(page, jpeg);
    await turn(page);
    const asked = page.waitForEvent("dialog");
    void page.goBack().catch(() => {});
    const dialog = await asked;
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
    await page.locator(".luma-dot").waitFor();
    expect(page.url()).toBe(`${origin}/de/image/`);
  });
}, 90_000);

test("a person chooses the name of the file, and the ending follows the format", async () => {
  await visit({}, async ({ page }) => {
    await open(page, jpeg);
    await exporting(page);
    const name = page.getByRole("textbox", { name: "File name" });
    expect(await name.inputValue()).toBe("harbour");
    await name.fill("Evening at the harbour");
    await page.getByRole("combobox", { name: "Format" }).click();
    await page.getByRole("option", { name: /^PNG/ }).click();
    // WebKit on Linux gives the file "_" for a space.
    expect((await save(page, () => exportButton(page).click())).name.replaceAll("_", " ")).toBe("Evening at the harbour.png");
  });
}, 90_000);

test("a download that the browser refuses is never called saved, and can be made again", async () => {
  await visit({ acceptDownloads: false }, async ({ page }) => {
    await open(page, jpeg);
    await turn(page);
    await exporting(page);
    for (const label of ["Export", "Download started"]) {
      const download = page.waitForEvent("download");
      await page.locator(".luma-out").getByRole("button", { name: label, exact: true }).click();
      expect(await (await download).failure(), label).not.toBeNull();
      await page.getByRole("button", { name: "Download started", exact: true }).waitFor();
      expect(await page.getByRole("button", { name: "Saved", exact: true }).count()).toBe(0);
    }
    // An edit since then is asked about again.
    await turn(page);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Keep editing" }).click();
    await shown(page, jpeg.name);
  });
}, 90_000);

test("a photo whose file could not be made stays unsaved, says so, and is asked about", async () => {
  await visit({}, async ({ page }) => {
    await open(page, jpeg);
    await turn(page);
    await page.evaluate(() => {
      HTMLCanvasElement.prototype.toBlob = (callback) => callback(null);
    });
    await exporting(page);
    await exportButton(page).click();
    await page.getByText("Not saved.", { exact: true }).waitFor();
    await page.locator(".luma-dot").waitFor();
    expect(await page.getByRole("button", { name: "Download started", exact: true }).count()).toBe(0);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Keep editing" }).click();
    await shown(page, jpeg.name);
  });
}, 90_000);

test("where the browser asks for the place, only a written file counts as saved", async () => {
  const init = () => {
    const written: number[] = [];
    Reflect.set(window, "written", written);
    Reflect.set(window, "showSaveFilePicker", async () => {
      if (!Reflect.get(window, "choose")) throw new DOMException("closed", "AbortError");
      return {
        createWritable: async () => ({
          write: async (blob: Blob) => void written.push(blob.size),
          close: async () => {},
          abort: async () => {},
        }),
      };
    });
  };
  await visit({ init }, async ({ page }) => {
    await open(page, jpeg);
    await turn(page);
    await exporting(page);
    await exportButton(page).click();
    await page.getByText("No file was chosen, so nothing was saved.").waitFor();
    await page.locator(".luma-dot").waitFor();
    expect(await page.getByRole("button", { name: "Saved", exact: true }).count()).toBe(0);
    await page.evaluate(() => Reflect.set(window, "choose", true));
    await exportButton(page).click();
    await page.getByRole("button", { name: "Saved", exact: true }).waitFor();
    expect(await page.locator(".luma-dot").count()).toBe(0);
    expect(await page.evaluate(() => Reflect.get(window, "written").length)).toBe(1);
  });
}, 90_000);

test("the editor fills the window below the head at every size, and nothing is cut off or wider than the page", async () => {
  const sizes = [
    { width: 1440, height: 900, touch: false },
    { width: 390, height: 844, touch: true },
    // the keyboard of the phone open, and the phone held sideways
    { width: 390, height: 500, touch: true },
    { width: 844, height: 390, touch: true },
  ];
  for (const { width, height, touch } of sizes)
    for (const locale of ["de", "en"] as const)
      await visit({ viewport: { width, height }, hasTouch: touch, isMobile: touch, locale }, async ({ page }) => {
        const at = `${locale} ${width}x${height}`;
        const picture = async (name: string) => {
          if (shots) await page.screenshot({ path: join(shots, `${name}-${locale}-${width}x${height}.png`) });
        };
        await settled(page);
        expect((await measureV2Layout(page)).problems, at).toEqual([]);
        await picture("empty");
        await open(page, jpeg);
        const measured = await page.evaluate(() => {
          const editor = document.querySelector(".luma-editor")!.getBoundingClientRect();
          const column = document.querySelector(".k2-ws-main")!.getBoundingClientRect();
          const head = document.querySelector('[data-k2-part="Path"]')!.closest('[data-k2-part="Bar"]')!;
          const outside = [...head.querySelectorAll<HTMLElement>("a, button")]
            .filter((element) => element.getClientRects().length > 0)
            .filter((element) => element.getBoundingClientRect().right > innerWidth || element.getBoundingClientRect().left < 0)
            .map((element) => element.textContent);
          return {
            top: editor.top - head.getBoundingClientRect().bottom,
            bottom: column.bottom - editor.bottom,
            left: editor.left - column.left,
            right: column.right - editor.right,
            height: editor.height,
            below: innerHeight - editor.bottom,
            scrolls: document.documentElement.scrollHeight > innerHeight || document.documentElement.scrollWidth > innerWidth,
            outside,
          };
        });
        console.log(at, JSON.stringify(measured));
        for (const gap of [measured.top, measured.bottom, measured.left, measured.right, measured.below])
          expect(Math.abs(gap), at).toBeLessThanOrEqual(1);
        expect(measured.scrolls, at).toBe(false);
        expect(measured.outside, at).toEqual([]);
        expect((await measureV2Layout(page)).problems, at).toEqual([]);
        if (touch) {
          // Each button of the head takes a finger on 44 x 44 px, up to its edges.
          const small = await page.evaluate(() => {
            const head = document.querySelector('[data-k2-part="Path"]')!.closest('[data-slot="head"]')!;
            return [...head.querySelectorAll<HTMLElement>(".k2-btn")]
              .filter((button) => button.checkVisibility({ visibilityProperty: true }))
              .filter((button) => {
                const box = button.getBoundingClientRect();
                const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
                // Half a pixel inside 44 px, because the areas of two neighbours meet at their edges.
                return [
                  [x - 21, y],
                  [x + 21, y],
                  [x, y - 21],
                  [x, y + 21],
                ].some(([left, top]) => document.elementFromPoint(left!, top!)?.closest(".k2-btn") !== button);
              })
              .map((button) => button.getAttribute("aria-label") ?? button.textContent);
          });
          expect(small, at).toEqual([]);
        }
        await picture("open");
        // The longest words about a save, which stand beside the name of the photo, leave it readable.
        await turn(page);
        await save(page, () => page.keyboard.press("Control+s"));
        await page.locator(".luma-state", { hasText: /^(Download started|Download gestartet)$/ }).waitFor();
        await settled(page);
        expect(await page.locator(".luma-name").evaluate((name) => name.getBoundingClientRect().width), at).toBeGreaterThan(40);
        expect((await measureV2Layout(page)).problems, at).toEqual([]);
        await picture("started");
      });
}, 240_000);

test("the editor follows dark mode", async () => {
  for (const width of [1440, 390])
    await visit({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: "dark" }, async ({ page }) => {
      await open(page, jpeg);
      const light = await page.evaluate(() => getComputedStyle(document.querySelector(".luma")!).backgroundColor);
      if (shots) await page.screenshot({ path: join(shots, `open-dark-${width}.png`) });
      await page.emulateMedia({ colorScheme: "light" });
      await page.waitForFunction((dark) => getComputedStyle(document.querySelector(".luma")!).backgroundColor !== dark, light);
    });
}, 90_000);
