import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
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
let server: (locale: string, initialValue?: string, required?: boolean) => { html: string; script: string };
beforeAll(async () => {
  const file = resolve(mkdtempSync(resolve(tmpdir(), "input-money-")), "server.js");
  await Bun.write(file, await bundleV2Entry("v2-input-money.server.tsx", "ssr"));
  ({ render: server } = await import(file));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-input-money.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const startMoney = async (client: boolean, required = false) => {
  const page = await browser.newPage();
  const errors = pageErrors(page);
  const { html, script } = server("de-DE", "1234.56", required);
  await page.setContent(
    `<!doctype html><html lang="de-DE"><head>${client ? "" : script}<style>${css}</style></head><body class="k2-ui"><div id="root" data-money-client="${client}" data-money-required="${required}">${client ? "" : html}</div></body></html>`,
  );
  await page.addScriptTag({ content: bundle });
  return { page, errors, input: page.getByRole("textbox", { name: "Payment (EUR)", exact: true }) };
};

const expectAmount = async (page: Page, text: string, amount: string | null, valid = true) => {
  const state = await page.getByRole("textbox", { name: "Payment (EUR)", exact: true }).evaluate((element) => {
    const input = element as HTMLInputElement;
    return { text: input.value, valid: input.validity.valid, amount: new FormData(input.form!).get("payment") };
  });
  expect(state).toEqual({ text, valid, amount });
};

for (const client of [false, true]) {
  const mode = client ? "client rendering" : "hydration";
  test(`${mode}: untouched and repeated resets keep display, validity and form data together`, async () => {
    const { page, errors, input } = await startMoney(client);
    try {
      for (const edit of [undefined, "20,00", undefined, "bad", undefined]) {
        if (edit !== undefined) await input.fill(edit);
        await page.evaluate(() => document.querySelector<HTMLFormElement>("#payment")!.reset());
        await expectAmount(page, "1.234,56", "1234.56");
        await page.evaluate(() => document.querySelector<HTMLFormElement>("#payment")!.requestSubmit());
        expect(await page.evaluate(() => window.__moneySent?.payment)).toBe("1234.56");
      }
      expect(await page.evaluate(() => window.__moneyCommits ?? [])).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test(`${mode}: a required amount rejects whitespace before blur and submits the corrected amount`, async () => {
    const { page, errors, input } = await startMoney(client, true);
    try {
      for (const text of ["", "   ", "\u00a0\u202f"]) {
        await input.fill(text);
        await page.evaluate(() => document.querySelector<HTMLFormElement>("#payment")!.requestSubmit());
        await expectAmount(page, text, "", false);
        expect(await page.evaluate(() => window.__moneySubmits ?? 0)).toBe(0);
      }
      await input.fill("12,34");
      await page.evaluate(() => document.querySelector<HTMLFormElement>("#payment")!.requestSubmit());
      await expectAmount(page, "12,34", "12.34");
      expect(await page.evaluate(() => window.__moneySent?.payment)).toBe("12.34");
      expect(await page.evaluate(() => window.__moneyCommits ?? [])).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test(`${mode}: prop changes, edits, blur, Enter, composition, paste and disabled toggles preserve the amount`, async () => {
    const { page, errors, input } = await startMoney(client);
    try {
      await expectAmount(page, "1.234,56", "1234.56");
      await page.evaluate(() => window.__moneyValue?.("25.10"));
      await expectAmount(page, "25,10", "25.10");
      await page.evaluate(() => window.__moneyValue?.("12.345"));
      await expectAmount(page, "12.345", "", false);
      await page.evaluate(() => document.querySelector<HTMLFormElement>("#payment")!.requestSubmit());
      expect(await page.evaluate(() => window.__moneySubmits ?? 0)).toBe(0);
      await input.fill("26,20");
      await expectAmount(page, "26,20", "26.20");
      await input.press("Tab");
      await expectAmount(page, "26,20", "26.20");
      expect(await page.evaluate(() => window.__moneyCommits)).toEqual(["26.20"]);
      await input.fill("27,3");
      await input.press("Enter");
      await expectAmount(page, "27,30", "27.30");
      expect(await page.evaluate(() => window.__moneySent?.payment)).toBe("27.30");
      await input.press("Tab");
      expect(await page.evaluate(() => window.__moneyCommits)).toEqual(["26.20", "27.30"]);
      await input.focus();
      await input.evaluate((element) => {
        const field = element as HTMLInputElement;
        field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        field.value = "28,4";
        field.dispatchEvent(
          new InputEvent("input", { bubbles: true, isComposing: true, inputType: "insertCompositionText", data: "28,4" }),
        );
        field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
      });
      await expectAmount(page, "28,4", "28.40");
      expect(await page.evaluate(() => window.__moneyCommits)).toEqual(["26.20", "27.30"]);
      await input.evaluate((element) => element.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })));
      await input.press("Tab");
      await expectAmount(page, "28,40", "28.40");
      expect(await page.evaluate(() => window.__moneyCommits?.at(-1))).toBe("28.40");
      for (const text of ["29,50", "bad"]) {
        await input.fill(text);
        await page.evaluate(() => window.__moneyDisabled?.(true));
        expect(await input.isDisabled()).toBe(true);
        expect(await page.evaluate(() => new FormData(document.querySelector<HTMLFormElement>("#payment")!).has("payment"))).toBe(false);
        const commits = await page.evaluate(() => window.__moneyCommits?.length);
        await input.dispatchEvent("blur");
        expect(await page.evaluate(() => window.__moneyCommits?.length)).toBe(commits);
        await page.evaluate(() => window.__moneyDisabled?.(false));
        await expectAmount(page, text, text === "bad" ? "" : "29.50", text !== "bad");
      }
      // Paste delivers its resulting text through the input event, just as a keystroke does.
      await input.evaluate((element) => {
        const field = element as HTMLInputElement;
        field.value = "30,6";
        field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: "30,6" }));
      });
      await expectAmount(page, "30,6", "30.60");
      await page.evaluate(() => document.querySelector<HTMLFormElement>("#payment")!.requestSubmit());
      expect(await page.evaluate(() => window.__moneySent?.payment)).toBe("30.60");
      await input.focus();
      await input.press("Tab");
      await expectAmount(page, "30,60", "30.60");
      // Invalid pasted or composed text cannot commit or submit through Enter or blur either.
      const submits = await page.evaluate(() => window.__moneySubmits);
      const commits = await page.evaluate(() => window.__moneyCommits?.length);
      for (const inputType of ["insertFromPaste", "insertCompositionText"]) {
        await input.focus();
        await input.evaluate((element, inputType) => {
          const field = element as HTMLInputElement;
          const composing = inputType === "insertCompositionText";
          if (composing) field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
          field.value = "12,345";
          field.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: composing, inputType, data: "12,345" }));
          if (composing) field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
        }, inputType);
        await expectAmount(page, "12,345", "", false);
        await input.press("Enter");
        await expectAmount(page, "12,345", "", false);
        await input.press("Tab");
        await expectAmount(page, "12,345", "", false);
        await page.evaluate(() => document.querySelector<HTMLFormElement>("#payment")!.requestSubmit());
        expect(await page.evaluate(() => window.__moneyCommits?.length)).toBe(commits);
        expect(await page.evaluate(() => window.__moneySubmits)).toBe(submits);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
}

for (const initial of [true, false])
  test(`invalid canonical ${initial ? "initial value" : "prop update"} stays invalid instead of becoming another amount`, async () => {
    const page = await browser.newPage();
    const errors = pageErrors(page);
    try {
      const value = initial ? "12.345" : "1234.56";
      const { html, script } = server("de-DE", value);
      await page.setContent(
        `<!doctype html><html lang="de-DE"><head>${script}<style>${css}</style></head><body class="k2-ui"><div id="root" data-money-initial="${value}">${html}</div></body></html>`,
      );
      const input = page.getByRole("textbox", { name: "Payment (EUR)", exact: true });
      const sent = () => page.evaluate(() => new FormData(document.querySelector<HTMLFormElement>("#payment")!).get("payment"));
      if (initial) {
        expect(await input.inputValue()).toBe("12.345");
        expect(await input.getAttribute("aria-invalid")).toBe("true");
        expect(await sent()).toBe("");
      }
      await page.addScriptTag({ content: bundle });
      if (!initial) await page.evaluate(() => window.__moneyValue?.("12.345"));
      expect(await input.inputValue()).toBe("12.345");
      expect(await input.evaluate((element) => (element as HTMLInputElement).validity.valid)).toBe(false);
      await input.focus();
      await input.press("Tab");
      await page.evaluate(() => document.querySelector<HTMLFormElement>("#payment")!.requestSubmit());
      expect(await page.evaluate(() => window.__moneyCommits ?? [])).toEqual([]);
      expect(await page.evaluate(() => window.__moneySubmits ?? 0)).toBe(0);
      expect(await sent()).toBe("");
      await input.fill("12,34");
      await input.press("Tab");
      expect(await sent()).toBe("12.34");
      expect(await page.evaluate(() => window.__moneyCommits)).toEqual(["12.34"]);
      if (initial) {
        await page.evaluate(() => document.querySelector<HTMLFormElement>("#payment")!.reset());
        expect(await input.inputValue()).toBe("12.345");
        expect(await input.evaluate((element) => (element as HTMLInputElement).validity.valid)).toBe(false);
        expect(await sent()).toBe("");
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

for (const locale of ["de-AT", "fr-CH", "fa-IR"])
  test(`${locale}: formatted controlled amounts stay valid through hydration and negative prop updates`, async () => {
    const page = await browser.newPage();
    const errors = pageErrors(page);
    try {
      const { html, script } = server(locale);
      await page.setContent(
        `<!doctype html><html lang="${locale}"><head>${script}<style>${css}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
      );
      expect(await page.evaluate(() => new FormData(document.querySelector<HTMLFormElement>("#payment")!).get("payment"))).toBe("1234.56");
      await page.addScriptTag({ content: bundle });
      const input = page.getByRole("textbox", { name: "Payment (EUR)", exact: true });
      for (const value of ["1234.56", "-0.01"]) {
        await page.evaluate((next) => window.__moneyValue?.(next), value);
        expect(await input.evaluate((element) => (element as HTMLInputElement).validity.valid)).toBe(true);
        await page.evaluate(() => document.querySelector<HTMLFormElement>("#payment")!.requestSubmit());
        expect(await page.evaluate(() => window.__moneySent?.payment)).toBe(value);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

test("native reset restores the money draft, validity and submitted value without committing", async () => {
  const page = await browser.newPage();
  const errors = pageErrors(page);
  try {
    const { html, script } = server("de-DE");
    await page.setContent(
      `<!doctype html><html lang="de-DE"><head>${script}<style>${css}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    const input = page.getByRole("textbox", { name: "Payment (EUR)", exact: true });
    await input.fill("20,00");
    await page.evaluate(() => {
      const form = document.querySelector<HTMLFormElement>("#payment")!;
      form.addEventListener("reset", (event) => event.preventDefault(), { once: true });
      form.reset();
    });
    expect(await input.inputValue()).toBe("20,00");
    expect(await page.evaluate(() => new FormData(document.querySelector<HTMLFormElement>("#payment")!).get("payment"))).toBe("20.00");
    for (const text of ["20,00", "not an amount"]) {
      await input.fill(text);
      await page.evaluate(() => document.querySelector<HTMLFormElement>("#payment")!.reset());
      expect(await input.inputValue()).toBe("1.234,56");
      expect(await input.evaluate((element) => (element as HTMLInputElement).validity.valid)).toBe(true);
      expect(await page.evaluate(() => new FormData(document.querySelector<HTMLFormElement>("#payment")!).get("payment"))).toBe("1234.56");
      expect(await page.evaluate(() => window.__moneyCommits ?? [])).toEqual([]);
    }
    await input.press("Tab");
    expect(await page.evaluate(() => window.__moneyCommits)).toEqual(["1234.56"]);
    await input.fill("25,00");
    await input.press("Tab");
    await page.evaluate(() => document.querySelector<HTMLFormElement>("#payment")!.reset());
    expect(await input.inputValue()).toBe("1.234,56");
    await page.evaluate(() => document.querySelector<HTMLFormElement>("#payment")!.requestSubmit());
    expect(await page.evaluate(() => window.__moneySent?.payment)).toBe("1234.56");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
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
