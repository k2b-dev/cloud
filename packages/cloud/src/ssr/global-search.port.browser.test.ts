import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Locator, Page } from "playwright";
import { measureV2Layout } from "../../../ui/src/v2/testing";
import { launchBrowser, settled, storedCookie } from "../../../ui/test/browser";
import type { SearchItem, SearchStreamLine } from "../api/search/schemas";
import {
  bergerMails,
  commandCatalog,
  fixtureApps,
  invoiceRows,
  notesRows,
  paymentReview,
  previewViews,
  recentItems,
} from "./global-search.mockup-fixture";

// The v2 global search, ported from the approved mockup cloud-dev/v2-global-search v9: its keys, the scope chip, the
// type chips, the resizable split with its cookie and the phone's two steps depend on real layout and focus, so they
// run in a browser against a server that answers with the mockup's invented rows.
const ui = resolve(import.meta.dir, "../../../ui");
/** With `GLOBAL_SEARCH_SHOTS=<dir>` the test also saves the images for the side-by-side with the mockup. */
const shots = process.env.GLOBAL_SEARCH_SHOTS;

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "global-search.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-global-search-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Global search harness build failed");
  return build.outputs[0]!.text();
};

const searches: URL[] = [];
/** Every Action call the dialog made: its path, its body and whether it carried an idempotency key. */
const actionCalls: { path: string; body: unknown; keyed: boolean }[] = [];
const previews: string[] = [];
/** The refs the dialog told Core it opened, for "Zuletzt geöffnet". */
const remembered: unknown[] = [];
/** What the apps answer for a search URL: the mockup's scenarios by query and scope. */
const answers = (url: URL): Record<string, SearchItem[]> => {
  const query = (url.searchParams.get("q") ?? "").toLowerCase();
  const appId = url.searchParams.get("app");
  // Mail searched as a whole for "berger": mails of three mailboxes
  if (query === "reply") {
    const [first, second] = invoiceRows.mail!;
    return {
      mail: [
        {
          ...first!,
          actions: [
            { action: "message.reply", input: { senderIdentityId: "sender" }, label: "Antworten", primary: true },
            { action: "message.forward", input: { senderIdentityId: "sender" }, label: "Weiterleiten" },
            { action: "message.archive", input: { sourceFolderId: "inbox" }, label: "Archivieren" },
          ],
        },
        second!,
      ],
    };
  }
  if (appId === "mail" && query.includes("berger")) return { mail: bergerMails };
  if (appId === "notebooks") return { notebooks: query.includes("mont") ? notesRows : [] };
  if (!query) return {};
  const rows = query.includes("rechnung") ? invoiceRows : {};
  return Object.fromEntries(fixtureApps.filter((app) => !appId || app.id === appId).map((app) => [app.id, rows[app.id] ?? []] as const));
};

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", ui), "utf8");
beforeAll(async () => {
  const [harness, styles] = await Promise.all([
    buildHarness(),
    Bun.build({ entrypoints: [resolve(import.meta.dir, "../styles/global.css")], plugins: [tailwind] }),
  ]);
  if (!styles.success) throw new AggregateError(styles.logs, "Could not compile the global stylesheet.");
  const css = await styles.outputs[0]!.text();
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const url = new URL(request.url);
      if (url.pathname === "/harness.js") return new Response(harness, { headers: { "content-type": "text/javascript" } });
      // @k2b/ui's Onest and Tabler presets, as Core serves its fonts and icons
      if (url.pathname.startsWith("/ui/") && /^[\w./-]+\.(css|woff2)$/.test(url.pathname.slice(4)) && !url.pathname.includes(".."))
        return new Response(Bun.file(resolve(ui, "dist", url.pathname.slice(4))));
      if (url.pathname.startsWith("/api/capabilities/v1/actions/")) {
        return request.json().then((body) => {
          actionCalls.push({
            path: url.pathname.slice("/api/capabilities/v1/actions/".length),
            body,
            keyed: request.headers.has("idempotency-key"),
          });
          return Response.json(url.pathname.endsWith("/review") ? paymentReview : { data: {} });
        });
      }
      if (url.pathname === "/api/capabilities/v1/catalog") return Response.json(commandCatalog);
      if (url.pathname === "/api/search/recent") {
        if (request.method === "POST") return request.json().then((body) => (remembered.push(body), new Response(null, { status: 204 })));
        return Response.json({ items: recentItems });
      }
      if (url.pathname === "/api/search/preview") {
        previews.push(url.searchParams.get("id") ?? "");
        const blocks = previewViews[url.searchParams.get("id") ?? ""];
        return blocks ? Response.json({ view: { version: 1, blocks } }) : Response.json({ view: null });
      }
      if (url.pathname === "/api/search") {
        searches.push(url);
        const answered = answers(url);
        const lines: SearchStreamLine[] = [
          { type: "start", query: url.searchParams.get("q") ?? "", apps: fixtureApps, providers: Object.keys(answered) },
          ...Object.entries(answered).map(
            ([provider, results]): SearchStreamLine => ({
              type: "provider",
              provider,
              status: results.length ? "ok" : "empty",
              results,
              ms: 5,
            }),
          ),
          { type: "done", status: "complete", count: 0 },
        ];
        return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), {
          headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
        });
      }
      if (url.pathname !== "/") return new Response(null, { status: 404 });
      return new Response(
        `<!doctype html><html lang="${url.searchParams.get("lang") ?? "de"}" class="light"><head><meta name="viewport" content="width=device-width, initial-scale=1">` +
          `<link rel="stylesheet" href="/ui/onest.css"><link rel="stylesheet" href="/ui/tabler.css">` +
          `<style>${css}</style></head><body class="k2b-ui"><script src="/harness.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  });
  // the empty search offers the apps' Commands, so this file serves the capability catalog itself
  browser = await launchBrowser({ serveShellCatalog: true });
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

/** Pins `Date` only, so relative row dates read the same every day; timers stay real for the debounce. */
const pinClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now();
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset;
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};
const NOW = Date.parse("2026-11-29T10:00:00+01:00");

type View = { width: number; height: number; touch: boolean };
const desktop: View = { width: 1440, height: 900, touch: false };
const phone: View = { width: 390, height: 844, touch: true };

const open = async (view: View, query: string) => {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    timezoneId: "Europe/Berlin",
    locale: "de-DE",
  });
  await context.addInitScript(pinClock, NOW);
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.port}/?${query}`);
  await page.locator('[data-port="global-search"] input[role="combobox"]').waitFor();
  return { page, close: () => context.close() };
};
const port = (page: Page) => page.locator('[data-port="global-search"]');
const rows = (page: Page) => port(page).locator('[role="option"]');
const selected = (page: Page) => port(page).locator('[role="option"][aria-selected="true"]');
const listWidth = (page: Page) =>
  port(page)
    .locator(".gs-list")
    .evaluate((element) => Math.round(element.getBoundingClientRect().width));
