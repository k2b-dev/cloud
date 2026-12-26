import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs } from "../../../ui/test/browser";
import { damaged, protectedFiles, readable } from "./collection";
import { everyFunction } from "./every-function";
import { jpeg, png } from "./pictures";

// A browser must give the same bytes, notices and errors as Bun, where pdf.test.ts reads every result with a second
// program. Runs in Chromium and in WebKit (TEST_BROWSER=webkit).

setDefaultTimeout(60_000);
const ORIGIN = "http://pdf.test";
let browser: Browser;
let script: string;
beforeAll(async () => {
  const built = await Bun.build({ entrypoints: [resolve(import.meta.dir, "every-function.ts")], target: "browser" });
  script = await built.outputs[0]!.text();
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (): Promise<Page> => {
  const page = await browser.newPage();
  await page.route("**/*", (route) =>
    route.request().url().endsWith("/every-function.js")
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({ contentType: "text/html", body: "<!doctype html><title>PDF</title>" }),
  );
  await page.goto(ORIGIN);
  return page;
};

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const other = base64(readable().find((sample) => sample.name === "attachments")!.bytes);
const pictures = { png: base64(png()), jpeg: base64(jpeg({ turn: 6 })) };
const groups = { "readable files": readable(), "damaged files": damaged(), "protected files": protectedFiles() };
for (const [group, samples] of Object.entries(groups))
  test(`${group}: the same results as in Bun`, async () => {
    const page = await open();
    try {
      for (const { name, bytes } of samples) {
        const file = base64(bytes);
        const inPage = await page.evaluate(
          async ({ url, file, other, pictures }) =>
            ((await import(url)) as { everyFunction: typeof everyFunction }).everyFunction(file, other, pictures),
          { url: `${ORIGIN}/every-function.js`, file, other, pictures },
        );
        const here = await everyFunction(file, other, pictures);
        expect(inPage).toHaveLength(8);
        for (const [index, result] of here.entries()) expect(`${name} ${index}: ${inPage[index]}`).toBe(`${name} ${index}: ${result}`);
      }
    } finally {
      await page.close();
    }
  });
