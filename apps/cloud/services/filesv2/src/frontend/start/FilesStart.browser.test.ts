import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import { Hono } from "hono";
import type { Browser, Locator, Page } from "playwright";
import { createComponent } from "solid-js";
import { launchBrowser, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../../tests/fixtures/rail-snapshot";
import { statePlaces } from "../../../test/state-place";

// "Zuletzt", the start of Files, as the server sends it: the real `Layout ui="v2"` with the Cloud shell around the
// page (cloud-dev/files-v2-mockup v4, image 14). Every state keeps the v2 layout rules at 1440 and 390 px. With
// CLOUD_FILES_START_SHOTS set to a folder, the pictures stay there.
const shots = process.env.CLOUD_FILES_START_SHOTS;
registerSsrTestPlugin({ dev: true, rootDir: resolve(import.meta.dir, "../../.."), componentRoots: [] });

const { defineApp } = await import("@k2b/cloud");
const { Layout } = await import("@k2b/cloud/ssr");
const { default: FilesStart } = await import("./FilesStart.island");
const { default: FilesTrash } = await import("../trash/FilesTrash.island");
const { default: FilesShares } = await import("../shares/FilesShares.island");
const fixtures = await import("./files-start.fixture");
const pages = await import("../v2/files-pages.fixture");
const settings = await import("@k2b/cloud/server/middleware/settings");
const consent = await import("@k2b/cloud/ssr/panel-consent");
const spies = [
  stubRailSnapshot(),
  spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  spyOn(consent, "preloadPanelConsent").mockResolvedValue(undefined),
];

const app = defineApp({
  id: "filesv2",
  name: "Dateien",
  icon: "ti ti-folders",
  description: "Files start fixture",
  baseUrl: "http://filesv2:3000",
  routes: ["/app/filesv2"],
});
const person = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "mira.sommer",
  roles: ["user", "local", "local/user"],
  provider: "local",
  profile: "user",
  givenname: "Mira",
  sn: "Sommer",
  displayName: "Mira Sommer",
  mail: "mira@example.org",
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
};
type Env = { Variables: { runtime: { apps: unknown[] }; user: typeof person } };
const server = new Hono<Env>()
  .use(async (c, next) => {
    c.set("runtime", { apps: [{ ...app.meta, nav: { href: "/app/filesv2", section: "primary" } }] });
    c.set("user", person);
    await next();
  })
  .get(
    "/app/filesv2",
    ...app.ssr<Env>(
      (c) => () =>
        createComponent(Layout, {
          c,
          ui: "v2",
          fullWidth: true,
          fullPage: true,
          headTitle: "page",
          title: [
            { title: "Dateien" },
            {
              title: c.req.query("state")?.startsWith("papierkorb")
                ? "Papierkorb"
                : c.req.query("state")?.startsWith("freigabe")
                  ? "Freigaben"
                  : "Zuletzt",
            },
          ],
          get children() {
            const name = c.req.query("state") ?? "zuletzt";
            const trash = pages.trashStates[name];
            if (trash) return createComponent(FilesTrash, trash());
            const shares = pages.sharesStates[name];
            if (shares) return createComponent(FilesShares, shares());
            const state = fixtures.startStates[name] ?? fixtures.startStates.zuletzt!;
            return createComponent(FilesStart, state());
          },
        }),
    ),
  );

