import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";

// Field.Beside: its labels stand in one column beside the controls while the group is wide enough, by its own width;
// narrower its fields stack as a Field does. The server's markup lays out the same as the mounted island.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";
let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [browser, bundle, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-field-beside"), serverMarkup("../v2-field-beside")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (page: Page) => {
  await page.route("http://field-beside.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return path !== "/"
      ? route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) })
      : route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
        });
  });
  await page.goto("http://field-beside.test/");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
};

/** The group's content box and, per field, its label, control, message and deed; a part that is no field as `other`. */
const read = (page: Page) =>
  page.locator(".k2-fbeside").evaluate((group) => {
    const box = (element: Element | null) => {
      if (!element) return null;
      const { top, bottom, left, right, height } = element.getBoundingClientRect();
      return { top, bottom, left, right, height };
    };
    const style = getComputedStyle(group);
    const outer = group.getBoundingClientRect();
    return {
      content: {
        left: outer.left + Number.parseFloat(style.paddingLeft),
        width: group.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight),
      },
      fields: [...group.querySelectorAll(":scope > .k2-field")].map((field) => ({
        label: box(field.querySelector(":scope > .k2-field-label")),
        control: box([...field.children].find((child) => !child.matches(".k2-field-label, .k2-field-action, .k2-field-message")) ?? null),
        message: box(field.querySelector(":scope > .k2-field-message")),
        action: box(field.querySelector(":scope > .k2-field-action")),
      })),
      other: [...group.children].filter((child) => !child.matches(".k2-field")).map(box),
    };
  });
type Read = Awaited<ReturnType<typeof read>>;

const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(0.5);

/** Beside: every label on the group's edge, every control 148 px further, the label's line in the middle of a 36 px control. */
const expectBeside = (form: Read) => {
  for (const field of form.fields) {
    near(field.label!.left, form.content.left);
    near(field.control!.left, form.content.left + 148);
    near(field.label!.top, field.control!.top);
    if (field.message) {
      near(field.message.left, field.control!.left);
      near(field.message.top - field.control!.bottom, 4);
    }
    if (field.action) {
      near(field.action.left, form.content.left);
      expect(field.action.top).toBeGreaterThanOrEqual(field.label!.bottom);
    }
  }
  // a one-line label reads in the middle of its 36 px control
  const name = form.fields[0]!;
  near(name.control!.height, 36);
  near(name.label!.height, 36);
  // a long label wraps in its column instead of pushing the control
  expect(form.fields[3]!.label!.height).toBeGreaterThan(36);
  for (const other of form.other) near(other!.left, form.content.left + 148);
};

/** Stacked: label over control, both on the group's edge, as a Field stands anywhere. */
const expectStacked = (form: Read) => {
  for (const field of form.fields) {
    near(field.label!.left, form.content.left);
    near(field.control!.left, form.content.left);
    near(field.control!.top - field.label!.bottom, 4);
    if (field.message) near(field.message.top - field.control!.bottom, 4);
  }
  for (const other of form.other) near(other!.left, form.content.left);
};

for (const [width, beside] of [
  [1440, true],
  [390, false],
] as const) {
  test(`at ${width} px the labels stand ${beside ? "beside" : "over"} their controls, SSR and mounted alike`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors = pageErrors(page);
    try {
      await open(page);
      await settled(page);
      const server = await read(page);
      (beside ? expectBeside : expectStacked)(server);
      await page.addScriptTag({ content: bundle });
      await page.waitForFunction(() => window.__mounted === true);
      await settled(page);
      expect(await read(page)).toEqual(server);
      // the label still names its control, and the hint and the error still describe it
      const name = page.getByRole("textbox", { name: "Name" });
      expect(await name.getAttribute("aria-describedby")).toBeTruthy();
      const described = await name.evaluate((input) =>
        (input.getAttribute("aria-describedby") ?? "")
          .split(" ")
          .map((id) => document.getElementById(id)?.textContent ?? "")
          .join(" "),
      );
      expect(described).toContain("Sieht, wer den Link öffnet.");
      const password = page.getByLabel("Passwort", { exact: false });
      expect(await password.getAttribute("aria-invalid")).toBe("true");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
}

test("the group switches by its own width: 428 px of content stand beside, 427 px stack", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    await open(page);
    await settled(page);
    const set = async (content: number) => {
      await page.locator(".k2-fbeside").evaluate((group, content) => {
        const style = getComputedStyle(group);
        const padding = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
        (group as HTMLElement).style.width = `${content + padding}px`;
      }, content);
      await settled(page);
    };
    await set(428);
    const wide = await read(page);
    near(wide.content.width, 428);
    expectBeside(wide);
    await set(427);
    expectStacked(await read(page));
  } finally {
    await page.close();
  }
});
