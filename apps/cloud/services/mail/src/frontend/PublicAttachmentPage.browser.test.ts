import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appAccentStyle, appV2InkStyle } from "@k2b/cloud/ssr/app-appearance";
import { withCoreStylesheet } from "@k2b/cloud/ssr/testing";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";

// The page before a password-protected attachment downloads, as the server renders it inside `MinimalLayout ui="v2"`
// beside a Core that serves v2.css. It has no island: the browser gets the server's page alone, and the password goes
// out as a plain form post, so it also unlocks without JavaScript. Layout rules at 1440 and 390 px, the plain and the
// worst case, a wrong password at its field, and the post the route reads (`password`, urlencoded, same address).
const root = mkdtempSync(resolve(tmpdir(), "mail-public-attachment-browser-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: PublicAttachmentPage } = await import("./PublicAttachmentPage");
const { app } = await import("../config");

const ui = resolve(import.meta.dir, "../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const address = "/share/mail/attachments/tok_Example01";
const shotsDir = process.env.MAIL_PUBLIC_UNLOCK_SHOTS;

type State = "plain" | "wrong" | "worst" | "ready" | "gone" | "limited";
type View = { name: string; width: number; height: number; touch: boolean };
const views: View[] = [
  { name: "1440", width: 1440, height: 900, touch: false },
  { name: "390", width: 390, height: 844, touch: true },
];

/** The page's HTML as the route sends it: a protected link never names its file and never tells its size. */
const serverPage = async (state: State) => {
  const page: { appUi?: "v2"; stylesheets?: "v2"; title?: string } = {};
  const settings = {
    app: { name: state === "worst" ? "Fahrradwerkstatt Kern & Solberg – Reparatur, Verleih und Ersatzteile" : "Werkstatt Kern" },
  };
  const runtime = {
    apps: [
      {
        id: "legal",
        routes: [],
        legalLinks: [
          { label: "Impressum", href: "/impressum" },
          { label: "Datenschutz", href: "/datenschutz" },
        ],
      },
    ],
  };
  const c = {
    get: (key: string) => (key === "page" ? page : key === "runtime" ? runtime : key === "settings" ? settings : undefined),
    req: { raw: { headers: new Headers({ "Accept-Language": "de" }), url: `${origin}${address}` } },
  } as unknown as Parameters<typeof PublicAttachmentPage>[0]["c"];
  const html = await withCoreStylesheet(() =>
    renderToString(() =>
      createComponent(PublicAttachmentPage, {
        c,
        locale: "de",
        state:
          state === "ready"
            ? { kind: "ready", filename: "Mietvertrag-Entwurf.pdf", byteLength: 1_258_291, downloadHref: address }
            : state === "gone" || state === "limited"
              ? { kind: state }
              : { kind: "unlock", error: state === "plain" ? undefined : "Das Passwort stimmt nicht, oder der Link gilt nicht mehr." },
      }),
    ),
  );
  expect(page.stylesheets).toBe("v2");
  const accent = app.meta.appearance?.accent;
  return { html, style: [appAccentStyle(accent), appV2InkStyle(accent)].filter(Boolean).join(";") };
};

let browser: Browser;
let css: string;
beforeAll(async () => {
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", ui))).default;
  const styles = [
    resolve(import.meta.dir, "../styles/app.css"),
    resolve(import.meta.dir, "../../../../../../packages/cloud/src/styles/global.css"),
  ];
  const built = await Promise.all(styles.map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })));
  for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  const [appCss, globalCss] = await Promise.all(built.map((build) => build.outputs[0]!.text()));
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = ["@layer properties, theme, base, components, utilities;", appCss, globalCss, v2Css].join("\n");
  if (shotsDir) mkdirSync(shotsDir, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (view: View, state: State, posts: string[] = []) => {
  const rendered = await serverPage(state);
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
    locale: "de-DE",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  const document = (body: string) =>
    `<!doctype html><html lang="de" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Anhang herunterladen</title>` +
    `<link rel="stylesheet" href="${origin}/ui/onest.css"><link rel="stylesheet" href="${origin}/ui/tabler.css"><style>${css}</style></head>` +
    `<body class="k2b-ui k2-ui" style="${rendered.style}">${body}</body></html>`;
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith("/ui/")) return route.fulfill({ path: resolve(ui, "dist", url.pathname.slice(4)) });
    // Core serves the installation's logo, Cloud's own without one
    if (url.pathname === "/branding/logo") return route.fulfill({ path: resolve(ui, "../cloud/public/logo.svg") });
    if (url.pathname === address && route.request().method() === "POST") {
      posts.push(`${route.request().headers()["content-type"]} ${route.request().postData() ?? ""}`);
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: document("<p>unlocked</p>") });
    }
    if (url.pathname === address) return route.fulfill({ contentType: "text/html; charset=utf-8", body: document(rendered.html) });
    return route.fulfill({ status: 404, body: "" });
  });
  await tab.goto(`${origin}${address}`);
  await tab.evaluate(() => window.document.fonts.ready);
  await settled(tab);
  return { context, tab, errors };
};

