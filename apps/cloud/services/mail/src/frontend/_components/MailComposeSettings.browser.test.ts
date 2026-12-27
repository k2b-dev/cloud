import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../../packages/ui/test/browser";
import type { ComposeSettingsHarnessOptions } from "./MailComposeSettings.browser-harness";

// Whether the logo keeps its box while the image loads, and whether a state change moves the controls around it, is
// layout, which only a real engine answers.
const buildHarness = async (): Promise<string> => {
  const ui = new URL("../../../../../../../packages/ui/", import.meta.url).pathname;
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [new URL("./MailComposeSettings.browser-harness.tsx", import.meta.url).pathname],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-compose-settings-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Compose settings harness build failed");
  return build.outputs[0]!.text();
};

const buildCss = async (entry: string): Promise<string> => {
  // The production stylesheets compile through Cloud's Tailwind plugin.
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", new URL("../../../../../../../packages/cloud/", import.meta.url).pathname))
  ).default;
  const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}`);
  return build.outputs[0]!.text();
};

const harness = await buildHarness();
// As a Cloud page loads them: the layer order first, then the app's utilities, then the shared styles, whose
// responsive variants win over the app's plain utilities.
const css =
  (await Bun.file(import.meta.resolve("@k2b/ui/v2.css").replace("file://", "")).text()) +
  "@layer properties, theme, base, components, utilities;" +
  (await buildCss(resolve(import.meta.dir, "../../styles/app.css"))) +
  (await buildCss(resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css")));
// The icon font gives icon-only buttons their real width.
const uiDist = new URL("../../../../../../../packages/ui/dist/", import.meta.url).pathname;
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/harness.js") return new Response(harness, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
    if (url.pathname === "/styles.css") return new Response(css, { headers: { "Content-Type": "text/css; charset=utf-8" } });
    // An image request that never answers: the logo's box while its image is still loading.
    // No Cloud app offers files here.
    if (url.pathname === "/api/capabilities/v1/catalog") return Response.json({ protocolVersion: 2, apps: [], page: { hasMore: false } });
    if (url.pathname === "/pending-image") return new Promise<Response>(() => undefined);
    if (url.pathname === "/tabler.css" || url.pathname.endsWith(".woff2")) return new Response(Bun.file(uiDist + url.pathname.slice(1)));
    return new Response(
      '<!doctype html><html class="light" style="--app-accent:#0f766e"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<link rel="stylesheet" href="/tabler.css"><link rel="stylesheet" href="/styles.css"><style>#root{position:fixed;inset:0;display:flex}</style></head>' +
        '<body class="k2b-ui k2-ui" style="margin:0"><div id="root"></div><script src="/harness.js"></script></body></html>',
      { headers: { "Content-Type": "text/html" } },
    );
  },
});

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
  server.stop(true);
});

const desktop: BrowserContextOptions = { viewport: { width: 1280, height: 900 } };
const phone: BrowserContextOptions = { viewport: { width: 375, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

type Rect = { x: number; y: number; width: number; height: number };

const load = async (
  context: BrowserContextOptions,
  options: Omit<ComposeSettingsHarnessOptions, "logo"> & { logo: "demo" | null | "fail"; theme?: "light" | "dark" },
) => {
  const page = await (await browser.newContext(context)).newPage();
  page.setDefaultTimeout(10_000);
  const errors = pageErrors(page);
  await page.goto(server.url.href);
  if (options.theme === "dark") await page.evaluate(() => document.documentElement.classList.replace("light", "dark"));
  await page.evaluate(async ({ theme: _theme, ...harnessOptions }) => {
    const logo = harnessOptions.logo === "demo" ? await window.demoLogo(600, 200, 200) : harnessOptions.logo;
    window.mountComposeSettings({ ...harnessOptions, logo });
  }, options);
  await page.locator("[data-mail-logo-stage]").scrollIntoViewIfNeeded();
  // The dropzone below the stage is clicked later; in view from the start, that click scrolls nothing it compares.
  await page.locator(".k2b-dropzone").scrollIntoViewIfNeeded();
  await page.evaluate(() => document.fonts.ready);
  return Object.assign(page, { errors });
};

const rect = async (page: Page, selector: string): Promise<Rect> => {
  const value = await page.locator(selector).first().boundingBox();
  if (!value) throw new Error(`${selector} is not visible`);
  return value;
};

/** Every box around the logo that a state change must leave in place. */
const controls = async (page: Page) => ({
  stage: await rect(page, "[data-mail-logo-stage]"),
  dropzone: await rect(page, ".k2b-dropzone"),
  width: await page
    .getByLabel(/^(Display width|Anzeigebreite)/)
    .first()
    .boundingBox(),
  alt: await page
    .getByLabel(/^(Alt text|Alternativtext)/)
    .first()
    .boundingBox(),
  actions: await page.locator("[data-mail-logo-stage]").evaluate((stage) => {
    const group = stage.closest('[data-k2-part="Section"]');
    const buttons = Array.from(group?.querySelectorAll<HTMLButtonElement>("button:not(.k2b-dropzone)") ?? []);
    return buttons.map((button) => {
      const box = button.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    });
  }),
});

/**
 * Picks a file from this device. When the page already knows that no Cloud app offers files, the dropzone opens the
 * device's dialog at once; while it still asks, the shared chooser opens on "This device", whose source opens it.
 */
const chooseDeviceFile = async (page: Page, file: { name: string; mimeType: string; buffer: Buffer }) => {
  const picker = page.waitForEvent("filechooser");
  await page.locator(".k2b-dropzone").click();
  const device = page.locator('[role=dialog] .cloud-file-dialog__source[aria-current="true"]');
  if ((await Promise.race([picker.then(() => "device"), device.waitFor().then(() => "chooser")])) === "chooser") {
    expect(await page.getByRole("dialog").count()).toBe(1);
    await device.click();
  }
  await (await picker).setFiles(file);
};

const logoImage = "[data-mail-logo-stage] img";
const loadedLogo = async (page: Page) => {
  await page.locator(logoImage).waitFor();
  await page.locator(logoImage).evaluate((image: HTMLImageElement) => image.decode());
  return rect(page, logoImage);
};

/** The box the same logo takes while its image has not arrived yet. */
const pendingLogo = (page: Page) =>
  page.locator(logoImage).evaluate((image: HTMLImageElement) => {
    const pending = image.cloneNode() as HTMLImageElement;
    pending.src = "/pending-image";
    image.replaceWith(pending);
    const box = pending.getBoundingClientRect();
    return { complete: pending.complete, box: { x: box.x, y: box.y, width: box.width, height: box.height } };
  });

describe("Mailbox logo settings", () => {
  for (const [device, context] of [
    ["desktop", desktop],
    ["phone", phone],
  ] as const) {
    test(`keeps the logo box and the controls still from loading to a loaded image on ${device}`, async () => {
      const page = await load(context, { locale: "en", permission: "admin", logo: "demo" });
      try {
        await page.getByText("Loading logo").waitFor();
        const loading = await controls(page);

        await page.evaluate(() => window.answerLogoLoad());
        const loaded = await loadedLogo(page);
        // 600x200 pixels shown 200 px wide: the stored size gives the box.
        expect(loaded.width).toBe(200);
        expect(loaded.height).toBeCloseTo(200 / 3, 1);
        expect(await controls(page)).toEqual(loading);

        const pending = await pendingLogo(page);
        expect(pending.complete).toBe(false);
        expect(pending.box).toEqual(loaded);
        expect(await controls(page)).toEqual(loading);
        expect(page.errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 30_000);

    test(`keeps the controls in place from no logo to an uploaded logo on ${device}`, async () => {
      const page = await load(context, { locale: "de", permission: "admin", logo: null });
      try {
        await page.evaluate(() => window.answerLogoLoad());
        await page.getByText("Ohne Logo bleibt sein Platz in Signaturen leer.").waitFor();
        const empty = await controls(page);
        const file = await page.evaluate(async () => {
          const logo = await window.demoLogo(300, 100, 200);
          return logo.dataUrl.slice(logo.dataUrl.indexOf(",") + 1);
        });
        await chooseDeviceFile(page, { name: "logo.png", mimeType: "image/png", buffer: Buffer.from(file, "base64") });
        await loadedLogo(page);
        expect(
          await page.evaluate(() => window.logoRequests.filter((request) => request.method === "PUT").map((request) => request.body)),
        ).toEqual([{ content: file, expectedVersionId: null }]);
        const uploaded = await controls(page);
        expect(uploaded.stage).toEqual(empty.stage);
        expect(uploaded.dropzone).toEqual(empty.dropzone);
        expect(uploaded.width).toEqual(empty.width);
        expect(uploaded.alt).toEqual(empty.alt);
        expect(uploaded.actions).toEqual(empty.actions);
        expect(await page.evaluate(() => document.activeElement?.classList.contains("k2b-dropzone"))).toBe(true);
        expect(page.errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 30_000);

    // The stage has a fixed height and cuts what stands outside it, so the words must fit under the motif.
    test(`shows the whole sentence of a missing and a failed logo on ${device}`, async () => {
      for (const [logo, sentence] of [
        [null, "Ohne Logo bleibt sein Platz in Signaturen leer."],
        ["fail", "Das Logo konnte nicht geladen werden. Erneut versuchen"],
      ] as const) {
        const page = await load(context, { locale: "de", permission: "admin", logo });
        try {
          await page.evaluate(() => window.answerLogoLoad());
          await page.getByText(sentence, { exact: true }).waitFor();
          const stage = await rect(page, "[data-mail-logo-stage]");
          for (const part of ["svg", ".k2b-placeholder__description"]) {
            const box = await rect(page, `[data-mail-logo-stage] ${part}`);
            expect({ part, above: box.y >= stage.y, below: box.y + box.height <= stage.y + stage.height }).toEqual({
              part,
              above: true,
              below: true,
            });
          }
          expect(page.errors).toEqual([]);
        } finally {
          await page.context().close();
        }
      }
    }, 30_000);
  }

  test("shows the logo on the recipient's white paper in dark mode", async () => {
    const page = await load(desktop, { locale: "en", permission: "write", logo: "demo", theme: "dark" });
    try {
      await page.evaluate(() => window.answerLogoLoad());
      await loadedLogo(page);
      // Paper fades its background, so wait for the end of the fade instead of reading it halfway.
      await page.waitForFunction(
        () => getComputedStyle(document.querySelector("[data-mail-logo-stage]")!).backgroundColor === "rgb(255, 255, 255)",
      );
      expect(await page.locator(".k2b-dropzone").isDisabled()).toBe(true);
      expect(page.errors).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 30_000);
});

describe("Mail logo conflict recovery", () => {
  for (const [device, context] of [
    ["desktop", desktop],
    ["phone", phone],
    ["tablet", { viewport: { width: 768, height: 1024 } }],
  ] as const) {
    for (const theme of ["light", "dark"] as const) {
      test(`preserves details while adopting the replacement logo on ${device} in ${theme}`, async () => {
        const page = await load(context, { locale: "en", permission: "admin", logo: "demo", conflict: true, theme });
        try {
          await page.evaluate(() => window.answerLogoLoad());
          await loadedLogo(page);
          const alt = page.getByLabel(/^Alt text/).first();
          await alt.fill("Edited alternative text");
          await page.getByRole("button", { name: "Save", exact: true }).click();
          const reload = page.getByRole("button", { name: "Load current logo", exact: true });
          await reload.waitFor();
          expect(await alt.inputValue()).toBe("Edited alternative text");
          await reload.click();
          await page.waitForFunction(() => document.querySelector<HTMLImageElement>("[data-mail-logo-stage] img")?.alt === "New team logo");
          expect(await alt.inputValue()).toBe("Edited alternative text");
          await page.getByRole("button", { name: "Save", exact: true }).click();
          await page.waitForFunction(() => window.logoRequests.filter((r) => r.method === "PUT").length === 2);
          const writes = await page.evaluate(() => window.logoRequests.filter((r) => r.method === "PUT").map((r) => r.body));
          expect(writes[0]).toMatchObject({ expectedVersionId: "10000000-0000-4000-8000-000000000001" });
          expect(writes[1]).toMatchObject({
            expectedVersionId: "20000000-0000-4000-8000-000000000002",
            altText: "Edited alternative text",
          });
          expect(writes[1]).not.toMatchObject({ content: (writes[0] as { content: string }).content });
          expect(page.errors).toEqual([]);
        } finally {
          await page.context().close();
        }
      });
    }
  }
});

for (const kind of ["template", "design"] as const) {
  test(`protects the ${kind} snapshot through a delayed save and a concurrent edit`, async () => {
    const page = await load(desktop, { locale: "en", permission: "admin", logo: null });
    const gate = Promise.withResolvers<void>();
    try {
      await page.evaluate(() => window.answerLogoLoad());
      const design = kind === "design";
      const revisions: number[] = [];
      const current = design
        ? { customCss: "p { color: blue }", formattingWarnings: [], revision: 2 }
        : {
            id: "Sign01",
            name: "Server signature",
            shortcut: "team",
            body: "Server content",
            revision: 2,
            kind: "signature",
            scope: "mailbox",
          };
      await page.route("**/compose-**", async (route) => {
        const request = route.request();
        if (request.method() === "GET") return route.fulfill({ json: design ? current : [current] });
        revisions.push(request.postDataJSON().expectedRevision);
        await gate.promise;
        return revisions.length === 1 ? route.fulfill({ status: 409, json: {} }) : route.fulfill({ json: { ...current, revision: 3 } });
      });
      await page.getByRole("button", { name: design ? "Edit design" : "Edit Team signature" }).click();
      const field = page.getByRole("textbox", { name: design ? "Mailbox CSS" : "Name", exact: true });
      const mine = design ? "p { color: green }" : "My signature";
      await field.fill(mine);
      const save = page.getByRole("button", { name: design ? "Save email design" : "Save template" });
      await save.click();
      expect(await field.evaluate((e) => Boolean(e.closest("[inert]")))).toBe(true);
      await page.keyboard.press("Escape");
      gate.resolve();
      await page
        .getByText(design ? "p { color: blue }" : "Server content", { exact: false })
        .last()
        .waitFor();
      expect(await field.inputValue()).toBe(mine);
      expect(await save.isDisabled()).toBe(true);
      expect(revisions).toEqual([1]);
      if (design) {
        await page.getByRole("button", { name: "Load current version" }).click();
        expect(await field.inputValue()).toBe("p { color: blue }");
        expect(await save.isDisabled()).toBe(true);
      } else {
        await page.getByRole("button", { name: "Use my version" }).click();
        await field.waitFor({ state: "hidden" });
        expect(revisions).toEqual([1, 2]);
      }
      expect(page.errors).toEqual([]);
    } finally {
      gate.resolve();
      await page.context().close();
    }
  }, 30000);
}