const opened = (page: Page) => page.evaluate(() => [...(Reflect.get(window, "searchOpened") as string[])]);
/** Waits until the result list is `px` wide, or as wide as `of` says from the width of the dialog's body. */
const waitForListWidth = (page: Page, px: number | "55%") =>
  page.waitForFunction((expected) => {
    const list = document.querySelector('[data-port="global-search"] .gs-list')?.getBoundingClientRect().width;
    const body = document.querySelector('[data-port="global-search"] .gs-body')?.getBoundingClientRect().width ?? 0;
    return list !== undefined && Math.round(list) === (expected === "55%" ? Math.floor(body * 0.55) : expected);
  }, px);
/** Waits until the fixed footer overlaps no part of `target`, such as the approval's answers. */
const waitUncovered = async (page: Page, target: Locator) => {
  const element = await target.elementHandle();
  try {
    await page.waitForFunction(
      (element) => {
        const box = element!.getBoundingClientRect();
        const bar = document.querySelector(".gs-actions")!.getBoundingClientRect();
        return box.bottom <= bar.top || box.top >= bar.bottom || box.right <= bar.left || box.left >= bar.right;
      },
      element,
      { timeout: 3_000 },
    );
  } catch (cause) {
    const at = await page.evaluate((element) => {
      const body = document.querySelector<HTMLElement>('[data-port="global-search"] .gs-pvb')!;
      return {
        target: element!.getBoundingClientRect().toJSON(),
        bar: document.querySelector(".gs-actions")!.getBoundingClientRect().toJSON(),
        scroll: { top: body.scrollTop, height: body.scrollHeight, client: body.clientHeight },
      };
    }, element);
    throw new Error(`the bar covers ${JSON.stringify(at)}`, { cause });
  }
};
/** Waits until the person sees exactly `count` rows. */
const waitForRows = (page: Page, count: number) =>
  page.waitForFunction(
    (expected) =>
      [...document.querySelectorAll('[data-port="global-search"] [role="option"]')].filter((row) => row.checkVisibility()).length ===
      expected,
    count,
  );
