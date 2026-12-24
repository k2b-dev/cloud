import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { launchBrowser, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { showcaseMounted, testVariants, visitPreview } from "./preview.browser-fixture";

// Every example file at once: a new one needs no test of its own. Each variant renders on a wide screen and a phone
// without an error and without scrolling sideways, and its code compiles.
type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

registerSsrTestPlugin(await import("../../ssr"));
await (await import("../../build-assets")).buildAssets();
const { showcases } = await import("./components");
const { variantSlug, variantValues } = await import("./values");
const { showcaseTemplates } = await import("../topics/build-results");
const { printCode } = await import("./code/template");
const { default: app } = await import("../../server");
const variants = Object.entries(showcases).flatMap(([slug, item]) => Object.keys(item.variants).map((name) => ({ slug, item, name })));

let browser: Browser | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
let origin: string;
beforeAll(async () => {
  browser = await launchBrowser();
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => app.fetch(request) });
  origin = `http://127.0.0.1:${server.port}`;
}, 120_000);
afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    server?.stop(true);
  }
});

const stageOf = (page: Page) => page.frameLocator('.ui-demo__sheet iframe[title$="preview"]');
const newPage = (width: number) => browser!.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
/** `late`: every script comes that many milliseconds later, as on a slow machine. */
const open = async (path: string, width = 1440, late = 0) => {
  const page = await newPage(width);
  const errors = pageErrors(page);
  try {
    if (late)
      await page.route(/\.js(\?|$)/, async (route) => {
        await Bun.sleep(late);
        await route.continue();
      });
    await visitPreview(page, origin + path);
    if (!path.startsWith("/en/ui/stage/")) await stageOf(page).locator(".ui-stage").waitFor({ state: "attached" });
    await settled(page);
    return { page, errors };
  } catch (error) {
    await page.close();
    throw error;
  }
};

test("the QR scanner may ask for the camera inside its preview", async () => {
  const { page, errors } = await open("/en/ui/v2/forms-and-input/qr-scanner");
  try {
    const stage = stageOf(page);
    // The devices a test runner offers vary. Check both policies and supply the same device failure everywhere.
    const frame = await stage.locator(".ui-stage").evaluate(() => {
      Object.defineProperty(navigator, "mediaDevices", {
        value: {
          getUserMedia: async () => {
            throw new DOMException("Missing camera", "NotFoundError");
          },
        },
      });
      return location.href;
    });
    expect(new URL(frame).origin).toBe(origin);
    for (const address of [page.url(), frame]) {
      const response = await app.fetch(new Request(address));
      expect(response.headers.get("Permissions-Policy")).toContain("camera=(self)");
    }
    await stage.getByRole("button", { name: "Scan ticket" }).click();
    await stage.getByText("This device has no camera.").waitFor();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("every file under components is listed and has a template", () => {
  const files = readdirSync(join(import.meta.dir, "components"))
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => file.slice(0, -".tsx".length))
    .sort();
  expect(Object.keys(showcases).sort()).toEqual(files);
  expect(Object.keys(showcaseTemplates).sort()).toEqual(files);
});

test("the code of every variant compiles", async () => {
  const ts = (await import("@typescript/typescript6")).default;
  const config = resolve(import.meta.dir, "../../../tsconfig.json");
  const parsed = ts.getParsedCommandLineOfConfigFile(
    config,
    { noEmit: true },
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
  )!;
  const files = new Map(
    variants.map(({ slug, item, name }) => [
      join(import.meta.dir, "code", `${slug}.${variantSlug(name)}.generated.tsx`),
      printCode(showcaseTemplates[slug]!, variantValues(item, name), item.defaults ?? {}),
    ]),
  );
  const host = ts.createCompilerHost(parsed.options);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (file) => files.has(file) || fileExists(file);
  host.readFile = (file) => files.get(file) ?? readFile(file);
  host.getSourceFile = (file, ...rest) => {
    const code = files.get(file);
    return code === undefined ? getSourceFile(file, ...rest) : ts.createSourceFile(file, code, rest[0]);
  };
  const program = ts.createProgram({ rootNames: [...files.keys()], options: parsed.options, host });
  const problems = [...files.keys()].flatMap((file) => {
    const source = program.getSourceFile(file)!;
    return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)].map(
      (found) => `${file.split("/").at(-1)}: ${ts.flattenDiagnosticMessageText(found.messageText, " ")}`,
    );
  });
  expect(problems).toEqual([]);
}, 120_000);

