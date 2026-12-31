import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import { appHostCss } from "../../../../../../packages/ui/test/app-host-fixture";
import { launchBrowser, missedByFinger, pageErrors, settled, waitInPage } from "../../../../../../packages/ui/test/browser";
import { readInside, statePdf, stateShows, watchedPages, watchPages } from "../../../../../../packages/ui/test/lightbox-states";
import { pdfFixture } from "../../../../../../packages/ui/test/pdf-fixture";
import { checkSmallViewer } from "../../../../../../scripts/fixtures/small-viewer";
import { buildHarness } from "./tools/image-intake/browser-harness";

// Every Tools screen on v2 at 1440, 1024 and 390 px: no outline problem, no layout problem, no loader in the first
// picture, no page error. CLOUD_TOOLS_SHOTS=<dir> keeps a light screenshot and the outline of each.
const SCREENS = [
  "catalog",
  "password",
  "uuid",
  "lorem",
  "hash",
  "encoding",
  "color",
  "mailto",
  "encryption",
  "qr",
  "image",
  "image-one",
  "image-open",
  "image-markup",
  "image-worst",
  "document-markdown",
  "document-result",
  "markdown-pdf",
  "speedtest",
  "image-converter",
];
const shots = process.env.CLOUD_TOOLS_SHOTS;
for (const width of [1440, 390])
  test(`${width}: a first conversion failure keeps a visible picker and the PDF failure is said once`, async () => {
    for (const kind of ["document-markdown", "markdown-pdf"]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: "light" });
      try {
        await page.route("**/tools/api/**", (route) =>
          route.fulfill({ status: 422, json: { message: "Die Vorlage ist nicht verfügbar." } }),
        );
        await page.goto(`${server.url.href}?screen=${kind}`);
        if (kind === "document-markdown") {
          const chooser = page.waitForEvent("filechooser");
          await page.getByRole("button", { name: "Dokument wählen" }).first().click();
          await (await chooser).setFiles({
            name: "angebot-1047.docx",
            mimeType: "application/octet-stream",
            buffer: Buffer.from("fixture"),
          });
        } else {
          await page.getByRole("textbox", { name: "Markdown" }).fill("# Angebot 1047\n\nKüchenfront Eiche, 2 Stück");
          await page.getByRole("button", { name: "PDF erstellen" }).first().click();
        }
        await page.getByText("Die Vorlage ist nicht verfügbar.").waitFor();
        await settled(page);
        if (shots) await page.screenshot({ path: resolve(shots, `${kind}-failed-light-${width}.png`) });
        if (kind === "document-markdown") {
          const recovery = page.getByRole("button", { name: "Dokument wählen", exact: true });
          expect(await recovery.filter({ visible: true }).count()).toBe(1);
          expect(await page.locator('[data-k2-part="Notice"]').getByRole("button", { name: "Dokument wählen" }).count()).toBe(0);
          await recovery.waitFor();
          await page.unroute("**/tools/api/**");
          await page.route("**/tools/api/documents/markdown", (route) =>
            route.fulfill({
              json: {
                filename: "angebot-1047.docx",
                format: "docx",
                markdown: "# Angebot 1047",
                inputBytes: 18_432,
                outputBytes: 14,
                truncated: false,
              },
            }),
          );
          const chooser = page.waitForEvent("filechooser");
          await recovery.click();
          await (await chooser).setFiles({
            name: "angebot-1047.docx",
            mimeType: "application/octet-stream",
            buffer: Buffer.from("fixture"),
          });
          await page.getByRole("heading", { name: "angebot-1047.docx" }).waitFor();
          await page.locator('[data-k2-part="Notice"][data-tone="bad"]').waitFor({ state: "detached" });
        } else {
          expect(await page.getByText("PDF-Erstellung fehlgeschlagen", { exact: true }).count()).toBe(1);
          expect(await page.getByRole("textbox", { name: "Markdown" }).inputValue()).toBe("# Angebot 1047\n\nKüchenfront Eiche, 2 Stück");
          expect(await page.getByRole("button", { name: "PDF erstellen" }).first().isEnabled()).toBe(true);
        }
      } finally {
        await page.close();
      }
    }
  }, 60_000);
type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  const harness = await buildHarness(new URL("./tools-v2.browser-harness.tsx", import.meta.url));
  const styles = await appHostCss(resolve(import.meta.dir, "../styles/app.css"));
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  const icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
  // the page's fonts as Cloud serves them (fonts.css: Onest), the Latin faces inlined so the page needs no more files
  const plexUrl = import.meta.resolve("@k2b/ui/fonts/onest.css");
  let fontsCss = (await Bun.file(fileURLToPath(plexUrl)).text()).replace(/@font-face\{[^}]*\}/g, (face) =>
    face.includes("url(") && !face.includes("-latin-") ? "" : face,
  );
  for (const match of new Set(fontsCss.match(/\.\/[^)"'?]+\.woff2(?:\?[^)"']*)?/g) ?? [])) {
    const file = fileURLToPath(new URL(match.replace(/\?.*$/, ""), plexUrl));
    fontsCss = fontsCss.replaceAll(match, `data:font/woff2;base64,${Buffer.from(await Bun.file(file).arrayBuffer()).toString("base64")}`);
  }
  // real photos for the photo editor (the Venue app's café templates)
  const photosDir = resolve(import.meta.dir, "../../../venue/public/templates");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      const asset = /^\/pdf-viewer-(engine|worker)(?:-[a-zA-Z0-9]+)?\.js$/.exec(url.pathname);
      if (asset)
        return new Response(
          Bun.file(resolve(import.meta.dir, `../../../../../../packages/ui/dist/browser/content/pdf-viewer-${asset[1]}.js`)),
          {
            headers: { "Content-Type": "application/javascript" },
          },
        );
      if (url.pathname === "/styles.css") return new Response(styles, { headers: { "Content-Type": "text/css" } });
      if (url.pathname === "/fonts.css") return new Response(fontsCss, { headers: { "Content-Type": "text/css" } });
      if (url.pathname === "/tabler-icons.css") return new Response(icons.css, { headers: { "Content-Type": "text/css" } });
      if (url.pathname === "/tabler-icons.woff2") return new Response(Bun.file(icons.font));
      if (url.pathname.startsWith("/photos/") && !url.pathname.includes(".."))
        return new Response(Bun.file(resolve(photosDir, url.pathname.slice("/photos/".length))));
      if (url.pathname === "/entry.js")
        return new Response(harness, { headers: { "Content-Type": "application/javascript; charset=utf-8" } });
      return new Response(
        `<!doctype html><html lang="de" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fonts.css"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/tabler-icons.css"></head><body class="k2b-ui" style="margin:0;height:100vh"><div id="app" class="k2-ui" data-k2-host-navigation style="display:flex;height:100%"></div><script src="/entry.js"></script></body></html>`,
        { headers: { "Content-Type": "text/html" } },
      );
    },
  });
  browser = await launchBrowser();
}, 90_000);

afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
});

const check = async (page: Page, name: string, width: number, errors: readonly string[]) => {
  try {
    await waitInPage(
      page,
      `${name} at ${width} px did not render its workspace`,
      () => {
        const workspace = document.querySelector('[data-k2-part="Workspace"]');
        const box = workspace?.getBoundingClientRect();
        return Boolean(workspace && box && box.width > 0 && box.height > 0 && getComputedStyle(workspace).visibility !== "hidden");
      },
      () => errors,
    );
  } catch (cause) {
    console.error(
      "Tools boot state:",
      await page.evaluate(() => ({
        address: location.href,
        ready: document.readyState,
        rootChildren: document.getElementById("app")?.childElementCount,
        workspaces: document.querySelectorAll('[data-k2-part="Workspace"]').length,
        harnessStarted: performance.getEntriesByName("harness-start").length > 0,
        fixtureStarted: Boolean(window.webhookNetwork),
        entry: performance.getEntriesByName(`${location.origin}/entry.js`).map((entry) => entry.toJSON()),
      })),
    );
    throw cause;
  }
  await settled(page);
  const loaders = await page.locator('[data-k2-part="Loading"], [aria-busy="true"]').count();
  const outline = await describeV2Page(page);
  const layout = await measureV2Layout(page);
  if (shots) {
    await page.screenshot({ path: resolve(shots, `${name}-${width}.png`) });
    const elements = await page.locator("#app *").count();
    await Bun.write(resolve(shots, `${name}-${width}.txt`), `${outline}\nelements ${elements}\n${JSON.stringify(layout.problems)}`);
  }
  // a part that runs past the window's right edge is cut there: measureV2Layout let a reading column at 1024 px pass
  const beyond = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-k2-part]")]
      // the webhook tester's endpoints scroll sideways by design
      .filter((element) => !element.closest(".wht-eps") && element.getBoundingClientRect().right > window.innerWidth + 1)
      .map((element) => `${element.dataset.k2Part} runs past the window's edge`),
  );
  return { loaders, problems: outline.includes("Problems") ? outline : null, layout: [...layout.problems, ...new Set(beyond)] };
};

// The webhook tester at its own addresses: received, sent, a request open, and its fixtures (empty, failed, huge,
// worst case). The first fixture name per page starts a fresh session, so each address names its own.
const WEBHOOKS: Record<string, string> = {
  webhooks: "/tools/webhooks?fixture=normal",
  "webhooks-send": "/tools/webhooks?mode=send&fixture=normal",
  "webhooks-open": "/tools/webhooks?fixture=normal&request=10000000-0000-4000-8000-000000000001",
  "webhooks-sent-open": "/tools/webhooks?mode=send&fixture=normal&request=20000000-0000-4000-8000-000000000002",
  "webhooks-filtered": "/tools/webhooks?fixture=normal&method=GET&q=zzz",
  "webhooks-empty": "/tools/webhooks?fixture=empty",
  "webhooks-failed": "/tools/webhooks?fixture=error",
  "webhooks-worst": "/tools/webhooks?fixture=worst&request=10000000-0000-4000-8000-000000000001",
};

for (const [name, address] of Object.entries(WEBHOOKS))
  test(`the webhook tester "${name}" holds its v2 shape at 1440, 1024 and 390 px`, async () => {
    for (const width of [1440, 1024, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        const errors = pageErrors(page);
        await webhooks(page, address);
        expect({ width, errors, ...(await check(page, name, width, errors)) }).toEqual({
          width,
          errors: [],
          loaders: 0,
          problems: null,
          layout: [],
        });
      } finally {
        await page.close();
      }
    }
  }, 60_000);

for (const width of [1440, 1024, 390])
  test(`${width}: file tools center their upload hint with just one file action`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      for (const screen of ["image", "image-converter", "document-markdown"]) {
        await page.goto(`${server.url.href}?screen=${screen}`);
        const placeholder = page.locator('[data-k2-part="Empty"]');
        await placeholder.waitFor();
        await settled(page);
        const picker = page.getByRole("button", {
          name: screen === "document-markdown" ? "Dokument wählen" : "Bilder hinzufügen",
          exact: true,
        });
        expect({ screen, count: await picker.filter({ visible: true }).count() }).toEqual({ screen, count: 1 });
        expect(await placeholder.getByRole("button").count()).toBe(0);
        const gap = await placeholder.evaluate((empty) => {
          const workspace = empty.closest('[data-k2-part="Workspace"]')!.getBoundingClientRect();
          const pane = empty.closest('[data-k2-part="Pane"]')!.getBoundingClientRect();
          // The phone keeps the space below the empty state for its floating file action.
          const space = empty.getBoundingClientRect();
          const start = empty.firstElementChild!.getBoundingClientRect();
          const end = empty.lastElementChild!.getBoundingClientRect();
          return {
            x: Math.abs(start.left + start.right - pane.left - pane.right),
            y: Math.abs(start.top + end.bottom - space.top - space.bottom),
            unused: workspace.bottom - pane.bottom,
          };
        });
        expect(Math.abs(gap.unused)).toBeLessThan(2);
        expect(gap.x).toBeLessThan(3);
        expect(gap.y).toBeLessThan(4);
        expect(await placeholder.innerText()).not.toContain("{action}");
      }
    } finally {
      await page.close();
    }
  }, 60_000);

test("the PDF editor fills the available height and leaves equal insets around its content", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    await page.goto(`${server.url.href}?screen=markdown-pdf`);
    const editor = page.getByRole("textbox", { name: "Markdown" });
    await editor.waitFor();
    await editor.fill("# Angebot");
    const preview = page.locator('[data-k2-part="Empty"]');
    expect(await preview.locator('[data-name="preview"]').count()).toBe(1);
    expect(await page.getByText("Noch kein PDF erstellt", { exact: true }).count()).toBe(0);
    for (const height of [1000, 700]) {
      await page.setViewportSize({ width: 1440, height });
      await settled(page);
      const box = await editor.evaluate((input) => {
        const pane = input.closest('[data-k2-part="Pane"]')!.getBoundingClientRect();
        const canvas = input.closest('[data-k2-part="Canvas"]')!.getBoundingClientRect();
        const content = input.getBoundingClientRect();
        return {
          unused: pane.bottom - canvas.bottom,
          insetDiff: Math.abs(content.left - pane.left - (pane.right - content.right)),
          editorHeight: content.height,
          total: pane.height,
        };
      });
      expect(Math.abs(box.unused)).toBeLessThan(2);
      expect(box.insetDiff).toBeLessThan(3);
      expect(box.editorHeight).toBeGreaterThan(box.total - 180);
      expect(await editor.inputValue()).toBe("# Angebot");
    }
    await page.getByRole("button", { name: /Vorlage/ }).click();
    await page.getByText("Kompakt", { exact: true }).click();
    expect(await page.getByText(/Kompaktes Layout für technische Notizen/).count()).toBe(0);
  } finally {
    await page.close();
  }
}, 30_000);

