import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, pageErrors, settled, waitInPage } from "../../../../../../../packages/ui/test/browser";
import type { Configuration, VersionRetention } from "../../contracts";
import {
  activityRange,
  adminRowId,
  configuration,
  settingsStates,
  shareRange,
  storageRange,
  templateRange,
  uploadRange,
} from "./files-admin.fixture";

// The deeds of the Files administration with its islands running: what each sends, and what it asks first. The
// pictures of every state are FilesAdmin.browser.test.ts.
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let sent: { method: string; path: string; body: unknown }[] = [];
const pendingEvent = "[data-virtual-key] > [data-k2-part=Loading]";
beforeAll(async () => {
  const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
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
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", resolve(import.meta.dir, "../../../../../../../packages/cloud"))))
    .default;
  const css = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css")],
    plugins: [tailwind],
  });
  if (!css.success) throw new AggregateError(css.logs, "Files admin styles failed");
  const styles =
    (await css.outputs[0]!.text()) +
    (await Bun.file(resolve(import.meta.dir, "../../../../../../../packages/ui/src/v2/v2.css")).text()) +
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
    test.each([1440, 390])(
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
                      serviceAccount: { id: "focus-agent", name: "Focus Export", serviceAccountOwner: "organization", status: "active" },
                    },
                  ],
                },
              }),
            );
            await dialog.getByRole("button", { name: kind === "grant" ? "Wer" : "Dienstkonto", exact: true }).click();
            const search = page.getByRole("searchbox");
            await search.fill("Focus");
            await page.getByRole("option", { name: /Focus Export/ }).click();
            await settled(page);
            const saved = page.waitForResponse(
              (response) => response.request().method() === "POST" && response.url().includes("/admin/machine-storage"),
            );
            await dialog.getByRole("button", { name: kind === "grant" ? "Zugriff erteilen" : "Ablage erstellen", exact: true }).click();
            await saved;
            // the message slides in on its own time; settling waits for one that is there, not for one that comes
            await page.locator(".k2-toast").first().waitFor();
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
      await settled(page);
      const rows = page.locator(".fa-events .k2-event").first();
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
      const versions = page.getByRole("button", { name: /^Versionen von/, includeHidden: true }).first();
      const loaded = page.waitForResponse("**/api/filesv2/admin/versions*");
      await versions.locator("xpath=ancestor::tr").hover();
      await versions.click();
      await loaded;
      const dialog = page.getByRole("dialog", { name: "Versionen", exact: true });
      await dialog.getByRole("listitem").filter({ hasText: "Alte Fassung" }).waitFor();
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      await shot(page, "versions-loaded", width);
      const row = await dialog.getByRole("listitem").filter({ hasText: "Alte Fassung" }).elementHandle();
      await dialog.getByRole("button", { name: /^Version vom/ }).click();
      await dialog.getByRole("textbox").fill((await dialog.locator(".k2-fact-value[data-mono]").textContent())!);
      await dialog.getByRole("button", { name: "Endgültig löschen", exact: true }).click();
      const notice = dialog.locator('[data-k2-part="Notice"][data-tone="bad"]');
      await notice.waitFor();
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      expect(await notice.textContent()).toContain("Die Versionen konnten nicht geladen werden.");
      const version = dialog.getByRole("listitem").filter({ hasText: "Alte Fassung" });
      expect(await version.locator("time").count()).toBe(1);
      expect(await version.locator(".k2-event-time").textContent()).toContain("Kommentar von Mira · ");
      expect(await version.locator("[data-k2-part=Avatar]").count()).toBe(0);
      expect(await version.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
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
  "scrolling through activity keeps focus and loaded rows during retry (%s)",
  async (width) => {
    const page = await open("aktivitaet-lang");
    const gate = responseGate();
    // Entries that were not drawn yet can be taller than their estimate, most of all right after the width changed. The
    // end moves on then, so this scrolls on to it as a person does.
    const scrollOn = (until: string) =>
      page.waitForFunction((until) => {
        const port = document.querySelector(".fa")!;
        port.scrollTop = port.scrollHeight;
        return document.querySelector(until) !== null;
      }, until);
    try {
      await page.setViewportSize({ width, height: 900 });
      const cursors: (string | null)[] = [];
      await page.route("**/api/filesv2/activity?*", async (route) => {
        cursors.push(new URL(route.request().url()).searchParams.get("cursor"));
        if (cursors.length === 1) return route.fulfill({ status: 503, json: { code: "unavailable", message: "Offline" } });
        await gate.hold();
        await route.fulfill({
          json: {
            items: activityRange(99, 51),
            next: null,
            visibleCount: 51,
            batches: [],
            exhausted: true,
            scanLimitReached: false,
            searchLimitReached: false,
          },
        });
      });
      const drawn = page.locator(".fa-events [data-virtual-key]:visible");
      expect(await drawn.count()).toBeGreaterThan(0);
      expect(await drawn.count()).toBeLessThan(100);
      expect(cursors).toEqual([]);
      const notice = page.locator('.fa-events [data-k2-part="Failed"]');
      await scrollOn('.fa-events [data-k2-part="Failed"]');
      await notice.waitFor();
      await settled(page);
      const row = await page.locator(".fa-events [data-virtual-key]").last().elementHandle();
      expect(await row!.textContent()).toContain("Person 99");
      expect(await drawn.count()).toBeLessThan(100);
      const end = page.locator(".fa-events .k2-virtual-end");
      const strip = await end.elementHandle();
      const retry = notice.getByRole("button", { name: "Erneut versuchen" });
      await retry.focus();
      await retry.press("Enter");
      await end.locator("[data-timeline]").first().waitFor();
      await settled(page);
      expect(await strip!.evaluate((node) => node.isConnected)).toBe(true);
      expect(await row!.evaluate((node) => node.isConnected)).toBe(true);
      expect(await end.evaluate((node) => node === document.activeElement)).toBe(true);
      expect(await end.locator("[data-timeline]").count()).toBe(3);
      await gate.release();
      await end.waitFor({ state: "hidden" });
      expect(cursors).toEqual(["older", "older"]);
      // The retry overlaps one event. The list includes one day and 150 unique entries.
      expect(await drawn.last().getAttribute("aria-setsize")).toBe("151");
      await scrollOn('.fa-events [aria-posinset="151"]');
      expect(await drawn.last().textContent()).toContain("Person 149");
      expect(await drawn.count()).toBeLessThan(100);
    } finally {
      gate.close();
      await page.close();
    }
  },
  60_000,
);

test("losing access during an activity read hides the loaded history, filters and export", async () => {
  const page = await open("aktivitaet-lang");
  try {
    await page.route("**/api/filesv2/activity?*", (route) => route.fulfill({ status: 403, body: "Forbidden" }));
    const events = page.locator(".fa-events");
    await events.waitFor();
    await page.locator(".fa").evaluate((port) => {
      port.scrollTop = port.scrollHeight;
    });
    await page.getByText("Du hast keine Berechtigung mehr, den Verlauf zu lesen.").waitFor({ timeout: 5000 });
    expect(await events.count()).toBe(0);
    expect(await page.getByRole("searchbox").count()).toBe(0);
    expect(await page.getByRole("button", { name: /Export/ }).count()).toBe(0);
    expect(await page.getByRole("button", { name: "Erneut versuchen" }).isEnabled()).toBe(true);
  } finally {
    await page.close();
  }
}, 30_000);

test("losing access during a version deletion clears the old comments and the confirmation", async () => {
  const page = await open("ablagen-inhalt");
  try {
    await page.route("**/api/filesv2/admin/versions*", (route) =>
      route.request().method() === "DELETE"
        ? route.fulfill({ status: 403, body: "Forbidden" })
        : route.fulfill({
            json: [{ id: "v1", created: "2026-11-29T12:00:00Z", size: 42, pinned: false, comment: "Alte Fassung", author: "Mira" }],
          }),
    );
    const versions = page.getByRole("button", { name: /^Versionen von/, includeHidden: true }).first();
    await versions.locator("xpath=ancestor::tr").hover();
    await versions.click();
    const dialog = page.getByRole("dialog", { name: "Versionen", exact: true });
    await dialog.getByRole("button", { name: /^Version vom/ }).click();
    await dialog.getByRole("textbox").fill((await dialog.locator(".k2-fact-value[data-mono]").textContent())!);
    await dialog.getByRole("button", { name: "Endgültig löschen", exact: true }).click();
    await dialog.getByText("Du hast keine Berechtigung mehr, Ablagen zu verwalten.").waitFor({ timeout: 5000 });
    expect(await dialog.getByText("Alte Fassung").count()).toBe(0);
    expect(await dialog.getByRole("textbox").count()).toBe(0);
    expect(await dialog.getByRole("button", { name: "Endgültig löschen", exact: true }).count()).toBe(0);
    expect(await dialog.getByRole("button", { name: "Erneut versuchen" }).isEnabled()).toBe(true);
  } finally {
    await page.close();
  }
}, 30_000);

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
    await page.locator('.fa-events[aria-busy="true"]').waitFor();
    expect(await page.locator('[data-k2-part="Failed"]').count()).toBe(0);
    await gate.release();
    await page.locator('[data-k2-part="Failed"]').waitFor();
    const filterRequest = page.waitForRequest("**/api/filesv2/activity*");
    await page.getByRole("searchbox").fill("Another folder");
    await page.getByRole("searchbox").press("Enter");
    await filterRequest;
    await page.locator('.fa-events[aria-busy="true"]').waitFor();
    expect(await page.getByText("Noch keine Aktivität", { exact: true }).count()).toBe(0);
    await gate.release();
    expect(await page.getByRole("searchbox").count()).toBe(1);
  } finally {
    gate.close();
    await page.close();
  }
}, 60_000);

