import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-steps-states.client";
import { measureV2Layout } from "./testing";

// More states of a way (Steps, test/v2-steps-states.client.tsx): partly done is the done grey as a pie filled to its
// share (half without one); ended is a dark ring with a square and its reason in words; a step's quiet line with `href`
// is a link. Every mark stays 20 px and nothing leaves its step, across at 1440 px and down at 390 px, light and dark.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-steps-states.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  for (const theme of ["light", "dark"])
    test(`${width} px, ${theme}: partly done a pie to its share, ended a dark square with its reason, a step's line a link`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      page.setDefaultTimeout(2000);
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui" data-theme="${theme}"><div id="root"></div></body></html>`,
        );
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__k2Mounted === true);
        await settled(page);
        const found = await page.evaluate(() => {
          const probe = (value: string) => {
            const span = document.createElement("span");
            span.style.color = value;
            document.body.append(span);
            const colour = getComputedStyle(span).color;
            span.remove();
            return colour;
          };
          const step = (state: string) => document.querySelector<HTMLElement>(`.k2-step[data-state="${state}"]`)!;
          const mark = (state: string) => step(state).querySelector<HTMLElement>(".k2-step-mark")!;
          const inside = [...document.querySelectorAll<HTMLElement>(".k2-step")].every((item) => {
            const box = item.getBoundingClientRect();
            return [...item.children].every((child) => {
              const part = child.getBoundingClientRect();
              return part.right <= box.right + 1 && part.bottom <= box.bottom + 1;
            });
          });
          const partial = mark("partial");
          // the second partly done step: 12 of 30 articles listed, a share of 0.4
          const shared = document.querySelectorAll<HTMLElement>('.k2-step[data-state="partial"]')[1]!;
          const ended = mark("ended");
          const square = getComputedStyle(ended, "::after");
          const link = step("done").parentElement!.querySelector<HTMLAnchorElement>(".k2-step > a.k2-t-meta")!;
          return {
            marks: [...document.querySelectorAll(".k2-step-mark")].map((each) => {
              const box = each.getBoundingClientRect();
              return `${box.width}x${box.height}`;
            }),
            inside,
            grey: probe("var(--k2-n500)"),
            dark: probe("var(--k2-n600)"),
            text: probe("var(--k2-text)"),
            partial: {
              fill: getComputedStyle(partial).backgroundImage,
              edge: getComputedStyle(partial).borderTopColor,
              icons: partial.querySelectorAll(".k2-icon").length,
              label: getComputedStyle(step("partial").querySelector(".k2-step-label")!).color,
              meta: step("partial").querySelector(".k2-t-meta")!.textContent,
            },
            shared: {
              share: getComputedStyle(shared).getPropertyValue("--k2-step-share").trim(),
              fill: getComputedStyle(shared.querySelector(".k2-step-mark")!).backgroundImage,
              edge: getComputedStyle(shared.querySelector(".k2-step-mark")!).borderTopColor,
              meta: shared.querySelector(".k2-t-meta")!.textContent,
            },
            ended: {
              edge: getComputedStyle(ended).borderTopColor,
              square: `${square.width} ${square.height} ${square.backgroundColor}`,
              icons: ended.querySelectorAll(".k2-icon").length,
              label: getComputedStyle(step("ended").querySelector(".k2-step-label")!).color,
              reason: step("ended").querySelector(".k2-t-meta")!.textContent,
              current: step("ended").getAttribute("aria-current"),
            },
            link: { text: link.textContent, href: link.getAttribute("href"), tag: link.tagName },
            // the other quiet lines stay words
            plain: [...document.querySelectorAll(".k2-step > .k2-t-meta")].filter((meta) => meta.tagName === "SPAN").length,
          };
        });
        expect(found.marks).toEqual(Array(11).fill("20x20"));
        expect(found.inside).toBe(true);
        // without a share: the grey pie from twelve o'clock to half way (180°), the rest the surface
        expect(found.partial.fill).toStartWith("conic-gradient(");
        expect(found.partial.fill).toContain(`${found.grey} 180deg`);
        expect(found.partial).toMatchObject({ edge: found.grey, icons: 0, label: found.text, meta: "312,00 von 412,00 €" });
        // 12 of 30: the share reaches the step, and the grey pie fills 0.4 of the circle (144°)
        expect(found.shared.share).toBe("0.4");
        expect(found.shared.fill).toStartWith("conic-gradient(");
        expect(found.shared.fill).toContain(`${found.grey} 144deg`);
        expect(found.shared).toMatchObject({ edge: found.grey, meta: "12 von 30 Artikeln" });
        expect(found.ended).toEqual({
          edge: found.dark,
          square: `8px 8px ${found.dark}`,
          icons: 0,
          label: found.text,
          reason: "Storniert von der Kundin am 2. Sep.",
          current: null,
        });
        expect(found.link).toEqual({ text: "AB-2611-00004", href: "#ab-2611-00004", tag: "A" });
        // each mark says its state: partly done never sounds like a step still to come
        expect(
          await page
            .locator(".k2-step-mark")
            .evaluateAll((marks) => marks.map((mark) => `${mark.getAttribute("role")} ${mark.getAttribute("aria-label")}`)),
        ).toEqual([
          "img Erledigt",
          "img Erledigt",
          "img Teilweise erledigt",
          "img Kommt noch",
          "img Erledigt",
          "img Teilweise erledigt",
          "img Kommt noch",
          "img Kommt noch",
          "img Kommt noch",
          "img Erledigt",
          "img Beendet",
        ]);
        expect(await page.getByRole("img", { name: "Teilweise erledigt" }).count()).toBe(2);
        expect(found.plain).toBe(7);
        expect((await measureV2Layout(page)).problems).toEqual([]);
        await page.getByRole("link", { name: "AB-2611-00004" }).click();
        expect(await page.evaluate(() => window.__k2Pages)).toEqual(["#ab-2611-00004"]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 20_000);

