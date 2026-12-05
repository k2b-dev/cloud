import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// A `<form>` directly in a dialog's body lays out its fields as the body does, through the shared rules that list the
// containers whose children stand on the edge. The form is listed as `:where(form)`, so it adds no weight: a rule
// written for one kind of child, such as a setting's 8 px above and below or a check without words having no edge,
// still wins over the shared edge where it comes later, in a section too (sol review of the templates dialog).

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-form-in-dialog-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Check, Field, Input, Section, Setting } = await import("./index");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const section = renderToString(() =>
  createComponent(Section, {
    title: "Allgemein",
    get children() {
      return [
        createComponent(Setting, {
          label: "Name",
          get children() {
            return createComponent(Input, { value: "Werkstatt" });
          },
        }),
        createComponent(Check, { label: "Benachrichtigen", labelHidden: true }),
      ];
    },
  }),
);
const field = renderToString(() =>
  createComponent(Field, {
    label: "Name",
    get children() {
      return createComponent(Input, { value: "Werkstatt-Lager" });
    },
  }),
);

test("a setting in a section keeps 8 px above and below, a check without words no edge; a form's field in a dialog has the edge", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body class="k2-ui">${section}<div class="k2-dialog-body" data-form><form>${field}</form></div></body></html>`,
    );
    await settled(page);
    const styles = await page.evaluate(() => {
      const style = (selector: string) => getComputedStyle(document.querySelector(selector) as Element);
      return {
        setting: [style(".k2-field[data-setting]").paddingTop, style(".k2-field[data-setting]").paddingBottom],
        check: [style(".k2-choice[data-label-hidden]").paddingLeft, style(".k2-choice[data-label-hidden]").paddingRight],
        form: style("[data-form] > form > .k2-field").paddingLeft,
        edge: style("[data-form]").getPropertyValue("--k2-edge").trim(),
      };
    });
    expect(styles.setting).toEqual(["8px", "8px"]);
    expect(styles.check).toEqual(["0px", "0px"]);
    expect(styles.form).not.toBe("0px");
    expect(styles.form).toBe(styles.edge);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
