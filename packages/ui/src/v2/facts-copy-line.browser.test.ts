import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// The copy button of a fact stands on the first line of its value: its icon's middle on the middle of that line, with
// one line, with several and with a long value without a break, with the label above it or beside it, and while the
// value is on its way. The same holds for a button at the end of an `Input` of several lines. A finger gets 44 px around
// such a button, and no touch area covers another control.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-facts-copy-line-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Button, Facts, Field, Input, Text } = await import("./index");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "body { margin: 0; } .ti { display: inline-block; width: 1em; height: 1em; }";

const items = ["kurz", "eine Zeile\nzweite Zeile\ndritte Zeile", "f".repeat(160), "noch eine"].map((value, index) => ({
  label: `Wert ${index + 1}`,
  value,
  copy: value,
  mono: index === 2,
}));
const button = (icon: string, label: string) => createComponent(Button, { variant: "ghost", icon, label });
/** An end is made anew for every render, as JSX is. */
const withEnd = <T>(item: T, end: () => unknown) =>
  Object.defineProperty({ ...item }, "end", { enumerable: true, get: end }) as T & { end: never };
const amounts = items.map((item) => ({ ...item, end: "12 €" }));
const pencils = items.map((item) => withEnd(item, () => button("pencil", "Ändern")));
const several = items.map((item) => withEnd(item, () => [button("pencil", "Ändern"), button("trash", "Entfernen")]));
/** A link as the value: the control before the copy button. */
const links = items.map((item) => ({
  label: item.label,
  copy: item.copy,
  get value() {
    return createComponent(Text, { href: "mailto:office@example.org", children: "office@example.org" });
  },
}));
/** Label above its value on the phone, beside it from 1024 px; `fixedLabels` keeps it beside at every width. */
const variants = {
  plain: { items },
  fixed: { items, fixedLabels: true },
  loading: { items, loading: true },
  amounts: { items: amounts, fixedLabels: true },
  pencils: { items: pencils },
  fixedPencils: { items: pencils, fixedLabels: true },
  several: { items: several },
  fixedSeveral: { items: several, fixedLabels: true },
  links: { items: links },
} as const;
const markup = Object.fromEntries(
  Object.entries(variants).map(([name, props]) => [name, renderToString(() => createComponent(Facts, props))]),
);

/** Fields of several lines with buttons at their end: one line, several, a scrolling one, two buttons, an action above. */
const fields = [
  { rows: 1, value: "eine Zeile" },
  { rows: 3, value: "erste Zeile\nzweite Zeile" },
  { rows: 3, value: Array.from({ length: 30 }, (_, line) => `Zeile ${line + 1}`).join("\n") },
  { rows: 1, value: "zwei Knöpfe", two: true },
  { rows: 1, value: "darunter", two: true },
];
const form = renderToString(() =>
  fields.map(({ rows, value, two }, index) =>
    createComponent(Field, {
      label: `Feld ${index + 1}`,
      action: { label: "Neu erzeugen", onClick: () => {} },
      get children() {
        return createComponent(Input, {
          multiline: true,
          rows,
          value,
          get end() {
            return two ? [button("eye", "Zeigen"), button("copy", "Kopieren")] : button("copy", "Kopieren");
          },
        });
      },
    }),
  ),
);

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const widths = [
  [390, true, 28],
  [390, true, 48],
  [390, false, 28],
  [1440, false, 28],
  [1440, true, 28],
] as const;

const show = async (page: Page, content: string, control: number) => {
  await page.setContent(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div style="--k2-h-control-small: ${control}px; --k2-edge: 16px; padding: 24px 16px">${content}</div></body></html>`,
  );
  await settled(page);
};

/**
 * What is measured of every button beside a value or a text: how far its icon is off the first line, and where a finger
 * reaches it, 22 px from its middle (measured 1 px inside). And of every control of the page: the points of it that
 * another control takes.
 */
const measure = (page: Page, buttons: string) =>
  page.evaluate((selector) => {
    const controls = [...document.querySelectorAll<HTMLElement>("a[href], button, textarea")];
    const taken = controls.flatMap((control) => {
      control.scrollIntoView({ block: "center" });
      // what a rounded corner leaves is not the control's
      const radius = Number.parseFloat(getComputedStyle(control).borderTopLeftRadius) || 0;
      // a link that wraps has a box for each line; only those are its own
      return [...control.getClientRects()].flatMap((box) => {
        for (let x = box.left + 0.5; x < box.right; x += 2)
          for (let y = box.top + 0.5; y < box.bottom; y += 2) {
            if (Math.min(x - box.left, box.right - x) < radius && Math.min(y - box.top, box.bottom - y) < radius) continue;
            const hit = document.elementFromPoint(x, y)?.closest("a[href], button, textarea");
            if (hit && hit !== control)
              return [
                `${hit.textContent || hit.getAttribute("aria-label")} over ${control.textContent || control.getAttribute("aria-label")} at ${Math.round(x - box.left)},${Math.round(y - box.top)} of ${Math.round(box.width)}x${Math.round(box.height)}`,
              ];
          }
        return [];
      });
    });
    const read = [...document.querySelectorAll<HTMLElement>(selector)].map((element) => {
      element.scrollIntoView({ block: "center" });
      const text =
        element.closest(".k2-fact-main")?.querySelector<HTMLElement>(".k2-fact-value") ??
        element.closest(".k2-input")!.querySelector("textarea")!;
      const icon = element.querySelector(".ti")!.getBoundingClientRect();
      // the first line: its line box starts at the text's top, or, in a link of 44 px, at the first line of its words
      const link = text.querySelector("a");
      const words = document.createRange();
      if (link) words.selectNodeContents(link);
      const first = link ? words.getClientRects()[0]! : undefined;
      const line = first
        ? first.top + first.height / 2
        : text.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(text).lineHeight) / 2;
      const box = element.getBoundingClientRect();
      const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
      const reaches = (dx: number, dy: number) => element.contains(document.elementFromPoint(x + dx, y + dy));
      // a button beside another one in a field shares the room between them and reaches 44 px only outwards
      const shared = element.parentElement!.matches(".k2-input-end") && element.parentElement!.childElementCount > 1;
      const sides = shared ? [element.previousElementSibling ? 21 : -21] : [-21, 21];
      return {
        off: icon.top + icon.height / 2 - line,
        reaches: reaches(0, -21) && reaches(0, 21) && sides.every((dx) => reaches(dx, 0)),
      };
    });
    return { read, taken, overflows: document.documentElement.scrollWidth > innerWidth };
  }, buttons);

/** `control`: the height of a small control, 48 px in a touch workspace. */
for (const [width, touch, control] of widths)
  test(`${width} px, ${touch ? "touch" : "mouse"}, a button of ${control} px: on the first line, over no other control`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: width < 500 });
    const errors = pageErrors(page);
    try {
      const pages = [
        ...Object.entries(markup).map(([name, html]) => [name, html, ".k2-fact-main > .k2-btn", items.length] as const),
        ["fields", `<div style="display: grid; gap: 12px">${form}</div>`, ".k2-input-end > .k2-btn", 7] as const,
      ];
      for (const [name, html, buttons, count] of pages) {
        await show(page, html, control);
        const { read, taken, overflows } = await measure(page, buttons);
        expect(read, name).toHaveLength(count);
        for (const [index, { off, reaches }] of read.entries()) {
          const at = `${name}, button ${index + 1}`;
          expect(Math.abs(off), at).toBeLessThanOrEqual(0.5);
          if (touch) expect(reaches, at).toBe(true);
        }
        expect(taken, name).toEqual([]);
        expect(overflows, name).toBe(false);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
