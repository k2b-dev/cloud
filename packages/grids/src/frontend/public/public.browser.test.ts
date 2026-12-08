import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page, Route } from "playwright";
import { receptionStylesheet, renderReceptionFrame } from "../../../../../tests/fixtures/reception-frame";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../ui/test/browser";
import { fixtureNow, publicHouse } from "./public-fixtures";

// The approved visitor states in the real SSR reception frame, with real controls and fonts.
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
    operator: publicHouse(new URL(address, origin).searchParams.has("worst")),
    reception: address.includes("/gone") ? { width: "share", align: "middle" } : { width: "document", align: "start" },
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
  const plexCss = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css"));
  plex = { css: (await Bun.file(plexCss).text()).replaceAll("./fonts/", "/fonts/"), dir: join(plexCss, "..", "fonts") };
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
  { width: 1024, height: 900, touch: false, name: "1024" },
  { width: 390, height: 844, touch: true, name: "390" },
];
const page = (address: string, theme: "light" | "dark") =>
  `<!doctype html><html lang="de" class="${theme}"><head><meta charset="utf-8"><title>Auftrag annehmen</title><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler-icons.css"><style>${receptionCss}</style></head><body class="k2b-ui k2-ui app-accent-scope" style="${appAccent}">${reception(address)}<script type="module" src="${harness.entry}"></script></body></html>`;

let submitAnswer: { status: number; json: unknown } = { status: 200, json: {} };
/** Holds the answer to a send, so the sending state can be looked at. */
let submitHeld: Promise<void> | undefined;
const submissions: unknown[] = [];
/** What the server answers to a page, its assets and a send. */
const serve = async (route: Route, theme: "light" | "dark") => {
  const url = new URL(route.request().url());
  if (url.pathname.startsWith("/share/"))
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: page(url.pathname + url.search, theme) });
  const script = harness.scripts.get(url.pathname);
  if (script !== undefined) return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: script });
  if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
  if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
  if (url.pathname === "/onest.css") return route.fulfill({ contentType: "text/css", body: plex.css });
  if (url.pathname.startsWith("/fonts/")) return route.fulfill({ path: join(plex.dir, url.pathname.slice("/fonts/".length)) });
  if (url.pathname === "/api/grids/forms/public/frm_test/submit" && route.request().method() === "POST") {
    submissions.push(route.request().postDataJSON());
    if (submitHeld) await submitHeld;
    return route.fulfill({ status: submitAnswer.status, json: submitAnswer.json });
  }
  return route.fulfill({ status: 404, json: { message: "Not found" } });
};
/** `clock: false` leaves the page its own time: a frozen clock also takes away how the page was reached. */
const open = async (view: View, address: string, theme: "light" | "dark" = "light", clock = true) => {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: theme,
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  if (clock) await tab.clock.install({ time: new Date(fixtureNow) });
  const errors = pageErrors(tab);
  await tab.route(`${origin}/**`, (route) => serve(route, theme));
  await tab.goto(`${origin}${address}`);
  await tab.evaluate(() => document.fonts.ready);
  await settled(tab);
  return { context, tab, errors };
};
const shoot = async (tab: Page, name: string) => {
  if (shots) {
    await tab.screenshot({ path: join(shots, `${name}.png`), fullPage: false });
    writeFileSync(
      join(shots, `${name}.json`),
      JSON.stringify(
        await tab.evaluate(() =>
          [
            ...document.querySelectorAll(
              '.minimal-layout-main, .minimal-layout-footer, .minimal-reception-col, .minimal-reception-plate, .minimal-reception-task, .gp-pub-head, .gp-pub-form, .gp-pub-grid, .gp-pub-cell, [data-k2-part="Field.Row"], [data-k2-part="Field"], .k2-field-label, .k2-input, .k2-choices, .gp-pub-foot',
            ),
          ].map((element) => {
            const box = element.getBoundingClientRect();
            const css = getComputedStyle(element);
            return {
              selector: element.className,
              text: element.textContent?.slice(0, 40),
              x: box.x,
              y: box.y,
              width: box.width,
              height: box.height,
              rows: css.gridTemplateRows,
              gap: css.gap,
              font: css.font,
              color: css.color,
              margin: css.margin,
              padding: css.padding,
            };
          }),
        ),
        null,
        2,
      ),
    );
  }
};
const send = async (tab: Page) => {
  await tab.getByRole("button", { name: "Absenden", exact: true }).click();
  await tab.getByRole("button", { name: "Noch eine Antwort senden" }).waitFor();
  await settled(tab);
};
const centred = async (tab: Page) => {
  const main = await tab.locator("main[data-reception]").boundingBox();
  const col = await tab.locator(".minimal-reception-col").boundingBox();
  expect(Math.abs(col!.x + col!.width / 2 - (main!.x + main!.width / 2))).toBeLessThan(1);
  // A tall message overflows from the safe start. Otherwise the entire identity + message are centred together.
  if (col!.height < main!.height - 96) expect(Math.abs(col!.y + col!.height / 2 - (main!.y + main!.height / 2))).toBeLessThan(1);
};

