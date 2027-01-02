import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../../packages/ui/test/browser";

const ui = `${resolve(import.meta.dir, "../../../../../../../packages/ui")}/`;
// axe-core comes from @k2b/ui's test tools (loaded as a script below); only its run and its violations are read here
type AxeViolation = { id: string; impact: string | null; nodes: { target: string[] }[] };
declare global {
  interface Window {
    axe?: { run: (context: unknown, options: unknown) => Promise<{ violations: AxeViolation[] }> };
  }
}
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", ui), "utf8");
let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
const deletes: string[] = [];
const accessLoads: string[] = [];
beforeAll(async () => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "admin-notebooks.browser-harness.tsx")],
    target: "browser",
    conditions: ["browser"],
    format: "esm",
    plugins: [
      {
        name: "solid-admin-notebooks-test",
        setup(builder) {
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
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the admin harness.");
  const bundle = await build.outputs[0]!.text();
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", `${resolve(import.meta.dir, "../../../../../../../packages/cloud")}/`))
  ).default;
  const sheet = async (entry: string) => {
    const output = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
    if (!output.success) throw new AggregateError(output.logs, `Could not compile ${entry}.`);
    return output.outputs[0]!.text();
  };
  // the shipped page-head order and cascade: Cloud, the app, then v2
  const css = [
    "@layer properties, theme, base, components, utilities;",
    await sheet(resolve(import.meta.dir, "../../styles/app.css")),
    await sheet(resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css")),
    await Bun.file(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css"))).text(),
  ].join("\n");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/harness.js")
        return new Response(bundle, { headers: { "content-type": "application/javascript; charset=utf-8" } });
      if (/^\/(fonts\/)?[a-zA-Z0-9._-]+\.(woff2|css)$/.test(url.pathname))
        return new Response(Bun.file(resolve(ui, "dist", url.pathname.slice(1))));
      // deleting a notebook: the one nobody can reach is refused, the others go
      const deleted = /^\/api\/notebooks\/(\w+)$/.exec(url.pathname);
      if (deleted && request.method === "DELETE") {
        deletes.push(deleted[1]!);
        return deleted[1] === "nb0004"
          ? Response.json({ message: "Das Notizbuch ist gesperrt." }, { status: 409 })
          : new Response(null, { status: 204 });
      }
      // a notebook's access, as the platform's dialog shows it
      const access = /^\/api\/notebooks\/(\w+)\/access$/.exec(url.pathname);
      if (access && request.method === "GET") {
        accessLoads.push(access[1]!);
        return Response.json([]);
      }
      if (url.pathname.startsWith("/api/")) return new Response("Not found", { status: 404 });
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style></head><body class="k2b-ui" style="margin:0"><div id="root" class="k2-ui" data-k2-host-navigation style="position:fixed;inset:0;display:flex"></div><script type="module" src="/harness.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  });
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

// every page's errors; a view transition that a navigation cuts short is the browser's, not the page's
const errors: string[][] = [];
afterEach(() => {
  expect(
    errors
      .splice(0)
      .flat()
      .filter((message) => !message.includes("ViewTransition")),
  ).toEqual([]);
});
const open = async (path: string, width = 1440) => {
  const page = await browser.newPage({
    viewport: { width, height: width < 600 ? 844 : 900 },
    isMobile: width < 600,
    hasTouch: width < 1024,
  });
  errors.push(pageErrors(page));
  await page.goto(new URL(path, server.url).href);
  await page.locator("[data-k2-workspace]").waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
};

// the ported list (styles/admin.port.css): one row per notebook, its cells in role order
const row = (page: Page, name: string) => page.locator(".nb-ad-row", { hasText: name });
const cell = (page: Page, name: string, index: number) => row(page, name).locator("td").nth(index);

for (const width of [1440, 1024, 390]) {
  test(`${width}: the notebooks are a clean v2 admin screen whose views name what needs a look`, async () => {
    const page = await open("/admin/notebooks", width);
    try {
      const outline = await describeV2Page(page, "#root");
      expect(outline.includes("Problems (") ? outline : "").toBe("");
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      // no figure above the list: the exceptions are the head's views with their counts
      expect(await page.locator('[data-k2-part="Band"], [data-k2-part="Spark"]').count()).toBe(0);
      const views = page.locator('[data-slot="head"] [data-k2-part="Tabs"]');
      if (width > 600)
        expect((await views.locator(".k2-tab:not([hidden])").allTextContents()).map((text) => text.replace(/\s+/g, " ").trim())).toEqual([
          "Alle24",
          "Ohne Zugriff1",
          "Unverändert seit 30 Tagen6",
        ]);
      expect(await views.locator('[aria-current="page"]').first().textContent()).toContain("Alle");
      // every notebook carries its mark, also in the phone's rows
      expect(await page.locator(".nb-ad-row .nb-ad-mark").filter({ visible: true }).count()).toBeGreaterThanOrEqual(8);
      if (width > 600) {
        expect(await page.getByRole("table").getAttribute("aria-rowcount")).toBe("25");
        expect(await page.getByRole("columnheader").allTextContents()).toEqual([
          "Notizbuch",
          "Zugriff",
          "Notizen",
          "Änderungen 30 T.",
          "Zuletzt",
        ]);
        // the table fits beside the admin bar: no column runs out of sight
        expect(
          await page
            .locator(".nb-admin")
            .first()
            .evaluate((list) => list.scrollWidth <= list.clientWidth),
        ).toBe(true);
        // the one picture of a row: who has access; nobody is the exception, in red with its word
        expect(await row(page, "Handbuch Lager").locator(".nb-ad-stack").getAttribute("aria-label")).toBe("6 mit Zugriff");
        expect((await cell(page, "Handbuch Lager", 2).textContent())?.trim()).toBe("148");
        // the changes of 30 days, from the same statement as the row
        expect(Number((await cell(page, "Handbuch Lager", 3).textContent())?.trim().replace(".", ""))).toBeGreaterThan(0);
        const nobody = cell(page, "Altes Wiki", 1);
        expect((await nobody.textContent())?.trim()).toBe("niemand");
        expect(await nobody.locator(".nb-ad-dot").count()).toBe(1);
        expect(await nobody.locator('[data-k2-part="Chip"]').count()).toBe(0);
        // a long standstill waits; an unknown last change says so
        expect(await cell(page, "Altes Wiki", 4).locator('[data-tone="warn"]').count()).toBe(1);
        expect((await cell(page, "Recht", 4).textContent())?.trim()).toBe("unbekannt");
      } else {
        // two lines per row: the name, then its notes, who can reach it and its last change; the exception in red
        await page.getByText("148 Notizen · 6 mit Zugriff").waitFor({ state: "visible" });
        await page.getByText("Niemand hat Zugriff").first().waitFor({ state: "visible" });
      }
    } finally {
      await page.close();
    }
  }, 60_000);
}

test("a notebook opens beside the list from its row, with its changes, access, writers and history", async () => {
  const page = await open("/admin/notebooks");
  try {
    // no detail while none is open: the list has the whole width
    expect(await page.locator('[data-k2-part="Pane"][data-detail]').count()).toBe(0);
    await row(page, "Handbuch Lager").getByRole("link", { name: "Handbuch Lager" }).click();
    await page.waitForURL((url) => url.searchParams.get("open") === "nb0000");
    const detail = page.locator('[data-k2-part="Pane"][data-detail]');
    await detail.waitFor();
    expect(await detail.getAttribute("aria-label")).toBe("Handbuch Lager");
    // its facts as words, no figures with charts
    expect(await detail.locator('[data-k2-part="Cells.Cell"], [data-k2-part="Spark"]').count()).toBe(0);
    expect(await detail.locator("dt").allTextContents()).toEqual(expect.arrayContaining(["Notizen", "Änderungen", "Zuletzt"]));
    await detail.getByRole("region", { name: "Zugriff" }).getByText("Ada Renz").waitFor({ state: "visible" });
    await detail.getByRole("region", { name: "Zugriff" }).getByText("Konto · Ruht", { exact: true }).waitFor({ state: "visible" });
    await detail.getByRole("region", { name: "Wer schreibt" }).getByText("42 Änderungen").waitFor({ state: "visible" });
    const history = detail.getByRole("region", { name: "Verlauf" });
    await history.getByText("Wareneingang", { exact: false }).first().waitFor({ state: "visible" });
    const events = history.locator(".k2-event[data-timeline]");
    expect(await events.count()).toBe(5);
    expect(await history.locator(".k2-event[data-connected]").count()).toBe(4);
    expect(await events.first().locator(".k2-row-l1 strong").textContent()).toBe("Wareneingang");
    expect(await events.first().locator(".k2-row-l1").textContent()).toContain("Bearbeitet");
    expect(await events.first().locator(".k2-row-l2").textContent()).toContain("Ada Renz");
    expect(await events.first().locator("time[datetime]").count()).toBe(1);
    // a change of the boxes' look names the kind of box
    expect(await events.last().locator(".k2-row-l1").textContent()).toContain("Aussehen eines Kastens geändert · Rezept");
    expect(
      await events
        .first()
        .locator(".k2-av")
        .evaluate((face) => {
          const bounds = face.getBoundingClientRect();
          return [bounds.width, bounds.left - face.closest('[data-k2-part="Pane"]')!.getBoundingClientRect().left];
        }),
    ).toEqual([17, 20]);
    // the list keeps its width beside it, and the open row is marked
    expect(
      await page.locator('[data-k2-part="Pane"]:not([data-detail])').evaluate((pane) => pane.getBoundingClientRect().width),
    ).toBeLessThan(800);
    // closing returns to the list as it was
    expect(await detail.getByRole("link", { name: "Schließen" }).getAttribute("href")).toBe("/admin/notebooks");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  } finally {
    await page.close();
  }
}, 60_000);

test("an open notebook nobody can reach says so at its head, with the way to give access", async () => {
  const page = await open("/admin/notebooks?open=nb0004");
  try {
    const notice = page.locator('[data-k2-part="Pane"][data-detail]').getByRole("alert");
    await notice.getByText("Niemand hat Zugriff").waitFor({ state: "visible" });
    await notice.getByRole("button", { name: "Berechtigungen" }).waitFor({ state: "visible" });
    // said once: no section that lists nobody a second time
    expect(await page.locator('[data-k2-part="Pane"][data-detail]').getByRole("region", { name: "Zugriff" }).count()).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);

test("a list without notebooks shows a motif and one sentence in the middle of its place", async () => {
  for (const [name, address, motif, sentence] of [
    ["none", "/admin/notebooks?empty=1", "folder", "Notizbücher erscheinen hier, sobald jemand eines anlegt."],
    [
      "view-done",
      "/admin/notebooks?empty=1&view=noaccess",
      "done",
      "Hier erscheinen Notizbücher, die nur noch die Administration erreicht.",
    ],
    ["search", "/admin/notebooks?empty=1&search=Zeppelin", "search", "Keine Treffer für „Zeppelin“. Du kannst die Suche leeren."],
  ] as const) {
    for (const width of [1440, 390]) {
      const page = await open(address, width);
      try {
        const empty = page.locator('[data-k2-part="Empty"]');
        await empty.waitFor();
        expect(await empty.locator(".k2-ill").getAttribute("data-name")).toBe(motif);
        expect(await empty.getByRole("heading").count()).toBe(0);
        expect(await empty.locator(".k2-state-text").textContent()).toBe(sentence);
        const off = await empty.evaluate((place) => {
          const [box, picture] = [place, place.querySelector(".k2-ill")!].map((element) => element.getBoundingClientRect());
          return Math.abs(picture!.left + picture!.width / 2 - (box!.left + box!.width / 2));
        });
        expect(off).toBeLessThanOrEqual(1);
        if (process.env.NOTEBOOKS_V2_SHOTS)
          await page.screenshot({ path: resolve(process.env.NOTEBOOKS_V2_SHOTS, `notebooks-admin-${name}-${width}.png`) });
      } finally {
        await page.close();
      }
    }
  }
}, 60_000);

test("the search goes into the address, and an empty result says so", async () => {
  const page = await open("/admin/notebooks");
  try {
    const search = page.getByRole("searchbox", { name: "Notizbücher durchsuchen" });
    await search.fill("Lager");
    await search.press("Enter");
    await page.waitForURL((url) => url.searchParams.get("search") === "Lager");
  } finally {
    await page.close();
  }
  const empty = await open("/admin/notebooks?empty=1&search=Zeppelin");
  try {
    await empty.getByText("Keine Treffer für „Zeppelin“.").waitFor();
    // nothing found is said once, by the empty table, which offers to reset the search; no figures
    expect(await empty.locator('[data-k2-part="Band"], [data-k2-part="Cells"]').count()).toBe(0);
    expect(await empty.getByRole("link", { name: "die Suche leeren" }).getAttribute("href")).toBe("/admin/notebooks");
  } finally {
    await empty.close();
  }
}, 60_000);

test("the open notebook's menu deletes after asking, and a refused delete says so in a few fixed words", async () => {
  const page = await open("/admin/notebooks?open=nb0004");
  try {
    await page.getByRole("button", { name: "Aktionen für Altes Wiki" }).click();
    await page.getByRole("menuitem", { name: "Löschen" }).click();
    // nothing happens before the question is answered, and it says what ends with the notebook
    await page.getByRole("alertdialog").getByText("Auch die Dienstkonten des Notizbuchs enden").waitFor();
    expect(deletes).toEqual([]);
    // the menu has closed: the question stands alone
    expect(await page.getByRole("menu").filter({ visible: true }).count()).toBe(0);
    await page.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
    await page.locator('[data-k2-part="Toast"]').getByText("Notizbuch nicht gelöscht").waitFor();
    // the server's words stay out of the toast
    expect(await page.locator('[data-k2-part="Toast"]').getByText("Das Notizbuch ist gesperrt.").count()).toBe(0);
    expect(deletes).toEqual(["nb0004"]);
  } finally {
    deletes.length = 0;
    await page.close();
  }
}, 60_000);

test("a network that fails says so in fixed words, for the access and for deleting", async () => {
  const page = await open("/admin/notebooks?open=nb0000");
  try {
    await page.route("**/api/notebooks/**", (route) => route.abort("internetdisconnected"));
    const menu = page.getByRole("button", { name: "Aktionen für Handbuch Lager" });
    await page.getByRole("button", { name: "Berechtigungen", exact: true }).click();
    await page.locator('[data-k2-part="Toast"]').getByText("Zugriff nicht geladen").waitFor();
    await menu.click();
    await page.getByRole("menuitem", { name: "Löschen" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
    await page.locator('[data-k2-part="Toast"]').getByText("Notizbuch nicht gelöscht").waitFor();
  } finally {
    await page.close();
  }
}, 60_000);

for (const width of [1440, 390]) {
  test(`${width}: a failed continuation keeps the window and retries the same filtered page, including its detail links`, async () => {
    const page = await open("/admin/notebooks?pages=2&view=quiet&search=Archiv", width);
    const more = Promise.withResolvers<void>();
    try {
      const queries: string[] = [];
      await page.route("**/api/notebooks/admin/activity?*", async (route) => {
        const params = new URL(route.request().url()).searchParams;
        queries.push([params.get("page"), params.get("view"), params.get("search")].join("/"));
        if (queries.length === 1) return route.fulfill({ status: 503, json: { message: "Unavailable" } });
        await more.promise;
        const items = Array.from({ length: 25 }, (_, i) => ({
          id: "nb" + String(99 + i).padStart(4, "0"),
          name: "Archiv " + (99 + i),
          icon: null,
          permissionCount: 0,
          noteCount: 0,
          lastActivityAt: null,
          changes: 0,
          access: [],
        }));
        return route.fulfill({ json: { page: 2, items, total: 124, hasMore: false } });
      });
      const list = page.locator(".nb-admin").first();
      const bottom = () =>
        list.evaluate((node) => {
          node.scrollTop = node.scrollHeight;
        });
      expect(await page.locator(".nb-ad-row").count()).toBeLessThan(80);
      expect(queries).toEqual([]);
      await bottom();
      const retry = page.locator('[data-k2-part="Failed"] button');
      await retry.waitFor({ timeout: 5000 });
      expect(await row(page, "Archiv 99").count()).toBe(1);
      const previousHeight = await list.evaluate((node) => node.scrollHeight);
      await retry.click();
      await retry.waitFor({ state: "detached" });
      // The retry clears the error before the new rows arrive. Scroll only once the list has grown.
      expect(await row(page, "Archiv 99").count()).toBe(1);
      more.resolve();
      await page.waitForFunction((height) => document.querySelector(".nb-admin")!.scrollHeight > height, previousHeight);
      await bottom();
      const last = row(page, "Archiv 123").locator("a");
      await last.waitFor({ timeout: 5000 });
      expect(await last.getAttribute("href")).toBe("/admin/notebooks?view=quiet&search=Archiv&page=2&open=nb0123");
      expect(await row(page, "Archiv 123").getAttribute("aria-rowindex")).toBe("125");
      expect(queries).toEqual(["2/quiet/Archiv", "2/quiet/Archiv"]);
      await list.evaluate((node) => {
        node.scrollTop = 0;
      });
      await row(page, "Archiv 0").waitFor({ timeout: 5000 });
      expect(await last.count()).toBe(0);
    } finally {
      more.resolve();
      await page.close();
    }
  }, 60_000);
}

test("losing access while scrolling hides the notebooks and the open detail", async () => {
  const page = await open("/admin/notebooks?pages=2&open=nb0000");
  try {
    await page.route("**/api/notebooks/admin/activity?*", (route) => route.fulfill({ status: 403, json: {} }));
    const detail = page.locator('[data-k2-part="Pane"][data-detail]');
    await detail.waitFor();
    const list = page.locator(".nb-admin").first();
    const denied = page.waitForResponse(
      (response) => response.url().includes("/api/notebooks/admin/activity?") && response.status() === 403,
    );
    // Send the gesture and its movement to the same scrollport while the detail pane opens.
    await list.evaluate((node) => {
      node.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: node.scrollHeight }));
      node.scrollTop = node.scrollHeight;
    });
    await denied;
    await page.locator('[data-k2-part="Failed"]').waitFor();
    expect(await page.locator('[data-k2-part="Failed"] .k2-state-text').textContent()).toBe(
      "Du hast keinen Zugriff mehr auf die Notizbuch-Verwaltung. Erneut versuchen",
    );
    expect(await detail.count()).toBe(0);
    expect(await page.locator(".nb-ad-row").count()).toBe(0);
    expect(await page.locator('[data-k2-part="Failed"] button').isEnabled()).toBe(true);
  } finally {
    await page.close();
  }
}, 60_000);

test("a link to page two starts at that page and scrolling up reaches the first notebook", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  errors.push(pageErrors(page));
  try {
    const queries: string[] = [];
    await page.route("**/api/notebooks/admin/activity?*", (route) => {
      queries.push(new URL(route.request().url()).searchParams.toString());
      const items = Array.from({ length: 100 }, (_, i) => ({
        id: "nb" + String(i).padStart(4, "0"),
        name: "Archiv " + i,
        icon: null,
        permissionCount: 0,
        noteCount: 0,
        lastActivityAt: null,
        changes: 0,
        access: [],
      }));
      return route.fulfill({ json: { page: 1, items, total: 124, hasMore: true } });
    });
    await page.goto(new URL("/admin/notebooks?pages=2&page=2&search=Archiv", server.url).href);
    const list = page.locator(".nb-admin").first();
    await page.waitForFunction(() => (document.querySelector(".nb-admin")?.scrollTop ?? 0) > 4000);
    expect(await row(page, "Archiv 100").count()).toBe(1);
    await list.evaluate((node) => {
      node.scrollTop = 0;
    });
    await row(page, "Archiv 0").waitFor({ timeout: 5000 });
    expect(await row(page, "Archiv 0").locator("a").getAttribute("href")).toBe("/admin/notebooks?search=Archiv&open=nb0000");
    expect(queries).toEqual(["page=1&search=Archiv"]);
  } finally {
    await page.close();
  }
}, 60_000);

test("Berechtigungen in the access section opens the access dialog", async () => {
  const page = await open("/admin/notebooks?open=nb0000");
  try {
    const menu = page.getByRole("button", { name: "Aktionen für Handbuch Lager" });
    await page.getByRole("button", { name: "Berechtigungen", exact: true }).click();
    await page.getByRole("dialog").filter({ hasText: "Handbuch Lager" }).waitFor();
    expect(accessLoads).toEqual(["nb0000"]);
    expect(await page.getByRole("menu").filter({ visible: true }).count()).toBe(0);
    expect(await menu.getAttribute("aria-busy")).not.toBe("true");
  } finally {
    accessLoads.length = 0;
    await page.close();
  }
}, 60_000);

/** Tabs forward until the focus stands on `target` (at most `limit` presses), as a person with a keyboard does. */
const tabTo = async (page: Page, target: Locator, limit = 60) => {
  for (let press = 0; press < limit; press++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error("The target was not reached with Tab");
};

/** Moves through an open menu with the arrow key until `name` has the focus (a menu has few items). */
const arrowTo = async (page: Page, name: string) => {
  for (let press = 0; press < 6; press++) {
    if ((await page.evaluate(() => document.activeElement?.textContent?.trim())) === name) return;
    await page.keyboard.press("ArrowDown");
  }
  throw new Error(`${name} not reached with the arrow key`);
};

// The access section and the delete menu are both keyboard reachable.
for (const width of [1440, 390]) {
  test(`${width}: every deed of a notebook is reachable by keyboard alone: open it, then its menu`, async () => {
    const page = await open("/admin/notebooks", width);
    try {
      await tabTo(page, page.getByRole("link", { name: /^Handbuch Lager/ }).filter({ visible: true }));
      await page.keyboard.press("Enter");
      await page.waitForURL((url) => url.searchParams.get("open") === "nb0000");
      await page.locator('[data-k2-part="Pane"][data-detail]').waitFor();
      const menu = page.getByRole("menu").filter({ visible: true });
      await tabTo(page, page.getByRole("button", { name: "Berechtigungen", exact: true }));
      await page.keyboard.press("Enter");
      await page.getByRole("dialog").filter({ hasText: "Handbuch Lager" }).waitFor();
      await page.keyboard.press("Escape");
      // Löschen by keys: the question comes, and nothing is deleted before it is answered
      await tabTo(page, page.getByRole("button", { name: "Aktionen für Handbuch Lager" }).filter({ visible: true }));
      await page.keyboard.press("Enter");
      await menu.waitFor();
      await arrowTo(page, "Löschen");
      await page.keyboard.press("Enter");
      await page.getByRole("alertdialog").waitFor();
      expect(deletes).toEqual([]);
      await page.keyboard.press("Escape");
    } finally {
      deletes.length = 0;
      accessLoads.length = 0;
      await page.close();
    }
  }, 60_000);
}

test("an open notebook the reader holds no grant on shows its figures and no note titles", async () => {
  const page = await open("/admin/notebooks?open=nb0000&history=hidden");
  try {
    const history = page.locator('[data-k2-part="Pane"][data-detail]').getByRole("region", { name: "Verlauf" });
    await history
      .getByText("Den Verlauf sehen nur Mitglieder dieses Notizbuchs; die Zahlen oben zählen jede Änderung.", { exact: true })
      .waitFor({ state: "visible" });
    expect(await history.locator('[data-k2-part="Digest"]').count()).toBe(0);
    // the figures still stand, as facts, without note titles
    expect(await page.locator('[data-k2-part="Pane"][data-detail] dt').allTextContents()).toEqual(
      expect.arrayContaining(["Notizen", "Änderungen", "Zuletzt"]),
    );
  } finally {
    await page.close();
  }
}, 60_000);

test("390: an open notebook is a page of its own with one way back, its ×, and its deeds stay reachable", async () => {
  const page = await open("/admin/notebooks?open=nb0004", 390);
  try {
    // close returns: the head's × leads back to the list, and no second back row stands above it
    expect(await page.getByRole("link", { name: "Schließen" }).filter({ visible: true }).getAttribute("href")).toBe("/admin/notebooks");
    expect(await page.getByRole("link", { name: "Notizbücher" }).filter({ visible: true }).count()).toBe(0);
    expect(await page.locator('[data-k2-part="Table"]').filter({ visible: true }).count()).toBe(0);
    await page.getByRole("button", { name: "Aktionen für Altes Wiki" }).filter({ visible: true }).click();
    // on the phone the menu is a sheet that slides up; a press while it moves would scroll the page and close it
    await page.getByRole("menu").evaluate((menu) =>
      Promise.all(
        menu
          .getAnimations({ subtree: true })
          .filter((animation) => animation.timeline === document.timeline)
          .map((animation) => animation.finished),
      ),
    );
    await page.getByRole("menuitem", { name: "Löschen" }).click();
    await page.getByRole("alertdialog").waitFor();
    // asking deletes nothing yet
    expect(deletes).toEqual([]);
    await page.getByRole("alertdialog").getByRole("button", { name: "Abbrechen" }).click();
  } finally {
    deletes.length = 0;
    await page.close();
  }
}, 60_000);

for (const width of [1440, 390]) {
  test(`${width}: the worst an installation holds stays inside the screen, in the language's digits`, async () => {
    const page = await open("/admin/notebooks?data=worst&open=wc0000", width);
    try {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      if (width > 600) {
        // the views count in the language's digits
        const views = page.locator('[data-slot="head"] [data-k2-part="Tabs"]');
        await views.getByText("12.847").waitFor({ state: "visible" });
        await views.getByText("1.204").waitFor({ state: "visible" });
        expect(
          await page
            .locator(".nb-admin")
            .first()
            .evaluate((list) => list.scrollWidth <= list.clientWidth),
        ).toBe(true);
        // a five-digit access count: three faces and the rest as one quiet "+n", never two
        const access = cell(page, "Alle Mitarbeitenden", 1);
        await access.getByText("+12.477").waitFor({ state: "visible" });
        expect(await access.getByText(/^\+/).filter({ visible: true }).count()).toBe(1);
      }
      // the open notebook's name is cut in its head, never pushing its deeds away
      await page
        .getByRole("button", { name: /^Aktionen für Qualitätsmanagementhandbuch/ })
        .filter({ visible: true })
        .waitFor({ state: "visible" });
    } finally {
      await page.close();
    }
  }, 60_000);
}

// break-ui: the worst installation (12,847 notebooks on 129 pages; 120-sign, unbreakable, one-letter, emoji, Japanese,
// Arabic and Vietnamese names; a person's name past 45 signs), opened at its longest and its non-Latin notebooks,
// in English, one notebook, and none
const samples = [
  ["worst", "/admin/notebooks?data=worst"],
  ["worst in English", "/admin/notebooks?data=worst&lang=en"],
  ["worst, longest open", "/admin/notebooks?data=worst&open=wc0000"],
  ["worst, Japanese open", "/admin/notebooks?data=worst&open=wc0004"],
  ["worst, Arabic open", "/admin/notebooks?data=worst&open=wc0005"],
  ["worst, Vietnamese open", "/admin/notebooks?data=worst&open=wc0007"],
  ["one", "/admin/notebooks?data=one"],
  ["one open", "/admin/notebooks?data=one&open=wc0008"],
  ["none", "/admin/notebooks?empty=1"],
] as const;
for (const [sample, path] of samples)
  for (const width of [390, 1440])
    test(`break-ui ${sample} at ${width}: the workspace keeps the v2 rules and the page never scrolls sideways`, async () => {
      const page = await open(path, width);
      try {
        const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
        expect(layout.problems).toEqual([]);
        expect(layout.measured.texts).toBeGreaterThan(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      } finally {
        await page.close();
      }
    }, 60_000);

test("a view writes its address, the list shows only its notebooks, and a reload keeps them", async () => {
  const page = await open("/admin/notebooks");
  try {
    await page
      .locator('[data-slot="head"] [data-k2-part="Tabs"]')
      .getByRole("link", { name: /Ohne Zugriff/ })
      .click();
    await page.waitForURL((url) => url.searchParams.get("view") === "noaccess");
    await page.locator(".nb-ad-row").first().waitFor();
    expect(await page.locator(".nb-ad-row").allTextContents()).toEqual([expect.stringContaining("Altes Wiki")]);
    await page.reload();
    await page.locator(".nb-ad-row").first().waitFor();
    expect(await page.locator(".nb-ad-row").count()).toBe(1);
    // a notebook opened from a view keeps the view in its address
    expect(await row(page, "Altes Wiki").getByRole("link", { name: "Altes Wiki" }).getAttribute("href")).toBe(
      "/admin/notebooks?view=noaccess&open=nb0004",
    );
    // the quiet view: no change in 30 days
    await page
      .locator('[data-slot="head"] [data-k2-part="Tabs"]')
      .getByRole("link", { name: /Unverändert/ })
      .click();
    await page.waitForURL((url) => url.searchParams.get("view") === "quiet");
    await page.waitForFunction(() => document.querySelectorAll(".nb-ad-row").length === 6);
  } finally {
    await page.close();
  }
}, 60_000);

test("390: the worst rows keep two lines in the language's digits", async () => {
  const page = await open("/admin/notebooks?data=worst", 390);
  try {
    await page.getByText("48.213 Notizen · 12.480 mit Zugriff").waitFor({ state: "visible" });
    await page.getByText("1 Notiz · 1 mit Zugriff").first().waitFor({ state: "visible" });
  } finally {
    await page.close();
  }
}, 60_000);

// The list and the open notebook are ported from the mockup (styles/admin.port.css): their markup passes axe at every width.
for (const width of [1440, 1024, 390])
  test(`${width}: the ported list and the open notebook pass axe`, async () => {
    for (const path of ["/admin/notebooks", "/admin/notebooks?open=nb0004"]) {
      const page = await open(path, width);
      try {
        await page.addScriptTag({ content: axeSource });
        const violations = await page.evaluate(async () => {
          const result = await window.axe!.run(
            { include: [[".nb-admin"]] },
            { resultTypes: ["violations"], runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } },
          );
          return result.violations.map(
            (violation) => `${violation.impact} ${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`,
          );
        });
        expect({ path, violations }).toEqual({ path, violations: [] });
      } finally {
        await page.close();
      }
    }
  }, 60_000);
