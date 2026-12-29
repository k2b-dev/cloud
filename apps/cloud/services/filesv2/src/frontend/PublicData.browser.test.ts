import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import { withCoreStylesheet } from "@k2b/cloud/ssr/testing";
import type { Browser, Page, Request } from "playwright";
import { createComponent } from "solid-js";
import { Dynamic, renderToString } from "solid-js/web";
import { launchBrowser, pageErrors, settled, waitInPage } from "../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";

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
  const ui = resolve(import.meta.dir, "../../../../../../packages/ui");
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
    [resolve(import.meta.dir, "../styles/app.css"), resolve(import.meta.dir, "../../../../../../packages/cloud/src/styles/global.css")].map(
      (entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] }),
    ),
  );
  for (const sheet of stylesheets) if (!sheet.success) throw new AggregateError(sheet.logs, "Public frame styles failed");
  const styles = [
    "@layer properties, theme, base, components, utilities;",
    ...(await Promise.all(stylesheets.map((sheet) => sheet.outputs[0]!.text()))),
    await Bun.file(resolve(ui, "src/v2/v2.css")).text(),
  ].join("\n");
  const frames = new Map<string, string>();
  for (const state of ["share", "parallel", "picture", "inbox", "unlock"]) frames.set(state, await frame(state));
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
/**
 * Opens a state of the harness. With `more`, the first page says there is a next one, and the rows load it at once
 * (their end is in view), so `prepare` routes the API before the page exists.
 */