for (const name of SCREENS)
  test(`the Tools screen "${name}" holds its v2 shape at 1440, 1024 and 390 px`, async () => {
    for (const width of [1440, 1024, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        const errors = pageErrors(page);
        await page.goto(`${server.url.href}?screen=${name}`);
        expect({ width, errors, ...(await check(page, name, width, errors)) }).toEqual({
          width,
          errors: [],
          loaders: 0,
          problems: null,
          layout: [],
        });
      } finally {
        await page.close();
      }
    }
  }, 60_000);

// One block from the top: a tool page is one pane with its result and its options one under the other, the fields at
// the reading measure. A column of options beside a short result left the rest of the page white (review 27.11.).
const ONE_BLOCK = ["password", "uuid", "lorem", "hash", "encoding", "color", "mailto", "encryption"];
test("a tool page is one block: one pane, its fields at the reading measure", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    for (const name of ONE_BLOCK) {
      await page.goto(`${server.url.href}?screen=${name}`);
      await page.locator('[data-k2-part="Workspace"]').waitFor();
      const found = await page.evaluate(() => {
        const fields = [...document.querySelectorAll('[data-k2-part="Pane"] .k2-field')];
        // the facts of a result too: a value and its copy stay together, not 1100 px apart
        const parts = [...fields, ...document.querySelectorAll('[data-k2-part="Pane"] .k2-facts')];
        return {
          panes: document.querySelectorAll('[data-k2-part="Pane"]').length,
          fields: fields.length > 0,
          // 720 px of text between the two text edges of 20 px
          measured: parts.every((part) => part.getBoundingClientRect().width <= 760),
        };
      });
      expect({ name, ...found }).toEqual({ name, panes: 1, fields: true, measured: true });
    }
  } finally {
    await page.close();
  }
}, 60_000);

// break-ui: the realistic worst cases through the harness address (the same props the server passes), never a switch
// in the product. A long task typed into the search, a search with exactly one hit, the English catalog, and the
// longest password the generator allows with symbols. Each holds at 390 and 1440 px without sideways scrolling.
const worstCases: { name: string; query: string; act?: (page: Page) => Promise<void>; expect?: (page: Page) => Promise<void> }[] = [
  {
    name: "worst-search-long",
    query: "screen=catalog&q=" + encodeURIComponent("Rechnung als PDF mit eigenem Briefkopf und Fußzeile erstellen"),
  },
  {
    name: "worst-search-one",
    query: "screen=catalog&q=uuid",
    expect: async (page) => void (await page.getByText("1 passendes Werkzeug", { exact: true }).waitFor()),
  },
  { name: "worst-catalog-en", query: "screen=catalog&locale=en" },
  {
    name: "worst-password-64",
    query: "screen=password",
    act: async (page) => {
      // the length is a slider over 8–64: End takes it to the longest
      const length = page.getByRole("slider", { name: /Zeichen/ });
      await length.press("End");
      // the thumb is a native range field: its value, or the ARIA value where it carries one
      await page.waitForFunction(
        (thumb) => (thumb as HTMLInputElement).value === "64" || thumb?.getAttribute("aria-valuenow") === "64",
        await length.elementHandle(),
      );
      // the switch draws its own mark over its input: press its words, as a person does
      await page.getByText("Symbole", { exact: true }).click();
      await page.getByRole("switch", { name: "Symbole" }).and(page.locator(":checked")).waitFor({ state: "attached" });
    },
    // the whole password stands in its drawing: nothing cut at its edge, nothing to scroll
    expect: async (page) => {
      await page.waitForFunction(() => {
        const element = document.querySelector('[data-k2-part="Canvas"] > div');
        return element !== null && element.textContent?.length === 64 && element.scrollHeight <= element.clientHeight;
      });
    },
  },
];
for (const worst of worstCases)
  test(`break-ui: ${worst.name} holds at 390 and 1440 px`, async () => {
    for (const width of [390, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: width < 600 ? 844 : 900 } });
      try {
        const errors = pageErrors(page);
        await page.goto(`${server.url.href}?${worst.query}`);
        await page.locator('[data-k2-part="Workspace"]').waitFor();
        await worst.act?.(page);
        await worst.expect?.(page);
        const sideways = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
        expect({ width, errors, sideways, ...(await check(page, worst.name, width, errors)) }).toEqual({
          width,
          errors: [],
          sideways: false,
          loaders: 0,
          problems: null,
          layout: [],
        });
      } finally {
        await page.close();
      }
    }
  }, 60_000);

test("the catalog finds a tool by task and keeps the search in the address", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${server.url.href}?screen=catalog`);
    await page.getByRole("searchbox", { name: "Werkzeuge suchen" }).fill("sha256");
    await page
      .getByRole("link", { name: /Prüfsumme/ })
      .first()
      .waitFor();
    expect(new URL(page.url()).searchParams.get("q")).toBe("sha256");
    await page.getByRole("searchbox", { name: "Werkzeuge suchen" }).fill("zzzzzzzzzzzz");
    await page.getByRole("button", { name: "Suche zurücksetzen" }).click();
    expect(new URL(page.url()).searchParams.has("q")).toBe(false);
  } finally {
    await page.close();
  }
});

test("the search of Tools stands beside the main action at the top of the sidebar", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${server.url.href}?screen=catalog`);
    await settled(page);
    // #5191: the search is a symbol beside the main action at the top of the sidebar, not an entry of its list
    const nav = page.locator('[data-k2-part="Nav"]');
    expect(await nav.locator(".k2-nav-title").getByRole("button", { name: "Werkzeuge suchen", exact: true }).count()).toBe(1);
    expect(await nav.getByText("Werkzeuge suchen", { exact: true }).count()).toBe(0);
  } finally {
    await page.close();
  }
});

test("encoding shows its error at the field and the hash of the text", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${server.url.href}?screen=encoding`);
    await page.getByRole("radio", { name: "Dekodieren" }).check();
    await page.getByRole("textbox").first().fill("%%%");
    expect(await page.locator('[data-k2-part="Field"]').filter({ hasText: "Base64" }).last().textContent()).not.toBe("");
    await page.goto(`${server.url.href}?screen=hash`);
    await page.getByRole("textbox").first().fill("abc");
    await page.getByText("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad").waitFor();
  } finally {
    await page.close();
  }
});

// ── Documents: the main paths against an answering API ──

test("a chosen document converts to Markdown, and a refused one says why at the place", async () => {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      let refuse = false;
      await page.route("**/tools/api/documents/markdown", (route) =>
        refuse
          ? route.fulfill({ status: 422, json: { message: "Das PDF enthält keinen lesbaren Text." } })
          : route.fulfill({
              json: {
                filename: "angebot-1047.docx",
                format: "docx",
                markdown: "# Angebot 1047\n\n- Küchenfront Eiche",
                inputBytes: 18_432,
                outputBytes: 42,
                truncated: false,
              },
            }),
      );
      await page.goto(`${server.url.href}?screen=document-markdown`);
      const choose = async () => {
        const chooser = page.waitForEvent("filechooser");
        await page.getByRole("button", { name: "Dokument wählen" }).first().click();
        await (await chooser).setFiles({ name: "angebot-1047.docx", mimeType: "application/octet-stream", buffer: Buffer.from("fixture") });
      };
      await choose();
      // The tool keeps its picker in the head. Only the result names the document.
      await page.getByRole("heading", { name: "angebot-1047.docx" }).waitFor();
      expect(await page.locator('[data-k2-part="Path"]').textContent()).not.toContain("angebot-1047.docx");
      expect(await page.getByRole("button", { name: "Dokument wählen", exact: true }).count()).toBe(1);
      expect(await page.locator('[data-k2-part="StatusRow"]').count()).toBe(0);
      expect(await page.getByRole("region", { name: "Reines Markdown, extrahiert aus angebot-1047.docx" }).textContent()).toContain(
        "# Angebot 1047",
      );
      refuse = true;
      await choose();
      await page.getByText("Das PDF enthält keinen lesbaren Text.").waitFor();
      expect(await page.locator('[data-k2-part="Notice"]').textContent()).toContain("Konvertierung fehlgeschlagen");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally {
      await page.close();
    }
  }
}, 60_000);

test("a dropped photo is not sent, and the place says which documents are converted", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    let sent = 0;
    await page.route("**/tools/api/documents/markdown", (route) => {
      sent += 1;
      return route.fulfill({ status: 500, json: { message: "not expected" } });
    });
    await page.goto(`${server.url.href}?screen=document-markdown`);
    await page.getByRole("button", { name: "Dokument wählen" }).first().waitFor();
    await page.evaluate(() => {
      const files = new DataTransfer();
      files.items.add(new File(["jpeg"], "photo.jpg", { type: "image/jpeg" }));
      document.body.dispatchEvent(new DragEvent("drop", { dataTransfer: files, bubbles: true, cancelable: true }));
    });
    const notice = page.locator('[data-k2-part="Notice"]');
    await notice.getByText("photo.jpg wurde nicht umgewandelt").waitFor();
    expect(await notice.textContent()).toContain("Umgewandelt werden nur Dokumente: PDF, Word, RTF, OpenDocument");
    expect(sent).toBe(0);
  } finally {
    await page.close();
  }
}, 30_000);

for (const width of [1440, 390])
  for (const theme of ["light", "dark"])
    test(`${width} ${theme} Markdown becomes a PDF in the preview, and a change marks it stale`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await page.route("**/tools/api/markdown/pdf", (route) =>
          route.fulfill({ contentType: "application/pdf", body: Buffer.from(pdfFixture(2)) }),
        );
        await page.goto(`${server.url.href}?screen=markdown-pdf`);
        await page.evaluate((value) => {
          document.documentElement.className = value;
        }, theme);
        await page.getByRole("textbox", { name: "Markdown" }).fill("# Angebot 1047\n\nKüchenfront Eiche, 2 Stück");
        await page.getByRole("button", { name: "PDF erstellen" }).first().click();
        await page.getByText("PDF erstellt").waitFor();
        await checkSmallViewer(page, page.locator("body"), page.getByRole("button", { name: "Große Vorschau öffnen" }));
        await page.locator(".k2-lightbox-fit button").click({ trial: true });
        if (shots) await page.screenshot({ path: resolve(shots, `tools-${theme}-${width}.png`) });
        expect(await page.getByRole("button", { name: "Laden" }).isEnabled()).toBe(true);
        await page.getByRole("textbox", { name: "Markdown" }).fill("# Angebot 1048");
        await page.getByText("Erstelle das PDF erneut, damit es deine letzten Änderungen enthält.").waitFor();
      } finally {
        await page.close();
      }
    }, 30_000);

for (const width of [1440, 390])
  test(`${width}: PDF rendering exposes busy and cancel, preserves the submitted input and downloads its result`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, acceptDownloads: true });
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sent = () => {};
    const requested = new Promise<void>((resolve) => {
      sent = resolve;
    });
    const payloads: unknown[] = [];
    await page.route("**/tools/api/markdown/pdf", async (route) => {
      payloads.push(route.request().postDataJSON());
      sent();
      await gate;
      if (!page.isClosed()) await route.fulfill({ contentType: "application/pdf", body: Buffer.from(pdfFixture(2)) });
    });
    try {
      await page.goto(`${server.url.href}?screen=markdown-pdf`);
      await page.getByRole("textbox", { name: "Markdown" }).fill("# Angebot 1047");
      await page.getByRole("textbox", { name: "Dateiname" }).fill("Angebot.pdf");
      await page.getByRole("button", { name: "PDF erstellen" }).first().click();
      await requested;
      await page.getByText("PDF wird erstellt…").waitFor();
      await page.getByRole("button", { name: "Abbrechen", exact: true }).waitFor();
      expect(await page.getByRole("button", { name: "PDF erstellen" }).first().isDisabled()).toBe(true);
      if (shots) await page.screenshot({ path: resolve(shots, `markdown-pdf-busy-light-${width}.png`) });
      await page.getByRole("textbox", { name: "Markdown" }).fill("# Angebot 1048");
      release();
      await page.getByText("Erstelle das PDF erneut, damit es deine letzten Änderungen enthält.").waitFor();
      expect(payloads).toEqual([{ markdown: "# Angebot 1047", templateId: "document", filename: "Angebot.pdf" }]);
      const downloaded = page.waitForEvent("download");
      await page.getByRole("button", { name: "Laden", exact: true }).click();
      expect((await downloaded).suggestedFilename()).toBe("Angebot.pdf");
      // A refused next render keeps the draft. Its error takes the place of the PDF before, which nobody can save as the current one.
      await page.unroute("**/tools/api/markdown/pdf");
      await page.route("**/tools/api/markdown/pdf", (route) =>
        route.fulfill({ status: 422, json: { message: "Die Vorlage ist nicht verfügbar." } }),
      );
      await page.getByRole("button", { name: "PDF erstellen" }).first().click();
      await page.getByText("Die Vorlage ist nicht verfügbar.").waitFor();
      expect(await page.getByRole("textbox", { name: "Markdown" }).inputValue()).toBe("# Angebot 1048");
      const viewer = page.locator("dialog.k2-lightbox[data-inline]");
      await viewer.getByRole("button", { name: "Erneut versuchen" }).waitFor();
      expect(await viewer.locator("[data-pdf-page]").count()).toBe(0);
      expect(await page.getByRole("button", { name: "Laden", exact: true }).isDisabled()).toBe(true);
      expect(await page.getByText("Erstelle das PDF erneut, damit es deine letzten Änderungen enthält.").count()).toBe(0);
      if (shots) await page.screenshot({ path: resolve(shots, `markdown-pdf-failure-light-${width}.png`) });
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

test("a PDF that is created again keeps page, place and scale, in the preview and in its large view", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", acceptDownloads: true });
  const small = "dialog.k2-lightbox[data-inline]";
  const large = "dialog.k2-lightbox[open]";
  let made = 0;
  let answer = Promise.withResolvers<void>();
  answer.resolve();
  await page.route("**/tools/api/markdown/pdf", async (route) => {
    const state = ++made;
    await answer.promise;
    if (!page.isClosed()) await route.fulfill({ contentType: "application/pdf", body: statePdf(state, 6) });
  });
  const create = async (viewer: string, state: number) => {
    answer = Promise.withResolvers();
    await page.getByRole("textbox", { name: "Markdown" }).fill(`# Angebot 1047, Fassung ${state}`);
    await watchPages(page, viewer);
    await page.getByRole("button", { name: "PDF erstellen" }).first().click();
    await page.getByText("PDF wird erstellt…").waitFor();
  };
  const kept = async (viewer: string, state: number, number: number) => {
    answer.resolve();
    await stateShows(page, viewer, state);
    const seen = await watchedPages(page);
    expect({ bare: seen.bare, mixed: seen.mixed }).toEqual({ bare: [], mixed: [] });
    expect(seen.places).toEqual([expect.objectContaining({ page: number, jump: String(number) })]);
  };
  try {
    await page.goto(`${server.url.href}?screen=markdown-pdf`);
    await page.getByRole("textbox", { name: "Markdown" }).fill("# Angebot 1047, Fassung 1");
    await page.getByRole("button", { name: "PDF erstellen" }).first().click();
    await stateShows(page, small, 1);
    await readInside(page, small, 3);
    await create(small, 2);
    await kept(small, 2, 3);
    // the large view opens while the next PDF is on its way, and stays open as it arrives
    await create(small, 3);
    await page.getByRole("button", { name: "Große Vorschau öffnen" }).click();
    await stateShows(page, large, 2);
    await readInside(page, large, 5);
    await watchPages(page, large);
    await kept(large, 3, 5);
    const downloaded = page.waitForEvent("download");
    await page.locator(large).getByRole("button", { name: "Herunterladen", exact: true }).click();
    const parts: Uint8Array[] = [];
    for await (const part of await (await downloaded).createReadStream()) parts.push(part);
    expect(Buffer.concat(parts).includes("V03")).toBe(true);
  } finally {
    answer.resolve();
    await page.close();
  }
}, 60_000);

