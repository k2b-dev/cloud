import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CloudResourcePickerItem } from "@k2b/cloud/browser/resource-picker";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser } from "../../../../../../packages/ui/test/browser";

// Where the slash list, its scope heading, the picker and the inserted reference end up is real layout and real
// focus, so this runs the Assistant's Insert rows in a browser against a server that answers the picker's search.
const ui = resolve(import.meta.dir, "../../../../../../packages/ui");
const cloud = resolve(import.meta.dir, "../../../../../../packages/cloud");

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "composer-insert.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-composer-insert-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Composer insert harness build failed");
  return build.outputs[0]!.text();
};

const apps = [{ id: "notebooks", name: "Notebooks", icon: "ti ti-notebook" }];
const note = (id: string, title: string, preview: string): CloudResourcePickerItem => ({
  appId: "notebooks",
  appName: "Notebooks",
  appIcon: "ti ti-notebook",
  readable: true,
  ref: { type: "notebooks.note", id },
  title,
  preview,
  href: `/app/notebooks/${id}`,
});
const notes = [
  note("n1", "Q3-Planung", "Notizbuch Vertrieb"),
  note("n2", "Q3-Ziele Team", "Notizbuch Persönlich"),
  note("n3", "Retro Q3", "Notizbuch Produkt"),
];
const searches: URL[] = [];

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", cloud))).default;
  const [harness, styles] = await Promise.all([
    buildHarness(),
    Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../../../packages/cloud/src/styles/global.css")], plugins: [tailwind] }),
  ]);
  if (!styles.success) throw new AggregateError(styles.logs, "Could not compile the global stylesheet.");
  // Icons and the typeface load from @k2b/ui's build, so rows look and measure as they do in Cloud.
  const fonts = ["onest.css", "tabler.css"]
    .map((file) => readFileSync(resolve(ui, "dist", file), "utf8").replace(/url\((["']?)(?:\.\/)?(?!data:|https?:)/g, "url($1/ui/"))
    .join("\n");
  const css = `${fonts}\n${await styles.outputs[0]!.text()}`;
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const url = new URL(request.url);
      if (url.pathname === "/harness.js") return new Response(harness, { headers: { "content-type": "text/javascript" } });
      if (url.pathname.startsWith("/ui/")) return new Response(Bun.file(resolve(ui, "dist", url.pathname.slice(4))));
      if (url.pathname === "/api/search") {
        searches.push(url);
        const query = (url.searchParams.get("q") ?? "").toLowerCase();
        // The NDJSON lines of /api/search: start, one per app, done.
        const lines = [
          { type: "start", query, apps, providers: ["notebooks"] },
          {
            type: "provider",
            provider: "notebooks",
            status: "ok",
            results: notes.filter((item) => item.title.toLowerCase().includes(query)),
            ms: 5,
          },
          { type: "done", status: "complete", count: 0 },
        ];
        return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), {
          headers: { "content-type": "application/x-ndjson; charset=utf-8" },
        });
      }
      if (url.pathname !== "/") return new Response(null, { status: 404 });
      return new Response(
        `<!doctype html><html lang="de" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
          `<style>${css}</style></head><body class="k2b-ui" style="margin:0;padding:0 1rem"><div id="root"></div><script src="/harness.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  });
  browser = await launchBrowser({ serveShellCatalog: true });
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

type View = { width: number; height: number; touch: boolean };
const views: View[] = [
  { width: 1440, height: 900, touch: false },
  { width: 390, height: 844, touch: true },
];

const open = async (view: View, query = "") => {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.port}/${query}`);
  const field = page.locator("textarea").first();
  await field.waitFor();
  await field.focus();
  await page.keyboard.press("End");
  return { page, field, close: () => context.close() };
};
const box = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)];
    });
const option = (page: Page, text: string) => page.locator('[role="listbox"] [role="option"]', { hasText: text }).first();

describe(`Insert from the Assistant's slash list in ${browserName}`, () => {
  test.each(views)(
    "at $width px, /notiz q3 opens Notes with q3 and inserts the chosen note as a reference",
    async (view) => {
      searches.length = 0;
      const { page, field, close } = await open(view);
      try {
        const composer = await box(page, ".k2b-chat-composer");
        await page.keyboard.type("/notiz");
        await option(page, "Notizbücher").waitFor();
        // Tags appear under Insert while typing; the composer does not move for the list.
        expect(await page.locator(".k2b-chat-composer__command-heading").first().textContent()).toBe("Einfügen");
        expect(await box(page, ".k2b-chat-composer")).toEqual(composer);

        await page.keyboard.type(" q3");
        await option(page, "„q3“ in Notizen suchen").waitFor();
        expect(await page.locator(".k2b-chat-composer__command-heading").allTextContents()).toEqual(["Notizen aus Notebooks"]);
        expect(await option(page, "„q3“ in Notizen suchen").textContent()).toContain("Aus Notebooks, mit Vorschau");
        expect(await box(page, ".k2b-chat-composer")).toEqual(composer);

        await page.keyboard.press("Enter");
        const dialog = page.locator("dialog");
        await dialog.getByText("Q3-Planung").first().waitFor();
        expect(await dialog.getByText("Notizen einfügen").count()).toBeGreaterThan(0);
        expect(await dialog.locator(".cloud-resource-search__tag").first().textContent()).toContain("Notizen · Notebooks");
        expect(await dialog.locator('input[role="combobox"]').inputValue()).toBe("q3");
        // Narrowed on the server, with the reader requirement kept.
        const url = searches.find((search) => search.searchParams.get("q") === "q3")!;
        expect(Object.fromEntries(["app", "scope_tag", "q", "require_reader"].map((key) => [key, url.searchParams.get(key)]))).toEqual({
          app: "notebooks",
          scope_tag: "note",
          q: "q3",
          require_reader: "true",
        });

        await dialog.getByRole("option", { name: /Q3-Planung/ }).click();
        await dialog.getByRole("button", { name: "Hinzufügen" }).click();
        await page.waitForFunction(() => document.querySelector("dialog")?.open !== true);
        await page.waitForFunction(() => document.querySelector("textarea")?.value === "Ja, nimm die Preise aus Q3-Planung ");
        expect(await page.locator(".k2b-chat-composer__mention").allTextContents()).toEqual(["Q3-Planung"]);
        expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("TEXTAREA");

        await field.press("Control+z");
        await page.waitForFunction(() => document.querySelector("textarea")?.value === "Ja, nimm die Preise aus /notiz q3");
      } finally {
        await close();
      }
    },
    60_000,
  );

  test("Escape in the picker keeps /notiz q3 in place", async () => {
    const { page, close } = await open(views[0]!);
    try {
      await page.keyboard.type("/notiz q3");
      await option(page, "„q3“ in Notizen suchen").waitFor();
      await page.keyboard.press("Enter");
      await page.locator("dialog").getByText("Q3-Planung").first().waitFor();
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.querySelector("dialog")?.open !== true);
      expect(await page.locator("textarea").inputValue()).toBe("Ja, nimm die Preise aus /notiz q3");
    } finally {
      await close();
    }
  }, 60_000);

  test("an unmatched search says so above the row that searches all of Cloud", async () => {
    const { page, close } = await open(views[0]!);
    try {
      await page.keyboard.type("/xylo");
      const tail = option(page, "„xylo“ in Cloud suchen");
      await tail.waitFor();
      const status = page.locator('[role="listbox"] [role="status"]', { hasText: "Nichts gefunden für „xylo“" });
      // "Nothing found" waits until the search has answered; the row is there from the first key.
      await status.waitFor();
      expect(
        await status.evaluate(
          (node, row) => Boolean(node.compareDocumentPosition(row!) & Node.DOCUMENT_POSITION_FOLLOWING),
          await tail.elementHandle(),
        ),
      ).toBe(true);
    } finally {
      await close();
    }
  }, 60_000);

  test("a full message says why Attach file and Insert from Cloud are unavailable", async () => {
    const { page, close } = await open(views[0]!, "?full");
    try {
      await page.keyboard.type("/");
      const attach = option(page, "Datei anhängen");
      await attach.waitFor();
      expect(await attach.textContent()).toContain("Eine Nachricht kann höchstens 16 Elemente enthalten.");
      expect(await attach.getAttribute("aria-disabled")).toBe("true");
      expect(await option(page, "Aus Cloud einfügen").getAttribute("aria-disabled")).toBe("true");
    } finally {
      await close();
    }
  }, 60_000);
});

const commandCatalog = {
  protocolVersion: 2,
  apps: [
    {
      appId: "spaces",
      appName: "Spaces",
      appIcon: "ti ti-layout-kanban",
      appDescription: "Tasks",
      manifest: {
        protocolVersion: 2,
        appId: "spaces",
        manifestHash: "a".repeat(64),
        types: [],
        queries: [],
        actions: [],
        commands: [
          {
            localId: "task.compose",
            title: "Neue Aufgabe",
            description: "Eine Aufgabe öffnen.",
            icon: "ti ti-checkbox",
            keywords: ["task", "Aufgabe"],
            inputSchema: { type: "object", properties: {}, additionalProperties: false },
            path: "/app/spaces",
          },
        ],
      },
    },
  ],
  page: { hasMore: false },
};

describe(`App Commands in the Assistant slash list in ${browserName}`, () => {
  test.each(views)(
    "at $width px, delayed Commands fill the final placeholders without moving the first visible row or composer",
    async (view) => {
      const { page, close } = await open(view, "?commands&text=");
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let requests = 0;
      await page.route("**/api/capabilities/v1/catalog?*", async (route) => {
        requests++;
        await gate;
        await route.fulfill({ json: commandCatalog });
      });
      try {
        const requested = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/capabilities/v1/catalog");
        await page.keyboard.type("/");
        await requested;
        const list = page.locator('[role="listbox"]');
        await page.waitForFunction(() => document.querySelectorAll(".k2b-chat-composer__command-placeholder").length === 3);
        expect(requests).toBe(1);
        const placeholders = list.locator(".k2b-chat-composer__command-placeholder");
        expect(await placeholders.count()).toBe(3);
        const lastGroup = list.locator('[role="group"]').last();
        expect(await lastGroup.locator(".k2b-chat-composer__command-heading").textContent()).toContain("In Apps öffnen");
        expect(await lastGroup.locator(".k2b-chat-composer__command-placeholder").count()).toBe(3);
        expect(await placeholders.last().evaluate((element) => element.nextElementSibling === null)).toBe(true);
        const first = await box(page, '[role="listbox"] [role="option"]');
        const composer = await box(page, ".k2b-chat-composer");
        release();
        await option(page, "Neue Aufgabe").waitFor({ state: "attached" });
        expect(await placeholders.count()).toBe(0);
        expect(await box(page, '[role="listbox"] [role="option"]')).toEqual(first);
        expect(await box(page, ".k2b-chat-composer")).toEqual(composer);
        expect(requests).toBe(1);
      } finally {
        release();
        await close();
      }
    },
    60_000,
  );

  test.each(views)(
    "at $width px, an app Command opens in place: the field keeps focus, the row shows progress, then why it failed",
    async (view) => {
      const { page, close } = await open(view, "?commands&text=");
      await page.route("**/api/capabilities/v1/catalog?*", (route) => route.fulfill({ json: commandCatalog }));
      let answer: () => Promise<void> = async () => {};
      const resolving = new Promise<void>((resolve) => {
        page.route("**/api/capabilities/v1/commands/**", async (route) => {
          resolve();
          await new Promise<void>((done) => {
            answer = async () => {
              await route.fulfill({ status: 503, json: { code: "APP_UNAVAILABLE", message: "Spaces is unavailable" } });
              done();
            };
          });
        });
      });
      try {
        await page.keyboard.type("/neue auf");
        const row = option(page, "Neue Aufgabe");
        await row.waitFor();
        const before = await box(page, '[role="listbox"] [role="option"]');
        await page.keyboard.press("Enter");
        await resolving;
        // A disabled field would lose focus and close the list; it stays focused and the row says it is opening.
        await expect(row.getAttribute("aria-busy")).resolves.toBe("true");
        expect(await row.textContent()).toContain("Wird geöffnet …");
        expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("TEXTAREA");
        expect(await box(page, '[role="listbox"] [role="option"]')).toEqual(before);
        await answer();
        await page.waitForFunction(() =>
          document.querySelector('[role="listbox"]')?.textContent?.includes("Spaces ist gerade nicht erreichbar."),
        );
        expect(await page.locator("textarea").inputValue()).toBe("/neue auf");
        expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("TEXTAREA");
      } finally {
        await close();
      }
    },
    60_000,
  );

  test.each(views)(
    "at $width px, the persistent error row retries exactly one catalog load",
    async (view) => {
      const { page, close } = await open(view, "?commands&text=");
      let requests = 0;
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route("**/api/capabilities/v1/catalog?*", async (route) => {
        requests++;
        if (requests === 1) await route.fulfill({ status: 503, json: { message: "Offline" } });
        else {
          await gate;
          await route.fulfill({ json: commandCatalog });
        }
      });
      try {
        await page.keyboard.type("/");
        const retry = option(page, "Befehle aus Apps konnten nicht geladen werden");
        await retry.waitFor();
        // A persistent retry remains reachable even for a query with no match.
        await page.keyboard.type("zzzz");
        await retry.waitFor();
        expect(requests).toBe(1);
        const retried = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/capabilities/v1/catalog");
        await retry.click();
        await retried;
        await page.waitForFunction(() => document.querySelectorAll(".k2b-chat-composer__command-placeholder").length > 0);
        expect(requests).toBe(2);
        release();
        await page.keyboard.press("Escape");
        await page.locator("textarea").fill("/");
        await option(page, "Neue Aufgabe").waitFor({ state: "attached" });
        expect(requests).toBe(2);
      } finally {
        release();
        await close();
      }
    },
    60_000,
  );
});

// Checked recent references as the server answers them, in recency order; the overview shows the four sent most often.
const recentNote = (id: string, title: string, preview: string, count: number) => ({
  ref: { type: "notebooks.note", id },
  title,
  icon: "ti ti-file-text",
  kind: "Notiz",
  preview,
  appName: "Notebooks",
  count,
});
const recentResources = [
  recentNote("n1", "Q3-Planung", "Vertrieb", 3),
  {
    ref: { type: "core.ai.skill", id: "Skill1" },
    title: "Rechnungen abgleichen",
    icon: "ti ti-sparkles",
    kind: "Skill",
    preview: "Gleicht Rechnungen mit Kontoauszügen ab.",
    appName: "Assistent",
    count: 2,
  },
  {
    ref: { type: "contacts.contact", id: "c1" },
    title: "Mara Beispiel",
    icon: "ti ti-address-book",
    kind: "Kontakt",
    preview: "Müller GmbH",
    appName: "Kontakte",
    count: 2,
  },
  recentNote("n2", "Retro Q3", "Produkt", 1),
  recentNote("n6", "Angebot Müller – Notizen", "Vertrieb", 1),
];
const skillSummary = (shortId: string, name: string, description: string) => ({
  id: `id-${shortId}`,
  shortId,
  name,
  description,
  permission: "read",
  enabled: true,
  revision: 1,
  source: null,
  manualOnly: false,
  referenceCount: 0,
  createdAt: "2026-10-01T12:00:00.000Z",
  updatedAt: "2026-10-01T12:00:00.000Z",
});
const skillList = [
  skillSummary("Skill1", "Rechnungen abgleichen", "Gleicht Rechnungen mit Kontoauszügen ab."),
  skillSummary("Skill2", "Rechnung schreiben", "Schreibt eine Rechnung aus einem Angebot."),
  skillSummary("Skill3", "Protokoll", "Fasst ein Gespräch als Protokoll zusammen."),
  skillSummary("Skill4", "Übersetzen", "Übersetzt Texte ins Deutsche oder Englische."),
  skillSummary("Skill5", "Wochenbericht", "Schreibt den Bericht der Woche."),
];

/** The Assistant's slash list with Skills, routines and the recent references; `hold` keeps the recent answer back. */
const openWithRecent = async (view: View, options: { hold?: Promise<void>; text?: string } = {}) => {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
  });
  let recentRequests = 0;
  await context.route("**/api/ai/resources/recent", async (route) => {
    recentRequests++;
    await options.hold;
    await route.fulfill({ json: { resources: recentResources } });
  });
  await context.route("**/api/ai/skills**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const query = (params.get("q") ?? "").toLowerCase();
    return route.fulfill({
      json: { skills: params.has("name") ? [] : skillList.filter((skill) => skill.name.toLowerCase().includes(query)) },
    });
  });
  await context.route("**/api/ai/tasks**", (route) => route.fulfill({ json: [] }));
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.port}/?recent&text=${encodeURIComponent(options.text ?? "")}`);
  const field = page.locator("textarea").first();
  await field.waitFor();
  await field.focus();
  await page.keyboard.press("End");
  return { page, field, requests: () => recentRequests, close: () => context.close() };
};
const headings = (page: Page) => page.locator(".k2b-chat-composer__command-heading").allTextContents();

describe(`Recent references in the Assistant's slash list in ${browserName}`, () => {
  test.each(views)(
    "at $width px, Recent leads the overview at once, shows four with kind and place, and a choice inserts the reference",
    async (view) => {
      const { page, close } = await openWithRecent(view);
      try {
        await page.waitForFunction(() => (window as unknown as { harness: { recentLoaded: () => boolean } }).harness.recentLoaded());
        const composer = await box(page, ".k2b-chat-composer");
        await page.keyboard.type("/");
        await option(page, "Q3-Planung").waitFor();
        // Recent is there in the first frame of this opening, above Insert; it never arrives later.
        expect((await headings(page))[0]).toBe("Zuletzt");
        const recentGroup = page.locator('[role="listbox"] [role="group"]').first();
        expect(await recentGroup.locator('[role="option"] strong').allTextContents()).toEqual([
          "Q3-Planung",
          "Rechnungen abgleichen",
          "Mara Beispiel",
          "Retro Q3",
        ]);
        expect(await option(page, "Q3-Planung").textContent()).toContain("Notiz · Vertrieb");
        await option(page, "Protokoll").waitFor();
        // Each entry once: the recent Skill does not repeat under Skills.
        expect(await page.locator('[role="listbox"] [role="option"]', { hasText: "Rechnungen abgleichen" }).count()).toBe(1);
        expect(await box(page, ".k2b-chat-composer")).toEqual(composer);

        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.querySelector("textarea")?.value === "Q3-Planung ");
        expect(await page.locator(".k2b-chat-composer__mention").allTextContents()).toEqual(["Q3-Planung"]);
        expect(await box(page, ".k2b-chat-composer")).toEqual(composer);
      } finally {
        await close();
      }
    },
    60_000,
  );

  test.each(views)(
    "at $width px, a late answer moves no visible row and no composer; only the next opening shows Recent",
    async (view) => {
      let release!: () => void;
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { page, close, requests } = await openWithRecent(view, { hold });
      try {
        await page.keyboard.type("/");
        await option(page, "Protokoll").waitFor();
        expect((await headings(page))[0]).toBe("Einfügen");
        const first = await box(page, '[role="listbox"] [role="option"]');
        const composer = await box(page, ".k2b-chat-composer");
        release();
        await page.waitForFunction(() => (window as unknown as { harness: { recentLoaded: () => boolean } }).harness.recentLoaded());
        // Two frames after the answer: nothing was inserted above the rows the person sees.
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        expect((await headings(page))[0]).toBe("Einfügen");
        expect(await box(page, '[role="listbox"] [role="option"]')).toEqual(first);
        expect(await box(page, ".k2b-chat-composer")).toEqual(composer);
        expect(await page.locator('[role="listbox"]').getByText("Q3-Planung").count()).toBe(0);

        await page.keyboard.press("Escape");
        await page.keyboard.type(" /");
        await option(page, "Q3-Planung").waitFor();
        expect((await headings(page))[0]).toBe("Zuletzt");
        expect(await box(page, ".k2b-chat-composer")).toEqual(composer);
        expect(requests()).toBe(1);
      } finally {
        release();
        await close();
      }
    },
    60_000,
  );

  test.each(views)(
    "at $width px, typing ranks recent references first in their section and /notiz q3 lists recent notes above the search row",
    async (view) => {
      const { page, close } = await openWithRecent(view);
      try {
        await page.waitForFunction(() => (window as unknown as { harness: { recentLoaded: () => boolean } }).harness.recentLoaded());
        await page.keyboard.type("/rech");
        await option(page, "Rechnung schreiben").waitFor();
        expect(await headings(page)).not.toContain("Zuletzt");
        const skills = page.locator('[role="listbox"] [role="group"]', { hasText: "Skills" });
        expect(await skills.locator('[role="option"] strong').allTextContents()).toEqual(["Rechnungen abgleichen", "Rechnung schreiben"]);

        await page.keyboard.press("Control+a");
        await page.keyboard.press("Backspace");
        await page.keyboard.type("/notiz q3");
        await option(page, "„q3“ in Notizen suchen").waitFor();
        await option(page, "Retro Q3").waitFor();
        expect(await headings(page)).toEqual(["Notizen aus Notebooks"]);
        expect(await page.locator('[role="listbox"] [role="option"] strong').allTextContents()).toEqual([
          "Q3-Planung",
          "Retro Q3",
          "„q3“ in Notizen suchen",
        ]);
      } finally {
        await close();
      }
    },
    60_000,
  );
});