const open = async (state: string, width = 1440, more?: (page: Page) => Promise<unknown>) => {
  // None of these tests is about motion. The viewer's module arrives after the page and then fades in, which `settled`
  // would report as a page that keeps animating.
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  mountErrors.set(page, pageErrors(page));
  const reads: string[] = [];
  hydrationReads.set(page, reads);
  page.on("request", (request) => {
    if (request.method() === "GET" && request.url().includes("/share/filesv2/")) reads.push(request.url());
  });
  await more?.(page);
  await page.goto(`${server.url.href}?state=${state}${more ? "&more=1" : ""}`);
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

/**
 * What the entries say, to the eye and to assistive technology: their text and their labels. A placeholder row keeps the
 * list's own key of the row it stands for (an attribute the list places rows by), never its name.
 */
const said = (page: Page) =>
  page
    .locator(".fp-entries")
    .evaluate((node) =>
      [
        node.textContent ?? "",
        ...[...node.querySelectorAll("[aria-label], [alt], [title]")].flatMap((element) =>
          ["aria-label", "alt", "title"].map((name) => element.getAttribute(name) ?? ""),
        ),
      ].join(" "),
    );

/** The shared end of a windowed list: its loading rows while the next page comes, or its failure with a retry. */
const folderError = (page: Page) => page.locator('.fp-failed [data-k2-part="Failed"] .k2-state-text');
const listEnd = (page: Page) => page.locator(".fp-rows .k2-virtual-end");

test.each([1440, 390])(
  "public folder loads keep the current row count, and the next pages load at the end of the rows (%s)",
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
        (await page.locator(".fp-rows, .fp-path").allTextContents()).map((value) => value.replace(/Loading files…/g, "").trim()),
      ).toEqual([""]);
      // a folder that is still being read loads no further page
      expect(await listEnd(page).count()).toBe(0);
      expect(await said(page)).not.toContain("Report.txt");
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
      // the end of the rows is in view: the next page loads by itself, under the loaded rows, without a button
      await listEnd(page).locator(".k2-virtual-slot").first().waitFor();
      expect(await page.getByText("a.txt", { exact: true }).count()).toBe(1);
      // it loads in the shape of the rows: three rows as high as a file's, a sign's place on the rows' edge and two lines
      const placeholders = listEnd(page).locator(".k2-virtual-slot");
      expect(await placeholders.evaluateAll((slots) => slots.map((slot) => slot.getBoundingClientRect().height))).toEqual([57, 57, 57]);
      const sign = await page.locator(".fp-rows .k2-virtual-item .fp-mark").first().boundingBox();
      const lead = await placeholders.first().locator(".fp-mark").boundingBox();
      expect([lead!.x, lead!.width, lead!.height]).toEqual([sign!.x, sign!.width, sign!.height]);
      expect(await placeholders.first().locator('[data-k2-part="Loading.Lead"]').count()).toBe(1);
      expect(await placeholders.first().locator('[data-k2-part="Loading.Text"]').count()).toBe(2);
      expect(await page.getByRole("button", { name: "Load more" }).count()).toBe(0);
      await shot(page, "share-folder-load-more", width);
      reply = { path: "Docs", items: [{ path: "Docs/b.txt", name: "b.txt", size: 2, directory: false }], next: "next-2" };
      await gate.release();
      await page.getByText("b.txt", { exact: true }).waitFor();
      expect(new URL(requests[1]!).searchParams.get("after")).toBe("next");
      await listEnd(page).locator(".k2-virtual-slot").first().waitFor();
      reply = { path: "Docs", items: [{ path: "Docs/c.txt", name: "c.txt", size: 3, directory: false }], next: null };
      await gate.release();
      await page.getByText("c.txt", { exact: true }).waitFor();
      await settled(page);
      expect(new URL(requests[2]!).searchParams.get("after")).toBe("next-2");
      expect(await listEnd(page).count()).toBe(0);
      // three rows, each a file's slot of 57 px as before the list was windowed, the last without its line
      expect(
        await page
          .locator(".fp-rows .fp-row")
          .evaluateAll((rows) => rows.map((row) => [row.getBoundingClientRect().height, getComputedStyle(row).borderBottomWidth])),
      ).toEqual([
        [57, "1px"],
        [57, "1px"],
        [57, "0px"],
      ]);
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
      expect(await said(page)).not.toContain("c.txt");
      reply = { path: "", items: [], next: null };
      await gate.release();
      await page.getByText("This folder is empty.", { exact: true }).waitFor();
      expect(await page.locator('.fp-entries .k2-ill[data-name="folder"]').count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  60_000,
);

// The cursor reset reads the same folder again while its old rows, with their next cursor, still stand: the rows ask
// for no further page until the new first page has come (`hasMore` waits for the read).
test("a folder read again after a cursor reset shows no list end and asks for no next page while the read is held", async () => {
  const gate = responseGate();
  const after: string[] = [];
  let firstReads = 0;
  const page = await open("share", 1440, (page) =>
    page.route("**/share/filesv2/s/test-token/api?*", async (route) => {
      const cursor = new URL(route.request().url()).searchParams.get("after");
      if (cursor) {
        after.push(cursor);
        return route.fulfill({ status: 409, json: { code: "cursor_invalid", message: "Changed" } });
      }
      firstReads++;
      await gate.hold();
      await route.fulfill({ json: { path: "", items: [{ path: "fresh.txt", name: "fresh.txt", size: 1, directory: false }], next: null } });
    }),
  );
  try {
    await page.waitForFunction(() => document.querySelector(".fp-entries[aria-busy='true']") !== null);
    await settled(page);
    await settled(page);
    expect(after).toHaveLength(1);
    expect(firstReads).toBe(1);
    expect(await listEnd(page).count()).toBe(0);
    await gate.release();
    await page.getByText("fresh.txt", { exact: true }).waitFor();
    await page.getByText("This folder changed. Showing the first page again.").waitFor();
    await settled(page);
    expect(after).toHaveLength(1);
    expect(await listEnd(page).count()).toBe(0);
  } finally {
    gate.close();
    await page.close();
  }
});

test("a picture that fails keeps its place and the download, and loads again on request", async () => {
  let requests = 0;
  const page = await open("picture", 390, (tab) =>
    tab.route("**/api/preview?*", (route) => {
      requests++;
      return requests === 1
        ? route.fulfill({ status: 503, body: "" })
        : route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"/>' });
    }),
  );
  try {
    const failure = page.locator('.fp-preview [role="alert"]');
    await failure.waitFor({ timeout: 20_000 });
    await failure.getByRole("button", { name: "Try again" }).waitFor({ state: "visible" });
    expect(await page.getByRole("button", { name: "Download", exact: true }).isEnabled()).toBe(true);
    await failure.getByRole("button", { name: "Try again" }).click();
    await page.waitForFunction(() => document.querySelector<HTMLImageElement>(".fp-preview img")?.naturalWidth);
    expect(requests).toBe(2);
  } finally {
    await page.close();
  }
}, 30_000);

test("a public folder is there again after a reload, and Back and Forward move through the folders", async () => {
  const page = await open("share", 390);
  try {
    await page.route("**/share/filesv2/s/test-token/api?*", async (route) => {
      const path = new URL(route.request().url()).searchParams.get("path");
      await route.fulfill({ json: { path, items: path ? [] : [{ path: "Docs", name: "Docs", directory: true, size: 0 }], next: null } });
    });
    const docs = page.getByRole("button", { name: "Docs Folder" });
    const empty = page.getByText("This folder is empty.", { exact: true });
    const address = page.url();
    await docs.click();
    await empty.waitFor();
    // the address stays the public link itself, so a copied one opens at its top
    expect(page.url()).toBe(address);
    await page.reload();
    await empty.waitFor();
    await page.goBack();
    await docs.waitFor();
    await page.goForward();
    await empty.waitFor();
  } finally {
    await page.close();
  }
});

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
    expect(await page.locator('.fp-entries .k2-ill[data-name="folder"]').count()).toBe(1);
    const requested = page.waitForRequest("**/share/filesv2/s/test-token/api?*");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await requested;
    expect(await page.locator(".fp-row[data-loading]").count()).toBe(1);
    expect(await page.locator(".fp-entries").textContent()).not.toContain("This folder is empty.");
    expect(await page.locator('.fp-entries .k2-ill[data-name="folder"]').count()).toBe(0);
    expect(await page.locator(".fp-entries").getByRole("status").count()).toBe(1);
    await gate.release();
    await page.getByText("This folder is empty.", { exact: true }).waitFor();
    expect(await page.locator('.fp-entries .k2-ill[data-name="folder"]').count()).toBe(1);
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
    await page.locator('[data-k2-part="Toast"]').getByText("The download could not be prepared.", { exact: true }).waitFor();
    expect(await page.locator('[data-k2-part="Toast"]').count()).toBe(1);
    await page.getByRole("button", { name: "Try again" }).click();
    await retried;
    expect(paths).toEqual(["Report.txt", "Report.txt"]);
    await readGate.release();
    await folderError(page).waitFor();
    expect(await folderError(page).innerText()).toBe("Folder offline Retry");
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
            : requests.length === 2
              ? { json: { path: "", items: [{ path: "Report.txt", name: "Report.txt", size: 1, directory: false }], next: "next" } }
              : { json: { path: "", items: [{ path: "Later.txt", name: "Later.txt", size: 1, directory: false }], next: null } },
        );
      });
      await page.getByRole("button", { name: "Docs Folder" }).click();
      await folderError(page).waitFor();
      expect(await folderError(page).innerText()).toBe("Folder offline Retry");
      expect(await page.locator('[data-k2-part="Failed"]').count()).toBe(1);
      expect(await page.getByText("Report.txt", { exact: true }).count()).toBe(0);
      expect(await listEnd(page).count()).toBe(0);
      await shot(page, "share-folder-failed", width);
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page.getByText("Report.txt", { exact: true }).waitFor();
      // the working folder goes on from its own first page
      await page.getByText("Later.txt", { exact: true }).waitFor();
      expect(requests).toHaveLength(3);
      expect(new URL(requests[0]!).searchParams.get("path")).toBe("Docs");
      expect(new URL(requests[1]!).searchParams.get("path")).toBe("");
      expect(requests.map((request) => new URL(request).searchParams.get("after"))).toEqual([null, null, "next"]);
    } finally {
      await page.close();
    }
  },
  60_000,
);

