import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions, Page, Route } from "playwright";
import { appHostCss } from "../../../../../../packages/ui/test/app-host-fixture";
import { launchBrowser, pageErrors, settled } from "../../../../../../packages/ui/test/browser";

// The real Browser with its selection pill and PDF actions, on invented files; the pill, the dialogs and the rows of
// files in the making need a layout engine and pdf.js.
const ui = new URL("../../../../../../packages/ui/", import.meta.url).pathname;

/** An ES module build with chunks, as in an app, so pdf.js and its worker arrive as files next to the entry. */
const buildHarness = async (): Promise<Map<string, [string, Buffer]>> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [new URL("./Selection.browser-harness.tsx", import.meta.url).pathname],
    target: "browser",
    format: "esm",
    splitting: true,
    naming: { entry: "harness.js", chunk: "chunk-[hash].js", asset: "[name]-[hash].[ext]" },
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-selection-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Selection harness build failed");
  return new Map(
    await Promise.all(
      build.outputs.map(
        async (output): Promise<[string, [string, Buffer]]> => [
          `/${output.path.split("/").at(-1)}`,
          [output.path.endsWith(".js") ? "text/javascript; charset=utf-8" : output.type, Buffer.from(await output.arrayBuffer())],
        ],
      ),
    ),
  );
};