test("both previews show that a newer PDF is made, that it failed, and make it again", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const small = "dialog.k2-lightbox[data-inline]";
  const large = "dialog.k2-lightbox[open]";
  const sent: string[] = [];
  let arrived = Promise.withResolvers<void>();
  let answer = Promise.withResolvers<"made" | "failed">();
  await page.route("**/tools/api/markdown/pdf", async (route) => {
    const state = sent.push(route.request().postDataJSON().markdown);
    arrived.resolve();
    const end = await answer.promise;
    answer = Promise.withResolvers();
    if (page.isClosed()) return;
    // a cancelled request has nobody to answer
    await (end === "made"
      ? route.fulfill({ contentType: "application/pdf", body: statePdf(state, 6) })
      : route.fulfill({ status: 500, json: { message: "Der Server ist nicht erreichbar." } })
    ).catch(() => undefined);
  });
  const create = async (markdown: string) => {
    arrived = Promise.withResolvers();
    await page.getByRole("textbox", { name: "Markdown" }).fill(markdown);
    await page.getByRole("button", { name: "PDF erstellen" }).first().click();
    await arrived.promise;
  };
  const retry = (viewer: string) => page.locator(viewer).getByRole("button", { name: "Erneut versuchen" });
  const download = page.getByRole("button", { name: "Laden", exact: true });
  try {
    await page.goto(`${server.url.href}?screen=markdown-pdf`);
    await create("# Fassung 1");
    answer.resolve("made");
    await stateShows(page, small, 1);
    await readInside(page, small, 3);
    await create("# Fassung 2");
    await page.getByRole("button", { name: "Große Vorschau öffnen" }).click();
    await stateShows(page, large, 1);
    await readInside(page, large, 4);
    // the line shows while the server works, over the pages of the PDF before
    for (const viewer of [small, large]) await page.locator(`${viewer} .k2-lightbox-newer`).waitFor();
    if (shots) await page.screenshot({ path: resolve(shots, "markdown-pdf-newer-light-1440.png") });
    answer.resolve("failed");
    for (const viewer of [small, large]) {
      await retry(viewer).waitFor();
      expect(await page.locator(`${viewer} [data-pdf-page]`).count()).toBe(0);
      expect(await page.locator(`${viewer} .k2-lightbox-newer`).count()).toBe(0);
    }
    expect(await page.locator(large).getByRole("button", { name: "Herunterladen", exact: true }).count()).toBe(0);
    expect(await page.locator(large).getByRole("button", { name: "Drucken", exact: true }).isDisabled()).toBe(true);
    if (shots) await page.screenshot({ path: resolve(shots, "markdown-pdf-newer-failed-light-1440.png") });
    // one press makes one PDF, for both previews, at the place from before the failure
    await retry(large).click();
    await retry(small).waitFor({ state: "detached" });
    answer.resolve("made");
    await stateShows(page, large, 3);
    await stateShows(page, small, 3);
    expect(sent).toEqual(["# Fassung 1", "# Fassung 2", "# Fassung 2"]);
    expect(await page.locator(`${large} .k2-lightbox-jump`).inputValue()).toBe("4");
    expect(await page.locator(`${small} .k2-lightbox-jump`).inputValue()).toBe("3");
    await page.keyboard.press("Escape");
    // a cancelled one leaves the PDF before as the current one, also after a failure
    for (const failure of [false, true]) {
      if (failure) {
        await create("# Fassung 4");
        answer.resolve("failed");
        await retry(small).waitFor();
      }
      await create("# Fassung 5");
      await page.getByRole("button", { name: "Abbrechen", exact: true }).click();
      await stateShows(page, small, 3);
      expect(await page.locator(`${small} .k2-lightbox-newer`).count()).toBe(0);
      expect(await page.locator(`${small} .k2-lightbox-jump`).inputValue()).toBe("3");
      expect(await download.isEnabled()).toBe(true);
      // the request of the cancelled one ends without an answer that counts
      answer.resolve("made");
      await settled(page);
      await stateShows(page, small, 3);
    }
  } finally {
    answer.resolve("failed");
    await page.close();
  }
}, 120_000);