test.each([1440, 390])(
  "a failed folder keeps Back in its loaded position and centers its illustration and retry (%s)",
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
      await folderError(page).waitFor();
      expect(await folderError(page).innerText()).toBe("Folder offline Retry");
      await settled(page);
      expect(await page.getByRole("button", { name: "Back", exact: true }).boundingBox()).toEqual(back);
      const image = await page.locator('[data-k2-part="Failed"] > .k2-ill[data-name="error"]').boundingBox();
      const sentence = await folderError(page).boundingBox();
      const center = rows!.x + rows!.width / 2;
      for (const box of [image, sentence]) {
        expect(Math.abs(box!.x + box!.width / 2 - center)).toBeLessThan(1);
      }
      expect(await folderError(page).getByRole("button", { name: "Retry" }).count()).toBe(1);
      expect(await page.locator(".fp-rows").count()).toBe(0);
    } finally {
      await page.close();
    }
  },
  60_000,
);

test.each([1440, 390])(
  "a failed next page keeps the loaded rows and retries at the end of the list (%s)",
  async (width) => {
    const gate = responseGate();
    let calls = 0;
    const page = await open("share", width, (page) =>
      page.route("**/share/filesv2/s/test-token/api?*", async (route) => {
        if (++calls === 1) return route.fulfill({ status: 503, json: { code: "unavailable", message: "More files offline" } });
        await gate.hold();
        await route.fulfill({
          json: { path: "", items: [{ path: "Later.txt", name: "Later.txt", size: 1, directory: false }], next: null },
        });
      }),
    );
    try {
      const failed = listEnd(page).locator('[data-k2-part="Failed"]');
      await failed.waitFor();
      await settled(page);
      const row = await page.getByText("Report.txt", { exact: true }).elementHandle();
      // one failure: the list's end, no notice of the page's own
      expect(await page.locator('[data-k2-part="Notice"][data-tone="bad"]').count()).toBe(0);
      await shot(page, "share-more-failed", width);
      await failed.getByRole("button").click();
      await listEnd(page).locator(".k2-virtual-slot").first().waitFor();
      expect(await row!.evaluate((node) => node.isConnected)).toBe(true);
      await gate.release();
      await page.getByText("Later.txt", { exact: true }).waitFor();
      expect(await listEnd(page).count()).toBe(0);
      expect(calls).toBe(2);
    } finally {
      gate.close();
      await page.close();
    }
  },
  60_000,
);