describe("Grids visitor pages — Besucherseiten-Verlauf v2", () => {
  for (const [state, address, prepare] of [
    ["01-formular", "/share/grids/forms/frm_test", "focus"],
    ["02-fehler", "/share/grids/forms/frm_test?errors", "errors"],
    ["03-danke", "/share/grids/forms/frm_test?thanks", "thanks"],
    ["04-dokument", "/share/grids/documents/gdl_test", ""],
    ["06-link-weg", "/share/grids/forms/gone", ""],
    ["07-worst-formular", "/share/grids/forms/frm_test?worst", "worst"],
    ["08-worst-ende", "/share/grids/forms/frm_test?worst", "end"],
    ["09-worst-danke", "/share/grids/forms/frm_test?worst&thanks", "thanks"],
  ] as const)
    test(`${state}: light/dark, 1440/1024/390, the approved data and no overflow`, async () => {
      for (const view of views)
        for (const theme of ["light", "dark"] as const) {
          const { context, tab, errors } = await open(view, address, theme);
          try {
            if (prepare === "focus") await tab.getByRole("textbox", { name: "Was ist zu tun?", exact: true }).focus();
            if (prepare === "errors" || prepare === "worst" || prepare === "end") {
              await tab.getByRole("button", { name: "Absenden", exact: true }).click();
              await tab.locator(".gp-pub-note[data-error]").waitFor();
              await tab.evaluate(() => (document.activeElement as HTMLElement)?.blur());
              await tab.evaluate((end) => window.scrollTo(0, end ? document.body.scrollHeight : 0), prepare === "end");
            }
            if (prepare === "thanks") await send(tab);
            await settled(tab);
            await shoot(tab, `${state}-${theme}-${view.name}`);
            expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
            expect(await tab.locator(".minimal-reception-house").textContent()).toBe(publicHouse(address.includes("worst")));
            expect(await tab.locator(".gp-pub-req").count()).toBe(0);
            expect(await tab.locator(".minimal-reception-task").textContent()).not.toContain("*");
            if (prepare === "thanks" || state === "06-link-weg") await centred(tab);
            if (prepare === "thanks") {
              expect(await tab.locator(".gp-pub-receipt dd").allTextContents()).toContain(
                address.includes("worst") ? "150,00\u00a0€" : "Mia Lindqvist",
              );
              expect(await tab.locator(".gp-pub-thanks > p").textContent()).toContain("heute, 21:14");
            }
            if (state === "02-fehler")
              expect(await tab.locator(".gp-pub-note").textContent()).toContain("Zwei Felder brauchen noch eine Angabe.");
            if (state === "06-link-weg") expect(await tab.locator("form, .minimal-reception-task button").count()).toBe(0);
            expect(errors).toEqual([]);
          } finally {
            await context.close();
          }
        }
    }, 120_000);

  for (const [state, address, prepare] of [
    ["10-leer", "/share/grids/forms/frm_test?empty", ""],
    ["11-sendet", "/share/grids/forms/frm_test", "sending"],
    ["12-nicht-bestaetigt", "/share/grids/forms/frm_test", "refused"],
    ["13-fehler-fokus", "/share/grids/forms/frm_test?errors", "focus"],
    ["14-dokument-weg", "/share/grids/documents/gone", ""],
    ["15-dokument-lang", "/share/grids/documents/gdl_test?worst", ""],
    ["16-termin", "/share/grids/forms/frm_test?worst", "date"],
    ["17-beleg-ende", "/share/grids/forms/frm_test?worst&thanks", "receipt"],
    ["18-abgelehnt", "/share/grids/forms/frm_test", "declined"],
  ] as const)
    test(`${state}: a real state beside the approved ones, light/dark, 1440/1024/390`, async () => {
      for (const view of views)
        for (const theme of ["light", "dark"] as const) {
          let release = () => {};
          const { context, tab, errors } = await open(view, address, theme);
          const button = tab.getByRole("button", { name: "Absenden", exact: true });
          try {
            if (prepare === "sending") {
              submitHeld = new Promise((resolve) => {
                release = resolve;
              });
              const onPage = async () => {
                const box = (await tab.locator(".gp-pub-foot button[type=submit]").boundingBox())!;
                return { ...box, y: box.y + (await tab.evaluate(() => window.scrollY)) };
              };
              const before = await onPage();
              await button.click();
              await tab.locator(".gp-pub-fields[inert]").waitFor();
              // a short send takes no input and keeps the look
              expect(await tab.locator(".gp-pub-fields:disabled").count()).toBe(0);
              // the click may have scrolled the button into view first
              expect(await onPage()).toEqual(before);
            }
            if (prepare === "refused" || prepare === "declined") {
              const before = (await button.boundingBox())!;
              const scrolled = await tab.evaluate(() => window.scrollY);
              submitAnswer =
                prepare === "refused"
                  ? { status: 500, json: { message: "Internal Server Error" } }
                  : { status: 422, json: { message: "Diese Anzahl ist nicht verfügbar." } };
              await button.click();
              const notice = tab.locator(".gp-pub-foot [data-k2-part=Notice][data-inset]");
              await notice.waitFor();
              await settled(tab);
              expect(await notice.innerText()).toBe(
                prepare === "refused"
                  ? "Ob das Formular angekommen ist, ist nicht bestätigt.\nVerwerfen"
                  : "Das Formular wurde nicht gesendet.\nDiese Anzahl ist nicht verfügbar.",
              );
              // the card is never lower than the action: 36 px beside it, 44 px under it on the phone
              const card = (await notice.boundingBox())!;
              expect(card.height).toBeGreaterThanOrEqual(view.width < 768 ? 44 : 36);
              // the action stays where it was pressed (its scroll may have brought it into view first)
              const action = tab.locator(".gp-pub-foot button[type=submit]");
              const after = (await action.boundingBox())!;
              expect(after.y + (await tab.evaluate(() => window.scrollY))).toBe(before.y + scrolled);
              expect(after.x + after.width).toBe(before.x + before.width);
              // one line beside one line: both stand on the same middle
              if (prepare === "refused" && view.width >= 768)
                expect(Math.abs(card.y + card.height / 2 - (after.y + after.height / 2))).toBeLessThanOrEqual(1);
              expect(after.height).toBe(before.height);
              expect(await action.isEnabled()).toBe(true);
              // an attempt kept for a retry is locked and looks it; a refusal the person can answer stays open
              expect(await action.innerText()).toBe(prepare === "refused" ? "Erneut versuchen" : "Absenden");
              expect(await tab.locator(".gp-pub-fields:disabled").count()).toBe(prepare === "refused" ? 1 : 0);
              const look = await tab.evaluate(() => {
                const probe = document.createElement("span");
                probe.style.backgroundColor = "var(--k2-n100)";
                document.querySelector(".gp-pub")!.append(probe);
                const well = getComputedStyle(probe).backgroundColor;
                probe.remove();
                return {
                  wells: [...document.querySelectorAll(".gp-pub-fields .k2-input")].map(
                    (field) => getComputedStyle(field).backgroundColor === well,
                  ),
                  choices: [...document.querySelectorAll(".gp-pub-fields .k2-choice")].map((choice) => getComputedStyle(choice).opacity),
                };
              });
              expect(new Set(look.wells)).toEqual(new Set([prepare === "refused"]));
              expect(new Set(look.choices)).toEqual(new Set([prepare === "refused" ? "0.5" : "1"]));
            }
            if (prepare === "date")
              await tab
                .locator("[data-grids-form-field=F6] input")
                .first()
                .evaluate((field) => field.scrollIntoView({ block: "center" }));
            if (prepare === "receipt") {
              await send(tab);
              await tab.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
              expect(await tab.locator(".gp-pub-receipt dt").allTextContents()).not.toContain(
                "Ich bin einverstanden, dass die Werkstatt mich zu diesem Auftrag per E-Mail oder Telefon kontaktiert.",
              );
            }
            if (prepare === "focus") {
              await button.click();
              await tab.locator(".gp-pub-note[data-error]").waitFor();
              // the first failing field has the focus, and its ring stays in the picture
              expect(await tab.locator("[data-grids-form-field=F2] input").evaluate((input) => input === document.activeElement)).toBe(
                true,
              );
              expect(await tab.getByText("Bitte eine vollständige E-Mail-Adresse.").count()).toBe(1);
            }
            await settled(tab);
            await shoot(tab, `${state}-${theme}-${view.name}`);
            expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
            if (state === "14-dokument-weg") await centred(tab);
            if (state === "15-dokument-lang") {
              // a file name shows no hyphen it does not have
              expect(await tab.locator(".gp-pubdoc h1").evaluate((name) => getComputedStyle(name).hyphens)).toBe("manual");
            }
            expect(errors.filter((error) => !/500|422/.test(error))).toEqual([]);
          } finally {
            release();
            submitHeld = undefined;
            submitAnswer = { status: 200, json: {} };
            await context.close();
          }
        }
    }, 120_000);

  test("the document's paper and its lines are light in dark too, and a wrapped fact starts on the column's edge", async () => {
    for (const theme of ["light", "dark"] as const) {
      // narrow enough that the last fact wraps with every engine's text widths (at 390 px it fits in WebKit)
      const { context, tab } = await open({ ...views[2]!, width: 340 }, "/share/grids/documents/gdl_test", theme);
      try {
        const found = await tab.evaluate(() => {
          const background = (selector: string) => getComputedStyle(document.querySelector(selector)!).backgroundColor;
          const strip = document.querySelector(".gp-pub-facts")!;
          const facts = [...strip.children].map((fact) => ({
            top: Math.round(fact.getBoundingClientRect().top),
            line: fact.getBoundingClientRect().left,
            text: fact.querySelector("dt")!.getBoundingClientRect().left,
          }));
          return {
            paper: background(".gp-pub-a4"),
            title: background('.gp-pub-a4 [data-line="title"]'),
            sub: background('.gp-pub-a4 [data-line="sub"]'),
            cell: background('.gp-pub-a4 [data-line="row"] span'),
            total: background('.gp-pub-a4 [data-line="total"]'),
            column: document.querySelector(".gp-pubdoc")!.getBoundingClientRect().left,
            clip: getComputedStyle(strip).clipPath,
            facts,
          };
        });
        expect(found).toMatchObject({
          paper: "rgb(255, 255, 255)",
          title: "rgb(212, 212, 216)",
          sub: "rgb(228, 228, 231)",
          cell: "rgb(228, 228, 231)",
          total: "rgb(212, 212, 216)",
          clip: "inset(0px 0px 0px 17px)",
        });
        const wrapped = found.facts.filter((fact, index) => index === 0 || fact.top > found.facts[index - 1]!.top);
        expect(wrapped).toHaveLength(2);
        for (const fact of wrapped) {
          // its line lies outside the column, where the strip is cut off; its words stand on the column's edge
          expect(fact.text).toBe(found.column);
          expect(fact.line).toBeLessThan(found.column);
        }
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("short questions share aligned controls; optional labels, full-width phone controls and worst labels wrap", async () => {
    for (const view of [views[0]!, views[2]!])
      for (const worst of [false, true]) {
        const { context, tab } = await open(view, "/share/grids/forms/frm_test" + (worst ? "?worst" : ""));
        try {
          const name = await tab.locator("[data-grids-form-field=F1] input").boundingBox();
          const mail = await tab.locator("[data-grids-form-field=F2] input").boundingBox();
          if (view.width >= 768) expect(name!.y).toBe(mail!.y);
          else expect(mail!.y).toBeGreaterThan(name!.y + name!.height);
          const optional = tab
            .locator(`[data-grids-form-field=${worst ? "F3" : "F4"}]`)
            .locator("..")
            .locator(".k2-field-optional");
          expect(await optional.textContent()).toBe("optional");
          const rows = await tab.locator('[data-k2-part="Field.Row"]').count();
          expect(rows).toBeGreaterThan(0);
          if (view.width === 390) {
            expect(await tab.locator("[data-grids-form-field=F1] input").evaluate((input) => getComputedStyle(input).fontSize)).toBe(
              "16px",
            );
            expect((await tab.getByRole("button", { name: "Absenden", exact: true }).boundingBox())!.width).toBe(358);
          }
        } finally {
          await context.close();
        }
      }
  }, 60_000);

  test("required validation focuses the field, server failures stay visible, receipt keeps the sent values and clears on reload", async () => {
    submissions.length = 0;
    const { context, tab, errors } = await open(views[0]!, "/share/grids/forms/frm_test");
    try {
      await tab.getByRole("textbox", { name: "Name", exact: true }).fill("");
      await tab.getByRole("button", { name: "Absenden", exact: true }).click();
      expect(submissions).toHaveLength(0);
      expect(await tab.getByRole("textbox", { name: "Name", exact: true }).evaluate((input) => input === document.activeElement)).toBe(
        true,
      );
      await tab.getByRole("textbox", { name: "Name", exact: true }).fill("Mia Lindqvist");
      submitAnswer = { status: 422, json: { message: "Diese Anzahl ist nicht verfügbar." } };
      await tab.getByRole("button", { name: "Absenden", exact: true }).click();
      await tab.getByText("Diese Anzahl ist nicht verfügbar.").waitFor();
      submitAnswer = { status: 200, json: { data: { secret: "server-only" } } };
      await send(tab);
      expect(await tab.locator(".gp-pub-receipt dd").allTextContents()).toEqual([
        "Mia Lindqvist",
        "mia.lindqvist@example.org",
        "Gazelle Orange C7",
        "Bremsen hinten quietschen, Rücklicht flackert bei Regen.",
        "Ich bringe es vorbei",
        "1",
      ]);
      expect(await tab.locator(".gp-pub-receipt").textContent()).not.toContain("server-only");
      await tab.getByRole("button", { name: "Noch eine Antwort senden" }).click();
      expect(await tab.locator("main[data-reception]").getAttribute("data-align")).toBe("start");
      expect(await tab.locator(".gp-pub-receipt").count()).toBe(0);
      await send(tab);
      await tab.reload();
      expect(await tab.locator(".gp-pub-receipt").count()).toBe(0);
      expect(errors.filter((error) => !error.includes("422"))).toEqual([]);
    } finally {
      submitAnswer = { status: 200, json: {} };
      await context.close();
    }
  }, 60_000);

  test("money ends at its currency and an unconfirmed consent says so at its box, also after ticking and unticking it", async () => {
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test?worst");
    try {
      const money = tab.locator("[data-grids-form-field=F9] input");
      expect(await money.evaluate((input) => getComputedStyle(input).textAlign)).toBe("end");
      expect(await money.locator("..").textContent()).toContain("€");
      await tab.getByRole("button", { name: "Absenden", exact: true }).click();
      const consent = tab.locator("[data-grids-form-field=F13]");
      const box = consent.getByRole("checkbox");
      expect(await consent.getByRole("alert").textContent()).toContain("Bitte bestätige das.");
      expect(await box.getAttribute("aria-invalid")).toBe("true");
      expect(await consent.locator(".k2-field-label").count()).toBe(0);
      const sent = submissions.length;
      await box.click();
      await box.click();
      await tab.getByRole("button", { name: "Absenden", exact: true }).click();
      expect(await consent.getByRole("alert").textContent()).toContain("Bitte bestätige das.");
      expect(submissions).toHaveLength(sent);
    } finally {
      await context.close();
    }
  }, 30_000);

  for (const address of ["frm_test", "frm_test?worst", "frm_test?errors", "gone"])
    test(`forms/${address} keeps the v2 layout rules at 1440, 1024 and 390 px`, async () => {
      for (const view of views) {
        const { context, tab } = await open(view, `/share/grids/forms/${address}`);
        try {
          const layout = await measureV2Layout(tab, { root: ".minimal-reception-task", skip: "[data-k2-canvas]" });
          expect(layout.problems, view.name).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }, 60_000);

  test("the keyboard fills and sends the form, and starts another answer from the thank-you", async () => {
    submissions.length = 0;
    const { context, tab, errors } = await open(views[0]!, "/share/grids/forms/frm_test");
    try {
      const focused = (name: string) =>
        tab.getByRole("textbox", { name, exact: true }).evaluate((input) => input === document.activeElement);
      await tab.keyboard.press("Tab");
      expect(await focused("Name")).toBe(true);
      await tab.keyboard.press("ControlOrMeta+a");
      await tab.keyboard.type("Ada Renz");
      await tab.keyboard.press("Tab");
      expect(await focused("E-Mail")).toBe(true);
      await tab.keyboard.press("ControlOrMeta+a");
      await tab.keyboard.type("ada.renz@example.org");
      // Enter in a field sends the form, as a form does
      await tab.keyboard.press("Enter");
      const again = tab.getByRole("button", { name: "Noch eine Antwort senden" });
      await again.waitFor();
      expect(submissions).toHaveLength(1);
      expect(submissions[0]).toMatchObject({ data: { F1: "Ada Renz", F2: "ada.renz@example.org" } });
      await tab.keyboard.press("Tab");
      expect(await again.evaluate((button) => button === document.activeElement)).toBe(true);
      await tab.keyboard.press("Enter");
      await tab.getByRole("textbox", { name: "Name", exact: true }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a send whose answer failed is kept: the retry sends the same answers under the same key, and a 4xx then confirms nothing", async () => {
    submissions.length = 0;
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test");
    try {
      const notice = tab.locator(".gp-pub-foot [data-k2-part=Notice]");
      submitAnswer = { status: 500, json: { message: "Internal Server Error" } };
      await tab.getByRole("button", { name: "Absenden", exact: true }).click();
      await notice.waitFor();
      expect(await notice.innerText()).toBe("Ob das Formular angekommen ist, ist nicht bestätigt.\nVerwerfen");
      submitAnswer = { status: 404, json: { message: "Formular nicht gefunden." } };
      await tab.getByRole("button", { name: "Erneut versuchen" }).click();
      await tab.getByText("Formular nicht gefunden.").waitFor();
      expect(await notice.innerText()).toBe("Ob das Formular angekommen ist, ist nicht bestätigt.\nFormular nicht gefunden.\nVerwerfen");
      expect(await tab.locator(".gp-pub-fields:disabled").count()).toBe(1);
      submitAnswer = { status: 201, json: { recordId: "REC009" } };
      await tab.getByRole("button", { name: "Erneut versuchen" }).click();
      await tab.getByRole("button", { name: "Noch eine Antwort senden" }).waitFor();
      expect(submissions).toHaveLength(3);
      expect(submissions[1]).toEqual(submissions[0]);
      expect(submissions[2]).toEqual(submissions[0]);
      expect((submissions[0] as { idempotencyKey?: unknown }).idempotencyKey).toBeString();
    } finally {
      submitAnswer = { status: 200, json: {} };
      await context.close();
    }
  }, 60_000);

  test("linked records the form starts with are named in the field and in the receipt; one without a title shows no id", async () => {
    submissions.length = 0;
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test?linked");
    try {
      const field = tab.locator("[data-grids-form-field=F11]");
      expect(await field.innerText()).toContain("Gazelle Orange C7");
      expect(await field.innerText()).toContain("Verknüpfter Datensatz");
      expect(await field.innerText()).not.toContain("REC00");
      await send(tab);
      expect(submissions[0]).toMatchObject({ data: { F11: ["REC001", "REC002"] } });
      expect(await tab.locator(".gp-pub-receipt dd").allTextContents()).toContain("Gazelle Orange C7, Verknüpfter Datensatz");
    } finally {
      await context.close();
    }
  }, 60_000);

  /** The form's own retry; a lookup that failed has one too. */
  const retry = (tab: Page) => tab.locator(".gp-pub-foot button[type=submit]", { hasText: "Erneut versuchen" });
  /** Sends the form and gets no confirmation: the server fails after the request arrived. */
  const leaving = new WeakSet<Page>();
  const unconfirmed = async (tab: Page) => {
    // the page asks before it is left with answers nobody confirmed; the visitor leaves
    if (!leaving.has(tab)) tab.on("dialog", (dialog) => void dialog.accept());
    leaving.add(tab);
    submitAnswer = { status: 500, json: { message: "Internal Server Error" } };
    await tab.getByRole("textbox", { name: "Name", exact: true }).fill("Ada Renz");
    await tab.getByRole("button", { name: "Absenden", exact: true }).click();
    await retry(tab).waitFor();
  };
  const name = (tab: Page) => tab.getByRole("textbox", { name: "Name", exact: true });
  const stored = (tab: Page) => tab.evaluate(() => Object.keys(sessionStorage).filter((key) => key.includes("grids.form-attempt:")));
  /** The form as it starts: nothing kept, every field open. */
  const startsOver = async (tab: Page) => {
    await settled(tab);
    await tab.getByRole("button", { name: "Absenden", exact: true }).waitFor();
    expect(await name(tab).inputValue()).toBe("Mia Lindqvist");
    expect(await tab.locator(".gp-pub-fields:disabled").count()).toBe(0);
    expect(await stored(tab)).toEqual([]);
  };

  test("19-nach-neuladen: an unconfirmed send survives a reload, locked, light/dark, 1440/1024/390", async () => {
    for (const view of views)
      for (const theme of ["light", "dark"] as const) {
        const { context, tab } = await open(view, "/share/grids/forms/frm_test", theme, false);
        try {
          await unconfirmed(tab);
          await tab.reload();
          await retry(tab).waitFor();
          await tab.evaluate(() => document.fonts.ready);
          await settled(tab);
          expect(await name(tab).inputValue()).toBe("Ada Renz");
          expect(await tab.locator(".gp-pub-fields:disabled").count()).toBe(1);
          const notice = tab.locator(".gp-pub-foot [data-k2-part=Notice]");
          expect(await notice.innerText()).toBe("Ob das Formular angekommen ist, ist nicht bestätigt.\nVerwerfen");
          await retry(tab).scrollIntoViewIfNeeded();
          if (view.width < 768) await tab.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
          await shoot(tab, `19-nach-neuladen-${theme}-${view.name}`);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
          if (theme === "light") expect(await violations(tab)).toEqual([]);
        } finally {
          submitAnswer = { status: 200, json: {} };
          await context.close();
        }
      }
  }, 120_000);

  test("the retry after a reload sends the same answers under the same key and then keeps nothing", async () => {
    submissions.length = 0;
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test?linked", "light", false);
    try {
      await unconfirmed(tab);
      await tab.reload();
      const answered = tab.waitForResponse((response) => response.url().endsWith("/submit"));
      await retry(tab).click();
      await answered;
      await tab.locator(".gp-pub-fields:not([inert])").waitFor();
      expect(submissions).toHaveLength(2);
      submitAnswer = { status: 201, json: { recordId: "REC009" } };
      await retry(tab).click();
      await tab.getByRole("button", { name: "Noch eine Antwort senden" }).waitFor();
      expect(submissions).toHaveLength(3);
      expect(submissions[1]).toEqual(submissions[0]);
      expect(submissions[2]).toEqual(submissions[0]);
      expect(await tab.locator(".gp-pub-receipt dd").allTextContents()).toEqual(
        expect.arrayContaining(["Ada Renz", "Gazelle Orange C7, Verknüpfter Datensatz"]),
      );
      expect(await stored(tab)).toEqual([]);
      await tab.reload();
      await startsOver(tab);
    } finally {
      submitAnswer = { status: 200, json: {} };
      await context.close();
    }
  }, 60_000);

  test("a reload while a send is under way keeps that send; a refused first send keeps nothing", async () => {
    submissions.length = 0;
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test", "light", false);
    let release = () => {};
    try {
      tab.on("dialog", (dialog) => void dialog.accept());
      submitHeld = new Promise((resolve) => {
        release = resolve;
      });
      await name(tab).fill("Ada Renz");
      await tab.getByRole("button", { name: "Absenden", exact: true }).click();
      await tab.locator(".gp-pub-fields[inert]").waitFor();
      await tab.reload();
      release();
      submitHeld = undefined;
      await tab.getByRole("button", { name: "Verwerfen" }).waitFor();
      expect(await name(tab).inputValue()).toBe("Ada Renz");
      // discarding starts the form over and puts the person at its first field
      await tab.getByRole("button", { name: "Verwerfen" }).click();
      expect(await name(tab).evaluate((input) => input === document.activeElement)).toBe(true);
      await startsOver(tab);
      // it can be taken back: the same answers, locked, with the same key, and kept again
      await tab.getByRole("button", { name: "Rückgängig" }).click();
      await retry(tab).waitFor();
      expect(await name(tab).inputValue()).toBe("Ada Renz");
      expect(await tab.locator(".gp-pub-fields:disabled").count()).toBe(1);
      expect(await stored(tab)).toHaveLength(1);
      submitAnswer = { status: 500, json: { message: "Internal Server Error" } };
      const answered = tab.waitForResponse((response) => response.url().endsWith("/submit"));
      await retry(tab).click();
      await answered;
      expect(submissions[1]).toEqual(submissions[0]);
      await tab.locator(".gp-pub-fields:not([inert])").waitFor();
      await tab.getByRole("button", { name: "Verwerfen" }).click();
      await startsOver(tab);
      submitAnswer = { status: 422, json: { message: "Diese Anzahl ist nicht verfügbar." } };
      await tab.getByRole("button", { name: "Absenden", exact: true }).click();
      await tab.getByText("Diese Anzahl ist nicht verfügbar.").waitFor();
      expect(await tab.getByRole("button", { name: "Verwerfen" }).count()).toBe(0);
      expect(await stored(tab)).toEqual([]);
      await tab.reload();
      await startsOver(tab);
    } finally {
      release();
      submitHeld = undefined;
      submitAnswer = { status: 200, json: {} };
      await context.close();
    }
  }, 60_000);

  test("20-verworfen: discarding says so and offers to take it back, light/dark, 1440/1024/390", async () => {
    for (const view of views)
      for (const theme of ["light", "dark"] as const) {
        const { context, tab } = await open(view, "/share/grids/forms/frm_test", theme, false);
        try {
          await unconfirmed(tab);
          await tab.getByRole("button", { name: "Verwerfen" }).click();
          const toast = tab.locator(".k2-toast");
          await toast.waitFor();
          await settled(tab);
          expect(await toast.innerText()).toContain("Angaben verworfen");
          await shoot(tab, `20-verworfen-${theme}-${view.name}`);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
        } finally {
          submitAnswer = { status: 200, json: {} };
          await context.close();
        }
      }
  }, 120_000);

  test("number and percent fields show the restored answers, and after discarding what the form starts with", async () => {
    submissions.length = 0;
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test?numbers", "light", false);
    try {
      const field = (id: string) => tab.locator(`[data-grids-form-field=${id}] input`);
      const shown = async () => [await field("F14").inputValue(), await field("F15").inputValue()];
      expect(await shown()).toEqual(["12,5", "20"]);
      await field("F14").fill("40,5");
      await field("F15").fill("35");
      await unconfirmed(tab);
      await tab.reload();
      await retry(tab).waitFor();
      expect(await shown()).toEqual(["40,5", "35"]);
      await tab.getByRole("button", { name: "Verwerfen" }).click();
      // a default the visitor cleared stays cleared
      submitAnswer = { status: 500, json: { message: "Internal Server Error" } };
      await field("F15").fill("");
      await field("F14").fill("40,5");
      await tab.getByRole("button", { name: "Absenden", exact: true }).click();
      await retry(tab).waitFor();
      await tab.reload();
      await retry(tab).waitFor();
      expect(await shown()).toEqual(["40,5", ""]);
      await tab.getByRole("button", { name: "Verwerfen" }).click();
      expect(await shown()).toEqual(["12,5", "20"]);
      submitAnswer = { status: 201, json: { recordId: "REC009" } };
      await send(tab);
      expect(submissions).toHaveLength(3);
      expect(submissions[0]).toMatchObject({ data: { F14: "40.5", F15: 35 } });
      expect(submissions[2]).toMatchObject({ data: { F14: "12.5", F15: 20 } });
    } finally {
      submitAnswer = { status: 200, json: {} };
      await context.close();
    }
  }, 60_000);

  test("21-formular-geaendert: a changed form says in one sentence that the answers are gone, light/dark, 1440/1024/390", async () => {
    for (const view of views)
      for (const theme of ["light", "dark"] as const) {
        submissions.length = 0;
        const { context, tab } = await open(view, "/share/grids/forms/frm_test", theme, false);
        try {
          await unconfirmed(tab);
          await tab.evaluate(() => history.replaceState(null, "", "?changed"));
          await tab.reload();
          const notice = tab.locator(".gp-pub-foot [data-k2-part=Notice]");
          await notice.waitFor();
          expect(await notice.innerText()).toBe("Das Formular wurde geändert, deine nicht bestätigten Angaben sind weg.");
          // centred on the action beside it, its words on the action's line: a notice's words are the row's 20 px line in
          // every tone, as the action's label, so its card of one line is 2 px taller than the action (its edge and
          // padding around that line) and stands 1 px over it above and below; never lower than the action on the phone
          const action = (await tab.locator(".gp-pub-foot button[type=submit]").boundingBox())!;
          const card = (await notice.boundingBox())!;
          const words = (await notice.locator(".k2-notice-text").boundingBox())!;
          if (view.width >= 768) {
            const middle = action.y + action.height / 2;
            expect(Math.abs(card.y + card.height / 2 - middle)).toBeLessThanOrEqual(0.5);
            expect(Math.abs(words.y + words.height / 2 - middle)).toBeLessThanOrEqual(0.5);
            expect(words.height).toBe(20);
          } else expect(card.height).toBeGreaterThanOrEqual(action.height);
          await tab.evaluate(() => document.fonts.ready);
          await notice.scrollIntoViewIfNeeded();
          await startsOver(tab);
          await shoot(tab, `21-formular-geaendert-${theme}-${view.name}`);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
          submitAnswer = { status: 201, json: { recordId: "REC009" } };
          await send(tab);
          const [first, second] = submissions as { idempotencyKey: string; data: Record<string, unknown> }[];
          expect(second!.data).toMatchObject({ F1: "Mia Lindqvist" });
          expect(second!.idempotencyKey).not.toBe(first!.idempotencyKey);
        } finally {
          submitAnswer = { status: 200, json: {} };
          await context.close();
        }
      }
  }, 120_000);

  test("a refused first send opens the answers; a refused retry keeps them and their key, with Verwerfen as the way out", async () => {
    submissions.length = 0;
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test", "light", false);
    try {
      for (const status of [400, 409, 422]) {
        submitAnswer = { status: 500, json: { message: "Internal Server Error" } };
        await tab.locator(".gp-pub-foot button[type=submit]").click();
        await retry(tab).waitFor();
        submitAnswer = { status, json: { message: `Das Feld gibt es nicht mehr (${status}).` } };
        const answered = tab.waitForResponse((response) => response.url().endsWith("/submit"));
        await retry(tab).click();
        await answered;
        await tab.getByText(`Das Feld gibt es nicht mehr (${status}).`).waitFor();
        const notice = tab.locator(".gp-pub-foot [data-k2-part=Notice]");
        expect(await notice.innerText()).toContain("Ob das Formular angekommen ist, ist nicht bestätigt.");
        // the first send may have arrived: the same answers stay locked under their key, kept for a reload
        expect(await tab.locator(".gp-pub-fields:disabled").count()).toBe(1);
        expect(await stored(tab)).toHaveLength(1);
        const [first, second] = submissions.slice(-2) as { idempotencyKey: string }[];
        expect(second!.idempotencyKey).toBe(first!.idempotencyKey);
        await tab.getByRole("button", { name: "Verwerfen" }).click();
        await startsOver(tab);
      }
      // a first send the form refuses has made nothing: the answers are open to change
      submitAnswer = { status: 422, json: { message: "Diese Anzahl ist nicht verfügbar." } };
      await tab.locator(".gp-pub-foot button[type=submit]").click();
      await tab.getByText("Diese Anzahl ist nicht verfügbar.").waitFor();
      expect(await tab.locator(".gp-pub-fields:disabled").count()).toBe(0);
      expect(await stored(tab)).toEqual([]);
    } finally {
      submitAnswer = { status: 200, json: {} };
      await context.close();
    }
  }, 60_000);

  test("signing out anywhere removes a kept send of the account from every open tab, also one that left the form", async () => {
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test?visitor=ada", "light", false);
    try {
      await unconfirmed(tab);
      expect(await stored(tab)).toHaveLength(1);
      // the tab leaves the form; another tab signs the account out
      await tab.goto(`${origin}/share/grids/documents/gdl_test`);
      await settled(tab);
      expect(await stored(tab)).toHaveLength(1);
      const other = await context.newPage();
      await other.route(`${origin}/**`, (route) => serve(route, "light"));
      await other.goto(`${origin}/share/grids/documents/gdl_test`);
      await other.evaluate(() => localStorage.setItem("cloud:user-epoch:ada", crypto.randomUUID()));
      await tab.waitForFunction(() => !Object.keys(sessionStorage).some((key) => key.includes("grids.form-attempt:")));
      await other.close();
    } finally {
      submitAnswer = { status: 200, json: {} };
      await context.close();
    }
  }, 60_000);

  test("an anonymous send from before a sign-out in another tab is not brought back by a reload", async () => {
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test", "light", false);
    try {
      await unconfirmed(tab);
      // the same person signs in and out in another tab; then someone else reloads the form
      const other = await context.newPage();
      await other.route(`${origin}/**`, (route) => serve(route, "light"));
      await other.goto(`${origin}/share/grids/documents/gdl_test`);
      await other.evaluate(() => (Reflect.get(window, "signOut") as (userId: string) => Promise<void>)("ada"));
      await other.close();
      await tab.reload();
      await startsOver(tab);
    } finally {
      submitAnswer = { status: 200, json: {} };
      await context.close();
    }
  }, 60_000);

  test("a page the browser keeps whole and shows again after Back keeps nothing of an unconfirmed send", async () => {
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test", "light", false);
    try {
      const start = await answers(tab);
      await unconfirmed(tab);
      // what the browser fires when it shows a page from its back-forward cache; neither engine here keeps a page there
      // after a real Back (measured: Chromium and WebKit under test automation load it anew)
      await tab.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
      await startsOver(tab);
      expect(await answers(tab)).toEqual(start);
      expect(await tab.locator(".gp-pub-foot [data-k2-part=Notice]").count()).toBe(0);
    } finally {
      submitAnswer = { status: 200, json: {} };
      await context.close();
    }
  }, 60_000);

  test("an old Undo does nothing once a new send has started", async () => {
    submissions.length = 0;
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test", "light", false);
    try {
      await unconfirmed(tab);
      await tab.getByRole("button", { name: "Verwerfen" }).click();
      const undo = tab.getByRole("button", { name: "Rückgängig" });
      await undo.waitFor();
      await undo.hover();
      // a new send that arrives at once, then the old toast's Undo
      submitAnswer = { status: 201, json: { recordId: "REC009" } };
      await name(tab).fill("Ben Ott");
      await tab.locator(".gp-pub-foot button[type=submit]").click();
      await tab.getByRole("button", { name: "Noch eine Antwort senden" }).waitFor();
      await undo.click();
      await settled(tab);
      expect(await stored(tab)).toEqual([]);
      await tab.getByRole("button", { name: "Noch eine Antwort senden" }).click();
      await startsOver(tab);
      await tab.reload();
      await startsOver(tab);
    } finally {
      submitAnswer = { status: 200, json: {} };
      await context.close();
    }
  }, 60_000);

  /** Every answer the form shows: what its controls hold, the chosen options and the ticks. */
  const answers = (tab: Page) =>
    tab.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll<HTMLElement>("[data-grids-form-field]")].map((field) => [
          field.dataset.gridsFormField!,
          [...field.querySelectorAll<HTMLElement>("input, textarea, [role=combobox]")]
            .map((control) =>
              control instanceof HTMLInputElement && (control.type === "radio" || control.type === "checkbox")
                ? control.checked
                  ? control.closest(".k2-choice")!.textContent!.trim()
                  : ""
                : control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement
                  ? control.value
                  : control.textContent!.trim(),
            )
            .filter(Boolean)
            .join("|"),
        ]),
      ),
    );
  test("Back shows none of an unconfirmed send's answers in any frame and keeps nothing", async () => {
    for (const view of [views[0]!, views[2]!]) {
      const { context, tab } = await open(view, "/share/grids/forms/frm_test?empty", "light", false);
      try {
        const start = await answers(tab);
        await tab.addInitScript(() => {
          const seen: string[] = [];
          Reflect.set(window, "__seen", seen);
          const look = () => {
            for (const control of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea"))
              if (control.value && !["radio", "checkbox"].includes(control.type)) seen.push(control.value);
            requestAnimationFrame(look);
          };
          look();
        });
        tab.on("dialog", (dialog) => void dialog.accept());
        const text = (label: string) => tab.locator(".gp-pub-fields").getByRole("textbox", { name: new RegExp(`^${label}`) });
        await text("Name").fill("Ada Renz");
        await text("E-Mail").fill("ada.renz@example.org");
        await tab.getByRole("combobox", { name: /^Fahrrad/ }).click();
        await tab.getByRole("option", { name: "Cityrad", exact: true }).click();
        await text("Was ist zu tun").fill("Kette springt");
        await tab.getByRole("radio", { name: /^Bitte abholen/ }).check();
        await text("Anzahl").fill("3");
        submitAnswer = { status: 500, json: { message: "Internal Server Error" } };
        await tab.locator(".gp-pub-foot button[type=submit]").click();
        await retry(tab).waitFor();
        expect(await stored(tab)).toHaveLength(1);
        await tab.goto(`${origin}/share/grids/documents/gdl_test`);
        await tab.goBack();
        await tab.getByRole("button", { name: "Absenden", exact: true }).waitFor();
        await settled(tab);
        expect(await answers(tab)).toEqual(start);
        expect(await tab.evaluate(() => Reflect.get(window, "__seen"))).toEqual([]);
        expect(await tab.locator(".gp-pub-foot [data-k2-part=Notice]").count()).toBe(0);
        expect(await stored(tab)).toEqual([]);
        // nor does a reload after it
        await tab.reload();
        await settled(tab);
        expect(await answers(tab)).toEqual(start);
      } finally {
        submitAnswer = { status: 200, json: {} };
        await context.close();
      }
    }
  }, 60_000);

  test("23-nicht-aufbewahrt: a tab that cannot keep the answers says what a reload would do, light/dark, 1440/1024/390", async () => {
    const line = "Ob das Formular angekommen ist, ist nicht bestätigt.\nEin Neuladen würde deine Angaben verlieren.\nVerwerfen";
    for (const view of views)
      for (const theme of ["light", "dark"] as const) {
        const { context, tab } = await open(view, "/share/grids/forms/frm_test", theme, false);
        try {
          await tab.evaluate(() => {
            Storage.prototype.setItem = () => {
              throw new DOMException("full", "QuotaExceededError");
            };
          });
          await unconfirmed(tab);
          const notice = tab.locator(".gp-pub-foot [data-k2-part=Notice]");
          expect(await notice.innerText()).toBe(line);
          await settled(tab);
          await shoot(tab, `23-nicht-aufbewahrt-${theme}-${view.name}`);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
        } finally {
          submitAnswer = { status: 200, json: {} };
          await context.close();
        }
      }
    // answers too large for a tab to keep
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test", "light", false);
    try {
      await tab.getByRole("textbox", { name: "Was ist zu tun?", exact: true }).fill("x".repeat(260_000));
      await unconfirmed(tab);
      expect(await tab.locator(".gp-pub-foot [data-k2-part=Notice]").innerText()).toBe(line);
      expect(await stored(tab)).toEqual([]);
    } finally {
      submitAnswer = { status: 200, json: {} };
      await context.close();
    }
  }, 120_000);

  test("a confirmed send is over, also where it leads to another page", async () => {
    submissions.length = 0;
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test?redirect", "light", false);
    try {
      await unconfirmed(tab);
      await tab.reload();
      submitAnswer = { status: 201, json: { recordId: "REC009" } };
      await retry(tab).click();
      await tab.waitForURL(`${origin}/share/grids/forms/finished`);
      expect(await stored(tab)).toEqual([]);
      await tab.goBack();
      await startsOver(tab);
      await tab.reload();
      await startsOver(tab);
      expect(submissions).toHaveLength(2);
    } finally {
      submitAnswer = { status: 200, json: {} };
      await context.close();
    }
  }, 60_000);

  test("a kept send ends with sign-out, another form and a link that opens none, and holds only what its answers need", async () => {
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test?visitor=ada&linked", "light", false);
    try {
      const form = `${origin}/share/grids/forms/frm_test?visitor=ada&linked`;
      await unconfirmed(tab);
      const kept = await tab.evaluate(() => Object.values(sessionStorage).join());
      expect(kept).toContain("Gazelle Orange C7");
      expect(kept).not.toContain("nicht gewählt");
      // what signing out does to the account's data in this browser (`signOutBrowserSession`)
      await tab.evaluate(() => {
        localStorage.setItem("cloud:user-epoch:ada", crypto.randomUUID());
        window.dispatchEvent(new CustomEvent("cloud:user-storage-invalidated", { detail: { userId: "ada" } }));
      });
      expect(await stored(tab)).toEqual([]);
      for (const end of ["epoch", "other tab", "other form", "ended link"] as const) {
        await tab.goto(form);
        await name(tab).fill("Ada Renz");
        await tab.getByRole("button", { name: "Absenden", exact: true }).click();
        await retry(tab).waitFor();
        expect(await stored(tab)).toHaveLength(1);
        if (end === "epoch") {
          // signed out in another tab
          await tab.evaluate(() => localStorage.setItem("cloud:user-epoch:ada", crypto.randomUUID()));
          await tab.reload();
          await startsOver(tab);
        } else if (end === "other tab") {
          const other = await context.newPage();
          await other.route(`${origin}/**`, (route) => serve(route, "light"));
          await other.goto(`${origin}/share/grids/documents/gdl_test`);
          await other.evaluate(() => localStorage.setItem("cloud:user-epoch:ada", crypto.randomUUID()));
          await tab.waitForFunction(() => !Object.keys(sessionStorage).some((key) => key.startsWith("grids.form-attempt:")));
          await other.close();
        } else {
          await tab.goto(`${origin}/share/grids/forms/${end === "other form" ? "frm_other" : "gone"}?visitor=ada`);
          await settled(tab);
          expect(await stored(tab)).toEqual([]);
        }
      }
    } finally {
      submitAnswer = { status: 200, json: {} };
      await context.close();
    }
  }, 60_000);

  test("an unconfirmed send shows to nobody else: not when the form is opened anew, to another visitor, or in a copied tab", async () => {
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test?visitor=ada", "light", false);
    try {
      await unconfirmed(tab);
      const copy = await tab.evaluate(() => Object.entries(sessionStorage));
      expect(copy).toHaveLength(1);
      // a tab copied from this one starts with its storage, and is no reload
      const other = await context.newPage();
      other.on("dialog", (dialog) => void dialog.accept());
      await other.route(`${origin}/**`, (route) => serve(route, "light"));
      await other.addInitScript((entries) => entries.forEach(([key, value]) => sessionStorage.setItem(key, value)), copy);
      await other.goto(`${origin}/share/grids/forms/frm_test?visitor=ada`);
      await startsOver(other);
      await other.close();
      expect(await stored(tab)).toHaveLength(1);
      // another person signed in, then the page was loaded again
      await tab.evaluate(() => history.replaceState(null, "", "?visitor=ben"));
      await tab.reload();
      await settled(tab);
      expect(await name(tab).inputValue()).toBe("Mia Lindqvist");
      expect(await tab.getByRole("button", { name: "Verwerfen" }).count()).toBe(0);
      // the form opened anew, by the same person
      await tab.goto(`${origin}/share/grids/forms/frm_test?visitor=ada`);
      await startsOver(tab);
    } finally {
      submitAnswer = { status: 200, json: {} };
      await context.close();
    }
  }, 60_000);

  test("a custom message replaces the time line; keyboard submission and configured redirects still work", async () => {
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test?message");
    try {
      await tab.getByRole("textbox", { name: "Name", exact: true }).press("Enter");
      await tab.getByRole("button", { name: "Noch eine Antwort senden" }).waitFor();
      expect(await tab.locator(".gp-pub-thanks > p").textContent()).toBe("Wir melden uns morgen bei dir.");
      expect(await tab.locator(".gp-pub-receipt dd").allTextContents()).toContain("Mia Lindqvist");
      await tab.goto(`${origin}/share/grids/forms/frm_test?redirect`);
      await tab.getByRole("button", { name: "Absenden", exact: true }).click();
      await tab.waitForURL(`${origin}/share/grids/forms/finished`);
      expect(await tab.locator(".gp-pub-receipt").count()).toBe(0);
    } finally {
      await context.close();
    }
  }, 30_000);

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
        expect(await tab.locator(".gp-pub-fields[inert]").count()).toBe(1);
        expect(await name.isDisabled()).toBe(false);
        await tab.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit());
        await send.scrollIntoViewIfNeeded();
        await shoot(tab, `grids-data-public-busy-light-${view.name}`);
        await requestReached.promise;
        await answer();
        await tab.getByText("Ob das Formular angekommen ist, ist nicht bestätigt.", { exact: true }).waitFor();
        expect(attempts).toHaveLength(1);
        expect(await name.inputValue()).toBe("Mia Lindqvist");
        expect(await name.isDisabled()).toBe(true);
        expect(await tab.getByRole("button", { name: "Erneut versuchen", exact: true }).count()).toBe(1);
        const retry = tab.getByRole("button", { name: "Erneut versuchen", exact: true });
        await retry.scrollIntoViewIfNeeded();
        await shoot(tab, `grids-data-public-failed-light-${view.name}`);
        requestReached = Promise.withResolvers<void>();
        // the redirect after success is the page leaving on purpose: no "leave this page?" question may block it
        const dialogs: string[] = [];
        tab.on("dialog", (dialog) => {
          dialogs.push(dialog.type());
          void dialog.dismiss();
        });
        // the first answer has no content, so this document stays after its navigation started and can be looked at
        let arrivals = 0;
        await tab.route(`${origin}/share/grids/forms/finished`, (route) => {
          arrivals++;
          return route.fulfill(arrivals === 1 ? { status: 204 } : { contentType: "text/html", body: "<p>Angekommen</p>" });
        });
        await retry.click();
        await tab.locator('button[aria-busy="true"]').waitFor();
        await requestReached.promise;
        // until the answer comes, the form stays locked
        expect(await retry.getAttribute("aria-busy")).toBe("true");
        expect(await name.isDisabled()).toBe(true);
        const leaving = tab.waitForResponse(`${origin}/share/grids/forms/finished`);
        await answer();
        await leaving;
        await settled(tab);
        // the send arrived and the next page is on its way: the form stays busy and takes no second send
        expect(await retry.getAttribute("aria-busy")).toBe("true");
        expect(await tab.locator(".gp-pub-fields[inert]").count()).toBe(1);
        expect(await name.isDisabled()).toBe(true);
        await tab.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit());
        await settled(tab);
        expect(attempts).toHaveLength(2);
        await tab.evaluate((address) => location.assign(address), `${origin}/share/grids/forms/finished`);
        await tab.waitForURL(`${origin}/share/grids/forms/finished`);
        expect(dialogs).toEqual([]);
        expect(attempts).toHaveLength(2);
        expect(attempts[1]).toEqual(attempts[0]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("short defaulted choices are radios; optional choices without a default stay clearable and larger choices stay Selects", async () => {
    const { context, tab } = await open(views[0]!, "/share/grids/forms/frm_test?rich&empty&short");
    try {
      expect(await tab.getByRole("radio").count()).toBe(2); // required Abholung
      const bike = tab.getByRole("combobox", { name: /^Fahrrad/ });
      await bike.click();
      await tab.getByRole("option", { name: "Gazelle Orange C7", exact: true }).click();
      await bike.click();
      await tab.getByRole("option", { name: "Keine Auswahl", exact: true }).click();
      expect(await bike.textContent()).toContain("Keine Auswahl");
      const time = tab.getByRole("group", { name: /^Abholzeit/ });
      await time.getByRole("textbox", { name: "Tag", exact: true }).fill("03.12.2026");
      await time.getByRole("textbox", { name: "Tag", exact: true }).press("Tab");
      await time.getByRole("textbox", { name: "Uhrzeit", exact: true }).fill("9:30");
      await time.getByRole("textbox", { name: "Uhrzeit", exact: true }).press("Tab");
      // the moment is sent in the visitor's zone, the cleared choice not at all
      await tab.getByRole("textbox", { name: "Name", exact: true }).fill("Mia Lindqvist");
      await tab.getByRole("textbox", { name: "E-Mail", exact: true }).fill("mia.lindqvist@example.org");
      await tab.getByRole("textbox", { name: "Was ist zu tun?", exact: true }).fill("Bremsen");
      await tab.getByRole("radio", { name: "Ich bringe es vorbei" }).check();
      await tab.getByRole("textbox", { name: "Anzahl Räder", exact: true }).fill("2");
      submissions.length = 0;
      await send(tab);
      expect(submissions).toHaveLength(1);
      expect(submissions[0]).toMatchObject({ data: { F9: "2026-12-03T08:30:00.000Z" } });
      expect(submissions[0]).not.toHaveProperty("data.F3");
      await tab.goto(`${origin}/share/grids/forms/frm_test?rich&short`);
      await settled(tab);
      expect(await tab.getByRole("radio").count()).toBe(5); // optional Fahrrad has a default
      expect(await tab.getByRole("combobox", { name: /^Fahrrad/ }).count()).toBe(0);
      await tab.goto(`${origin}/share/grids/forms/frm_test`);
      await settled(tab);
      expect(await tab.getByRole("combobox", { name: /^Fahrrad/ }).count()).toBe(1); // five options
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the document is paper directly on the wash, with one download and inline facts", async () => {
    const { context, tab } = await open(views[0]!, "/share/grids/documents/gdl_test");
    try {
      expect(await tab.getByRole("link", { name: "Herunterladen" }).count()).toBe(1);
      expect(await tab.locator(".gp-pub-head p").textContent()).toBe("Geteilt von Werkstatt Kern");
      expect(
        await tab.locator(".gp-pub-a4").evaluate((paper) => ({
          width: paper.getBoundingClientRect().width,
          radius: getComputedStyle(paper).borderRadius,
          border: getComputedStyle(paper).borderTopWidth,
          stage: getComputedStyle(paper.parentElement!).backgroundColor,
        })),
      ).toEqual({ width: 520, radius: "4px", border: "1px", stage: "rgba(0, 0, 0, 0)" });
      expect((await measureV2Layout(tab, { root: ".minimal-reception-task", skip: ".gp-pubdoc" })).problems).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("the document stands in the Empfang frame: the operator's plate, a column of 640 px, the wash, the footer and the download first", async () => {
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
        // the keyboard reaches the one download first, past the plate, above the first page
        await tab.keyboard.press("Tab");
        const focused = tab.locator(":focus");
        expect(await focused.getAttribute("href")).toBe("/share/grids/documents/gdl_test/download");
        await settled(tab);
        const box = await focused.boundingBox();
        expect(box!.y).toBeLessThan((await tab.locator(".gp-pub-prev").boundingBox())!.y);
        if (view.width < 768) expect(box!.width).toBe(view.width - 32);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("the form, receipt, document and unavailable messages pass axe at 1440, 1024 and 390 px", async () => {
    for (const view of views)
      for (const address of [
        "/share/grids/forms/frm_test",
        "/share/grids/forms/frm_test?rich",
        "/share/grids/forms/gone",
        "/share/grids/documents/gdl_test",
        "/share/grids/documents/gone",
      ]) {
        const { context, tab } = await open(view, address);
        try {
          expect(await violations(tab)).toEqual([]);
          if (address.includes("frm_test")) {
            await send(tab);
            expect(await violations(tab)).toEqual([]);
          }
        } finally {
          await context.close();
        }
      }
  }, 120_000);
});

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