for (const width of [1440, 390])
  test(`the large preview gives the focus back to its button after making the PDF failed, at ${width} px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const small = "dialog.k2-lightbox[data-inline]";
    const large = "dialog.k2-lightbox[open]";
    const answers = [Promise.withResolvers<"made" | "failed">(), Promise.withResolvers<"made" | "failed">()];
    let sent = 0;
    await page.route("**/tools/api/markdown/pdf", async (route) => {
      const state = ++sent;
      const end = await (answers[state - 1]?.promise ?? "made");
      if (page.isClosed()) return;
      await (end === "made"
        ? route.fulfill({ contentType: "application/pdf", body: statePdf(state, 3) })
        : route.fulfill({ status: 500, json: { message: "Der Server ist nicht erreichbar." } })
      ).catch(() => undefined);
    });
    const expand = page.getByRole("button", { name: "Große Vorschau öffnen" });
    const retry = (viewer: string) => page.locator(viewer).getByRole("button", { name: "Erneut versuchen" });
    const focused = () => expand.evaluate((button) => button === document.activeElement);
    const close = async () => {
      await page.keyboard.press("Escape");
      await page.locator(large).waitFor({ state: "detached" });
    };
    try {
      await page.goto(`${server.url.href}?screen=markdown-pdf`);
      const text = page.getByRole("textbox", { name: "Markdown" });
      const create = page.getByRole("button", { name: "PDF erstellen" }).first();
      await text.fill("# Fassung 1");
      await create.click();
      answers[0]!.resolve("made");
      await stateShows(page, small, 1);
      await text.fill("# Fassung 2");
      await create.click();
      await expand.focus();
      await page.keyboard.press("Enter");
      await stateShows(page, large, 1);
      answers[1]!.resolve("failed");
      await retry(large).waitFor();
      await close();
      expect(await focused()).toBe(true);
      // there is no page to enlarge: the button says so, and a press makes nothing
      expect(await expand.getAttribute("aria-disabled")).toBe("true");
      await page.keyboard.press("Enter");
      await settled(page);
      expect({ sent, open: await page.locator(large).count() }).toEqual({ sent: 2, open: 0 });
      if (shots) await page.screenshot({ path: resolve(shots, `markdown-pdf-failed-closed-light-${width}.png`) });
      await retry(small).click();
      await stateShows(page, small, 3);
      expect(await expand.getAttribute("aria-disabled")).toBeNull();
    } finally {
      for (const answer of answers) answer.resolve("failed");
      await page.close();
    }
  }, 120_000);

test("a cancelled document conversion unlocks the picker and its late answer never replaces the next result", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let attempts = 0;
  await page.route("**/tools/api/documents/markdown", async (route) => {
    const first = ++attempts === 1;
    if (first) await gate;
    if (!page.isClosed())
      await route
        .fulfill({
          json: {
            filename: first ? "first.pdf" : "second.pdf",
            format: "pdf",
            markdown: first ? "Old" : "# Current",
            inputBytes: 10,
            outputBytes: 9,
            truncated: false,
          },
        })
        .catch(() => undefined);
  });
  const drop = (name: string) =>
    page.evaluate((filename) => {
      const files = new DataTransfer();
      files.items.add(new File(["pdf"], filename, { type: "application/pdf" }));
      document.body.dispatchEvent(new DragEvent("drop", { dataTransfer: files, bubbles: true, cancelable: true }));
    }, name);
  try {
    await page.goto(`${server.url.href}?screen=document-markdown`);
    await page.getByRole("button", { name: "Dokument wählen" }).first().waitFor();
    await drop("first.pdf");
    await page.locator('[data-k2-part="Empty"]').getByText("first.pdf wird konvertiert…").waitFor();
    expect(await page.locator("[role=status][aria-live=polite]").count()).toBe(1);
    expect(await page.getByRole("button", { name: "Dokument wählen" }).first().isDisabled()).toBe(true);
    if (shots) await page.screenshot({ path: resolve(shots, "document-markdown-busy-light-1440.png") });
    await page.getByRole("button", { name: "Abbrechen", exact: true }).click();
    await drop("second.pdf");
    await page.getByRole("heading", { name: "second.pdf" }).waitFor();
    release();
    const downloaded = page.waitForEvent("download");
    await page.getByRole("button", { name: ".md laden", exact: true }).click();
    expect((await downloaded).suggestedFilename()).toBe("second.md");
    expect(await page.getByRole("heading", { name: "first.pdf" }).count()).toBe(0);
  } finally {
    release();
    await page.close();
  }
}, 60_000);

// The ported document screen (u2-tools-mockup v1) is drawn in a Canvas, which the layout rules do not measure; axe
// checks what a person with assistive technology meets there: the file's head, both columns and the reading text.
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", resolve(import.meta.dir, "../../../../../../packages/ui")), "utf8");
test("the ported Document to Markdown screen passes axe at 1440 and 390 px", async () => {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await page.goto(`${server.url.href}?screen=document-result`);
      await page.locator(".dm-head h1").waitFor();
      await page.addScriptTag({ content: axeSource });
      const violations = await page.evaluate(async () => {
        const axe = (
          window as unknown as { axe: { run: (context: unknown, options: unknown) => Promise<{ violations: { id: string }[] }> } }
        ).axe;
        const result = await axe.run({ include: [[".dm"]] }, { resultTypes: ["violations"] });
        return result.violations.map((violation) => violation.id);
      });
      expect({ width, violations }).toEqual({ width, violations: [] });
    } finally {
      await page.close();
    }
  }
}, 30_000);

// The deeds of the rebuilt tools, end to end in the browser (review round 1).
const tool = async (screen: string, width = 1440) => {
  const page = await browser.newPage({ viewport: { width, height: width < 600 ? 844 : 900 }, acceptDownloads: true });
  await page.goto(`${server.url.href}?screen=${screen}`);
  await page.locator('[data-k2-part="Workspace"]').waitFor();
  return page;
};
const factValue = (page: Page, label: string) =>
  page.locator('[data-k2-part="Facts"]').getByText(label, { exact: true }).locator("xpath=following-sibling::*[1]").first();

test("UUID settings before the result keep the count within reach", async () => {
  const page = await tool("uuid", 390);
  try {
    const slider = page.getByRole("slider");
    await slider.press("End");
    await page.waitForFunction(() => document.querySelectorAll('[data-k2-part="Facts"] button').length === 100);
    await settled(page);
    const where = await page.evaluate(() => {
      const field = document.querySelector('[data-k2-part="Field"]')!.getBoundingClientRect();
      const list = document.querySelector('[data-k2-part="Facts"]')!.getBoundingClientRect();
      return field.bottom <= list.top && field.bottom <= innerHeight;
    });
    expect(where).toBe(true);
  } finally {
    await page.close();
  }
}, 30_000);

test("a weak PIN has a red meter and the result shows no duplicate length", async () => {
  const page = await tool("password");
  try {
    await page.getByText("PIN", { exact: true }).click();
    await page.getByRole("slider").press("Home");
    const strength = page.getByRole("progressbar");
    await page.waitForFunction(() => /^\d{4}$/.test(document.querySelector('[data-k2-part="Canvas"]')?.textContent?.trim() ?? ""));
    expect(await strength.getAttribute("aria-label")).toContain("schwach");
    expect(await strength.getAttribute("data-status")).toBe("bad");
    expect(await page.getByText("4 Ziffern", { exact: true }).count()).toBe(0);
    expect(await page.locator('[data-k2-part="Chip"]').count()).toBe(0);
  } finally {
    await page.close();
  }
}, 30_000);

test("the key tool keeps its actions on the start edge and gives them room", async () => {
  for (const width of [1440, 390]) {
    const page = await tool("encryption", width);
    try {
      const positions = async () => {
        await settled(page);
        return page.getByRole("button", { name: "Entschlüsseln", exact: true }).evaluate((button) => {
          const area = button.closest('[data-k2-part="Section"]')!;
          const input = area.querySelector(".k2-input")!.getBoundingClientRect();
          const previous = button.closest(".k2-field")!.previousElementSibling!;
          const box = button.getBoundingClientRect();
          return { offset: box.left - input.left, gap: box.top - previous.getBoundingClientRect().bottom };
        });
      };
      const sym = await positions();
      expect(Math.abs(sym.offset)).toBeLessThanOrEqual(1);
      expect(sym.gap).toBeGreaterThanOrEqual(8);
      await page.getByText("Asymmetrisch", { exact: true }).click();
      await settled(page);
      const pair = await page.getByRole("button", { name: "Schlüssel generieren" }).evaluate((button) => {
        const area = button.closest('[data-k2-part="Section"]')!;
        const field = area.querySelector(".k2-input")!.getBoundingClientRect();
        const label = area.querySelector(".k2-field-label")!.getBoundingClientRect();
        const box = button.getBoundingClientRect();
        return {
          offset: box.left - field.left,
          gap: label.top - box.bottom,
        };
      });
      expect(Math.abs(pair.offset)).toBeLessThanOrEqual(1);
      expect(pair.gap).toBeGreaterThanOrEqual(8);
      const asym = await positions();
      expect(Math.abs(asym.offset)).toBeLessThanOrEqual(1);
      expect(asym.gap).toBeGreaterThanOrEqual(8);
    } finally {
      await page.close();
    }
  }
}, 45_000);

test("a Git blob ID uses UTF-8 bytes and the input is named only once", async () => {
  const page = await tool("hash", 390);
  try {
    const field = page.getByRole("textbox", { name: "Eingabe", exact: true });
    await field.fill("Frühling 🌱\n");
    expect(await page.getByText("Eingabe", { exact: true }).count()).toBe(1);
    await page.getByText("acf9bc17aa6d703de03c355cc2513c1b6ecb9c29", { exact: true }).waitFor();
    expect(await page.getByText("SHA-512", { exact: true }).count()).toBe(1);
    await field.fill("abc");
    await page.getByText("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad").waitFor();
    expect(await page.getByText("acf9bc17aa6d703de03c355cc2513c1b6ecb9c29", { exact: true }).count()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  } finally {
    await page.close();
  }
}, 30_000);

test("a failed checksum can be retried without changing the text or copying a stale result", async () => {
  const page = await tool("hash");
  try {
    const field = page.getByRole("textbox", { name: "Eingabe", exact: true });
    await field.fill("abc");
    const previous = page.getByText("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    await previous.waitFor();
    await page.evaluate(() => {
      Object.defineProperty(crypto.subtle, "digest", {
        configurable: true,
        value() {
          Reflect.deleteProperty(crypto.subtle, "digest");
          return Promise.reject(new Error("Cannot read the selected format."));
        },
      });
    });
    await field.fill("Frühling 🌱");
    const failure = page.getByRole("alert").filter({ hasText: "Die Prüfsummen konnten nicht berechnet werden." });
    await failure.waitFor();
    expect(await previous.count()).toBe(0);
    expect(await field.inputValue()).toBe("Frühling 🌱");
    await failure.getByRole("button", { name: "Erneut versuchen" }).click();
    await page.getByText("a811ff73f68a795f2e50e75f447c5119b1275357", { exact: true }).waitFor();
    expect(await failure.count()).toBe(0);
    await field.clear();
    await page.getByText("a811ff73f68a795f2e50e75f447c5119b1275357", { exact: true }).waitFor({ state: "detached" });
    expect(await page.locator('[data-k2-part="Facts"]').getByRole("button").count()).toBe(0);
  } finally {
    await page.close();
  }
}, 30_000);

test("encrypting and decrypting with the same key gives the text back", async () => {
  const page = await tool("encryption");
  try {
    await page.getByRole("textbox", { name: "Inhalt" }).fill("Zugang Werkstatt: 4711");
    await page.getByLabel("Schlüssel / Passwort").fill("korrekt Pferd Batterie");
    await page.getByRole("button", { name: "Verschlüsseln", exact: true }).click();
    const output = factValue(page, "Ausgabe");
    await page.waitForFunction(() => document.querySelector('[data-k2-part="Facts"]')?.textContent?.includes("–") === false);
    const sealed = (await output.textContent())?.trim() ?? "";
    expect(sealed.length).toBeGreaterThan(20);
    expect(sealed).not.toContain("Zugang");
    await page.getByRole("textbox", { name: "Inhalt" }).fill(sealed);
    await page.getByRole("button", { name: "Entschlüsseln", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-k2-part="Facts"]')?.textContent?.includes("Zugang Werkstatt: 4711"));
  } finally {
    await page.close();
  }
}, 60_000);

test("the password modes give their kind: words joined by dashes, a PIN of digits", async () => {
  const page = await tool("password");
  try {
    const drawn = () => page.locator('[data-k2-part="Canvas"]').first().innerText();
    await page.getByText("Merkbar", { exact: true }).click();
    await page.waitForFunction(() =>
      /^[A-Za-z]+(-[A-Za-z]+){3}$/.test(document.querySelector('[data-k2-part="Canvas"]')?.textContent?.trim() ?? ""),
    );
    await page.getByText("PIN", { exact: true }).click();
    await page.waitForFunction(() => /^\d{6}$/.test(document.querySelector('[data-k2-part="Canvas"]')?.textContent?.trim() ?? ""));
    expect((await drawn()).trim()).toMatch(/^\d{6}$/);
  } finally {
    await page.close();
  }
}, 60_000);

test("a 20-sign password stays on one line on a phone", async () => {
  const page = await tool("password", 390);
  try {
    await page.waitForFunction(() => (document.querySelector('[data-k2-part="Canvas"] span')?.textContent?.length ?? 0) === 20);
    // the signs stand on one line: their tops are all the same
    const tops = await page
      .locator('[data-k2-part="Canvas"] > div > span')
      .first()
      .evaluate((span) => [...new Set([...span.children].map((sign) => Math.round(sign.getBoundingClientRect().top)))]);
    expect(tops).toHaveLength(1);
    // the drawing sets exactly the v2 mono family (a shorthand that fails falls back to the inherited family)
    const family = await page
      .locator('[data-k2-part="Canvas"] > div > span')
      .first()
      .evaluate((span) => ({
        used: getComputedStyle(span).fontFamily,
        token: getComputedStyle(span).getPropertyValue("--k2-font-mono").trim(),
      }));
    // WebKit writes a computed family without quotes
    expect(family.used.replaceAll('"', "")).toBe(family.token.replaceAll('"', ""));
  } finally {
    await page.close();
  }
}, 60_000);

test("a colour typed as HEX turns up as RGB and HSL", async () => {
  const page = await tool("color");
  try {
    const hex = page.getByLabel("HEX");
    await hex.fill("#ff0000");
    expect(await page.getByLabel("RGB").inputValue()).toBe("255, 0, 0");
    expect(await page.getByLabel("HSL").inputValue()).toBe("0, 100%, 50%");
  } finally {
    await page.close();
  }
}, 60_000);

test("the mail link carries recipient, copies and subject", async () => {
  const page = await tool("mailto");
  try {
    await page.getByRole("textbox", { name: "An", exact: true }).fill("ada@example.org");
    // the field's name carries its "optional" too; "begins with CC" leaves BCC out
    const cc = page
      .getByRole("textbox", { name: /^CC/ })
      .or(page.getByRole("combobox", { name: /^CC/ }))
      .first();
    await cc.fill("jo@example.org");
    await cc.press("Enter");
    await page.getByRole("textbox", { name: /^Betreff/ }).fill("Angebot 2026");
    await page.waitForFunction(() => document.querySelector('[data-k2-part="Facts"]')?.textContent?.includes("mailto:ada%40example.org"));
    const link = (await factValue(page, "Mailto-Link").textContent()) ?? "";
    // the recipient is percent-encoded, as in v1 (encodeURIComponent)
    expect(link).toContain("mailto:ada%40example.org?");
    expect(link).toContain("cc=jo%40example.org");
    expect(link).toContain("subject=Angebot%202026");
  } finally {
    await page.close();
  }
}, 60_000);

test("a QR code downloads as SVG, and an event with an unreadable start says so and makes none", async () => {
  const page = await tool("qr");
  try {
    await page.getByLabel("Link oder Text").fill("https://example.org/kontakt");
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "SVG herunterladen" }).first().click();
    expect((await download).suggestedFilename()).toMatch(/\.svg$/);
    await page.getByRole("combobox", { name: "Inhaltstyp" }).click();
    await page.getByRole("option", { name: "Kalendertermin" }).click();
    await page.getByLabel("Termintitel").fill("Wartung");
    await page.getByLabel(/^Beginn/).fill("morgen früh");
    await page.getByText("Datum und Uhrzeit, z. B. 15.06.2026 14:30").first().waitFor();
    expect(await page.getByRole("button", { name: "SVG herunterladen" }).first().isDisabled()).toBe(true);
    await page.getByLabel(/^Beginn/).fill("15.06.2026 14:30");
    await page.waitForFunction(() => !document.body.textContent?.includes("Datum und Uhrzeit, z. B."));
    expect(await page.getByRole("button", { name: "SVG herunterladen" }).first().isDisabled()).toBe(false);
  } finally {
    await page.close();
  }
}, 60_000);

test("six presses on the length leave the history as it was, and Neu keeps the password it leaves", async () => {
  const page = await tool("password");
  try {
    await page.waitForFunction(() => (document.querySelector('[data-k2-part="Canvas"] span')?.textContent?.length ?? 0) === 20);
    const length = page.getByRole("slider", { name: /Zeichen/ });
    for (let press = 0; press < 6; press++) await length.press("ArrowRight");
    await page.waitForFunction(() => (document.querySelector('[data-k2-part="Canvas"] span')?.textContent?.length ?? 0) === 26);
    expect(await page.getByRole("region", { name: "Zuvor erzeugt" }).count()).toBe(0);
    const left = (await page.locator('[data-k2-part="Canvas"] > div > span').first().textContent()) ?? "";
    await page.getByRole("button", { name: "Passwort neu generieren" }).click();
    const history = page.getByRole("region", { name: "Zuvor erzeugt" });
    await history.waitFor();
    expect(await history.locator('[data-k2-part="Facts"]').textContent()).toContain(left);
  } finally {
    await page.close();
  }
}, 60_000);

test("a Wi-Fi password stands masked in the QR content", async () => {
  const page = await tool("qr");
  try {
    await page.getByRole("combobox", { name: "Inhaltstyp" }).click();
    await page.getByRole("option", { name: "WLAN-Netzwerk" }).click();
    await page.getByRole("textbox", { name: /^Netzwerkname/ }).fill("Werkstatt");
    await page
      .getByLabel(/^Passwort/)
      .first()
      .fill("geheim-4711");
    await page.waitForFunction(() => document.querySelector('[data-k2-part="Facts"]')?.textContent?.includes("Werkstatt"));
    const shown = (await page.locator('[data-k2-part="Facts"]').first().textContent()) ?? "";
    expect(shown).toContain("••••••••");
    expect(shown).not.toContain("geheim-4711");
  } finally {
    await page.close();
  }
}, 60_000);

test("an event whose end lies before its start says so and makes no code", async () => {
  const page = await tool("qr");
  try {
    await page.getByRole("combobox", { name: "Inhaltstyp" }).click();
    await page.getByRole("option", { name: "Kalendertermin" }).click();
    await page.getByLabel("Termintitel").fill("Wartung");
    await page.getByLabel(/^Beginn/).fill("15.06.2026 14:30");
    await page.getByLabel(/^Ende/).fill("15.06.2026 10:00");
    await page.getByText("Das Ende liegt vor dem Beginn").first().waitFor();
    expect(await page.getByRole("button", { name: "SVG herunterladen" }).first().isDisabled()).toBe(true);
  } finally {
    await page.close();
  }
}, 60_000);

test("the event's start opens a calendar with its time", async () => {
  const page = await tool("qr");
  try {
    await page.getByRole("combobox", { name: "Inhaltstyp" }).click();
    await page.getByRole("option", { name: "Kalendertermin" }).click();
    await page.getByRole("button", { name: "Im Kalender wählen" }).first().click();
    await page.getByRole("grid").first().waitFor();
    // the time of the moment is part of the picker (hour and minute as spinbuttons)
    expect(await page.getByRole("spinbutton").count()).toBeGreaterThanOrEqual(2);
  } finally {
    await page.close();
  }
}, 60_000);

// ── Webhook tester: the main paths on the invented fixture ──

const watched = new WeakSet<Page>();
const webhooks = (page: Page, address: string) => {
  // below the test's own limit, so a step that hangs names itself in the log
  page.setDefaultTimeout(10_000);
  // a page whose bundle did not load or run stays empty after its load event: the log says why
  if (!watched.has(page)) {
    watched.add(page);
    const errors = pageErrors(page);
    page.on("requestfailed", (request) => console.error(`request failed: ${request.url()} ${request.failure()?.errorText}`));
    page.on("console", (message) => {
      if (message.type() === "error") console.error(`browser console: ${message.text()}`);
    });
    page.on("close", () => {
      if (errors.length > 0) console.error(`page errors: ${errors.join(" | ")}`);
    });
  }
  return page.goto(new URL(address, server.url).href);
};
// the head of the requests: their count and the statement of what matters now
const status = (page: Page) => page.locator('[data-slot="statement"]').first().textContent();
// the open request: its pane beside the list, named by what the request is about
const openRequest = (page: Page) => page.locator('[data-k2-part="Pane"][data-detail] .wht-dfacts');
const FIRST_REQUEST = "10000000-0000-4000-8000-000000000001";

for (const width of [1440, 390])
  test(`${width}: a finger gets 44 × 44 px on the choice between a request's fields and its raw text`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true });
    try {
      await webhooks(page, `/tools/webhooks?fixture=normal&request=${FIRST_REQUEST}`);
      await openRequest(page).waitFor();
      await settled(page);
      const choice = page.getByRole("radiogroup", { name: "Anzeigen als" });
      expect(await missedByFinger(choice.getByRole("radio"))).toEqual([]);
      if (shots) await page.screenshot({ path: resolve(shots, `webhooks-touch-${width}.png`) });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);

test("a request opens beside the list in place, stays in the address through back and reload, and closes", async () => {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      const errors = pageErrors(page);
      await webhooks(page, "/tools/webhooks?fixture=normal");
      await page.locator(`a[href*="request=${FIRST_REQUEST}"]:visible`).first().click();
      await openRequest(page).waitFor();
      expect(new URL(page.url()).searchParams.get("request")).toBe(FIRST_REQUEST);
      expect(
        await page.locator('[data-k2-part="Pane"][data-detail]').getByText("payment_intent.succeeded", { exact: true }).count(),
      ).toBeGreaterThan(0);
      // a reload shows the same request: the address holds it
      await page.reload();
      await openRequest(page).waitFor();
      if (width > 768) await page.getByRole("link", { name: "Schließen" }).click();
      else await page.getByRole("link", { name: "Anfragen" }).click();
      await openRequest(page).waitFor({ state: "detached" });
      expect(new URL(page.url()).searchParams.has("request")).toBe(false);
      await page.goBack();
      await openRequest(page).waitFor();
      expect(new URL(page.url()).searchParams.get("request")).toBe(FIRST_REQUEST);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }
}, 60_000);

