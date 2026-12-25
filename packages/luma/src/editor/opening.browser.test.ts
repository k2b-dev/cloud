import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../../ui/test/browser";
import { buildEditorPage, type EditorPage } from "../../test/editor-page";
import { jpegWithExif, photo } from "../../test/files";

setDefaultTimeout(60_000);
let browser: Browser;
let host: EditorPage;
beforeAll(async () => {
  [browser, host] = await Promise.all([launchBrowser(), buildEditorPage()]);
}, launchHookMs);
afterAll(() => browser?.close());

const text = (page: Page) => page.locator(".luma").innerText();

test("a page of the caller holds none of the editor until a person opens it", async () => {
  const near = [...host.staticClosure(host.entry)].map((name) => host.files.get(name)).join("\n");
  const later = [...host.dynamicOnly(host.entry)].map((name) => host.files.get(name)).join("\n");
  // A class of the editor and a word of the package that no build shortens.
  for (const mark of ["luma-stage", "not-a-picture"]) {
    expect(near).not.toContain(mark);
    expect(later).toContain(mark);
  }
  const { page, errors, requests } = await host.open(browser, {});
  await page.getByRole("button", { name: "Edit the photo" }).waitFor();
  const before = requests.filter((path) => path.endsWith(".js"));
  expect(before.toSorted()).toEqual([...host.staticClosure(host.entry)].toSorted());
  await page.getByRole("button", { name: "Edit the photo" }).click();
  await page.locator(".luma-picture").waitFor();
  expect(requests.filter((path) => path.endsWith(".js")).length).toBeGreaterThan(before.length);
  expect(errors).toEqual([]);
  await page.close();
});

describe(`opening a photo (${browserName})`, () => {
  test("the page says that it opens the photo before the work holds it", async () => {
    const { page, errors } = await host.open(browser, {});
    await page.evaluate(() => {
      const seen = { text: "", frames: 0 };
      Object.assign(window, { seen });
      const count = () => {
        if (document.querySelector(".luma-opening")) seen.frames++;
        requestAnimationFrame(count);
      };
      count();
      const read = window.createImageBitmap.bind(window);
      window.createImageBitmap = ((file: Blob) => {
        seen.text ||= `${document.querySelector(".luma")?.textContent} after ${seen.frames > 0 ? "a frame" : "no frame"}`;
        return read(file);
      }) as typeof window.createImageBitmap;
    });
    await page.getByRole("button", { name: "Edit the photo" }).click();
    await page.locator(".luma-picture").waitFor();
    expect(await page.evaluate(() => (window as unknown as { seen: { text: string } }).seen.text)).toBe(
      "Opening the picture… after a frame",
    );
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a photo of a phone stands upright", async () => {
    const { page, errors } = await host.open(browser, { file: "turned" }, { files: { turned: jpegWithExif(photo, 6) } });
    await page.getByText("1067 × 1600 px").waitFor();
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a file that cannot be opened says why in both languages, and offers another try and the way out", async () => {
    const heic = new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode("ftypheic\0\0\0\0mif1heic")]);
    const files = { words: new TextEncoder().encode("Only words"), half: photo.slice(0, photo.length / 2), heic };
    for (const [file, lang, expected] of [
      ["words", "en", "This file is not a picture."],
      ["words", "de", "Diese Datei ist kein Bild."],
      ["half", "en", "This picture is damaged"],
      ["heic", "en", browserName === "chromium" ? "This browser does not know the format" : ""],
    ] as const) {
      const { page, errors } = await host.open(browser, { file }, { files, lang });
      await page.getByRole("button", { name: lang === "de" ? "Schließen" : "Close" }).waitFor();
      expect(await text(page)).toContain(expected);
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  test("a failure that goes away is gone after another try, for the photo and for its preview", async () => {
    const { page, errors } = await host.open(browser, {});
    await page.evaluate(() => {
      const read = window.createImageBitmap.bind(window);
      let failures = 1;
      window.createImageBitmap = ((file: Blob) =>
        failures-- > 0
          ? Promise.reject(new DOMException("The image could not be decoded"))
          : read(file)) as typeof window.createImageBitmap;
    });
    await page.getByRole("button", { name: "Edit the photo" }).click();
    await page.getByRole("button", { name: /Retry|Try again/ }).click();
    await page.locator(".luma-picture").waitFor();

    await page.evaluate(() => {
      const context = HTMLCanvasElement.prototype.getContext;
      Object.assign(window, { heal: () => (HTMLCanvasElement.prototype.getContext = context) });
      HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof context;
    });
    await page.getByRole("slider", { name: "Brightness" }).press("ArrowRight");
    await page.getByText("The preview could not be drawn.").waitFor();
    await page.evaluate(() => (window as unknown as { heal: () => void }).heal());
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByText("The preview could not be drawn.").waitFor({ state: "detached" });
    expect(await page.getByText("Not saved yet").count()).toBe(1);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a strong crop becomes sharp, and when the photo cannot be read again, the editor says that the saved one is sharper", async () => {
    const { page, errors } = await host.open(browser, {});
    const pixels = () => page.evaluate(() => document.querySelector<HTMLCanvasElement>(".luma-picture canvas")!.width);
    /** Drags one corner of the whole photo so far that a quarter of each length is left at the opposite one. */
    const crop = async (corner: "nw" | "se") => {
      await page.keyboard.press("1");
      await settled(page);
      const { x, y, width, height } = (await page.locator(".luma-crop").boundingBox())!;
      const [from, to] = corner === "se" ? [1, 0.25] : [0, 0.75];
      await page.mouse.move(x + width * from, y + height * from);
      await page.mouse.down();
      await page.mouse.move(x + width * to, y + height * to);
      await page.mouse.up();
      await page.keyboard.press("2");
    };
    // Twelve million pixels, of which the copy for the preview holds a quarter.
    await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 4000;
      canvas.height = 3000;
      const context = canvas.getContext("2d")!;
      for (let at = 0; at < 40; at++) {
        context.fillStyle = `hsl(${at * 9} 80% 50%)`;
        context.fillRect(at * 100, 0, 100, 3000);
      }
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg"));
      await window.host.choose("large", blob!);
    });
    await page.locator(".luma-picture").waitFor();
    await crop("se");
    // The quarter has 1000 pixels in the photo and 512 in the copy.
    await page.waitForFunction(() => document.querySelector<HTMLCanvasElement>(".luma-picture canvas")!.width > 900);
    const notice = page.getByText("The saved picture is sharper than this preview.");
    expect(await notice.count()).toBe(0);
    await page.evaluate(() => {
      window.createImageBitmap = () => Promise.reject(new DOMException("No memory"));
      window.Worker = class {
        constructor() {
          throw new Error("No worker");
        }
      } as unknown as typeof Worker;
    });
    // Another part, because the first one is there already.
    await page.keyboard.press("Control+z");
    await crop("nw");
    await notice.waitFor();
    expect(await pixels()).toBeGreaterThan(100);
    // A crop that the copies are good enough for needs no such sentence.
    await page.keyboard.press("Control+z");
    await notice.waitFor({ state: "detached" });
    expect(errors).toEqual([]);
    await page.close();
  });
});