test.each([1440, 390])(
  "long file versions stay bounded through the last revision and a pending reopen (%s)",
  async (width) => {
    const page = await open("ablagen-inhalt");
    const gate = responseGate();
    try {
      await page.setViewportSize({ width, height: 900 });
      let reads = 0;
      const records = Array.from({ length: 500 }, (_, index) => ({
        id: `saved-version-${index}`,
        created: new Date(Date.UTC(2026, 10, 29, 12, 0) - index * 60000).toISOString(),
        size: 42,
        pinned: false,
        comment: `Stand ${index + 1}`,
        author: "Mira",
      }));
      await page.route("**/api/filesv2/admin/versions*", async (route) => {
        if (reads++ > 0) await gate.hold();
        await route.fulfill({ json: records });
      });
      const versions = page.getByRole("button", { name: /^Versionen von/, includeHidden: true }).first();
      await versions.evaluate((node: HTMLButtonElement) => node.click());
      const dialog = page.getByRole("dialog", { name: "Versionen", exact: true });
      const rows = dialog.locator(".fa-events [data-virtual-key]");
      await dialog.getByText("Stand 1", { exact: true }).waitFor();
      await settled(page);
      expect(await rows.count()).toBeLessThan(50);
      expect(await rows.first().getAttribute("aria-setsize")).toBe("500");
      await dialog.locator(".k2-dialog-body").evaluate((body) => {
        body.scrollTop = body.scrollHeight;
      });
      const last = dialog.getByText("Stand 500", { exact: true });
      await last.waitFor({ timeout: 5000 });
      await settled(page);
      expect(await rows.count()).toBeLessThan(50);
      expect(await last.locator("xpath=ancestor::*[@data-virtual-index]").getAttribute("aria-posinset")).toBe("500");
      expect(await dialog.getByText("Stand 1", { exact: true }).count()).toBe(0);
      await dialog.getByRole("button", { name: "Schließen", exact: true }).last().click();
      await dialog.waitFor({ state: "hidden" });
      await versions.evaluate((node: HTMLButtonElement) => node.click());
      const pending = dialog.locator('.fa-events[aria-busy="true"]');
      await pending.waitFor();
      await settled(page);
      expect(await rows.count()).toBeLessThan(50);
      expect(await pending.locator(pendingEvent).count()).toBeGreaterThan(0);
      expect(await pending.innerHTML()).not.toContain("saved-version-");
      expect(await pending.innerHTML()).not.toContain("Stand 500");
      expect(await pending.getByRole("button").count()).toBe(0);
      await gate.release();
      await dialog.locator(".fa-events [data-virtual-key] button").first().waitFor();
      expect(reads).toBe(2);
    } finally {
      gate.close();
      await page.close();
    }
  },
  60_000,
);

test.each([1440, 390])(
  "opening versions reserves its event rows without real values (%s)",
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
      const versions = page.getByRole("button", { name: /^Versionen von/, includeHidden: true }).first();
      await versions.locator("xpath=ancestor::tr").hover();
      await versions.click();
      const dialog = page.getByRole("dialog", { name: "Versionen", exact: true });
      await dialog.locator('.fa-events[aria-busy="true"]').waitFor();
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      const table = dialog.locator(".fa-events");
      for (const phase of ["first", "later"]) {
        // On a phone reopening presents a sheet. Compare within that presentation.
        const before = (await table.boundingBox())!;
        expect((await table.locator(pendingEvent).textContent())?.trim()).toBe("Wird geladen...");
        expect(await table.getByRole("button").count()).toBe(0);
        const placeholder = table.locator(pendingEvent);
        expect(await placeholder.count()).toBe(1);
        const marker = placeholder.locator("[data-timeline] .k2-row-lead .k2-skel");
        expect(await marker.count()).toBe(1);
        const reserved = await marker.boundingBox();
        expect(reserved).toMatchObject({ width: 17, height: 17 });
        expect((await placeholder.boundingBox())!.width).toBeLessThanOrEqual(before.width);
        await shot(page, `versions-loading-${phase}`, width);
        await gate.release();
        await dialog.getByRole("listitem").filter({ hasText: "Alte Fassung" }).waitFor();
        await settled(page);
        expect(await table.getByRole("listitem").filter({ visible: true }).count()).toBe(1);
        expect(await table.locator("time").count()).toBe(1);
        expect(await table.locator(".k2-event-time").textContent()).toContain("Kommentar von Mira · ");
        expect((await table.locator(".k2-row-lead").boundingBox())!.x).toBe(reserved!.x);
        expect(await table.boundingBox()).toEqual(before);
        if (phase === "first") {
          await dialog.getByRole("button", { name: "Schließen", exact: true }).last().click();
          await dialog.waitFor({ state: "hidden" });
          await versions.evaluate((node: HTMLButtonElement) => node.click());
          await dialog.locator('.fa-events[aria-busy="true"]').waitFor();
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
      const versions = page.getByRole("button", { name: /^Versionen von/, includeHidden: true }).first();
      await versions.evaluate((node: HTMLButtonElement) => node.click());
      const dialog = page.getByRole("dialog", { name: "Versionen", exact: true });
      await dialog.getByRole("listitem").filter({ hasText: "Alte Fassung" }).waitFor();
      const table = dialog.locator(".fa-events");
      const row = table.locator(`[data-k2-part="Digest.Entry"], ${pendingEvent}`);
      await settled(page);
      const loaded = await row.boundingBox();
      expect(loaded!.height).toBeGreaterThan(40);
      expect(await row.locator(".k2-event-time").textContent()).toContain(author);
      expect(await row.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
      await dialog.getByRole("button", { name: "Schließen", exact: true }).last().click();
      await dialog.waitFor({ state: "hidden" });
      await versions.evaluate((node: HTMLButtonElement) => node.click());
      await dialog.locator('.fa-events[aria-busy="true"]').waitFor();
      await settled(page);
      expect(await row.boundingBox()).toEqual(loaded);
      expect(await table.innerHTML()).not.toContain("gemeinsame Projektverwaltung");
      expect((await table.locator(pendingEvent).textContent())?.trim()).toBe("Wird geladen...");
      await gate.release();
      await dialog.getByRole("listitem").filter({ hasText: "Alte Fassung" }).waitFor();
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
    const versions = page.getByRole("button", { name: /^Versionen von/, includeHidden: true }).first();
    await versions.evaluate((node: HTMLButtonElement) => node.click());
    const dialog = page.getByRole("dialog", { name: "Versionen", exact: true });
    await dialog.getByRole("listitem").filter({ hasText: "Alte Fassung" }).waitFor();
    await dialog.getByRole("button", { name: "Schließen", exact: true }).last().click();
    await dialog.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 390, height: 900 });
    await versions.evaluate((node: HTMLButtonElement) => node.click());
    const table = dialog.locator('.fa-events[aria-busy="true"]');
    await table.waitFor();
    await settled(page);
    const widths = await table.evaluate((node) => ({
      table: node.getBoundingClientRect().width,
      parent: node.parentElement!.getBoundingClientRect().width,
    }));
    expect(widths.table).toBeLessThanOrEqual(widths.parent);
    await gate.release();
    await dialog.getByRole("listitem").filter({ hasText: "Alte Fassung" }).waitFor();
  } finally {
    gate.close();
    await page.close();
  }
}, 60_000);