test("a filter from the address and the search narrow the requests, and an empty result offers the reset", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await webhooks(page, "/tools/webhooks?fixture=normal&method=GET");
    expect(await status(page)).toContain("Letzte Anfrage heute, 10:17");
    const entries = await page.evaluate(() => history.length);
    expect(await status(page)).toContain("3 Anfragen");
    expect(await page.locator(".wht-stmt").allTextContents()).toEqual(["MethodeistGET"]);
    const search = page.getByRole("searchbox", { name: "Anfragen durchsuchen" });
    await search.fill("deploy");
    await search.press("Enter");
    await page.getByText("Keine Anfrage passt zu diesen Filtern.").waitFor();
    expect(new URL(page.url()).searchParams.get("q")).toBe("deploy");
    expect(new URL(page.url()).searchParams.get("method")).toBe("GET");
    await page.getByRole("link", { name: "Filter zurücksetzen" }).click();
    await page.waitForURL((url) => !url.searchParams.has("q") && !url.searchParams.has("method"));
    await page.waitForFunction(() => document.querySelector('[data-slot="statement"]')?.textContent?.includes("24 Anfragen"));
    // a press on an endpoint shows its requests, in the address
    await page.getByRole("link", { name: "Shopify Bestellungen" }).first().click();
    await page.waitForURL((url) => url.searchParams.get("endpoint") === "00000000-0000-4000-8000-000000000002");
    const shows = (text: string) =>
      page.waitForFunction((words) => document.querySelector('[data-slot="statement"]')?.textContent?.includes(words), text);
    await shows("7 Anfragen");
    // Adding or clearing a filter updates this entry, just like pressing an endpoint or resetting the search.
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "POST" }).click();
    await page.waitForURL((url) => url.searchParams.get("method") === "POST");
    await shows("4 Anfragen");
    await page.getByRole("link", { name: "Filter Endpunkt entfernen" }).click();
    await page.waitForURL((url) => !url.searchParams.has("endpoint") && url.searchParams.get("method") === "POST");
    await shows("12 Anfragen");
    await page.getByRole("link", { name: "Filter Methode entfernen" }).click();
    await shows("24 Anfragen");
    expect(await page.evaluate(() => history.length)).toBe(entries);
    expect(await search.inputValue()).toBe("");
  } finally {
    await page.close();
  }
}, 30_000);

test("back and forward close and reopen the request with its search and endpoint intact", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const shows = (count: string) =>
    page.waitForFunction((text) => document.querySelector('[data-slot="statement"]')?.textContent?.includes(text), count);
  try {
    await webhooks(page, "/tools/webhooks?fixture=normal");
    await shows("24 Anfragen");
    const search = page.getByRole("searchbox", { name: "Anfragen durchsuchen" });
    await search.fill("1047");
    await search.press("Enter");
    await page.waitForURL((url) => url.searchParams.get("q") === "1047");
    await page.getByRole("link", { name: "Shopify Bestellungen" }).first().click();
    await page.waitForURL((url) => url.searchParams.get("endpoint") === "00000000-0000-4000-8000-000000000002");
    await shows("7 Anfragen");
    const filtered = page.url();
    await page.locator('a[href*="request="]:visible').first().click();
    await openRequest(page).waitFor();
    const detail = page.url();
    expect(new URL(detail).searchParams.has("request")).toBe(true);
    await page.goBack();
    await page.waitForURL(filtered);
    await openRequest(page).waitFor({ state: "detached" });
    await shows("7 Anfragen");
    expect(await search.inputValue()).toBe("1047");
    await page.goForward();
    await page.waitForURL(detail);
    await openRequest(page).waitFor();
    expect(await search.inputValue()).toBe("1047");
    await shows("7 Anfragen");
  } finally {
    await page.close();
  }
}, 30_000);

for (const width of [1440, 390]) {
  test(`${width}: webhook setup explains only the next step for the current view`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await webhooks(page, "/tools/webhooks?fixture=empty");
      const action = page.getByRole("button", { name: "Neuer Endpunkt", exact: true });
      await action.first().waitFor();
      expect(await action.count()).toBe(1);
      expect(await page.getByText("Noch kein Endpunkt.", { exact: false }).count()).toBe(1);
      expect(await page.getByText("Noch keine Anfrage", { exact: false }).count()).toBe(0);
      expect(await page.locator(".wht-eps").count()).toBe(0);
      await action.click();
      const create = page.getByRole("dialog", { name: "Neuer Endpunkt" });
      await create.getByRole("textbox", { name: "Name" }).fill("Eingang Shop");
      await create.getByRole("button", { name: "Erstellen" }).click();
      await page.getByText("Eingang Shop", { exact: true }).waitFor();
      expect(await page.getByText("Noch kein Endpunkt.", { exact: false }).count()).toBe(0);
      await page.getByText("Noch keine Anfrage eingegangen.", { exact: false }).waitFor();
      await page.getByRole("button", { name: "Adresse kopieren", exact: true }).waitFor();
      await webhooks(page, "/tools/webhooks?mode=send&fixture=empty");
      await page.getByRole("button", { name: "Anfrage senden", exact: true }).waitFor();
      expect(await page.getByText("Noch nichts gesendet", { exact: false }).count()).toBe(1);
      expect(await page.locator(".wht-eps").count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 45_000);

  test(`${width}: a webhook result keeps its request and response apart and opens a draft without sending`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await webhooks(page, "/tools/webhooks?mode=send&fixture=normal&request=20000000-0000-4000-8000-000000000002");
      await openRequest(page).waitFor();
      const detail = page.locator("[data-k2-part=Pane][data-detail]");
      for (const name of ["Anfrageinhalt", "Anfrage-Header", "Antwortinhalt", "Antwort-Header"])
        expect(await detail.getByRole("heading", { name: new RegExp("^" + name) }).count()).toBe(1);
      const address = page.url();
      await detail.getByRole("button", { name: "Anfrage anpassen" }).click();
      const dialog = page.getByRole("dialog", { name: "Anfrage senden" });
      await dialog.waitFor();
      expect(await dialog.getByRole("textbox", { name: "Ziel-URL" }).inputValue()).toBe("https://api.example.test/v2/orders/A-1047/paid");
      expect(await dialog.getByRole("textbox", { name: "Inhalt" }).inputValue()).toContain("order.paid");
      expect(await dialog.getByRole("textbox", { name: "Header" }).inputValue()).toBe("");
      await dialog.getByRole("button", { name: "Abbrechen" }).click();
      await dialog.waitFor({ state: "hidden" });
      expect(page.url()).toBe(address);
      expect(await page.evaluate(() => window.webhookNetwork.sends)).toBe(0);
      await webhooks(page, "/tools/webhooks?fixture=normal&request=" + FIRST_REQUEST);
      await openRequest(page).waitFor();
      await detail.getByRole("button", { name: "Endpunkt-Adresse kopieren" }).waitFor();
      expect(await detail.getByRole("button", { name: "Anfrage anpassen" }).count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 45_000);
}

test("a reply outside the webhook filter opens and Back restores the filter", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await webhooks(page, "/tools/webhooks?mode=send&method=GET&fixture=normal");
    const start = page.url();
    await page.getByRole("button", { name: "Anfrage senden", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Anfrage senden" });
    const target = "https://hooks.example.test/post";
    await dialog.getByRole("textbox", { name: "Ziel-URL" }).fill(target);
    await dialog.getByRole("button", { name: "Senden", exact: true }).click();
    await page.waitForURL((url) => url.searchParams.has("request"));
    expect(new URL(page.url()).searchParams.get("method")).toBeNull();
    await openRequest(page).waitFor();
    await page.getByText(target, { exact: true }).first().waitFor();
    await page.goBack();
    await page.waitForURL(start);
    await page.getByRole("link", { name: "Filter Methode entfernen" }).waitFor();
    expect(await page.evaluate(() => window.webhookNetwork.sends)).toBe(1);
  } finally {
    await page.close();
  }
}, 30_000);

test("canceling a webhook revision preserves a separate draft and never reuses stored headers", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await webhooks(page, "/tools/webhooks?mode=send&fixture=normal");
    const primary = page.getByRole("button", { name: "Anfrage senden", exact: true });
    const dialog = page.getByRole("dialog", { name: "Anfrage senden" });
    const url = dialog.getByRole("textbox", { name: "Ziel-URL" });
    const headers = dialog.getByRole("textbox", { name: "Header" });
    const cancel = dialog.getByRole("button", { name: "Abbrechen" });
    await primary.click();
    await url.fill("https://hooks.example.test/mine");
    await headers.fill('{"x-example":"mine"}');
    await cancel.click();
    await page.locator('a[href*="request=20000000-0000-4000-8000-000000000002"]:visible').first().click();
    await page.getByRole("button", { name: "Anfrage anpassen" }).click();
    expect(await headers.inputValue()).toBe("");
    await url.fill("https://hooks.example.test/edited");
    await cancel.click();
    await primary.click();
    expect(await headers.inputValue()).toBe('{"x-example":"mine"}');
    expect(await url.inputValue()).toBe("https://hooks.example.test/mine");
    expect(await page.evaluate(() => window.webhookNetwork.sends)).toBe(0);
  } finally {
    await page.close();
  }
}, 30_000);

