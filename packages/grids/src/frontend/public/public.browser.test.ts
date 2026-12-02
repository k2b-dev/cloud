import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { receptionStylesheet, renderReceptionFrame } from "../../../../../tests/fixtures/reception-frame";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../ui/test/browser";

// The public document share and the public form on v2, in a real browser: the v2 rules hold at 1440, 1024 and 390 px
// for the plain and the worst case, and a link that no longer works says so without its task. The test stands in for
// the server: the pages answer from invented data. The shared document stands in the real Empfang frame
// (`MinimalLayout ui="v2" reception={{ width: "document" }}`), drawn here on the server as the page draws it.
const ui = resolve(import.meta.dir, "../../../../ui");
const origin = "https://cloud.example.test";
const shots = process.env.GRIDS_PUBLIC_SHOTS;

const frame = await renderReceptionFrame();
// Grids' colour on the page's body, as the page sets it from the app's accent (#008f4c)
const appAccent = frame.bodyStyle("#008f4c");

/** The Empfang frame of the shared document as the server sends it, with `#root` as the column's content. */
const reception = (address: string) =>
  frame.html({
    url: new URL(address, origin).href,
    operator: address.includes("?worst") ? "Fahrradwerkstatt Kern & Solberg – Reparatur, Verleih und Ersatzteile" : "Werkstatt Kern",
    reception: { width: "document" },
    legalLinks: [
      { label: "Impressum", href: "/impressum" },
      { label: "Datenschutz", href: "/datenschutz" },
      { label: "Nutzungsbedingungen", href: "/nutzungsbedingungen" },
    ],
  });

/** The harness as the page loads it: an ES module and its chunks by address, split as an app's islands ship. */
const buildHarness = async (): Promise<{ entry: string; scripts: Map<string, string> }> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "public.browser-harness.tsx")],
    target: "browser",
    // as islands ship: an ES module whose on-demand parts are chunks of their own (an IIFE bundle left a
    // lazily-read Cloud contract unset when Grids read it through the barrel)
    format: "esm",
    splitting: true,
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-grids-public-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Grids public harness build failed");
  const scripts = new Map<string, string>();
  for (const output of build.outputs) scripts.set(`/${output.path.replace(/^\.\//, "")}`, await output.text());
  const entry = [...scripts.keys()].find((path) => path.includes("public.browser-harness"));
  if (!entry) throw new Error("the Grids public harness has no entry");
  return { entry, scripts };
};

