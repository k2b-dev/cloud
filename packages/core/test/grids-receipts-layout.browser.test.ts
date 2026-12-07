import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CODE_REQUEST_LIMITS, type CodeRouteRequest, type CodeSdkBridge, codeFrameDocument, generateCodeSdk } from "@k2b/cloud/code";
import { CapabilityManifestSchema } from "@k2b/cloud/contracts";
import type { Browser } from "playwright";
import { z } from "zod";
import { launchBrowser, launchHookMs, settled } from "../../ui/test/browser";
import { codeKitTokens } from "../scripts/code-kit-assets";

const origin = "https://receipts-layout.test";
const pages = new Map<string, string>();
const moduleUrl = (source: string) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const record = {
  id: 1,
  revision: 1,
  state: "final",
  datum: "2026-12-03",
  brutto: 7020,
  lieferant: "BeispiellieferantMitLangemNamenUndZusätzlichemLieferhinweis",
  belegnummer: "EXAMPLE-001",
  ust_zeilen: [
    { netto: 5000, ust: 950, ust_satz: 1900 },
    { netto: 1000, ust: 70, ust_satz: 700 },
  ],
};
const runtimes: { locale: string; render: (row: typeof record) => Promise<string> }[] = [];
let browser: Browser;
let css: string;
const fontPath = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css"));
let fonts: string;