/** A real PDF with these page titles, so pdf.js draws its pages in the dialogs. */
const pdf = (titles: readonly string[]) => {
  const kids = titles.map((_, index) => `${4 + index * 2} 0 R`).join(" ");
  const objects = ["", "<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${kids}] /Count ${titles.length} >>`];
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (const [page, title] of titles.entries()) {
    const stream = `BT /F1 28 Tf 72 740 Td (${title}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + page * 2} 0 R >>`,
    );
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = body.length;
    body += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = body.length;
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) body += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  return `${body}trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
};
const page = (fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="226" height="320"><rect width="100%" height="100%" fill="#fff"/><rect x="24" y="30" width="120" height="10" fill="${fill}"/><rect x="24" y="60" width="170" height="5" fill="#d4d4d8"/><rect x="24" y="72" width="150" height="5" fill="#d4d4d8"/></svg>`;
const photo = (fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="100%" height="100%" fill="${fill}"/><rect x="110" y="70" width="100" height="120" fill="#7c2d12"/></svg>`;

const folder = "Angebote 2026";
type Item = { directory?: boolean; name: string; size: number; body?: string; fill: string };
const initialItems = (): Item[] => [
  {
    name: "Angebot-0412-Sekretär-Biedermeier.pdf",
    size: 412_000,
    body: pdf(["Angebot 0412", "Positionen", "Bedingungen"]),
    fill: "#b91c1c",
  },
  { name: "Expertise-Sekretär.pdf", size: 1_800_000, body: pdf(["Expertise", "Befund", "Fotos", "Wert"]), fill: "#1e3a8a" },
  { name: "Angebot-0413-Vitrine-Gründerzeit.pdf", size: 388_000, body: pdf(["Angebot 0413", "Positionen"]), fill: "#b91c1c" },
  { name: "Rechnung-2026-0388.pdf", size: 96_000, body: pdf(["Rechnung 0388"]), fill: "#047857" },
  { name: "Angebot-0414-Esstisch-Eiche.docx", size: 58_000, fill: "#1d4ed8" },
  { name: "Sekretär-vorher.jpg", size: 4_600_000, fill: "#a8a29e" },
  { name: "Sekretär-nachher.jpg", size: 5_100_000, fill: "#d6d3d1" },
];
const entry = (item: Item) => ({
  name: item.name,
  path: `${folder}/${item.name}`,
  directory: item.directory ?? false,
  size: item.size,
  modified: "2026-11-09T10:15:00.000Z",
  revision: `r-${item.name}`,
  actions: { write: true, move: true, share: true },
});

// pdf.js draws the dialogs' pages and the server answers in steps; a flow takes a few seconds.
setDefaultTimeout(30_000);
/** Set FILES_SHOTS to a folder to keep screenshots of the states the tests reach. */
const shots = process.env.FILES_SHOTS;
const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const phone: BrowserContextOptions = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };

let browser: Browser;
let assets: Map<string, [string, Buffer]>;
let css: string;
beforeAll(async () => {
  [assets, css] = await Promise.all([buildHarness(), appHostCss(resolve(import.meta.dir, "../styles/app.css"))]);
  browser = await launchBrowser();
}, 90_000);
afterAll(async () => {
  await browser?.close();
});

const html = (lang: string) =>
  `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<link rel="stylesheet" href="/tabler.css"><style>${css}</style><link rel="stylesheet" href="/v2.css"></head>` +
  `<body class="k2b-ui" data-theme="light" style="margin:0;height:100vh"><div id="root" class="k2-ui" style="height:100vh"></div>` +
  `<script type="application/json" id="cloud-shell-data">{"cloudOrigin":"https://cloud.example"}</script><script type="module" src="/harness.js"></script></body></html>`;

type PdfAnswer = { hold?: Promise<void>; fail?: { code: string; message: string; path?: string } };
type Session = {
  tab: Page;
  errors: string[];
  items: Item[];
  posts: { paths: string[]; pages?: number[]; revisions?: string[]; name: string; operation: string }[];
  deleted: string[][];
  /** The trash refuses the next deletion, as for a missing right. */
  refuseDelete?: boolean;
  /** The answer to the next PDF action; the first entry is used and removed. */
  answers: PdfAnswer[];
};

const open = async (options: BrowserContextOptions, query = "", lang = "en", items = initialItems()): Promise<Session> => {
  const context = await browser.newContext({ ...options, reducedMotion: "reduce" });
  const tab = await context.newPage();
  // A step that waits fails well inside the test's own timeout, so its report names the step.
  tab.setDefaultTimeout(12_000);
  const session: Session = { tab, errors: pageErrors(tab), items, posts: [], deleted: [], answers: [] };
  const named = (path: string) => session.items.find((item) => `${folder}/${item.name}` === path);
  await tab.route("http://files-selection.test/**", async (route: Route) => {
    const url = new URL(route.request().url());
    const path = decodeURIComponent(url.pathname);
    if (path === "/app/filesv2") return route.fulfill({ contentType: "text/html", body: html(lang) });
    if (path === "/harness/items") return route.fulfill({ json: session.items.map(entry) });
    if (path === "/tabler.css") return route.fulfill({ contentType: "text/css", body: readFileSync(`${ui}dist/tabler.css`, "utf8") });
    if (path === "/v2.css") return route.fulfill({ contentType: "text/css", body: readFileSync(`${ui}dist/v2.css`, "utf8") });
    if (path.endsWith(".woff2")) return route.fulfill({ contentType: "font/woff2", body: readFileSync(`${ui}dist${path}`) });
    const asset = assets.get(path);
    if (asset) return route.fulfill({ contentType: asset[0], body: asset[1] });
    if (path.endsWith("/preview")) {
      const item = named(url.searchParams.get("path") ?? "");
      if (!item) return route.fulfill({ status: 404, json: { code: "preview_unsupported", message: "" } });
      return route.fulfill({
        contentType: "image/svg+xml",
        body: item.name.endsWith(".jpg") ? photo(item.fill) : page(item.fill),
      });
    }
    if (path.endsWith("/entries")) return route.fulfill({ json: { items: [], next: null } });
    if (path.endsWith("/entry")) {
      const item = named(url.searchParams.get("path") ?? "");
      return item ? route.fulfill({ json: { base: { id: "base" }, entry: entry(item) } }) : route.fulfill({ status: 404, json: {} });
    }
    if (path.endsWith("/content")) {
      const item = named((route.request().postDataJSON() as { path: string }).path);
      return item?.body ? route.fulfill({ contentType: "application/pdf", body: item.body }) : route.fulfill({ status: 404 });
    }
    if (path.endsWith("/pdf") && route.request().method() === "POST") {
      const body = route.request().postDataJSON() as Session["posts"][number];
      session.posts.push(body);
      const answer = session.answers.shift() ?? {};
      if (answer.hold) await answer.hold;
      const steps = body.paths.length + 2;
      const lines = Array.from({ length: steps }, (_, done) => JSON.stringify({ type: "progress", done, total: steps }));
      if (answer.fail) lines.push(JSON.stringify({ type: "error", ...answer.fail }));
      else {
        const created: Item = { name: body.name, size: 2_500_000, body: pdf(["Neu"]), fill: "#b91c1c" };
        const after = session.items.findIndex((item) => `${folder}/${item.name}` === body.paths.at(-1));
        session.items.splice(after + 1, 0, created);
        lines.push(JSON.stringify({ type: "done", result: { base: { id: "base" }, entry: entry(created) } }));
      }
      return route.fulfill({ contentType: "application/x-ndjson", body: `${lines.join("\n")}\n` }).catch(() => {});
    }
    if (path.endsWith("/delete")) {
      const { paths } = route.request().postDataJSON() as { paths: string[] };
      session.deleted.push(paths);
      session.items = session.items.filter((item) => !paths.includes(`${folder}/${item.name}`));
      if (session.refuseDelete)
        return route.fulfill({
          json: { results: paths.map((target) => ({ path: target, ok: false, error: "You may not move this file to the trash." })) },
        });
      return route.fulfill({ json: { results: paths.map((target) => ({ path: target, ok: true })) } });
    }
    return route.fulfill({ status: 404, json: { code: "not_found", message: "" } });
  });
  await tab.goto(`http://files-selection.test/app/filesv2${query}`);
  await tab.waitForSelector(".filesv2-list__row");
  await tab.evaluate(() => document.fonts.ready);
  await settled(tab);
  return session;
};
/** The words or the sign of "New", whichever this width shows. */
const addButton = (tab: Page) => tab.getByRole("button", { name: "New", exact: true }).filter({ visible: true });
const showTiles = (tab: Page) => tab.getByRole("button", { name: "Show as tiles" }).click();
const row = (tab: Page, name: string) => tab.locator(".filesv2-list__row", { hasText: name }).first();
for (const options of [desktop, phone]) {
  const width = options.viewport!.width;
  for (const theme of ["light", "dark"])
    test(`folder action groups in all three menus at ${width}px in ${theme}`, async () => {
      const { tab, errors } = await open(options, "?office", "de", [
        { name: "Entwürfe", directory: true, size: 0, fill: "#fff" },
        ...initialItems(),
      ]);
      try {
        const file = row(tab, "Entwürfe");
        const menu = tab.getByRole("menu").filter({ visible: true }).last();
        const check = async (name: string, theme: string) => {
          await menu.getByRole("group", { name: "Teilen", exact: true }).waitFor();
          await settled(tab);
          if (shots) await tab.screenshot({ path: `${shots}/${name}-${theme}-${width}.png`, scale: "css" });
          expect(await menu.locator(".k2-mh, .k2b-dropdown__label").allTextContents()).toEqual(["Teilen", "Verschieben und kopieren"]);
          const labels = await menu.getByRole("menuitem").allTextContents();
          expect(labels.map((label) => label.trim())).toEqual([
            "Öffnen",
            "Details",
            "Umbenennen",
            "Duplizieren",
            "Als ZIP herunterladen",
            ...(name === "kontext" ? ["Auswahl aufheben"] : []),
            "Öffentlich teilen",
            "Cloud-ID kopieren",
            "In neuen Ordner verschieben",
            "Verschieben nach …",
            "Kopieren nach …",
            "In den Papierkorb",
          ]);
        };
        await tab.evaluate((value) => {
          document.body.dataset.theme = value;
          document.documentElement.classList.toggle("dark", value === "dark");
        }, theme);
        await tab.getByRole("button", { name: "Neu", exact: true }).filter({ visible: true }).first().click();
        await menu.getByRole("group", { name: "Office-Dokumente" }).waitFor();
        if (shots) await tab.screenshot({ path: `${shots}/neu-${theme}-${width}.png`, scale: "css" });
        await tab.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        await file.locator(".filesv2-row-menu").click();
        await check("ordner", theme);
        await tab.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        await file.click({ button: "right" });
        await check("kontext", theme);
        await tab.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        await tab.getByRole("button", { name: "Weitere Aktionen", exact: true }).filter({ visible: true }).last().click();
        await check("details", theme);
        await tab.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        expect(errors).toEqual([]);
      } finally {
        await tab.context().close();
      }
    });
}

/** Starts choosing several: at the end of the column heads, on a phone in the head. */
const choosing = (tab: Page) => tab.getByRole("button", { name: "Select", exact: true }).filter({ visible: true });
// The pill keeps its place in the column while nothing is selected; only a selection shows it.
const pill = (tab: Page) => tab.locator(".filesv2-selection-pill:not(.filesv2-selection-pill--idle)");
const pillText = async (tab: Page) => ((await pill(tab).locator(".k2b-toolbar__label").first().textContent()) ?? "").trim();
const actionNames = (tab: Page) =>
  pill(tab)
    .locator(".k2b-toolbar__action")
    .evaluateAll((buttons) =>
      buttons.filter((button) => !button.closest('[data-overflow="hidden"]')).map((button) => button.getAttribute("aria-label")),
    );

describe("Files share dialog", () => {
  /** Opens the dialog for one file; the server answers with `answer` once `finish` is called. */
  const share = async (answer: object) => {
    const { tab, errors } = await open(desktop, "?share");
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    // the clipboard refuses, as it does without a permission
    await tab.evaluate(() =>
      Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("unavailable")) } }),
    );
    await tab.route("**/shares", async (route) => {
      started.resolve();
      await finish.promise;
      await route.fulfill({ json: answer });
    });
    await row(tab, "Angebot-0412").click();
    await tab.locator(".filesv2-inspector__deeds").getByRole("button", { name: "Share", exact: true }).click();
    const dialog = tab.getByRole("dialog");
    await dialog.locator('button[type="submit"]').click();
    await started.promise;
    return { tab, errors, dialog, finish: () => finish.resolve() };
  };

  test("a link that is being made survives Escape, and stands in the dialog when it cannot be copied", async () => {
    const { tab, errors, dialog, finish } = await share({ url: "https://files.test/example", passwordProtected: true });
    try {
      await tab.keyboard.press("Escape");
      await settled(tab);
      await dialog.waitFor({ state: "visible" });
      expect(await dialog.getByRole("button", { name: "Cancel" }).isDisabled()).toBe(true);
      finish();
      await dialog.getByText("https://files.test/example", { exact: true }).waitFor();
      expect(await tab.getByText("Link copied").count()).toBe(0);
      // the link is there: closing works again
      await tab.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      expect(errors).toEqual([]);
    } finally {
      finish();
      await tab.context().close();
    }
  });

  test("a share without a link says what to do and claims no copy", async () => {
    const { tab, dialog, finish } = await share({ url: null, passwordProtected: false });
    try {
      finish();
      await dialog.getByText("The share was created without a link. Revoke it under Shares before you try again.").waitFor();
      expect(await dialog.getByRole("button", { name: "Copy link" }).count()).toBe(0);
      expect(await tab.locator(".k2b-toast").count()).toBe(0);
    } finally {
      await tab.context().close();
    }
  });
});

