import { afterAll, beforeAll, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserTestConditions, launchBrowser, launchHookMs, settled } from "../../../ui/test/browser";
import { html, installCompactShellHarness } from "../ssr/compact-shell.browser-harness";

// Design-review images of the v2 access dialog (not part of the suite; see `shots` below): the dialog over a real Cloud
// page with its shell (rail, header, the app's card), German, light, Onest and Tabler icons, invented people. A
// notebook's dialog in each state, the base view of a space, its read-only view and the worst case, at 1440 and 390 px.
// Run with CLOUD_SHOTS=<folder>.
const shots = process.env.CLOUD_SHOTS;
const ui = resolve(import.meta.dir, "../../../ui");
const dist = join(ui, "dist");
const origin = "https://cloud.example.test";
/** An invented installation's logo. */
const LOGO =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><rect width="20" height="20" rx="5" fill="#9a3412"/><text x="10" y="14.5" font-family="sans-serif" font-size="12" font-weight="600" text-anchor="middle" fill="#fff">L</text></svg>';

installCompactShellHarness(launchBrowser);

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "AccessDialogV2.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: browserTestConditions,
    plugins: [
      {
        name: "solid-sharing-v2-shots",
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
  if (!build.success) throw new AggregateError(build.logs, "Sharing v2 harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let harness: string;
beforeAll(async () => {
  if (!shots) return;
  harness = await buildHarness();
  mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** A Cloud page with its shell behind the dialog, with the page's fonts and icons, and the dialog's harness. */
const open = async (width: number, query: string) => {
  const phone = width < 768;
  const page = await browser.newPage({
    colorScheme: "light",
    viewport: { width, height: phone ? 844 : 900 },
    deviceScaleFactor: 2,
    ...(phone ? { isMobile: true, hasTouch: true } : {}),
  });
  // the real Cloud shell around the space settings the dialog opens from (`?page` of the harness)
  const shell = (await html("/app/mail/einstellungen?name=Spaces", { language: "de" }))
    .replace("</head>", `<link rel="stylesheet" href="/public/fonts.css"><link rel="stylesheet" href="/public/tabler-icons.css"></head>`)
    .replace("</body>", `<script src="/harness.js"></script></body>`)
    // the harness serves one app, Mail, renamed to Spaces above; its rail symbol follows, so the shell reads as Spaces
    .replaceAll("ti ti-mail", "ti ti-layout-kanban");
  await page.route(`${origin}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/share") return route.fulfill({ contentType: "text/html; charset=utf-8", body: shell });
    if (url.pathname === "/branding/logo") return route.fulfill({ contentType: "image/svg+xml", body: LOGO });
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/public/fonts.css")
      return route.fulfill({ contentType: "text/css", body: readFileSync(join(dist, "onest.css")) });
    if (url.pathname === "/public/tabler-icons.css")
      return route.fulfill({ contentType: "text/css", body: readFileSync(join(dist, "tabler.css")) });
    if (url.pathname.startsWith("/public/fonts/"))
      return route.fulfill({ contentType: "font/woff2", body: readFileSync(join(dist, "fonts", url.pathname.slice(14))) });
    if (/^\/public\/tabler-icons-[\w]+\.woff2$/.test(url.pathname))
      return route.fulfill({ contentType: "font/woff2", body: readFileSync(join(dist, url.pathname.slice(8))) });
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${origin}/share${query}&page`);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await settled(page);
  return { page, dialog };
};

const shoot = async (page: Page, name: string) => {
  await page.mouse.move(0, 0);
  await settled(page);
  await page.screenshot({ path: join(shots!, `${name}.png`) });
};

const row = (dialog: ReturnType<Page["getByRole"]>, name: string) => dialog.locator('[data-k2-part="Row"]').filter({ hasText: name });
/** The level menu of one row: its button says the level, the row says whose it is. */
const levelButton = (page: Page, name: string) =>
  row(page.getByRole("dialog"), name).getByRole("button", { name: /^(Ansehen|Bearbeiten|Verwalten)/ });

/** Adds Noah, gives Lea Bearbeiten and removes Jonas: three staged changes, as a person makes them. */
const stage = async (page: Page, dialog: ReturnType<Page["getByRole"]>) => {
  await dialog.getByRole("searchbox").fill("noah");
  await dialog.getByRole("button", { name: /Noah Becker/ }).click();
  await row(dialog, "Noah Becker").getByText("Neu").waitFor();
  await levelButton(page, "Lea Schmitt").click();
  // on the phone the menu is a sheet that slides in; pick once it rests
  await page.getByRole("menu").waitFor();
  await settled(page);
  await page.getByRole("menuitemradio", { name: /Bearbeiten/ }).click();
  await levelButton(page, "Jonas Weber").click();
  await page.getByRole("menuitem", { name: /Entfernen/ }).click();
  await row(dialog, "Jonas Weber").getByRole("button", { name: "Rückgängig" }).waitFor();
};

/** Each state of the editor, as the mockup shows it: name, address and what happens before the picture. */
const states: [string, string, (page: Page, dialog: ReturnType<Page["getByRole"]>) => Promise<void>][] = [
  ["01-wer-hat-zugriff", "?de&code", async () => {}],
  [
    "02-suche",
    "?de",
    async (_page, dialog) => {
      await dialog.getByRole("searchbox").fill("no");
      await dialog.getByText("Noah Becker").first().waitFor();
    },
  ],
  [
    "03-kennung",
    "?de",
    async (_page, dialog) => {
      await dialog.getByRole("searchbox").fill("code-7k2q9m4xwt");
      await dialog.getByText("Code von Protokolle Vorstand").first().waitFor();
    },
  ],
  [
    "04-niemand",
    "?de",
    async (_page, dialog) => {
      await dialog.getByRole("searchbox").fill("zz");
      await dialog.getByText("Niemand heißt", { exact: false }).waitFor();
    },
  ],
  [
    "05-stufe-aendern",
    "?de",
    async (page) => {
      await levelButton(page, "Lea Schmitt").click();
      await page.getByRole("menu").waitFor();
    },
  ],
  [
    "06-letzter-verwalter",
    "?de",
    async (page) => {
      await levelButton(page, "Mia Hoffmann").click();
      await page.getByRole("menu").waitFor();
    },
  ],
  ["07-entwurf", "?de", stage],
  [
    "08-entwurf-was-sich-aendert",
    "?de",
    async (page, dialog) => {
      await stage(page, dialog);
      const changes = dialog.getByRole("region", { name: /Was sich ändert/ });
      await changes.evaluate((section) => section.scrollIntoView({ block: "end" }));
    },
  ],
  [
    "09-speichern-fehlgeschlagen",
    "?de&saveFails",
    async (page, dialog) => {
      await dialog.getByRole("searchbox").fill("noah");
      await dialog.getByRole("button", { name: /Noah Becker/ }).click();
      await dialog.getByRole("button", { name: "Speichern" }).click();
      await dialog.getByText("Nicht gespeichert", { exact: false }).waitFor();
    },
  ],
  [
    "10-geerbt",
    "?de&inherited",
    async (_page, dialog) => {
      const inherited = dialog.getByRole("region", { name: /Geerbt/ });
      await inherited.evaluate((section) => section.scrollIntoView({ block: "end" }));
    },
  ],
  ["11-lange-liste", "?de&long", async () => {}],
  ["12-leer", "?de&empty", async () => {}],
  [
    "13-laden-fehlgeschlagen",
    "?de&loadFails",
    async (_page, dialog) => {
      await dialog.getByText("konnte nicht geladen werden", { exact: false }).waitFor();
    },
  ],
  ["14-nur-ansehen", "?de&readonly", async () => {}],
];

for (const width of [1440, 390])
  for (const [name, query, act] of states)
    test.skipIf(!shots)(
      `${name} ${width}`,
      async () => {
        const { page, dialog } = await open(width, query);
        try {
          await act(page, dialog);
          await shoot(page, `${name}-${width}`);
        } finally {
          await page.close();
        }
      },
      60_000,
    );