// A shorter or wider layout must not inherit the previous list’s dimensions.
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
      const versions = page.getByRole("button", { name: /^Versionen von/, includeHidden: true }).first();
      await versions.evaluate((node: HTMLButtonElement) => node.click());
      const dialog = page.getByRole("dialog", { name: "Versionen", exact: true });
      await dialog.getByRole("listitem").filter({ hasText: "Alte Fassung" }).waitFor();
      await settled(page);
      await dialog.getByRole("button", { name: "Schließen", exact: true }).last().click();
      await dialog.waitFor({ state: "hidden" });
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      await versions.evaluate((node: HTMLButtonElement) => node.click());
      const table = dialog.locator(".fa-events");
      await dialog.locator('.fa-events[aria-busy="true"]').waitFor();
      await settled(page);
      const rows = () =>
        table
          .locator(`[data-k2-part="Digest.Entry"], ${pendingEvent}`)
          .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
      const pending = await rows();
      const before = (await table.boundingBox())!.height;
      await gate.release();
      await dialog.getByRole("listitem").filter({ hasText: "Alte Fassung" }).waitFor();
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
test.each([1440, 390, 320])(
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
      await page
        .getByRole("button", { name: /^Versionen von/, includeHidden: true })
        .first()
        .evaluate((node: HTMLButtonElement) => node.click());
      const dialog = page.getByRole("dialog", { name: "Versionen", exact: true });
      await dialog.getByRole("listitem").filter({ hasText: "Erste Fassung" }).waitFor();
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
          // Facts, the lead and the history's icons stand on the dialog's one edge.
          const words = [
            body.querySelector(".k2-fact-value[data-mono]")!,
            body.querySelector(".k2-facts dt")!,
            body.querySelector(".k2-dialog-body > .k2-text")!,
            body.querySelector(".k2-event .k2-row-lead")!,
          ].map((element, index) => (index === 3 ? element.getBoundingClientRect() : textBox(element)));
          return {
            outside,
            sideways: body.scrollWidth - body.clientWidth,
            page: document.documentElement.scrollWidth - window.innerWidth,
            starts: words.slice(1).map((rect) => Math.round(rect.left - box.left)),
            pathLines: Math.round(words[0]!.height / 16),
            pathEnd: Math.round(box.right - words[0]!.right),
            signEnd: Math.round(box.right - body.querySelector(".k2-event-end .k2-icon")!.getBoundingClientRect().right),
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
      const footers = page.locator(".fa-lnote");
      expect(await footers.count()).toBe(1);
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
      expect(await footers.count()).toBe(1);
      expect(await boxes()).toEqual(loaded);
      expect(await footers.allTextContents()).toEqual([""]);
      const markup = (await footers.evaluateAll((nodes) => nodes.map((node) => node.outerHTML))).join("");
      expect(markup).not.toContain("Ältere Einträge");
      expect(markup).not.toContain("200 Treffer");
      await gate.release();
      await page.getByText("Keine Treffer für „Missing file“.").waitFor();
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
    const selector = `.fa-events [data-virtual-key] > .k2-event, ${pendingEvent}`;
    const block = page.locator(".fa-events [data-group], " + selector);
    const shape = () =>
      block.evaluateAll((nodes) =>
        nodes.map((node) => {
          const box = node.getBoundingClientRect();
          return { x: box.x, y: box.y, width: box.width, height: box.height };
        }),
      );
    const loaded = await shape();
    expect(await page.locator(".fa-events [data-group]").count()).toBeGreaterThan(0);
    expect(await page.locator(".fa-events .k2-event time").count()).toBeGreaterThan(0);
    expect(await page.locator(".fa-events").evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
    await shot(page, "activity-loaded", width);
    const count = await page.locator(selector).count();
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
    await page.locator('.fa-events[aria-busy="true"]').waitFor({ state: "attached" });
    await settled(page);
    expect(await page.locator(selector).count()).toBe(count);
    expect(await page.locator(".fa").getByRole("status").count()).toBe(1);
    expect(await shape()).toEqual(loaded);
    expect(await page.locator('.fa-events [data-k2-part="Digest.Entry"]').count()).toBe(0);
    expect(await page.locator(`${pendingEvent} [data-timeline] .k2-row-lead .k2-skel`).count()).toBe(count);
    expect(await page.locator(pendingEvent).count()).toBe(count);
    expect((await page.locator(".fa-events").textContent())?.replaceAll("Wird geladen...", "").trim()).toBe("");
    expect(await page.locator(".fa").innerHTML()).not.toContain("Ansicht Front Eiche.jpg");
    expect(await page.locator(".fa").innerHTML()).not.toContain("Mira Sommer");
    await shot(page, "activity-placeholders", width);
    await gate.release();
    await page.getByText("Keine Treffer für „Missing file“.").waitFor();
    expect(await page.locator(pendingEvent).count()).toBe(0);
  } finally {
    gate.close();
    await page.close();
  }
};

test.each([1440, 390])(
  "activity source changes preserve days and every event box while loading (%s)",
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

for (const width of [390, 1440]) {
  test(`same-name S3 and Filegate rows open only their own actions at ${width}px`, async () => {
    const page = await open("backend-collision");
    try {
      await page.setViewportSize({ width, height: 900 });
      const links = page.locator(".fa-lst a.k2-row-open").filter({ visible: true });
      // The rows of the new size: at 390 px the phone rows are drawn only once the table heard of its new width.
      await links.nth(1).waitFor();
      const targets = await links.evaluateAll((items) => items.map((item) => item.getAttribute("href")!));
      expect(targets.length).toBe(2);
      expect(targets[0]).not.toBe(targets[1]);
      for (const [index, target] of targets.entries()) {
        if (index) {
          await page.goBack();
          await settled(page);
        }
        await links.nth(index).press("Enter");
        await page.waitForURL(new URL(target, server.url).href, { timeout: 5000 });
        await settled(page);
        if (index === 1)
          await page.evaluate(() => {
            document.documentElement.className = "dark";
          });
        const detail = page.locator(".fa-det");
        // On the phone the details take the place of the list, so only the wide page shows a marked row.
        if (width === 390) await page.locator(".fa-lst").waitFor({ state: "hidden" });
        else {
          const marked = page.locator('.fa-lst [aria-current="true"] a.k2-row-open');
          expect(await marked.count()).toBe(1);
          expect(await marked.getAttribute("href")).toBe(target);
        }
        expect(await detail.innerText()).toContain(index === 0 ? "S3" : "Filegate");
        expect(await detail.locator('a[href*="name=ada.renz"]').count()).toBe(index === 0 ? 1 : 0);
        expect((await detail.locator(".fa-grow").count()) > 0).toBe(index === 0);
        expect(await describeV2Page(page)).not.toContain("Problems");
        expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
      }
    } finally {
      await page.close();
    }
  }, 30000);
}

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

test("admin storage pages continue a partial search, retry a failed scan and hide results on lost access", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const reads: string[] = [];
    await page.route("**/api/filesv2/admin?**", async (route) => {
      reads.push(new URL(route.request().url()).searchParams.get("after") ?? "");
      if (reads.length === 1) return route.fulfill({ json: { items: [], issue: "unavailable", next: null } });
      if (reads.length === 2) return route.fulfill({ json: { items: storageRange(51, 50).directories, issue: null, next: "fs:next" } });
      await route.fulfill({ status: 403, json: { message: "Unavailable" } });
    });
    await page.goto(`${server.url.href}?state=ablagen-seiten&empty`);
    const port = page.locator(".fa");
    await port.getByRole("button", { name: "Erneut versuchen" }).click({ timeout: 5000 });
    await port.getByText("Team 51", { exact: true }).filter({ visible: true }).waitFor({ timeout: 5000 });
    await port.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await page.getByText(/keine Berechtigung/).waitFor({ timeout: 5000 });
    expect(await page.getByText(/^Team \d+$/).count()).toBe(0);
    expect(reads).toEqual([adminRowId(50), adminRowId(50), "fs:next"]);
  } finally {
    await page.close();
  }
}, 60000);

for (const width of [1440, 390]) {
  for (const [view, name, path] of [
    ["ablagen", "directories", ""],
    ["ablagen-inhalt", "entries", "/entries"],
    ["archiv", "archives", "/archives"],
    ["maschinen", "machines", "/machine-storage"],
  ] as const) {
    test(`admin storage pages keep filters and row targets for ${name} at ${width}px`, async () => {
      const page = await open(view + "-seiten");
      try {
        await page.setViewportSize({ width, height: 800 });
        const reads: Record<string, string>[] = [];
        await page.route(`**/api/filesv2/admin${path}?**`, async (route) => {
          reads.push(Object.fromEntries(new URL(route.request().url()).searchParams));
          await route.fulfill({ json: { items: storageRange(51, 50)[name], next: null, issue: null } });
        });
        const port = page.locator(".fa");
        const label = (n: number) => (name === "machines" ? `Ablage von Team ${n}` : `Team ${n}`);
        const first = port.getByText(label(1), { exact: true }).filter({ visible: true });
        await first.waitFor({ timeout: 5000 });
        expect(reads).toEqual([]);
        expect(await port.locator('a[href*="after="]').count()).toBe(0);
        const end = async () =>
          port.evaluate((el) => {
            el.scrollTop = el.scrollHeight;
          });
        await end();
        await port.locator('[aria-rowcount="101"], [aria-setsize="100"]').first().waitFor({ state: "attached", timeout: 5000 });
        await end();
        const last = port.getByRole("link", { name: new RegExp(label(100)) });
        await last.waitFor({ timeout: 5000 });
        const params = new URL((await last.getAttribute("href"))!, page.url()).searchParams;
        expect(reads).toHaveLength(1);
        expect(reads[0]?.after).toBe(adminRowId(50));
        if (name === "directories") expect(reads[0]).toMatchObject({ q: "Team", status: "existing", area: "cloud", kind: "users" });
        if (name === "archives") expect(reads[0]).toMatchObject({ q: "Team", area: "cloud" });
        if (name === "entries") expect(reads[0]).toMatchObject({ name: "mira.sommer", kind: "users", path: "Projekte", area: "cloud" });
        if (name === "directories" || name === "machines") {
          expect(params.get("after")).toBe(adminRowId(50));
          expect(params.get("open")).toBe(name === "directories" ? "team100/filegate" : adminRowId(100));
        } else {
          expect(params.has("after")).toBe(false);
          expect(name === "entries" ? params.get("path") : params.get("archiveId")).toBe(
            name === "entries" ? "Projekte/Team 100" : adminRowId(100),
          );
        }
        expect(await first.count()).toBe(0);
        await port.evaluate((el) => {
          el.scrollTop = 0;
        });
        await first.waitFor({ timeout: 5000 });
        expect(reads).toHaveLength(1);
      } finally {
        await page.close();
      }
    }, 60000);
  }
}