describe("Files template picker", () => {
  for (const options of [desktop, phone]) {
    const width = options.viewport!.width;
    test(`picking a template opens the file name in the current folder at ${width}px`, async () => {
      const { tab, errors, items } = await open(options);
      try {
        const selected = {
          id: "22222222-2222-4222-8222-222222222222",
          name: "Minutes",
          filename: "minutes.txt",
          description: "For the weekly meeting",
          size: 3000,
          updatedAt: "2026-09-20T00:00:00Z",
        };
        const first = { ...selected, id: "11111111-1111-4111-8111-111111111111", name: "Checklist", filename: "checklist.txt" };
        const created = { name: "Monday.txt", size: selected.size, fill: "#52525b" };
        const writes: unknown[] = [];
        await tab.route("**/api/filesv2/templates**", async (route) => {
          const request = route.request();
          if (request.method() === "GET") return route.fulfill({ json: { items: [first, selected], next: first.id } });
          writes.push({ path: new URL(request.url()).pathname, body: request.postDataJSON() });
          items.push(created);
          return route.fulfill({ json: { entry: entry(created) } });
        });
        await addButton(tab).click();
        await tab.getByText("Template", { exact: true }).click();
        const dialog = tab.getByRole("dialog", { name: "Template" });
        const option = dialog.getByRole("option", { name: /Minutes/ });
        await option.waitFor();
        await settled(tab);
        expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
        const search = await dialog.getByRole("search").locator(".k2-input").boundingBox();
        const mark = await option.locator(".k2-row-lead").boundingBox();
        expect(Math.abs(mark!.x - search!.x)).toBeLessThanOrEqual(1);
        if (shots) await tab.screenshot({ path: `${shots}/templates-${width}.png`, scale: "css" });
        if (options.hasTouch) await option.tap();
        else {
          await dialog.getByRole("option", { name: /Checklist/ }).focus();
          await tab.keyboard.press("ArrowDown");
          expect(await option.evaluate((el) => el === document.activeElement)).toBe(true);
          await tab.keyboard.press("Enter");
        }
        const name = tab.getByRole("textbox", { name: /File name/ });
        await name.waitFor();
        expect(await name.inputValue()).toBe(selected.filename);
        expect(writes).toEqual([]);
        await name.fill(created.name);
        await name.press("Enter");
        await row(tab, created.name).waitFor();
        expect(writes).toEqual([
          {
            path: `/api/filesv2/templates/${selected.id}/use`,
            body: { baseId: "cloud:groups:3f0c1e8a-2b7d-4c55-9a1e-5d2f8b6c7a90", path: `${folder}/${created.name}` },
          },
        ]);
        expect(errors).toEqual([]);
      } finally {
        await tab.context().close();
      }
    });
  }
});
describe("Files selection pill in a browser", () => {
  test("a click opens the details; choosing shows the pill, Shift+click takes a range, Ctrl+click adds or removes one", async () => {
    const { tab, errors } = await open(desktop);
    try {
      await row(tab, "Angebot-0412").click();
      await tab.locator("#filesv2-inspector").waitFor();
      expect(await pill(tab).count()).toBe(0);
      await choosing(tab).click();
      await row(tab, "Angebot-0412").click();
      await pill(tab).waitFor();
      expect(await pillText(tab)).toBe("1 PDF");
      expect(await actionNames(tab)).toEqual(["Done", "Take out pages", "Download", "Share publicly", "Move to…"]);
      await row(tab, "Angebot-0413").click({ modifiers: ["Shift"] });
      await settled(tab);
      expect(await pillText(tab)).toBe("3 PDFs");
      expect(await actionNames(tab)).toContain("Merge");
      expect(await tab.locator('.filesv2-list__row[aria-selected="true"]').count()).toBe(3);
      await row(tab, "Expertise").click({ modifiers: ["ControlOrMeta"] });
      await settled(tab);
      expect(await pillText(tab)).toBe("2 PDFs");
      await row(tab, "Sekretär-vorher.jpg").click({ modifiers: ["ControlOrMeta"] });
      await settled(tab);
      // A mixed selection offers no PDF action.
      expect(await pillText(tab)).toBe("3 selected");
      expect(await actionNames(tab)).not.toContain("Merge");
      // The rarer commands stay in More at every width.
      await pill(tab).getByRole("button", { name: "More actions" }).click();
      const menu = tab.getByRole("menu");
      for (const name of ["Move into new folder", "Copy to…", "Move to trash"])
        expect(await menu.getByRole("menuitem", { name }).count()).toBe(1);
      await tab.keyboard.press("Escape");
      await pill(tab).getByRole("button", { name: "Done" }).click();
      await settled(tab);
      expect(await pill(tab).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await tab.context().close();
    }
  });

  test("selecting shows no Actions menu in the header and no hint about where it went", async () => {
    const { tab } = await open(desktop);
    try {
      await choosing(tab).click();
      await settled(tab);
      expect(await tab.locator(".filesv2-toolbar").getByRole("button", { name: "Actions" }).count()).toBe(0);
      expect(await tab.locator(".k2b-moved-hint").count()).toBe(0);
    } finally {
      await tab.context().close();
    }
  });

  test("merging asks for the order with page pictures, shows progress at the new file's place, and offers Undo", async () => {
    const session = await open(desktop);
    const { tab } = session;
    let release = () => {};
    session.answers.push({
      hold: new Promise<void>((resolve) => {
        release = resolve;
      }),
    });
    try {
      await row(tab, "Angebot-0412").click();
      await row(tab, "Angebot-0413").click({ modifiers: ["Shift"] });
      await pill(tab).getByRole("button", { name: "Merge" }).click();
      const dialog = tab.getByRole("dialog");
      await dialog.waitFor();
      expect(await dialog.getByRole("heading").first().textContent()).toBe("Merge 3 PDFs");
      // Every file shows its pages; the footer counts the result once all are known.
      await tab.waitForFunction(() => document.querySelectorAll(".filesv2-pdf-order .k2b-pdf-thumbnails li[data-drawn]").length >= 9);
      expect(await dialog.locator(".filesv2-pdf-dialog__count").textContent()).toBe("9 pages");
      expect(await dialog.getByLabel("Name of the new PDF").inputValue()).toBe("Angebot-0412-Sekretär-Biedermeier-komplett.pdf");
      // The last file moves to the top with the keyboard on its grip: Space lifts it, Home chooses the top, Enter drops.
      await dialog.getByRole("button", { name: /Move Angebot-0413/ }).focus();
      await tab.keyboard.press("Space");
      await tab.waitForFunction(() => document.querySelector(".filesv2-pdf-order [data-sortable-dragging]") !== null);
      await tab.keyboard.press("Home");
      await tab.keyboard.press("Enter");
      await settled(tab);
      if (shots) await tab.screenshot({ path: `${shots}/merge-dialog-light-1440.png` });
      await dialog.getByRole("button", { name: "Merge", exact: true }).click();
      // While the server works, the new file's row says so where it will appear, with Cancel.
      const making = tab.locator(".filesv2-list__row--operation");
      await making.waitFor();
      expect(await making.textContent()).toContain("Angebot-0412-Sekretär-Biedermeier-komplett.pdf");
      expect(await making.textContent()).toContain("Merging …");
      expect(session.posts[0]).toEqual({
        operation: "merge",
        paths: [
          `${folder}/Angebot-0413-Vitrine-Gründerzeit.pdf`,
          `${folder}/Angebot-0412-Sekretär-Biedermeier.pdf`,
          `${folder}/Expertise-Sekretär.pdf`,
        ],
        name: "Angebot-0412-Sekretär-Biedermeier-komplett.pdf",
      });
      if (shots) await tab.screenshot({ path: `${shots}/merge-progress-light-1440.png` });
      release();
      const toast = tab.locator(".k2b-toast", { hasText: "created" });
      await toast.waitFor();
      expect(await toast.textContent()).toContain("“Angebot-0412-Sekretär-Biedermeier-komplett.pdf” created");
      expect(await toast.textContent()).toContain("9 pages from 3 files");
      await row(tab, "-komplett.pdf").waitFor();
      expect(await row(tab, "-komplett.pdf").textContent()).toContain("Just created");
      expect(await making.count()).toBe(0);
      if (shots) await tab.screenshot({ path: `${shots}/merge-done-light-1440.png` });
      await toast.getByRole("button", { name: "Undo" }).click();
      await tab.locator(".k2b-toast", { hasText: "The new file is in the trash." }).waitFor();
      expect(session.deleted).toEqual([[`${folder}/Angebot-0412-Sekretär-Biedermeier-komplett.pdf`]]);
      // The originals were never touched.
      expect(session.items.map((item) => item.name)).toEqual(initialItems().map((item) => item.name));
    } finally {
      await tab.context().close();
    }
  });

  test("a protected file fails at the row with its reason, and the merge goes on without it", async () => {
    const session = await open(desktop);
    const { tab } = session;
    session.answers.push({
      fail: {
        code: "pdf_encrypted",
        message: "“Expertise-Sekretär.pdf” is protected with a password.",
        path: `${folder}/Expertise-Sekretär.pdf`,
      },
    });
    try {
      await row(tab, "Angebot-0412").click();
      await row(tab, "Angebot-0413").click({ modifiers: ["Shift"] });
      await pill(tab).getByRole("button", { name: "Merge" }).click();
      await tab.getByRole("dialog").getByRole("button", { name: "Merge", exact: true }).click();
      const failed = tab.locator('.filesv2-list__row--operation[data-state="failed"]');
      await failed.waitFor();
      expect(await failed.textContent()).toContain("is protected with a password.");
      if (shots) await tab.screenshot({ path: `${shots}/merge-failed-light-1440.png` });
      await failed.getByRole("button", { name: "Without this file" }).click();
      // The row in the making carries the new name too; the file itself is there once that row is gone.
      await tab.locator(".filesv2-list__row--operation").waitFor({ state: "detached" });
      await tab.locator(".filesv2-list__row:not(.filesv2-list__row--operation)", { hasText: "-komplett.pdf" }).waitFor();
      expect(session.posts[1]!.paths).toEqual([
        `${folder}/Angebot-0412-Sekretär-Biedermeier.pdf`,
        `${folder}/Angebot-0413-Vitrine-Gründerzeit.pdf`,
      ]);
    } finally {
      await tab.context().close();
    }
  });

  test("Cancel stops the work and removes the row; Discard drops a failure", async () => {
    const session = await open(desktop);
    const { tab } = session;
    session.answers.push({ hold: new Promise(() => {}) }, { fail: { code: "pdf_failed", message: "The PDF could not be made." } });
    try {
      for (let round = 0; round < 2; round++) {
        await choosing(tab).click();
        await row(tab, "Rechnung-2026-0388").click();
        await pill(tab).getByRole("button", { name: "Take out pages" }).click();
        const dialog = tab.getByRole("dialog");
        await dialog.locator(".k2b-pdf-thumbnails__toggle").first().waitFor();
        expect(await dialog.getByRole("button", { name: "Save as new PDF" }).isDisabled()).toBe(true);
        await dialog.getByRole("button", { name: "Page 1" }).click();
        expect(await dialog.locator(".filesv2-pdf-dialog__count").textContent()).toBe("1 page chosen");
        if (round === 0 && shots) await tab.screenshot({ path: `${shots}/extract-dialog-light-1440.png` });
        await dialog.getByRole("button", { name: "Save as new PDF" }).click();
        const making = tab.locator(".filesv2-list__row--operation");
        if (round === 0) {
          await making.getByRole("button", { name: "Cancel" }).click();
          await settled(tab);
          expect(await making.count()).toBe(0);
        } else {
          await tab.locator('.filesv2-list__row--operation[data-state="failed"]').waitFor();
          expect(await making.textContent()).toContain("The PDF could not be made.");
          expect(await making.getByRole("button", { name: "Try again" }).count()).toBe(1);
          await making.getByRole("button", { name: "Discard" }).click();
          await settled(tab);
          expect(await making.count()).toBe(0);
        }
      }
      expect(session.posts.map((post) => post.pages)).toEqual([[1], [1]]);
      expect(session.posts[0]!.name).toBe("Rechnung-2026-0388-Auszug.pdf");
      // The pages count over the version shown in the dialog.
      expect(session.posts[0]!.revisions).toEqual(["r-Rechnung-2026-0388.pdf"]);
    } finally {
      await tab.context().close();
    }
  });

  for (const options of [desktop, phone]) {
    const width = options.viewport?.width;
    test(`file tiles reserve equal preview space and keep the way up in the head at ${width}px`, async () => {
      const { tab, errors } = await open(options, "", "en", [
        { name: "Motifs", directory: true, size: 0, fill: "none" },
        { name: "Portfolio.pdf", size: 284000, fill: "#0284c7" },
        { name: "Coast.jpg", size: 1400000, fill: "#cbd5e1" },
        { name: "Materials.md", size: 4000, fill: "none" },
        { name: "Stock.xlsx", size: 21000, fill: "#0f766e" },
      ]);
      try {
        await showTiles(tab);
        const grid = tab.locator(".k2b-file-grid");
        const slots = grid.locator(".k2b-file-grid__preview");
        await grid.locator("img[data-ready]").nth(2).waitFor();
        await settled(tab);
        if (shots) await tab.screenshot({ path: `${shots}/tiles-${width}.png`, scale: "css" });
        expect(await slots.count()).toBe(5);
        const up = tab.getByRole("button", { name: "Up to the parent folder “Büro”" });
        await up.waitFor({ state: "visible" });
        expect(await tab.locator(".filesv2-browser__header").getByRole("button", { name: "Up to the parent folder “Büro”" }).count()).toBe(
          1,
        );
        const sizes = await slots.evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height)));
        expect(new Set(sizes).size).toBe(1);
        const markdown = grid.locator(".k2b-file-grid__item", { hasText: "Materials.md" });
        await markdown.locator(".ti-markdown").waitFor({ state: "visible" });
        expect(await markdown.locator(".filesv2-thumbnail__text").count()).toBe(0);
        const images = await grid.locator("img").evaluateAll((nodes) =>
          nodes.map((node) => {
            const slot = node.closest(".k2b-file-grid__preview")!.getBoundingClientRect();
            // A workbook shows its first cells through a sheet, and the sheet is what stands in the tile.
            const rect = (node.closest(".filesv2-thumbnail__page--table") ?? node).getBoundingClientRect();
            return {
              width: rect.width,
              height: rect.height,
              inset: Math.min(slot.bottom - rect.bottom, rect.top - slot.top),
              centered: Math.abs(rect.x + rect.width / 2 - slot.x - slot.width / 2) < 1,
            };
          }),
        );
        expect(images).toHaveLength(3);
        expect(images.every((image) => image.centered && image.inset >= 1 && image.width > 0)).toBe(true);
        const photo = grid.locator(".k2b-file-grid__item", { hasText: "Coast.jpg" });
        const box = await photo.locator("img").boundingBox();
        expect(box?.width).toBeCloseTo(box?.height ?? 0, 0);
        expect(await photo.locator(".k2b-file-grid__meta").textContent()).toBe("1.3 MB");
        expect(await grid.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        await up.focus();
        await tab.keyboard.press("Enter");
        expect(await tab.locator("#root").getAttribute("data-opened")).toBe("");
        expect(errors).toEqual([]);
      } finally {
        await tab.context().close();
      }
    });
  }
  for (const action of ["Try again", "Without this file"])
    test(`a PDF that failed to load keeps the pages chosen in the other one on "${action}"`, async () => {
      const { tab } = await open(desktop);
      try {
        let failed = false;
        await tab.route("**/content", (route) => {
          if (failed || !(route.request().postDataJSON() as { path: string }).path.includes("Expertise")) return route.fallback();
          failed = true;
          return route.fulfill({ status: 503, json: { code: "unavailable", message: "" } });
        });
        await row(tab, "Angebot-0412").click();
        await row(tab, "Expertise").click({ modifiers: ["Shift"] });
        await pill(tab).getByRole("button", { name: "Take out pages" }).click();
        const dialog = tab.getByRole("dialog");
        await dialog.locator(".filesv2-pdf-order__failed").waitFor();
        await dialog.getByRole("button", { name: "Page 1", exact: true }).first().click();
        const save = dialog.getByRole("button", { name: "Save as new PDF" });
        expect(await save.isDisabled()).toBe(true);
        const read = dialog.locator(".filesv2-pdf-pick__file").first();
        await read.locator("img").first().waitFor();
        const pictures = await read.locator("img").evaluateAll((images: HTMLImageElement[]) => images.map((image) => image.src));
        await dialog.getByRole("button", { name: action }).click();
        if (action === "Without this file") expect(await dialog.locator(".filesv2-pdf-pick__file").count()).toBe(1);
        else await dialog.locator(".filesv2-pdf-pick__file").nth(1).locator(".k2b-pdf-thumbnails__toggle").first().waitFor();
        expect(await save.isEnabled()).toBe(true);
        expect(await dialog.locator(".filesv2-pdf-dialog__count").textContent()).toBe("1 page chosen");
        // the file that was read keeps the pages it has drawn
        expect(await read.locator("img").evaluateAll((images: HTMLImageElement[]) => images.map((image) => image.src))).toEqual(
          expect.arrayContaining(pictures),
        );
      } finally {
        await tab.context().close();
      }
    });
  test("in the grid a file in the making shows its failure and recovery in its tile", async () => {
    const session = await open(desktop);
    const { tab } = session;
    session.answers.push({ fail: { code: "pdf_failed", message: "The PDF could not be made." } });
    try {
      await showTiles(tab);
      await tab.locator(".k2b-file-grid [role=option], .k2b-file-grid [aria-selected]").first().waitFor();
      const tile = (name: string) => tab.locator(".k2b-file-grid > *", { hasText: name }).first();
      // the first Ctrl+click starts choosing, as the button above the list does
      await tile("Rechnung-2026-0388").click({ modifiers: ["ControlOrMeta"] });
      await pill(tab).getByRole("button", { name: "Take out pages" }).click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByRole("button", { name: "Page 1" }).click();
      await dialog.getByRole("button", { name: "Save as new PDF" }).click();
      const failed = tab.locator('.filesv2-grid-operation[data-state="failed"]');
      await failed.waitFor();
      expect(await failed.textContent()).toContain("The PDF could not be made.");
      await failed.getByRole("button", { name: "Discard" }).click();
      await settled(tab);
      expect(await tab.locator(".filesv2-grid-operation").count()).toBe(0);
    } finally {
      await tab.context().close();
    }
  });

  test("an Undo the trash refuses says so instead of claiming success", async () => {
    const session = await open(desktop);
    const { tab } = session;
    try {
      await row(tab, "Angebot-0412").click();
      await row(tab, "Expertise").click({ modifiers: ["Shift"] });
      await pill(tab).getByRole("button", { name: "Merge" }).click();
      await tab.getByRole("dialog").getByRole("button", { name: "Merge", exact: true }).click();
      const toast = tab.locator(".k2b-toast", { hasText: "created" });
      await toast.waitFor();
      session.refuseDelete = true;
      await toast.getByRole("button", { name: "Undo" }).click();
      await tab.locator(".k2b-toast", { hasText: "You may not move this file to the trash." }).waitFor();
      expect(await tab.locator(".k2b-toast", { hasText: "The new file is in the trash." }).count()).toBe(0);
    } finally {
      await tab.context().close();
    }
  });

  test("on a phone the pill keeps its count and first action, the rest in More", async () => {
    const { tab } = await open(phone);
    try {
      await choosing(tab).click();
      await row(tab, "Angebot-0412").locator("input[type=checkbox]").check();
      await row(tab, "Expertise").locator("input[type=checkbox]").check();
      await pill(tab).waitFor();
      await settled(tab);
      const box = (await pill(tab).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      expect(await pillText(tab)).toBe("2 PDFs");
      if (shots) await tab.screenshot({ path: `${shots}/pill-light-390.png` });
    } finally {
      await tab.context().close();
    }
  });

  test("the list with previews and a selection, as a desktop shows it", async () => {
    const { tab } = await open(desktop);
    try {
      await row(tab, "Angebot-0412").click();
      await row(tab, "Angebot-0413").click({ modifiers: ["Shift"] });
      await pill(tab).waitFor();
      await settled(tab);
      if (shots) await tab.screenshot({ path: `${shots}/pill-light-1440.png` });
    } finally {
      await tab.context().close();
    }
  });
});

