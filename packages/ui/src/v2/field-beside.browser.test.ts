import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-field-beside-dialog.client";

// Field.Beside: its labels stand in one column beside the controls while the group is wide enough, by its own width;
// narrower its fields stack as a Field does. The server's markup lays out the same as the mounted island.
const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";
let browser: Browser;
let bundle: string;
let markup: string;
let dialogs: string;
beforeAll(async () => {
  [browser, bundle, markup, dialogs] = await Promise.all([
    launchBrowser(),
    demoBundle("../v2-field-beside"),
    serverMarkup("../v2-field-beside"),
    bundleV2Entry("v2-field-beside-dialog.client.tsx", "dom"),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** The page at a real address, with the app's fonts: the server's markup of the form, or `content`. */
const open = async (page: Page, content = markup) => {
  await page.route("http://field-beside.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return path !== "/"
      ? route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) })
      : route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${content}</div></body></html>`,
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

test("a group inside the group is one more run of fields on the same edges, at 600 and at 428 px of content", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    await open(page);
    // the last two fields in a `Field.Beside` of their own, inside the first
    await page.locator(".k2-fbeside").evaluate((group) => {
      const inner = document.createElement("div");
      inner.className = "k2-fbeside";
      inner.dataset.k2Part = "Field.Beside";
      const fields = group.querySelectorAll(":scope > .k2-field");
      inner.append(fields[3]!, fields[4]!);
      group.append(inner);
    });
    await settled(page);
    for (const content of [600, 428]) {
      await page
        .locator(".k2-fbeside")
        .first()
        .evaluate((group, content) => {
          const style = getComputedStyle(group);
          const padding = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
          (group as HTMLElement).style.width = `${content + padding}px`;
        }, content);
      await settled(page);
      const edges = await page
        .locator(".k2-fbeside")
        .first()
        .evaluate((group) => {
          const left = group.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(group).paddingLeft);
          const at = (field: Element) => ({
            label: field.querySelector(":scope > .k2-field-label")!.getBoundingClientRect().left - left,
            control:
              [...field.children]
                .find((child) => !child.matches(".k2-field-label, .k2-field-action, .k2-field-message"))!
                .getBoundingClientRect().left - left,
          });
          return {
            outer: [...group.querySelectorAll(":scope > .k2-field")].map(at),
            inner: [...group.querySelectorAll(":scope > .k2-fbeside > .k2-field")].map(at),
          };
        });
      expect(edges.inner.length).toBe(2);
      for (const field of [...edges.outer, ...edges.inner]) {
        near(field.label, 0);
        near(field.control, 148);
      }
    }
  } finally {
    await page.close();
  }
});

test("right to left: the labels stand on the right, a field's deed on the labels' edge", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    await open(page);
    await page.evaluate(() => document.documentElement.setAttribute("dir", "rtl"));
    await settled(page);
    const edges = await page.locator(".k2-fbeside").evaluate((group) => {
      const right = group.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(group).paddingRight);
      const field = [...group.querySelectorAll(":scope > .k2-field")].find((each) => each.querySelector(":scope > .k2-field-action"))!;
      return {
        label: right - field.querySelector(":scope > .k2-field-label")!.getBoundingClientRect().right,
        control:
          right -
          [...field.children]
            .find((child) => !child.matches(".k2-field-label, .k2-field-action, .k2-field-message"))!
            .getBoundingClientRect().right,
        button: right - field.querySelector(":scope > .k2-field-action > .k2-btn")!.getBoundingClientRect().right,
      };
    });
    near(edges.label, 0);
    near(edges.control, 148);
    // the ghost button stands out by its padding at the start of the line, so its words stand on the labels' edge
    near(edges.button, -6);
  } finally {
    await page.close();
  }
});

// test/v2-field-beside-dialog.client.tsx: a dialog whose form puts its labels beside the controls is 560 px wide by that
// alone, one of labels over controls keeps 480 px; the phone's sheet is the same for both, its fields stacked. Every
// width the dialog has from its first frame on is its last: opening moves nothing.
const openDialog = async (phone: boolean, name: string, english = false) => {
  const context = await browser.newContext(
    phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } },
  );
  const page = await context.newPage();
  const errors = pageErrors(page);
  try {
    // the app's fonts, as the words of the durations are measured
    await open(page, "");
    if (english) await page.addScriptTag({ content: "window.__k2English = true;" });
    await page.addScriptTag({ content: dialogs });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    // every layout width the dialog takes, from the frame it enters the page on
    await page.evaluate(() => {
      const widths: number[] = [];
      (window as unknown as { __widths: number[] }).__widths = widths;
      const note = (dialog: HTMLElement) => {
        if (dialog.offsetWidth > 0) widths.push(dialog.offsetWidth);
      };
      const resize = new ResizeObserver((entries) => {
        for (const entry of entries) note(entry.target as HTMLElement);
      });
      new MutationObserver(() => {
        for (const dialog of document.querySelectorAll<HTMLElement>(".k2-dialog")) {
          note(dialog);
          resize.observe(dialog);
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    await page.getByRole("button", { name, exact: true }).click();
    await page.locator(".k2-dialog").waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await settled(page);
    const opened = await page.evaluate(() => {
      const dialog = document.querySelector<HTMLElement>(".k2-dialog")!;
      const field = dialog.querySelector(".k2-field")!;
      const label = field.querySelector(":scope > .k2-field-label")!.getBoundingClientRect();
      const control = [...field.children]
        .find((child) => !child.matches(".k2-field-label, .k2-field-action, .k2-field-message"))!
        .getBoundingClientRect();
      const seg = dialog.querySelector<HTMLElement>(".k2-seg");
      return {
        width: dialog.offsetWidth,
        widths: (window as unknown as { __widths: number[] }).__widths,
        beside: Math.abs(label.top - control.top) < 0.5 && control.left > label.right,
        // every value's words whole, and the track inside its column
        segFits: seg ? [seg, ...seg.querySelectorAll(".k2-seg-label")].every((part) => part.scrollWidth <= part.clientWidth) : null,
        segItems: seg
          ? [...seg.querySelectorAll(".k2-seg-label")].map((label) => [label.textContent, label.clientWidth, label.scrollWidth])
          : null,
      };
    });
    expect(errors).toEqual([]);
    expect(opened.widths.length).toBeGreaterThan(0);
    for (const width of opened.widths) expect(width).toBe(opened.width);
    return opened;
  } finally {
    await context.close();
  }
};

for (const phone of [false, true]) {
  test(`${phone ? 390 : 1440} px: a dialog of labels beside its controls is ${phone ? "the same sheet, stacked" : "560 px wide, one without 480"}, from its first frame on`, async () => {
    const share = await openDialog(phone, "Teilen");
    const rename = await openDialog(phone, "Umbenennen");
    const english = await openDialog(phone, "Teilen", true);
    if (!english.segFits) console.info("segments, English", JSON.stringify(english.segItems));
    expect(english.segFits).toBe(true);
    // all five values of a selection fit, each in its segment, beside the labels and on the phone, in German and English
    if (!share.segFits) console.info("segments", JSON.stringify(share.segItems));
    expect(share.segFits).toBe(true);
    expect(rename.beside).toBe(false);
    if (phone) {
      expect(share.width).toBe(rename.width);
      expect(share.beside).toBe(false);
    } else {
      expect(share.width).toBe(560);
      expect(rename.width).toBe(480);
      expect(share.beside).toBe(true);
    }
  }, 30_000);
}

test("a dialog or a panel with such a form, opened over a dialog from inside it, widens itself and leaves the dialog under it as it is", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = pageErrors(page);
  try {
    await open(page, "");
    await page.addScriptTag({ content: dialogs });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await page.getByRole("button", { name: "Umbenennen", exact: true }).click();
    const outer = page.getByRole("dialog", { name: "Umbenennen" });
    await outer.waitFor();
    await settled(page);
    // every width of the dialog under them, from here on
    await outer.evaluate((dialog: HTMLElement) => {
      const widths: number[] = [dialog.offsetWidth];
      (window as unknown as { __under: number[] }).__under = widths;
      new ResizeObserver(() => widths.push(dialog.offsetWidth)).observe(dialog);
    });
    await outer.getByRole("button", { name: "Freigabe", exact: true }).click();
    const over = page.getByRole("dialog", { name: "Freigabe" });
    await over.waitFor();
    await settled(page);
    expect(await over.evaluate((dialog: HTMLElement) => dialog.offsetWidth)).toBe(560);
    await page.keyboard.press("Escape");
    await over.waitFor({ state: "hidden" });
    await settled(page);
    await outer.getByRole("button", { name: "Optionen" }).click();
    await page.getByRole("textbox", { name: "Notiz" }).waitFor();
    await settled(page);
    await page.keyboard.press("Escape");
    await settled(page);
    await outer.waitFor();
    const under = await page.evaluate(() => (window as unknown as { __under: number[] }).__under);
    expect(under.length).toBeGreaterThan(0);
    for (const width of under) expect(width).toBe(480);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);
