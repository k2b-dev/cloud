import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, pageErrors, settled, waitInPage } from "../../../../ui/test/browser";

// The deeds of the Files administration with its islands running: what each sends, and what it asks first. The
// pictures of every state are FilesAdmin.browser.test.ts.
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let sent: { method: string; path: string; body: unknown }[] = [];
beforeAll(async () => {
  const ui = resolve(import.meta.dir, "../../../../ui");
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const built = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "FilesAdmin.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    splitting: true,
    naming: { entry: "entry.js", chunk: "chunk-[hash].js" },
    plugins: [
      {
        name: "files-admin-fixture",
        setup(builder) {
          // This manually rendered fixture has no SSR page swap. Isolate Dialog's focus return from a document reload.
          builder.onResolve({ filter: /^@k2b\/ssr\/nav$/ }, ({ importer }) =>
            importer.endsWith("/Machines.tsx") ? { path: "machine-refresh", namespace: "fixture" } : undefined,
          );
          builder.onLoad({ filter: /^machine-refresh$/, namespace: "fixture" }, () => ({
            contents: 'export const refreshCurrentPath = () => Promise.resolve("refreshed");',
            loader: "js",
          }));
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "Files admin fixture build failed");
  const assets = new Map(await Promise.all(built.outputs.map(async (asset) => [basename(asset.path), await asset.arrayBuffer()] as const)));
  // the plugin belongs to Cloud, as in the other browser tests
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", resolve(import.meta.dir, "../../../../cloud")))).default;
  const css = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../../styles.css")], plugins: [tailwind] });
  if (!css.success) throw new AggregateError(css.logs, "Files admin styles failed");
  const styles =
    (await css.outputs[0]!.text()) +
    (await Bun.file(resolve(import.meta.dir, "../../../../ui/src/v2/v2.css")).text()) +
    (await Bun.file(resolve(import.meta.dir, "../../styles/admin.port.css")).text());
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/styles.css") return new Response(styles, { headers: { "Content-Type": "text/css" } });
      if (url.pathname.startsWith("/ui/")) return new Response(Bun.file(resolve(ui, "dist", url.pathname.slice(4))));
      if (url.pathname.startsWith("/api/")) {
        sent.push({
          method: request.method,
          path: url.pathname,
          body: request.method === "GET" ? null : await request.json().catch(() => null),
        });
        return Response.json({ id: "op", state: "complete", path: "" });
      }
      const asset = assets.get(url.pathname.slice(1));
      if (asset) return new Response(asset, { headers: { "Content-Type": "application/javascript" } });
      return new Response(
        `<!doctype html><html lang="de" class="light"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/ui/plex.css"><link rel="stylesheet" href="/ui/tabler.css"><link rel="stylesheet" href="/styles.css"></head><body class="k2b-ui" style="margin:0;height:100vh"><script id="cloud-shell-data" type="application/json">{"cloudOrigin":"https://cloud.example.org"}</script><div id="app" class="k2-ui" data-k2-host-navigation style="display:flex;height:100%"></div><script type="module" src="/entry.js"></script></body></html>`,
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

const open = async (state: string) => {
  sent = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${server.url.href}?state=${state}`);
  await settled(page);
  return page;
};
const openVersions = async (page: Page, width: number) => {
  await page.setViewportSize({ width, height: 900 });
  await settled(page);
  if (width <= 640) {
    const file = page
      .locator(".fa-prow:visible")
      .filter({ has: page.locator("button.fa-open") })
      .first();
    await file.getByRole("button", { name: /^Aktionen für/ }).click();
    await page
      .getByText(/^Versionen von/)
      .filter({ visible: true })
      .first()
      .click();
  } else {
    const versions = page.getByRole("button", { name: /^Versionen von/, includeHidden: true }).first();
    await hoverInPlace(versions.locator("xpath=ancestor::tr"));
    await versions.click();
  }
};
const posted = (path: string) => sent.filter((request) => request.method !== "GET" && request.path === path);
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
  if (!process.env.FILESV2_DATA_SHOTS) return;
  mkdirSync(process.env.FILESV2_DATA_SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(process.env.FILESV2_DATA_SHOTS, `${name}-light-${width}.png`), fullPage: true });
};

for (const kind of ["grant", "create"] as const) {
  for (const ending of ["Escape", "Cancel", "save"] as const) {
    test.each(kind === "create" ? [1440] : [1440, 390])(
      `machine ${kind} returns focus to its opener after ${ending} (%s)`,
      async (width) => {
        const page = await open(kind === "create" ? "maschinen-liste" : "maschinen");
        const errors = pageErrors(page);
        try {
          await page.setViewportSize({ width, height: 900 });
          const opener = page.getByRole("button", { name: kind === "grant" ? "Zugriff erteilen" : "Maschinenablage", exact: true });
          await opener.focus();
          await opener.evaluate((element) => element.setAttribute("data-focus-target", ""));
          const original = await opener.elementHandle();
          await opener.press("Enter");
          const dialog = page.getByRole("dialog", { name: kind === "grant" ? "Zugriff erteilen" : "Neue Maschinenablage", exact: true });
          await dialog.waitFor();
          await settled(page);
          if (ending === "Escape") await page.keyboard.press("Escape");
          else if (ending === "Cancel") await dialog.getByRole("button", { name: "Abbrechen", exact: true }).click();
          else {
            await page.route("**/api/accounts/entities?*", (route) =>
              route.fulfill({
                json: {
                  items: [
                    {
                      kind: "service_account",
                      serviceAccount: { id: "focus-agent", name: "Focus Agent", kind: "agent", status: "active" },
                    },
                  ],
                },
              }),
            );
            await dialog.getByRole("button", { name: kind === "grant" ? "Wer" : "Agent", exact: true }).click();
            const search = page.getByRole("searchbox");
            await search.fill("Focus");
            await page.getByRole("option", { name: /Focus Agent/ }).click();
            await settled(page);
            const saved = page.waitForResponse(
              (response) => response.request().method() === "POST" && response.url().includes("/admin/machine-storage"),
            );
            await dialog.getByRole("button", { name: kind === "grant" ? "Zugriff erteilen" : "Ablage erstellen", exact: true }).click();
            await saved;
          }
          await dialog.waitFor({ state: "hidden" });
          await settled(page);
          await waitInPage(
            page,
            "machine dialog returns focus to its opening button",
            () => document.activeElement === document.querySelector("[data-focus-target]"),
          );
          expect(await original!.evaluate((element) => element === document.activeElement)).toBe(true);
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      },
      60_000,
    );
  }
}

test.each([1440, 390])(
  "activity label retries keep the compact failure strip and loaded rows (%s)",
  async (width) => {
    const page = await open("aktivitaet-label-fehler");
    const gates = Array.from({ length: 2 }, () => {
      let release = () => {};
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { promise, release };
    });
    try {
      await page.setViewportSize({ width, height: 900 });
      const rows = page.locator(width === 1440 ? "table" : ".fa-prow").first();
      const original = await rows.elementHandle();
      const notice = page.locator('[data-k2-part="Notice"][data-tone="bad"]');
      await notice.waitFor();
      const strip = await notice.elementHandle();
      const height = (await notice.boundingBox())!.height;
      const rowsHeight = (await rows.boundingBox())!.height;
      expect(await page.locator('[data-k2-part="Failed"]').count()).toBe(0);
      let reads = 0;
      await page.route("**/api/filesv2/admin/activity/bases*", async (route) => {
        const read = reads++;
        await gates[read]!.promise;
        const items = (new URL(route.request().url()).searchParams.get("bindingIds") ?? "").split(",").map((bindingId) => ({
          id: `cloud:groups:${bindingId}`,
          bindingId,
          area: "cloud",
          kind: "groups",
          name: "recovered",
          displayName: "Wiederhergestellte Ablage",
          root: "cloud",
          path: "groups/recovered",
        }));
        await route.fulfill(
          read === 0 ? { status: 503, json: { code: "unavailable", message: "Offline" } } : { json: { items, next: null } },
        );
      });
      for (const read of [0, 1]) {
        const requested = page.waitForRequest("**/api/filesv2/admin/activity/bases*");
        const answered = page.waitForResponse("**/api/filesv2/admin/activity/bases*");
        const retry = notice.getByRole("button", { name: "Erneut versuchen" });
        await retry.focus();
        await retry.press("Enter");
        await requested;
        await settled(page);
        expect(await retry.isEnabled()).toBe(true);
        expect(await retry.evaluate((node) => node === document.activeElement)).toBe(true);
        expect(await strip!.evaluate((node) => node.isConnected)).toBe(true);
        expect(await original!.evaluate((node) => node.isConnected)).toBe(true);
        expect(await rows.textContent()).toContain("Ansicht Front Eiche.jpg");
        expect(await page.locator('[data-k2-part="Loading"]:visible').count()).toBe(0);
        expect(Math.abs((await notice.boundingBox())!.height - height)).toBeLessThanOrEqual(1);
        expect(Math.abs((await rows.boundingBox())!.height - rowsHeight)).toBeLessThanOrEqual(1);
        await shot(page, "activity-labels-retry", width);
        gates[read]!.release();
        await (await answered).finished();
        await settled(page);
        if (read === 0) {
          await shot(page, "activity-labels-failure", width);
        }
      }
      await notice.waitFor({ state: "hidden" });
      expect(reads).toBe(2);
      expect(await rows.textContent()).toContain("Wiederhergestellte Ablage");
    } finally {
      for (const gate of gates) gate.release();
      await page.close();
    }
  },
  60_000,
);

test.each([1440, 390])(
  "version refresh retries keep the compact failure strip and loaded rows (%s)",
  async (width) => {
    const page = await open("ablagen-inhalt");
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      let reads = 0;
      await page.route("**/api/filesv2/admin/versions*", async (route) => {
        if (route.request().method() === "DELETE") {
          await route.fulfill({ json: { deleted: true } });
          return;
        }
        reads++;
        if (reads === 1) {
          await route.fulfill({
            json: [{ id: "v1", created: "2026-11-29T12:00:00Z", size: 42, pinned: false, comment: "Alte Fassung", author: "Mira" }],
          });
        } else if (reads === 2) {
          await route.fulfill({ status: 503, json: { code: "unavailable", message: "Offline" } });
        } else {
          await pending;
          await route.fulfill({ json: [] });
        }
      });
      const loaded = page.waitForResponse("**/api/filesv2/admin/versions*");
      await openVersions(page, width);
      await loaded;
      const dialog = page.getByRole("dialog", { name: "Versionen", exact: true });
      await dialog.getByRole("cell", { name: /Alte Fassung/ }).waitFor();
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      await shot(page, "versions-loaded", width);
      const row = await dialog.getByRole("cell", { name: /Alte Fassung/ }).elementHandle();
      await dialog.getByRole("button", { name: /^Version vom/ }).click();
      await dialog.getByRole("textbox").fill((await dialog.locator(".k2-fact-value[data-mono]").textContent())!);
      await dialog.getByRole("button", { name: "Endgültig löschen", exact: true }).click();
      const notice = dialog.locator('[data-k2-part="Notice"][data-tone="bad"]');
      await notice.waitFor();
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      const table = dialog.locator("table");
      expect(await notice.textContent()).toContain("Die Versionen konnten nicht geladen werden.");
      const textShape = await table.evaluate((node) => ({
        width: node.getBoundingClientRect().width,
        available:
          node.parentElement!.clientWidth -
          Number.parseFloat(getComputedStyle(node.parentElement!).paddingLeft) -
          Number.parseFloat(getComputedStyle(node.parentElement!).paddingRight),
        cells: [...node.querySelectorAll("th:not(:last-child), tbody td:not(:last-child)")].map((cell) => {
          const range = document.createRange();
          range.selectNodeContents(cell);
          const box = range.getBoundingClientRect();
          return { text: cell.textContent, fits: box.width <= cell.clientWidth, height: box.height };
        }),
      }));
      expect(textShape.width).toBeLessThanOrEqual(textShape.available + 1);
      expect(textShape.cells.every((cell) => cell.fits)).toBe(true);
      // The port keeps date, size and comment on one text line; on the phone a row takes two (comment over author).
      expect(textShape.cells.every((cell) => cell.height <= (width < 1024 ? 37 : 21))).toBe(true);
      const strip = await notice.elementHandle();
      const height = (await notice.boundingBox())!.height;
      expect(await dialog.locator('[data-k2-part="Failed"]').count()).toBe(0);
      await shot(page, "versions-refresh-failure", width);
      const requested = page.waitForRequest("**/api/filesv2/admin/versions*");
      const retry = notice.getByRole("button", { name: "Erneut versuchen" });
      await retry.focus();
      await retry.press("Enter");
      await requested;
      await settled(page);
      expect(await retry.isEnabled()).toBe(true);
      expect(await retry.evaluate((node) => node === document.activeElement)).toBe(true);
      expect(await strip!.evaluate((node) => node.isConnected)).toBe(true);
      expect(await row!.evaluate((node) => node.isConnected)).toBe(true);
      expect(await dialog.locator('[data-k2-part="Loading"]').count()).toBe(0);
      expect(Math.abs((await notice.boundingBox())!.height - height)).toBeLessThanOrEqual(1);
      await shot(page, "versions-refresh-retry", width);
      release();
      await notice.waitFor({ state: "hidden" });
      expect(reads).toBe(3);
    } finally {
      release();
      await page.close();
    }
  },
  60_000,
);

test.each([1440, 390])(
  "older activity failures keep the strip, focus and loaded rows during retry (%s)",
  async (width) => {
    const page = await open("aktivitaet-grenzen");
    const gate = responseGate();
    try {
      await page.setViewportSize({ width, height: 900 });
      let calls = 0;
      await page.route("**/api/filesv2/activity?*", async (route) => {
        if (++calls === 1) return route.fulfill({ status: 503, json: { code: "unavailable", message: "Offline" } });
        await gate.hold();
        await route.fulfill({
          json: {
            items: [],
            next: null,
            visibleCount: 0,
            batches: [],
            exhausted: true,
            scanLimitReached: false,
            searchLimitReached: false,
          },
        });
      });
      const row = await page
        .locator(width === 1440 ? "tbody tr:not([data-day])" : ".fa-prow")
        .first()
        .elementHandle();
      await page.getByRole("button", { name: "Ältere Einträge laden" }).click();
      const notice = page.locator('[data-k2-part="Notice"][data-tone="bad"]');
      await notice.waitFor();
      await settled(page);
      const strip = await notice.elementHandle();
      const height = (await notice.boundingBox())!.height;
      const retry = notice.getByRole("button", { name: "Erneut versuchen" });
      await retry.focus();
      await retry.press("Enter");
      await page
        .locator(width === 1440 ? "tbody tr[data-loading]" : ".fa-prow[data-loading]")
        .first()
        .waitFor();
      await settled(page);
      expect(await strip!.evaluate((node) => node.isConnected)).toBe(true);
      expect(await row!.evaluate((node) => node.isConnected)).toBe(true);
      expect(await retry.isEnabled()).toBe(true);
      expect(await retry.evaluate((node) => node === document.activeElement)).toBe(true);
      expect((await notice.boundingBox())!.height).toBe(height);
      await gate.release();
      await notice.waitFor({ state: "hidden" });
      expect(calls).toBe(2);
    } finally {
      gate.close();
      await page.close();
    }
  },
  60_000,
);

test("a failed server activity read waits for Retry and reports a failed retry in place", async () => {
  const page = await open("aktivitaet-fehler");
  const gate = responseGate();
  try {
    expect(sent).toEqual([]);
    await page.locator('[data-k2-part="Failed"]').waitFor();
    await page.route("**/api/filesv2/activity*", async (route) => {
      await gate.hold();
      await route.fulfill({ status: 503, json: { code: "unavailable", message: "Offline" } });
    });
    const request = page.waitForRequest("**/api/filesv2/activity*");
    await page.getByRole("button", { name: "Erneut versuchen" }).click();
    await request;
    await page.locator('table[aria-busy="true"]').waitFor();
    expect(await page.locator('[data-k2-part="Failed"]').count()).toBe(0);
    await gate.release();
    await page.locator('[data-k2-part="Failed"]').waitFor();
    const filterRequest = page.waitForRequest("**/api/filesv2/activity*");
    await page.getByRole("searchbox").fill("Another folder");
    await page.getByRole("searchbox").press("Enter");
    await filterRequest;
    await page.locator('table[aria-busy="true"]').waitFor();
    expect(await page.getByText("Noch keine Aktivität", { exact: true }).count()).toBe(0);
    await gate.release();
    expect(await page.getByRole("searchbox").count()).toBe(1);
  } finally {
    gate.close();
    await page.close();
  }
}, 60_000);

test.each([1440, 390])(
  "opening versions reserves its exact table rows without real values (%s)",
  async (width) => {
    const page = await open("ablagen-inhalt");
    const gate = responseGate();
    try {
      await page.route("**/api/filesv2/admin/versions*", async (route) => {
        await gate.hold();
        await route.fulfill({
          json: [{ id: "v1", created: "2026-11-29T12:00:00Z", size: 42, pinned: false, comment: "Alte Fassung", author: "Mira" }],
        });
      });
      await openVersions(page, width);
      const dialog = page.getByRole("dialog", { name: "Versionen", exact: true });
      await dialog.locator("table[data-loading]").waitFor();
      await settled(page);
      const table = dialog.locator("table");
      const before = (await table.boundingBox())!;
      for (const phase of ["first", "later"]) {
        expect(await table.locator("tbody").textContent()).toBe("");
        expect(await table.getByRole("button").count()).toBe(0);
        const shape = await table.evaluate((node) => {
          const content = node.closest(".fa-dlg")!.getBoundingClientRect();
          const heads = [...node.querySelectorAll("th")];
          return [...node.querySelectorAll("tbody td")].map((cell, index) => {
            const box = cell.getBoundingClientRect();
            const style = getComputedStyle(cell, "::after");
            const head = heads[index]!;
            const column = head.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(head);
            const text = range.getBoundingClientRect();
            const left = box.left + Number.parseFloat(style.left);
            const width = Number.parseFloat(style.width);
            return {
              left,
              right: left + width,
              width,
              height: Number.parseFloat(style.height),
              columnLeft: column.left,
              columnRight: column.right,
              textLeft: text.left,
              textRight: text.right,
              contentLeft: content.left,
              contentRight: content.right,
            };
          });
        });
        expect(shape).toHaveLength(4);
        for (const bar of shape) {
          expect(bar.left).toBeGreaterThanOrEqual(bar.columnLeft);
          expect(bar.right).toBeLessThanOrEqual(bar.columnRight);
          expect(bar.left).toBeGreaterThanOrEqual(bar.contentLeft);
          expect(bar.right).toBeLessThanOrEqual(bar.contentRight);
          expect(bar.width).toBeGreaterThan(0);
        }
        expect(shape[0]!.left).toBe(shape[0]!.textLeft);
        expect(shape[1]!.right).toBeCloseTo(shape[1]!.textRight, 3);
        expect(shape[2]!.left).toBe(shape[2]!.textLeft);
        expect(shape.slice(0, 3).every((bar) => bar.height === 10)).toBe(true);
        expect(shape[3]!.width).toBe(16);
        expect(shape[3]!.height).toBe(16);
        await shot(page, `versions-loading-${phase}`, width);
        await gate.release();
        await dialog.getByRole("cell", { name: /Alte Fassung/ }).waitFor();
        await settled(page);
        const sign = (await table.locator("tbody button .k2-icon").boundingBox())!;
        const actionCell = (await table.locator("tbody td").last().boundingBox())!;
        // Native first-load columns can round differently once data arrives; the sign's inset belongs to its column.
        expect(shape[3]!.columnRight - shape[3]!.right).toBeCloseTo(actionCell.x + actionCell.width - sign.x - sign.width, 3);
        expect((await table.boundingBox())!.height).toBe(before.height);
        if (phase === "first") {
          await dialog.getByRole("button", { name: "Schließen", exact: true }).last().click();
          await dialog.waitFor({ state: "hidden" });
          await openVersions(page, width);
          await dialog.locator("table[data-loading]").waitFor();
          await settled(page);
        }
      }
    } finally {
      gate.close();
      await page.close();
    }
  },
  60_000,
);

test.each([1440, 390])(
  "reopening versions preserves wrapped author heights without retaining its words (%s)",
  async (width) => {
    const page = await open("ablagen-inhalt");
    const gate = responseGate();
    try {
      await page.setViewportSize({ width, height: 900 });
      const author = "Mira Sommer aus der Abteilung für die gemeinsame Projektverwaltung ".repeat(4);
      let calls = 0;
      await page.route("**/api/filesv2/admin/versions*", async (route) => {
        if (calls++ > 0) await gate.hold();
        await route.fulfill({
          json: [{ id: "v1", created: "2026-11-29T12:00:00Z", size: 42, comment: "Alte Fassung", author, pinned: false }],
        });
      });
      await openVersions(page, width);
      const dialog = page.getByRole("dialog", { name: "Versionen", exact: true });
      await dialog.getByRole("cell", { name: /Alte Fassung/ }).waitFor();
      const table = dialog.locator("table");
      const row = table.locator("tbody tr");
      await settled(page);
      const loaded = await row.boundingBox();
      expect(loaded!.height).toBeGreaterThan(40);
      await dialog.getByRole("button", { name: "Schließen", exact: true }).last().click();
      await dialog.waitFor({ state: "hidden" });
      await openVersions(page, width);
      await dialog.locator("table[data-loading]").waitFor();
      await settled(page);
      expect(await row.boundingBox()).toEqual(loaded);
      expect(await table.innerHTML()).not.toContain("gemeinsame Projektverwaltung");
      expect(await table.locator("tbody").textContent()).toBe("");
      await gate.release();
      await dialog.getByRole("cell", { name: /Alte Fassung/ }).waitFor();
    } finally {
      gate.close();
      await page.close();
    }
  },
  60_000,
);

test("versions opened on a narrower screen do not retain the previous container width", async () => {
  const page = await open("ablagen-inhalt");
  const gate = responseGate();
  try {
    let calls = 0;
    await page.route("**/api/filesv2/admin/versions*", async (route) => {
      if (calls++ > 0) await gate.hold();
      await route.fulfill({
        json: [{ id: "v1", created: "2026-11-29T12:00:00Z", size: 42, comment: "Alte Fassung", author: "Mira", pinned: false }],
      });
    });
    await openVersions(page, 1440);
    const dialog = page.getByRole("dialog", { name: "Versionen", exact: true });
    await dialog.getByRole("cell", { name: /Alte Fassung/ }).waitFor();
    await dialog.getByRole("button", { name: "Schließen", exact: true }).last().click();
    await dialog.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 390, height: 900 });
    await openVersions(page, 390);
    const table = dialog.locator("table[data-loading]");
    await table.waitFor();
    await settled(page);
    const widths = await table.evaluate((node) => ({
      table: node.getBoundingClientRect().width,
      parent: node.parentElement!.getBoundingClientRect().width,
    }));
    expect(widths.table).toBeLessThanOrEqual(widths.parent);
    await gate.release();
    await dialog.getByRole("cell", { name: /Alte Fassung/ }).waitFor();
  } finally {
    gate.close();
    await page.close();
  }
}, 60_000);

// The rows measured in one layout never shape the pending rows of another: the phone's two-line rows are 52 px, the
// wide dialog's 40 px.
test.each([1024, 1440])(
  "versions measured on the phone and reopened wider reserve the wide rows (%s)",
  async (width) => {
    const page = await open("ablagen-inhalt");
    const gate = responseGate();
    try {
      await page.setViewportSize({ width: 390, height: 900 });
      let calls = 0;
      await page.route("**/api/filesv2/admin/versions*", async (route) => {
        if (calls++ > 0) await gate.hold();
        await route.fulfill({
          json: [
            { id: "v2", created: "2026-11-30T09:31:00Z", size: 42, comment: "Neue Fassung", author: "Mira", pinned: true },
            { id: "v1", created: "2026-11-29T12:00:00Z", size: 42, comment: "Alte Fassung", author: "Mira", pinned: false },
          ],
        });
      });
      await openVersions(page, 390);
      const dialog = page.getByRole("dialog", { name: "Versionen", exact: true });
      await dialog.getByRole("cell", { name: /Alte Fassung/ }).waitFor();
      await settled(page);
      await dialog.getByRole("button", { name: "Schließen", exact: true }).last().click();
      await dialog.waitFor({ state: "hidden" });
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      await openVersions(page, width);
      const table = dialog.locator("table");
      await dialog.locator("table[data-loading]").waitFor();
      await settled(page);
      const rows = () => table.locator("tbody tr").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
      const pending = await rows();
      const before = (await table.boundingBox())!.height;
      await gate.release();
      await dialog.getByRole("cell", { name: /Alte Fassung/ }).waitFor();
      await settled(page);
      expect({ rows: await rows(), table: (await table.boundingBox())!.height }).toEqual({ rows: pending, table: before });
    } finally {
      gate.close();
      await page.close();
    }
  },
  60_000,
);

// break-ui: a path wider than the phone wraps inside the dialog's edge; the table and the confirmation keep that edge.
test.each([1440, 390])(
  "versions show a long path inside the dialog's edge (%s)",
  async (width) => {
    const page = await open("ablagen-inhalt-lang");
    try {
      await page.setViewportSize({ width, height: 900 });
      await page.route("**/api/filesv2/admin/versions*", (route) =>
        route.fulfill({
          json: [
            {
              id: "v2",
              created: "2026-11-30T09:31:00Z",
              size: 248_000,
              pinned: true,
              comment: "Unterschrieben vom Kunden",
              author: "Mira",
            },
            { id: "v1", created: "2026-11-29T12:00:00Z", size: 231_000, pinned: false, comment: "Erste Fassung", author: "Mira" },
            {
              id: "v0",
              created: "2026-11-18T16:45:00Z",
              size: 1_240_000,
              pinned: true,
              comment: "Entwurf für die Abstimmung mit der Schreinerei",
              author: "Mira",
            },
          ],
        }),
      );
      await openVersions(page, width);
      const dialog = page.getByRole("dialog", { name: "Versionen", exact: true });
      await dialog.getByRole("cell", { name: /Erste Fassung/ }).waitFor();
      await settled(page);
      await shot(page, "versions-long-path", width);
      const path = (await dialog.locator(".k2-fact-value[data-mono]").textContent())!;
      expect(path).toBe(
        "homes/mira.sommer/Projekte/Kundenprojekte_2026_Nord/Kueche_Lindqvist_Umbau_Erdgeschoss_mit_Kochinsel_und_Speisekammer/Angebot_2026-118_Kueche_Lindqvist_Eiche_Front_final_v3_unterschrieben_und_gegengezeichnet.pdf",
      );
      const edge = width < 1024 ? 16 : 20;
      const geometry = () =>
        dialog.evaluate((node, edge) => {
          const box = node.getBoundingClientRect();
          const body = node.querySelector<HTMLElement>(".k2-dialog-body")!;
          const textBox = (element: Element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            return range.getBoundingClientRect();
          };
          // every box in the body stays inside the dialog: nothing is cut by a clipping box or scrolls sideways
          const outside = [...body.querySelectorAll<HTMLElement>("*")]
            .filter((element) => element.getClientRects().length > 0 && !element.closest(".fa-sr"))
            .filter((element) => {
              const rect = element.getBoundingClientRect();
              return rect.left < box.left - 0.5 || rect.right > box.right + 0.5;
            })
            .map((element) => element.className || element.tagName);
          // the words of the path, the lead and the first column stand on the dialog's text edge, at both ends
          const words = [
            body.querySelector(".k2-fact-value[data-mono]")!,
            body.querySelector(".k2-facts dt")!,
            body.querySelector(".k2-dialog-body > .k2-text")!,
            body.querySelector("thead th")!,
          ].map(textBox);
          return {
            outside,
            sideways: body.scrollWidth - body.clientWidth,
            page: document.documentElement.scrollWidth - window.innerWidth,
            starts: words.slice(1).map((rect) => Math.round(rect.left - box.left)),
            pathLines: Math.round(words[0]!.height / 16),
            pathEnd: Math.round(box.right - words[0]!.right),
            signEnd: Math.round(box.right - body.querySelector("tbody td:last-child .k2-icon")!.getBoundingClientRect().right),
          };
        }, edge);
      const shown = await geometry();
      expect(shown.outside).toEqual([]);
      expect(shown.sideways).toBe(0);
      expect(shown.page).toBeLessThanOrEqual(0);
      expect(shown.starts).toEqual([edge, edge, edge]);
      // the path is whole: it wraps onto more lines rather than being cut, and never reaches past the edge
      expect(shown.pathLines).toBeGreaterThan(1);
      expect(shown.pathEnd).toBeGreaterThanOrEqual(edge);
      expect(shown.signEnd).toBe(edge);
      // the confirmation asks for the same whole path and keeps the edge
      await dialog
        .getByRole("button", { name: /^Version vom/ })
        .last()
        .click();
      const confirm = dialog.getByRole("button", { name: "Endgültig löschen", exact: true });
      expect(await confirm.isDisabled()).toBe(true);
      await dialog.getByRole("textbox", { name: "Gib zur Bestätigung den vollständigen Pfad ein" }).fill(path);
      expect(await confirm.isEnabled()).toBe(true);
      await settled(page);
      const confirming = await geometry();
      expect(confirming.outside).toEqual([]);
      expect(confirming.sideways).toBe(0);
      expect(confirming.page).toBeLessThanOrEqual(0);
      await shot(page, "versions-long-path-delete", width);
    } finally {
      await page.close();
    }
  },
  60_000,
);

test.each([1440, 390])(
  "activity footers retain their boxes and remove every prior word during a source read (%s)",
  async (width) => {
    const page = await open("aktivitaet-grenzen");
    const gate = responseGate();
    try {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      const footers = page.locator(".fa-lfoot, .fa-lnote");
      expect(await footers.count()).toBe(2);
      const boxes = () =>
        footers.evaluateAll((nodes) =>
          nodes.map((node) => {
            const { x, y, width, height } = node.getBoundingClientRect();
            return { x, y, width, height };
          }),
        );
      const loaded = await boxes();
      await page.route("**/api/filesv2/activity*", async (route) => {
        await gate.hold();
        await route.fulfill({
          json: {
            items: [],
            next: null,
            visibleCount: 0,
            batches: [],
            exhausted: true,
            scanLimitReached: false,
            searchLimitReached: false,
          },
        });
      });
      const requested = page.waitForRequest("**/api/filesv2/activity*");
      await page.getByRole("searchbox").fill("Missing file");
      await page.getByRole("searchbox").press("Enter");
      await requested;
      await settled(page);
      expect(await footers.count()).toBe(2);
      expect(await boxes()).toEqual(loaded);
      expect(await footers.allTextContents()).toEqual(["", ""]);
      const markup = (await footers.evaluateAll((nodes) => nodes.map((node) => node.outerHTML))).join("");
      expect(markup).not.toContain("Ältere Einträge");
      expect(markup).not.toContain("200 Treffer");
      await gate.release();
      await page.getByText("Nichts gefunden", { exact: true }).waitFor();
    } finally {
      gate.close();
      await page.close();
    }
  },
  60_000,
);

const activityLoading = async (width: number) => {
  const page = await open("aktivitaet");
  const gate = responseGate();
  try {
    await page.setViewportSize({ width, height: 900 });
    await settled(page);
    expect(sent).toEqual([]);
    const selector = width === 1440 ? "table tbody tr:not([data-day]):visible" : ".fa-prow:visible";
    const block = page.locator(width === 1440 ? "table" : ".fa-pday:visible, .fa-prow:visible");
    const shape = () =>
      block.evaluateAll((nodes) =>
        nodes.map((node) => {
          const box = node.getBoundingClientRect();
          return { x: box.x, y: box.y, width: box.width, height: box.height };
        }),
      );
    const loaded = await shape();
    const slots = () =>
      page.locator(".fa-prow:visible :is(.fa-actor, .fa-l1, .fa-l2, .fa-time)").evaluateAll((nodes) =>
        nodes.map((node) => {
          const box = node.getBoundingClientRect();
          return { x: box.x, y: box.y, width: box.width, height: box.height };
        }),
      );
    const loadedSlots = await slots();
    await shot(page, "activity-loaded", width);
    const count = await page.locator(selector).count();
    const columns = await page.locator("table th").evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return { x: box.x, width: box.width };
      }),
    );
    await page.route("**/api/filesv2/activity*", async (route) => {
      await gate.hold();
      await route.fulfill({
        json: {
          items: [],
          next: null,
          visibleCount: 0,
          batches: [],
          exhausted: true,
          scanLimitReached: false,
          searchLimitReached: false,
        },
      });
    });
    const requested = page.waitForRequest("**/api/filesv2/activity*");
    await page.getByRole("searchbox").fill("Missing file");
    await page.getByRole("searchbox").press("Enter");
    await requested;
    await page.locator('table[aria-busy="true"]').waitFor({ state: "attached" });
    await settled(page);
    expect(await page.locator(selector).count()).toBe(count);
    expect(await page.locator(".fa").getByRole("status").count()).toBe(1);
    expect(await shape()).toEqual(loaded);
    expect(
      await page.locator("table th").evaluateAll((nodes) =>
        nodes.map((node) => {
          const box = node.getBoundingClientRect();
          return { x: box.x, width: box.width };
        }),
      ),
    ).toEqual(columns);
    expect(await page.locator("table tbody, .fa-prow[data-loading], .fa-lfoot, .fa-lnote").allTextContents()).toEqual(
      Array.from({ length: await page.locator("table tbody, .fa-prow[data-loading], .fa-lfoot, .fa-lnote").count() }, () => ""),
    );
    expect(await page.locator(".fa").innerHTML()).not.toContain("Ansicht Front Eiche.jpg");
    expect(await page.locator(".fa").innerHTML()).not.toContain("Mira Sommer");
    if (width === 390) {
      expect(await slots()).toEqual(loadedSlots);
      const rows = await page.locator(".fa-prow:visible").evaluateAll((nodes) =>
        nodes.map((node) => ({
          height: node.getBoundingClientRect().height,
          bars: [...node.querySelectorAll(".fa-l1, .fa-l2, .fa-time")].map((slot) => {
            const style = getComputedStyle(slot, "::after");
            return {
              width: Number.parseFloat(style.width),
              height: Number.parseFloat(style.height),
              left: Number.parseFloat(style.left),
              slotWidth: slot.getBoundingClientRect().width,
            };
          }),
          person: node.querySelector(".fa-actor[data-person]")
            ? {
                width: node.querySelector(".fa-actor")!.getBoundingClientRect().width,
                height: node.querySelector(".fa-actor")!.getBoundingClientRect().height,
                radius: getComputedStyle(node.querySelector(".fa-actor")!, "::after").borderRadius,
              }
            : null,
        })),
      );
      for (const row of rows) {
        expect(row.height).toBe(56);
        expect(row.bars).toHaveLength(3);
        expect(row.bars.every((bar) => bar.width > 0 && bar.height === 10)).toBe(true);
        // Computed-style decimals round the layout engine's 1/64 px coordinates.
        expect(row.bars[2]!.left + row.bars[2]!.width).toBeCloseTo(row.bars[2]!.slotWidth, 3);
        if (row.person) expect(row.person).toEqual({ width: 24, height: 24, radius: "50%" });
      }
    } else {
      const bars = await page.locator("table [data-day] td > span").evaluateAll((nodes) =>
        nodes.map((node) => ({
          visibility: getComputedStyle(node).visibility,
          width: Number.parseFloat(getComputedStyle(node, "::after").width),
          height: Number.parseFloat(getComputedStyle(node, "::after").height),
        })),
      );
      expect(bars.length).toBeGreaterThan(0);
      expect(bars.every((bar) => bar.visibility === "hidden" && bar.width > 0 && bar.height === 10)).toBe(true);
    }
    await shot(page, "activity-placeholders", width);
    await gate.release();
    await page.getByText("Nichts gefunden", { exact: true }).waitFor();
    expect(await page.locator("table[data-loading], .fa-prow[data-loading]").count()).toBe(0);
  } finally {
    gate.close();
    await page.close();
  }
};

test.each([1440, 390])(
  "activity source changes preserve port columns, groups and every row box while loading (%s)",
  (width) => activityLoading(width),
  60_000,
);

/** Saving reloads this document. The old bar can detach before that reload commits. */
const saveSettings = async (page: Page) => {
  // Subscribe before clicking: the URL stays the same, so a URL check cannot prove the new document loaded.
  await Promise.all([page.waitForEvent("domcontentloaded"), page.getByRole("button", { name: "Speichern" }).click()]);
  await page.getByLabel("Token").waitFor({ state: "visible" });
  expect(await page.getByLabel("Token").inputValue()).toBe("");
  expect(await page.getByRole("button", { name: "Speichern" }).count()).toBe(0);
};

test("deleting a directory for good asks for its full path and keeps the button off until it matches", async () => {
  const page: Page = await open("ablagen-detail");
  try {
    const errors = pageErrors(page);
    await page.getByRole("button", { name: "Endgültig löschen" }).first().click();
    const dialog = page.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: "Endgültig löschen" });
    expect(await confirm.isDisabled()).toBe(true);
    await dialog.getByRole("textbox", { name: "Gib zur Bestätigung den vollständigen Pfad ein" }).fill("homes/ina");
    await dialog.getByText("Der Pfad stimmt noch nicht überein.").waitFor({ state: "visible" });
    expect(await confirm.isDisabled()).toBe(true);
    await dialog.getByRole("textbox", { name: "Gib zur Bestätigung den vollständigen Pfad ein" }).fill("homes/ina.berg");
    await confirm.click();
    await page.waitForFunction(() => document.querySelector("[role=dialog]") === null);
    expect(posted("/api/filesv2/admin/directories/delete").map((request) => request.body)).toEqual([
      { area: "cloud", kind: "users", name: "ina.berg", confirmPath: "homes/ina.berg" },
    ]);
    // reading the page again after the deed is the harness's page, which has no server: its aborted transition is no fault
    expect(errors.filter((error) => !error.includes("Transition was aborted"))).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("archiving asks for the archive path, with the configured one first", async () => {
  const page = await open("ablagen-detail");
  try {
    await page.getByRole("button", { name: "Archivieren" }).first().click();
    const dialog = page.getByRole("dialog");
    expect(await dialog.getByRole("textbox", { name: "Archivpfad" }).inputValue()).toBe("archive");
    await dialog.getByRole("button", { name: "Archivieren" }).click();
    await page.waitForFunction(() => document.querySelector("[role=dialog]") === null);
    expect(posted("/api/filesv2/admin/directories/archive").map((request) => request.body)).toEqual([
      { area: "cloud", kind: "users", name: "ina.berg", archivePath: "archive" },
    ]);
  } finally {
    await page.close();
  }
}, 60_000);

test("revoking a link asks first and sends only after yes", async () => {
  const page = await open("freigaben-detail");
  try {
    await page.getByRole("button", { name: "Link widerrufen" }).click();
    const question = page.getByRole("alertdialog");
    await question.getByRole("button", { name: "Abbrechen" }).click();
    expect(sent.filter((request) => request.method === "POST")).toEqual([]);
    await page.getByRole("button", { name: "Link widerrufen" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Widerrufen" }).click();
    await page.waitForFunction(() => document.querySelector("[role=alertdialog]") === null);
    expect(sent.filter((request) => request.method === "POST").map((request) => request.path)).toEqual([
      expect.stringMatching(/^\/api\/filesv2\/admin\/shares\/[0-9a-f-]+\/revoke$/),
    ]);
  } finally {
    await page.close();
  }
}, 60_000);

test("two link revocations send independently after their confirmations", async () => {
  const page = await open("freigaben");
  const paths: string[] = [];
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await page.route("**/api/filesv2/admin/shares/*/revoke", async (route) => {
      paths.push(new URL(route.request().url()).pathname);
      await pending;
      await route.fulfill({ status: 503, json: { code: "unavailable", message: "Offline" } });
    });
    const buttons = page.locator("table").getByRole("button", { name: "Widerrufen", exact: true, includeHidden: true });
    for (const index of [0, 1]) {
      await buttons.nth(index).locator("xpath=ancestor::tr").hover();
      await buttons.nth(index).click();
      const request = page.waitForRequest("**/api/filesv2/admin/shares/*/revoke");
      await page.getByRole("alertdialog").getByRole("button", { name: "Widerrufen", exact: true }).click();
      await request;
    }
    expect(paths).toHaveLength(2);
    expect(new Set(paths).size).toBe(2);
    expect(await buttons.nth(0).getAttribute("aria-busy")).toBe("true");
    expect(await buttons.nth(1).getAttribute("aria-busy")).toBe("true");
    release();
  } finally {
    release();
    await page.close();
  }
}, 60_000);

test("settings save the changed values with the floating bar; the token only when typed", async () => {
  const page = await open("einstellungen");
  try {
    expect(await page.getByRole("button", { name: "Speichern" }).count()).toBe(0);
    await page.getByRole("textbox", { name: "Adresse" }).last().fill("https://office.example.org/");
    await saveSettings(page);
    const saved = posted("/api/filesv2/admin/configuration");
    expect(saved).toHaveLength(1);
    expect(saved[0]!.body).toMatchObject({ collabora: { url: "https://office.example.org/" }, activityRetentionDays: 365 });
    expect(saved[0]!.body).not.toHaveProperty("token");
    await page.getByLabel("Token").fill("secret-token");
    await saveSettings(page);
    expect(posted("/api/filesv2/admin/configuration")[1]!.body).toMatchObject({ token: "secret-token" });
  } finally {
    await page.close();
  }
}, 60_000);

test("a fractional retention is dirty immediately and discard restores the stored days", async () => {
  const page = await open("einstellungen");
  try {
    const input = page.getByRole("spinbutton", { name: "Aufbewahren für" });
    await input.fill("365.5");
    await page.getByText("Gib eine ganze Zahl von 30 bis 3.650 Tagen ein.").first().waitFor();
    await page.getByRole("button", { name: "Verwerfen", exact: true }).click();
    expect(await input.inputValue()).toBe("365");
    expect(posted("/api/filesv2/admin/configuration")).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

test("administration shows one creation action and no page-local totals", async () => {
  for (const state of ["vorlagen-leer", "vorlagen", "uploads"]) {
    const page = await open(state);
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await settled(page);
      if (state === "uploads") {
        await page.getByRole("button", { name: "Sitzungs-ID kopieren" }).first().waitFor();
        expect(
          await page
            .getByText("Ungeklärte Uploads", { exact: true })
            .first()
            .evaluate((node) => node.closest("a")?.textContent?.trim()),
        ).toBe("Ungeklärte Uploads");
      } else {
        expect(await page.getByText(/^\d+ Vorlagen/).count()).toBe(0);
        expect(await page.getByRole("button", { name: "Neue Vorlage" }).count()).toBe(1);
      }
    } finally {
      await page.close();
    }
  }
}, 30000);

test("a retention outside 30 to 3,650 days is not sent and the bar says why", async () => {
  const page = await open("einstellungen");
  try {
    await page.getByRole("spinbutton", { name: "Aufbewahren für" }).fill("20");
    await page.getByRole("button", { name: "Speichern" }).click();
    await page.getByText("Gib eine ganze Zahl von 30 bis 3.650 Tagen ein.").first().waitFor({ state: "visible" });
    expect(posted("/api/filesv2/admin/configuration")).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);