for (const width of [1440, 390]) {
  test(`admin templates keep the search and edit the next result at ${width}px`, async () => {
    const page = await open("vorlagen-seiten");
    try {
      await page.setViewportSize({ width, height: 800 });
      const reads: string[][] = [];
      await page.route("**/api/filesv2/templates/admin?**", async (route) => {
        const params = new URL(route.request().url()).searchParams;
        reads.push([params.get("q") ?? "", params.get("after") ?? ""]);
        await route.fulfill({ json: { items: templateRange(51, 50), next: null } });
      });
      const port = page.locator(".fa");
      const first = port.getByText("Angebot 1", { exact: true }).filter({ visible: true });
      await first.waitFor();
      expect(await port.locator('a[href*="after="]').count()).toBe(0);
      expect(reads).toEqual([]);
      await port.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await port.locator('[aria-rowcount="101"], [aria-setsize="100"]').first().waitFor({ state: "attached" });
      await port.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const last = port.getByRole("button", { name: /Angebot 100/ }).first();
      await last.click({ timeout: 5000 });
      const dialog = page.getByRole("dialog", { name: "Vorlage bearbeiten" });
      await dialog.waitFor();
      expect(await dialog.getByRole("textbox", { name: "Name", exact: true }).inputValue()).toBe("Angebot 100");
      expect(await dialog.getByRole("button", { name: "Zugriff bearbeiten" }).isEnabled()).toBe(true);
      await dialog.getByRole("button", { name: "Abbrechen" }).click();
      await dialog.waitFor({ state: "hidden" });
      await settled(page);
      expect(await last.evaluate((button) => document.activeElement === button)).toBe(true);
      expect(await first.count()).toBe(0);
      expect(reads).toEqual([["Angebot", adminRowId(50)]]);
    } finally {
      await page.close();
    }
  }, 60_000);

  for (const list of ["shares", "uploads"]) {
    test(`admin share history follows the ${list} cursor and keeps row addresses at ${width}px`, async () => {
      const state = list === "shares" ? "freigaben-seiten" : "uploads-seiten";
      const page = await open(width === 390 ? state + "&after=" + adminRowId(0) : state);
      try {
        await page.setViewportSize({ width, height: 800 });
        const reads: string[] = [];
        await page.route("**/api/filesv2/admin/" + list + "**", async (route) => {
          reads.push(new URL(route.request().url()).searchParams.get("after") ?? "");
          await route.fulfill({ json: { items: list === "shares" ? shareRange(51, 50) : uploadRange(51, 50), next: null } });
        });
        const port = page.locator(".fa");
        const beginning = port.getByText(list === "shares" ? "Freigabe 1" : "Datei 1.pdf", { exact: true }).filter({ visible: true });
        await beginning.waitFor();
        // a list that begins somewhere in the middle has no total to show
        if (list === "uploads")
          expect((await page.getByRole("link", { name: /^Ungeklärte Uploads/ }).textContent())?.includes("50+")).toBe(width === 1440);
        // nor does a part of the list say what all uploads hold
        const budget = port.getByText(/^Diese Uploads halten .*Upload-Budget fest/);
        if (list === "uploads") expect(await budget.textContent()).toStartWith("Diese Uploads halten Upload-Budget fest");
        if (list === "shares") {
          const first = await port.getByRole("link", { name: /Freigabe 1\b/ }).getAttribute("href");
          expect(new URL(first!, page.url()).searchParams.get("after")).toBe(width === 390 ? adminRowId(0) : null);
        }
        expect(await port.locator('a[href*="after=' + adminRowId(50) + '"]').count()).toBe(0);
        expect(reads).toEqual([]);
        await port.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        const label = list === "shares" ? "Freigabe 100" : "Datei 100.pdf";
        await port.locator('[aria-rowcount="101"], [aria-setsize="100"]').first().waitFor({ state: "attached" });
        await port.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        await port.getByText(label, { exact: true }).filter({ visible: true }).waitFor();
        expect(reads).toEqual([adminRowId(50)]);
        expect(await beginning.count()).toBe(0);
        if (list === "uploads" && width === 1440)
          expect(await budget.textContent()).toMatch(/^Diese Uploads halten [\d.,]+ \S*B Upload-Budget fest/);
        if (list === "shares") {
          const href = await port.getByRole("link", { name: label }).getAttribute("href");
          expect(href).toContain("after=" + adminRowId(50));
          expect(href).toContain("open=" + adminRowId(100));
        }
        await port.evaluate((el) => {
          el.scrollTop = 0;
        });
        await beginning.waitFor();
        expect(reads).toHaveLength(1);
      } finally {
        await page.close();
      }
    }, 60_000);
  }
}

for (const [view, name, path, item] of [
  ["freigaben-seiten", "share history", "admin/shares", "Freigabe"],
  ["vorlagen-seiten", "templates", "templates/admin", "Angebot"],
] as const)
  test(`admin ${name} can retry the same cursor and hide all results after access is withdrawn`, async () => {
    const page = await open(view);
    try {
      const reads: string[] = [];
      await page.route(`**/api/filesv2/${path}**`, async (route) => {
        reads.push(new URL(route.request().url()).searchParams.get("after") ?? "");
        await route.fulfill({ status: reads.length === 1 ? 503 : 403, json: { message: "Unavailable" } });
      });
      const port = page.locator(".fa");
      await port.getByText(`${item} 1`, { exact: true }).first().waitFor();
      await port.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const retry = port.getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor({ timeout: 5000 });
      expect(await port.textContent()).toContain(`${item} 50`);
      await retry.click();
      await page.getByText(/keine Berechtigung/).waitFor();
      expect(reads).toEqual([adminRowId(50), adminRowId(50)]);
      expect(await page.getByText(/^(Freigabe|Angebot) \d+$/).count()).toBe(0);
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
    // Numbers nobody touched are not sent, so they cannot undo what another administrator saved meanwhile.
    expect(saved[0]!.body).not.toHaveProperty("versions");
    await page.getByLabel("Token").fill("secret-token");
    await saveSettings(page);
    expect(posted("/api/filesv2/admin/configuration")[1]!.body).toMatchObject({ token: "secret-token" });
  } finally {
    await page.close();
  }
}, 60_000);

