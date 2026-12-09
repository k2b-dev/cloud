import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-steps-states.client";
import { measureV2Layout } from "./testing";

// More states of a way (Steps, test/v2-steps-states.client.tsx): partly done is the running step, its blue ring
// holding a blue pie filled to its share (half without one), its words bold and current; ended is a dark ring with a square and its reason in words; a step's quiet line with `href`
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
    test(`${width} px, ${theme}: partly done the running ring with a pie to its share, ended a dark square with its reason, a step's line a link`, async () => {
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
          // the running step's ring, read from a step set running for a moment
          const running = step("next").cloneNode(true) as HTMLElement;
          running.dataset.state = "now";
          step("next").after(running);
          const ring = getComputedStyle(running.querySelector(".k2-step-mark")!);
          const now = {
            edge: ring.borderTopColor,
            width: ring.borderTopWidth,
            weight: getComputedStyle(running.querySelector(".k2-step-label")!).fontWeight,
          };
          running.remove();
          const pie = (each: HTMLElement) => {
            const inner = getComputedStyle(each, "::after");
            return {
              fill: inner.backgroundImage,
              size: `${inner.width} ${inner.height}`,
              edge: getComputedStyle(each).borderTopColor,
              width: getComputedStyle(each).borderTopWidth,
            };
          };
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
            now,
            blue: probe("var(--k2-blue)"),
            tint: probe("var(--k2-blue-tint)"),
            dark: probe("var(--k2-n600)"),
            text: probe("var(--k2-text)"),
            partial: {
              ...pie(partial),
              icons: partial.querySelectorAll(".k2-icon").length,
              label: getComputedStyle(step("partial").querySelector(".k2-step-label")!).color,
              weight: getComputedStyle(step("partial").querySelector(".k2-step-label")!).fontWeight,
              meta: step("partial").querySelector(".k2-t-meta")!.textContent,
              current: step("partial").getAttribute("aria-current"),
            },
            shared: {
              ...pie(shared.querySelector<HTMLElement>(".k2-step-mark")!),
              share: getComputedStyle(shared).getPropertyValue("--k2-step-share").trim(),
              meta: shared.querySelector(".k2-t-meta")!.textContent,
              current: shared.getAttribute("aria-current"),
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
            // the current step of each way, and the lines of the way with two parts in a row
            current: [...document.querySelectorAll(".k2-steps")].map((way) =>
              [...way.querySelectorAll("[aria-current]")].map(
                (each) => `${each.querySelector(".k2-step-label")!.textContent} ${each.getAttribute("aria-current")}`,
              ),
            ),
            lines: [...document.querySelectorAll('.k2-steps[aria-label="Weg der Einlieferung EL-2612-00003"] > .k2-step')].map(
              (each) => getComputedStyle(each, "::before").backgroundImage,
            ),
          };
        });
        expect(found.marks).toEqual(Array(15).fill("20x20"));
        expect(found.inside).toBe(true);
        // the running step's ring and words: blue, 2 px, bold
        expect(found.now).toEqual({ edge: found.blue, width: "2px", weight: "600" });
        // without a share: inside the running ring a 12 px blue pie from twelve o'clock to half way (180°) on the tint
        expect(found.partial.fill).toStartWith("conic-gradient(");
        expect(found.partial.fill).toContain(`${found.blue} 180deg`);
        expect(found.partial.fill).toContain(found.tint);
        expect(found.partial).toMatchObject({
          edge: found.now.edge,
          width: found.now.width,
          size: "12px 12px",
          icons: 0,
          label: found.text,
          weight: found.now.weight,
          meta: "312,00 von 412,00 €",
          current: "step",
        });
        // 12 of 30: the share reaches the step, and the blue pie fills 0.4 of the circle (144°)
        expect(found.shared.share).toBe("0.4");
        expect(found.shared.fill).toStartWith("conic-gradient(");
        expect(found.shared.fill).toContain(`${found.blue} 144deg`);
        expect(found.shared).toMatchObject({ edge: found.now.edge, size: "12px 12px", meta: "12 von 30 Artikeln", current: "step" });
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
          "img Erledigt",
          "img Teilweise erledigt",
          "img Teilweise erledigt",
          "img Kommt noch",
        ]);
        expect(await page.getByRole("img", { name: "Teilweise erledigt" }).count()).toBe(4);
        expect(found.plain).toBe(10);
        // the first running step of a way is its current one, a part after a part is not
        expect(found.current).toEqual([["Ausgezahlt step"], ["Eingestellt step"], [], ["Eingestellt step"]]);
        // a part that follows a part: the line between them dashed in blue, across at 1440 and down at 390; the others plain
        const [arrived, listed, sold] = found.lines;
        expect([arrived, sold]).toEqual(["none", "none"]);
        expect(listed).toStartWith("repeating-linear-gradient(");
        expect(listed).toContain(found.blue);
        expect(listed!.includes("90deg")).toBe(width === 1440);
        expect((await measureV2Layout(page)).problems).toEqual([]);
        await page.getByRole("link", { name: "AB-2611-00004" }).click();
        expect(await page.evaluate(() => window.__k2Pages)).toEqual(["#ab-2611-00004"]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 20_000);

// Forced colours drop the fills the marks are drawn with: partly done keeps its pie in its ring and ended its square, both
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
          partial: getComputedStyle(mark("partial"), "::after").backgroundImage,
          partialGround: getComputedStyle(mark("partial")).backgroundColor,
          shared: getComputedStyle(document.querySelectorAll('.k2-step[data-state="partial"] > .k2-step-mark')[1]!, "::after")
            .backgroundImage,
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
      expect(found.partialGround).toBe(found.page);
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
