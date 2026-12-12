import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { resolve } from "node:path";
import { validateNetworkAllowlist } from "@k2b/cloud/services/settings/validation";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../../ui/test/browser";

// The settings dialog needs real layout for its phone and desktop states, so it runs in a browser with the shipped
// stylesheets against a served settings API.
const buildHarness = async (): Promise<string> => {
  const ui = new URL("../../../../ui/", import.meta.url).pathname;
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [new URL("./AdminNotebooksAppSettings.browser-harness.tsx", import.meta.url).pathname],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-notebooks-admin-settings-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Notebooks admin settings harness build failed");
  return build.outputs[0]!.text();
};

const buildCss = async (entry: string): Promise<string> => {
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", new URL("../../../../cloud/", import.meta.url).pathname))).default;
  const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}`);
  return build.outputs[0]!.text();
};

const entry = (key: string, kind: string, label: string, description: string, value: unknown) => ({
  key,
  label,
  kind,
  description,
  default: value,
  value,
  isCustom: false,
  unreadable: false,
});
/** Invented settings in the shape of `GET /api/notebooks/admin/settings`. */
const settings = [
  entry(
    "notebooks.snapshot_allowed_targets",
    "string_list",
    "Snapshot allowed targets",
    "Exact internal S3 hosts, IPs or CIDRs. Changes apply to new snapshot requests.",
    ["minio.internal", "10.20.0.0/16"],
  ),
  entry(
    "notebooks.reindex_cron",
    "cron",
    "Reindex Cron",
    "Five-field cron schedule for the periodic note-refs reindex job.",
    "0 */12 * * *",
  ),
  entry("notebooks.max_attachment_size_mb", "number", "Max attachment size", "Maximum upload size in MB.", 50),
];

const harness = await buildHarness();
const css = await buildCss(resolve(import.meta.dir, "../../../../../styles.css"));
const writes: { key: string; body: unknown }[] = [];
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/harness.js") return new Response(harness, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
    if (url.pathname === "/styles.css") return new Response(css, { headers: { "Content-Type": "text/css; charset=utf-8" } });
    if (url.pathname === "/api/notebooks/admin/settings") return Response.json(settings);
    const key = /^\/api\/notebooks\/admin\/settings\/(.+)$/u.exec(url.pathname)?.[1];
    if (key && request.method === "PUT") {
      const body = (await request.json()) as { value: unknown };
      writes.push({ key, body });
      // The same check the setting declaration runs on the server.
      const refused = key === "notebooks.snapshot_allowed_targets" ? validateNetworkAllowlist(body.value) : undefined;
      return refused ? Response.json({ message: refused, code: "bad_input" }, { status: 400 }) : Response.json({ message: "Updated" });
    }
    return new Response(
      '<!doctype html><html class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<link rel="stylesheet" href="/styles.css"></head><body class="k2b-ui" style="margin:0"><div id="root" style="padding:16px"></div>' +
        '<script src="/harness.js"></script></body></html>',
      { headers: { "Content-Type": "text/html" } },
    );
  },
});

let browser: Browser;
let page: Page;
let errors: string[];
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
beforeEach(() => {
  writes.length = 0;
});
afterAll(async () => {
  await browser?.close();
  server.stop(true);
});

const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const phone: BrowserContextOptions = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const open = async (context: BrowserContextOptions) => {
  page = await (await browser.newContext(context)).newPage();
  page.setDefaultTimeout(8000);
  errors = pageErrors(page);
  await page.goto(server.url.href);
  await page.evaluate(() => window.mountSettings("en"));
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: /^Snapshot allowed targets/ }).waitFor();
  return dialog;
};

test("snapshot targets are edited as a list, and a target the server refuses keeps its reason at the field", async () => {
  const shots = process.env.ADMIN_SETTINGS_SHOTS;
  for (const [name, context] of [
    ["1440", desktop],
    ["390", phone],
  ] as const) {
    const dialog = await open(context);
    expect(await dialog.getByText("Changes apply to new snapshot requests.").isVisible()).toBe(true);
    expect(await dialog.getByRole("textbox", { name: /^Snapshot allowed targets/ }).inputValue()).toBe("minio.internal, 10.20.0.0/16");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (shots) await page.screenshot({ path: `${shots}/notebooks-settings-${name}.png`, animations: "disabled" });
    await page.context().close();
  }

  const dialog = await open(desktop);
  const targets = dialog.getByRole("textbox", { name: /^Snapshot allowed targets/ });
  await targets.fill("minio.internal, 10.20.0.0/16, ::/0");
  await targets.blur();
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.getByText(/\/0 is forbidden/).waitFor();
  expect(writes).toEqual([{ key: "notebooks.snapshot_allowed_targets", body: { value: ["minio.internal", "10.20.0.0/16", "::/0"] } }]);
  expect(await targets.getAttribute("aria-invalid")).toBe("true");
  expect(await dialog.getByText("Check the marked field.").isVisible()).toBe(true);
  // The dialog rereads the stored values after a refused save before it takes the next one.
  await page.waitForFunction(() =>
    [...document.querySelectorAll<HTMLButtonElement>("dialog button")].some(
      (button) => button.textContent?.trim() === "Save" && !button.disabled,
    ),
  );
  if (shots) await page.screenshot({ path: `${shots}/notebooks-settings-refused-1440.png`, animations: "disabled" });

  await targets.fill("minio.internal, 10.20.0.0/16");
  await targets.blur();
  expect(await dialog.getByText(/\/0 is forbidden/).count()).toBe(0);
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.waitFor({ state: "hidden" });
  expect(writes.at(-1)).toEqual({ key: "notebooks.snapshot_allowed_targets", body: { value: ["minio.internal", "10.20.0.0/16"] } });
  // A save refreshes the page through SSR navigation, which this bare harness page does not opt into.
  expect(errors.filter((error) => !error.includes("ViewTransition opt-in disabled"))).toEqual([]);
  await page.context().close();
}, 60_000);

const openBook = async (width: number, tab: string) => {
  const page = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 900 },
    isMobile: width === 390,
    hasTouch: width === 390,
  });
  page.setDefaultTimeout(8000);
  await page.addInitScript((at) => {
    globalThis.Date = new Proxy(Date, {
      construct: (target, args) => Reflect.construct(target, args.length ? args : [at]),
      get: (target, key) => (key === "now" ? () => at : Reflect.get(target, key)),
    });
  }, Date.parse("2026-08-10T10:00:00.000Z"));
  await page.route("**/api/notebooks/Book01/access", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/notebooks/Book01/snapshots/**", (route) =>
    route.fulfill({
      json: route.request().url().includes("/logs")
        ? []
        : {
            enabled: true,
            endpoint: "https://storage.example.org",
            region: "eu-west-1",
            bucket: "archive",
            configured: true,
            accessKeyIdSet: true,
            secretAccessKeySet: true,
            missing: [],
            target: "archive/notebooks/Book01/",
            scheduleCron: "0 3 * * *",
          },
    }),
  );
  await page.goto(server.url.href);
  await page.evaluate((tab) => window.openBookSettings(tab), tab);
  return page;
};
test("unsaved snapshot destinations cannot run and all fields wait for the save", async () => {
  const page = await openBook(1280, "export");
  const pending = Promise.withResolvers<void>();
  const refresh = Promise.withResolvers<void>();
  try {
    const upload = page.getByRole("button", { name: "Upload now" });
    await upload.waitFor();
    await page.getByText("daily 03:00", { exact: true }).waitFor();
    expect(await upload.isEnabled()).toBe(true);
    const bucket = page.getByRole("textbox", { name: "Bucket" });
    await bucket.fill("new-archive");
    expect(await upload.isDisabled()).toBe(true);
    await page.route("**/snapshots/config", async (route) => {
      await pending.promise;
      await route.fallback();
    });
    await page.route("**/snapshots/logs*", async (route) => {
      await refresh.promise;
      await route.fallback();
    });
    const request = page.waitForRequest((request) => request.method() === "PUT");
    await page.getByRole("button", { name: /^Save/ }).click();
    await request;
    expect(await bucket.isDisabled()).toBe(true);
    expect(await page.getByRole("textbox", { name: "Region" }).isDisabled()).toBe(true);
    expect(await upload.isDisabled()).toBe(true);
    const logs = page.waitForRequest((req) => req.url().includes("/snapshots/logs"));
    pending.resolve();
    await logs;
    expect(await bucket.isDisabled()).toBe(true);
    expect(await upload.isDisabled()).toBe(true);
    refresh.resolve();
    await upload.and(page.locator(":enabled")).waitFor();
    expect(await bucket.isEnabled()).toBe(true);
  } finally {
    pending.resolve();
    refresh.resolve();
    await page.context().close();
  }
}, 30000);

test("a confirmed notebook name replaces trailing whitespace and clears the change count", async () => {
  const page = await openBook(1280, "general");
  try {
    await page.route("**/api/notebooks/Book01", (route) => route.fulfill({ json: { id: "Book01", ...route.request().postDataJSON() } }));
    const name = page.getByRole("textbox", { name: "Name", exact: true });
    await name.fill("New name  ");
    const save = page.getByRole("button", { name: /^Save/ });
    await save.click();
    await page.waitForFunction(() => document.querySelector<HTMLInputElement>('input[aria-label="Name"]')?.value === "New name");
    expect(await save.isDisabled()).toBe(true);
  } finally {
    await page.context().close();
  }
}, 30000);

test("application settings cannot be edited during a pending save", async () => {
  const dialog = await open(desktop);
  const pending = Promise.withResolvers<void>();
  try {
    const targets = dialog.getByRole("textbox", { name: /^Snapshot allowed targets/ });
    await targets.fill("storage.example.org");
    await targets.blur();
    await page.route("**/admin/settings/*", async (route) => {
      await pending.promise;
      await route.fulfill({ json: { message: "Updated" } });
    });
    const request = page.waitForRequest((request) => request.method() === "PUT");
    await dialog.getByRole("button", { name: "Save" }).click();
    await request;
    expect(await targets.isDisabled()).toBe(true);
  } finally {
    pending.resolve();
    await page.context().close();
  }
}, 30000);

test("the default view label has room above its control on a phone", async () => {
  const page = await openBook(390, "features");
  try {
    await page.getByRole("switch").first().waitFor();
    await page.getByText("Stored in this browser and applied immediately.").waitFor();
    const label = page.getByText("Default view", { exact: true });
    expect(await label.evaluate((node) => node.getBoundingClientRect().height)).toBeLessThan(42);
    expect(await page.locator("[data-setting] .k2-field-message").evaluate((node) => node.getBoundingClientRect().width)).toBeGreaterThan(
      240,
    );
  } finally {
    await page.context().close();
  }
}, 30000);

test("closing the access dialog returns keyboard focus to Edit access", async () => {
  const page = await openBook(1280, "access");
  try {
    const trigger = page.getByRole("button", { name: "Edit access" });
    await trigger.and(page.locator(":enabled")).waitFor();
    await trigger.focus();
    await page.keyboard.press("Enter");
    const subtitle = page.getByText("Notebook · Notebooks", { exact: true });
    await subtitle.waitFor();
    await page.keyboard.press("Escape");
    await subtitle.waitFor({ state: "hidden" });
    await trigger.and(page.locator(":focus")).waitFor();
  } finally {
    await page.context().close();
  }
}, 30000);