const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  // a toast from an earlier step of the same test is not part of the state the image shows
  await page.screenshot({ path: resolve(shots, `${name}.png`), style: "[data-k2b-toast] { visibility: hidden; }" });
};
const axe = async (page: Page) => {
  await page.addScriptTag({ content: axeSource });
  return page.evaluate(async () => {
    const run = (
      window as unknown as {
        axe: { run: (context: unknown, options: unknown) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> };
      }
    ).axe;
    const result = await run.run({ include: [['[data-k2-part="SearchDialog"]']] }, { resultTypes: ["violations"] });
    return result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`);
  });
};

describe("global search v2 (mockup port)", () => {
  test("shows the mockup's scenario: grouped hits with marked words, type chips with counts, a preview and the keys", async () => {
    for (const view of [desktop, phone]) {
      const { page, close } = await open(view, "q=rechnung%202026-118");
      try {
        await waitForRows(page, 6);
        // grouped by app in the order the apps answered, each head with its count
        expect(await port(page).locator(".gs-gh").allTextContents()).toEqual(["Mail2", "Dateien2", "Grids1", "Gustav1"]);
        // the query's words are marked in titles and context
        expect(await rows(page).first().locator("mark").allTextContents()).toContain("2026-118");
        // today's hits by their time, older ones by their date, never by a weekday (Sunday, 29.11.)
        expect(await rows(page).locator(".gs-dt").allTextContents()).toEqual(["09:14", "12.11.", "12.11.", "09.11.", "12.11.", "27.11."]);
        // the type chips count the rows on screen; apps without a row are disabled
        const chips = port(page).locator(".gs-fl .gs-chip");
        expect(await chips.allTextContents()).toEqual(["Alle", "Mail 2", "Dateien 2", "Grids 1", "Chats 1", "Notizen 0", "Aufgaben 0"]);
        expect(await chips.filter({ hasText: "Notizen" }).isDisabled()).toBe(true);
        await port(page)
          .locator(".gs-ft")
          .waitFor({ state: view === desktop ? "visible" : "hidden" });
        if (view === desktop) {
          // the first hit is selected and its reader view is the preview, with the actions in the footer
          expect(await selected(page).textContent()).toContain("Re: Rechnung 2026-118");
          await port(page).locator(".gs-pvh h3").getByText("Re: Rechnung 2026-118 – Küche Berger").waitFor();
          await page.locator(".gs-actions").getByText("In Mail öffnen").waitFor();
          expect(await port(page).locator(".gs-ft").textContent()).not.toContain("geantwortet");
          await settled(page);
          const layout = await port(page).evaluate((root) => {
            const rect = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();
            const footer = rect(".gs-ft");
            const preview = rect(".gs-pv");
            const actions = rect(".gs-actions");
            return { overlap: preview.bottom - footer.top, right: actions.right - footer.right, top: actions.top - footer.top };
          });
          expect(layout.overlap).toBeLessThanOrEqual(1);
          expect(layout.right).toBeLessThanOrEqual(0);
          expect(layout.top).toBeGreaterThanOrEqual(0);
          // no line between input and filters; the first line is under the filters
          const lines = await port(page).evaluate((root) => {
            const q = root.querySelector('[data-k2-part="SearchHead"]')!;
            const filters = root.querySelector(".gs-fl")!;
            return [getComputedStyle(q).borderBottomWidth, getComputedStyle(filters).borderBottomWidth];
          });
          expect(lines).toEqual(["0px", "1px"]);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
        expect(await axe(page)).toEqual([]);
        // the v2 layout rules hold in the port: edges, double lines, type roles (the mockup's key caps are glyphs). The
        // reader view inside the preview is the block renderer's own, measured where it is owned.
        const measured = await measureV2Layout(page, {
          root: '[data-k2-part="SearchDialog"]',
          untyped: "kbd",
          skip: ".gs-pvb",
          // the seam is @k2b/ui's own grip (`Seam`), measured with Workspace's grips there
          grips: "[data-none]",
        });
        expect({ width: view.width, problems: measured.problems }).toEqual({ width: view.width, problems: [] });
        // the mockup's frame shows the Grids record selected
        if (view === desktop) {
          for (const _ of [1, 2, 3, 4]) await page.keyboard.press("ArrowDown");
          await port(page).locator(".gs-pvb").getByText("Kunde").waitFor();
        }
        await shoot(page, `scenario-1-${view.width}`);
      } finally {
        await close();
      }
    }
  }, 60_000);

  test("in a window of an odd width the dialog stands on whole pixels", async () => {
    // centred in a window of 1001 or 1441 px, its width (953 px or 1160 px) leaves a half pixel on each side
    for (const width of [1001, 1441]) {
      const { page, close } = await open({ width, height: 900, touch: false }, "q=rechnung%202026-118");
      try {
        await waitForRows(page, 6);
        const { pixel } = await measureV2Layout(page, {
          root: '[data-k2-part="SearchDialog"]',
          untyped: "kbd",
          skip: ".gs-pvb",
          grips: "[data-none]",
        });
        expect({ width, pixel }).toEqual({ width, pixel: [] });
        // Opened again with motion allowed, the dialog stands from its first frame where it rests (where layout put it,
        // which the pixel rule above checks): on its insertion and in the two frames after it, no transform moves it.
        const frame = () =>
          page.evaluate(() => {
            const box = document.querySelector('[data-k2-part="SearchDialog"]')!.getBoundingClientRect();
            return [box.left, box.top, box.width, box.height].join(" ");
          });
        const rest = await frame();
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.keyboard.press("Escape");
        await page.locator('[data-k2-part="SearchDialog"]').waitFor({ state: "detached" });
        await page.evaluate(() => {
          const seen: string[] = [];
          Reflect.set(window, "dialogFrames", seen);
          const note = (dialog: Element) => {
            const box = dialog.getBoundingClientRect();
            const style = getComputedStyle(dialog);
            seen.push(`${[box.left, box.top, box.width, box.height].join(" ")} ${style.transform} ${style.translate}`);
          };
          const observer = new MutationObserver(() => {
            const dialog = document.querySelector('[data-k2-part="SearchDialog"]');
            if (!dialog) return;
            observer.disconnect();
            note(dialog);
            requestAnimationFrame(() => {
              note(dialog);
              requestAnimationFrame(() => note(dialog));
            });
          });
          observer.observe(document.body, { childList: true, subtree: true });
        });
        await page.evaluate(() => (Reflect.get(window, "reopen") as () => void)());
        await page.waitForFunction(() => (Reflect.get(window, "dialogFrames") as string[]).length === 3);
        const first = await page.evaluate(() => [...(Reflect.get(window, "dialogFrames") as string[])]);
        expect({ width, first }).toEqual({ width, first: [1, 2, 3].map(() => `${rest} none none`) });
      } finally {
        await close();
      }
    }
  }, 60_000);

  test("↓ selects and previews, ↵ opens, ⌘↵ runs the main action, ⇧⌘↵ opens a new tab, Esc closes", async () => {
    const { page, close } = await open(desktop, "q=rechnung%202026-118");
    try {
      await waitForRows(page, 6);
      await page.keyboard.press("ArrowDown");
      expect(await selected(page).textContent()).toContain("Rechnung 2026-118 für Ihre neue Küche");
      await port(page).locator(".gs-pvh h3").getByText("Rechnung 2026-118 für Ihre neue Küche").waitFor();
      // the input keeps the focus while the selection moves
      expect(await page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("combobox");
      await page.keyboard.press("Shift+ControlOrMeta+Enter");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ControlOrMeta+Enter");
      expect(await opened(page)).toEqual(["tab:/app/mail/message2", "/app/filesv2/entry1"]);
      await page.evaluate(() => (Reflect.get(window, "reopen") as () => void)());
      await waitForRows(page, 6);
      await page.keyboard.press("Enter");
      await page.locator('[data-k2-part="SearchDialog"]').waitFor({ state: "detached" });
      expect(await opened(page)).toEqual(["tab:/app/mail/message2", "/app/filesv2/entry1", "/app/mail/message1"]);
      await page.evaluate(() => (Reflect.get(window, "reopen") as () => void)());
      await port(page).waitFor();
      await page.keyboard.press("Escape");
      await page.locator('[data-k2-part="SearchDialog"]').waitFor({ state: "detached" });
    } finally {
      await close();
    }
  }, 30_000);

  test("a preview keeps its own draft across hits, a failed submit and dismissal of the search", async () => {
    const { page, close } = await open(desktop, "q=rechnung%202026-118");
    try {
      const id = "3446bb69-4a2c-4a96-b238-9fb54ef61387";
      const form = {
        kind: "Form",
        id: "note",
        title: "Notiz",
        fields: [{ kind: "multiline", name: "note", label: "Meine Notiz" }],
        submit: "Speichern",
        then: { query: "mail.query.show" },
      };
      await page.route("**/api/search/preview?*", (route) =>
        new URL(route.request().url()).searchParams.get("id") === "message1"
          ? route.fulfill({ json: { formId: id, view: { version: 1, blocks: [form] } } })
          : route.continue(),
      );
      const endpoint = "**/api/capabilities/v1/forms";
      await page.route(endpoint, (route) => route.fulfill({ json: { status: "failed" } }));
      await page.reload();
      await waitForRows(page, 6);
      const field = page.locator(".cloud-blocks__form textarea");
      await field.fill("Bitte nachfragen");
      actionCalls.length = 0;
      const submitted = page.waitForRequest(endpoint);
      await field.press("ControlOrMeta+Enter");
      expect((await submitted).postDataJSON()).toEqual({ id, values: { note: "Bitte nachfragen" } });
      await port(page).locator(".cloud-blocks__form [role=alert]").waitFor();
      expect(actionCalls).toEqual([]);
      expect(await opened(page)).toEqual([]);
      await rows(page).nth(1).click();
      await field.waitFor({ state: "detached" });
      await rows(page).first().click();
      expect(await field.inputValue()).toBe("Bitte nachfragen");
      const input = port(page).locator("input[role=combobox]");
      await field.press("Escape");
      const discard = page.getByRole("button", { name: "Verwerfen", exact: true });
      await discard.waitFor();
      await page.keyboard.press("Escape");
      await discard.waitFor({ state: "detached" });
      expect(await field.inputValue()).toBe("Bitte nachfragen");
      await page.mouse.click(5, 5);
      await discard.waitFor();
      await page.keyboard.press("Escape");
      await discard.waitFor({ state: "detached" });
      expect(await field.inputValue()).toBe("Bitte nachfragen");
      await input.press("Escape");
      await discard.click();
      await port(page).waitFor({ state: "detached" });
    } finally {
      await close();
    }
  }, 30_000);

  for (const view of [desktop, phone])
    test(`a preview's date fields open their calendar inside the dialog and keep half an entry across hits (${view.width}px)`, async () => {
      const { page, close } = await open(view, "q=rechnung%202026-118");
      try {
        const id = "3446bb69-4a2c-4a96-b238-9fb54ef61387";
        const form = {
          kind: "Form",
          id: "rent",
          title: "Rad ausleihen",
          fields: [
            { kind: "date", name: "day", label: "Miettag", min: "2026-12-01", max: "2026-12-31" },
            { kind: "datetime", name: "pickup", label: "Abholung" },
          ],
          submit: "Ausleihen",
          then: { action: "bikes.action.rent" },
        };
        const levels: (string | undefined)[] = [];
        await page.route("**/api/search/preview?*", (route) => {
          if (new URL(route.request().url()).searchParams.get("id") !== "message1") return route.continue();
          levels.push(route.request().headers()["x-cloud-view-level"]);
          return route.fulfill({ json: { formId: id, view: { version: 1, blocks: [form] } } });
        });
        const endpoint = "**/api/capabilities/v1/forms";
        await page.route(endpoint, (route) => route.fulfill({ json: { status: "invalid", errors: { day: "too_small" } } }));
        await page.reload();
        await waitForRows(page, 6);
        const press = (target: Locator) => (view.touch ? target.tap() : target.click());
        // on the phone the preview is a second step
        const visit = async (row: number) => {
          if (view.touch && (await port(page).locator(".gs-list").isHidden()))
            await press(port(page).getByRole("button", { name: "Zurück zu Ergebnissen" }));
          await press(rows(page).nth(row));
        };
        if (view.touch) await visit(0);
        const shown = port(page).locator(".cloud-blocks__form");
        const day = shown.getByRole("textbox", { name: "Miettag" });
        const pickup = shown.getByRole("group", { name: "Abholung" });
        await day.waitFor();
        await shoot(page, `form-dates-empty-${view.width}`);
        // the page says that it draws date fields, or Core would send it the form as text
        expect(new Set(levels)).toEqual(new Set(["3"]));

        const calendar = page.locator(".k2-dpop");
        await press(shown.locator('[data-field="day"]').getByRole("button", { name: "Kalender öffnen" }));
        await calendar.waitFor();
        await settled(page);
        const box = (await calendar.boundingBox())!;
        expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height).toBeTrue();
        await shoot(page, `form-dates-calendar-${view.width}`);
        await press(calendar.locator('[data-value="2026-12-04"]'));
        await calendar.waitFor({ state: "detached" });
        expect(await day.inputValue()).toBe("04.12.2026");
        // Escape closes the open calendar alone: neither the search nor a question about the entry
        await press(shown.locator('[data-field="day"]').getByRole("button", { name: "Kalender öffnen" }));
        await calendar.waitFor();
        await page.keyboard.press("Escape");
        await calendar.waitFor({ state: "detached" });
        await day.waitFor();
        expect(await page.getByRole("button", { name: "Verwerfen", exact: true }).count()).toBe(0);

        // a time without its day is kept as it stands while another hit is shown
        await pickup.getByRole("textbox", { name: "Uhrzeit" }).fill("9:30");
        await visit(1);
        await shown.waitFor({ state: "detached" });
        await visit(0);
        await day.waitFor();
        expect(await day.inputValue()).toBe("04.12.2026");
        expect(await pickup.getByRole("textbox", { name: "Uhrzeit" }).inputValue()).toBe("09:30");
        const send = shown.getByRole("button", { name: "Ausleihen" });
        await press(send);
        await shown.getByText("Bitte auch einen Tag eingeben.").waitFor();
        await pickup.getByRole("textbox", { name: "Tag" }).fill("05.12.2026");
        await pickup.getByRole("textbox", { name: "Tag" }).press("Tab");
        await shoot(page, `form-dates-filled-${view.width}`);
        const submitted = page.waitForRequest(endpoint);
        await press(send);
        expect((await submitted).postDataJSON()).toEqual({ id, values: { day: "2026-12-04", pickup: "2026-12-05T08:30:00.000Z" } });
        // Core's own check has the last word, and everything entered stays
        await shown.getByText("01.12.2026 oder später eingeben.").waitFor();
        expect(await day.inputValue()).toBe("04.12.2026");
        expect(await pickup.getByRole("textbox", { name: "Uhrzeit" }).inputValue()).toBe("09:30");
        await day.fill("02.01.2027");
        await day.press("Tab");
        await shown.getByText("31.12.2026 oder früher eingeben.").waitFor();
        await shoot(page, `form-dates-error-${view.width}`);
      } finally {
        await close();
      }
    }, 30_000);

  test("a hit keeps what became of its form's entry while the person looks at another hit", async () => {
    const { page, close } = await open(desktop, "q=rechnung%202026-118");
    try {
      const form = {
        kind: "Form",
        id: "note",
        title: "Notiz",
        fields: [{ kind: "text", name: "note", label: "Meine Notiz" }],
        submit: "Speichern",
        then: { action: "mail.message.note" },
      };
      // The opened page asks for its preview after a delay. Leave it first, so only the page under test is counted.
      const address = page.url();
      await page.goto("about:blank");
      let issued = 0;
      await page.route("**/api/search/preview?*", (route) => {
        if (new URL(route.request().url()).searchParams.get("id") !== "message1") return route.continue();
        issued += 1;
        return route.fulfill({ json: { formId: crypto.randomUUID(), view: { version: 1, blocks: [form] } } });
      });
      const endpoint = "**/api/capabilities/v1/forms";
      const replies: (() => Promise<{ status?: number; json: unknown }>)[] = [];
      let sent = 0;
      await page.route(endpoint, async (route) => {
        const reply = replies[sent]!;
        sent += 1;
        await route.fulfill(await reply());
      });
      const held = (reply: { status?: number; json: unknown }) => {
        const gate = Promise.withResolvers<void>();
        replies.push(() => gate.promise.then(() => reply));
        return gate.resolve;
      };
      const lost = held({ status: 502, json: {} });
      const saved = held({
        json: { status: "done", summary: "Notiz gespeichert", view: { version: 1, blocks: [{ kind: "Text", text: "Neue Ansicht" }] } },
      });
      await page.goto(address);
      await waitForRows(page, 6);
      const shown = page.locator(".cloud-blocks__form");
      const field = shown.getByRole("textbox", { name: "Meine Notiz" });
      const send = shown.getByRole("button", { name: "Speichern" });
      const visit = async (row: number) => {
        await rows(page).nth(row).click();
        if (row !== 0) await shown.waitFor({ state: "detached" });
      };
      const submit = async (text: string) => {
        await field.fill(text);
        const submitted = page.waitForRequest(endpoint);
        await send.click();
        await submitted;
      };

      // away and back while the request runs: it still runs, and nothing can be sent a second time
      await submit("Bitte nachfragen");
      await visit(1);
      await visit(0);
      await shown.getByText("Wird gesendet …").waitFor();
      expect(await send.isDisabled()).toBeTrue();
      expect(await field.inputValue()).toBe("Bitte nachfragen");

      // the response is lost while another hit is shown: the entry's hit says so, for as long as the person wants
      await visit(1);
      const answered = page.waitForResponse(endpoint);
      lost();
      await answered;
      const unclear = shown.getByText("Unklar, ob die Eingabe angekommen ist.");
      for (const _visit of [1, 2]) {
        await visit(0);
        await unclear.waitFor();
        expect(await field.inputValue()).toBe("Bitte nachfragen");
        expect(await send.count()).toBe(0);
        await visit(1);
      }
      expect([sent, issued]).toEqual([1, 1]);

      // only the person asks for a new form
      await visit(0);
      await shown.getByRole("button", { name: "Neu laden" }).click();
      await send.waitFor();
      expect(await field.inputValue()).toBe("");
      expect(issued).toBe(2);

      // an answer that arrives meanwhile waits with its confirmation, once
      await submit("Zweite Notiz");
      await visit(1);
      const done = page.waitForResponse(endpoint);
      saved();
      await done;
      await visit(0);
      await port(page).getByText("Neue Ansicht").waitFor();
      await port(page).getByText("Notiz gespeichert").waitFor();
      await visit(1);
      await visit(0);
      await port(page).getByText("Neue Ansicht").waitFor();
      expect(await port(page).getByText("Notiz gespeichert").count()).toBe(0);
      expect([sent, issued]).toEqual([2, 2]);
    } finally {
      await close();
    }
  }, 30_000);

  test("a reply opens the new editor in the same app, never another app or a late result", async () => {
    const { page, close } = await open(desktop, "q=reply");
    try {
      await waitForRows(page, 2);
      const bar = page.locator(".gs-actions");
      const button = bar.getByRole("button", { name: "Antworten" });
      const api = "**/api/capabilities/v1/actions/mail/message.reply";
      const result = (href: string) => ({
        data: {},
        links: [
          { rel: "open", href: "/app/mail/inbox" },
          { rel: "edit", href },
        ],
      });
      const archiveApi = "**/api/capabilities/v1/actions/mail/message.archive";
      const pressArchive = async (answer: { status?: number; json: unknown }, toast: string) => {
        await page.route(archiveApi, (route) => route.fulfill(answer), { times: 1 });
        const request = page.waitForRequest(archiveApi);
        await bar.getByRole("button", { name: "Weitere Aktionen" }).click();
        await page.getByRole("menuitem", { name: "Archivieren" }).click();
        await page.locator("[data-k2b-toast]", { hasText: toast }).first().waitFor();
        return (await request).headers()["idempotency-key"];
      };
      const first = await pressArchive(
        { json: { ...result("/app/mail/../other/compose/bad"), summary: "„Rechnung“ wird ins Archiv verschoben." } },
        "wird ins Archiv verschoben",
      );
      expect(first).toBeTruthy();
      expect(await opened(page)).toEqual([]);
      // Pressed again it is the same request, so nothing happens twice; only a refusal lets the next press ask anew.
      expect(await pressArchive({ status: 503, json: { code: "APP_UNAVAILABLE", message: "Kurz nicht da" } }, "Kurz nicht da")).toBe(
        first!,
      );
      expect(await pressArchive({ status: 409, json: { code: "CONFLICT", message: "Anderer Ordner" } }, "Anderer Ordner")).toBe(first!);
      expect(await pressArchive({ json: { data: {}, summary: "Neu versucht" } }, "Neu versucht")).not.toBe(first!);
      const late = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      await page.route(
        api,
        async (route) => {
          started.resolve();
          await late.promise;
          await route.fulfill({ json: result("/app/mail/box/compose/old") });
        },
        { times: 1 },
      );
      await button.click();
      await started.promise;
      await rows(page).nth(1).click();
      await port(page).locator(".gs-pvh h3").getByText("Rechnung 2026-118 für Ihre neue Küche").waitFor();
      late.resolve();
      await page.locator("[data-k2b-toast]", { hasText: "Antworten" }).first().waitFor();
      await rows(page).nth(0).click();
      await page.route(api, (route) => route.fulfill({ json: result("/app/mail/box/compose/new") }), { times: 1 });
      const reply = page.waitForRequest(api);
      await page.keyboard.press("ControlOrMeta+Enter");
      expect((await reply).postDataJSON()).toEqual({
        input: { senderIdentityId: "sender" },
        target: { type: "mail.message", id: "message1" },
      });
      await page.locator('[data-k2-part="SearchDialog"]').waitFor({ state: "detached" });
      expect(await opened(page)).toEqual(["/app/mail/box/compose/new"]);
    } finally {
      await close();
    }
  }, 30000);

  test("a menu entry's keys stand in one chip with one edge, without the search's own key frame in it", async () => {
    const { page, close } = await open(desktop, "q=reply");
    try {
      await waitForRows(page, 2);
      await page.locator(".gs-actions").getByRole("button", { name: "Weitere Aktionen" }).click();
      const keys = page.locator('[data-port="global-search"] [role="menuitem"] [data-k2-part="Kbd"]').first();
      await keys.waitFor();
      // the shared chip draws its edge itself, as a shadow; a border on it or in it is the search's own key rule
      const drawn = await keys.evaluate((chip) => ({
        edge: getComputedStyle(chip).boxShadow !== "none",
        borders: [chip, ...chip.querySelectorAll("*")].filter((node) => Number.parseFloat(getComputedStyle(node).borderTopWidth) > 0)
          .length,
      }));
      expect(drawn).toEqual({ edge: true, borders: 0 });
    } finally {
      await close();
    }
  }, 30_000);

  test("an Action's editor never drops an entry the person has not sent, and says what happened when they stay", async () => {
    const { page, close } = await open(desktop, "q=reply");
    try {
      const form = {
        kind: "Form",
        id: "note",
        title: "Notiz",
        fields: [{ kind: "text", name: "note", label: "Meine Notiz" }],
        submit: "Speichern",
        then: { action: "mail.message.note" },
      };
      await page.route("**/api/search/preview?*", (route) =>
        new URL(route.request().url()).searchParams.get("id") === "message1"
          ? route.fulfill({ json: { formId: crypto.randomUUID(), view: { version: 1, blocks: [form] } } })
          : route.continue(),
      );
      await page.reload();
      await waitForRows(page, 2);
      const field = page.locator(".cloud-blocks__form").getByRole("textbox", { name: "Meine Notiz" });
      await field.fill("Noch nicht gesendet");
      const api = "**/api/capabilities/v1/actions/mail/message.reply";
      await page.route(api, (route) =>
        route.fulfill({ json: { data: {}, summary: "Entwurf angelegt", links: [{ rel: "edit", href: "/app/mail/box/compose/new" }] } }),
      );
      const discard = page.getByRole("button", { name: "Verwerfen", exact: true });
      const press = async () => {
        const request = page.waitForRequest(api);
        await page.locator(".gs-actions").getByRole("button", { name: "Antworten" }).click();
        await discard.waitFor();
        return (await request).headers()["idempotency-key"];
      };

      const first = await press();
      await page.keyboard.press("Escape");
      await discard.waitFor({ state: "detached" });
      await page.locator("[data-k2b-toast]", { hasText: "Entwurf angelegt" }).first().waitFor();
      expect(await field.inputValue()).toBe("Noch nicht gesendet");
      expect(await opened(page)).toEqual([]);

      // the next press is the same request, and leaving is the person's word
      expect(await press()).toBe(first!);
      await discard.click();
      await port(page).waitFor({ state: "detached" });
      expect(await opened(page)).toEqual(["/app/mail/box/compose/new"]);
    } finally {
      await close();
    }
  }, 30_000);

  test("a hit's Actions run as the person; one whose policy asks shows Cloud's approval, which only a click answers", async () => {
    const { page, close } = await open(desktop, "q=rechnung%202026-118");
    try {
      await waitForRows(page, 6);
      actionCalls.length = 0;
      const bar = page.locator(".gs-actions");
      // a silent Action runs at once and says so
      const complete = bar.getByRole("button", { name: "Erledigt" });
      await complete.waitFor();
      expect(await complete.locator("kbd").count()).toBe(0);
      await complete.click();
      await page.locator("[data-k2b-toast]", { hasText: "Ausgeführt" }).filter({ hasText: "Erledigt" }).waitFor();
      expect(actionCalls).toEqual([
        { path: "mail/conversation.done", body: { input: {}, target: { type: "mail.message", id: "message1" } }, keyed: true },
      ]);
      // the record's main Action leads the bar, its key stands in the footer, the others follow
      await rows(page).nth(4).click();
      await port(page).locator(".gs-pvb").getByText("Kunde").waitFor();
      // the head says where the record lives and its date, as the mockup does
      expect(await port(page).locator(".gs-pvh .gs-k").textContent()).toBe("Grids · Datensatz in Rechnungen 2026 · 12.11.2026");
      await bar.getByRole("button", { name: "In Grids öffnen" }).waitFor();
      await bar.getByRole("button", { name: "Zahlung erfassen" }).waitFor();
      expect(await bar.getByText("Mahnung erstellen").count()).toBe(0);
      await bar.getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: "Mahnung erstellen" }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("menuitem", { name: "Mahnung erstellen" }).waitFor({ state: "hidden" });
      await page.locator('[data-k2-part="SearchHead"] input').focus();
      // Mod+Enter asks Grids for its review and shows Cloud's approval; a second Mod+Enter does not approve it
      actionCalls.length = 0;
      const before = previews.filter((id) => id === "record1").length;
      await page.keyboard.press("ControlOrMeta+Enter");
      const approve = port(page).getByRole("button", { name: "Erfassen", exact: true });
      await approve.waitFor();
      // it opens in view: the footer stays after it and covers none of its answers
      await waitUncovered(page, approve);
      await waitUncovered(page, port(page).getByRole("button", { name: "Ablehnen" }));
      // Cloud's approval heads itself with the kind and the app; nothing expires here, so it names no expiry
      expect(await port(page).locator(".k2b-notice-card__eyebrow").textContent()).toBe("Freigabe · Grids");
      await shoot(page, "scenario-7-ask-1440");
      // while it asks, the bar and the footer do not offer the main Action a second time
      await bar.getByRole("button", { name: "In Grids öffnen" }).waitFor();
      expect(await port(page).locator(".gs-ft").textContent()).not.toContain("Zahlung erfassen");
      await page.keyboard.press("ControlOrMeta+Enter");
      expect(actionCalls.map((call) => call.path)).toEqual(["grids/record.pay/review"]);
      // declining changes nothing
      await port(page).getByRole("button", { name: "Ablehnen" }).click();
      await page.locator("[data-k2b-toast]", { hasText: "Abgelehnt" }).filter({ hasText: "Nichts wurde geändert." }).waitFor();
      expect(await approve.count()).toBe(0);
      expect(actionCalls.map((call) => call.path)).toEqual(["grids/record.pay/review"]);
      // approving runs the Action once and reads the record again
      await page.keyboard.press("ControlOrMeta+Enter");
      await approve.waitFor();
      await approve.click();
      await port(page).getByText("Zahlung erfasst").first().waitFor();
      expect(actionCalls.at(-1)).toEqual({
        path: "grids/record.pay",
        body: { input: { amount: 8493.2 }, target: { type: "grids.record", id: "record1" } },
        keyed: true,
      });
      // the server saw the record's reader asked again
      await port(page).locator(".gs-pvb").getByText("Kunde").waitFor();
      expect(previews.filter((id) => id === "record1").length).toBeGreaterThan(before);
      expect(await axe(page)).toEqual([]);
      await shoot(page, "scenario-7-approval-1440");
    } finally {
      await close();
    }
  }, 30_000);

  test("an empty input lists what the person opened recently, the apps' new things, and kinds to search in", async () => {
    for (const view of [desktop, phone]) {
      const { page, close } = await open(view, "q=");
      try {
        await port(page).getByText("Zuletzt geöffnet", { exact: true }).waitFor();
        await waitForRows(page, 8);
        expect(await port(page).locator(".gs-gh").allTextContents()).toEqual(["Zuletzt geöffnet", "Befehle"]);
        // Recent rows identify the resource by its kind and place rather than its content snippet.
        expect(await rows(page).locator(".gs-dt").allTextContents()).toEqual([
          "09:14",
          "12.11.",
          "02.10.",
          "14.11.",
          "03.12.",
          "Mail",
          "Notizen",
          "Gustav",
        ]);
        expect(await rows(page).nth(0).locator(".gs-t2").textContent()).toBe("Nachricht in Buchhaltung");
        expect(await rows(page).nth(3).locator(".gs-t2").textContent()).toBe("Notiz in Werkstatt-Handbuch");
        expect(await rows(page).nth(4).locator(".gs-t2").textContent()).toBe("Aufgabe in Montageplanung");
        // the commands name their app at the end, as the mockup does
        expect(await rows(page).nth(5).textContent()).toContain("Neue Mail");
        expect(await rows(page).nth(5).locator(".gs-dt").textContent()).toBe("Mail");
        // the chips name the kinds of things the apps find
        await page.waitForFunction(() => !document.querySelector(".gs-chip-skeleton"));
        expect(await port(page).locator(".gs-fl .gs-chip").allTextContents()).toEqual([
          "Mail",
          "Dateien",
          "Grids",
          "Chats",
          "Notizen",
          "Aufgaben",
        ]);
        if (view === desktop) {
          // the newest one is selected and previewed
          expect(await selected(page).textContent()).toContain("Re: Rechnung 2026-118");
          await port(page).locator(".gs-pvh h3").getByText("Re: Rechnung 2026-118 – Küche Berger").waitFor();
          await port(page).locator(".gs-pvb").getByText("s.berger@example.org", { exact: false }).waitFor();
          // the head says what and where it is, and the bar offers its Actions as a search hit does
          expect(await port(page).locator(".gs-pvh .gs-k").textContent()).toBe("Mail · Nachricht in Buchhaltung · Heute, 09:14");
          await page.locator(".gs-actions").getByText("Erledigt").waitFor();
        }
        await shoot(page, `scenario-5-empty-${view.width}`);
        // opening it tells Core, so it stays among the recently opened
        remembered.length = 0;
        if (view === desktop) await page.keyboard.press("Enter");
        else {
          await rows(page).nth(0).click();
          await port(page).getByRole("button", { name: "In Mail öffnen" }).click();
        }
        await page.waitForFunction(() => (Reflect.get(window, "searchOpened") as string[]).length > 0);
        expect(remembered).toEqual([{ ref: { type: "mail.message", id: "message1" } }]);
      } finally {
        await close();
      }
    }
  }, 60_000);

  test("a search in Mail offers the mailboxes as chips that filter the rows by where they live", async () => {
    const { page, close } = await open(desktop, "mailbox=1&q=berger");
    try {
      await waitForRows(page, 4);
      expect(await port(page).locator(".gs-scope").textContent()).toBe("in:Mail");
      expect(await port(page).locator(".gs-fl .gs-lab").textContent()).toBe("Postfach");
      const chips = port(page).locator(".gs-fl .gs-chip");
      expect(await chips.allTextContents()).toEqual(["Alle 4", "Buchhaltung 2", "Info 1", "Werkstatt 1"]);
      expect(await chips.first().getAttribute("aria-pressed")).toBe("true");
      // yesterday's mail says so, as the mockup does
      expect(await rows(page).locator(".gs-dt").allTextContents()).toContain("Gestern");
      // the preview head says what and where the mail is and when it came, as the mockup does
      expect(await port(page).locator(".gs-pvh .gs-k").textContent()).toBe("Mail · Nachricht in Buchhaltung · Heute, 09:14");
      await shoot(page, "scenario-2-mailbox-1440");
      await chips.filter({ hasText: "Info" }).click();
      await waitForRows(page, 1);
      expect(await chips.filter({ hasText: "Info" }).getAttribute("aria-pressed")).toBe("true");
      expect(await rows(page).textContent()).toContain("Aufmaß Küche");
      // the chips filter what Mail found; they start no search of their own
      expect(searches.at(-1)?.searchParams.get("app")).toBe("mail");
      expect(searches.at(-1)?.searchParams.get("scope_id")).toBeNull();
    } finally {
      await close();
    }
  }, 30_000);

  test("a click selects a hit, a double click opens it, ⌘-click opens a new tab", async () => {
    const { page, close } = await open(desktop, "q=rechnung%202026-118");
    try {
      await waitForRows(page, 6);
      await rows(page).nth(4).click();
      expect(await selected(page).textContent()).toContain("2026-118 · Sabine & Markus Berger");
      await port(page).locator(".gs-pvb").getByText("Kunde").waitFor();
      expect(await opened(page)).toEqual([]);
      await rows(page)
        .nth(2)
        .click({ modifiers: ["ControlOrMeta"] });
      expect(await opened(page)).toEqual(["tab:/app/filesv2/entry1"]);
      await rows(page).nth(4).dblclick();
      await page.locator('[data-k2-part="SearchDialog"]').waitFor({ state: "detached" });
      expect((await opened(page)).at(-1)).toBe("/app/grids/record1");
    } finally {
      await close();
    }
  }, 30_000);

  test("the scope chip narrows to one app, its type chips filter, and Backspace in the empty input removes it", async () => {
    const { page, close } = await open(desktop, "q=montage&app=notebooks&label=Notizen&icon=ti%20ti-notebook");
    try {
      await waitForRows(page, 3);
      expect(await port(page).locator(".gs-scope").textContent()).toBe("in:Notizen");
      expect(await port(page).locator('input[role="combobox"]').getAttribute("placeholder")).toBe("In Notizen suchen …");
      const chips = port(page).locator(".gs-fl .gs-chip");
      expect(await chips.allTextContents()).toEqual(["Alle 3", "Notizen 2", "Notizbücher 1"]);
      await port(page).locator(".gs-pvh h3").getByText("Montage Küche Berger – Ablauf").waitFor();
      // without a reader view the preview shows the search facts
      await port(page).locator(".gs-det").waitFor();
      expect(await port(page).locator(".gs-txt").count()).toBe(0);
      await shoot(page, "scenario-3-1440");
      await chips.filter({ hasText: "Notizbücher" }).click();
      expect(await chips.filter({ hasText: "Notizbücher" }).getAttribute("aria-pressed")).toBe("true");
      await waitForRows(page, 1);
      expect(await rows(page).textContent()).toContain("Montagen 2026");
      // the key hint names the scope's key
      expect(await port(page).locator(".gs-ft").textContent()).toContain("Bereich entfernen");
      const input = port(page).locator('input[role="combobox"]');
      await input.fill("");
      await input.press("Backspace");
      await port(page).locator(".gs-scope").waitFor({ state: "detached" });
      expect(await input.getAttribute("placeholder")).toBe("In allen Apps suchen …");
      // without a query and a scope the filters say where one can search
      expect(await port(page).locator(".gs-fl .gs-lab").textContent()).toBe("Suchen in");
      expect(searches.at(-1)?.searchParams.get("app")).toBeNull();
    } finally {
      await close();
    }
  }, 30_000);

  test("the seam resizes the list between 280 px and 55 %, keeps it in a cookie, and Enter or a double click resets it", async () => {
    const { page, close } = await open(desktop, "q=rechnung%202026-118");
    try {
      await waitForRows(page, 6);
      expect(await listWidth(page)).toBe(432);
      const grip = page.locator('[data-port="global-search"] [role="separator"]');
      expect(await grip.getAttribute("aria-label")).toBe("Breite der Trefferliste");
      const box = (await grip.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 100, box.y + box.height / 2, { steps: 5 });
      await page.mouse.up();
      await waitForListWidth(page, 532);
      await page.waitForFunction(() => document.cookie.includes("k2b-search-layout=list:532"));
      expect((await storedCookie(page, "k2b-search-layout"))?.value).toBe("list:532");
      // the most is 55 % of the dialog's body, the least 280 px
      await grip.press("End");
      await waitForListWidth(page, "55%");
      await grip.press("Home");
      await waitForListWidth(page, 280);
      await grip.press("Enter");
      await waitForListWidth(page, 432);
      await page.waitForFunction(() => !document.cookie.includes("k2b-search-layout"));
      await grip.press("ArrowRight");
      await waitForListWidth(page, 440);
      await grip.dblclick();
      await waitForListWidth(page, 432);
    } finally {
      await close();
    }
  }, 30_000);

  test("a width the server read from the cookie is there from the dialog's first frame", async () => {
    const { page, close } = await open(desktop, "q=rechnung%202026-118&list=520");
    try {
      // measured as soon as the dialog is on the page, before any row arrived
      expect(await listWidth(page)).toBe(520);
      await waitForRows(page, 6);
      expect(await listWidth(page)).toBe(520);
      expect(await page.locator('[data-port="global-search"] [role="separator"]').getAttribute("aria-valuenow")).toBe("520");
    } finally {
      await close();
    }
  }, 30_000);

  test("on the phone Cloud's approval opens in view at the end of the preview, its answers clear of the bar", async () => {
    const { page, close } = await open(phone, "q=rechnung%202026-118");
    try {
      await waitForRows(page, 6);
      await rows(page).filter({ hasText: "Sabine & Markus Berger" }).first().click();
      await page.locator(".gs-actions").getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: "Zahlung erfassen" }).click();
      const approve = port(page).getByRole("button", { name: "Erfassen", exact: true });
      await approve.waitFor();
      await page.evaluate(() => document.fonts.ready);
      await settled(page);
      await waitUncovered(page, approve);
      await waitUncovered(page, port(page).getByRole("button", { name: "Ablehnen" }));
      await shoot(page, "scenario-7-ask-390");
    } finally {
      await close();
    }
  }, 30_000);

  test("nothing found and a failed search each have one state in the middle of the dialog, without a seam and a preview", async () => {
    const { page, close } = await open(desktop, "q=zwetschgenkuchen");
    try {
      const state = port(page).locator(".gs-list .k2-state");
      const drawn = () =>
        state.evaluate((element) => {
          const gaps = (shown: Element) => {
            const list = shown.closest(".gs-list")!.getBoundingClientRect();
            return {
              above: shown.firstElementChild!.getBoundingClientRect().top - list.top,
              below: list.bottom - shown.lastElementChild!.getBoundingClientRect().bottom,
            };
          };
          const dialog = element.closest("[data-port]")!;
          const box = dialog.getBoundingClientRect();
          const motif = element.querySelector(".k2-ill")!.getBoundingClientRect();
          return {
            motif: element.querySelector(".k2-ill")!.getAttribute("data-name"),
            centred: Math.abs(motif.left + motif.width / 2 - (box.left + box.width / 2)) <= 1,
            // the free place between the filters and the foot, above and below the motif, the words and the way out
            middle: Math.abs(gaps(element).above - gaps(element).below) <= 1,
            beside: dialog.querySelectorAll('.gs-pv, .gs-body [role="separator"]').length,
          };
        });
      await state.getByText("Keine Treffer für „zwetschgenkuchen“. Du kannst die Suche leeren.", { exact: true }).waitFor();
      await settled(page);
      expect(await drawn()).toEqual({ motif: "search", centred: true, middle: true, beside: 0 });
      await shoot(page, "nothing-found-1440");

      await page.route("**/api/search?*", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
      await port(page).locator('input[role="combobox"]').fill("zwetschge");
      await state.getByText("Die Suche ist gerade nicht erreichbar.").waitFor();
      await settled(page);
      expect(await drawn()).toEqual({ motif: "error", centred: true, middle: true, beside: 0 });
      await shoot(page, "failed-1440");
      await state.getByRole("button", { name: "Erneut versuchen" }).click();
      await state.getByText("Keine Treffer für „zwetschge“").waitFor();

      // an action nobody has stands alone too, and a hit brings the preview back
      await port(page).locator('input[role="combobox"]').fill(">zwetschge");
      await state.getByText("Keine Aktion passt.").waitFor();
      await settled(page);
      // the line that explains actions keeps its place at the top, so the state has the middle of the rest
      expect(await drawn()).toMatchObject({ motif: "search", centred: true, beside: 0 });
      await port(page).locator('input[role="combobox"]').fill("rechnung 2026-118");
      await waitForRows(page, 6);
      await port(page).locator(".gs-pv").waitFor();
      expect(await port(page).locator('.gs-body [role="separator"]').count()).toBe(1);
    } finally {
      await close();
    }
  }, 30_000);

  test("nothing found on the phone stands in the middle, and its way out empties the field, which keeps the focus", async () => {
    for (const view of [phone, desktop]) {
      const { page, close } = await open(view, "q=zwetschgenkuchen");
      try {
        const state = port(page).locator(".gs-list .k2-state");
        await state.getByText("Keine Treffer für „zwetschgenkuchen“. Du kannst die Suche leeren.", { exact: true }).waitFor();
        await settled(page);
        const room = await state.evaluate((element) => {
          const list = element.closest(".gs-list")!.getBoundingClientRect();
          return [
            element.firstElementChild!.getBoundingClientRect().top - list.top,
            list.bottom - element.lastElementChild!.getBoundingClientRect().bottom,
          ];
        });
        expect(Math.abs(room[0]! - room[1]!)).toBeLessThanOrEqual(1);
        if (view === phone) await shoot(page, `nothing-found-${view.width}`);
        await state.getByRole("button", { name: "die Suche leeren" }).click();
        await state.waitFor({ state: "detached" });
        const field = port(page).locator('input[role="combobox"]');
        expect(await field.inputValue()).toBe("");
        expect(await field.evaluate((input) => input === document.activeElement)).toBe(true);
      } finally {
        await close();
      }
    }
  }, 30_000);

  test("on the phone the dialog fills the screen and the preview is a second step that Esc and Back leave", async () => {
    const { page, close } = await open(phone, "q=rechnung%202026-118");
    try {
      await waitForRows(page, 6);
      const frame = await page.locator('[data-k2-part="SearchDialog"]').boundingBox();
      expect(frame).toEqual({ x: 0, y: 0, width: 390, height: 844 });
      await port(page).locator(".gs-pv").waitFor({ state: "hidden" });
      expect(await port(page).locator('[role="separator"]').count()).toBe(0);
      await rows(page).nth(4).click();
      await port(page).locator(".gs-pvh h3").getByText("2026-118 · Sabine & Markus Berger").waitFor();
      await port(page).locator(".gs-list").waitFor({ state: "hidden" });
      // the bar spans the column, the main action takes the room: "Öffnen" in short words
      await page.locator(".gs-actions").getByText("Öffnen", { exact: true }).waitFor();
      await port(page).locator(".gs-pvb").getByText("Kunde").waitFor();
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Zurück zu Ergebnissen");
      await shoot(page, "scenario-1-preview-390");
      await page.keyboard.press("Escape");
      await port(page).locator(".gs-list").waitFor();
      await port(page).locator(".gs-pv").waitFor({ state: "hidden" });
      await rows(page).nth(0).click();
      await port(page).getByRole("button", { name: "Zurück zu Ergebnissen" }).click();
      await port(page).locator(".gs-list").waitFor();
      await port(page).getByRole("button", { name: "Abbrechen" }).click();
      await page.locator('[data-k2-part="SearchDialog"]').waitFor({ state: "detached" });
    } finally {
      await close();
    }
  }, 30_000);
});