test("failed cursor recovery never restores invalid rows and retries only the first page", async () => {
  const reads: string[] = [];
  const page = await open("share", 1440, (page) =>
    page.route("**/share/filesv2/s/test-token/api?*", async (route) => {
      reads.push(route.request().url());
      if (reads.length === 1) return route.fulfill({ status: 409, json: { code: "cursor_invalid", message: "Changed" } });
      if (reads.length === 2) return route.fulfill({ status: 503, json: { code: "unavailable", message: "Recovery offline" } });
      await route.fulfill({ json: { path: "", items: [{ path: "Fresh.txt", name: "Fresh.txt", size: 1, directory: false }], next: null } });
    }),
  );
  try {
    // the folder's own failure, not the end of a list that no longer stands
    const failed = page.locator('.fp-failed [data-k2-part="Failed"]');
    await failed.waitFor();
    expect(await page.locator(".fp-entries").innerHTML()).not.toContain("Report.txt");
    await failed.getByRole("button", { name: "Retry", exact: true }).click();
    await page.getByText("Fresh.txt", { exact: true }).waitFor();
    expect(reads).toHaveLength(3);
    expect(new URL(reads[0]!).searchParams.get("after")).toBe("next-page");
    expect(reads.slice(1).every((url) => !new URL(url).searchParams.has("after"))).toBe(true);
  } finally {
    await page.close();
  }
}, 60_000);

