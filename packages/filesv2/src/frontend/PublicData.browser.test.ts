import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import { withCoreStylesheet } from "@k2b/cloud/ssr/testing";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { Dynamic, renderToString } from "solid-js/web";
import { launchBrowser, pageErrors, settled, waitInPage } from "../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: resolve(import.meta.dir, "../..") });
const { MinimalLayout } = await import("@k2b/cloud/ssr");

// Render the application's actual reception frame, then mount the interactive task inside it.
const frame = (state: string) => {
  const page = {};
  const c = {
    get: (key: string) =>
      key === "page" ? page : key === "runtime" ? { apps: [] } : key === "settings" ? { app: { name: "Project Cloud" } } : undefined,
    req: { raw: { headers: new Headers({ "Accept-Language": "en" }), url: "https://cloud.example.test/share/filesv2/s/test-token" } },
  } as unknown as Parameters<typeof MinimalLayout>[0]["c"];
  return withCoreStylesheet(() =>
    renderToString(() =>
      createComponent(MinimalLayout, {
        c,
        ui: "v2",
        reception: { width: state === "unlock" ? "form" : "document", align: state === "unlock" ? "center" : "start" },
        get children() {
          return createComponent(Dynamic, { component: "div", id: "app" });
        },
      }),
    ),
  );
};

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
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", ui))).default;
  const stylesheets = await Promise.all(
    [resolve(import.meta.dir, "../styles/app.css"), resolve(import.meta.dir, "../../../../styles.css")].map((entry) =>
      Bun.build({ entrypoints: [entry], plugins: [tailwind] }),
    ),
  );
  for (const sheet of stylesheets) if (!sheet.success) throw new AggregateError(sheet.logs, "Public frame styles failed");
  const styles = [
    "@layer properties, theme, base, components, utilities;",
    ...(await Promise.all(stylesheets.map((sheet) => sheet.outputs[0]!.text()))),
    await Bun.file(resolve(ui, "src/v2/v2.css")).text(),
  ].join("\n");
  const frames = new Map<string, string>();
  for (const state of ["share", "parallel", "inbox", "unlock"]) frames.set(state, await frame(state));
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/styles.css") return new Response(styles, { headers: { "Content-Type": "text/css" } });
      if (url.pathname.startsWith("/ui/")) return new Response(Bun.file(resolve(ui, "dist", url.pathname.slice(4))));
      if (url.pathname === "/branding/logo") return new Response(Bun.file(resolve(ui, "../cloud/public/logo.svg")));
      const asset = assets.get(url.pathname.slice(1));
      if (asset) return new Response(asset, { headers: { "Content-Type": "application/javascript" } });
      return new Response(
        `<!doctype html><html lang="en" class="light"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/ui/plex.css"><link rel="stylesheet" href="/ui/tabler.css"><link rel="stylesheet" href="/styles.css"></head><body class="k2b-ui k2-ui">${frames.get(url.searchParams.get("state") ?? "share")}<script type="module" src="/entry.js"></script></body></html>`,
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
const mountErrors = new WeakMap<Page, string[]>();
const open = async (state: string, width = 1440) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  mountErrors.set(page, pageErrors(page));
  const reads: string[] = [];
  hydrationReads.set(page, reads);
  page.on("request", (request) => {
    if (request.method() === "GET" && request.url().includes("/share/filesv2/")) reads.push(request.url());
  });
  await page.goto(`${server.url.href}?state=${state}`);
  await waitInPage(
    page,
    "Files public island mounted",
    () => document.documentElement.hasAttribute("data-public-data-mounted"),
    () => mountErrors.get(page) ?? [],
  );
  await settled(page);
  return page;
};
// A request event and its loading UI can precede Playwright entering the route handler.
const responseGate = () => {
  let entered = Promise.withResolvers<void>();
  let resume = () => {};
  return {
    hold: () =>
      new Promise<void>((resolve) => {
        resume = resolve;
        entered.resolve();
      }),
    release: async () => {
      await entered.promise;
      entered = Promise.withResolvers<void>();
      resume();
    },
    close: () => resume(),
  };
};

const shot = async (page: Page, name: string, width: number) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: resolve(shots, `${name}-light-${width}.png`), fullPage: true });
};