/** Where the pill, the end of the column, and every row or tile stand, in window coordinates. */
const layout = (tab: Page) =>
  tab.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".filesv2-browser__collection .k2b-scroll-area")!;
    const shown = document.querySelector<HTMLElement>(".filesv2-selection-pill:not(.filesv2-selection-pill--idle)");
    const strip = shown?.closest<HTMLElement>(".k2b-toolbar-float");
    const box = scroller.getBoundingClientRect();
    const rows = [...scroller.querySelectorAll<HTMLElement>(".filesv2-list__row, .k2b-file-grid > *")].map((item) => {
      const rect = item.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    });
    return {
      /** The bottom of the column's visible part. */
      end: box.top + scroller.clientTop + scroller.clientHeight,
      pill: shown ? { top: shown.getBoundingClientRect().top, bottom: shown.getBoundingClientRect().bottom } : null,
      /** The strip's own space below the pill: the fixed distance to the column's end. */
      gap: strip ? Number.parseFloat(getComputedStyle(strip).paddingBlockEnd) : null,
      rows,
    };
  });
const scrollToEnd = async (tab: Page) => {
  await tab.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".filesv2-browser__collection .k2b-scroll-area")!;
    scroller.scrollTop = scroller.scrollHeight;
  });
  await settled(tab);
};
/** The pill stands on the column's end, its strip's gap below it, and no row reaches under it. */
const expectAtBottom = (shot: Awaited<ReturnType<typeof layout>>) => {
  expect(shot.pill).not.toBeNull();
  expect(shot.end - shot.pill!.bottom).toBeCloseTo(shot.gap!, 0);
  expect(shot.rows.at(-1)!.bottom).toBeLessThanOrEqual(shot.pill!.top);
};
const few = () => initialItems().slice(0, 3);
const many = (): Item[] =>
  Array.from({ length: 60 }, (_, index) => ({
    name: `Beleg-2026-${String(index + 1).padStart(3, "0")}.docx`,
    size: 24_000 + index,
    fill: "#1d4ed8",
  }));

