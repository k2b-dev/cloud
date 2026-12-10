import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-input-money.client";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const fonts = ["onest.css", "tabler.css"]
  .map((name) =>
    readFileSync(resolve(import.meta.dir, "../../dist", name), "utf8").replace(
      /url\((["']?)(\.\/[^"')]+)\1\)/g,
      (_, _quote: string, file: string) =>
        `url(data:font/woff2;base64,${readFileSync(resolve(import.meta.dir, "../../dist", file)).toString("base64")})`,
    ),
  )
  .join("\n");
let browser: Browser;
let bundle: string;
let server: (locale: string) => { html: string; script: string };
beforeAll(async () => {
  const file = resolve(mkdtempSync(resolve(tmpdir(), "input-money-")), "server.js");
  await Bun.write(file, await bundleV2Entry("v2-input-money.server.tsx", "ssr"));
  ({ render: server } = await import(file));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-input-money.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const locale of ["de-DE", "en-US"])
  for (const width of [1440, 390])
    for (const dark of [false, true])
      test(`${locale} ${width} ${dark ? "dark" : "light"}: money hydrates, commits exact units and refuses invalid submission`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: dark ? "dark" : "light" });
        const errors = pageErrors(page);
        try {
          const { html, script } = server(locale);
          await page.setContent(
            `<!doctype html><html lang="${locale}"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8">${script}<style>${fonts}\n${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
          );
          await settled(page);
          expect(
            await page
              .locator(".k2-sec, .k2-band")
              .evaluateAll((elements) => elements.map((element) => getComputedStyle(element).borderBottomWidth)),
          ).toEqual(["0px", "0px"]);
          const input = page.getByRole("textbox", { name: "Payment (EUR)", exact: true });
          const initial = locale === "de-DE" ? "1.234,56" : "1,234.56";
          expect(await input.inputValue()).toBe(initial);
          expect(await input.getAttribute("inputmode")).toBe("decimal");
          const before = await input.boundingBox();
          // Native form data is canonical already in the server markup.
          expect(await page.evaluate(() => new FormData(document.querySelector<HTMLFormElement>("#payment")!).get("payment"))).toBe(
            "1234.56",
          );
          await page.addScriptTag({ content: bundle });
          await settled(page);
          expect(await input.inputValue()).toBe(initial);
          expect(await input.boundingBox()).toEqual(before);
          expect(await input.getAttribute("aria-describedby")).toBeTruthy();
          expect(await page.getByRole("textbox", { name: "Locked amount (EUR)", exact: true }).isDisabled()).toBe(true);
          if (!dark && locale === "de-DE" && process.env.UI_FEATURE_SHOTS) {
            mkdirSync(process.env.UI_FEATURE_SHOTS, { recursive: true });
            await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `input-money-ready-light-${width}.png`) });
          }
          const local = (value: string) => (locale === "de-DE" ? value.replace(".", ",") : value);
          await input.fill(local("614.75"));
          expect(await page.evaluate(() => window.__moneyCommits ?? [])).toEqual([]);
          await input.press("Tab");
          expect(await page.evaluate(() => window.__moneyCommits)).toEqual(["614.75"]);
          expect(await input.inputValue()).toBe(local("614.75"));
          if (!dark && locale === "de-DE" && process.env.UI_FEATURE_SHOTS) {
            await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `input-money-committed-light-${width}.png`) });
            await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `12-6252-betrag-light-${width}.png`) });
          }
          await input.fill(local("27.00"));
          await input.evaluate((el) => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true })));
          expect(await page.evaluate(() => window.__moneyCommits)).toEqual(["614.75"]);
          await input.fill(local("-0.01"));
          await input.press("Enter");
          expect(await page.evaluate(() => window.__moneySent?.payment)).toBe("-0.01");
          expect(await page.evaluate(() => window.__moneySent?.locked)).toBeUndefined();
          expect(await page.evaluate(() => window.__moneySent?.yen)).toBe("2500");
          expect(await page.evaluate(() => window.__moneySent?.dinar)).toBe("12.345");
          const committed = await page.evaluate(() => window.__moneyCommits?.length);
          await input.press("Tab");
          expect(await page.evaluate(() => window.__moneyCommits?.length)).toBe(committed);
          const submits = await page.evaluate(() => window.__moneySubmits);
          for (const invalid of [local("12.345"), "not an amount"]) {
            await input.fill(invalid);
            await input.press("Tab");
            expect(await input.inputValue()).toBe(invalid);
            expect(await input.evaluate((el) => (el as HTMLInputElement).validity.valid)).toBe(false);
            await page.evaluate(() => document.querySelector<HTMLFormElement>("#payment")!.requestSubmit());
            expect(await page.evaluate(() => window.__moneySubmits)).toBe(submits);
          }
          await input.fill(local("19.95"));
          await page.evaluate(() => document.querySelector<HTMLFormElement>("#payment")!.requestSubmit());
          expect(await page.evaluate(() => window.__moneySent?.payment)).toBe("19.95");
          await page.evaluate(() => window.__moneyDisabled?.(true));
          expect(await input.isDisabled()).toBe(true);
          expect(await page.evaluate(() => new FormData(document.querySelector<HTMLFormElement>("#payment")!).has("payment"))).toBe(false);
          await page.evaluate(() => window.__moneyDisabled?.(false));
          await input.fill("");
          await input.press("Tab");
          expect(await page.evaluate(() => window.__moneyCommits?.at(-1))).toBe("");
          await page.evaluate(() => window.__moneyValue?.("90071992547409.91"));
          await settled(page);
          expect(await page.evaluate(() => new FormData(document.querySelector<HTMLFormElement>("#payment")!).get("payment"))).toBe(
            "90071992547409.91",
          );
          const reference = page.getByRole("textbox", { name: "Reference", exact: true });
          await reference.fill("Updated workshop copies");
          await reference.press("Tab");
          expect(await page.evaluate(() => window.__plainCommit)).toBe("Updated workshop copies");
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      }, 30000);