test("a retention that is no whole number is a change of its own: the bar shows it, and discard takes it back", async () => {
  const page = await open("einstellungen");
  try {
    const days = page.getByRole("spinbutton", { name: "Aufbewahren für" });
    await days.fill("365.5");
    await page.getByRole("button", { name: "Speichern" }).click();
    await page.getByText("Gib eine ganze Zahl von 30 bis 3.650 Tagen ein.").waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Verwerfen" }).click();
    await page.getByRole("button", { name: "Speichern" }).waitFor({ state: "hidden" });
    expect(await days.inputValue()).toBe("365");
    expect(posted("/api/filesv2/admin/configuration")).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("the version numbers explain themselves while somebody types and are saved as four numbers", async () => {
  const page = await open("einstellungen");
  try {
    const group = page.getByRole("region", { name: "Versionen", exact: true });
    const number = (name: string) => group.getByRole("spinbutton", { name, exact: true });
    const rule = group.getByRole("status");
    expect(await Promise.all(["Letzte Versionen", "Tage", "Wochen", "Monate"].map((name) => number(name).inputValue()))).toEqual([
      "10",
      "30",
      "0",
      "12",
    ]);
    expect(await rule.textContent()).toBe(
      "Neben dem aktuellen Inhalt bleiben von jeder Datei die letzten 10 Versionen. Dazu bleibt die neueste Version aus jedem der letzten 30 Tage und aus jedem der letzten 12 Monate. Tage, Wochen und Monate ohne Version zählen nicht. Ein Tag beginnt um Mitternacht UTC, eine Woche am Montag. Alle anderen Versionen werden entfernt. Angeheftete Versionen bleiben immer und zählen nicht mit.",
    );
    await group.getByText("Entfernte Versionen verlassen den Bucket erst nach 30 Tagen", { exact: false }).waitFor();
    const lower = group.getByText("Nach dem Speichern entfernt Dateien die Versionen, die nicht mehr passen", { exact: false });
    expect(await lower.count()).toBe(0);

    // A higher number removes nothing, a lower one says so before anybody saves.
    await number("Wochen").fill("4");
    await rule.getByText("aus jeder der letzten 4 Wochen", { exact: false }).waitFor();
    expect(await lower.count()).toBe(0);
    await number("Letzte Versionen").fill("1");
    await rule.getByText("Neben dem aktuellen Inhalt bleibt von jeder Datei die letzte Version.", { exact: false }).waitFor();
    await lower.waitFor();

    // While a number is refused, the sentence stands at its field and no rule is shown.
    for (const wrong of ["", "-1", "2.5", "0", "101"]) {
      await number("Letzte Versionen").fill(wrong);
      await group.getByText("Gib eine ganze Zahl von 1 bis 100 ein.").waitFor();
      expect(await number("Letzte Versionen").getAttribute("aria-invalid")).toBe("true");
      expect(await rule.textContent()).toBe("Korrigiere die Zahlen oben, um zu sehen, welche Versionen bleiben.");
    }
    // Saving it is refused by name, and discard brings the saved numbers and their rule back.
    await page.getByRole("button", { name: "Speichern" }).click();
    await page.getByText("Letzte Versionen: Gib eine ganze Zahl von 1 bis 100 ein.").waitFor();
    expect(posted("/api/filesv2/admin/configuration")).toEqual([]);
    await page.getByRole("button", { name: "Verwerfen" }).click();
    await rule.getByText("die letzten 10 Versionen", { exact: false }).waitFor();

    await number("Wochen").fill("4");
    await number("Letzte Versionen").fill("5");
    await number("Tage").fill("0");
    await number("Monate").fill("1");
    await rule
      .getByText("Dazu bleibt die neueste Version aus jeder der letzten 4 Wochen und aus dem letzten Monat.", { exact: false })
      .waitFor();
    await saveSettings(page);
    expect(posted("/api/filesv2/admin/configuration")[0]!.body).toMatchObject({
      versions: { last: 5, days: 0, weeks: 4, months: 1 },
      versionsBefore: { last: 10, days: 30, weeks: 0, months: 12 },
    });
  } finally {
    await page.close();
  }
}, 60_000);

/** Whether the whole element is on the screen and nothing, such as the floating bar, covers it. */
const inView = (locator: Locator) =>
  locator.evaluate((node) => {
    const { left, top, bottom } = node.getBoundingClientRect();
    return [top + 2, bottom - 2].every((y) => node.contains(document.elementFromPoint(left + 2, y)));
  });

test.each([1440, 390])(
  "version numbers another administrator saved meanwhile are not lowered unseen (%s)",
  async (width) => {
    const page = await open("einstellungen");
    try {
      await page.setViewportSize({ width, height: 900 });
      // Another administrator raised the days from 30 to 365 while this page stood open.
      let saved = { last: 10, days: 365, weeks: 0, months: 12 };
      const refused: unknown[] = [];
      await page.route("**/api/filesv2/admin/configuration", async (route) => {
        const { versions, versionsBefore } = route.request().postDataJSON();
        if (Bun.deepEquals(versionsBefore, saved)) {
          saved = versions;
          return route.fulfill({ json: { saved: true } });
        }
        refused.push(versions);
        return route.fulfill({ status: 409, json: { code: "versions_changed", message: "Lies die Einstellungen neu." } });
      });
      await page.route("**/api/filesv2/admin?*", (route) =>
        route.fulfill({ json: { ...settingsStates.einstellungen!(), configuration: { ...configuration, versions: saved } } }),
      );
      const group = page.getByRole("region", { name: "Versionen", exact: true });
      const number = (name: string) => group.getByRole("spinbutton", { name, exact: true });
      const lower = group.getByText("Nach dem Speichern entfernt Dateien die Versionen, die nicht mehr passen", { exact: false });
      const collabora = page.getByRole("textbox", { name: "Adresse" }).last();
      await collabora.fill("https://office.example.org/");
      await number("Letzte Versionen").fill("20");
      expect(await lower.count()).toBe(0);
      await page.getByRole("button", { name: "Speichern" }).click();
      // The bar cuts long sentences off, so the notice stands in the group, and the page goes there.
      const notice = group.getByText("Prüfe die Zahlen, dann speichere.", { exact: false });
      await notice.waitFor();
      await page.getByText("Die Zahlen der Versionen haben sich geändert.", { exact: false }).waitFor();
      await settled(page);
      expect(await inView(notice)).toBe(true);
      expect(refused).toEqual([{ last: 20, days: 30, weeks: 0, months: 12 }]);
      expect(saved.days).toBe(365);
      // The page has the other administrator's days, keeps what was typed here, and has nothing to warn about.
      expect(await number("Tage").inputValue()).toBe("365");
      expect(await number("Letzte Versionen").inputValue()).toBe("20");
      expect(await collabora.inputValue()).toBe("https://office.example.org/");
      expect(await lower.count()).toBe(0);
      // Once more, now with a number that both changed: four weeks are more than this page shows and less than what is
      // saved by now. It is refused again, and then the page warns where the person looks.
      saved = { ...saved, weeks: 8 };
      await number("Wochen").fill("4");
      expect(await lower.count()).toBe(0);
      const retry = page.getByRole("button", { name: "Erneut versuchen" });
      await retry.click();
      await lower.waitFor();
      await settled(page);
      expect(saved).toEqual({ last: 10, days: 365, weeks: 8, months: 12 });
      expect([await inView(notice), await inView(lower)]).toEqual([true, true]);
      await shot(page, "version-numbers-changed", width);
      await number("Wochen").fill("8");
      await Promise.all([page.waitForEvent("domcontentloaded"), retry.click()]);
      expect(saved).toEqual({ last: 20, days: 365, weeks: 8, months: 12 });
    } finally {
      await page.close();
    }
  },
  60_000,
);

type Saved = { versions: VersionRetention | null; settings: Configuration; token?: string };
/** The settings page against a server that keeps what is saved, and refuses numbers made from others as the real one does. */
const openWithServer = async (lang: "de" | "en") => {
  sent = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  // As in Cloud, a refresh waits while the page guards unsaved input; without any it reads the document again.
  await page.addInitScript(() => {
    const guarded = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    Reflect.set(globalThis, Symbol.for("@k2b/ssr/nav-swap"), {
      started: 0,
      refresh: () => (guarded() ? Promise.resolve("deferred") : undefined),
    });
  });
  await page.goto(`${server.url.href}?state=einstellungen&lang=${lang}`);
  await settled(page);
  const { activityRetentionDays, url, cloud, freeipa, collabora } = configuration;
  const saved: Saved = {
    versions: { last: 10, days: 30, weeks: 0, months: 12 },
    settings: { activityRetentionDays, url, cloud, freeipa, collabora },
  };
  /** What happens to the next save: `before` it and `after` it somebody else may save, and its answer may get lost. */
  const next: {
    before?: Partial<VersionRetention>;
    after?: Partial<VersionRetention>;
    fate?: "lost" | "never arrived" | "invalid";
    readFails?: boolean;
    /** Keeps the save, or the read after it, waiting until the test lets it go on. */
    holdSave?: () => Promise<void>;
    holdRead?: () => Promise<void>;
  } = {};
  const others = (change?: Partial<VersionRetention>) => {
    if (change && saved.versions) saved.versions = { ...saved.versions, ...change };
  };
  await page.route("**/api/filesv2/admin/configuration", async (route) => {
    const { versions, versionsBefore, token, ...settings } = route.request().postDataJSON();
    await next.holdSave?.();
    others(next.before);
    if (next.fate === "never arrived") return route.abort();
    if (next.fate === "invalid") return route.fulfill({ status: 400, json: { code: "invalid", message: "The server's own sentence." } });
    if (versions && !Bun.deepEquals(versions, saved.versions) && !Bun.deepEquals(versionsBefore, saved.versions))
      return route.fulfill({ status: 409, json: { code: "versions_changed", message: "The server's own sentence." } });
    if (versions) saved.versions = versions;
    saved.settings = settings;
    if (token) saved.token = token;
    others(next.after);
    return next.fate === "lost" ? route.abort() : route.fulfill({ json: { saved: true } });
  });
  await page.route("**/api/filesv2/admin?*", async (route) => {
    await next.holdRead?.();
    if (next.readFails) return route.abort();
    return route.fulfill({
      json: { ...settingsStates.einstellungen!(), configuration: { ...configuration, ...saved.settings, versions: saved.versions } },
    });
  });
  return { page, saved, next };
};
const settingsWords = {
  de: {
    group: "Versionen",
    fields: { last: "Letzte Versionen", days: "Tage", weeks: "Wochen", months: "Monate" },
    address: "Adresse",
    activity: "Aufbewahren für",
    save: "Speichern",
    discard: "Verwerfen",
    saved: "Gespeichert",
    blame: "Jemand hat die Zahlen",
    retry: "Erneut versuchen",
    open: "Prüfe die Zahlen, dann speichere.",
    done: "Es ist nichts mehr zu speichern.",
    lower: "Nach dem Speichern entfernt Dateien die Versionen, die nicht mehr passen",
    changed: "Nicht gespeichert: Die Zahlen der Versionen haben sich geändert.",
    noAnswer: "Nicht gespeichert: Es kam keine Antwort.",
    unsure: "also speichere noch einmal.",
    server: "Nicht gespeichert: The server's own sentence.",
  },
  en: {
    group: "Versions",
    fields: { last: "Last versions", days: "Days", weeks: "Weeks", months: "Months" },
    address: "Address",
    activity: "Keep for",
    save: "Save",
    discard: "Discard",
    saved: "Saved",
    blame: "Somebody changed the numbers",
    retry: "Try again",
    open: "Check the numbers, then save.",
    done: "There is nothing left to save.",
    lower: "Once you save, Files removes the versions that no longer fit",
    changed: "Not saved: The numbers of the versions have changed.",
    noAnswer: "Not saved: No answer came.",
    unsure: "so save once more.",
    server: "Not saved: The server's own sentence.",
  },
} as const;

/**
 * The person types 20 last versions (10 were saved, with 30 days and 12 months). Every row says what somebody else saves
 * and what happens to the save, then what the page says and which button the bar has. `reload` is a save like any other:
 * the page says "Saved" and reads itself again.
 */
const other = { same: { last: 20 }, another: { days: 365 }, both: { last: 20, days: 365 }, against: { last: 50 } };
type Row = {
  what: string;
  before?: Partial<VersionRetention>;
  after?: Partial<VersionRetention>;
  fate?: "lost" | "never arrived";
  readFails?: boolean;
  /** Typed besides the 20 last versions. */
  also?: "weeks" | "address" | "token";
  notice?: "open" | "done";
  button?: "save" | "retry";
  /** What the bar or a toast says about the save. */
  says?: "changed" | "noAnswer" | "unsure" | "server";
  lower?: true;
  reload?: true;
};
const afterSave: Row[] = [
  // Refused, or not refused because the numbers are the saved ones.
  { what: "same number, nothing left", before: other.same, reload: true },
  { what: "same number, a number left", before: other.same, also: "weeks", notice: "open", button: "retry", says: "changed" },
  { what: "another number, the own one left", before: other.another, notice: "open", button: "retry", says: "changed" },
  { what: "the own number changed otherwise", before: other.against, notice: "open", button: "retry", says: "changed", lower: true },
  { what: "both, nothing left", before: other.both, notice: "done" },
  { what: "both, a number left", before: other.both, also: "weeks", notice: "open", button: "retry", says: "changed" },
  { what: "both, another field left", before: other.both, also: "address", notice: "open", button: "retry", says: "changed" },
  { what: "refused, and the new numbers cannot be read", before: other.another, readFails: true, button: "retry", says: "server" },
  // The save arrived and its answer got lost.
  { what: "lost, nobody else", fate: "lost", reload: true },
  { what: "lost, another field too", fate: "lost", also: "address", reload: true },
  { what: "lost, same number", fate: "lost", after: other.same, reload: true },
  { what: "lost, same number, a token left", fate: "lost", after: other.same, also: "token", button: "save", says: "unsure" },
  { what: "lost, another number", fate: "lost", after: other.another, notice: "done" },
  {
    what: "lost, another number, a token left",
    fate: "lost",
    after: other.another,
    also: "token",
    notice: "open",
    button: "save",
    says: "unsure",
  },
  {
    what: "lost, the own number changed otherwise",
    fate: "lost",
    after: other.against,
    notice: "open",
    button: "retry",
    says: "noAnswer",
    lower: true,
  },
  { what: "lost, both", fate: "lost", after: other.both, notice: "done" },
  { what: "lost, both, a token left", fate: "lost", after: other.both, also: "token", notice: "open", button: "save", says: "unsure" },
  { what: "lost, and what is saved cannot be read", fate: "lost", readFails: true, button: "save", says: "unsure" },
  // The save never arrived.
  { what: "never arrived, nobody else", fate: "never arrived", button: "retry", says: "noAnswer" },
  { what: "never arrived, same number", fate: "never arrived", before: other.same, reload: true },
  {
    what: "never arrived, same number, a number left",
    fate: "never arrived",
    before: other.same,
    also: "weeks",
    button: "retry",
    says: "noAnswer",
  },
  {
    what: "never arrived, another number",
    fate: "never arrived",
    before: other.another,
    notice: "open",
    button: "retry",
    says: "noAnswer",
  },
  { what: "never arrived, both", fate: "never arrived", before: other.both, notice: "done" },
  {
    what: "never arrived, both, another field left",
    fate: "never arrived",
    before: other.both,
    also: "address",
    notice: "open",
    button: "retry",
    says: "noAnswer",
  },
];

test.each(["de", "en"] as const)(
  "after a save that was refused or got no answer, sentence and buttons fit what is saved and what is open (%s)",
  async (lang) => {
    const words = settingsWords[lang];
    for (const row of afterSave) {
      const { page, saved, next } = await openWithServer(lang);
      try {
        Object.assign(next, { before: row.before, after: row.after, fate: row.fate, readFails: row.readFails });
        const group = page.getByRole("region", { name: words.group, exact: true });
        const number = (field: keyof VersionRetention) => group.getByRole("spinbutton", { name: words.fields[field], exact: true });
        const address = page.getByRole("textbox", { name: words.address }).last();
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        await number("last").fill("20");
        if (row.also === "weeks") await number("weeks").fill("4");
        if (row.also === "address") await address.fill("https://office.example.org/");
        if (row.also === "token") await page.getByLabel("Token").fill("secret-token");
        if (row.reload) {
          await Promise.all([page.waitForEvent("domcontentloaded"), button(words.save).click()]);
          expect({ what: row.what, last: saved.versions?.last }).toEqual({ what: row.what, last: 20 });
          continue;
        }
        await button(words.save).click();
        // The outcome shows as the words of the bar or a toast, or as the notice when no bar is left.
        await page
          .getByText(row.says ? words[row.says] : words[row.notice!], { exact: false })
          .first()
          .waitFor();
        if (!row.button) await button(words.save).waitFor({ state: "hidden" });
        await settled(page);
        const count = (text: string) => page.getByText(text, { exact: false }).count();
        const shown = {
          what: row.what,
          open: await group.getByText(words.open, { exact: false }).count(),
          done: await group.getByText(words.done, { exact: false }).count(),
          lower: await group.getByText(words.lower, { exact: false }).count(),
          save: await button(words.save).count(),
          retry: await button(words.retry).count(),
          nothingSaved: (await count(words.changed)) + (await count(words.noAnswer)) + (await count(words.server)) > 0,
        };
        expect(shown).toEqual({
          what: row.what,
          open: row.notice === "open" ? 1 : 0,
          done: row.notice === "done" ? 1 : 0,
          lower: row.lower ? 1 : 0,
          save: row.button === "save" ? 1 : 0,
          retry: row.button === "retry" ? 1 : 0,
          nothingSaved: row.says !== undefined && row.says !== "unsure",
        });
        // What was typed is still there, over what is saved.
        expect(await number("last").inputValue()).toBe("20");
        if (row.also === "weeks") expect(await number("weeks").inputValue()).toBe("4");
        if (row.also === "address") expect(await address.inputValue()).toBe("https://office.example.org/");
        if (!row.readFails) expect(await number("days").inputValue()).toBe(String(saved.versions?.days));
        // The button that is offered works: the next save arrives, and everything typed is saved.
        if (!row.button) continue;
        Object.assign(next, { before: undefined, after: undefined, fate: undefined, readFails: undefined });
        if (row.says === "server") {
          await button(words.retry).click();
          await group.getByText(words.open, { exact: false }).waitFor();
        }
        await Promise.all([page.waitForEvent("domcontentloaded"), button(row.button === "save" ? words.save : words.retry).click()]);
        expect({ what: row.what, ...saved.versions }).toMatchObject({ what: row.what, last: 20, weeks: row.also === "weeks" ? 4 : 0 });
        if (row.before?.days ?? row.after?.days) expect(saved.versions?.days).toBe(365);
      } finally {
        await page.close();
      }
    }
  },
  180_000,
);

/**
 * What somebody types while a save runs, or while the page reads what is saved after an answer that got lost. The saved
 * 10 last versions and 365 days of activity are the start. The last entry stays open over what is saved, and numbers
 * that this page sent are nobody else's.
 */
type Meanwhile = {
  what: string;
  field: "last" | "activity";
  sent: string;
  then: string;
  while?: "read";
  after?: Partial<VersionRetention>;
  fate?: "lost" | "never arrived";
  readFails?: true;
  /** The save reaches the server only after the page has read what is saved. */
  lands?: true;
  says: "saved" | "noAnswer" | "unsure";
  button: "save" | "retry";
  /** The page does not know the saved numbers, so the next save is refused once and shows them. */
  refusedOnce?: true;
};
const meanwhile: Meanwhile[] = [
  { what: "typed back, answer late", field: "last", sent: "5", then: "10", says: "saved", button: "save" },
  { what: "typed back, answer lost", field: "last", sent: "5", then: "10", fate: "lost", says: "saved", button: "save" },
  { what: "typed back while reading", field: "last", sent: "5", then: "10", fate: "lost", while: "read", says: "saved", button: "save" },
  { what: "a third number", field: "last", sent: "5", then: "8", fate: "lost", says: "saved", button: "save" },
  { what: "activity typed back", field: "activity", sent: "30", then: "365", fate: "lost", says: "saved", button: "save" },
  {
    what: "typed back, another number by somebody else",
    field: "last",
    sent: "5",
    then: "10",
    fate: "lost",
    after: { days: 365 },
    says: "saved",
    button: "save",
  },
  { what: "typed back, never arrived", field: "last", sent: "5", then: "10", fate: "never arrived", says: "noAnswer", button: "retry" },
  {
    what: "typed back, arrives after the read",
    field: "last",
    sent: "5",
    then: "10",
    fate: "never arrived",
    lands: true,
    says: "noAnswer",
    button: "retry",
    refusedOnce: true,
  },
  {
    what: "typed back, nobody can read what is saved",
    field: "last",
    sent: "5",
    then: "10",
    fate: "lost",
    readFails: true,
    says: "unsure",
    button: "save",
    refusedOnce: true,
  },
];

test.each(["de", "en"] as const)(
  "an entry made while a save runs stays open over what is saved, and nobody else is blamed for it (%s)",
  async (lang) => {
    const words = settingsWords[lang];
    for (const row of meanwhile) {
      const { page, saved, next } = await openWithServer(lang);
      const gate = responseGate();
      try {
        Object.assign(next, { after: row.after, fate: row.fate, readFails: row.readFails });
        next[row.while === "read" ? "holdRead" : "holdSave"] = gate.hold;
        const field = page.getByRole("spinbutton", { name: row.field === "last" ? words.fields.last : words.activity, exact: true });
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        const count = (text: string) => page.getByText(text, { exact: false }).count();
        const stored = () => String(row.field === "last" ? saved.versions?.last : saved.settings.activityRetentionDays);
        await field.fill(row.sent);
        // Subscribe before the click: the read can follow the lost answer at once.
        const reading = row.while === "read" ? page.waitForRequest("**/api/filesv2/admin?*") : undefined;
        await Promise.all([reading, button(words.save).click()]);
        await field.fill(row.then);
        await gate.release();
        await page
          .getByText(words[row.says], { exact: row.says === "saved" })
          .first()
          .waitFor();
        await settled(page);
        expect({
          what: row.what,
          field: await field.inputValue(),
          stored: stored(),
          save: await button(words.save).count(),
          retry: await button(words.retry).count(),
          blame: await count(words.blame),
          open: await count(words.open),
          done: await count(words.done),
        }).toEqual({
          what: row.what,
          field: row.then,
          stored: row.fate === "never arrived" ? "10" : row.sent,
          save: row.button === "save" ? 1 : 0,
          retry: row.button === "retry" ? 1 : 0,
          blame: row.after ? 1 : 0,
          open: row.after ? 1 : 0,
          done: 0,
        });
        // The entry can be saved with the button that is there.
        if (row.lands && saved.versions) saved.versions = { ...saved.versions, last: Number(row.sent) };
        Object.assign(next, { after: undefined, fate: undefined, readFails: undefined, holdRead: undefined, holdSave: undefined });
        if (row.refusedOnce) {
          await button(words[row.button]).click();
          await page.getByText(words.changed, { exact: false }).first().waitFor();
          await settled(page);
          expect([await field.inputValue(), await count(words.blame)]).toEqual([row.then, 0]);
        }
        await Promise.all([page.waitForEvent("domcontentloaded"), button(row.refusedOnce ? words.retry : words[row.button]).click()]);
        expect({ what: row.what, stored: stored() }).toEqual({ what: row.what, stored: row.then });
      } finally {
        gate.close();
        await page.close();
      }
    }
  },
  120_000,
);

/** Every field of the settings page: what somebody types first and as a third value. A switch has only two states. */
const settingsFields: { area: string; label: string; first?: string; third?: string }[] = [
  { area: "Filegate", label: "Adresse", first: "http://files-a.example.org", third: "http://files-b.example.org" },
  { area: "Filegate", label: "Token", first: "secret-a", third: "secret-b" },
  { area: "Cloud-Ablagen", label: "Root", first: "cloud-a", third: "cloud-b" },
  { area: "Cloud-Ablagen", label: "Neue Ablagen", first: "Objektspeicher", third: "Objektspeicher" },
  { area: "Cloud-Ablagen", label: "Verzeichnisse automatisch anlegen" },
  { area: "Cloud-Ablagen", label: "Verwaiste Verzeichnisse automatisch archivieren" },
  ...["Cloud-Ablagen", "FreeIPA-Ablagen"].flatMap((area) =>
    ["Basis", "Persönliche Verzeichnisse", "Gruppenverzeichnisse", "Archiv"].map((label, index) => ({
      area,
      label,
      first: `a-${index}`,
      third: `b-${index}`,
    })),
  ),
  { area: "FreeIPA-Ablagen", label: "Root", first: "ipa-a", third: "ipa-b" },
  { area: "FreeIPA-Ablagen", label: "Persönliche Verzeichnisse automatisch anlegen" },
  { area: "Collabora Online", label: "Adresse", first: "https://office-a.example.org", third: "https://office-b.example.org" },
  { area: "Collabora Online", label: "Format neuer Dokumente", first: "Microsoft Office", third: "Microsoft Office" },
  { area: "Collabora Online", label: "Interne Collabora-Adresse", first: "http://in-a.example.org", third: "http://in-b.example.org" },
  {
    area: "Collabora Online",
    label: "Adresse von Dateien für Collabora",
    first: "http://wopi-a.example.org",
    third: "http://wopi-b.example.org",
  },
  { area: "Aktivität", label: "Aufbewahren für", first: "90", third: "30" },
  { area: "Versionen", label: "Letzte Versionen", first: "20", third: "8" },
  { area: "Versionen", label: "Tage", first: "60", third: "20" },
  { area: "Versionen", label: "Wochen", first: "4", third: "2" },
  { area: "Versionen", label: "Monate", first: "24", third: "6" },
  // Last, because the switches of an area work only while it is on.
  { area: "Cloud-Ablagen", label: "Aktiv" },
  { area: "FreeIPA-Ablagen", label: "Aktiv" },
];

test.each(
  (["typed back", "a third value", "the other fields"] as const).flatMap((entry) =>
    (["lost", "late", "refused"] as const).map((answer) => [entry, answer] as const),
  ),
)(
  "every field keeps what is typed while a save runs: %s, answer %s",
  async (entry, answer) => {
    const { page, saved, next } = await openWithServer("de");
    const gate = responseGate();
    try {
      const words = settingsWords.de;
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      await page.locator("details").evaluateAll((folds) => {
        for (const fold of folds) if (fold instanceof HTMLDetailsElement) fold.open = true;
      });
      const place = ({ area, label }: { area: string; label: string }) =>
        page
          .getByRole("region", { name: area, exact: true })
          .locator(".fa-srow")
          .filter({ has: page.locator(".fa-l").getByText(label, { exact: true }) })
          .locator(".fa-ctl");
      const control = (field: { area: string; label: string }) => place(field).locator("input, button, [role=combobox]").first();
      // A field that joins the page later belongs in the list above.
      expect(await page.locator(".fa-srow").count()).toBe(settingsFields.length);
      const read = async (field: { area: string; label: string }) => {
        const node = control(field);
        return node.evaluate((element) =>
          element.getAttribute("role") === "switch" || (element instanceof HTMLInputElement && element.type === "checkbox")
            ? String(element.getAttribute("aria-checked") ?? (element instanceof HTMLInputElement && element.checked))
            : element instanceof HTMLInputElement
              ? element.value
              : (element.textContent ?? "").trim(),
        );
      };
      const write = async (field: { area: string; label: string }, value: string) => {
        const shown = await read(field);
        if (shown === value) return;
        const node = control(field);
        if (value === "true" || value === "false") return place(field).locator(".k2-switch").click();
        if (await node.evaluate((element) => element instanceof HTMLInputElement)) return node.fill(value);
        await node.click();
        await page.getByRole("option", { name: value, exact: false }).click();
      };
      const readAll = async () => {
        const shown: Record<string, string> = {};
        for (const field of settingsFields) shown[`${field.area}: ${field.label}`] = await read(field);
        return shown;
      };
      const start = await readAll();
      const before = (field: { area: string; label: string }) => start[`${field.area}: ${field.label}`]!;
      const changed = (field: (typeof settingsFields)[number]) => field.first ?? String(before(field) !== "true");
      const [last] = settingsFields.filter((field) => field.label === "Letzte Versionen");
      for (const field of entry === "the other fields" ? [last!] : settingsFields) await write(field, changed(field));
      Object.assign(next, {
        holdSave: gate.hold,
        fate: answer === "lost" ? "lost" : undefined,
        before: answer === "refused" ? { days: 200 } : undefined,
      });
      await button(words.save).click();
      if (entry === "typed back") for (const field of settingsFields.toReversed()) await write(field, before(field));
      if (entry === "a third value") for (const field of settingsFields) if (field.third) await write(field, field.third);
      if (entry === "the other fields") for (const field of settingsFields) await write(field, changed(field));
      const typed = await readAll();
      await gate.release();
      // Nobody can see whether a token is saved, so after a lost answer it takes one more save.
      const tokenSent = entry !== "the other fields";
      const says = answer === "refused" ? words.changed : answer === "lost" && tokenSent ? words.unsure : words.saved;
      await page
        .getByText(says, { exact: says === words.saved })
        .first()
        .waitFor();
      await settled(page);
      expect(await readAll()).toEqual(typed);
      expect(saved.versions).toEqual(
        answer === "refused"
          ? { last: 10, days: 200, weeks: 0, months: 12 }
          : tokenSent
            ? { last: 20, days: 60, weeks: 4, months: 24 }
            : { last: 20, days: 30, weeks: 0, months: 12 },
      );
      const count = (text: string) => page.getByText(text, { exact: false }).count();
      expect({
        blame: await count(words.blame),
        open: await count(words.open),
        done: await count(words.done),
        // The page warns as soon as what is typed is lower than what is saved by now.
        lower: await count(words.lower),
      }).toEqual({
        blame: answer === "refused" ? 1 : 0,
        open: answer === "refused" ? 1 : 0,
        done: 0,
        lower: answer !== "refused" && entry === "the other fields" ? 0 : 1,
      });
      Object.assign(next, { holdSave: undefined, fate: undefined, before: undefined });
      await Promise.all([page.waitForEvent("domcontentloaded"), button(answer === "refused" ? words.retry : words.save).click()]);
      const value = (area: string, label: string) => typed[`${area}: ${label}`]!;
      const paths = (area: string) => ({
        enabled: value(area, "Aktiv") === "true",
        root: value(area, "Root"),
        prefix: value(area, "Basis"),
        homes: value(area, "Persönliche Verzeichnisse"),
        groups: value(area, "Gruppenverzeichnisse"),
        archive: value(area, "Archiv"),
      });
      expect(saved.settings).toMatchObject({
        activityRetentionDays: Number(value("Aktivität", "Aufbewahren für")),
        url: value("Filegate", "Adresse"),
        cloud: {
          ...paths("Cloud-Ablagen"),
          autoCreate: value("Cloud-Ablagen", "Verzeichnisse automatisch anlegen") === "true",
          autoArchive: value("Cloud-Ablagen", "Verwaiste Verzeichnisse automatisch archivieren") === "true",
        },
        freeipa: {
          ...paths("FreeIPA-Ablagen"),
          autoCreate: value("FreeIPA-Ablagen", "Persönliche Verzeichnisse automatisch anlegen") === "true",
        },
        collabora: {
          url: value("Collabora Online", "Adresse"),
          internalUrl: value("Collabora Online", "Interne Collabora-Adresse"),
          wopiOrigin: value("Collabora Online", "Adresse von Dateien für Collabora"),
          documentFormat: entry === "typed back" ? "odf" : "ooxml",
        },
      });
      expect(saved.settings.cloud.newStorage ?? "filegate").toBe(entry === "typed back" ? "filegate" : "s3");
      expect(saved.versions).toEqual({
        last: Number(value("Versionen", "Letzte Versionen")),
        days: Number(value("Versionen", "Tage")),
        weeks: Number(value("Versionen", "Wochen")),
        months: Number(value("Versionen", "Monate")),
      });
      expect(saved.token).toBe(
        entry === "a third value" ? "secret-b" : entry === "typed back" && answer === "refused" ? undefined : "secret-a",
      );
    } finally {
      gate.close();
      await page.close();
    }
  },
  90_000,
);

test("discarding while nobody knows what is saved shows it as soon as it can be read; until then the bar stays", async () => {
  const { page, next } = await openWithServer("de");
  try {
    const words = settingsWords.de;
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const last = page.getByRole("spinbutton", { name: words.fields.last, exact: true });
    Object.assign(next, { fate: "lost", readFails: true });
    await last.fill("5");
    await button(words.save).click();
    await page.getByText(words.unsure, { exact: false }).first().waitFor();
    await Promise.all([page.waitForEvent("requestfailed"), button(words.discard).click()]);
    await settled(page);
    expect([await last.inputValue(), await button(words.save).count()]).toEqual(["10", 1]);
    next.readFails = false;
    await button(words.discard).click();
    await button(words.save).waitFor({ state: "hidden" });
    // The save had arrived: 5 is what is saved, and the page says nothing about somebody else.
    expect(await last.inputValue()).toBe("5");
    expect(await page.getByText(words.blame, { exact: false }).count()).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);

test("an entry typed back while a refused save runs leaves nothing open, and the reason does not reach the next change", async () => {
  for (const fate of ["invalid", undefined] as const) {
    const { page, next } = await openWithServer("de");
    const gate = responseGate();
    try {
      const words = settingsWords.de;
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      const last = page.getByRole("spinbutton", { name: words.fields.last, exact: true });
      const failure = page.getByText("Nicht gespeichert:", { exact: false });
      Object.assign(next, { fate, before: fate ? undefined : other.another, holdSave: gate.hold });
      await last.fill("5");
      await button(words.save).click();
      await last.fill("10");
      await gate.release();
      // The server refused the entry, or somebody else changed another number.
      await page
        .getByText(fate ? "The server's own sentence." : words.done, { exact: false })
        .first()
        .waitFor();
      await button(words.save).waitFor({ state: "hidden" });
      expect([await last.inputValue(), await button(words.retry).count()]).toEqual(["10", 0]);
      await last.fill("12");
      await button(words.save).waitFor();
      expect(await failure.count()).toBe(0);
    } finally {
      gate.close();
      await page.close();
    }
  }
}, 60_000);

test.each([1440, 390])(
  "with nothing left to save the notice says so, and it follows the next change and its discard (%s)",
  async (width) => {
    const { page, next } = await openWithServer("de");
    try {
      const words = settingsWords.de;
      await page.setViewportSize({ width, height: 900 });
      next.before = other.both;
      const group = page.getByRole("region", { name: words.group, exact: true });
      const save = page.getByRole("button", { name: words.save, exact: true });
      const done = group.getByText(words.done, { exact: false });
      const open = group.getByText(words.open, { exact: false });
      await group.getByRole("spinbutton", { name: words.fields.last, exact: true }).fill("20");
      await save.click();
      await done.waitFor();
      await save.waitFor({ state: "hidden" });
      await settled(page);
      expect(await inView(done)).toBe(true);
      await shot(page, "version-numbers-already-saved", width);
      // The next change is a new one: the bar offers to save it and speaks of no failure, and the notice agrees.
      await group.getByRole("spinbutton", { name: words.fields.weeks, exact: true }).fill("4");
      await save.waitFor();
      await open.waitFor();
      expect([await done.count(), await page.getByText("Nicht gespeichert:", { exact: false }).count()]).toEqual([0, 0]);
      await page.getByRole("button", { name: "Verwerfen" }).click();
      await save.waitFor({ state: "hidden" });
      await done.waitFor();
      expect(await open.count()).toBe(0);
    } finally {
      await page.close();
    }
  },
  60_000,
);

test("a save refused because the numbers cannot be read any more does not claim to show new ones", async () => {
  const { page, saved } = await openWithServer("de");
  try {
    const words = settingsWords.de;
    saved.versions = null;
    const group = page.getByRole("region", { name: words.group, exact: true });
    const last = group.getByRole("spinbutton", { name: words.fields.last, exact: true });
    await last.fill("20");
    await page.getByRole("button", { name: words.save, exact: true }).click();
    await group.getByText("Die gespeicherten Zahlen sind nicht lesbar", { exact: false }).waitFor();
    expect(await group.getByText(words.open, { exact: false }).count()).toBe(0);
    expect(await last.inputValue()).toBe("20");
    expect(await group.getByRole("spinbutton", { name: words.fields.days, exact: true }).inputValue()).toBe("");
    expect(await page.getByRole("button", { name: words.retry }).count()).toBe(1);
  } finally {
    await page.close();
  }
}, 60_000);

test("version numbers that cannot be read show empty, and saving without new ones keeps what is stored", async () => {
  const page = await open("einstellungen-unlesbar");
  try {
    const group = page.getByRole("region", { name: "Versionen", exact: true });
    const last = group.getByRole("spinbutton", { name: "Letzte Versionen", exact: true });
    expect(await last.inputValue()).toBe("");
    await group.getByText("deshalb wird zurzeit keine Version entfernt", { exact: false }).waitFor();
    expect(await last.getAttribute("aria-invalid")).toBeNull();
    await page.getByLabel("Token").fill("secret-token");
    await saveSettings(page);
    expect(posted("/api/filesv2/admin/configuration")[0]!.body).not.toHaveProperty("versions");
    // One number alone is no rule yet: the empty ones are asked for.
    await group.getByRole("spinbutton", { name: "Tage", exact: true }).fill("7");
    await group.getByText("Gib eine ganze Zahl von 1 bis 100 ein.").waitFor();
  } finally {
    await page.close();
  }
}, 60_000);

test.each([1440, 390])(
  "a new template starts from every list of templates, once on the phone (%s)",
  async (width) => {
    for (const state of ["vorlagen", "vorlagen-leer"]) {
      const page = await open(state);
      try {
        await page.setViewportSize({ width, height: 844 });
        await settled(page);
        // without a template the way in stands in the sentence of the empty place
        const create = page.getByRole("button", { name: /^(Neue Vorlage|eine Vorlage anlegen)$/ });
        if (width === 390) expect({ state, count: await create.count() }).toEqual({ state, count: 1 });
        await create.first().click();
        await page.getByRole("dialog", { name: "Neue Vorlage", exact: true }).waitFor();
      } finally {
        await page.close();
      }
    }
  },
  60_000,
);

test("a retention outside 30 to 3,650 days is not sent and the bar says why", async () => {
  const page = await open("einstellungen");
  try {
    await page.getByRole("spinbutton", { name: "Aufbewahren für" }).fill("20");
    await page.getByRole("button", { name: "Speichern" }).click();
    await page.getByText("Gib eine ganze Zahl von 30 bis 3.650 Tagen ein.").waitFor({ state: "visible" });
    expect(posted("/api/filesv2/admin/configuration")).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);