for (const state of ["share", "inbox", "unlock"])
  test.each([1440, 390])(
    `${state} mounts its interaction inside the reception frame (%s)`,
    async (width) => {
      const page = await open(state, width);
      try {
        const reception = page.locator("main[data-reception]");
        expect(await reception.getAttribute("data-reception")).toBe(state === "unlock" ? "form" : "document");
        expect(await reception.locator(".minimal-reception-task .fp-task").count()).toBe(1);
        expect(await reception.locator(".minimal-reception-house").textContent()).toBe("Project Cloud");
        const column = await page.locator(".minimal-reception-col").boundingBox();
        expect(Math.round(column!.width)).toBe(Math.min(state === "unlock" ? 360 : 640, width - 32));
        expect(await reception.evaluate((node) => getComputedStyle(node, "::before").backgroundImage)).toContain("linear-gradient");
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        expect(hydrationReads.get(page)).toEqual([]);
        expect(mountErrors.get(page)).toEqual([]);
        await shot(page, `reception-${state}`, width);
      } finally {
        await page.close();
      }
    },
    60_000,
  );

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
      const gate = responseGate();
      let reply: unknown = { path: "Docs", items: [{ path: "Docs/a.txt", name: "a.txt", size: 1, directory: false }], next: "next" };
      await page.route("**/share/filesv2/s/test-token/api?*", async (route) => {
        requests.push(route.request().url());
        await gate.hold();
        await route.fulfill({ json: reply });
      });
      expect(hydrationReads.get(page)).toEqual([]);
      const height = await page.locator(".fp-rows").evaluate((node) => node.getBoundingClientRect().height);
      const shape = () =>
        page.locator(".fp-row, .fp-row .fp-mark, .fp-row-text").evaluateAll((nodes) =>
          nodes.map((node) => {
            const box = node.getBoundingClientRect();
            return { x: box.x, y: box.y, width: box.width, height: box.height };
          }),
        );
      const loaded = await shape();
      await page.getByRole("button", { name: "Docs Folder" }).click();
      await page.locator(".fp-row[data-loading]").first().waitFor();
      expect(await page.locator(".fp-row[data-loading]:visible").count()).toBe(2);
      const pendingHeight = await page.locator(".fp-rows").evaluate((node) => node.getBoundingClientRect().height);
      expect(pendingHeight).toBe(height);
      expect(
        (await page.locator(".fp-rows, .fp-path, .fp-more").allTextContents()).map((value) => value.replace(/Loading files…/g, "").trim()),
      ).toEqual(["", ""]);
      expect(await page.locator(".fp-entries").innerHTML()).not.toContain("Report.txt");
      expect(await shape()).toEqual(loaded);
      expect(await page.locator(".fp-entries").getByRole("button").count()).toBe(0);
      expect(
        await page
          .locator(".fp-rows")
          .evaluate((node) =>
            [...node.querySelectorAll(".fp-row-name, .fp-row-meta")].every((text) => getComputedStyle(text).color === "rgba(0, 0, 0, 0)"),
          ),
      ).toBe(true);
      await shot(page, "share-folder-placeholders", width);
      await gate.release();
      await page.getByText("a.txt", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Load more" }).click();
      await page.locator(".fp-row[data-loading]").first().waitFor();
      expect(await page.getByText("a.txt", { exact: true }).count()).toBe(1);
      expect(await page.locator(".fp-row[data-loading]:visible").count()).toBe(1);
      await shot(page, "share-folder-load-more", width);
      reply = { path: "Docs", items: [{ path: "Docs/b.txt", name: "b.txt", size: 2, directory: false }], next: "next-2" };
      await gate.release();
      await page.getByText("b.txt", { exact: true }).waitFor();
      expect(new URL(requests[1]!).searchParams.get("after")).toBe("next");
      await page.getByRole("button", { name: "Load more" }).click();
      await page.locator(".fp-row[data-loading]").first().waitFor();
      expect(await page.locator(".fp-row[data-loading]:visible").count()).toBe(1);
      reply = { path: "Docs", items: [{ path: "Docs/c.txt", name: "c.txt", size: 3, directory: false }], next: null };
      await gate.release();
      await page.getByText("c.txt", { exact: true }).waitFor();
      await settled(page);
      const pathBox = await page.locator(".fp-path").boundingBox();
      const rowsY = (await page.locator(".fp-rows").boundingBox())!.y;
      const parentRead = page.waitForRequest((request) => {
        const url = new URL(request.url());
        return url.pathname === "/share/filesv2/s/test-token/api" && url.searchParams.get("path") === "";
      });
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await parentRead;
      await settled(page);
      expect(await page.locator(".fp-path[data-loading]").boundingBox()).toEqual(pathBox);
      expect((await page.locator(".fp-rows").boundingBox())!.y).toBe(rowsY);
      expect(await page.locator(".fp-entries").innerHTML()).not.toContain("c.txt");
      reply = { path: "", items: [], next: null };
      await gate.release();
      await page.getByText("This folder is empty.", { exact: true }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  60_000,
);

test("an empty folder leaves no empty-state text while its parent loads", async () => {
  const page = await open("share");
  const gate = responseGate();
  try {
    await page.route("**/share/filesv2/s/test-token/api?*", async (route) => {
      const path = new URL(route.request().url()).searchParams.get("path");
      if (path === "Docs") return route.fulfill({ json: { path: "Docs", items: [], next: null } });
      await gate.hold();
      await route.fulfill({ json: { path: "", items: [], next: null } });
    });
    await page.getByRole("button", { name: "Docs Folder" }).click();
    await page.getByText("This folder is empty.", { exact: true }).waitFor();
    const requested = page.waitForRequest("**/share/filesv2/s/test-token/api?*");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await requested;
    expect(await page.locator(".fp-row[data-loading]").count()).toBe(1);
    expect(await page.locator(".fp-entries").textContent()).not.toContain("This folder is empty.");
    expect(await page.locator(".fp-entries").getByRole("status").count()).toBe(1);
    await gate.release();
    await page.getByText("This folder is empty.", { exact: true }).waitFor();
  } finally {
    gate.close();
    await page.close();
  }
}, 60_000);

test("a download failure remains visible and retryable while its folder row is unmounted", async () => {
  const page = await open("share");
  let releaseDownload = () => {};
  const readGate = responseGate();
  let acceptRetry = () => {};
  const retried = new Promise<void>((resolve) => {
    acceptRetry = resolve;
  });
  const heldDownload = new Promise<void>((resolve) => {
    releaseDownload = resolve;
  });
  try {
    const paths: string[] = [];
    await page.route("**/share/filesv2/s/test-token/api/download", async (route) => {
      paths.push(route.request().postDataJSON().path);
      if (paths.length === 2) acceptRetry();
      await heldDownload;
      await route.fulfill({ status: 503, json: { code: "unavailable", message: "Offline" } });
    });
    await page.route("**/share/filesv2/s/test-token/api?*", async (route) => {
      await readGate.hold();
      await route.fulfill({ status: 503, json: { code: "unavailable", message: "Folder offline" } });
    });
    await page.getByRole("button", { name: "Download Report.txt" }).click();
    const requested = page.waitForRequest("**/share/filesv2/s/test-token/api?*");
    await page.getByRole("button", { name: "Docs Folder" }).click();
    await requested;
    expect(await page.getByRole("button", { name: "Download Report.txt" }).count()).toBe(0);
    releaseDownload();
    await page.getByText("The download could not be prepared.", { exact: true }).waitFor();
    expect(await page.locator('[data-k2-part="Toast"]').count()).toBe(1);
    await page.getByRole("button", { name: "Try again" }).click();
    await retried;
    expect(paths).toEqual(["Report.txt", "Report.txt"]);
    await readGate.release();
    await page.getByText("Folder offline", { exact: true }).waitFor();
  } finally {
    releaseDownload();
    readGate.close();
    await page.close();
  }
}, 60_000);

test.each([1440, 390])(
  "a failed folder read replaces the previous rows and can return to the working folder (%s)",
  async (width) => {
    const page = await open("share", width);
    try {
      const requests: string[] = [];
      await page.route("**/share/filesv2/s/test-token/api?*", async (route) => {
        requests.push(route.request().url());
        await route.fulfill(
          requests.length === 1
            ? { status: 404, json: { code: "not_found", message: "Folder offline" } }
            : { json: { path: "", items: [{ path: "Report.txt", name: "Report.txt", size: 1, directory: false }], next: "next" } },
        );
      });
      await page.getByRole("button", { name: "Docs Folder" }).click();
      await page.getByText("Folder offline", { exact: true }).waitFor();
      expect(await page.locator('[data-k2-part="Failed"]').count()).toBe(1);
      expect(await page.getByText("Report.txt", { exact: true }).count()).toBe(0);
      expect(await page.getByRole("button", { name: "Load more" }).count()).toBe(0);
      await shot(page, "share-folder-failed", width);
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page.getByText("Report.txt", { exact: true }).waitFor();
      expect(await page.getByRole("button", { name: "Load more" }).isEnabled()).toBe(true);
      expect(requests).toHaveLength(2);
      expect(new URL(requests[0]!).searchParams.get("path")).toBe("Docs");
      expect(new URL(requests[1]!).searchParams.get("path")).toBe("");
      for (const request of requests) {
        expect(new URL(request).searchParams.has("after")).toBe(false);
      }
    } finally {
      await page.close();
    }
  },
  60_000,
);

test.each([1440, 390])(
  "a failed folder keeps Back in its loaded position and aligns Failed with the rows (%s)",
  async (width) => {
    const page = await open("share", width);
    try {
      await page.route("**/share/filesv2/s/test-token/api?*", async (route) => {
        const path = new URL(route.request().url()).searchParams.get("path");
        await route.fulfill(
          path === "Docs"
            ? { json: { path: "Docs", items: [{ path: "Docs/Missing", name: "Missing", size: 0, directory: true }], next: null } }
            : { status: 404, json: { code: "not_found", message: "Folder offline" } },
        );
      });
      await page.getByRole("button", { name: "Docs Folder" }).click();
      await page.getByRole("button", { name: "Missing Folder" }).waitFor();
      await settled(page);
      const back = await page.getByRole("button", { name: "Back", exact: true }).boundingBox();
      const rows = await page.locator(".fp-rows").boundingBox();
      await page.getByRole("button", { name: "Missing Folder" }).click();
      await page.getByText("Folder offline", { exact: true }).waitFor();
      await settled(page);
      expect(await page.getByRole("button", { name: "Back", exact: true }).boundingBox()).toEqual(back);
      const sign = await page.locator('[data-k2-part="Failed"] > .k2-sign').boundingBox();
      expect(sign!.x).toBe(rows!.x);
      expect(sign!.x).toBe(width === 1440 ? 400 : 16);
      expect(await page.locator(".fp-rows").count()).toBe(0);
    } finally {
      await page.close();
    }
  },
  60_000,
);

test.each([1440, 390])(
  "a failed load more keeps its rows and the focused retry strip while it runs (%s)",
  async (width) => {
    const page = await open("share", width);
    const gate = responseGate();
    try {
      let calls = 0;
      await page.route("**/share/filesv2/s/test-token/api?*", async (route) => {
        if (++calls === 1) return route.fulfill({ status: 503, json: { code: "unavailable", message: "More files offline" } });
        await gate.hold();
        await route.fulfill({
          json: { path: "", items: [{ path: "Later.txt", name: "Later.txt", size: 1, directory: false }], next: null },
        });
      });
      const row = await page.getByText("Report.txt", { exact: true }).elementHandle();
      await page.getByRole("button", { name: "Load more" }).click();
      const notice = page.locator('[data-k2-part="Notice"][data-tone="bad"]');
      await notice.waitFor();
      await settled(page);
      const strip = await notice.elementHandle();
      const box = await notice.boundingBox();
      await shot(page, "share-more-notice", width);
      const retry = notice.getByRole("button", { name: "Try again" });
      await retry.focus();
      await retry.press("Enter");
      await page.locator(".fp-row[data-loading]").first().waitFor();
      await settled(page);
      expect(await strip!.evaluate((node) => node.isConnected)).toBe(true);
      expect(await row!.evaluate((node) => node.isConnected)).toBe(true);
      expect(await retry.isEnabled()).toBe(true);
      expect(await retry.evaluate((node) => node === document.activeElement)).toBe(true);
      expect(await notice.boundingBox()).toEqual(box);
      expect(await page.locator("ul > [role=status]").count()).toBe(0);
      await shot(page, "share-more-notice-retry", width);
      await gate.release();
      await page.getByText("Later.txt", { exact: true }).waitFor();
      expect(await notice.count()).toBe(0);
      expect(calls).toBe(2);
    } finally {
      gate.close();
      await page.close();
    }
  },
  60_000,
);

test("failed cursor recovery never restores invalid rows and retries only the first page", async () => {
  const page = await open("share");
  try {
    const reads: string[] = [];
    await page.route("**/share/filesv2/s/test-token/api?*", async (route) => {
      reads.push(route.request().url());
      if (reads.length === 1) return route.fulfill({ status: 409, json: { code: "cursor_invalid", message: "Changed" } });
      if (reads.length === 2) return route.fulfill({ status: 503, json: { code: "unavailable", message: "Recovery offline" } });
      await route.fulfill({ json: { path: "", items: [{ path: "Fresh.txt", name: "Fresh.txt", size: 1, directory: false }], next: null } });
    });
    await page.getByRole("button", { name: "Load more" }).click();
    await page.locator('[data-k2-part="Failed"]').waitFor();
    expect(await page.locator(".fp-entries").innerHTML()).not.toContain("Report.txt");
    await page.locator('[data-k2-part="Failed"]').getByRole("button", { name: "Retry", exact: true }).click();
    await page.getByText("Fresh.txt", { exact: true }).waitFor();
    expect(reads).toHaveLength(3);
    expect(reads.slice(1).every((url) => !new URL(url).searchParams.has("after"))).toBe(true);
  } finally {
    await page.close();
  }
}, 60_000);

test("a download stays busy when an invalid pagination cursor replaces the folder rows", async () => {
  const page = await open("share");
  let releaseDownload = () => {};
  let releaseRead = () => {};
  const pendingDownload = new Promise<void>((resolve) => {
    releaseDownload = resolve;
  });
  const pendingRead = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  try {
    const downloads: string[] = [];
    const reads: string[] = [];
    await page.route("**/share/filesv2/s/test-token/api/download", async (route) => {
      downloads.push(route.request().postDataJSON().path);
      await pendingDownload;
      await route.fulfill({ status: 503, json: { code: "unavailable", message: "Offline" } });
    });
    await page.route("**/share/filesv2/s/test-token/api?*", async (route) => {
      reads.push(route.request().url());
      if (new URL(route.request().url()).searchParams.has("after")) {
        await route.fulfill({ status: 409, json: { code: "cursor_invalid", message: "List changed" } });
      } else {
        await pendingRead;
        await route.fulfill({
          json: { path: "", items: [{ path: "Report.txt", name: "Report.txt", directory: false, size: 1200 }], next: null },
        });
      }
    });
    const download = page.getByRole("button", { name: "Download Report.txt" });
    const original = await download.elementHandle();
    await download.click();
    expect(await download.getAttribute("aria-busy")).toBe("true");
    const restarted = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return url.pathname === "/share/filesv2/s/test-token/api" && !url.searchParams.has("after");
    });
    await page.getByRole("button", { name: "Load more" }).click();
    await restarted;
    await page.locator(".fp-row[data-loading]").first().waitFor();
    releaseRead();
    await download.waitFor();
    expect(await original!.evaluate((node) => node.isConnected)).toBe(false);
    expect(reads).toHaveLength(2);
    expect(new URL(reads[1]!).searchParams.has("after")).toBe(false);
    expect(await download.getAttribute("aria-busy")).toBe("true");
    await download.click({ force: true });
    await settled(page);
    expect(downloads).toEqual(["Report.txt"]);
    releaseDownload();
    await page.getByText("The download could not be prepared.", { exact: true }).waitFor();
  } finally {
    releaseRead();
    releaseDownload();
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

test.each([1440, 390])(
  "download busy state and one failure toast retry exactly the pressed file (%s)",
  async (width) => {
    const page = await open("share", width);
    try {
      let calls = 0;
      const gate = responseGate();
      await page.route("**/share/filesv2/s/test-token/api/download", async (route) => {
        calls++;
        expect(route.request().postDataJSON()).toEqual({ path: "Report.txt" });
        await gate.hold();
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
      await shot(page, "download-busy", width);
      await gate.release();
      await page.getByText("The download could not be prepared.", { exact: true }).waitFor();
      expect(await page.locator('[data-k2-part="Toast"]').count()).toBe(1);
      await shot(page, "download-failure", width);
      await page.getByRole("button", { name: "Try again" }).click();
      await page.waitForFunction(
        () => document.querySelector('button[aria-label="Download Report.txt"]')?.getAttribute("aria-busy") === "true",
      );
      expect(calls).toBe(2);
      await gate.release();
    } finally {
      await page.close();
    }
  },
  60_000,
);

test.each([1440, 390])(
  "inbox name retries keep the compact failure strip and loaded rows (%s)",
  async (width) => {
    const page = await open("inbox", width);
    const gates = Array.from({ length: 3 }, () => {
      let release = () => {};
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { promise, release };
    });
    try {
      let calls = 0;
      await page.route("**/share/filesv2/inbox/test-token/api?*", async (route) => {
        const call = calls++;
        await gates[call]!.promise;
        await route.fulfill(
          call === 1
            ? { status: 503, json: { code: "unavailable", message: "Names offline" } }
            : { json: { uploadedNames: [call === 0 ? "Second.pdf" : "Recovered.pdf"], next: "more" } },
        );
      });
      expect(hydrationReads.get(page)).toEqual([]);
      expect(calls).toBe(0);
      const names = page.getByRole("region", { name: "Received file names" });
      const loadedRows = await names
        .locator(".fp-row")
        .evaluateAll((nodes) => nodes.map((node) => ({ height: node.getBoundingClientRect().height, text: "", mark: 32 })));
      await page.getByRole("button", { name: "Load more" }).click();
      await names.locator(".fp-row[data-loading]").first().waitFor();
      expect(await names.getByText("Receipt.pdf", { exact: true }).count()).toBe(1);
      expect(await names.locator(".fp-row[data-loading]:visible").count()).toBe(2);
      const pendingRows = await names.locator(".fp-row[data-loading]").evaluateAll((nodes) =>
        nodes.map((node) => ({
          height: node.getBoundingClientRect().height,
          text: node.textContent?.trim(),
          mark: node.querySelector(".fp-mark")!.getBoundingClientRect().width,
        })),
      );
      expect(pendingRows).toEqual(loadedRows);
      expect(await names.locator(".fp-row[data-loading]").getByRole("button").count()).toBe(0);
      gates[0]!.release();
      await names.getByText("Second.pdf", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Load more" }).click();
      await names.locator(".fp-row[data-loading]").first().waitFor();
      expect(await names.locator(".fp-row[data-loading]:visible").count()).toBe(1);
      gates[1]!.release();
      const notice = page.locator('[data-k2-part="Notice"][data-tone="bad"]');
      await notice.waitFor();
      await settled(page);
      const noticeBox = (await notice.boundingBox())!;
      const namesBox = (await names.boundingBox())!;
      expect(Math.abs(noticeBox.x - namesBox.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(noticeBox.x + noticeBox.width - namesBox.x - namesBox.width)).toBeLessThanOrEqual(1);
      expect(await page.locator('[data-k2-part="Failed"]').count()).toBe(0);
      const strip = await notice.elementHandle();
      const receipt = await names.getByText("Receipt.pdf", { exact: true }).elementHandle();
      const height = (await notice.boundingBox())!.height;
      const rowsHeight = (await names.boundingBox())!.height;
      await shot(page, "inbox-names-failure", width);
      const retried = page.waitForRequest("**/share/filesv2/inbox/test-token/api?*");
      const retry = notice.getByRole("button", { name: "Try again" });
      await retry.focus();
      await retry.press("Enter");
      await retried;
      await settled(page);
      expect(await retry.isEnabled()).toBe(true);
      expect(await retry.evaluate((node) => node === document.activeElement)).toBe(true);
      expect(await strip!.evaluate((node) => node.isConnected)).toBe(true);
      expect(await receipt!.evaluate((node) => node.isConnected)).toBe(true);
      expect(Math.abs((await notice.boundingBox())!.height - height)).toBeLessThanOrEqual(1);
      expect(Math.abs((await names.boundingBox())!.height - rowsHeight)).toBeLessThanOrEqual(1);
      expect(await names.locator(".fp-row[data-loading]").count()).toBe(0);
      await shot(page, "inbox-names-retry", width);
      gates[2]!.release();
      await names.getByText("Recovered.pdf", { exact: true }).waitFor();
      expect(calls).toBe(3);
      expect(await page.locator('[data-k2-part="Failed"]').count()).toBe(0);
      expect(await notice.count()).toBe(0);
    } finally {
      for (const gate of gates) gate.release();
      await page.close();
    }
  },
  60_000,
);
