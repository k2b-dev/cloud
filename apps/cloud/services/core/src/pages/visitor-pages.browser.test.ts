import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { User } from "@k2b/cloud/contracts";
import { auth } from "@k2b/cloud/server";
import * as services from "@k2b/cloud/services";
import { withCoreStylesheet } from "@k2b/cloud/ssr/testing";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import { Hono } from "hono";
import type { Browser } from "playwright";
import { launchBrowser, settled } from "../../../../../../packages/ui/test/browser";
import { paintedContrast } from "../../../../../../packages/ui/test/painted-contrast";
import { plexPreloads } from "../../../../../../packages/ui/test/plex-preloads";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { authMessages } from "./auth/messages";
import { corePageMessages } from "./messages";

// Core's other visitor pages in the Empfang frame, beside the sign-in page (auth/page.browser.test.ts): the terms
// consent, a legal text with and without content, the password reset and the expired password. Each is one centred
// column under the operator's plate, a phone's width less its 16 px edges; only a real engine lays that out.
const root = mkdtempSync(join(tmpdir(), "core-visitor-pages-browser-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: consent } = await import("./auth/consent.page");
const { makeLegalPage } = await import("./legal/page-handler");
const { default: passwordReset } = await import("./auth/password-reset/page");
const { default: newPassword } = await import("./auth/new-password/page");
const { buildFontAssets } = await import("../../scripts/font-assets");
const { buildTablerIconAssets } = await import("../../scripts/tabler-assets");
const origin = "https://cloud.example.test";

// An invented privacy text: headings, a list, a link and a paragraph long enough to wrap.
// The operator wrote it in German, as a venue in Germany does; the page shows it as written in every language.
const privacyText = [
  "## Wer verantwortlich ist",
  "Kulturhaus Beispiel e. V., Musterweg 1, 12345 Beispielstadt.",
  "## Was diese Cloud speichert",
  "- deinen Namen und deine E-Mail-Adresse, um dich anzumelden",
  "- die Dateien und Notizen, die du anlegst, bis du sie löschst",
  "- Anmeldezeiten für 30 Tage, zum Schutz deines Kontos",
  "Diese Cloud läuft auf den eigenen Servern des Vereins. Nichts wird an Werbende weitergegeben oder verkauft, und jede Person kann unter [datenschutz@example.org](mailto:datenschutz@example.org) eine Kopie oder die Löschung ihrer Daten verlangen.",
].join("\n\n");

const pendingUser: User = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "consent-reader",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Ada",
  sn: "Reader",
  displayName: "Ada Reader",
  mail: "ada@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};

let legalContent = privacyText;
const spies: Array<{ mockRestore(): void }> = [];
beforeEach(() => {
  legalContent = privacyText;
  spies.push(
    spyOn(services.coreSettings, "get").mockImplementation(
      async (key) =>
        (key === "app.name"
          ? "Kulturhaus Cloud"
          : key === "legal.privacy.mode"
            ? "local"
            : key === "legal.privacy.content"
              ? legalContent
              : undefined) as never,
    ),
    spyOn(auth.session, "getToken").mockReturnValue(null),
    spyOn(services.legalConsent, "pending").mockResolvedValue({ user: pendingUser, sid: "consent-session", authEpoch: 0 }),
    spyOn(services.legalConsent, "review").mockResolvedValue({
      documents: [
        { kind: "terms", mode: "local", value: "Terms", updatedAt: null, changed: false, changes: [] },
        { kind: "privacy", mode: "local", value: "Privacy", updatedAt: null, changed: false, changes: [] },
      ],
      acceptedAt: null,
      version: "a".repeat(64),
    }),
  );
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

let browser: Browser;
let css: string;
beforeAll(async () => {
  // As the page template links them on a v2 visitor page: Core's own stylesheet, then Core's v2.css.
  const built = await Promise.all([
    Bun.build({ entrypoints: [resolve(import.meta.dir, "../styles/app.css")], plugins: [tailwind] }),
    Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../../../packages/cloud/src/styles/v2-page.css")] }),
  ]);
  for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  css = (await Promise.all(built.map((build) => build.outputs[0]!.text()))).join("\n");
  await buildFontAssets(join(root, "public"));
  await buildTablerIconAssets(join(root, "public"));
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

type Locale = "en" | "de";
type Visit = { path: string; handlers: typeof consent };
const pages = {
  consent: { path: "/auth/continue", handlers: consent },
  legal: { path: "/legal/privacy", handlers: makeLegalPage("privacy") },
  "legal-empty": { path: "/legal/privacy", handlers: makeLegalPage("privacy") },
  "reset-request": { path: "/auth/password-reset", handlers: passwordReset },
  "reset-complete": { path: "/auth/password-reset?token=fixture-reset-token", handlers: passwordReset },
  "new-password": { path: "/auth/new-password?ipa-uid=mira", handlers: newPassword },
} satisfies Record<string, Visit>;
type Name = keyof typeof pages;

const headings = (locale: Locale): Record<Name, string> => {
  const t = authMessages.resolve([locale]).t;
  const legal = corePageMessages.resolve([locale]).t.privacy;
  return {
    consent: t.consentTitle,
    legal,
    "legal-empty": legal,
    "reset-request": t.resetYourPassword,
    "reset-complete": t.setNewPassword,
    "new-password": t.setNewPassword,
  };
};
// The field that takes the focus when the page opens; the consent and the legal text have none.
const focused: Record<Name, string[]> = {
  consent: [],
  legal: [],
  "legal-empty": [],
  "reset-request": ["input email"],
  "reset-complete": ["input password"],
  "new-password": ["input password"],
};

/** The server-rendered page body, its attributes (the v2 scope) and its content. */
const render = async (visit: Visit, locale: Locale) => {
  const legalLinks = (locale === "de" ? ["Impressum", "Datenschutz", "Nutzungsbedingungen"] : ["Imprint", "Privacy", "Terms"]).map(
    (label, index) => ({ label, href: ["/impressum", "/legal/privacy", "/legal/terms"][index]! }),
  );
  const pathname = visit.path.split("?")[0]!;
  const app = new Hono()
    .use((c, next) => {
      c.set("runtime" as never, { apps: [{ id: "legal-probe", routes: [], legalLinks }] } as never);
      return next();
    })
    .get(pathname, ...visit.handlers);
  const response = await withCoreStylesheet(() => app.request(`${origin}${visit.path}`, { headers: { Cookie: `cloud.locale=${locale}` } }));
  expect(response.status).toBe(200);
  const [, attributes, content] = /<body([^>]*)>([\s\S]*)<\/body>/.exec(await response.text())!;
  return { attributes: attributes!, content: content! };
};

/**
 * One page as the server sends it, measured: its own scripts never run (the content security policy allows none),
 * Playwright still measures it. With `CLOUD_VISITOR_SHOTS` set, a full-page image lands in that folder.
 */
const measure = async (name: Name, width: number, locale: Locale, theme: "light" | "dark" = "light", shot?: string, accent?: string) => {
  const view = width < 1024 ? { width, height: 844, touch: true } : { width, height: 900, touch: false };
  const tab = await browser.newPage({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 2,
    isMobile: view.touch,
    hasTouch: view.touch,
  });
  try {
    // the faces as the page head preloads them, so the first frame shows Plex (fonts.css answers once they are served)
    const plex = plexPreloads(`${origin}/public/fonts/`);
    await tab.route(`${origin}/public/**`, (route) => plex.fulfill(route, join(root, new URL(route.request().url()).pathname)));
    await tab.route(`${origin}/branding/logo`, (route) =>
      route.fulfill({ path: resolve(import.meta.dir, "../../../../../../packages/cloud/public/logo.svg") }),
    );
    const page = await render(pages[name], locale);
    await plex.show(
      tab,
      `${origin}/`,
      `<!doctype html><html lang="${locale}" class="${theme}"><head><meta http-equiv="Content-Security-Policy" content="script-src &#39;none&#39;"><base href="${origin}/"><meta name="viewport" content="width=device-width, initial-scale=1">` +
        `${plex.links}<link rel="stylesheet" href="${origin}/public/fonts.css"><link rel="stylesheet" href="${origin}/public/tabler-icons.css"><style>${css}</style><style>solid-client,solid-island{display:contents}</style></head>` +
        `<body${page.attributes}>${page.content}</body></html>`,
    );
    await tab.evaluate(() => document.fonts.ready);
    if (accent)
      await tab.locator("main").evaluate((main, accent) => (main as HTMLElement).style.setProperty("--k2-primary", accent), accent);
    await settled(tab);
    // the page's own task; the frame around it (its plate) is the frame's, measured by its own tests
    const layout = await measureV2Layout(tab, { root: ".minimal-reception-task" });
    const shots = process.env.CLOUD_VISITOR_SHOTS;
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await tab.screenshot({ path: join(shots, `${shot ?? `${name}-${locale}-${width}`}.png`), fullPage: true });
    }
    const changed = (await tab.locator(".cv-changed").count()) > 0;
    await tab
      .locator(".cv-mark")
      .evaluateAll((marks) => marks.forEach((mark, index) => mark.setAttribute("data-contrast-index", String(index))));
    const ratios =
      name === "consent"
        ? await paintedContrast(tab, [
            ...(!changed
              ? [{ name: "separator", selector: ".cv-row", property: "borderBottomColor" as const, ground: ".cv-row", outside: true }]
              : [
                  {
                    name: "changedEdge",
                    selector: ".cv-changed",
                    property: "borderTopColor" as const,
                    ground: ".cv-changed",
                    outside: true,
                  },
                  {
                    name: "changedFill",
                    selector: ".cv-changed",
                    property: "backgroundColor" as const,
                    ground: ".cv-changed",
                    outside: true,
                  },
                  { name: "changedText", selector: ".cv-changed-body", ground: ".cv-changed" },
                  { name: "changedWhen", selector: ".cv-changed-when", ground: ".cv-changed" },
                  { name: "changedMeta", selector: ".cv-changed .cv-row-meta", ground: ".cv-changed" },
                  { name: "changedLink", selector: ".cv-changed-body a", ground: ".cv-changed" },
                ]),
            { name: "documentName", selector: ".cv-row .cv-row-name", ground: ".cv-row" },
            { name: "documentMeta", selector: ".cv-row .cv-row-meta", ground: ".cv-row" },
            ...[0, 1].flatMap((index) => [
              {
                name: `mark${index}Fill`,
                selector: `.cv-mark[data-contrast-index="${index}"]`,
                property: "backgroundColor" as const,
                ground: `.cv-mark[data-contrast-index="${index}"]`,
                outside: true,
              },
              {
                name: `mark${index}Icon`,
                selector: `.cv-mark[data-contrast-index="${index}"]`,
                ground: `.cv-mark[data-contrast-index="${index}"]`,
              },
            ]),
          ])
        : {};
    const boxes = await tab.evaluate(() => {
      const box = (element: Element | null) => {
        if (!element) return undefined;
        const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
        return { left, right, top, bottom, width, height };
      };
      return {
        column: box(document.querySelector(".minimal-reception-col")),
        footer: box(document.querySelector("footer")),
        heading: document.querySelector("main h1")?.textContent?.trim(),
        autofocus: Array.from(document.querySelectorAll("main [autofocus]")).map(
          (element) => `${element.tagName.toLowerCase()} ${element.getAttribute("type") ?? "text"}`,
        ),
        legal: Array.from(document.querySelectorAll("footer nav a")).map((link) => link.textContent?.trim()),
        // v1 parts and Tailwind's sign-in frame; the v2 scope on the body is the only k2b- class left. Prose keeps the
        // link hooks of the shared Markdown renderer.
        v1: Array.from(document.body.querySelectorAll("[class*='k2b-'], [class*='standalone-'], [class*='auth-']"))
          .filter((element) => !element.closest("[data-k2-prose]"))
          .map((element) => element.className),
        // a field or a send button outside any form would send nothing on Enter or press
        unbound: Array.from(
          document.querySelectorAll<HTMLInputElement | HTMLButtonElement>("main input:not([type=checkbox]), main button[type=submit]"),
        )
          .filter((element) => !element.form)
          .map((element) => element.outerHTML.slice(0, 80)),
        scrollWidth: document.documentElement.scrollWidth,
        // Controls and words the column cuts off at its edge (it clips, so the page itself never scrolls sideways).
        cut: (() => {
          const column = document.querySelector(".minimal-reception-col")!.getBoundingClientRect();
          return Array.from(document.querySelectorAll(".minimal-reception-col :is(a, button, input, label, h1, [role=tab])"))
            .filter((element) => {
              // the words where there are words (a text button's hit area may reach past them), else the box
              const words = document.createRange();
              words.selectNodeContents(element);
              const text = element.textContent?.trim() ? words.getBoundingClientRect() : undefined;
              const box = text && text.width > 0 ? text : element.getBoundingClientRect();
              return box.width > 0 && (box.left < column.left - 0.5 || box.right > column.right + 0.5);
            })
            .map((element) => element.textContent?.trim() || element.tagName.toLowerCase());
        })(),
        legalVersion: document.querySelector("[data-legal-version]")?.getAttribute("data-legal-version"),
        emailWords: (() => {
          const lede = document.querySelector(".cv-lede");
          const text = lede?.firstChild;
          if (!text || text.nodeType !== Node.TEXT_NODE) return [];
          return [...(text.textContent ?? "").matchAll(/E-\u2060?Mail-\u2060?Adresse/g)].map((match) => {
            const range = document.createRange();
            range.setStart(text, match.index);
            range.setEnd(text, match.index + match[0].length);
            return { word: match[0], lines: range.getClientRects().length };
          });
        })(),
        // what prints: the legal text alone, without the page around it
        printed: Array.from(document.querySelectorAll("[data-print-region]")).map((region) => region.textContent?.trim().slice(0, 20)),
      };
    });
    // On paper: what shows of the head, the footer and the printed text
    await tab.emulateMedia({ media: "print" });
    await settled(tab);
    const paper = await tab.evaluate(() => {
      const shown = (selector: string) => {
        const element = document.querySelector(selector);
        return element ? element.getClientRects().length > 0 : false;
      };
      return {
        head: shown('[data-slot="head"]'),
        footer: shown("footer"),
        region: shown("[data-print-region]"),
        text: document.querySelector("[data-print-region]")?.textContent?.trim().slice(0, 24),
      };
    });
    return { problems: layout.problems, paper, ratios, ...boxes };
  } finally {
    await tab.close();
  }
};

describe("Core visitor pages on v2", () => {
  for (const changed of [false, true])
    for (const [width, theme] of [
      [1440, "light"],
      [1440, "dark"],
      [390, "light"],
      [1024, "light"],
      [1024, "dark"],
    ] as const)
      test(`reception follow-up: ${changed ? "changed" : "first"} consent ${theme} at ${width}`, async () => {
        spies.push(
          spyOn(services.legalConsent, "review").mockResolvedValue({
            version: "a".repeat(64),
            acceptedAt: changed ? new Date("2026-10-01T12:00:00Z") : null,
            documents: [
              {
                kind: "terms",
                mode: "local",
                value: "Terms",
                updatedAt: new Date("2026-11-28T12:00:00Z"),
                changed,
                changes: changed ? ["Die Aufbewahrungsfrist ist jetzt klar beschrieben."] : [],
              },
              { kind: "privacy", mode: "local", value: "Privacy", updatedAt: null, changed: false, changes: [] },
            ],
          }),
        );
        const page = await measure("consent", width, "de", theme, `consent-${changed ? "changed" : "first"}-${theme}-${width}`);
        console.info(`CORE_WASH_CONTRAST blue ${theme} ${changed ? "changed" : "first"} ${JSON.stringify(page.ratios)}`);
        for (const [part, ratio] of Object.entries(page.ratios))
          expect(ratio, `${theme} ${part}`).toBeGreaterThan(
            part.endsWith("Edge") || part.endsWith("Fill") || part.endsWith("Icon") || part === "separator" ? 1 : 4.5,
          );
        if (width === 1440) {
          const orange = await measure("consent", width, "de", theme, undefined, "#ea580c");
          console.info(`CORE_WASH_CONTRAST orange ${theme} ${changed ? "changed" : "first"} ${JSON.stringify(orange.ratios)}`);
          for (const [part, ratio] of Object.entries(orange.ratios))
            expect(ratio, `orange ${theme} ${part}`).toBeGreaterThan(
              part.endsWith("Edge") || part.endsWith("Fill") || part.endsWith("Icon") || part === "separator" ? 1 : 4.5,
            );
        }
      }, 30_000);
  for (const [width, theme] of [
    [1440, "light"],
    [1440, "dark"],
    [390, "light"],
  ] as const)
    test(`reception follow-up: reset request ${theme} at ${width}`, async () => {
      const page = await measure("reset-request", width, "de", theme, `reset-request-${theme}-${width}`);
      expect(page.emailWords).toEqual([{ word: "E-\u2060Mail-\u2060Adresse", lines: 1 }]);
    }, 30_000);

  for (const name of Object.keys(pages) as Name[])
    test(`${name}: one centred Empfang column at 1440 and on the phone, clean in v2, in English and German`, async () => {
      if (name === "legal-empty") legalContent = "";
      for (const locale of ["en", "de"] as const)
        for (const width of [390, 1440]) {
          const context = `${name} ${locale} ${width}`;
          const page = await measure(name, width, locale);
          expect(page.problems, context).toEqual([]);
          expect(page.v1, context).toEqual([]);
          expect(page.scrollWidth, context).toBeLessThanOrEqual(width);
          expect(page.cut, context).toEqual([]);
          expect(page.unbound, context).toEqual([]);
          const column = page.column!;
          if (width === 1440) {
            // the Empfang column: a form's 360 px, a legal text's 640 px, centred in the window
            expect(column.width, context).toBe(name.startsWith("legal") ? 640 : 360);
            expect(Math.abs(column.left - (width - column.right)), context).toBeLessThanOrEqual(1);
            expect(column.top, context).toBeGreaterThanOrEqual(48);
          } else {
            // on the phone the column keeps the page's 16 px on each side and starts 40 px under the top
            expect([column.left, column.width, column.top], context).toEqual([16, width - 32, 40]);
          }
          expect(page.heading, context).toBe(headings(locale)[name]);
          expect(page.autofocus, context).toEqual(focused[name]);
          expect(page.legal, context).toEqual(
            locale === "de" ? ["Impressum", "Datenschutz", "Nutzungsbedingungen"] : ["Imprint", "Privacy", "Terms"],
          );
          expect(page.footer!.top, context).toBeGreaterThanOrEqual(column.bottom);
          // The smokes accept the terms by the version on the consent form.
          if (name === "consent") expect(page.legalVersion, context).toBe("a".repeat(64));
          expect(page.printed.length, context).toBe(name === "legal" ? 1 : 0);
          // the legal text prints alone: no head and no footer on paper
          if (name === "legal")
            expect(page.paper, context).toEqual({ head: false, footer: false, region: true, text: expect.stringMatching(/\S/) });
        }
    }, 60_000);
});