test("a download stays busy when an invalid pagination cursor replaces the folder rows", async () => {
  let releaseDownload = () => {};
  let releaseRead = () => {};
  const pendingDownload = new Promise<void>((resolve) => {
    releaseDownload = resolve;
  });
  const pendingRead = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const nextPage = responseGate();
  const downloads: string[] = [];
  const reads: string[] = [];
  const page = await open("share", 1440, async (page) => {
    await page.route("**/share/filesv2/s/test-token/api/download", async (route) => {
      downloads.push(route.request().postDataJSON().path);
      await pendingDownload;
      await route.fulfill({ status: 503, json: { code: "unavailable", message: "Offline" } });
    });
    await page.route("**/share/filesv2/s/test-token/api?*", async (route) => {
      reads.push(route.request().url());
      if (new URL(route.request().url()).searchParams.has("after")) {
        await nextPage.hold();
        await route.fulfill({ status: 409, json: { code: "cursor_invalid", message: "List changed" } });
      } else {
        await pendingRead;
        await route.fulfill({
          json: { path: "", items: [{ path: "Report.txt", name: "Report.txt", directory: false, size: 1200 }], next: null },
        });
      }
    });
  });
  try {
    // the next page is under way (its end is in view) while the visitor starts a download
    await listEnd(page).locator(".k2-virtual-slot").first().waitFor();
    const download = page.getByRole("button", { name: "Download Report.txt" });
    const original = await download.elementHandle();
    await download.click();
    expect(await download.getAttribute("aria-busy")).toBe("true");
    const restarted = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return url.pathname === "/share/filesv2/s/test-token/api" && !url.searchParams.has("after");
    });
    await nextPage.release();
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
    await page.locator('[data-k2-part="Toast"]').getByText("The download could not be prepared.", { exact: true }).waitFor();
  } finally {
    nextPage.close();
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
    const leasePath = (request: Request) =>
      new URL(request.url()).pathname === "/share/filesv2/s/test-token/api/download" ? request.postDataJSON().path : undefined;
    page.on("request", (request) => {
      const path = leasePath(request);
      if (path) paths.push(path);
    });
    await page.route("**/share/filesv2/s/test-token/api/download", async (route) => {
      await pending;
      await route.fulfill({ status: 503, json: { code: "unavailable", message: "Offline" } });
    });
    // A click returns before the page has sent its request. No answer is given until both are here.
    const both = Promise.all(["Report.txt", "Invoice.txt"].map((path) => page.waitForRequest((request) => leasePath(request) === path)));
    await page.getByRole("button", { name: "Download Report.txt" }).click();
    await page.getByRole("button", { name: "Download Invoice.txt" }).click();
    await both;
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
      const requested = page.waitForRequest("**/share/filesv2/s/test-token/api/download");
      await download.click();
      await requested;
      await page.waitForFunction(
        () => document.querySelector('button[aria-label="Download Report.txt"]')?.getAttribute("aria-busy") === "true",
      );
      expect(await page.getByRole("button", { name: "Download all as ZIP" }).getAttribute("aria-busy")).toBeNull();
      await download.click({ force: true });
      await settled(page);
      expect(calls).toBe(1);
      await shot(page, "download-busy", width);
      await gate.release();
      await page.locator('[data-k2-part="Toast"]').getByText("The download could not be prepared.", { exact: true }).waitFor();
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
  "inbox names load their next pages at the end of the list, and a failed page keeps the loaded rows (%s)",
  async (width) => {
    const gates = [responseGate(), responseGate(), responseGate()];
    let calls = 0;
    const page = await open("inbox", width, (page) =>
      page.route("**/share/filesv2/inbox/test-token/api?*", async (route) => {
        const call = calls++;
        await gates[call]!.hold();
        await route.fulfill(
          call === 1
            ? { status: 503, json: { code: "unavailable", message: "Names offline" } }
            : { json: { uploadedNames: [call === 0 ? "Second.pdf" : "Recovered.pdf"], next: call === 0 ? "more" : null } },
        );
      }),
    );
    try {
      const names = page.getByRole("region", { name: "Received file names" });
      const end = names.locator(".k2-virtual-end");
      // the end of the names is in view: the next page loads by itself, under the loaded rows, without a button
      await end.locator(".k2-virtual-slot").first().waitFor();
      expect(await names.getByText("Receipt.pdf", { exact: true }).count()).toBe(1);
      expect(await page.getByRole("button", { name: "Load more" }).count()).toBe(0);
      expect(
        await names
          .locator(".k2-virtual-item .fp-row")
          .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height))),
      ).toEqual([53, 53]);
      // it loads in the shape of the names: three rows as high as a name, a sign's place on the rows' edge and one line
      const placeholders = end.locator(".k2-virtual-slot");
      expect(await placeholders.evaluateAll((slots) => slots.map((slot) => slot.getBoundingClientRect().height))).toEqual([53, 53, 53]);
      const sign = await names.locator(".k2-virtual-item .fp-mark").first().boundingBox();
      const lead = await placeholders.first().locator(".fp-mark").boundingBox();
      expect([lead!.x, lead!.width, lead!.height]).toEqual([sign!.x, sign!.width, sign!.height]);
      expect(await placeholders.first().locator('[data-k2-part="Loading.Text"]').count()).toBe(1);
      await gates[0]!.release();
      await names.getByText("Second.pdf", { exact: true }).waitFor();
      // the next one fails: the list's end says so with its retry, the rows stay, and no notice of the page's own
      await gates[1]!.release();
      const failed = end.locator('[data-k2-part="Failed"]');
      await failed.waitFor();
      await settled(page);
      const receipt = await names.getByText("Receipt.pdf", { exact: true }).elementHandle();
      expect(await page.locator('[data-k2-part="Notice"][data-tone="bad"]').count()).toBe(0);
      await shot(page, "inbox-names-failure", width);
      await failed.getByRole("button").click();
      await end.locator(".k2-virtual-slot").first().waitFor();
      await gates[2]!.release();
      await names.getByText("Recovered.pdf", { exact: true }).waitFor();
      expect(await receipt!.evaluate((node) => node.isConnected)).toBe(true);
      expect(calls).toBe(3);
      expect(await end.count()).toBe(0);
      expect(await page.locator('[data-k2-part="Failed"]').count()).toBe(0);
    } finally {
      for (const gate of gates) gate.close();
      await page.close();
    }
  },
  60_000,
);