test("an endpoint is created in a dialog and deleted after a question", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await webhooks(page, "/tools/webhooks?fixture=normal");
    await page.getByRole("button", { name: "Neuer Endpunkt", exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: "Neuer Endpunkt" });
    await dialog.getByRole("button", { name: "Erstellen" }).click();
    await dialog.getByText("Gib einen Namen ein.").waitFor();
    await dialog.getByRole("textbox", { name: "Name" }).fill("Mollie Test");
    await dialog.getByRole("button", { name: "Erstellen" }).click();
    await page.locator('[data-k2-part="Toast"]').getByText("Endpunkt erstellt", { exact: true }).waitFor();
    await page.getByText("Mollie Test", { exact: true }).waitFor();
    expect(await page.getByText("…/receive/wh_new1", { exact: true }).count()).toBe(1);

    await page.getByRole("button", { name: "Aktionen für Paperless Eingang" }).click();
    await page.getByRole("menuitem", { name: "Endpunkt Paperless Eingang löschen" }).click();
    const question = page.getByRole("alertdialog", { name: "Paperless Eingang löschen?" });
    await question.getByRole("button", { name: "Löschen" }).click();
    await page.locator('[data-k2-part="Toast"]').getByText("Endpunkt gelöscht", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Aktionen für Paperless Eingang" }).waitFor({ state: "detached" });
  } finally {
    await page.close();
  }
}, 30_000);

test("a request is sent from its dialog, the form names what is wrong, and the answer opens beside the list", async () => {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await webhooks(page, "/tools/webhooks?mode=send&fixture=normal");
      expect(await status(page)).toContain("3 von 6 Antworten mit Fehler");
      await page.getByRole("button", { name: "Anfrage senden" }).first().click();
      const dialog = page.getByRole("dialog", { name: "Anfrage senden" });
      await dialog.getByRole("button", { name: "Senden" }).click();
      await dialog.getByText("Gib die Adresse ein, die aufgerufen wird.").waitFor();
      await dialog.getByRole("textbox", { name: "Ziel-URL" }).fill("https://hooks.example.test/neu?x=1");
      await dialog.getByRole("textbox", { name: "Header" }).fill("{");
      await dialog.getByRole("button", { name: "Senden" }).click();
      await dialog.getByText("Header müssen ein JSON-Objekt sein.").waitFor();
      await dialog.getByRole("textbox", { name: "Header" }).fill('{ "x-test": "1" }');
      await dialog.getByRole("button", { name: "Senden" }).click();
      await page.locator('[data-k2-part="Toast"]').getByText("Anfrage gesendet", { exact: true }).waitFor();
      await openRequest(page).waitFor();
      expect(new URL(page.url()).searchParams.get("mode")).toBe("send");
      expect(new URL(page.url()).searchParams.get("request")).toMatch(/^40000000-/);
      expect(await page.getByText("https://hooks.example.test/neu?x=1", { exact: true }).count()).toBeGreaterThan(0);
    } finally {
      await page.close();
    }
  }
}, 60_000);

test("a list that cannot be read says so in place and offers to try again", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await webhooks(page, "/tools/webhooks?fixture=error");
    // both reads failed: one statement, one way to try again; no offer to create a first endpoint
    await page.getByText("Endpunkte und Anfragen konnten nicht geladen werden.", { exact: false }).waitFor();
    expect(await page.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(1);
    // the server's read failed: the page reads nothing by itself
    await settled(page);
    expect(await page.evaluate(() => window.webhookNetwork.reads)).toBe(0);
    expect(await page.getByText("Noch kein Endpunkt.", { exact: false }).count()).toBe(0);
    await page.getByRole("button", { name: "Erneut versuchen" }).click();
    await page.waitForFunction(() => window.webhookNetwork.reads === 2);
    await page.getByText("Endpunkte und Anfragen konnten nicht geladen werden.", { exact: false }).waitFor();
    // the next try that works shows the list
    await page.evaluate(() => {
      window.webhookNetwork.failReads = false;
    });
    await page.getByRole("button", { name: "Erneut versuchen" }).click();
    await page.getByText("Endpunkte und Anfragen konnten nicht geladen werden.", { exact: false }).waitFor({ state: "detached" });
    await page.locator(`a[href*="request=${FIRST_REQUEST}"]:visible`).first().waitFor();
  } finally {
    await page.close();
  }
}, 30_000);

// Read rules (k2b-ui references/data.md): another address shows placeholders where its rows will stand, a failed
// refresh keeps the rows, and after a failed server read nothing is read until the person asks.
for (const width of [1440, 390])
  test(`${width}: a filter holds the place of its rows, and a failed refresh keeps them with one way to try again`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      for (const mode of ["receive", "send"]) {
        await webhooks(page, `/tools/webhooks?${mode === "send" ? "mode=send&" : ""}fixture=normal`);
        const list = page.locator(".wht-t");
        await list.waitFor();
        await settled(page);
        const before = await list.boundingBox();
        const columns = () => page.locator(".wht-t th").evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().left));
        const stood = await columns();
        await page.evaluate(() => window.webhookNetwork.hold());
        await page.getByRole("button", { name: "Aktualisieren" }).click();
        await page.getByRole("status").filter({ hasText: "Wird geladen" }).first().waitFor({ state: "attached" });
        await settled(page);
        const during = await list.boundingBox();
        expect({ mode, rows: await page.locator(".wht-t tr[data-loading]").count() }).not.toEqual({ mode, rows: 0 });
        // the placeholders hold the rows' place: nothing below them moves
        expect({ mode, y: during?.y }).toEqual({ mode, y: before?.y });
        expect({ mode, height: during?.height }).toEqual({ mode, height: before?.height });
        if (width > 768) expect({ mode, columns: await columns() }).toEqual({ mode, columns: stood });
        await page.evaluate(() => window.webhookNetwork.release());
        await page.locator(".wht-t tr[data-loading]").first().waitFor({ state: "detached" });

        // a refresh that fails keeps the rows and says so once, above them
        await page.evaluate(() => {
          window.webhookNetwork.failReads = true;
        });
        await page.getByRole("button", { name: "Aktualisieren" }).click();
        await page.getByText("Liste nicht aktualisiert", { exact: true }).waitFor();
        expect(await page.getByText("konnten nicht geladen werden", { exact: false }).count()).toBe(0);
        expect(await page.locator(`a[href*="request="]:visible`).count()).toBeGreaterThan(0);
        await page.evaluate(() => {
          window.webhookNetwork.failReads = false;
        });
        await page.getByRole("button", { name: "Erneut versuchen" }).click();
        await page.getByText("Liste nicht aktualisiert", { exact: true }).waitFor({ state: "detached" });
      }

      // another search in place: placeholders, never the empty state of a search that has not been read yet
      if (width > 768) {
        await webhooks(page, "/tools/webhooks?fixture=normal");
        await page.evaluate(() => window.webhookNetwork.hold());
        const search = page.getByRole("searchbox", { name: "Anfragen durchsuchen" });
        await search.fill("shopify");
        await search.press("Enter");
        await page.locator(".wht-t tr[data-loading]").first().waitFor({ state: "attached" });
        expect(await page.locator("html[data-nav-pending]").count()).toBe(1);
        expect(await page.getByText("Keine Anfrage passt zu diesen Filtern.").count()).toBe(0);
        expect(await status(page)).not.toContain("Noch keine Anfrage");
        await page.evaluate(() => window.webhookNetwork.release());
        await page.locator(".wht-t tr[data-loading]").first().waitFor({ state: "detached" });
        await page.locator("html[data-nav-pending]").waitFor({ state: "detached" });
      }
    } finally {
      await page.close();
    }
  }, 60_000);

test("after a failed server read a change the person made is read back, and an open request offers the next try", async () => {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      // a created endpoint appears without a press on "Erneut versuchen"
      await webhooks(page, "/tools/webhooks?fixture=error");
      await page.evaluate(() => {
        window.webhookNetwork.failReads = false;
      });
      await page.getByRole("button", { name: "Neuer Endpunkt", exact: true }).first().click();
      const dialog = page.getByRole("dialog", { name: "Neuer Endpunkt" });
      await dialog.getByRole("textbox", { name: "Name" }).fill("Mollie Test");
      await dialog.getByRole("button", { name: "Erstellen" }).click();
      await page.getByText("Mollie Test", { exact: true }).first().waitFor();

      // a sent request opens its answer
      await webhooks(page, "/tools/webhooks?mode=send&fixture=error");
      await page.evaluate(() => {
        window.webhookNetwork.failReads = false;
      });
      await page.getByRole("button", { name: "Anfrage senden" }).first().click();
      const form = page.getByRole("dialog", { name: "Anfrage senden" });
      await form.getByRole("textbox", { name: "Ziel-URL" }).fill("https://hooks.example.test/neu");
      await form.getByRole("button", { name: "Senden" }).click();
      await openRequest(page).waitFor();

      // an open request whose list could not be read never counts as gone
      await webhooks(page, `/tools/webhooks?fixture=error&request=${FIRST_REQUEST}`);
      const detail = page.locator('[data-k2-part="Pane"][data-detail]');
      const retries = page.getByRole("button", { name: "Erneut versuchen" });
      await page.getByText("konnten nicht geladen werden", { exact: false }).waitFor();
      // a refresh of a list that was never read holds its button until the read ends
      await page.evaluate(() => window.webhookNetwork.hold());
      await page.getByRole("button", { name: "Aktualisieren" }).click();
      await page.waitForFunction(() => window.webhookNetwork.reads === 2);
      await page.locator('button[aria-busy="true"]').first().waitFor({ state: "attached" });
      await page.evaluate(() => window.webhookNetwork.release());
      await page.waitForFunction(() => window.webhookNetwork.answered === 2);
      await page.evaluate(() => {
        window.webhookNetwork.reads = 0;
        window.webhookNetwork.answered = 0;
      });
      await page.getByText("konnten nicht geladen werden", { exact: false }).waitFor();
      // one statement with one way to try again, and nothing beside it
      expect({ width, retries: await retries.count(), details: await detail.count() }).toEqual({ width, retries: 1, details: 0 });
      expect(await page.getByText("steht nicht mehr in der Liste", { exact: false }).count()).toBe(0);
      // the requests are back, only the endpoints are not: the open request says so once, also on the phone
      await page.evaluate(() => {
        window.webhookNetwork.failReads = false;
        window.webhookNetwork.failEndpoints = true;
      });
      await retries.click();
      await openRequest(page).waitFor();
      // both reads have their answer, so the press on the next try is not one too early
      await page.waitForFunction(() => window.webhookNetwork.answered === 2);
      await detail.getByText("Die Endpunkte konnten nicht geladen werden.", { exact: false }).waitFor();
      expect({ width, retries: await retries.count() }).toEqual({ width, retries: 1 });
      await page.evaluate(() => {
        window.webhookNetwork.failEndpoints = false;
        window.webhookNetwork.hold();
      });
      await detail.getByRole("button", { name: "Erneut versuchen" }).click();
      await page.waitForFunction(() => window.webhookNetwork.reads === 3);
      // A retry in the detail keeps the strip closed in the list, including its placeholders.
      expect(await page.locator(".wht-eps").count()).toBe(0);
      await page.evaluate(() => window.webhookNetwork.release());
      await detail.getByText("Die Endpunkte konnten nicht geladen werden.", { exact: false }).waitFor({ state: "detached" });
    } finally {
      await page.close();
    }
  }
}, 60_000);

test("an endpoint in the address stays through a failed server read, and one that is gone falls out once the endpoints are known", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const shows = (text: string) =>
    page.waitForFunction((words) => document.querySelector('[data-slot="statement"]')?.textContent?.includes(words), text);
  const retry = async () => {
    await page.evaluate(() => {
      window.webhookNetwork.failReads = false;
    });
    await page.getByRole("button", { name: "Erneut versuchen" }).click();
  };
  try {
    await webhooks(page, "/tools/webhooks?fixture=error&endpoint=00000000-0000-4000-8000-000000000002");
    await retry();
    await shows("7 Anfragen");
    expect(await page.locator(".wht-stmt").allTextContents()).toEqual(["EndpunktistShopify Bestellungen"]);
    expect(new URL(page.url()).searchParams.get("endpoint")).toBe("00000000-0000-4000-8000-000000000002");

    await webhooks(page, "/tools/webhooks?fixture=error&endpoint=99999999-9999-4999-8999-999999999999");
    await retry();
    await shows("24 Anfragen");
    expect(await page.locator(".wht-stmt").count()).toBe(0);
    expect(new URL(page.url()).searchParams.has("endpoint")).toBe(false);
  } finally {
    await page.close();
  }
}, 30_000);