const buildCss = async (entry: string): Promise<string> => {
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", resolve(import.meta.dir, "../../../../cloud")))).default;
  const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}`);
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
// Core's v2.css (`MinimalLayout ui="v2"` links it alone, the Empfang frame included) and Grids' sheet
let receptionCss: string;
let harness: Awaited<ReturnType<typeof buildHarness>>;
let icons: { css: string; font: string };
// the real type of Cloud (IBM Plex) instead of the system fallback, so the pictures count as evidence
let plex: { css: string; dir: string };
beforeAll(async () => {
  harness = await buildHarness();
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
  const plexCss = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/plex.css"));
  plex = { css: (await Bun.file(plexCss).text()).replaceAll("./fonts/", "/fonts/"), dir: join(plexCss, "..", "fonts") };
  css = [
    "@layer properties, theme, base, components, utilities;",
    await buildCss(resolve(import.meta.dir, "../../../../../styles.css")),
    await buildCss(resolve(import.meta.dir, "../../styles/app.css")),
    readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8"),
  ].join("\n");
  receptionCss = [
    "@layer properties, theme, base, components, utilities;",
    await buildCss(receptionStylesheet),
    await buildCss(resolve(import.meta.dir, "../../styles/app.css")),
  ].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  frame.restore();
});

type View = { width: number; height: number; touch: boolean; name: string };
const views: View[] = [
  { width: 1440, height: 900, touch: false, name: "1440" },
  { width: 1024, height: 768, touch: false, name: "1024" },
  { width: 390, height: 844, touch: true, name: "390" },
];

const page = (address: string) => {
  const head =
    // the title the server sets from the file or the form (page.title)
    `<!doctype html><html lang="de" class="light"><head><meta charset="utf-8"><title>RE-2026-0182.pdf</title>` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/plex.css"><link rel="stylesheet" href="${origin}/tabler-icons.css">`;
  const script = `<script type="module" src="${harness.entry}"></script>`;
  // the shared document: Core's v2.css and Grids' sheet, the body a v2 scope in Grids' colour, as the page sends it
  if (address.includes("/documents/"))
    return (
      `${head}<style>${receptionCss}</style></head>` +
      `<body class="k2b-ui k2-ui app-accent-scope" style="${appAccent}">${reception(address)}${script}</body></html>`
    );
  return (
    `${head}<style>${css}</style><style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
    `<body class="k2b-ui"><div id="root"></div>${script}</body></html>`
  );
};

const open = async (view: View, address: string) => {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith("/share/"))
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: page(url.pathname + url.search) });
    const script = harness.scripts.get(url.pathname);
    if (script !== undefined) return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: script });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    if (url.pathname === "/plex.css") return route.fulfill({ contentType: "text/css", body: plex.css });
    if (url.pathname.startsWith("/fonts/")) return route.fulfill({ path: join(plex.dir, url.pathname.slice("/fonts/".length)) });
    if (url.pathname === "/api/grids/forms/public/frm_test/submit" && route.request().method() === "POST") {
      submissions.push(route.request().postDataJSON());
      return route.fulfill({ status: submitAnswer.status, json: submitAnswer.json });
    }
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await tab.goto(`${origin}${address}`);
  await tab.evaluate(() => document.fonts.ready);
  await settled(tab);
  return { context, tab, errors };
};

/** What the form's submit answers, and what the page sent to it. */
let submitAnswer: { status: number; json: unknown } = { status: 200, json: {} };
const submissions: unknown[] = [];

const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `${name}.png`) });
};

describe("the public pages of Grids on v2", () => {
  for (const [name, address] of [
    ["document", "/share/grids/documents/gdl_test"],
    ["document-worst", "/share/grids/documents/gdl_test?worst"],
    ["document-today", "/share/grids/documents/gdl_test?today"],
    ["document-gone", "/share/grids/documents/gone"],
    ["form", "/share/grids/forms/frm_test"],
    ["form-worst", "/share/grids/forms/frm_test?worst"],
    ["form-gone", "/share/grids/forms/gone"],
  ] as const)
    test(`${name} keeps the v2 rules at 1440, 1024 and 390 px`, async () => {
      for (const view of views) {
        const { context, tab, errors } = await open(view, address);
        try {
          await shoot(tab, `grids-public-${name}-light-${view.name}`);
          await tab.mouse.move(0, 0);
          // the form stands in its workspace and is outlined as v2 parts; the shared document is the Empfang frame's
          // column content, without v2 structure to outline: the frame is measured, the ported content (like a
          // Canvas) is free
          if (name.startsWith("document")) {
            // The reception plate has its own approved type scale. Core tests it separately; measure this task column.
            const frame = await measureV2Layout(tab, { root: ".minimal-reception-task", skip: "[data-k2-canvas], .gp-pubdoc" });
            expect(frame.problems).toEqual([]);
          } else {
            const outline = await describeV2Page(tab, "#root");
            expect(outline.includes("Problems (") ? outline : "").toBe("");
            expect((await measureV2Layout(tab, { root: "[data-k2-workspace]" })).problems).toEqual([]);
          }
          expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
          if (name === "form") {
            const required = tab.getByRole("textbox", { name: "Name *", exact: true });
            expect(await required.getAttribute("required")).not.toBeNull();
            const label = tab.locator('[data-grids-form-field="F1"] .gp-pub-req');
            expect(await label.textContent()).toBe(" *");
            await settled(tab);
            expect(
              await label.evaluate((mark) => {
                const reference = document.createElement("span");
                reference.style.color = "var(--k2-bad)";
                mark.append(reference);
                const matches = getComputedStyle(mark).color === getComputedStyle(reference).color;
                reference.remove();
                return matches;
              }),
            ).toBe(true);
            if (view.width === 390) {
              const phoneInput = await required.evaluate((input) => ({
                height: input.closest('[data-k2-part="Input"]')?.getBoundingClientRect().height,
                fontSize: Number.parseFloat(getComputedStyle(input).fontSize),
              }));
              expect(phoneInput).toEqual({ height: 44, fontSize: 16 });
            }
          }
          // a link that no longer works offers no download and no form
          if (name.endsWith("-gone")) expect(await tab.locator("a[href*='/download'], form").count()).toBe(0);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }, 90_000);

  test("the document stands in the Empfang frame: the operator's plate, a column of 640 px, the wash and the footer", async () => {
    for (const view of views) {
      const { context, tab, errors } = await open(view, "/share/grids/documents/gdl_test");
      try {
        const found = await tab.evaluate(() => {
          const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
          return {
            column: box(".minimal-reception-col")?.width,
            content: box(".gp-pubdoc")?.width,
            house: document.querySelector(".minimal-reception-house")?.textContent,
            wash: getComputedStyle(document.querySelector("main[data-reception='document']")!, "::before").backgroundImage,
            footer: document.querySelectorAll("footer[data-reception] nav a").length,
            previewRowBackground: getComputedStyle(document.querySelector('.gp-pub-a4 [data-line="row"]')!).backgroundColor,
          };
        });
        expect(found.column).toBe(Math.min(640, view.width - 32));
        // the content fills the column, with no width or edge of its own
        expect(found.content).toBe(found.column);
        expect(found.house).toBe("Werkstatt Kern");
        expect(found.wash).toContain("linear-gradient");
        expect(found.footer).toBe(3);
        // The illustration has two separated columns; a row background must not paint over their gap.
        expect(found.previewRowBackground).toBe("rgba(0, 0, 0, 0)");
        // one page title: the file's name (the plate names the house, not a heading)
        expect(await tab.locator("h1").allTextContents()).toEqual(["RE-2026-0182.pdf"]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("the pages stand in their column with the one action, across the column on the phone", async () => {
    for (const [address, action] of [
      ["/share/grids/documents/gdl_test", "Herunterladen"],
      ["/share/grids/forms/frm_test", "Absenden"],
    ] as const) {
      for (const view of [views[0]!, views[2]!]) {
        const { context, tab, errors } = await open(view, address);
        try {
          // the form's reading column of 680 px; the document's the Empfang frame's of 640 px
          const column = await tab.locator(address.includes("/documents/") ? ".gp-pubdoc" : ".gp-pub-col").boundingBox();
          if (address.includes("/documents/")) expect(column?.width).toBe(view.width >= 768 ? 640 : view.width - 32);
          else expect(column?.width).toBe(view.width >= 768 ? 680 : view.width);
          const visible = tab.getByRole("link", { name: action }).or(tab.getByRole("button", { name: action }));
          const box = await visible.locator("visible=true").boundingBox();
          // from 768 px the action stands at the end of its line; on the phone it spans the column inside its edge
          if (view.width < 768) expect(box?.width).toBe(view.width - 32);
          else expect(box!.width).toBeLessThan(200);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 90_000);

  test("two short fields share a row from 768 px, stack on the phone, and no field carries a prefix or a gap under it", async () => {
    for (const view of [views[0]!, views[2]!]) {
      const { context, tab } = await open(view, "/share/grids/forms/frm_test");
      try {
        const name = await tab.getByRole("textbox", { name: /^Name/ }).boundingBox();
        const mail = await tab.getByRole("textbox", { name: /^E-Mail/ }).boundingBox();
        if (view.width >= 768) expect(mail!.y).toBe(name!.y);
        else {
          expect(mail!.y).toBeGreaterThan(name!.y + name!.height);
        }
        // the number field has no symbol before its figures, the date field nothing under it
        const count = tab.locator("[data-grids-form-field=F6]");
        expect(await count.locator(".ti-number").count()).toBe(0);
        // the date field is exactly as tall as the choice beside it: label and control, nothing under it
        const date = await tab.locator("[data-grids-form-field=F4]").boundingBox();
        const bike = await tab.locator("[data-grids-form-field=F3]").boundingBox();
        expect(date!.height).toBe(bike!.height);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("the form sends nothing while a required field is empty, says what the server refused, and thanks once it is in", async () => {
    submissions.length = 0;
    const { context, tab, errors } = await open(views[0]!, "/share/grids/forms/frm_test");
    try {
      const send = tab.getByRole("button", { name: "Absenden" });
      await send.click();
      expect(submissions).toHaveLength(0);
      // the error stands at the field, and the send jumps to the first one
      const name = tab.getByRole("textbox", { name: /^Name/ });
      expect(await name.evaluate((input) => input === document.activeElement)).toBe(true);
      expect(await name.getAttribute("aria-invalid")).toBe("true");
      await name.fill("Mia Lindqvist");
      await tab.getByRole("textbox", { name: /^E-Mail/ }).fill("mia.lindqvist@example.org");
      await tab.getByRole("textbox", { name: /^Anzahl/ }).fill("2");
      submitAnswer = { status: 422, json: { message: "Diese Anzahl ist nicht verfügbar." } };
      await send.click();
      await tab.getByText("Diese Anzahl ist nicht verfügbar.").waitFor();
      expect(submissions).toHaveLength(1);
      expect(submissions[0]).toMatchObject({ data: { F1: "Mia Lindqvist", F2: "mia.lindqvist@example.org", F6: "2" } });
      submitAnswer = { status: 200, json: {} };
      await send.click();
      await tab.getByText("Danke, deine Angaben sind angekommen.").waitFor();
      await tab.getByText("Wir melden uns innerhalb eines Werktags unter der E-Mail-Adresse, die du angegeben hast.").waitFor();
      expect(submissions).toHaveLength(2);
      await shoot(tab, "grids-public-form-thanks-light-1440");
      // another answer starts from an empty form
      await tab.getByRole("button", { name: "Noch eine Antwort senden" }).click();
      expect(await tab.getByRole("textbox", { name: /^Name/ }).inputValue()).toBe("");
      // the refused request is the one error the browser reports
      expect(errors.filter((error) => !error.includes("422"))).toEqual([]);
    } finally {
      submitAnswer = { status: 200, json: {} };
      await context.close();
    }
  }, 60_000);

  test("a public submission stays busy, retries the same attempt, and stays locked while its redirect loads", async () => {
    for (const view of [views[0]!, views[2]!]) {
      const { context, tab } = await open(view, "/share/grids/forms/frm_test?redirect");
      const attempts: unknown[] = [];
      let answer = async () => {};
      let requestReached = Promise.withResolvers<void>();
      try {
        await tab.route(`${origin}/api/grids/forms/public/frm_test/submit`, (route) => {
          attempts.push(route.request().postDataJSON());
          requestReached.resolve();
          answer = () =>
            route.fulfill(attempts.length === 1 ? { status: 503, json: { message: "Antwort derzeit nicht bestätigt." } } : { json: {} });
        });
        const name = tab.getByRole("textbox", { name: /^Name/ });
        await name.fill("Mia Lindqvist");
        await tab.getByRole("textbox", { name: /^E-Mail/ }).fill("mia.lindqvist@example.org");
        const send = tab.getByRole("button", { name: "Absenden" });
        await name.press("Enter");
        await tab.locator('button[aria-busy="true"]').waitFor();
        expect(await name.isDisabled()).toBe(true);
        await tab.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit());
        await send.scrollIntoViewIfNeeded();
        await shoot(tab, `grids-data-public-busy-light-${view.name}`);
        await requestReached.promise;
        await answer();
        await tab.getByText("Antwort derzeit nicht bestätigt.", { exact: false }).waitFor();
        expect(attempts).toHaveLength(1);
        expect(await name.inputValue()).toBe("Mia Lindqvist");
        expect(await name.isDisabled()).toBe(true);
        expect(await tab.getByRole("button", { name: "Erneut versuchen", exact: true }).count()).toBe(0);
        await send.scrollIntoViewIfNeeded();
        await shoot(tab, `grids-data-public-failed-light-${view.name}`);
        requestReached = Promise.withResolvers<void>();
        // the redirect after success is the page leaving on purpose: no "leave this page?" question may block it
        const dialogs: string[] = [];
        tab.on("dialog", (dialog) => {
          dialogs.push(dialog.type());
          void dialog.dismiss();
        });
        await tab.route(`${origin}/answer-received`, (route) => route.fulfill({ contentType: "text/html", body: "<p>Angekommen</p>" }));
        await send.click();
        await tab.locator('button[aria-busy="true"]').waitFor();
        await requestReached.promise;
        // until the answer comes, the form stays locked
        expect(await send.getAttribute("aria-busy")).toBe("true");
        expect(await name.isDisabled()).toBe(true);
        await answer();
        await tab.waitForURL(`${origin}/answer-received`);
        expect(dialogs).toEqual([]);
        expect(attempts).toHaveLength(2);
        expect(attempts[1]).toEqual(attempts[0]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("an optional choice can be cleared; a datetime uses the shared zoned date/time control", async () => {
    submissions.length = 0;
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test?rich");
    try {
      await tab.getByRole("textbox", { name: /^Name/ }).fill("Mia Lindqvist");
      await tab.getByRole("textbox", { name: /^E-Mail/ }).fill("mia.lindqvist@example.org");
      const bike = tab.getByRole("combobox", { name: "Fahrrad" });
      await bike.click();
      await tab.getByRole("option", { name: "Gazelle Orange C7" }).click();
      await bike.click();
      await tab.getByRole("option", { name: "Keine Auswahl" }).click();
      const pickup = tab.getByRole("group", { name: "Abholung" });
      await pickup.getByRole("textbox", { name: "Tag", exact: true }).fill("03.12.2026");
      await pickup.getByRole("textbox", { name: "Tag", exact: true }).press("Tab");
      await pickup.getByRole("textbox", { name: "Uhrzeit", exact: true }).fill("9:30");
      await pickup.getByRole("textbox", { name: "Uhrzeit", exact: true }).press("Tab");
      await tab.getByRole("button", { name: "Absenden" }).click();
      await tab.getByText("Danke, deine Angaben sind angekommen.").waitFor();
      expect(submissions).toHaveLength(1);
      expect(submissions[0]).toMatchObject({ data: { F7: "2026-12-03T08:30:00.000Z" } });
      expect(submissions[0]).not.toHaveProperty("data.F3");
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an empty send shows each error at its field, on the phone too", async () => {
    const { context, tab } = await open(views[2]!, "/share/grids/forms/frm_test");
    try {
      await tab.getByRole("button", { name: "Absenden" }).click();
      await tab.locator("[data-grids-form-field=F2] [role=alert]").waitFor();
      await shoot(tab, "grids-public-form-errors-light-390");
    } finally {
      await context.close();
    }
  }, 60_000);

  test("no page breaks an accessibility rule (axe) at 1440, 1024 and 390 px, the thank-you included", async () => {
    for (const address of [
      "/share/grids/documents/gdl_test",
      "/share/grids/documents/gone",
      "/share/grids/forms/frm_test",
      "/share/grids/forms/gone",
    ])
      for (const view of views) {
        const { context, tab, errors } = await open(view, address);
        try {
          expect({ address, view: view.name, violations: await violations(tab) }).toEqual({ address, view: view.name, violations: [] });
          if (address.includes("frm_test")) {
            await tab.getByRole("textbox", { name: /^Name/ }).fill("Mia Lindqvist");
            await tab.getByRole("textbox", { name: /^E-Mail/ }).fill("mia.lindqvist@example.org");
            await tab.getByRole("button", { name: "Absenden" }).click();
            await tab.getByRole("button", { name: "Noch eine Antwort senden" }).waitFor();
            if (view.name === "390") await shoot(tab, "grids-public-form-thanks-light-390");
            expect({ address, view: view.name, violations: await violations(tab) }).toEqual({ address, view: view.name, violations: [] });
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
  }, 120_000);

  test("the keyboard reaches the download first, past the plate, on the phone the one across the column under the head", async () => {
    for (const view of [views[0]!, views[2]!]) {
      const { context, tab } = await open(view, "/share/grids/documents/gdl_test");
      try {
        await tab.keyboard.press("Tab");
        const focused = tab.locator(":focus");
        expect(await focused.getAttribute("href")).toBe("/share/grids/documents/gdl_test/download");
        expect(await focused.textContent()).toContain("Herunterladen");
        await settled(tab);
        // the one visible download, inside the column above the first page (the head's on a wide column, the one under the
        // head on the phone, across the column)
        const box = await focused.boundingBox();
        const preview = await tab.locator(".gp-pub-prev").boundingBox();
        expect(box!.y).toBeLessThan(preview!.y);
        if (view.width < 768) expect(box!.width).toBe(view.width - 32);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("the keyboard fills and sends the form, and starts another answer from the thank-you", async () => {
    submissions.length = 0;
    const { context, tab, errors } = await open(views[0]!, "/share/grids/forms/frm_test");
    try {
      await tab.keyboard.press("Tab");
      expect(await tab.getByRole("textbox", { name: /^Name/ }).evaluate((input) => input === document.activeElement)).toBe(true);
      await tab.keyboard.type("Mia Lindqvist");
      await tab.keyboard.press("Tab");
      expect(await tab.getByRole("textbox", { name: /^E-Mail/ }).evaluate((input) => input === document.activeElement)).toBe(true);
      await tab.keyboard.type("mia.lindqvist@example.org");
      // Enter in a field sends the form, as a form does
      await tab.keyboard.press("Enter");
      await tab.getByText("Danke, deine Angaben sind angekommen.").waitFor();
      expect(submissions).toHaveLength(1);
      await tab.keyboard.press("Tab");
      const again = tab.getByRole("button", { name: "Noch eine Antwort senden" });
      expect(await again.evaluate((button) => button === document.activeElement)).toBe(true);
      await tab.keyboard.press("Enter");
      await tab.getByRole("textbox", { name: /^Name/ }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});

/** The rule violations axe finds on the page as it stands (the WCAG 2.1 AA and best-practice rules). */
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", ui), "utf8");
const violations = async (tab: Page): Promise<string[]> => {
  await tab.addScriptTag({ content: axeSource });
  const found: unknown = await tab.evaluate(
    `axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] } })
      .then((result) => result.violations.map((violation) => violation.id + ": " + violation.nodes.map((node) => node.target.join(" ")).join(", ")))`,
  );
  if (!Array.isArray(found) || !found.every((entry): entry is string => typeof entry === "string")) throw new Error("axe returned no list");
  return found;
};