// Forced colours drop the fills the marks are drawn with: partly done keeps its pie and ended its square, both
// in the system's text colour, so neither looks like a step still to come.
// WebKit has no forced colours to emulate
test.skipIf(browserName === "webkit")(
  "forced colours: the pie and the square stay drawn in the system's colours",
  async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
    page.setDefaultTimeout(2000);
    try {
      await page.emulateMedia({ forcedColors: "active" });
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      );
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Mounted === true);
      await settled(page);
      const found = await page.evaluate(() => {
        const probe = (value: string) => {
          const span = document.createElement("span");
          span.style.color = value;
          document.body.append(span);
          const colour = getComputedStyle(span).color;
          span.remove();
          return colour;
        };
        const mark = (state: string) => document.querySelector<HTMLElement>(`.k2-step[data-state="${state}"] > .k2-step-mark`)!;
        const square = getComputedStyle(mark("ended"), "::after");
        return {
          ink: probe("CanvasText"),
          page: probe("Canvas"),
          partial: getComputedStyle(mark("partial")).backgroundImage,
          shared: getComputedStyle(document.querySelectorAll('.k2-step[data-state="partial"] > .k2-step-mark')[1]!).backgroundImage,
          partialEdge: getComputedStyle(mark("partial")).borderTopColor,
          square: `${square.width} ${square.height} ${square.backgroundColor}`,
          endedEdge: getComputedStyle(mark("ended")).borderTopColor,
          next: getComputedStyle(mark("next")).backgroundImage,
        };
      });
      expect(found.partial).toStartWith("conic-gradient(");
      expect(found.partial).toContain(`${found.ink} 180deg`);
      expect(found.partial).toContain(found.page);
      // the share holds in forced colours too: 12 of 30 is 0.4 of the pie in the system's text colour
      expect(found.shared).toContain(`${found.ink} 144deg`);
      expect(found.partialEdge).toBe(found.ink);
      expect(found.square).toBe(`8px 8px ${found.ink}`);
      expect(found.endedEdge).toBe(found.ink);
      // a step still to come stays empty: the shapes tell the states apart
      expect(found.next).toBe("none");
    } finally {
      await page.close();
    }
  },
  20_000,
);