// Production template + generated SDK; only the record Query answers are fixture data.
beforeAll(async () => {
  const fixture: unknown = await import(new URL("../../grids/src/code-acceptance.test-fixture.ts", import.meta.url).href);
  const { provider } = z.object({ provider: z.object({ manifest: CapabilityManifestSchema }) }).parse(fixture);
  const sourceModule: unknown = await import(new URL("../../grids/src/v2/templates/receipt-source.ts", import.meta.url).href);
  const { receiptSource } = z.object({ receiptSource: z.function({ input: [z.string()], output: z.string() }) }).parse(sourceModule);
  const generated = generateCodeSdk([provider.manifest], {
    mode: "resource",
    owner: { kind: "resource", ref: { type: "grids.v2_base", id: "11111111-1111-4111-8111-111111111111" } },
  });
  for (const locale of ["de", "en"]) {
    let current = record;
    const sdkUrl = moduleUrl(`${generated.runtime}\n// receipt layout ${locale}`);
    const runtime: {
      __codeSdk: { bind(bridge: CodeSdkBridge): void; run(entrypoint: string, input: CodeRouteRequest): Promise<unknown> };
    } = await import(sdkUrl);
    runtime.__codeSdk.bind({
      async call() {
        return { data: { record: current, rows: [current], matching: 1 } };
      },
    });
    const source = receiptSource(locale)
      .replace('from "@sdk"', `from ${JSON.stringify(sdkUrl)}`)
      .replace("const allowedGroupIds: string[] = [];", 'const allowedGroupIds: string[] = ["layout"];');
    await import(moduleUrl(new Bun.Transpiler({ loader: "ts" }).transformSync(source)));
    const render = async (row: typeof record, path = "/receipts/1") => {
      current = row;
      return z.object({ kind: z.literal("html"), body: z.string() }).parse(
        await runtime.__codeSdk.run(path === "/" ? "route:GET:/" : "route:GET:/receipts/:record", {
          codeId: "c_receipts_layout",
          path,
          method: "GET",
          query: "",
          params: { record: "1" },
          body: "",
          contentType: "application/x-www-form-urlencoded",
          user: { id: "example", username: "example", name: "Alex Beispiel", kind: "user", groupIds: ["layout"], groupNames: [] },
        }),
      ).body;
    };
    runtimes.push({ locale, render });
    for (const path of ["/", "/receipts/1"]) pages.set(`${locale}:${path}`, await render(record, path));
  }
  const uiPackage = fileURLToPath(import.meta.resolve("@k2b/ui/package.json"));
  css =
    codeKitTokens(await Bun.file(join(uiPackage, "..", "src/v2/v2.css")).text()) +
    (await Bun.file(new URL("../src/code/kit.port.css", import.meta.url)).text());
  fonts = (await Bun.file(fontPath).text()).replaceAll("./fonts/", origin + "/public/fonts/");
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => browser?.close());

test("receipt accounting bounds fit the page and form limits without partial exports", async () => {
  const lines = Array.from({ length: 50 }, () => ({ netto: 100, ust: 19, ust_satz: 1900 }));
  for (const runtime of runtimes) {
    const full = await runtime.render({ ...record, brutto: 5950, ust_zeilen: lines });
    expect(Buffer.byteLength(full)).toBeLessThan(CODE_REQUEST_LIMITS.responseBytes);
    expect(full).toContain('name="a49"');
    const tooMany = await runtime.render({ ...record, brutto: 6069, ust_zeilen: [...lines, lines[0]!] });
    expect(tooMany).not.toContain("<form");
    expect(tooMany).toContain(runtime.locale === "de" ? "bis zu 50 USt-Zeilen" : "up to 50 VAT lines");
  }
  const form = new URLSearchParams({
    revision: "9007199254740991",
    consultant: "9999999",
    client: "99999",
    fiscal: "2099-12-31",
    length: "8",
    document: "$".repeat(36),
    text: "😀".repeat(60),
  });
  for (let i = 0; i < 50; i++) {
    form.set("a" + i, "999999999");
    form.set("c" + i, "999999999");
    form.set("k" + i, "9999");
  }
  expect(Buffer.byteLength(form.toString())).toBeLessThan(CODE_REQUEST_LIMITS.bodyBytes);
});

for (const locale of ["de", "en"])
  for (const width of [390, 1440])
    for (const path of ["/", "/receipts/1"])
      test(`receipt ${path} fits the Code frame (${locale}, ${width})`, async () => {
        const context = await browser.newContext({ viewport: { width, height: 900 }, locale: locale === "de" ? "de-DE" : "en-US" });
        try {
          const page = await context.newPage();
          await page.route(`${origin}/**`, async (route) => {
            const name = new URL(route.request().url()).pathname;
            const headers = { "Access-Control-Allow-Origin": "*" };
            if (name === "/public/fonts.css") return route.fulfill({ contentType: "text/css", body: fonts, headers });
            if (name === "/public/code-kit/kit.css") return route.fulfill({ contentType: "text/css", body: css, headers });
            return route.fulfill({ path: join(fontPath, "..", "fonts", name.split("/").at(-1)!), headers });
          });
          await page.setContent(
            codeFrameDocument({
              body: pages.get(`${locale}:${path}`)!,
              locale,
              theme: "light",
              kit: { origin, css: origin + "/public/code-kit/kit.css" },
            }),
          );
          await settled(page);
          expect(await page.locator("body").evaluate((body) => getComputedStyle(body).fontFamily)).toContain("Onest");
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          expect(
            await page.locator("main, section, article, form, label, input, button").evaluateAll((elements) =>
              elements.flatMap((element) => {
                if (!element.getClientRects().length) return [];
                const rect = element.getBoundingClientRect();
                const bounds = (element.closest("section") ?? element.closest("main") ?? document.documentElement).getBoundingClientRect();
                return element.scrollWidth > element.clientWidth + 1 || rect.left < bounds.left - 1 || rect.right > bounds.right + 1
                  ? [element.tagName + ":" + element.textContent?.slice(0, 40)]
                  : [];
              }),
            ),
          ).toEqual([]);
          if (path !== "/") {
            expect(await page.locator("input[name=a0]").inputValue()).toBe("");
            expect(await page.locator("input[name=k1]").inputValue()).toBe("");
            expect((await page.locator("input[type=date]").boundingBox())!.width).toBeLessThanOrEqual(width === 1440 ? 224 : 390);
            await page.getByLabel(locale === "de" ? "Beraternummer" : "Consultant number").fill("1001");
            expect(await page.locator("form").evaluate((form) => form instanceof HTMLFormElement && form.checkValidity())).toBe(false);
          }
        } finally {
          await context.close();
        }
      });