test("deleting endpoints by keyboard moves the focus to the next one, at the end to the way to create one", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const focused = () => page.evaluate(() => document.activeElement?.textContent?.trim());
  try {
    await webhooks(page, "/tools/webhooks?fixture=normal");
    for (const [name, next] of [
      ["Shopify Bestellungen", "GitHub Deploy"],
      ["GitHub Deploy", "Paperless Eingang"],
      // the last one hands the focus to the one before it
      ["Paperless Eingang", "Stripe Zahlungen"],
      ["Stripe Zahlungen", "Neuer Endpunkt"],
    ] as const) {
      const actions = page.getByRole("button", { name: `Aktionen für ${name}` });
      await actions.focus();
      await page.keyboard.press("Enter");
      const entry = page.getByRole("menuitem", { name: `Endpunkt ${name} löschen` });
      await entry.waitFor();
      await entry.focus();
      await page.keyboard.press("Enter");
      const question = page.getByRole("alertdialog", { name: `${name} löschen?` });
      await question.getByRole("button", { name: "Löschen" }).focus();
      await page.keyboard.press("Enter");
      await actions.waitFor({ state: "detached" });
      await page
        .waitForFunction((text) => document.activeElement?.textContent?.trim() === text, next, { timeout: 3_000 })
        .catch(() => undefined);
      expect({ name, focused: await focused() }).toEqual({ name, focused: next });
    }
  } finally {
    await page.close();
  }
}, 30_000);

test("an endpoint that is gone leaves the address on the first load and on back", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const shows = (text: string) =>
    page.waitForFunction((words) => document.querySelector('[data-slot="statement"]')?.textContent?.includes(words), text);
  const named = (id: string | null) => page.waitForURL((url) => url.searchParams.get("endpoint") === id);
  const paperless = "00000000-0000-4000-8000-000000000004";
  try {
    // the other parameters stay
    await webhooks(page, "/tools/webhooks?fixture=normal&endpoint=99999999-9999-4999-8999-999999999999&method=POST");
    await shows("12 Anfragen");
    await named(null);
    expect(new URL(page.url()).searchParams.get("method")).toBe("POST");

    await webhooks(page, "/tools/webhooks?fixture=normal");
    await page.getByRole("link", { name: "Shopify Bestellungen" }).first().click();
    await named("00000000-0000-4000-8000-000000000002");
    await shows("7 Anfragen");
    await page.locator('a[href*="request="]:visible').first().click();
    await openRequest(page).waitFor();
    const request = new URL(page.url()).searchParams.get("request");
    // The endpoint list is visible only with the request closed. Closing it adds an entry.
    await page.getByRole("link", { name: "Schließen" }).click();
    await openRequest(page).waitFor({ state: "detached" });
    await page.getByRole("link", { name: "Paperless Eingang" }).first().click();
    await named(paperless);
    await page.getByRole("button", { name: "Aktionen für Shopify Bestellungen" }).click();
    await page.getByRole("menuitem", { name: "Endpunkt Shopify Bestellungen löschen" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
    await page.getByRole("button", { name: "Aktionen für Shopify Bestellungen" }).waitFor({ state: "detached" });
    await page.goBack();
    await shows("24 Anfragen");
    await named(null);
    await openRequest(page).waitFor();
    expect(new URL(page.url()).searchParams.get("request")).toBe(request);
    expect(await page.locator(".wht-stmt").count()).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);

test("a deletion by keyboard finds the endpoint before it when the next one went elsewhere meanwhile", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await webhooks(page, "/tools/webhooks?fixture=normal");
    const actions = page.getByRole("button", { name: "Aktionen für GitHub Deploy" });
    await actions.focus();
    await page.keyboard.press("Enter");
    const entry = page.getByRole("menuitem", { name: "Endpunkt GitHub Deploy löschen" });
    await entry.waitFor();
    await entry.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).focus();
    // another tab deletes the next one
    await page.evaluate(() =>
      fetch("/tools/api/webhooks/endpoints/00000000-0000-4000-8000-000000000004", { method: "DELETE" }).then(() => undefined),
    );
    await page.keyboard.press("Enter");
    await actions.waitFor({ state: "detached" });
    await page
      .waitForFunction(() => document.activeElement?.textContent?.trim() === "Shopify Bestellungen", null, { timeout: 3_000 })
      .catch(() => undefined);
    expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Shopify Bestellungen");
  } finally {
    await page.close();
  }
}, 30_000);

test("the time of a request of an earlier year stands whole in its column", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await webhooks(page, "/tools/webhooks?fixture=worst");
    await page.locator(".wht-t tbody tr").first().waitFor();
    await settled(page);
    const times = await page
      .locator(".wht-t .wht-time")
      .evaluateAll((cells) => cells.map((cell) => ({ text: cell.textContent, cut: cell.scrollWidth > cell.clientWidth })));
    expect(times.some((time) => /\d{4}/.test(time.text ?? ""))).toBe(true);
    expect(times.filter((time) => time.cut)).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

// The service returns the newest WEBHOOK_LOG_LIMIT (100) requests of a view, so the longest list holds 100 rows: the
// huge fixture stores 1,000 and the list says it shows the newest 100. Only the rows in and near the view are in the
// page: WebKit spent about 5 ms of script, style and layout on each of the 100 rows, about 1 s in all (#4942).
for (const width of [1440, 390])
  test(`${width}: the longest request list draws only the rows in view, says it is full, reaches its last request and never scrolls the page sideways`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      const errors = pageErrors(page);
      await webhooks(page, "/tools/webhooks?fixture=huge");
      const table = page.locator(".wht-t");
      const drawn = table.locator("tbody tr:not(.k2-virtual-gap)");
      await drawn.first().waitFor();
      await settled(page);
      expect(await status(page)).toContain("neuesten 100 Anfragen");
      // the head's row and every request, also those not in the page
      expect(await table.getAttribute("aria-rowcount")).toBe("101");
      // the list's scroller holds whole rows and part of one, with four rows on either side (the engine's overscan)
      const limit = await page.evaluate(() => {
        const scroller = [...document.querySelectorAll<HTMLElement>(".wht-scroll, .wht-in")].find((element) =>
          /^(auto|scroll)$/.test(getComputedStyle(element).overflowY),
        )!;
        const row = document.querySelector(".wht-t tbody tr:not(.k2-virtual-gap)")!.getBoundingClientRect().height;
        return Math.ceil(scroller.clientHeight / row) + 1 + 2 * 4;
      });
      expect(limit).toBeLessThan(100);
      expect(await drawn.count()).toBeLessThanOrEqual(limit);
      // at the end of the list its last request, at its place in the table, with no more rows in the page
      await page.evaluate(() => {
        for (const element of document.querySelectorAll<HTMLElement>(".wht-scroll, .wht-in")) element.scrollTop = element.scrollHeight;
      });
      await settled(page);
      await page.locator('.wht-t tbody tr[data-virtual-index="99"]').waitFor();
      expect(await page.locator('.wht-t tbody tr[data-virtual-index="99"]').getAttribute("aria-rowindex")).toBe("101");
      expect(await drawn.count()).toBeLessThanOrEqual(limit);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

for (const width of [1440, 1024, 390]) {
  test(`${width}: every crop grip lands on its frame corner at each aspect ratio`, async () => {
    const page = await tool("image-one", width);
    try {
      await page.getByRole("button", { name: "Zuschneiden", exact: true }).click();
      page.setDefaultTimeout(4500);
      const bounds = page.locator("[data-crop-frame]");
      await bounds.waitFor();
      for (const ratio of ["Frei", "1:1", "16:9"]) {
        if (ratio !== "Frei") {
          await page.getByRole("button", { name: ratio === "1:1" ? /^Frei$/ : /^1:1$/ }).click();
          await page.getByRole("menuitemradio", { name: ratio, exact: true }).click();
        }
        await bounds.scrollIntoViewIfNeeded();
        await settled(page);
        const offsets = await bounds.evaluate((frame) => {
          const area = frame.getBoundingClientRect();
          return [...frame.querySelectorAll<HTMLElement>("[data-crop-handle]")].map((grip) => {
            const corner = grip.dataset.cropHandle!;
            const square = grip.firstElementChild!.getBoundingClientRect();
            const mx = square.left + square.width / 2,
              my = square.top + square.height / 2;
            return {
              corner,
              dx: Math.abs(mx - (corner.includes("w") ? area.left : area.right)),
              dy: Math.abs(my - (corner.includes("n") ? area.top : area.bottom)),
              hit: grip.contains(document.elementFromPoint(mx, my)),
            };
          });
        });
        expect(offsets.map((o) => o.corner)).toEqual(["nw", "ne", "sw", "se"]);
        expect(offsets.filter((o) => o.dx > 0.6 || o.dy > 0.6 || !o.hit)).toEqual([]);
      }
    } finally {
      await page.close();
    }
  }, 30_000);
}
test("the photo editor resets rotation as well as color and double-click resets only one adjustment", async () => {
  const page = await tool("image-one");
  try {
    const rotation = page.locator('[data-k2-part="Slider"][aria-label="Drehen"]').getByRole("slider");
    const brightness = page.locator('[data-k2-part="Slider"][aria-label="Helligkeit"]').getByRole("slider");
    const contrast = page.locator('[data-k2-part="Slider"][aria-label="Kontrast"]').getByRole("slider");
    await rotation.press("End");
    await brightness.press("End");
    const value = (slider: typeof rotation) =>
      slider.evaluate((input) => (input instanceof HTMLInputElement ? Number(input.value) : Number(input.getAttribute("aria-valuenow"))));
    expect(await value(rotation)).toBe(180);
    await page.getByRole("button", { name: "Zurücksetzen", exact: true }).click();
    expect(await value(rotation)).toBe(0);
    expect(await value(brightness)).toBe(0);
    await contrast.press("End");
    await brightness.press("End");
    const place = brightness.locator('xpath=ancestor-or-self::*[@data-k2-part="Slider"][1]');
    await place.dblclick();
    expect(await value(brightness)).toBe(0);
    expect(await value(contrast)).toBe(100);
  } finally {
    await page.close();
  }
}, 30_000);

for (const width of [1440, 390]) {
  test(`${width}: editing a photo label keeps its layer and its font through undo, redo and erase`, async () => {
    const page = await tool("image-one", width);
    try {
      page.setDefaultTimeout(6000);
      const errors = pageErrors(page);
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      await button("Markieren").click();
      await button("Text").click();
      const plane = page.locator('canvas[aria-label="Zeichenfläche für Markierungen"]');
      await plane.scrollIntoViewIfNeeded();
      await settled(page);
      const canvas = await plane.boundingBox();
      if (!canvas) throw new Error("Missing markup canvas");
      const at = { x: Math.round(canvas.width * 0.25), y: Math.round(canvas.height * 0.26) };
      await plane.click({ position: at });
      const add = page.getByRole("dialog", { name: "Text hinzufügen" });
      await add.getByRole("textbox", { name: "Text" }).fill("Tisch Nummer vier");
      await add.getByRole("radio", { name: "Monospace" }).check();
      await add.getByRole("button", { name: "Hinzufügen" }).click();
      await page.locator('[data-k2-part="Dialog"]').waitFor({ state: "detached" });
      const layers = page.getByRole("list", { name: "Ebenen" });
      await layers.getByText("Tisch Nummer vier", { exact: true }).waitFor();
      const edit = page.getByRole("dialog", { name: "Text bearbeiten" });
      const inside = { x: at.x + 8, y: at.y + 4 };
      await plane.dblclick({ position: inside });
      expect(await edit.getByRole("textbox", { name: "Text" }).inputValue()).toBe("Tisch Nummer vier");
      expect(await edit.getByRole("radio", { name: "Monospace" }).isChecked()).toBe(true);
      await edit.getByRole("textbox", { name: "Text" }).fill("Neuer Name");
      await edit.getByRole("radio", { name: "Serifen", exact: true }).check();
      await edit.getByRole("button", { name: "Übernehmen" }).click();
      // The phone sheet stops exposing its role before the closing backdrop has left.
      await page.locator('[data-k2-part="Dialog"]').waitFor({ state: "detached" });
      await layers.getByText("Neuer Name", { exact: true }).waitFor();
      expect(await layers.getByRole("listitem").filter({ visible: true }).count()).toBe(1);
      await button("Markierung rückgängig machen").click();
      await settled(page);
      await layers.scrollIntoViewIfNeeded();
      await layers.getByText("Tisch Nummer vier", { exact: true }).waitFor();
      await button("Markierung wiederholen").click();
      await layers.scrollIntoViewIfNeeded();
      await layers.getByRole("button", { name: /Text bearbeiten/ }).click();
      expect(await edit.getByRole("radio", { name: "Serifen", exact: true }).isChecked()).toBe(true);
      await edit.getByRole("textbox", { name: "Text" }).fill("Nicht speichern");
      await edit.getByRole("button", { name: "Abbrechen" }).click();
      // The phone sheet stops exposing its role before the closing backdrop has left.
      await page.locator('[data-k2-part="Dialog"]').waitFor({ state: "detached" });
      await layers.getByText("Neuer Name", { exact: true }).waitFor();
      await button("Radierer").click();
      await plane.click({ position: inside });
      await layers.waitFor({ state: "detached" });
      await button("Markierung rückgängig machen").click();
      await settled(page);
      await layers.scrollIntoViewIfNeeded();
      await layers.getByText("Neuer Name", { exact: true }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 45_000);
}

test("crop, layer fill, selection and a rotated PNG agree with the markup preview", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  try {
    page.setDefaultTimeout(7500);
    // A photo of its own, drawn here: the 1:1 crop of 520 × 344 is a whole square of 276 pixels.
    const photo = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 520;
      canvas.height = 344;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#808080";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/png").split(",")[1]!;
    });
    await page.route("**/photos/cafe-espresso.jpg", (route) =>
      route.fulfill({ contentType: "image/png", body: Buffer.from(photo, "base64") }),
    );
    await page.goto(`${server.url.href}?screen=image-one`);
    await page.locator('[data-k2-part="Workspace"]').waitFor();
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.locator('[data-k2-part="Slider"][aria-label="Drehen"]').getByRole("slider").press("End");
    await button("Zuschneiden").click();
    await button("Frei").click();
    await page.getByRole("menuitemradio", { name: "1:1" }).click();
    await button("Anwenden").click();
    await page.locator("[data-crop-frame]").waitFor({ state: "detached" });
    await button("Markieren").click();
    const plane = page.locator('canvas[aria-label="Zeichenfläche für Markierungen"]');
    await button("Form").click();
    const colors = page.locator('[data-k2-part="ColorInput"]');
    await colors.nth(1).locator('[aria-label="Grün"]').click();
    await settled(page);
    const box = await plane.boundingBox();
    if (!box) throw new Error("Missing markup canvas");
    const drag = async (x: number, y: number, dx: number, dy: number) => {
      await page.mouse.move(box.x + box.width * x, box.y + box.height * y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * (x + dx), box.y + box.height * (y + dy), { steps: 6 });
      await page.mouse.up();
    };
    await drag(0.08, 0.1, 0.26, 0.25);
    await page.getByRole("radio", { name: "Kreis", exact: true }).check();
    await colors.nth(1).locator('[aria-label="Blau"]').click();
    await drag(0.72, 0.6, 0.13, 0);
    const layers = page.getByRole("list", { name: "Ebenen" });
    await layers.getByRole("button", { name: /Rechteck/ }).click();
    await button("Ausgewählte Markierung löschen").click();
    await layers.getByText("Rechteck", { exact: true }).waitFor({ state: "detached" });
    await button("Markierung rückgängig machen").click();
    await layers.getByText("Rechteck", { exact: true }).waitFor();
    const expected = [
      [34, 197, 94, 255],
      [59, 130, 246, 255],
    ];
    expect(
      await plane.evaluate((overlay) => {
        const canvas = overlay.previousElementSibling;
        if (!(canvas instanceof HTMLCanvasElement)) throw new Error("No preview");
        const ctx = canvas.getContext("2d")!;
        const pixel = (x: number, y: number) => [...ctx.getImageData(x * canvas.width, y * canvas.height, 1, 1).data];
        return [pixel(0.2, 0.2), pixel(0.72, 0.6)];
      }),
    ).toEqual(expected);
    await button("Exportieren").click();
    const dialog = page.getByRole("dialog", { name: "Bild exportieren" });
    await dialog.getByRole("radio", { name: "PNG" }).check();
    await dialog.getByRole("spinbutton", { name: /Maximale Breite/ }).fill("200");
    const ready = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Exportieren" }).click();
    const download = await ready;
    expect(download.suggestedFilename()).toMatch(/\.png$/);
    const parts: Uint8Array[] = [];
    for await (const part of await download.createReadStream()) parts.push(part);
    const image = await page.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const pixel = (x: number, y: number) => [...ctx.getImageData(x * canvas.width, y * canvas.height, 1, 1).data];
      return { width: canvas.width, height: canvas.height, pixels: [pixel(0.8, 0.8), pixel(0.28, 0.4)] };
    }, "data:image/png;base64," + Buffer.concat(parts).toString("base64"));
    expect(image).toEqual({ width: 200, height: 200, pixels: expected });
  } finally {
    await page.close();
  }
}, 45_000);

