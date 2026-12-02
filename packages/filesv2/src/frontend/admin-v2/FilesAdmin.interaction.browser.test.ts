import { afterAll, beforeAll, expect, test } from "bun:test";
import { basename, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../ui/test/browser";

// The deeds of the Files administration with its islands running: what each sends, and what it asks first. The
// pictures of every state are FilesAdmin.browser.test.ts.
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let sent: { method: string; path: string; body: unknown }[] = [];
beforeAll(async () => {
  const ui = resolve(import.meta.dir, "../../../../ui");
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const built = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "FilesAdmin.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    splitting: true,
    naming: { entry: "entry.js", chunk: "chunk-[hash].js" },
    plugins: [
      {
        name: "files-admin-fixture",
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
  if (!built.success) throw new AggregateError(built.logs, "Files admin fixture build failed");
  const assets = new Map(await Promise.all(built.outputs.map(async (asset) => [basename(asset.path), await asset.arrayBuffer()] as const)));
  // the plugin belongs to Cloud, as in the other browser tests
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", resolve(import.meta.dir, "../../../../cloud")))).default;
  const css = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../../styles.css")], plugins: [tailwind] });
  if (!css.success) throw new AggregateError(css.logs, "Files admin styles failed");
  const styles =
    (await css.outputs[0]!.text()) +
    (await Bun.file(resolve(import.meta.dir, "../../../../ui/src/v2/v2.css")).text()) +
    (await Bun.file(resolve(import.meta.dir, "../../styles/admin.port.css")).text());
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/styles.css") return new Response(styles, { headers: { "Content-Type": "text/css" } });
      if (url.pathname.startsWith("/api/")) {
        sent.push({
          method: request.method,
          path: url.pathname,
          body: request.method === "GET" ? null : await request.json().catch(() => null),
        });
        return Response.json({ id: "op", state: "complete", path: "" });
      }
      const asset = assets.get(url.pathname.slice(1));
      if (asset) return new Response(asset, { headers: { "Content-Type": "application/javascript" } });
      return new Response(
        `<!doctype html><html lang="de" class="light"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/styles.css"></head><body class="k2b-ui" style="margin:0;height:100vh"><script id="cloud-shell-data" type="application/json">{"cloudOrigin":"https://cloud.example.org"}</script><div id="app" class="k2-ui" data-k2-host-navigation style="display:flex;height:100%"></div><script type="module" src="/entry.js"></script></body></html>`,
        { headers: { "Content-Type": "text/html" } },
      );
    },
  });
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
});

const open = async (state: string) => {
  sent = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${server.url.href}?state=${state}`);
  await settled(page);
  return page;
};
const posted = (path: string) => sent.filter((request) => request.method !== "GET" && request.path === path);

/** Saving reloads this document. The old bar can detach before that reload commits. */
const saveSettings = async (page: Page) => {
  // Subscribe before clicking: the URL stays the same, so a URL check cannot prove the new document loaded.
  await Promise.all([page.waitForEvent("domcontentloaded"), page.getByRole("button", { name: "Speichern" }).click()]);
  await page.getByLabel("Token").waitFor({ state: "visible" });
  expect(await page.getByLabel("Token").inputValue()).toBe("");
  expect(await page.getByRole("button", { name: "Speichern" }).count()).toBe(0);
};

test("deleting a directory for good asks for its full path and keeps the button off until it matches", async () => {
  const page: Page = await open("ablagen-detail");
  try {
    const errors = pageErrors(page);
    await page.getByRole("button", { name: "Endgültig löschen" }).first().click();
    const dialog = page.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: "Endgültig löschen" });
    expect(await confirm.isDisabled()).toBe(true);
    await dialog.getByRole("textbox", { name: "Gib zur Bestätigung den vollständigen Pfad ein" }).fill("homes/ina");
    await dialog.getByText("Der Pfad stimmt noch nicht überein.").waitFor({ state: "visible" });
    expect(await confirm.isDisabled()).toBe(true);
    await dialog.getByRole("textbox", { name: "Gib zur Bestätigung den vollständigen Pfad ein" }).fill("homes/ina.berg");
    await confirm.click();
    await page.waitForFunction(() => document.querySelector("[role=dialog]") === null);
    expect(posted("/api/filesv2/admin/directories/delete").map((request) => request.body)).toEqual([
      { area: "cloud", kind: "users", name: "ina.berg", confirmPath: "homes/ina.berg" },
    ]);
    // reading the page again after the deed is the harness's page, which has no server: its aborted transition is no fault
    expect(errors.filter((error) => !error.includes("Transition was aborted"))).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("archiving asks for the archive path, with the configured one first", async () => {
  const page = await open("ablagen-detail");
  try {
    await page.getByRole("button", { name: "Archivieren" }).first().click();
    const dialog = page.getByRole("dialog");
    expect(await dialog.getByRole("textbox", { name: "Archivpfad" }).inputValue()).toBe("archive");
    await dialog.getByRole("button", { name: "Archivieren" }).click();
    await page.waitForFunction(() => document.querySelector("[role=dialog]") === null);
    expect(posted("/api/filesv2/admin/directories/archive").map((request) => request.body)).toEqual([
      { area: "cloud", kind: "users", name: "ina.berg", archivePath: "archive" },
    ]);
  } finally {
    await page.close();
  }
}, 60_000);

test("revoking a link asks first and sends only after yes", async () => {
  const page = await open("freigaben-detail");
  try {
    await page.getByRole("button", { name: "Link widerrufen" }).click();
    const question = page.getByRole("alertdialog");
    await question.getByRole("button", { name: "Abbrechen" }).click();
    expect(sent.filter((request) => request.method === "POST")).toEqual([]);
    await page.getByRole("button", { name: "Link widerrufen" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Widerrufen" }).click();
    await page.waitForFunction(() => document.querySelector("[role=alertdialog]") === null);
    expect(sent.filter((request) => request.method === "POST").map((request) => request.path)).toEqual([
      expect.stringMatching(/^\/api\/filesv2\/admin\/shares\/[0-9a-f-]+\/revoke$/),
    ]);
  } finally {
    await page.close();
  }
}, 60_000);

test("settings save the changed values with the floating bar; the token only when typed", async () => {
  const page = await open("einstellungen");
  try {
    expect(await page.getByRole("button", { name: "Speichern" }).count()).toBe(0);
    await page.getByRole("textbox", { name: "Adresse" }).last().fill("https://office.example.org/");
    await saveSettings(page);
    const saved = posted("/api/filesv2/admin/configuration");
    expect(saved).toHaveLength(1);
    expect(saved[0]!.body).toMatchObject({ collabora: { url: "https://office.example.org/" }, activityRetentionDays: 365 });
    expect(saved[0]!.body).not.toHaveProperty("token");
    await page.getByLabel("Token").fill("secret-token");
    await saveSettings(page);
    expect(posted("/api/filesv2/admin/configuration")[1]!.body).toMatchObject({ token: "secret-token" });
  } finally {
    await page.close();
  }
}, 60_000);

test("a retention outside 30 to 3,650 days is not sent and the bar says why", async () => {
  const page = await open("einstellungen");
  try {
    await page.getByRole("spinbutton", { name: "Aufbewahren für" }).fill("20");
    await page.getByRole("button", { name: "Speichern" }).click();
    await page.getByText("Gib eine ganze Zahl von 30 bis 3.650 Tagen ein.").waitFor({ state: "visible" });
    expect(posted("/api/filesv2/admin/configuration")).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);