const uiDist = dirname(fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css")));
let browser: Browser;
let css: string;
let fonts: string;
let harness: Map<string, ArrayBuffer>;
beforeAll(async () => {
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", new URL("../../../../../../../packages/cloud/", import.meta.url).pathname))
  ).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css")],
    plugins: [tailwind],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not compile the global stylesheet.");
  css =
    (await build.outputs[0]!.text()) +
    (await Bun.file(resolve(import.meta.dir, "../../../../../../../packages/ui/src/v2/v2.css")).text()) +
    (await Bun.file(resolve(import.meta.dir, "../../styles/app.css")).text()).replace(/^@(import|source|custom-variant)[^\n]*\n/gm, "") +
    (await Bun.file(resolve(import.meta.dir, "../../styles/folder.port.css")).text()) +
    (await Bun.file(resolve(import.meta.dir, "../../styles/start.port.css")).text());
  fonts =
    (await Bun.file(resolve(uiDist, "onest.css")).text()).replaceAll("./fonts/", "https://files.test/fonts/") +
    (await Bun.file(resolve(uiDist, "tabler.css")).text()).replace(/\.\/(tabler-icons-[\w-]+\.woff2)(\?[^)]*)?/, "https://files.test/$1");
  // the shares with their island running, for what a click does
  const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const built = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "FilesStart.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    splitting: true,
    naming: { entry: "entry.js", chunk: "chunk-[hash].js" },
    plugins: [
      {
        name: "files-start-harness",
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
  if (!built.success) throw new AggregateError(built.logs, "Files start harness build failed");
  harness = new Map(await Promise.all(built.outputs.map(async (asset) => [basename(asset.path), await asset.arrayBuffer()] as const)));
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  for (const spy of spies) spy.mockRestore();
});

const open = async (state: string, width: number, height: number, pictureless = false) => {
  const response = await server.request(`/app/filesv2?state=${state}`, { headers: { "accept-language": "de" } });
  expect(response.status).toBe(200);
  const html = await new HTMLRewriter()
    .on("script", { element: (element) => void element.remove() })
    .transform(response)
    .text();
  // The phone loses the sidebar. Even the server frame needs a menu in its title.
  if (width < 600) expect(html).toContain("data-workspace-navigation");
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  const errors = pageErrors(page);
  await page.route("https://files.test/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/app/filesv2") return route.fulfill({ contentType: "text/html", body: html });
    if (path.startsWith("/harness/")) {
      const asset = harness.get(path.slice("/harness/".length));
      return asset ? route.fulfill({ contentType: "application/javascript", body: Buffer.from(asset) }) : route.fulfill({ status: 404 });
    }
    // the preview service draws stand-ins: a photo as a soft gradient, a page as lines on white
    const preview = path.match(/^\/api\/filesv2\/bases\/[^/]+\/preview$/);
    if (preview && pictureless) return route.fulfill({ status: 404, json: { code: "not_found" } });
    if (preview) return route.fulfill({ contentType: "image/svg+xml", body: standIn(url.searchParams.get("path") ?? "") });
    if (path === "/branding/logo")
      return route.fulfill({
        contentType: "image/svg+xml",
        body: Buffer.from(await Bun.file(resolve(import.meta.dir, "../../../../../../../packages/cloud/public/logo.svg")).arrayBuffer()),
      });
    if (path.startsWith("/fonts/") || path.startsWith("/tabler-icons"))
      return route.fulfill({ body: Buffer.from(await Bun.file(resolve(uiDist, `.${path}`)).arrayBuffer()) });
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto("https://files.test/app/filesv2");
  await page.addStyleTag({ content: css });
  await page.addStyleTag({ content: fonts });
  await settled(page);
  return { page, context, errors };
};
/** A stand-in for a preview, drawn from the path: the same file looks the same in every picture. */
const standIn = (path: string) => {
  const hue = [...path].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 7);
  if (/\.(jpe?g|png|webp|heic)$/i.test(path))
    return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 45% 72%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360} 35% 38%)"/></linearGradient></defs><rect width="320" height="240" fill="url(#g)"/><circle cx="240" cy="70" r="28" fill="hsl(${hue} 60% 90%)" opacity=".8"/><path d="M0 240 L90 130 L160 200 L220 150 L320 240 Z" fill="hsl(${(hue + 80) % 360} 25% 28%)" opacity=".7"/></svg>`;
  const lines = Array.from(
    { length: 9 },
    (_, index) => `<rect x="36" y="${60 + index * 18}" width="${index % 3 === 2 ? 150 : 248}" height="6" rx="3" fill="#d4d4d8"/>`,
  ).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240"><rect width="320" height="240" fill="#ffffff"/><rect x="36" y="28" width="140" height="12" rx="3" fill="hsl(${hue} 50% 45%)"/>${lines}</svg>`;
};
const shoot = async (page: Page, name: string, width: number) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}-light-${width}.png`) });
};

/** An empty or failed place is one motif in the middle with its words: a heading and one sentence, or one line alone. */
const onePlace = async (page: Page, motif: string, words: string[]) =>
  expect(await statePlaces(page)).toEqual([{ motifs: 1, motif, words, centred: true }]);

/** What each state must show, beyond the layout rules. */
const expectations: Record<string, (page: Page) => Promise<void>> = {
  zuletzt: async (page) => {
    await page.getByText("Ansicht Front Eiche.jpg").filter({ visible: true }).first().waitFor({ state: "visible" });
    // more favorites than the first row: head and link without a number (the exact one is under "Alle")
    await page.getByText("Alle anzeigen", { exact: true }).filter({ visible: true }).first().waitFor({ state: "visible" });
    await page.getByText("Gestern").filter({ visible: true }).first().waitFor({ state: "visible" });
    await mountStart(page, "zuletzt");
    // favorites look like the tiles of their folder: a photo, a page and the first cells of a workbook as pictures,
    // Markdown and a drawing as a sheet with the sign of their kind
    await page.locator(".fz-face img[data-ready]").nth(2).waitFor();
    const face = (name: string) => page.locator(".fz-tile", { hasText: name }).locator(".fz-face");
    expect(await face("Preisliste 2027.xlsx").locator(".filesv2-thumbnail__page--table img").count()).toBe(1);
    const phone = (page.viewportSize()?.width ?? 0) < 600;
    // the phone's first two rows end before the Markdown file
    const paper = face(phone ? "Aufmaß Küche Lindqvist.dxf" : "Montage-Checkliste.md");
    const sheet = await paper.locator(".filesv2-thumbnail__sign").boundingBox();
    expect([sheet?.width, sheet?.height]).toEqual([80, 108]);
    expect((await paper.locator(phone ? "i.ti-ruler-2" : "i.ti-markdown").boundingBox())!.width).toBeGreaterThanOrEqual(30);
    // a row has room for a photo alone: a document shows its sign, never an empty white page
    const pictured = await page
      .locator(".fz-row")
      .evaluateAll((rows) => rows.filter((row) => row.querySelector("img")).map((row) => row.querySelector(".fz-name")?.textContent ?? ""));
    expect(pictured.length).toBeGreaterThan(0);
    expect(pictured.filter((name) => !/\.jpg$/.test(name))).toEqual([]);
    // what was done: in its column on a wide page, in the one line under the name on the phone
    if (phone) await page.getByText("geöffnet · 10:02 · Küche Lindqvist").first().waitFor({ state: "visible" });
    else await page.locator(".fz-what", { hasText: "bearbeitet" }).first().waitFor({ state: "visible" });
  },
  leer: async (page) => {
    // the favorites are one section: a quiet line under their heading; the page's own place has the motif
    await page
      .getByText("Markiere Dateien oder Ordner in ihren Details mit dem Stern.")
      .filter({ visible: true })
      .waitFor({ state: "visible" });
    await onePlace(page, "folder", ["Dateien, die du öffnest oder herunterlädst, erscheinen hier."]);
  },
  fehler: async (page) => {
    await onePlace(page, "error", ["Deine Favoriten und letzten Dateien konnten nicht geladen werden. Erneut versuchen"]);
  },
  "aenderungen-fehler": async (page) => {
    // the lists stay, so the failure is one quiet line beside them
    await page.getByText("Ansicht Front Eiche.jpg").filter({ visible: true }).first().waitFor({ state: "visible" });
    await page.getByText("Deine letzten Änderungen ließen sich nicht laden.").waitFor({ state: "visible" });
    expect(await statePlaces(page)).toEqual([]);
  },
  alle: async (page) => {
    await page.getByText("Weniger anzeigen").filter({ visible: true }).first().waitFor({ state: "visible" });
    expect(await page.locator(".fz-gh em").first().textContent()).toBe("9");
  },
  teilfehler: async (page) => {
    await page.getByText("Ansicht Front Eiche.jpg").filter({ visible: true }).first().waitFor({ state: "visible" });
  },
};

for (const state of Object.keys(expectations))
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const)
    test(`"Zuletzt" keeps the v2 rules at ${width} px (${state})`, async () => {
      const { page, context, errors } = await open(state, width, height);
      try {
        await expectations[state]!(page);
        await shoot(page, `start-${state}`, width);
        const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
        expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
        expect(await page.locator(".fz-side").count()).toBe(0);
        expect(
          await page
            .locator(".fz-gh")
            .evaluateAll((headings) => headings.every((heading) => getComputedStyle(heading).borderTopWidth === "0px")),
        ).toBe(true);
        // the first row beside "Alle 9 anzeigen" shows two rows of two on the phone; all favorites show every one,
        // also the one that stands alone in its row
        const tiles = page.locator(".fz-tile");
        const shown = await tiles.evaluateAll((all) => all.filter((tile) => (tile as HTMLElement).offsetParent !== null).length);
        const held = await tiles.count();
        const firstRow = (await page.locator(".fz-tiles[data-first-row]").count()) > 0;
        expect(shown).toBe(firstRow && width < 600 ? 4 : held);
        if (state === "alle") expect({ firstRow, held, shown }).toEqual({ firstRow: false, held: 9, shown: 9 });
        if (state === "zuletzt") expect(firstRow).toBe(true);
        const list = await page.locator(".fz").first().boundingBox();
        expect(list!.width).toBeGreaterThan(width < 600 ? 340 : 700);
        // nothing reaches past the screen's edge
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

test("a photo whose preview does not come shows the sign of its kind, never a broken picture", async () => {
  const { page, context } = await open("zuletzt", 1440, 900, true);
  try {
    await mountStart(page, "zuletzt");
    const photo = page.locator(".fz-row", { hasText: ".jpg" }).first();
    await photo.locator(".fz-th > i.ti-photo").waitFor({ state: "visible" });
    await page.waitForFunction(() => document.querySelectorAll(".fz img").length === 0);
  } finally {
    await context.close();
  }
}, 60_000);

async function mountStart(page: Page, state: string) {
  await page.addScriptTag({ url: "https://files.test/harness/entry.js", type: "module" });
  await page.waitForFunction(() => typeof window.mountFilesStart === "function");
  await page.evaluate((name) => {
    const workspace = document.querySelector<HTMLElement>("[data-k2-workspace]")!;
    window.mountFilesStart(workspace.parentElement!, name);
  }, state);
}
const mountShares = async (page: Page, state: string) => {
  await page.addScriptTag({ url: "https://files.test/harness/entry.js", type: "module" });
  await page.waitForFunction(() => typeof window.mountFilesShares === "function");
  await page.evaluate((name) => {
    const workspace = document.querySelector<HTMLElement>("[data-k2-workspace]")!;
    window.mountFilesShares(workspace.parentElement!, name);
  }, state);
};

/** What the trash and the shares must show (images 19 and 18), beyond the layout rules. */
const pageExpectations: Record<string, (page: Page, width: number) => Promise<void>> = {
  papierkorb: async (page, width) => {
    await page.getByText("Papierkorb von Werkstatt").first().waitFor({ state: "visible" });
    await page.getByText("Alter Entwurf.pdf").filter({ visible: true }).first().waitFor({ state: "visible" });
    await page.getByText("Noch unbestätigt").filter({ visible: true }).first().waitFor({ state: "visible" });
    if (width >= 600) {
      await page.getByText("6 Einträge · bleiben, bis die Administration leert").first().waitFor({ state: "visible" });
      const deed = page.getByRole("button", { name: "Alter Entwurf.pdf wiederherstellen" });
      expect(await deed.count()).toBe(1);
      // the deed stands on the middle of its row's words
      const middle = async (part: Locator) => {
        const box = (await part.boundingBox())!;
        return box.y + box.height / 2;
      };
      const name = page.getByText("Alter Entwurf.pdf", { exact: true }).filter({ visible: true }).first();
      expect(Math.abs((await middle(deed)) - (await middle(name)))).toBeLessThanOrEqual(1);
      return;
    }
    // when and from where in one line; the deed stands beside both lines, clear of every word of its row
    await page.getByText("heute, 08:40 · Angebote", { exact: true }).filter({ visible: true }).waitFor({ state: "visible" });
    const seen = await page.evaluate(() => {
      const words = (root: Element) => {
        const found: { text: string; box: DOMRect; cut: boolean }[] = [];
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const parent = node.parentElement;
          if (!node.textContent?.trim() || !parent?.checkVisibility() || parent.closest("button, .k2-visually-hidden")) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          const frame = root.getBoundingClientRect();
          for (const box of range.getClientRects())
            found.push({ text: node.textContent, box, cut: box.left < frame.left || box.right > frame.right });
        }
        return found;
      };
      const deeds = [...document.querySelectorAll<HTMLButtonElement>('button[aria-label$=" wiederherstellen"]')].filter((deed) =>
        deed.checkVisibility(),
      );
      const covered = deeds.flatMap((deed) => {
        const own = deed.getBoundingClientRect();
        return words(deed.closest('[role="listitem"]')!)
          .filter(({ box }) => box.left < own.right && box.right > own.left && box.top < own.bottom && box.bottom > own.top)
          .map(({ text }) => text);
      });
      const head = [...document.querySelectorAll('[data-slot="head"]')].find((element) => element.textContent?.includes("Papierkorb von"))!;
      return { deeds: deeds.length, covered, head: words(head).map(({ text }) => text.trim()) };
    });
    expect(seen).toEqual({ deeds: 5, covered: [], head: ["Papierkorb von Werkstatt"] });
  },
  "papierkorb-leer": async (page) => {
    await onePlace(page, "done", ["Der Papierkorb dieser Ablage ist leer."]);
  },
  "freigaben-leer": async (page) => {
    await onePlace(page, "welcome", ["Teile eine Datei oder einen Ordner über sein Menü."]);
  },
  "freigaben-kein-treffer": async (page) => {
    await onePlace(page, "search", ["Kein Link passt zu „Lagerhalle“. Du kannst die Suche leeren."]);
  },
  "papierkorb-ohne-ort": async (page) => {
    // the day it was deleted stands once, on the phone too
    const day = page.getByText("20.11.2026", { exact: true }).filter({ visible: true });
    await day.first().waitFor({ state: "visible" });
    expect(await day.count()).toBe(1);
  },
  freigaben: async (page, width) => {
    await page.getByText("Front für Kundin").filter({ visible: true }).first().waitFor({ state: "visible" });
    if (width >= 600) await page.getByText("2 laufen in 3 Tagen ab").first().waitFor({ state: "visible" });
    // the ended links stand under their own tab
    expect(await page.getByText("Aufmaß für Monteur").filter({ visible: true }).count()).toBe(0);
    // every row keeps its "…" and a link with a password its lock, on the phone too
    await page.getByRole("button", { name: "Weitere Aktionen für Front für Kundin" }).first().waitFor({ state: "visible" });
    await page.locator('[aria-label="Mit Passwort geschützt"]').filter({ visible: true }).first().waitFor({ state: "visible" });
  },
  "freigaben-ablagenfehler": async (page) => {
    await page.getByText("Front für Kundin").filter({ visible: true }).first().waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Erneut versuchen" }).waitFor({ state: "visible" });
  },
  "freigabe-aufruffehler": async (page) => {
    const detail = page.locator(".k2-pane[data-detail]");
    await detail.getByText("Die Aufrufe ließen sich nicht laden.").waitFor({ state: "visible" });
    await detail.getByRole("button", { name: "Erneut versuchen" }).waitFor({ state: "visible" });
    await detail.getByRole("button", { name: "Widerrufen", exact: true }).waitFor({ state: "visible" });
  },
  "freigabe-offen": async (page) => {
    await page.getByText("Notiz für Besucher").filter({ visible: true }).first().waitFor({ state: "visible" });
    await page.getByText("3 aus 2 Netzen").filter({ visible: true }).first().waitFor({ state: "visible" });
    // its one deed stands once, with its words, in its head under the facts, as in the mockup (image 18), on every
    // width; never on the head's edge in the page under it, and no "…" of its own repeats it (#6056)
    const detail = page.locator(".k2-pane[data-detail]");
    const revoke = detail.getByRole("button", { name: "Widerrufen" }).filter({ visible: true });
    await revoke.first().waitFor({ state: "visible" });
    expect(await revoke.count()).toBe(1);
    const head = (await detail.locator(".k2-ohead").boundingBox())!;
    const facts = (await detail.locator(".k2-ohead-facts").boundingBox())!;
    const box = (await revoke.boundingBox())!;
    expect(box.y).toBeGreaterThan(facts.y + facts.height);
    expect(box.y + box.height).toBeLessThanOrEqual(head.y + head.height);
    await revoke.locator(".k2-btn-label").waitFor({ state: "visible" });
    expect(
      await detail
        .getByRole("button", { name: /^Weitere Aktionen/ })
        .filter({ visible: true })
        .count(),
    ).toBe(0);
  },
  "freigaben-beendet": async (page) => {
    await page.getByText("Aufmaß für Monteur").filter({ visible: true }).first().waitFor({ state: "visible" });
    expect(await page.getByText("Front für Kundin").filter({ visible: true }).count()).toBe(0);
  },
};

for (const state of Object.keys(pageExpectations))
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const)
    test(`the trash and the shares keep the v2 rules at ${width} px (${state})`, async () => {
      const { page, context, errors } = await open(state, width, height);
      try {
        await pageExpectations[state]!(page, width);
        await shoot(page, `page-${state}`, width);
        const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
        expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`an owner can cancel and then revoke an inbox without storage at ${width} px`, async () => {
    const state = "freigabe-ohne-ablage";
    const { page, context, errors } = await open(state, width, height);
    try {
      const sent: string[] = [];
      await page.route("**/api/filesv2/**", (route) => {
        const request = route.request();
        sent.push(`${request.method()} ${new URL(request.url()).pathname}`);
        return route.fulfill({ json: { ...pages.shareItems[0], state: "revoked" } });
      });
      const detail = page.locator(".k2-pane[data-detail]");
      const revoke = detail.getByRole("button", { name: "Widerrufen", exact: true });
      await revoke.waitFor({ state: "visible" });
      await mountShares(page, state);
      await detail.getByText("Fotos Baustelle", { exact: true }).first().waitFor({ state: "visible" });
      expect(await detail.locator('a[href*="base="]').count()).toBe(0);
      await shoot(page, state, width);
      await revoke.click();
      const confirmation = page.getByRole("alertdialog", { name: /Fotos für Werkstatt/ });
      await confirmation.getByRole("button", { name: "Abbrechen" }).click();
      expect(sent).toEqual([]);
      await revoke.click();
      const refreshed = page.waitForEvent("framenavigated", (frame) => frame === page.mainFrame());
      await confirmation.getByRole("button", { name: "Widerrufen", exact: true }).click();
      await refreshed;
      expect(sent).toEqual(["POST /api/filesv2/shares/s1/revoke"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

// a window lower than the open link, so its page scrolls: its head goes with it, and wide its line stays
for (const [width, height] of [
  [1440, 560],
  [390, 640],
] as const)
  test(`an open link's head scrolls away with its page at ${width} px, and wide its line stays`, async () => {
    const { page, context, errors } = await open("freigabe-lang", width, height);
    try {
      await mountShares(page, "freigabe-lang");
      const pane = page.locator(".k2-pane[data-detail][data-head-scrolls]");
      await page.locator(".k2-pane[data-detail][data-head-watched]").waitFor({ state: "attached" });
      await settled(page);
      await shoot(page, "freigabe-kopf", width);
      await pane.locator(":scope > .k2-scroll").evaluate((column) => column.scrollTo(0, column.scrollHeight));
      // wide the line comes; on the phone the head goes whole and no line comes (@k2b/ui Pane headScrolls)
      if (width === 390) {
        await page.waitForFunction(() => {
          const pane = document.querySelector(".k2-pane[data-detail]")!;
          const column = pane.querySelector(":scope > .k2-scroll")!.getBoundingClientRect();
          return pane.querySelector(".k2-ohead")!.getBoundingClientRect().bottom <= column.top + 1;
        });
        expect(await pane.getAttribute("data-head-rolled")).toBeNull();
      } else await page.locator(".k2-pane[data-detail][data-head-rolled]").waitFor({ state: "attached" });
      await settled(page);
      const where = await pane.evaluate((element) => {
        const column = element.querySelector(":scope > .k2-scroll")!;
        const name = element.querySelector(".k2-ohead-line-name")!.getBoundingClientRect();
        return {
          // the page itself scrolled, and its head went with it, out of the column's sight
          scrolled: column.scrollTop > 0,
          gone: element.querySelector(".k2-ohead")!.getBoundingClientRect().bottom <= column.getBoundingClientRect().top + 1,
          // the line with the name is what stands on top at its name
          line: Boolean(document.elementFromPoint(name.left + name.width / 2, name.top + name.height / 2)?.closest(".k2-ohead-line")),
        };
      });
      // the phone's bar stays the way back, and no line comes there (no name to find on top)
      expect(width === 390 ? { ...where, line: true } : where).toEqual({ scrolled: true, gone: true, line: true });
      // the revoke stays in reach: scrolled back up, it is there again
      await pane.locator(":scope > .k2-scroll").evaluate((column) => column.scrollTo(0, 0));
      await page.getByRole("button", { name: "Widerrufen" }).first().waitFor({ state: "visible" });
      await pane.locator(":scope > .k2-scroll").evaluate((column) => column.scrollTo(0, column.scrollHeight));
      await settled(page);
      await shoot(page, "freigabe-gerollt", width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

test("the search of Files stands beside Neu at the top of the sidebar", async () => {
  const { page, context, errors } = await open(Object.keys(expectations)[0]!, 1440, 900);
  try {
    await settled(page);
    // #5191: the search is a symbol beside the main action at the top of the sidebar, not an entry of its list
    const nav = page.locator('[data-k2-part="Nav"]');
    expect(await nav.locator(".k2-nav-title").getByRole("button", { name: "Dateien suchen", exact: true }).count()).toBe(1);
    expect(await nav.getByText("Dateien suchen", { exact: true }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
