import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../ui/test/browser";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const shots = process.env.FILESV2_DATA_SHOTS;
beforeAll(async () => {
  const ui = resolve(import.meta.dir, "../../../ui");
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const built = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "PublicData.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    splitting: true,
    naming: { entry: "entry.js", chunk: "chunk-[hash].js" },
    plugins: [
      {
        name: "public-data-fixture",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            if (!result?.code) throw new Error(`Could not compile ${path}`);
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "Public data fixture build failed");
  const assets = new Map(await Promise.all(built.outputs.map(async (asset) => [basename(asset.path), await asset.arrayBuffer()] as const)));
  const styles =
    (await Bun.file(resolve(ui, "src/v2/v2.css")).text()) + (await Bun.file(resolve(import.meta.dir, "../styles/public.port.css")).text());
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/styles.css") return new Response(styles, { headers: { "Content-Type": "text/css" } });
      const asset = assets.get(url.pathname.slice(1));
      if (asset) return new Response(asset, { headers: { "Content-Type": "application/javascript" } });
      return new Response(
        `<!doctype html><html lang="en" class="light"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/styles.css"></head><body style="margin:0"><main id="app" class="k2-ui" style="max-width:740px;margin:32px auto;padding:24px"></main><script type="module" src="/entry.js"></script></body></html>`,
        { headers: { "Content-Type": "text/html" } },
      );
    },
  });
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
});

const hydrationReads = new WeakMap<Page, string[]>();
const open = async (state: string, width = 1440) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const reads: string[] = [];
  hydrationReads.set(page, reads);
  page.on("request", (request) => {
    if (request.method() === "GET" && request.url().includes("/share/filesv2/")) reads.push(request.url());
  });
  await page.goto(`${server.url.href}?state=${state}`);
  await settled(page);
  return page;
};
const shot = async (page: Page, name: string, width: number) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: resolve(shots, `${name}-light-${width}.png`), fullPage: true });
};

test("unlock preserves password and rate-limit feedback, and stays busy until the reload leaves", async () => {
  const page = await open("unlock");
  try {
    let status = 429;
    await page.route("**/share/filesv2/inbox/test-token/api/unlock", async (route) => {
      expect(route.request().postDataJSON()).toEqual({ password: "share secret" });
      await route.fulfill({ status, json: {} });
    });
    const password = page.getByLabel("Password", { exact: true });
    const submit = page.getByRole("button", { name: "Unlock" });
    await password.fill("share secret");
    await submit.click();
    await page.getByRole("alert").waitFor();
    expect(await page.getByRole("alert").textContent()).toContain("minute");
    expect(await password.inputValue()).toBe("");
    status = 200;
    await page.evaluate(() => {
      window.addEventListener(
        "pagehide",
        () => {
          const button = document.querySelector("button[type=submit]");
          const input = document.querySelector<HTMLInputElement>("input[type=password]");
          sessionStorage.setItem("unlockOnLeave", JSON.stringify({ busy: button?.getAttribute("aria-busy"), disabled: input?.disabled }));
        },
        { once: true },
      );
    });
    await password.fill("share secret");
    await Promise.all([page.waitForEvent("domcontentloaded"), submit.click()]);
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("unlockOnLeave") ?? "null"))).toEqual({
      busy: "true",
      disabled: true,
    });
  } finally {
    await page.close();
  }
}, 60_000);

