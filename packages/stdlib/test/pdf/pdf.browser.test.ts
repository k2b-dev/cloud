import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs } from "../../../ui/test/browser";
import { type PdfFile, type PdfResult, pdf } from "../../src/pdf";
import { damaged, protectedFiles, readable } from "./collection";
import { everyFunction } from "./every-function";
import { exampleOf } from "./examples";
import { harmful } from "./harmful";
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
const pictures = { png: base64(png()), jpeg: base64(jpeg({ turn: 6 })) };
const groups = {
  "readable files": readable(),
  "damaged files": damaged(),
  "protected files": protectedFiles(),
  "harmful files": harmful(),
};
for (const [group, samples] of Object.entries(groups))
  test(`${group}: the same results as in Bun`, async () => {
    const page = await open();
    try {
      for (const { name, bytes } of samples) {
        const file = base64(bytes);
        const inPage = await page.evaluate(
          async ({ url, file, pictures }) => ((await import(url)) as { everyFunction: typeof everyFunction }).everyFunction(file, pictures),
          { url: `${ORIGIN}/every-function.js`, file, pictures },
        );
        const here = await everyFunction(file, pictures);
        expect(inPage).toHaveLength(6);
        for (const [index, result] of here.entries()) expect(`${name} ${index}: ${inPage[index]}`).toBe(`${name} ${index}: ${result}`);
      }
    } finally {
      await page.close();
    }
  });

test("the example of the documentation: a worker gives the result, and one that never ends is stopped", async () => {
  const folder = await mkdtemp(join(tmpdir(), "pdf-page-"));
  try {
    for (const name of ["page.ts", "pdf-worker.ts"]) await Bun.write(join(folder, name), await exampleOf(name));
    const built = await Bun.build({ entrypoints: ["page.ts", "pdf-worker.ts"].map((name) => join(folder, name)), target: "browser" });
    const scripts = new Map<string, string>();
    // A bundler of an application writes the new name of the worker itself.
    for (const output of built.outputs)
      scripts.set(output.path.replace("./", "/"), (await output.text()).replace("./pdf-worker.ts", "./pdf-worker.js"));
    const page = await browser.newPage();
    let endless = false;
    await page.route("**/*", (route) => {
      const path = new URL(route.request().url()).pathname;
      const body = endless && path === "/pdf-worker.js" ? "self.onmessage = () => { while (true); };" : scripts.get(path);
      return body
        ? route.fulfill({ contentType: "text/javascript", body })
        : route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
    });
    await page.goto(ORIGIN);
    const sample = readable().find(({ name }) => name === "attachments")!.bytes;
    const run = (time: number) =>
      page.evaluate(
        async ([url, file, time]) => {
          const { rotate }: { rotate: (file: Uint8Array, time: number) => Promise<PdfResult<PdfFile> | undefined> } = await import(
            String(url)
          );
          const bytes = Uint8Array.from(atob(String(file)), (char) => char.charCodeAt(0));
          const result = await rotate(bytes, Number(time));
          return result && { ok: result.ok, size: result.ok ? result.data.bytes.length : 0 };
        },
        [`${ORIGIN}/page.js`, base64(sample), time] as const,
      );
    const here = await pdf.rotatePages(sample, { degrees: 90 });
    expect(await run(30_000)).toEqual({ ok: true, size: here.ok ? here.data.bytes.length : -1 });
    endless = true;
    expect(await run(300)).toBeUndefined();
    await page.close();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
