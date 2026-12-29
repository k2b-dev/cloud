import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { files } from "@k2b/stdlib/browser";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../test/browser";
import { quickBars } from "../../test/lightbox-states";
import { pdfFixture } from "../../test/pdf-fixture";

// #6893: over a window wider than 880 px the bars of the viewer float around the file, each in one place for every file;
// a phone has one strip at the bottom. The fixture opens a folder with a file of each kind from the shipped browser
// build. All files and names are made up here. `LIGHTBOX_SHOTS=<dir>` keeps pictures of the files at 1440 and 390 px.
const ui = resolve(import.meta.dir, "../..");
const v2Css = readFileSync(resolve(ui, "dist/v2.css"), "utf8");
const fullCss = readFileSync(resolve(ui, "dist/styles.css"), "utf8");
const origin = "http://k2-lightbox-bars.test/";
const icons = readFileSync(resolve(ui, "dist/tabler.css"), "utf8").replace(/url\((["']?)(?:\.\/)?(?!data:|https?:)/g, `url($1${origin}`);
const entry = resolve(import.meta.dir, "lightbox-bars.fixture.ts");
const result = await Bun.build({
  entrypoints: [entry],
  files: {
    [entry]: `
    import { createSignal, Show } from "solid-js";
    import { createComponent, insert, render } from "solid-js/web";
    import { Button, DateInput, Dialog, Lightbox, Menu, Select } from ${JSON.stringify(resolve(ui, "dist/browser/v2/index.js"))};
    import { AnchoredPopover, dialogCore, Dropdown, EmojiPicker, LocaleProvider, lightboxRenderers } from ${JSON.stringify(resolve(ui, "dist/browser/index.js"))};
    const query = new URLSearchParams(location.search);
    const text = async (address) => {
      const answer = await fetch(address);
      if (!answer.ok) throw new Error(String(answer.status));
      return { encoding: "utf8", mediaType: "text/markdown", content: await answer.text() };
    };
    const small = (fill) => "data:image/svg+xml," + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='64' height='64'><rect width='100%' height='100%' fill='" + fill + "'/></svg>");
    // everything of an application that can open in the viewer, each from a control of its own
    const beside = (label, layer) => {
      const [button, setButton] = createSignal();
      return [
        Object.assign(document.createElement("button"), { type: "button", textContent: label, onclick: (event) => setButton(event.currentTarget) }),
        createComponent(layer, { get button() { return button(); }, close: () => setButton() }),
      ];
    };
    const words = (text) => Object.assign(document.createElement("button"), { type: "button", textContent: text });
    const layers = {
      "v2 menu": () => createComponent(Menu, { label: "Order", items: [{ label: "Newest first", onClick: () => {} }] }),
      select: () => createComponent(Select, { label: "Tree", placeholder: "Any tree", options: [{ value: "alder", label: "Alder" }, { value: "birch", label: "Birch" }] }),
      date: () => createComponent(DateInput, { label: "Day" }),
      question: () => beside("Remove", (props) => createComponent(Dialog, { title: "Remove?", get open() { return props.button !== undefined; }, onOpenChange: (open) => !open && props.close(), children: "It is gone then." })),
      "classic menu": () => createComponent(Dropdown.Root, { items: [{ label: "Newest first", action: () => {} }], get children() { return createComponent(Dropdown.Trigger, { children: "Order" }); } }),
      "classic question": () => Object.assign(words("Ask"), { onclick: () => void dialogCore.open(() => words("Yes"), { ariaLabel: "Question" }) }),
      popover: () => beside("More", (props) => createComponent(AnchoredPopover, { get anchor() { return props.button; }, onClose: () => props.close(), label: "More", get children() { return words("Copy"); } })),
      emoji: () => beside("Emoji", (props) => createComponent(EmojiPicker.Popover, { get anchor() { return props.button; }, onClose: () => props.close(), onPick: () => {} })),
    };
    const form = () => Object.entries(layers).map(([name, control]) => {
      const box = document.createElement("div");
      box.dataset.control = name;
      insert(box, control());
      return box;
    });
    const folder = {
      photo: { name: "Meadow.png", src: "/meadow.png", thumbnail: small("#4d7c0f") },
      night: { name: "Night.png", src: "/night.png", thumbnail: small("#0c0a09") },
      paper: { name: "Sheet.png", src: "/sheet.png", thumbnail: small("#ffffff") },
      offer: { name: "Offer.pdf", src: "/offer.pdf" },
      long: { name: "Handbook.pdf", src: "/handbook.pdf" },
      costs: { name: "Costs.xlsx", src: "/costs.xlsx" },
      single: { name: "Stock.xlsx", src: "/stock.xlsx" },
      seasons: { name: "Seasons.xlsx", src: "/seasons.xlsx" },
      list: { name: "Orders.csv", src: "/orders.csv" },
      notes: { name: "Notes.md", file: { path: "Notes.md", mediaType: "text/markdown" }, load: () => text("/notes.md") },
      film: { name: "Visit.webm", src: "/visit.webm" },
      archive: { name: "Archive.zip", file: { path: "Archive.zip", size: 12582912 } },
      broken: { name: "Broken.pdf", src: "/missing.pdf" },
      chart: { name: "Sales by month", content: () => Object.assign(document.createElement("p"), { textContent: "A chart of the application" }) },
      form: { name: "Order form", content: form },
      named: { name: "Statement of the northern region about the new roof, the gutter and the chimney of the farm shop, second version.pdf", src: "/offer.pdf" },
    };
    window.done = [];
    window.viewerClosed = 0;
    const deeds = ["Rename", "Copy link", "Move", "Share"].map((label) => ({ label, icon: "ti ti-pencil", onClick: () => window.done.push(label) }));
    const items = (query.get("files") ?? "photo,offer,costs,list,notes,film,archive").split(",").map((key) => ({
      ...folder[key.split(".")[0]],
      ...(query.has("deeds") ? { actions: deeds, open: { onOpen: () => window.done.push("open") } } : {}),
      ...(query.has("bare") ? { newTab: false } : { downloadUrl: "/" + key }),
    }));
    for (let n = items.length; n < Number(query.get("count") ?? 0); n++) items.push({ name: "Photo-" + (n + 1) + ".png", src: "/meadow.png", thumbnail: small("#a8a29e") });
    const [index, setIndex] = createSignal(Number(query.get("index") ?? 0));
    const [open, setOpen] = createSignal(false);
    window.shownIndex = index;
    window.showFile = setIndex;
    const mode = query.has("embedded")
      ? { embedded: true, compact: query.has("compact") }
      : { onClose: () => { window.viewerClosed++; setOpen(false); } };
    render(() => createComponent(LocaleProvider, { locale: query.get("lang") ?? "en", get children() { return [
      createComponent(Button, { variant: "secondary", onClick: () => setOpen(true), children: "View files" }),
      createComponent(Show, { get when() { return open(); }, get children() {
        return createComponent(Lightbox, {
          items, get index() { return index(); }, onIndexChange: setIndex, renderers: lightboxRenderers,
          initialPages: query.get("panel") ?? undefined, initialFit: query.get("fit") ?? undefined, ...mode,
        });
      } }),
    ]; } }), document.getElementById("app"));
  `,
  },
  target: "browser",
  conditions: ["browser", "development"],
  format: "esm",
  splitting: true,
  naming: { entry: "entry.js", chunk: "chunk-[hash].js" },
});
if (!result.success) throw new AggregateError(result.logs, "Could not build the fixture of the bars");
const assets = new Map(await Promise.all(result.outputs.map(async (output) => [basename(output.path), await output.text()] as const)));

/** A workbook with a sheet of `rows` × `columns` numbered cells for each name. */
const workbook = (names: readonly string[], rows: number, columns: number) =>
  files.createZip([
    {
      filename: "xl/workbook.xml",
      source: `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names
        .map((name, n) => `<sheet name="${name}" sheetId="${n + 1}" r:id="rId${n + 1}"/>`)
        .join("")}</sheets></workbook>`,
    },
    {
      filename: "xl/_rels/workbook.xml.rels",
      source: `<Relationships>${names
        .map(
          (_, n) =>
            `<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${n + 1}.xml"/>`,
        )
        .join("")}</Relationships>`,
    },
    ...names.map((_, n) => ({
      filename: `xl/worksheets/sheet${n + 1}.xml`,
      source: `<worksheet><sheetData>${Array.from(
        { length: rows },
        (_, row) =>
          `<row r="${row + 1}">${Array.from({ length: columns }, (_, column) => {
            const at = `${String.fromCharCode(65 + column)}${row + 1}`;
            return `<c r="${at}" t="inlineStr"><is><t>${at} of ${n + 1}</t></is></c>`;
          }).join("")}</row>`,
      ).join("")}</sheetData></worksheet>`,
    })),
  ]);
const drawing = (ground: string, figure: string, [width, height] = [1600, 1000]) =>
  `<svg xmlns='http://www.w3.org/2000/svg' width='${width}' height='${height}'><rect width='100%' height='100%' fill='${ground}'/><circle cx='50%' cy='50%' r='20%' fill='${figure}'/></svg>`;
const bodies: Record<string, { body: string | Uint8Array; type: string }> = {
  "meadow.png": { body: drawing("#7c9a5e", "#fff7"), type: "image/svg+xml" },
  "night.png": { body: drawing("#0c0a09", "#292524", [4000, 3000]), type: "image/svg+xml" },
  "sheet.png": { body: drawing("#ffffff", "#f5f5f4", [4000, 3000]), type: "image/svg+xml" },
  "offer.pdf": { body: pdfFixture(3), type: "application/pdf" },
  "handbook.pdf": { body: pdfFixture(200), type: "application/pdf" },
  "costs.xlsx": { body: new Uint8Array(await workbook(["Oak", "Pine", "Larch"], 200, 26)), type: "application/octet-stream" },
  "stock.xlsx": { body: new Uint8Array(await workbook(["Stock"], 5, 4)), type: "application/octet-stream" },
  "seasons.xlsx": {
    body: new Uint8Array(
      await workbook(["Deliveries of the northern region in spring and summer", "Deliveries of the southern region in autumn"], 20, 6),
    ),
    type: "application/octet-stream",
  },
  "orders.csv": {
    body: Array.from({ length: 300 }, (_, row) => Array.from({ length: 30 }, (_, column) => `R${row + 1} C${column + 1}`).join(";")).join(
      "\n",
    ),
    type: "text/csv",
  },
  "notes.md": {
    body: Array.from(
      { length: 30 },
      (_, n) => `## Part ${n + 1}\n\n${"The roof is done, the gutter follows in [spring](https://example.com). ".repeat(8)}`,
    ).join("\n\n"),
    type: "text/markdown",
  },
  "visit.webm": { body: readFileSync(resolve(ui, "test/media/landscape-320x180.webm")), type: "video/webm" },
};
const shots = process.env.LIGHTBOX_SHOTS;

setDefaultTimeout(60_000);
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

declare global {
  interface Window {
    viewerClosed: number;
    shownIndex: () => number;
    showFile: (index: number) => void;
  }
}

type Options = {
  search?: string;
  width?: number;
  height?: number;
  phone?: boolean;
  dark?: boolean;
  context?: BrowserContextOptions;
  /** The files answer only once this settles. */
  hold?: Promise<void>;
  /** No file answers. */
  fail?: boolean;
  /** The last look at the page before the viewer opens. */
  before?: (page: Page) => Promise<unknown>;
};
const load = async ({ search = "", width = 1440, height, phone, dark, context: more, hold, fail, before }: Options = {}): Promise<Page> => {
  const context = await browser.newContext({
    viewport: { width, height: height ?? (phone ? 844 : 900) },
    reducedMotion: "reduce",
    colorScheme: dark ? "dark" : "light",
    ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
    ...more,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.route(`${origin}**`, async (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const file = bodies[path];
    if (file) {
      await hold;
      return fail ? route.fulfill({ status: 503, body: "" }) : route.fulfill({ body: Buffer.from(file.body), contentType: file.type });
    }
    if (path === "missing.pdf") return route.fulfill({ status: 404, body: "" });
    const asset = assets.get(path);
    if (asset) return route.fulfill({ body: asset, contentType: "text/javascript" });
    if (path.endsWith(".woff2") || path.endsWith(".woff")) return route.fulfill({ path: resolve(ui, "dist", path) });
    return route.fulfill({
      contentType: "text/html",
      body:
        `<!doctype html><html lang="en"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
        `<style>${fullCss}</style><style>${v2Css}</style>${quickBars}<style>${icons}</style><style>body{margin:0}</style></head>` +
        `<body class="k2b-ui"><main id="app" class="k2-ui" style="height:700px"></main>` +
        `<script type="module" src="/entry.js"></script></body></html>`,
    });
  });
  const errors = pageErrors(page);
  await page.goto(`${origin}${search}`);
  await before?.(page);
  await page
    .getByRole("button", { name: "View files" })
    .click()
    .catch((error: unknown) => {
      throw new AggregateError([error, ...errors], "The fixture did not start");
    });
  await page.locator("dialog.k2-lightbox:is([open], [data-inline])").waitFor();
  return page;
};
const close = (page: Page) => page.context().close();
/** The shown file is drawn, or stands there with its failure. */
const shown = async (page: Page) => {
  await page.locator('.k2-lightbox-content:not([data-state="loading"]), .k2-lightbox-view').first().waitFor();
  await settled(page);
};
const at = (search: string) => (search.includes("?") ? search : `?${search}`);

type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };
/** Where the first element of each selector stands, in whole hundredths of a pixel; `null` where nothing shows. */
const boxes = (page: Page, selectors: readonly string[]): Promise<Record<string, Box | null>> =>
  page.evaluate(
    (all) =>
      Object.fromEntries(
        all.map((selector) => {
          const box = document.querySelector(selector)?.getBoundingClientRect();
          const round = (value: number) => Math.round(value * 100) / 100;
          return [
            selector,
            box?.width
              ? {
                  left: round(box.left),
                  top: round(box.top),
                  right: round(box.right),
                  bottom: round(box.bottom),
                  width: round(box.width),
                  height: round(box.height),
                }
              : null,
          ];
        }),
      ),
    selectors,
  );
const BARS = {
  close: ".k2-lightbox-leave",
  name: ".k2-lightbox-name",
  actions: ".k2-lightbox-actions",
  previous: '.k2-lightbox-arrow[data-direction="previous"]',
  next: '.k2-lightbox-arrow[data-direction="next"]',
  tools: ".k2-lightbox-tools",
  strip: ".k2-lightbox-strip",
  search: ".k2-lightbox-search",
  panel: ".k2-lightbox-panel",
} as const;
const bars = async (page: Page) => {
  const found = await boxes(page, Object.values(BARS));
  return Object.fromEntries(Object.entries(BARS).map(([name, selector]) => [name, found[selector] ?? null])) as Record<
    keyof typeof BARS,
    Box | null
  >;
};
const apart = (one: Box, other: Box) =>
  one.right <= other.left || other.right <= one.left || one.bottom <= other.top || other.bottom <= one.top;
/** The pairs of bars that lie over each other. */
const crossings = (found: Record<string, Box | null>) => {
  const there = Object.entries(found).filter((entry): entry is [string, Box] => entry[1] !== null);
  return there.flatMap(([name, box], n) =>
    there.slice(n + 1).flatMap(([other, second]) => (apart(box, second) ? [] : [`${name} × ${other}`])),
  );
};
/** Chooses an entry of the open menu, also through its submenu. */
const choose = async (page: Page, ...entries: string[]) => {
  for (const entry of entries)
    await page
      .getByRole("menuitem", { name: entry })
      .or(page.getByRole("menuitemradio", { name: entry }))
      .last()
      .click();
};
const more = (page: Page) => page.locator(".k2-lightbox-actions").getByRole("button", { name: "More" }).click();
/** Goes to a file of the folder and waits until it stands there. */
const show = async (page: Page, position: number) => {
  await page.evaluate((index) => window.showFile(index), position);
  await shown(page);
};
const ALL = ["photo", "offer", "costs", "list", "notes", "film", "archive"];

describe("the floating bars of the viewer (#6893)", () => {
  for (const width of [1440, 1024, 881])
    test(`every bar is 44 px high and stands 12 px from the edge at ${width} px`, async () => {
      const page = await load({ search: at(`files=offer,costs,photo&panel=${width === 1024 ? "closed" : "open"}`), width });
      for (const position of [0, 1, 2]) {
        await show(page, position);
        const found = await bars(page);
        const side = width === 1024 ? width : width - 328;
        for (const name of ["close", "name", "actions", "previous", "next", "tools", "strip"] as const)
          expect({ name, height: found[name]?.height }).toEqual({ name, height: 44 });
        expect(found.close).toMatchObject({ left: 12, top: 12, width: 44 });
        expect(found.name).toMatchObject({ left: 64, top: 12 });
        expect(found.actions).toMatchObject({ right: side - 12, top: 12 });
        expect(found.tools).toMatchObject({ left: 12, bottom: 888 });
        expect(found.strip?.bottom).toBe(888);
        expect(found.previous).toMatchObject({ left: 12, top: 428, width: 44 });
        expect(found.next).toMatchObject({ right: side - 12, top: 428, width: 44 });
        if (width !== 1024) expect(found.panel).toMatchObject({ left: side, top: 12, right: width - 12, bottom: 888 });
        expect(crossings(found)).toEqual([]);
        const looks = await page.evaluate(
          (selectors) =>
            selectors.flatMap((selector) => {
              const bar = document.querySelector(selector);
              if (!bar) return [];
              const { borderRadius, boxShadow } = getComputedStyle(bar);
              // a shadow with a value the browser does not know is no shadow at all
              return [{ selector, borderRadius, layers: boxShadow.split(/,(?![^(]*\))/).length, edge: /0px 0px 0px 1px/.test(boxShadow) }];
            }),
          Object.values(BARS),
        );
        for (const { selector, ...look } of looks)
          expect({ selector, ...look }).toEqual({ selector, borderRadius: "14px", layers: 3, edge: true });
        // the buttons of the bars, the small pictures and the arrows
        const small = await page.evaluate(() =>
          [...document.querySelectorAll(".k2-lightbox-head .k2-btn, .k2-lightbox-tools .k2-btn, .k2-lightbox-strip button")].flatMap(
            (button) => {
              const { width, height } = button.getBoundingClientRect();
              return height === 36 && width >= 36 ? [] : [`${button.getAttribute("aria-label")}: ${width} × ${height}`];
            },
          ),
        );
        expect(small).toEqual([]);
      }
      await close(page);
    });

  test("a file starts 68 px from the top, on fine dots", async () => {
    const page = await load({ search: at("files=offer,costs,list,notes") });
    for (const [position, part] of [".k2-lightbox-pdf-page", ".k2-lightbox-table", ".k2-lightbox-table", ".k2-lightbox-text"].entries()) {
      await show(page, position);
      expect({ position, top: (await boxes(page, [part]))[part]?.top }).toEqual({ position, top: 68 });
    }
    expect(await page.locator(".k2-lightbox").evaluate((dialog) => getComputedStyle(dialog).backgroundImage)).toStartWith(
      "radial-gradient",
    );
    await close(page);
  });

  for (const width of [1440, 1024, 881])
    test(`from file to file nothing moves at ${width} px, there and back, while it loads and when it fails`, async () => {
      const fixed = async (page: Page) => {
        const { close, name, actions, previous, next, strip, panel } = await bars(page);
        return {
          close,
          name: name && [name.left, name.top],
          actions: actions && [actions.right, actions.top],
          previous,
          next,
          strip,
          panel,
        };
      };
      let answer = () => {};
      const hold = new Promise<void>((done) => {
        answer = done;
      });
      const folder = [...ALL, "broken"];
      for (const [case_, options] of [
        ["drawn", {}],
        ["loading", { hold }],
        ["failed", { fail: true }],
      ] as const) {
        const page = await load({ search: at(`files=${folder.join(",")}`), width, ...options });
        const settle = () => (case_ === "loading" ? settled(page) : shown(page));
        await settle();
        const first = await fixed(page);
        expect(first.strip?.left).toBe(12 + 352 + 8);
        for (const position of [...folder.keys(), ...[...folder.keys()].reverse()]) {
          await page.evaluate((index) => window.showFile(index), position);
          await settle();
          expect({ case_, file: folder[position], ...(await fixed(page)) }).toEqual({ case_, file: folder[position], ...first });
        }
        answer();
        await close(page);
      }
    });

  test("the arrows go file by file, stay at the ends, and leave with a single file", async () => {
    const page = await load({ search: at("files=photo&count=12") });
    await shown(page);
    const [previous, next] = [page.getByRole("button", { name: "Previous file" }), page.getByRole("button", { name: "Next file" })];
    expect(await previous.getAttribute("aria-disabled")).toBe("true");
    expect(await previous.getAttribute("data-k2-tip")).toBe("Previous file (←)");
    expect(await next.getAttribute("data-k2-tip")).toBe("Next file (→)");
    const places = async () => {
      const { previous, next } = await bars(page);
      return { previous, next };
    };
    const start = await places();
    await previous.click({ force: true });
    expect(await page.evaluate(() => window.shownIndex())).toBe(0);
    // ten presses as fast as a person can are ten files
    await next.evaluate((button: HTMLButtonElement) => {
      for (let n = 0; n < 10; n++) button.click();
    });
    expect(await page.evaluate(() => window.shownIndex())).toBe(10);
    await next.click();
    expect(await page.evaluate(() => window.shownIndex())).toBe(11);
    // it keeps its place, the focus and its tooltip at the last file, and does nothing
    expect(await next.getAttribute("aria-disabled")).toBe("true");
    await next.click({ force: true });
    expect(await page.evaluate(() => window.shownIndex())).toBe(11);
    expect(await next.evaluate((button) => document.activeElement === button)).toBe(true);
    await settled(page);
    expect(await places()).toEqual(start);
    expect(await page.locator('.k2-lightbox-thumb[aria-current="true"]').getAttribute("data-k2-tip")).toContain("12 of 12");
    // the panel takes the next arrow along, and nothing else does
    const panel = page.locator(".k2-lightbox-info button");
    await panel.click();
    await settled(page);
    const wide = await places();
    expect(wide.previous).toEqual(start.previous);
    expect(wide.next?.right).toBe(1440 - 12);
    await panel.click();
    await settled(page);
    expect(await places()).toEqual(start);
    await close(page);

    const alone = await load({ search: at("files=offer") });
    await shown(alone);
    expect(await alone.locator(".k2-lightbox-arrow, .k2-lightbox-strip").count()).toBe(0);
    await close(alone);
  });

  test("Tab goes through the bars as a person sees them, also with the search open", async () => {
    const page = await load({ search: at("files=offer,photo,costs&index=1&panel=closed") });
    await shown(page);
    const walk = async (from: string, last: string) => {
      await page.locator(from).focus();
      const order: string[] = [];
      for (let n = 0; n < 40; n++) {
        const bar = await page.evaluate(
          (all) => Object.entries(all).find(([, selector]) => document.activeElement?.closest(selector))?.[0] ?? "file",
          BARS,
        );
        if (order.at(-1) !== bar) order.push(bar);
        if (bar === last) break;
        await page.keyboard.press("Tab");
      }
      return order.filter((bar) => bar !== "file");
    };
    expect(await walk(".k2-lightbox-leave button", "strip")).toEqual(["close", "name", "actions", "previous", "next", "tools", "strip"]);
    await show(page, 0);
    await page.keyboard.press("Control+f");
    await page.locator('.k2-lightbox[data-search="beside"]').waitFor();
    const all = ["close", "name", "search", "actions", "previous", "next", "tools", "strip"];
    expect(await walk(".k2-lightbox-leave button", "strip")).toEqual(all);
    // where it stands below the commands it comes after them
    await page.locator(".k2-lightbox-info button").click();
    await page.setViewportSize({ width: 881, height: 900 });
    await page.locator('.k2-lightbox[data-search="below"]').waitFor();
    await settled(page);
    expect((await walk(".k2-lightbox-leave button", "previous")).slice(0, 5)).toEqual(["close", "name", "actions", "search", "previous"]);
    // on a phone it stands under the head
    await page.setViewportSize({ width: 390, height: 900 });
    await settled(page);
    expect(await walk(".k2-lightbox-name button", "strip")).toEqual(["name", "actions", "search", "strip"]);
    await close(page);
  });

  /** The buttons of the viewer without a tooltip that names them; words a button shows in full are its name. */
  const nameless = (page: Page) =>
    page.evaluate(() =>
      [...document.querySelectorAll(".k2-lightbox :is(button, a[href], [role=button], [role=tab])")].flatMap((control) => {
        // a cell shows its own value, and an entry of a menu or a notice its words
        if (
          !control.getClientRects().length ||
          control.closest(".k2-lightbox-grid, .k2-lightbox-text, [role=menu], .k2-lightbox-notice, .k2-lightbox-sheets")
        )
          return [];
        const tip = control.getAttribute("data-k2-tip") ?? control.getAttribute("title");
        const words = tip || (tip === "" ? control.getAttribute("aria-label") : "");
        return words ? [] : [control.outerHTML.slice(0, 200)];
      }),
    );
  for (const lang of ["en", "de"])
    test(`every button has a tooltip, in every state (${lang})`, async () => {
      const folder = [...ALL, "single", "broken", "chart"];
      const page = await load({ search: at(`files=${folder.join(",")}&deeds&lang=${lang}&panel=open`) });
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        for (const [position, file] of folder.entries()) {
          await show(page, position);
          expect({ file, lang, width, without: await nameless(page) }).toEqual({ file, lang, width, without: [] });
          if (file !== "offer") continue;
          await page.keyboard.press("Control+f");
          await page.locator(".k2-lightbox-search input").waitFor();
          expect(await nameless(page)).toEqual([]);
          if (width === 390) continue;
          await page.locator(".k2-lightbox-panel [role=tab]").last().click();
          await settled(page);
          expect(await nameless(page)).toEqual([]);
        }
      }
      await close(page);
    });
  /** The tooltip a person sees with the pointer on the control; `undefined` where none comes. */
  const hovered = async (page: Page, control: Locator) => {
    // away first, so the tooltip of the one before is gone
    await page.mouse.move(0, 450);
    await page.waitForFunction(() => !document.querySelector(".k2-tip:not([hidden])"));
    await control.hover({ force: true });
    const tip = page.locator(".k2-tip:not([hidden])");
    return tip.waitFor({ timeout: 3_000 }).then(
      async () => (await tip.innerText()).replaceAll("\u00a0", " "),
      () => undefined,
    );
  };
  for (const [lang, words] of [
    [
      "en",
      {
        keys: ["Close (Esc)", "Rotate clockwise (R)", "Zoom in (+)", "Zoom out (−)", "Previous file (←)", "Next file (→)", "Details (I)"],
        search: ["Previous match (Shift+Enter)", "Next match (Enter)", "Close search (Esc)", "Close details (I)"],
        find: /^Find in document \((Ctrl\+|⌘)F\)$/,
        menus: ["Switch file: ", "Sheets: "],
      },
    ],
    [
      "de",
      {
        keys: [
          "Schließen (Esc)",
          "Nach rechts drehen (R)",
          "Vergrößern (+)",
          "Verkleinern (−)",
          "Vorherige Datei (←)",
          "Nächste Datei (→)",
          "Angaben (I)",
        ],
        search: ["Voriger Treffer (Umschalt+Enter)", "Nächster Treffer (Enter)", "Suche schließen (Esc)", "Angaben schließen (I)"],
        find: /^Im Dokument suchen \((Strg\+|⌘)F\)$/,
        menus: ["Datei wechseln: ", "Blätter: "],
      },
    ],
  ] as const)
    test(`the pointer on a button brings its tooltip, for every kind of file (${lang})`, async () => {
      const names = { named: "Statement of the northern region", seasons: "Seasons.xlsx", photo: "Meadow.png", archive: "Archive.zip" };
      const folder = ["named", "seasons", "costs", "single", "list", "notes", "film", "archive", "broken", "chart", "photo"];
      const page = await load({ search: at(`files=${folder.join(",")}&deeds&lang=${lang}&panel=open`) });
      const seen = new Map<string, string>();
      for (const [position, file] of folder.entries()) {
        await show(page, position);
        if (file === "named") await page.keyboard.press("Control+f");
        await settled(page);
        const controls = page.locator(
          ".k2-lightbox :is(.k2-lightbox-head, .k2-lightbox-search, .k2-lightbox-tools, .k2-lightbox-strip, .k2-lightbox-panel-head) :is(button, a[href]), .k2-lightbox-arrow",
        );
        for (const control of await controls.all()) {
          // the same button with the same words and the same room says the same; one that is off says nothing
          const known = await control.evaluate((element) =>
            element.matches(":disabled") || !element.getClientRects().length
              ? undefined
              : [element.getAttribute("data-k2-tip"), element.textContent, element.getAttribute("aria-label"), element.clientWidth].join(
                  "|",
                ),
          );
          if (known === undefined || seen.has(known)) continue;
          const tip = await hovered(page, control);
          expect({ file, known, tip: typeof tip }).toEqual({ file, known, tip: "string" });
          seen.set(known, tip!);
        }
        const [name, sheet] = [names[file as keyof typeof names], "Deliveries of the northern region in spring and summer"];
        const tips = [...seen.values()];
        if (name) expect(tips.some((tip) => tip.startsWith(`${words.menus[0]}${name}`))).toBe(true);
        if (file === "seasons") expect(tips).toContain(`${words.menus[1]}${sheet}`);
      }
      const tips = [...seen.values()];
      for (const tip of [...words.keys, ...words.search]) expect(tips).toContain(tip);
      expect(tips.some((tip) => words.find.test(tip))).toBe(true);
      await close(page);
    }, 180_000);

  /** Where the focus is; "nowhere" once the page itself has it. */
  const focusAt = (page: Page) =>
    page.evaluate(() => {
      const active = document.activeElement;
      if (!active || !document.querySelector(".k2-lightbox")?.contains(active)) return "nowhere";
      return active.closest('[role="menu"]') ? "menu" : active.matches(".k2-lightbox-stage") ? "file" : "button";
    });
  const LOOKS = [881, 880] as const;
  const resize = async (page: Page, width: number) => {
    await page.setViewportSize({ width, height: 900 });
    await settled(page);
  };
  for (const [file, other] of [
    ["offer", "photo"],
    ["costs", "notes"],
    ["photo", "film"],
  ] as const)
    test(`the focus never falls out of the viewer when a button leaves: ${file}`, async () => {
      const page = await load({ search: at(`files=${file},${other},archive&deeds&panel=open`), width: 881 });
      await shown(page);
      if (file === "offer") {
        await page.keyboard.press("Control+f");
        await page.locator(".k2-lightbox-search input").waitFor();
      }
      for (const [from, to] of [LOOKS, [LOOKS[1], LOOKS[0]]] as const) {
        await resize(page, from);
        const controls = page.locator(
          ".k2-lightbox :is(button, a[href], input):visible:enabled:not(.k2-lightbox-grid *, .k2-lightbox-pages *, .k2-lightbox-text *)",
        );
        const count = await controls.count();
        expect(count).toBeGreaterThan(8);
        for (let n = 0; n < count; n++)
          for (const change of ["file", "width"] as const) {
            const control = controls.nth(n);
            await control.focus();
            const what = await control.evaluate((element) => element.getAttribute("aria-label") ?? element.textContent);
            if (change === "file") await show(page, 1);
            else await resize(page, to);
            expect({ from, change, what, at: await focusAt(page) }).not.toEqual({ from, change, what, at: "nowhere" });
            if (change === "file") await show(page, 0);
            else await resize(page, from);
            expect({ from, change, what, back: await focusAt(page) }).not.toEqual({ from, change, what, back: "nowhere" });
            // a file without a text to search closes the search
            if (file === "offer" && !(await page.locator(".k2-lightbox-search").count())) {
              await page.keyboard.press("Control+f");
              await page.locator(".k2-lightbox-search input").waitFor();
            }
          }
      }
      await close(page);
    }, 240_000);

  for (const [file, other, panel] of [
    ["offer", "archive", "closed"],
    ["costs", "photo", "closed"],
    ["list", "photo", "open"],
  ] as const)
    test(`an open menu keeps the focus, or gives it to the file: ${file}`, async () => {
      const page = await load({ search: at(`files=${file},${other}&deeds&panel=${panel}`), width: 881 });
      await shown(page);
      for (const [from, to] of [LOOKS, [LOOKS[1], LOOKS[0]]] as const) {
        await resize(page, from);
        const buttons = page.locator('.k2-lightbox [aria-haspopup="menu"]:not([role]):visible');
        for (let n = 0; n < (await buttons.count()); n++) {
          const button = buttons.nth(n);
          const open = async (sub: number) => {
            await button.click();
            await page.locator('[role="menu"][data-open]').first().waitFor();
            if (sub < 0) return page.keyboard.press("ArrowDown");
            await page.locator('[role="menu"] [aria-haspopup="menu"]').nth(sub).click();
            await page.locator('[role="menu"][data-open]').nth(1).waitFor();
            await page.keyboard.press("ArrowDown");
          };
          await open(-1);
          const subs = await page.locator('[role="menu"] [aria-haspopup="menu"]').count();
          await page.keyboard.press("Escape");
          await settled(page);
          // a closed menu gives the focus back to its button
          expect(await button.evaluate((element) => element === document.activeElement)).toBe(true);
          for (let sub = -1; sub < subs; sub++)
            for (const change of ["file", "width"] as const) {
              await open(sub);
              await settled(page);
              expect(await focusAt(page)).toBe("menu");
              if (change === "file") await show(page, 1);
              else await resize(page, to);
              const menus = await page.locator('[role="menu"][data-open]').count();
              const where = { from, n, sub, change, menus: menus > 0 };
              const now = await focusAt(page);
              expect({ ...where, now }).toEqual({ ...where, now: menus ? "menu" : now === "button" ? "button" : "file" });
              if (menus) {
                // the arrow keys go on in it
                await page.keyboard.press("ArrowDown");
                expect({ ...where, entry: await page.evaluate(() => document.activeElement?.getAttribute("role")) }).toEqual({
                  ...where,
                  entry: expect.stringMatching(/^menuitem/),
                });
                while (await page.locator('[role="menu"][data-open]').count()) {
                  await page.keyboard.press("Escape");
                  await settled(page);
                }
                expect({ ...where, left: await focusAt(page) }).not.toEqual({ ...where, left: "nowhere" });
              }
              expect(await page.evaluate(() => window.viewerClosed)).toBe(0);
              if (change === "file") await show(page, 0);
              else await resize(page, from);
            }
        }
      }
      await close(page);
    }, 240_000);

  test("the search keeps the focus and the marked words where it changes its place", async () => {
    const page = await load({ search: at("files=offer,photo&panel=closed"), width: 1440 });
    await shown(page);
    await page.keyboard.press("Control+f");
    const field = page.locator(".k2-lightbox-search input");
    await field.fill("Line 6 of page 1");
    await field.evaluate((input: HTMLInputElement) => input.setSelectionRange(5, 6));
    for (const width of [881, 880, 390, 881, 1440]) {
      await resize(page, width);
      const state = await field.evaluate((input: HTMLInputElement) => ({
        typing: document.activeElement === input,
        marked: [input.selectionStart, input.selectionEnd],
        value: input.value,
      }));
      expect({ width, ...state }).toEqual({ width, typing: true, marked: [5, 6], value: "Line 6 of page 1" });
    }
    await close(page);
  });

  for (const [where, options] of [
    ["over a wide window", { search: "files=form,photo" }],
    ["on a phone", { search: "files=form,photo", width: 390, phone: true }],
    ["in a page", { search: "files=form,photo&embedded" }],
  ] as const)
    test(`a layer that closes in the viewer gives the focus back to its own button ${where}`, async () => {
      const page = await load({ ...options, search: at(options.search) });
      await shown(page);
      const names = await page.locator("[data-control]").evaluateAll((all) => all.map((box) => (box as HTMLElement).dataset.control!));
      expect(names).toHaveLength(8);
      const layer = page.locator(
        ":is([role=menu], [role=listbox], [role=dialog], [role=grid], dialog:not(.k2-lightbox), .k2b-anchored-popover, .k2b-emoji-picker-popover):visible",
      );
      for (const name of names) {
        await page
          .locator(`[data-control="${name}"] ${name === "select" ? "input" : "button"}:visible`)
          .last()
          .focus();
        await page.keyboard.press(name === "select" ? "ArrowDown" : "Enter");
        await layer
          .first()
          .waitFor({ timeout: 5_000 })
          .catch((error: unknown) => {
            throw new AggregateError([error], `${name} did not open`);
          });
        await settled(page);
        await page.keyboard.press("Escape");
        await layer.first().waitFor({ state: "hidden" });
        await settled(page);
        const focus = await page.evaluate(() => {
          const active = document.activeElement;
          return active?.closest<HTMLElement>("[data-control]")?.dataset.control ?? `${active?.tagName}.${active?.className}`;
        });
        const closed = await page.evaluate(() => window.viewerClosed);
        expect({ where, name, focus, closed }).toEqual({ where, name, focus: name, closed: 0 });
      }
      await close(page);
    });

  test("a person who left a viewer in a page keeps the focus elsewhere", async () => {
    const page = await load({ search: at("files=photo,archive&embedded") });
    await shown(page);
    await page.locator(".k2-lightbox-tools button").first().focus();
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await show(page, 1);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await close(page);
  });

  test("the keys stand in the tooltips", async () => {
    const page = await load({ search: at("files=offer,photo") });
    await shown(page);
    const tips = await page
      .locator(".k2-lightbox [data-k2-tip]")
      .evaluateAll((all) => all.map((control) => control.getAttribute("data-k2-tip") ?? ""));
    for (const key of ["(Esc)", "(←)", "(→)", "(R)", "(+)", "(−)"]) expect(tips.filter((tip) => tip.endsWith(key))).toHaveLength(1);
    // the button of the panel, and the one in it that closes it
    expect(tips.filter((tip) => tip.endsWith("(I)"))).toHaveLength(2);
    expect(tips.some((tip) => /^Find in document \((Ctrl\+|⌘)F\)$/.test(tip))).toBe(true);
    await close(page);
  });

  test("a table stands between the bars to all four ends of it", async () => {
    for (const [file, last] of [
      ["costs", "Z200"],
      ["list", "AD300"],
    ] as const)
      for (const width of [1440, 881]) {
        const page = await load({ search: at(`files=${file},photo`), width });
        await shown(page);
        const { panel: _, ...around } = await bars(page);
        const card = (await boxes(page, [".k2-lightbox-table"]))[".k2-lightbox-table"]!;
        for (const [name, bar] of Object.entries(around)) if (bar) expect({ name, apart: apart(card, bar) }).toEqual({ name, apart: true });
        const grid = page.locator(".k2-lightbox-grid");
        for (const [x, y] of [
          [0, 0],
          [1e6, 0],
          [1e6, 1e6],
          [0, 1e6],
        ] as const) {
          await grid.evaluate((element, to) => element.scrollTo(to[0], to[1]), [x, y] as const);
          await settled(page);
          // the head and the numbers of the rows stay in sight, and the corner cell of this end stands in the card in full
          const ends = await grid.evaluate((element) => {
            const view = element.getBoundingClientRect();
            const inside = (box: DOMRect) =>
              box.left >= view.left - 0.5 && box.right <= view.right + 0.5 && box.top >= view.top - 0.5 && box.bottom <= view.bottom + 0.5;
            const rows = [...element.querySelectorAll(".k2-lightbox-row")].filter((row) =>
              inside(new DOMRect(view.left, row.getBoundingClientRect().top, 1, 20)),
            );
            return {
              head: inside(element.querySelector("thead tr > :nth-child(1)")!.getBoundingClientRect()),
              first: element.scrollTop === 0,
              end: Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop) < 1.5,
              rows: rows.length,
            };
          });
          expect({ file, x, y, head: ends.head, there: y ? ends.end : ends.first }).toEqual({ file, x, y, head: true, there: true });
          expect(ends.rows).toBeGreaterThan(10);
        }
        // the last cell is one a person can press
        await grid.evaluate((element) => element.scrollTo(1e6, 1e6));
        await settled(page);
        const corner = await grid.evaluate((element) => {
          const cells = [...element.querySelectorAll<HTMLElement>(".k2-lightbox-row:last-of-type button")];
          const cell = cells.at(-1)!;
          const box = cell.getBoundingClientRect();
          return { top: document.elementFromPoint(box.right - 6, box.bottom - 6) === cell, words: cell.textContent };
        });
        expect({ file, last, ...corner }).toEqual({ file, last, top: true, words: file === "costs" ? "Z200 of 1" : "R300 C30" });
        await close(page);
      }
  });

  test("the sheets of a workbook stand in the bar of the tools", async () => {
    const page = await load({ search: at("files=costs,single") });
    await shown(page);
    await page.locator(".k2-lightbox-tabs").waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Sheets" }).click();
    await choose(page, "Pine");
    expect(await page.locator(".k2-lightbox-row button").first().textContent()).toBe("A1 of 2");
    expect(await page.locator(".k2-lightbox-sheet-name b").textContent()).toBe("Pine");
    await page.evaluate(() => window.showFile(1));
    await page.locator(".k2-lightbox-sheet-name", { hasText: "Stock" }).waitFor();
    expect(await page.locator(".k2-lightbox-tools button").count()).toBe(0);
    await close(page);
  });

  test("what a person goes to stops between the bars", async () => {
    // links by Tab, down and back up
    const notes = await load({ search: at("files=notes,photo"), height: 500 });
    await shown(notes);
    await notes.locator(".k2-lightbox-text a").first().focus();
    const free = () =>
      notes.evaluate(() => {
        const box = document.activeElement!.getBoundingClientRect();
        // the bars end at 56 px and start again at 444 px, and the ring of the focus takes 4 px of what is between them
        return { link: document.activeElement!.matches(".k2-lightbox-text a"), top: box.top >= 60, bottom: box.bottom <= 440 };
      });
    for (let n = 0; n < 45; n++) {
      await notes.keyboard.press("Tab");
      await settled(notes);
      expect(await free()).toEqual({ link: true, top: true, bottom: true });
    }
    for (let n = 0; n < 40; n++) {
      await notes.keyboard.press("Shift+Tab");
      await settled(notes);
      expect(await free()).toEqual({ link: true, top: true, bottom: true });
    }
    await close(notes);

    const page = await load({ search: at("files=long,photo&panel=open") });
    await shown(page);
    const sheet = (n: number) =>
      page.locator(`[data-pdf-page="${n}"]`).evaluate((element) => Math.round(element.getBoundingClientRect().top));
    // a page from the panel and from the field
    await page.locator('.k2-lightbox-pages [data-page="3"]').click();
    await settled(page);
    expect(await sheet(3)).toBe(68);
    await page.locator(".k2-lightbox-jump").fill("120");
    await page.locator(".k2-lightbox-jump").press("Enter");
    await settled(page);
    expect(await sheet(119)).toBe(68);
    await page.keyboard.press("PageDown");
    await settled(page);
    expect(await sheet(120)).toBe(68);
    // the matches of the search, one after another
    await page.keyboard.press("Home");
    await page.keyboard.press("Control+f");
    await page.locator(".k2-lightbox-search input").fill("Line 6 of page 1");
    await page.locator(".k2-lightbox-search [role=status]", { hasText: "1 / " }).waitFor();
    for (let n = 0; n < 6; n++) {
      const match = await page.evaluate(() => {
        const [range] = CSS.highlights.get("k2-lightbox-current-match") ?? [];
        if (!(range instanceof Range)) return;
        const { top, bottom } = range.getBoundingClientRect();
        return { top, bottom };
      });
      expect(match?.top).toBeGreaterThanOrEqual(68);
      expect(match?.bottom).toBeLessThanOrEqual(832);
      await page.keyboard.press("Enter");
    }
    await close(page);
  });

  for (const width of [881, 1024, 1440])
    test(`a long name, many commands and an open search all have their room at ${width} px`, async () => {
      for (const [lang, panel, extra] of [
        ["de", "open", "&deeds"],
        ["en", "closed", "&deeds"],
        ["de", "open", "&bare"],
      ] as const) {
        const page = await load({ search: at(`files=named,photo,costs&count=120&lang=${lang}&panel=${panel}${extra}`), width });
        await shown(page);
        const where = { width, lang, panel, extra };
        expect({ ...where, over: crossings(await bars(page)) }).toEqual({ ...where, over: [] });
        const { name } = await bars(page);
        await page.keyboard.press("Control+f");
        await page.locator(".k2-lightbox-search input").fill("Line");
        await settled(page);
        const open = await bars(page);
        expect({ ...where, over: crossings(open) }).toEqual({ ...where, over: [] });
        expect(open.search?.height).toBe(44);
        expect(open.search!.width).toBeGreaterThanOrEqual(220);
        // the name keeps room for some letters, and gets all of it back
        const letters = await page.locator(".k2-lightbox-name b").evaluate((element) => element.getBoundingClientRect().width);
        expect(letters).toBeGreaterThanOrEqual(50);
        const input = await page.locator(".k2-lightbox-search input").evaluate((field) => field.getBoundingClientRect().width);
        expect(input).toBeGreaterThanOrEqual(50);
        await page.keyboard.press("Escape");
        await settled(page);
        expect((await bars(page)).name).toEqual(name);
        await close(page);
      }
    });

  test("a wide window and a phone show the same page, scale, turn and search", async () => {
    const page = await load({ search: at("files=long,photo&panel=open"), width: 881 });
    await shown(page);
    await page.locator(".k2-lightbox-panel [role=tab]").last().click();
    await page.locator('.k2-lightbox-actions button[aria-label="Find in document"]').click();
    await page.locator(".k2-lightbox-search input").fill("page 40");
    await page.locator(".k2-lightbox-search [role=status]", { hasText: "1 / " }).waitFor();
    for (let n = 0; n < 3; n++) await page.keyboard.press("Enter");
    await page.locator(".k2-lightbox-search [role=status]", { hasText: "4 / " }).waitFor();
    await page.locator(".k2-lightbox-tools").getByRole("button", { name: "Zoom in" }).click();
    await page.locator(".k2-lightbox-tools").getByRole("button", { name: "Rotate clockwise" }).click();
    await page.locator(".k2-lightbox-search input").focus();
    await settled(page);
    const reading = () =>
      page.evaluate(() => {
        const view = document.querySelector(".k2-lightbox-pdf")!.getBoundingClientRect();
        const middle = view.top + view.height / 2;
        const sheet = [...document.querySelectorAll<HTMLElement>("[data-pdf-page]")].find(
          (each) => each.getBoundingClientRect().bottom >= middle,
        )!;
        const field = document.querySelector<HTMLInputElement>(".k2-lightbox-search input");
        return {
          page: sheet.dataset.pdfPage,
          width: sheet.style.width,
          turn: /rotate\(\w+\)/.exec(sheet.querySelector<HTMLElement>(".k2-lightbox-pdf-turn")!.style.transform)?.[0],
          search: field?.value,
          hits: document.querySelector(".k2-lightbox-search [role=status]")?.textContent,
          typing: document.activeElement === field,
          file: window.shownIndex(),
        };
      });
    const wide = await reading();
    expect(wide).toMatchObject({ page: "39", turn: "rotate(90deg)", search: "page 40", typing: true, file: 0 });
    for (let n = 0; n < 2; n++) {
      await page.setViewportSize({ width: 880, height: 900 });
      await settled(page);
      expect(await page.locator(".k2-lightbox").getAttribute("data-floating")).toBeNull();
      expect(await reading()).toEqual(wide);
      await page.setViewportSize({ width: 881, height: 900 });
      await settled(page);
      expect(await page.locator(".k2-lightbox").getAttribute("data-floating")).toBe("");
      expect(await reading()).toEqual(wide);
      expect(await page.locator('.k2-lightbox-panel [role=tab][aria-selected="true"]').textContent()).toBe("Details");
    }
    await close(page);
  });

  test("a document at its beginning stays there when the window changes its look", async () => {
    const page = await load({ search: at("files=offer,photo"), width: 880 });
    await shown(page);
    const top = () =>
      page
        .locator('[data-pdf-page="0"]')
        .evaluate((element) =>
          Math.round(element.getBoundingClientRect().top - element.closest(".k2-lightbox-pdf")!.getBoundingClientRect().top),
        );
    expect(await top()).toBe(10);
    await page.setViewportSize({ width: 881, height: 900 });
    await settled(page);
    expect(await top()).toBe(68);
    await page.setViewportSize({ width: 880, height: 900 });
    await settled(page);
    expect(await top()).toBe(10);
    await close(page);
  });

  test("a video plays on while the window changes its look", async () => {
    const page = await load({ search: at("files=film,photo"), width: 881 });
    await shown(page);
    const kept = await page.locator("video").evaluateHandle((video: HTMLVideoElement) => {
      video.muted = true;
      video.loop = true;
      return video.play().then(
        () => video,
        () => video,
      );
    });
    const playing = await kept.evaluate((video) => !video.paused);
    for (const width of [880, 881, 880]) {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      expect(await kept.evaluate((video) => ({ there: video.isConnected, plays: !video.paused }))).toEqual({ there: true, plays: playing });
    }
    await close(page);
  });

  test("a file between the bars fits in a window 420 px high", async () => {
    const page = await load({ search: at("deeds"), width: 1024, height: 420 });
    for (const [position, file] of ALL.entries()) {
      await show(page, position);
      expect({ file, over: crossings(await bars(page)) }).toEqual({ file, over: [] });
    }
    await close(page);
  });

  for (const width of [881, 1024, 1440])
    test(`a long name of a file and of a sheet end in their bar, with the arrow of the menu, at ${width} px`, async () => {
      for (const size of ["100%", "200%"]) {
        const page = await load({
          search: at("files=seasons,named&deeds&lang=de&panel=open"),
          width,
          before: (page) => page.addStyleTag({ content: `html { font-size: ${size} }` }),
        });
        for (const [position, bar] of [
          [0, ".k2-lightbox-sheet-name"],
          [1, ".k2-lightbox-name"],
        ] as const) {
          await show(page, position);
          const ends = await page.locator(`${bar} > button`).evaluate((button) => {
            const surface = button.closest(".k2-overlay-surface")!.getBoundingClientRect();
            const arrow = button.querySelector(":scope > .k2-icon")!.getBoundingClientRect();
            const words = button.querySelector("b")!;
            const top = document.elementFromPoint(arrow.left + arrow.width / 2, arrow.top + arrow.height / 2);
            return {
              button: button.getBoundingClientRect().right <= surface.right - 3.5,
              arrow: arrow.width > 8 && arrow.right <= surface.right - 4 && button.contains(top),
              // it is cut with dots, and still shows some letters
              cut: getComputedStyle(words.scrollWidth > words.clientWidth ? words : words.parentElement!).textOverflow,
              letters: words.getBoundingClientRect().width > 40,
            };
          });
          expect({ size, bar, ...ends }).toEqual({ size, bar, button: true, arrow: true, cut: "ellipsis", letters: true });
        }
        await close(page);
      }
    });

  test("twice the text size and long names of sheets leave every bar its room", async () => {
    for (const width of [881, 1440]) {
      const page = await load({
        search: at("files=seasons,offer,photo&count=120&deeds&lang=de&panel=open"),
        width,
        before: (page) => page.addStyleTag({ content: "html { font-size: 200% }" }),
      });
      for (const position of [0, 1, 2]) {
        await show(page, position);
        const found = await bars(page);
        expect({ width, position, over: crossings(found) }).toEqual({ width, position, over: [] });
        for (const bar of [found.actions, found.tools, found.strip]) expect(bar?.height).toBe(44);
        expect(found.strip!.left).toBe(12 + 352 + 8);
      }
      await close(page);
    }
  });

  // only Chromium can show a page in forced colors here
  test.skipIf(process.env.TEST_BROWSER === "webkit")("forced colors keep the edge of every bar and mark the shown file", async () => {
    const page = await load({ search: at("files=offer,photo,costs"), context: { forcedColors: "active" } });
    await shown(page);
    await page.keyboard.press("Control+f");
    await page.locator(".k2-lightbox-search input").waitFor();
    const edges = await page.evaluate(
      (selectors) =>
        selectors.flatMap((selector) => {
          const bar = document.querySelector(selector);
          if (!bar) return [];
          const { outlineStyle, outlineWidth, borderTopStyle, borderTopWidth } = getComputedStyle(bar);
          const edge = (style: string, width: string) => style !== "none" && Number.parseFloat(width) >= 1;
          return [{ selector, edge: edge(outlineStyle, outlineWidth) || edge(borderTopStyle, borderTopWidth) }];
        }),
      Object.values(BARS),
    );
    expect(edges.length).toBeGreaterThan(7);
    expect(edges.filter(({ edge }) => !edge)).toEqual([]);
    const [current, other] = await page
      .locator(".k2-lightbox-thumb")
      .evaluateAll((all) =>
        all.map((thumb) => [
          getComputedStyle(thumb).outlineStyle,
          getComputedStyle(thumb).boxShadow,
          getComputedStyle(thumb).backgroundColor,
        ]),
      );
    expect(current).not.toEqual(other);
    await close(page);
  });

  test("a viewer in a page has the bars while it fills the window, and gives the focus back", async () => {
    const page = await load({ search: at("files=offer,photo&embedded") });
    await shown(page);
    expect(await page.locator(".k2-lightbox").getAttribute("data-floating")).toBeNull();
    await page.locator(".k2-lightbox-size button").click();
    await page.locator(".k2-lightbox[data-floating]").waitFor();
    await settled(page);
    const { close: leave, actions } = await bars(page);
    expect(leave).toMatchObject({ left: 12, top: 12, height: 44 });
    expect(actions?.top).toBe(12);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Restore size");
    await page.keyboard.press("Escape");
    await page.locator(".k2-lightbox:not([data-floating])").waitFor();
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest(".k2-lightbox-size")))).toBe(true);
    await close(page);
  });

  test("a press beside a table closes, and one in it does not", async () => {
    const page = await load({ search: at("files=costs,photo&panel=closed") });
    await shown(page);
    await page.locator(".k2-lightbox-row button").nth(5).click();
    expect(await page.evaluate(() => window.viewerClosed)).toBe(0);
    await page.mouse.click(1000, 34);
    expect(await page.evaluate(() => window.viewerClosed)).toBe(1);
    await close(page);
  });

  /** The least contrast of the words and signs in the bars when all behind the glass is black, and when it is white. */
  const contrasts = (page: Page) =>
    page.evaluate(
      (selectors) => {
        const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
        const over = (ground: string, ...colors: string[]) => {
          for (const color of [ground, ...colors]) {
            canvas.fillStyle = color;
            canvas.fillRect(0, 0, 1, 1);
          }
          const [r = 0, g = 0, b = 0] = [...canvas.getImageData(0, 0, 1, 1).data].map((value) => {
            const part = value / 255;
            return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const found: { what: string; ratio: number; least: number }[] = [];
        for (const selector of selectors)
          for (const bar of document.querySelectorAll(selector))
            for (const part of bar.querySelectorAll("*")) {
              const sign = part.matches(".k2-icon");
              const words = [...part.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
              // the count and the numbers of the files, and signs that carry the color of their type, count as signs
              if ((!sign && !words) || !part.getClientRects().length || part.closest("[aria-disabled], :disabled, .k2-lightbox-page"))
                continue;
              const pressed = part.closest("[aria-pressed=true], [aria-current=true], [aria-expanded=true]");
              const layers = [getComputedStyle(bar).backgroundColor, ...(pressed ? [getComputedStyle(pressed).backgroundColor] : [])];
              for (const ground of ["#000", "#fff"]) {
                const [below, above] = [over(ground, ...layers), over(ground, ...layers, getComputedStyle(part).color)];
                const ratio = (Math.max(below, above) + 0.05) / (Math.min(below, above) + 0.05);
                found.push({
                  what: `${selector} ${part.className || part.tagName} over ${ground}`,
                  ratio: Math.round(ratio * 100) / 100,
                  least: sign ? 3 : 4.5,
                });
              }
            }
        return found;
      },
      Object.values(BARS).filter((selector) => selector !== BARS.panel),
    );
  for (const dark of [false, true])
    test(`the bars are readable over white paper and a dark photo in the ${dark ? "dark" : "light"} theme`, async () => {
      const page = await load({ search: at("files=offer,photo,costs,film,archive&deeds&count=12"), dark });
      await shown(page);
      await page.keyboard.press("Control+f");
      await page.locator(".k2-lightbox-search input").fill("Line");
      await page.locator(".k2-lightbox-search [role=status]", { hasText: "1 / " }).waitFor();
      for (const selector of Object.values(BARS).filter((bar) => bar !== BARS.panel))
        expect(await page.locator(`${selector}:not(.k2-overlay-surface)`).count()).toBe(0);
      const found = await contrasts(page);
      expect(found.length).toBeGreaterThan(40);
      expect(found.filter(({ ratio, least }) => ratio < least)).toEqual([]);
      await close(page);
    });

  test("the bars are solid for a person who asks for more contrast", async () => {
    const page = await load({ search: at("files=offer,photo"), context: { contrast: "more" } });
    await shown(page);
    const looks = await page.evaluate(
      (selectors) =>
        selectors.flatMap((selector) => {
          const bar = document.querySelector(selector);
          return bar ? [[getComputedStyle(bar).backgroundColor, getComputedStyle(bar).backdropFilter]] : [];
        }),
      Object.values(BARS),
    );
    for (const [ground, filter] of looks) {
      expect(ground).not.toMatch(/\/ 0\.|rgba\(/);
      expect(filter).toBe("none");
    }
    await close(page);
  });
});

describe("the viewer on a phone (#6893)", () => {
  for (const width of [390, 360])
    test(`one strip with the files stands at the bottom at ${width} px`, async () => {
      const page = await load({ width, phone: true });
      for (const [position, file] of ALL.entries()) {
        await show(page, position);
        const { strip } = await bars(page);
        expect(strip).toMatchObject({ left: 0, right: width, bottom: 844 });
        const stage = (await boxes(page, [".k2-lightbox-stage"]))[".k2-lightbox-stage"]!;
        expect({ file, bottom: stage.bottom }).toEqual({ file, bottom: strip!.top });
        expect(await page.locator(".k2-lightbox-arrow, .k2-lightbox-tools").count()).toBe(0);
        await page.locator(".k2-lightbox-tabs[data-sheets]").waitFor({ state: "hidden" });
        expect(await page.evaluate(() => document.querySelector(".k2-lightbox-head")!.scrollWidth)).toBeLessThanOrEqual(width);
      }
      await close(page);
    });

  test("page, scale, fit and turn stand in the menu", async () => {
    const page = await load({ search: at("files=offer,photo,costs"), width: 390, phone: true });
    await shown(page);
    const across = () => page.locator('[data-pdf-page="0"]').evaluate((element) => Math.round(element.getBoundingClientRect().width));
    const fitted = await across();
    await more(page);
    await choose(page, "Scale", "200 %");
    await settled(page);
    expect(await across()).toBeGreaterThan(fitted);
    await more(page);
    await choose(page, "Scale", "Fit width");
    await settled(page);
    expect(await across()).toBe(fitted);
    await more(page);
    await choose(page, "Rotate clockwise");
    await settled(page);
    expect(await page.locator(".k2-lightbox-pdf-turn").first().getAttribute("style")).toContain("rotate(90deg)");
    // the pages open in the panel from below, and one of them leads there
    await more(page);
    await choose(page, "Pages");
    await page.locator('.k2-lightbox-below .k2-lightbox-pages [data-page="2"]').click();
    await page.locator(".k2-lightbox-below").waitFor({ state: "hidden" });
    await more(page);
    await page.getByRole("menuitem", { name: "Pages" }).filter({ hasText: "3 / 3" }).waitFor();
    await page.keyboard.press("Escape");
    // a photo has no pages, a workbook its sheets
    await page.evaluate(() => window.showFile(1));
    await shown(page);
    await more(page);
    expect(await page.getByRole("menuitem", { name: "Pages" }).count()).toBe(0);
    expect(await page.getByRole("menuitem", { name: "Scale" }).count()).toBe(1);
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.showFile(2));
    await shown(page);
    await more(page);
    await choose(page, "Sheets", "Larch");
    expect(await page.locator(".k2-lightbox-row button").first().textContent()).toBe("A1 of 3");
    await close(page);
  });

  test("a small sign names the page while a person scrolls, for the eyes alone", async () => {
    const page = await load({ search: at("files=offer,photo"), width: 390, phone: true });
    await shown(page);
    const sign = page.locator(".k2-lightbox-sign");
    expect(await sign.count()).toBe(0);
    // the document moves by itself: no sign
    await page.locator(".k2-lightbox-pdf").evaluate((area) => area.scrollTo(0, 100));
    await settled(page);
    expect(await sign.count()).toBe(0);
    const scroll = (top: number) =>
      page.locator(".k2-lightbox-pdf").evaluate((area, to) => {
        area.dispatchEvent(new Event("touchmove", { bubbles: true }));
        area.scrollTo(0, to);
      }, top);
    await scroll(400);
    await sign.filter({ hasText: "2 / 3" }).waitFor();
    expect(await sign.getAttribute("aria-hidden")).toBe("true");
    expect(await sign.evaluate((element) => element.closest("[aria-live], [role=status]"))).toBeNull();
    await sign.waitFor({ state: "detached" });
    await close(page);
  });
});

if (shots)
  describe("pictures of the viewer", () => {
    const kinds = ["photo", "offer", "costs", "list", "notes", "film", "archive", "broken"];
    const widths = (process.env.LIGHTBOX_WIDTHS ?? "1440,390").split(",").map(Number);
    for (const width of widths)
      for (const kind of kinds)
        test.concurrent(`${kind} at ${width} px`, async () => {
          const page = await load({ search: at(`files=${[...new Set([kind, ...kinds])].join(",")}`), width, phone: width < 500 });
          await shown(page);
          await page.screenshot({ path: `${shots}/${kind}-${width}.png` });
          await close(page);
        });
    for (const width of [1440, 1000, 700, 390])
      for (const kind of ["photo", "offer", "costs"])
        test.concurrent(`${kind} in a page at ${width} px`, async () => {
          for (const compact of ["", "&compact"]) {
            const page = await load({ search: at(`embedded&files=${kind},photo,offer${compact}`), width });
            await shown(page);
            await page.screenshot({ path: `${shots}/embedded-${kind}${compact ? "-compact" : ""}-${width}.png` });
            await close(page);
          }
        });
    for (const kind of ["night", "offer", "costs"])
      test.concurrent(`${kind} in the dark`, async () => {
        const page = await load({ search: at(`files=${kind},photo,offer`), dark: true });
        await shown(page);
        await page.screenshot({ path: `${shots}/dark-${kind}-1440.png` });
        await close(page);
      });
  });