test.each([1440, 390])(
  "public folder loads use the current row count and load-more appends placeholders (%s)",
  async (width) => {
    const page = await open("share", width);
    try {
      const errors = pageErrors(page);
      const requests: string[] = [];
      let release = () => {};
      let reply: unknown = { path: "Docs", items: [{ path: "Docs/a.txt", name: "a.txt", size: 1, directory: false }], next: "next" };
      await page.route("**/share/filesv2/s/test-token/api?*", async (route) => {
        requests.push(route.request().url());
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        await route.fulfill({ json: reply });
      });
      expect(hydrationReads.get(page)).toEqual([]);
      const height = await page.locator(".fp-rows").evaluate((node) => node.getBoundingClientRect().height);
      await page.getByRole("button", { name: "Docs Folder" }).click();
      await page.locator('[data-k2-part="Loading"]').waitFor();
      expect(await page.locator('[data-k2-part="Loading"] .k2-row:visible').count()).toBe(2);
      const pendingHeight = await page.locator(".fp-rows").evaluate((node) => node.getBoundingClientRect().height);
      console.info(`public share geometry ${width}: loaded=${height}px placeholder=${pendingHeight}px gap=${pendingHeight - height}px`);
      await shot(page, "share-folder-placeholders", width);
      release();
      await page.getByText("a.txt", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Load more" }).click();
      await page.locator('[data-k2-part="Loading"]').waitFor();
      expect(await page.getByText("a.txt", { exact: true }).count()).toBe(1);
      expect(await page.locator('[data-k2-part="Loading"] .k2-row:visible').count()).toBe(1);
      reply = { path: "Docs", items: [{ path: "Docs/b.txt", name: "b.txt", size: 2, directory: false }], next: "next-2" };
      release();
      await page.getByText("b.txt", { exact: true }).waitFor();
      expect(new URL(requests[1]!).searchParams.get("after")).toBe("next");
      await page.getByRole("button", { name: "Load more" }).click();
      await page.locator('[data-k2-part="Loading"]').waitFor();
      expect(await page.locator('[data-k2-part="Loading"] .k2-row:visible').count()).toBe(1);
      reply = { path: "Docs", items: [{ path: "Docs/c.txt", name: "c.txt", size: 3, directory: false }], next: null };
      release();
      await page.getByText("c.txt", { exact: true }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  60_000,
);

test("a failed folder read retains the rows and reopening it retries without using the previous cursor", async () => {
  const page = await open("share");
  try {
    const requests: string[] = [];
    await page.route("**/share/filesv2/s/test-token/api?*", async (route) => {
      requests.push(route.request().url());
      await route.fulfill(
        requests.length === 1
          ? { status: 503, json: { code: "unavailable", message: "Folder offline" } }
          : { json: { path: "Docs", items: [{ path: "Docs/a.txt", name: "a.txt", size: 1, directory: false }], next: null } },
      );
    });
    await page.getByRole("button", { name: "Docs Folder" }).click();
    await page.getByText("Folder offline", { exact: true }).waitFor();
    expect(await page.getByText("Report.txt", { exact: true }).count()).toBe(1);
    expect(await page.getByRole("button", { name: "Load more" }).isDisabled()).toBe(true);
    await page.getByRole("button", { name: "Docs Folder" }).click();
    await page.getByText("a.txt", { exact: true }).waitFor();
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(new URL(request).searchParams.get("path")).toBe("Docs");
      expect(new URL(request).searchParams.has("after")).toBe(false);
    }
  } finally {
    await page.close();
  }
}, 60_000);

test("two file downloads prepare their own leases concurrently", async () => {
  const page = await open("parallel");
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    const paths: string[] = [];
    await page.route("**/share/filesv2/s/test-token/api/download", async (route) => {
      paths.push(route.request().postDataJSON().path);
      await pending;
      await route.fulfill({ status: 503, json: { code: "unavailable", message: "Offline" } });
    });
    await page.getByRole("button", { name: "Download Report.txt" }).click();
    await page.getByRole("button", { name: "Download Invoice.txt" }).click();
    expect(paths).toEqual(["Report.txt", "Invoice.txt"]);
    expect(await page.getByRole("button", { name: "Download Report.txt" }).getAttribute("aria-busy")).toBe("true");
    expect(await page.getByRole("button", { name: "Download Invoice.txt" }).getAttribute("aria-busy")).toBe("true");
    release();
    await page.getByText("The download could not be prepared.", { exact: true }).first().waitFor();
  } finally {
    release();
    await page.close();
  }
}, 60_000);

test("download busy state and one failure toast retry exactly the pressed file", async () => {
  const page = await open("share");
  try {
    let calls = 0;
    let release = () => {};
    await page.route("**/share/filesv2/s/test-token/api/download", async (route) => {
      calls++;
      expect(route.request().postDataJSON()).toEqual({ path: "Report.txt" });
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      await route.fulfill({ status: 503, json: { code: "unavailable", message: "Offline" } });
    });
    const download = page.getByRole("button", { name: "Download Report.txt" });
    await download.click();
    await page.waitForFunction(
      () => document.querySelector('button[aria-label="Download Report.txt"]')?.getAttribute("aria-busy") === "true",
    );
    expect(await page.getByRole("button", { name: "Download all as ZIP" }).getAttribute("aria-busy")).toBeNull();
    await download.click({ force: true });
    expect(calls).toBe(1);
    await shot(page, "download-busy", 1440);
    release();
    await page.getByText("The download could not be prepared.", { exact: true }).waitFor();
    expect(await page.locator('[data-k2-part="Toast"]').count()).toBe(1);
    await shot(page, "download-failure", 1440);
    await page.getByRole("button", { name: "Try again" }).click();
    await page.waitForFunction(
      () => document.querySelector('button[aria-label="Download Report.txt"]')?.getAttribute("aria-busy") === "true",
    );
    expect(calls).toBe(2);
    release();
  } finally {
    await page.close();
  }
}, 60_000);

test("inbox names keep their initial snapshot, append placeholders and show a failed read with retry", async () => {
  const page = await open("inbox");
  try {
    let calls = 0;
    let release = () => {};
    await page.route("**/share/filesv2/inbox/test-token/api?*", async (route) => {
      calls++;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      await route.fulfill(
        calls === 2
          ? { status: 503, json: { code: "unavailable", message: "Names offline" } }
          : { json: { uploadedNames: [calls === 1 ? "Second.pdf" : "Recovered.pdf"], next: "more" } },
      );
    });
    expect(hydrationReads.get(page)).toEqual([]);
    expect(calls).toBe(0);
    const names = page.getByRole("region", { name: "Received file names" });
    await page.getByRole("button", { name: "Load more" }).click();
    await names.locator('[data-k2-part="Loading"]').waitFor();
    expect(await names.getByText("Receipt.pdf", { exact: true }).count()).toBe(1);
    expect(await names.locator('[data-k2-part="Loading"] .k2-row:visible').count()).toBe(2);
    release();
    await names.getByText("Second.pdf", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Load more" }).click();
    await names.locator('[data-k2-part="Loading"]').waitFor();
    expect(await names.locator('[data-k2-part="Loading"] .k2-row:visible').count()).toBe(1);
    release();
    await page.locator('[data-k2-part="Failed"]').waitFor();
    const retried = page.waitForRequest("**/share/filesv2/inbox/test-token/api?*");
    await page.getByRole("button", { name: "Retry" }).click();
    await retried;
    release();
    await names.getByText("Recovered.pdf", { exact: true }).waitFor();
    expect(calls).toBe(3);
    expect(await page.locator('[data-k2-part="Failed"]').count()).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);