const shoot = async (tab: Page, name: string) => {
  if (shotsDir) await tab.screenshot({ path: join(shotsDir, `${name}.png`), fullPage: true });
};

const headings: Record<State, string> = {
  plain: "Geschützter Anhang",
  wrong: "Geschützter Anhang",
  worst: "Geschützter Anhang",
  ready: "Mietvertrag-Entwurf.pdf",
  gone: "Dieser Link gilt nicht mehr",
  limited: "Zu viele Versuche",
};

describe("public attachment page on v2", () => {
  for (const state of ["plain", "wrong", "worst", "ready", "gone", "limited"] as const)
    for (const view of views)
      test(`${state} at ${view.name} px keeps the layout rules`, async () => {
        const { context, tab, errors } = await open(view, state);
        try {
          // the v2 parts of the page (the field and its action) keep their rules; the rest is the ported task
          if (state === "plain" || state === "wrong" || state === "worst") {
            const outline = await describeV2Page(tab, ".minimal-layout");
            expect(outline.includes("Problems (") ? outline : "").toBe("");
          }
          const layout = await measureV2Layout(tab, { root: ".minimal-reception-task" });
          expect(layout.problems).toEqual([]);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
          // the Empfang frame: the operator's plate on top, the task in the column of a form (360 px)
          expect(await tab.locator(".minimal-reception-house").textContent()).toBe(
            state === "worst" ? "Fahrradwerkstatt Kern & Solberg – Reparatur, Verleih und Ersatzteile" : "Werkstatt Kern",
          );
          const column = await tab.locator(".minimal-reception-col").boundingBox();
          expect(Math.round(column!.width)).toBe(Math.min(360, view.width - 32));
          // one heading; before the password nothing names the file
          expect(await tab.getByRole("heading", { level: 1 }).textContent()).toBe(headings[state]);
          if (state === "plain" || state === "wrong" || state === "worst") {
            const field = tab.getByLabel("Passwort", { exact: true });
            expect(await field.getAttribute("type")).toBe("password");
            expect(await field.getAttribute("autocomplete")).toBe("current-password");
            const submit = tab.getByRole("button", { name: "Download freigeben" });
            const [fieldBox, submitBox] = await Promise.all([tab.locator('[data-k2-part="Input"]').boundingBox(), submit.boundingBox()]);
            // the one action across the column under its field
            expect(Math.round(submitBox!.width)).toBe(Math.round(fieldBox!.width));
            expect(submitBox!.y).toBeGreaterThan(fieldBox!.y + fieldBox!.height);
            if (state !== "plain") {
              // the error stands at its field and is what assistive technology hears with it
              const message = tab.locator('[data-k2-part="Field"] [role="alert"]');
              expect(await message.textContent()).toContain("Das Passwort stimmt nicht");
              expect(await field.getAttribute("aria-invalid")).toBe("true");
              expect(await field.getAttribute("aria-describedby")).toBe(await message.getAttribute("id"));
            }
          }
          if (state === "ready") {
            // the download is a plain link to the attachment's address, across the column
            const download = tab.getByRole("link", { name: "Herunterladen" });
            expect(await download.getAttribute("href")).toBe(address);
            expect(await tab.locator(".mp-ok").textContent()).toContain("Freigegeben");
          }
          if (state === "gone" || state === "limited") expect(await tab.locator("form").count()).toBe(0);
          await shoot(tab, `attachment-${state}-${view.name}`);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 20_000);

  for (const view of views)
    test(`at ${view.name} px the password goes out as the plain form post the route reads`, async () => {
      const posts: string[] = [];
      const { context, tab, errors } = await open(view, "plain", posts);
      try {
        // an empty field is not sent: the browser asks for it first
        await tab.getByRole("button", { name: "Download freigeben" }).click();
        expect(posts).toEqual([]);
        const field = tab.getByLabel("Passwort", { exact: true });
        await field.fill("Kern & Solberg 2026");
        await field.press("Enter");
        await tab.getByText("unlocked").waitFor();
        expect(posts).toEqual(["application/x-www-form-urlencoded password=Kern+%26+Solberg+2026"]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 20_000);
});