describe("Files selection pill at the bottom of the column", () => {
  for (const [device, options, width] of [
    ["desktop", desktop, 1440],
    ["phone", phone, 390],
  ] as const)
    for (const [amount, items] of [
      ["few", few],
      ["many", many],
    ] as const)
      test(`${device}, ${amount} files: the pill sits at the column's end and no row moves`, async () => {
        const { tab, errors } = await open(options, "", "en", items());
        try {
          const names = items().map((item) => item.name);
          // A long list is read to its end first: there, a pill that appears or goes would cover or move rows.
          if (amount === "many") await scrollToEnd(tab);
          if (device === "phone") {
            // a finger sees the "…" of each row; while choosing several it is gone, and nothing else moves
            const shown = tab.locator(".filesv2-list__row", { hasText: names.at(-1)! }).first();
            const more = shown.locator(".filesv2-row-menu");
            expect(await more.evaluate((button) => getComputedStyle(button).opacity)).toBe("1");
            await choosing(tab).click();
            await settled(tab);
            expect(await tab.locator(".filesv2-list__row .filesv2-row-menu").count()).toBe(0);
          }
          const before = await layout(tab);
          const [first, second] = amount === "many" ? names.slice(-2) : names.slice(0, 2);
          if (device === "phone") {
            await row(tab, first!).locator("input[type=checkbox]").check();
            await row(tab, second!).locator("input[type=checkbox]").check();
          } else {
            await row(tab, first!).click();
            await row(tab, second!).click({ modifiers: ["Shift"] });
          }
          await pill(tab).waitFor();
          await settled(tab);
          const selected = await layout(tab);
          expect(selected.rows).toEqual(before.rows);
          expectAtBottom(selected);
          if (shots && amount === "few") await tab.screenshot({ path: `${shots}/pill-bottom-light-${width}.png` });
          await pill(tab).getByRole("button", { name: "Done" }).click();
          await settled(tab);
          const cleared = await layout(tab);
          expect(cleared.pill).toBeNull();
          expect(cleared.rows).toEqual(before.rows);
          expect(errors).toEqual([]);
        } finally {
          await tab.context().close();
        }
      });

  test("in the grid the pill sits at the column's end too", async () => {
    const { tab, errors } = await open(desktop, "", "en", few());
    try {
      await showTiles(tab);
      await settled(tab);
      const item = tab.locator(".k2b-file-grid > *", { hasText: "Expertise" }).first();
      await item.click({ modifiers: ["ControlOrMeta"] });
      await pill(tab).waitFor();
      await settled(tab);
      expectAtBottom(await layout(tab));
      await pill(tab).getByRole("button", { name: "Done" }).click();
      await settled(tab);
      expect(errors).toEqual([]);
    } finally {
      await tab.context().close();
    }
  });
});