for (const width of [1440, 390]) {
  test(`${width}: the photo editor keeps a custom fill beside the presets and can return to no fill`, async () => {
    const page = await tool("image-one", width);
    try {
      page.setDefaultTimeout(6000);
      const errors = pageErrors(page);
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      await button("Markieren").click();
      await button("Form").click();
      const colors = page.locator('[data-k2-part="ColorInput"]');
      for (const row of [colors.nth(0), colors.nth(1)]) {
        const custom = row.getByRole("button", { name: "Eigene Farbe" });
        await custom.waitFor();
        await row.scrollIntoViewIfNeeded();
        await settled(page);
        expect(
          await row.evaluate((node) => {
            const rect = node.getBoundingClientRect();
            const boxes = [...node.querySelectorAll('[role=option],button[aria-label="Eigene Farbe"]')].map((e) =>
              e.getBoundingClientRect(),
            );
            return (
              boxes.length >= 7 &&
              boxes.every(
                (b) =>
                  b.left >= rect.left - 0.5 &&
                  b.right <= rect.right + 0.5 &&
                  Math.abs((b.top + b.bottom - rect.top - rect.bottom) / 2) <= 1,
              )
            );
          }),
        ).toBe(true);
      }
      const fill = colors.nth(1);
      const none = fill.getByRole("option", { name: "Keine Farbe" });
      expect(await none.getAttribute("aria-selected")).toBe("true");
      await fill.getByRole("button", { name: "Eigene Farbe" }).click();
      const code = page.getByRole("textbox", { name: "Farbcode" });
      await code.fill("#18724b");
      await code.press("Enter");
      await page.keyboard.press("Escape");
      await code.waitFor({ state: "hidden" });
      expect(await none.getAttribute("aria-selected")).toBe("false");
      await none.click();
      expect(await none.getAttribute("aria-selected")).toBe("true");
      await page.getByRole("radio", { name: "Pfeil", exact: true }).check();
      await fill.waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);
}

test("the photo editor draws in source pixels and erases several layers in a single undo step", async () => {
  const page = await tool("image-one");
  try {
    page.setDefaultTimeout(6000);
    const errors = pageErrors(page);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Markieren").click();
    const plane = page.locator('canvas[aria-label="Zeichenfläche für Markierungen"]');
    const size = page.locator('[data-k2-part="Slider"]').filter({ has: page.getByRole("slider", { name: /Größe/ }) });
    const control = size.getByRole("slider");
    const number = () =>
      control.evaluate((input) => (input instanceof HTMLInputElement ? Number(input.value) : Number(input.getAttribute("aria-valuenow"))));
    // This fixture is 520 × 347. A pen starts at 0.8% of its short edge, rounded to the source pixel.
    expect(await number()).toBe(3);
    await control.press("End");
    await size.dblclick();
    expect(await number()).toBe(3);
    const layers = page.getByRole("list", { name: "Ebenen" });
    const line = async (x: number, y: number, x2: number, y2: number) => {
      await plane.scrollIntoViewIfNeeded();
      await settled(page);
      const box = await plane.boundingBox();
      if (!box) throw new Error("Missing markup canvas");
      await page.mouse.move(box.x + box.width * x, box.y + box.height * y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * x2, box.y + box.height * y2, { steps: 5 });
      await page.mouse.up();
    };
    await line(0.1, 0.18, 0.82, 0.18);
    await button("Hervorheben").click();
    expect(await number()).toBe(10);
    await line(0.1, 0.36, 0.82, 0.36);
    await button("Schwärzen").click();
    await line(0.1, 0.47, 0.82, 0.57);
    await button("Form").click();
    await line(0.1, 0.64, 0.82, 0.73);
    await page.getByRole("radio", { name: "Pfeil", exact: true }).check();
    await line(0.1, 0.86, 0.82, 0.86);
    const rows = ["Stift", "Hervorheben", "Schwärzen", "Rechteck", "Pfeil"];
    await layers.scrollIntoViewIfNeeded();
    for (const text of rows) await layers.getByText(text, { exact: true }).waitFor();
    const redaction = layers.locator('[data-k2-part="Row"]').filter({ hasText: "Schwärzen" });
    expect(await redaction.locator(".ti-square").evaluate((icon) => getComputedStyle(icon, "::before").content)).not.toBe("none");
    await button("Radierer").click();
    await line(0.42, 0.05, 0.42, 0.95);
    await layers.waitFor({ state: "detached" });
    await button("Markierung rückgängig machen").click();
    await layers.scrollIntoViewIfNeeded();
    for (const text of rows) await layers.getByText(text, { exact: true }).waitFor();
    await button("Markierung wiederholen").click();
    await layers.waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

test("the photo editor exports from a dialog, crops on the stage and writes a text mark from a dialog", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const errors = pageErrors(page);
    await page.goto(`${server.url.href}?screen=image-one`);
    await page.locator('[data-k2-part="Workspace"]').waitFor();
    // export: a dialog with the format and the size, closed again without a download
    await page.getByRole("button", { name: "Exportieren" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Bild exportieren" });
    await dialog.getByRole("radio", { name: "PNG" }).check();
    expect(await dialog.getByRole("spinbutton", { name: /Qualität/ }).count()).toBe(0);
    await dialog.getByRole("button", { name: "Abbrechen" }).click();
    await dialog.waitFor({ state: "detached" });
    // crop: the frame and its handles stand on the photo until it is cancelled
    await page.getByRole("button", { name: "Zuschneiden" }).click();
    await page.locator('[data-crop-handle="se"]').waitFor();
    expect(await page.getByRole("button", { name: "Bilder hinzufügen" }).first().isDisabled()).toBe(true);
    await page.getByRole("button", { name: "Abbrechen" }).click();
    await page.locator('[data-crop-handle="se"]').waitFor({ state: "detached" });
    // markup: the text tool asks for its words, and the mark counts on its tab
    await page.getByRole("button", { name: "Markieren" }).click();
    await page.getByRole("button", { name: "Text", exact: true }).click();
    await settled(page);
    const stage = await page.getByAltText("Vorschau").boundingBox();
    if (!stage) throw new Error("The photo is not on the stage");
    await page.mouse.click(stage.x + stage.width / 2, stage.y + stage.height / 2);
    const words = page.getByRole("dialog", { name: "Text hinzufügen" });
    await words.getByRole("textbox", { name: "Text" }).fill("Tisch 4");
    await words.getByRole("button", { name: "Hinzufügen" }).click();
    await words.waitFor({ state: "detached" });
    await page.locator('[data-k2-part="Tabs"]').getByText("1", { exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "Markierung rückgängig machen" }).isEnabled()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("the photo editor's export names a setting that is not valid at its field and holds the export", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${server.url.href}?screen=image-one`);
    await page.locator('[data-k2-part="Workspace"]').waitFor();
    await page.getByRole("button", { name: "Exportieren" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Bild exportieren" });
    const exportButton = dialog.getByRole("button", { name: "Exportieren" });
    await dialog.getByRole("spinbutton", { name: /Qualität/ }).fill("5");
    await dialog.getByText("Gib eine Qualität von 10 bis 100 ein.").waitFor();
    expect(await exportButton.isDisabled()).toBe(true);
    await dialog.getByRole("spinbutton", { name: /Qualität/ }).fill("80");
    await dialog.getByRole("spinbutton", { name: /Maximale Breite/ }).fill("0");
    await dialog.getByText("Gib eine ganze Zahl ab 1 ein oder lass das Feld leer.").waitFor();
    expect(await exportButton.isDisabled()).toBe(true);
    await dialog.getByRole("spinbutton", { name: /Maximale Breite/ }).fill("");
    expect(await exportButton.isDisabled()).toBe(false);
  } finally {
    await page.close();
  }
}, 30_000);

test('the photo editor\'s own picture tiles (the strip and its "+") show where the keyboard is', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${server.url.href}?screen=image-open`);
    await page.locator('[data-k2-part="Workspace"]').waitFor();
    const tiles = page.locator("[data-tools-tile]");
    expect(await tiles.count()).toBeGreaterThan(4);
    await page.keyboard.press("Shift");
    for (const index of [0, 2, 4]) {
      await tiles.nth(index).focus();
      await settled(page);
      expect(await tiles.nth(index).evaluate((tile) => getComputedStyle(tile).outlineStyle)).toBe("solid");
    }
  } finally {
    await page.close();
  }
}, 30_000);

test("the photo editor has one head row: the open photo is the last step of the path, its facts stand in the inspector", async () => {
  for (const width of [1440, 1024]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await page.goto(`${server.url.href}?screen=image-open`);
      await page.locator('[data-k2-part="Workspace"]').waitFor();
      // no second full-width row under the head
      expect({ width, rows: await page.locator('[data-k2-part="StatusRow"]').count() }).toEqual({ width, rows: 0 });
      expect(await page.locator('[data-k2-part="Path"]').textContent()).toContain("IMG_20261121_0912_Espresso.jpg");
      const inspector = page.getByRole("region", { name: "Bildwerkzeuge" });
      expect(await inspector.textContent()).toContain("Bild 1 von 4");
    } finally {
      await page.close();
    }
  }
}, 30_000);

test("the photo editor's panels say each word once", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${server.url.href}?screen=image-open`);
    const inspector = page.getByRole("region", { name: "Bildwerkzeuge" });
    await inspector.waitFor();
    for (const tab of ["Anpassen", "Markieren"]) {
      await page.getByRole("button", { name: tab, exact: true }).click();
      // the visible words of headings and buttons in the panel; icon buttons have their own names
      const words = await inspector.evaluate((panel) =>
        [...panel.querySelectorAll("h3, button")].map((element) => element.textContent?.trim() ?? "").filter(Boolean),
      );
      expect({ tab, duplicates: words.filter((word, index) => words.indexOf(word) !== index) }).toEqual({ tab, duplicates: [] });
    }
  } finally {
    await page.close();
  }
}, 30_000);