testVariants("components", showcases, () => ({ browser: browser!, origin }));

describe("the frame", () => {
  test("a shared password example opens the password field and the matching code", async () => {
    const { page, errors } = await open("/en/ui/v2/forms-and-input/input?variant=PasswordInput");
    try {
      await stageOf(page).locator('input[type="password"]').waitFor();
      expect(await page.locator(".ui-demo__code pre").innerText()).toContain('type="password"');
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  for (const [path, option, late] of [
    ["select?variant=search-several", "List open", 0],
    ["select?variant=search-several", "List open", 300],
    ["select?variant=several", "List open", 0],
    ["select?variant=several", "List open", 300],
    ["picker?p.open=true", "Open", 0],
    ["picker?p.open=true", "Open", 300],
  ] as const)
    test(`the switch beside a field closes its list and opens it again (${path}, scripts ${late} ms late)`, async () => {
      const { page, errors } = await open(`/en/ui/v2/forms-and-input/${path}`, 1440, late);
      try {
        const list = (shown: boolean) => stageOf(page).locator(`[aria-expanded=${shown}]`).first().waitFor();
        const shown = page.locator(".ui-demo__row label", { hasText: option });
        await list(true);
        // It opened by itself, so nothing may close it but the switch: not the focus that goes back to the page either.
        await page.waitForTimeout(400);
        await list(true);
        // However late the component focuses itself, the page keeps the focus until someone uses the preview.
        const focusItself = () =>
          stageOf(page)
            .locator("[aria-expanded]")
            .first()
            .evaluate((element) => (element as HTMLElement).focus());
        const focusedInPage = () => page.evaluate(() => document.activeElement?.tagName);
        await focusItself();
        expect(await focusedInPage()).not.toBe("IFRAME");
        await list(true);
        await shown.click();
        await list(false);
        await shown.click();
        await list(true);
        // The sheet shows the middle of a wide page, so the press goes to the part that is on screen.
        await page.locator(".ui-demo__sheet").click({ position: { x: 12, y: 12 } });
        await focusItself();
        expect(await focusedInPage()).toBe("IFRAME");
        expect(await stageOf(page).locator("[aria-expanded]:focus").count()).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 45_000);

  test("retrying a shared chart restores the data, options, code and address together", async () => {
    const { page, errors } = await open("/en/ui/chart/examples?state=error&points=1&area=0", 390);
    try {
      const code = page.locator(".ui-demo__code pre");
      const stage = stageOf(page);
      const retry = stage.getByRole("button", { name: "Retry", exact: true });
      await retry.waitFor();
      expect(await code.innerText()).toContain("onRetry={retry}");
      await retry.click();
      await retry.waitFor({ state: "detached" });
      await stage.locator("svg").first().waitFor();
      expect(await retry.count()).toBe(0);
      expect(new URL(page.url()).search).toBe("?p.points=true");
      await stage.locator(".k2b-chart").focus();
      await page.getByRole("button", { name: /^Show all \d+ lines$/ }).click();
      expect(await code.innerText()).toMatch(/\bpoints\b/);
      expect(await code.innerText()).not.toContain("onRetry");
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(showcaseMounted);
      await stage.locator("svg").first().waitFor();
      expect(await retry.count()).toBe(0);
      await page.getByRole("button", { name: /^Show all \d+ lines$/ }).click();
      expect(await code.innerText()).toMatch(/\bpoints\b/);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 45_000);

  test("retry works when the chart runs in a window of its own", async () => {
    const { page, errors } = await open("/en/ui/stage/chart-pareto?variant=failed&p.rest=false");
    try {
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await page.locator(".ui-stage .k2b-chart").focus();
      await page.locator(".ui-stage .k2b-chart svg").first().waitFor();
      expect(new URL(page.url()).search).toBe("?p.rest=false");
      expect(await page.getByText("The regions could not be loaded.").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("an option changes the running example, its code and the address; a reload brings it back", async () => {
    const { page, errors } = await open("/en/ui/v2/actions-and-menus/button");
    try {
      const button = stageOf(page).getByRole("button");
      expect(await button.innerText()).toBe("Save changes");
      await page.getByRole("textbox", { name: "Text" }).fill("Send");
      await page.locator(".ui-demo__options").getByRole("radio", { name: "ghost" }).check({ force: true });
      await stageOf(page).getByRole("button", { name: "Send" }).waitFor();
      const code = page.locator(".ui-demo__code pre");
      expect(await code.innerText()).toContain('<Button variant="ghost">Send</Button>');
      await page.waitForURL(/p\.text=Send/);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(showcaseMounted);
      await stageOf(page).getByRole("button", { name: "Send" }).waitFor();
      expect(await code.innerText()).toContain('<Button variant="ghost">Send</Button>');

      await page.getByRole("button", { name: "Reset" }).click();
      await stageOf(page).getByRole("button", { name: "Save changes" }).waitFor();
      await page.locator(".ui-demo__tile", { hasText: "Icon only" }).click();
      await stageOf(page).getByRole("button", { name: "Add to favourites" }).waitFor();
      await page.waitForURL(/variant=icon-only$/);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the preview is a real window: a phone's layout, and any width by keyboard", async () => {
    const { page, errors } = await open("/en/ui/v2/lists-and-tables/table");
    try {
      const inside = () =>
        page.locator('iframe[title="Table preview"]').evaluate((frame) => (frame as HTMLIFrameElement).contentWindow!.innerWidth);
      expect(await inside()).toBeGreaterThanOrEqual(1024);
      await stageOf(page).getByRole("columnheader", { name: "Customer" }).waitFor();
      await page.getByRole("radio", { name: "Phone", exact: true }).click();
      await stageOf(page).getByText("IN-1840 · 12 Dec").waitFor();
      expect(await inside()).toBe(390);
      const grip = page.getByRole("slider", { name: "Preview width" }).last();
      await grip.focus();
      await page.keyboard.press("Shift+ArrowRight");
      await page.waitForFunction(
        () => document.querySelector<HTMLIFrameElement>('iframe[title="Table preview"]')!.contentWindow!.innerWidth === 490,
      );
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("an open dialog or menu never takes the focus from the option someone is changing", async () => {
    for (const [path, option, shown] of [
      ["dialogs-and-overlays/dialog", "Title", ".k2-dialog"],
      ["actions-and-menus/menu", "Text", '[aria-expanded="true"]'],
    ] as const) {
      const { page, errors } = await open(`/en/ui/v2/${path}`);
      try {
        await stageOf(page).locator(shown).first().waitFor();
        const field = page.getByRole("textbox", { name: option });
        await field.fill("New words");
        await page.waitForTimeout(400);
        expect(await field.evaluate((element) => element === document.activeElement)).toBe(true);
        await stageOf(page).getByText("New words").first().waitFor();
        await stageOf(page).locator(shown).first().waitFor();
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  test("the preview follows the page into the dark", async () => {
    const { page, errors } = await open("/en/ui/v2/dialogs-and-overlays/dialog");
    try {
      const framesUseTheme = (theme: string) => {
        const frames = [...document.querySelectorAll<HTMLIFrameElement>(".ui-demo iframe")];
        return frames.length > 0 && frames.every((frame) => frame.contentDocument?.documentElement.classList.contains(theme));
      };
      await page.waitForFunction(framesUseTheme, "light");
      await page.evaluate(() => {
        document.documentElement.classList.remove("light");
        document.documentElement.classList.add("dark");
      });
      await page.waitForFunction(framesUseTheme, "dark");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("on a phone the page keeps its width and the variants scroll beside each other", async () => {
    const { page, errors } = await open("/en/ui/charts/line", 390);
    try {
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      await page.getByRole("radio", { name: "Failed" }).first().check({ force: true });
      await stageOf(page).getByText("The readings could not be loaded.").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
});
