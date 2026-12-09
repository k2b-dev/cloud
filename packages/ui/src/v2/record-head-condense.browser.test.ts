import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-head-condense.client";
import { measureV2Layout } from "./testing";

// A record's head that condenses while the column under it scrolls (RecordHead condense, record-head-condense.ts,
// test/v2-record-head-condense.client.tsx): past 200 px of a person's scroll it stands in one line (sign 32 px, name,
// kinds, brief, primary and "…"; on the phone the name, the brief and "…"), its second deed in the "…", and it turns
// full again only below 120 px. The column keeps its scroll, its content stands where it stood in the first frame and
// glides up by what the head gives up, and a column too short to stay scrolled keeps the full head. A scroll the page
// made condenses it at once, without motion. At 1440 px and on the phone.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-record-head-condense.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

declare global {
  interface Window {
    /** The column of facts, the probe row in it, and the head's state as the tests read them. */
    __condense: {
      column: () => HTMLElement;
      /** Scrolls the column as a person does: an input in the pane first (a wheel), then the scroll. */
      scroll: (top: number, own?: boolean) => Promise<void>;
      state: () => { condensed: boolean; head: number; scrollTop: number; probe: number };
    };
  }
}

const dist = resolve(import.meta.dir, "../../dist");

/** `fonts`: in the real fonts (Onest, Tabler) the shipped package serves, where a width in the line is at stake. */
const open = async (width: number, options: { rows?: number; startAt?: number; still?: boolean; name?: string; fonts?: boolean } = {}) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: options.still ? "reduce" : "no-preference" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  const fonts = options.fonts ? '<link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css">' : "";
  const html = `<!doctype html><html lang="de"><head><meta charset="utf-8">${fonts}<style>${css}</style><style>${options.fonts ? testCss.replace(/ \.ti \{[^}]*\}/, "") : testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`;
  if (options.fonts) {
    await page.route("http://record-head-condense.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
      return route.fulfill({ contentType: "text/html", body: html });
    });
    await page.goto("http://record-head-condense.test/");
  } else await page.setContent(html);
  await page.evaluate(({ rows, startAt, name }) => {
    if (rows !== undefined) window.__condenseRows = rows;
    if (startAt !== undefined) window.__condenseStartAt = startAt;
    if (name !== undefined) window.__condenseName = name;
  }, options);
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  await page.evaluate(() => {
    const head = () => document.querySelector<HTMLElement>(".k2-ohead")!;
    // the column that scrolls: the facts' own, or on the phone the one that holds them
    const column = () =>
      [...document.querySelectorAll<HTMLElement>(".k2-pane > .k2-scroll")].find(
        (scroll) => scroll.scrollHeight > scroll.clientHeight && scroll.querySelector('[aria-label="Positionen"]'),
      )!;
    const probe = () => [...document.querySelectorAll<HTMLElement>(".k2-row")].find((row) => row.textContent?.includes("Position 12"))!;
    const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
    window.__condense = {
      column,
      scroll: async (top, own = true) => {
        const scroller = column();
        if (own) scroller.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: top - scroller.scrollTop }));
        scroller.scrollTop = top;
        // the scroll event arrives with the next frame
        await new Promise<void>((done) => scroller.addEventListener("scroll", () => done(), { once: true }));
      },
      state: () => ({
        condensed: head().hasAttribute("data-condensed"),
        head: Math.round(head().getBoundingClientRect().height),
        scrollTop: Math.round(column().scrollTop),
        probe: Math.round(probe().getBoundingClientRect().top),
      }),
    };
    return frame();
  });
  return { page, errors };
};

/** The motion of what stands under the head, held at its first frame (`at: 0`) or run to its end. */
const motion = (page: Page, at: "start" | "end") =>
  page.evaluate((at) => {
    const head = document.querySelector<HTMLElement>(".k2-ohead")!;
    const slot = head.parentElement!;
    const under = [...slot.parentElement!.children].filter(
      (child) => (slot.compareDocumentPosition(child) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    );
    const moving = [...under, head.querySelector(".k2-ohead-top")!, ...head.querySelectorAll(".k2-ohead-cover")].flatMap((element) =>
      element.getAnimations(),
    );
    for (const animation of moving) {
      if (at === "start") {
        animation.pause();
        animation.currentTime = 0;
      } else animation.finish();
    }
    return moving.length;
  }, at);

for (const width of [1440, 390])
  test(`${width} px: past 200 px the head stands in one line, the content glides from where it stood, and below 120 px it is full again`, async () => {
    const { page, errors } = await open(width);
    try {
      const phone = width < 1024;
      const full = await page.evaluate(() => window.__condense.state());
      expect(full.condensed).toBe(false);
      const states: boolean[] = [];
      const step = async (top: number) => {
        await page.evaluate((top) => window.__condense.scroll(top), top);
        const now = await page.evaluate(() => window.__condense.state());
        states.push(now.condensed);
        return now;
      };
      // under 200 px nothing changes
      expect((await step(150)).condensed).toBe(false);
      const before = await page.evaluate(() => window.__condense.state());
      const condensed = await step(260);
      expect(condensed.condensed).toBe(true);
      // the column keeps its scroll
      expect(condensed.scrollTop).toBe(260);
      // in the first frame the content stands where it stood; at the end it stands higher by what the head gave up
      expect(await motion(page, "start")).toBeGreaterThan(0);
      const first = await page.evaluate(() => window.__condense.state());
      expect(Math.abs(first.probe - (before.probe - (260 - 150)))).toBeLessThanOrEqual(1);
      await motion(page, "end");
      await settled(page);
      const last = await page.evaluate(() => window.__condense.state());
      // one line of 36 px, 8 px above and below, and the hairline
      expect(last.head).toBe(53);
      expect(Math.abs(last.probe - (first.probe - (full.head - last.head)))).toBeLessThanOrEqual(1);
      expect(last.scrollTop).toBe(260);

      // the one line: sign 32 px (none on the phone, where the name leads), the name and the brief on it, the second deed folded into "…", the primary on a wide screen
      const line = await page.evaluate(() => {
        const top = document.querySelector<HTMLElement>(".k2-ohead-top")!;
        const seen = (selector: string) => {
          const element = top.querySelector<HTMLElement>(selector);
          return element ? element.getClientRects().length > 0 : false;
        };
        const centre = (element: Element) => {
          const box = element.getBoundingClientRect();
          return Math.round(box.top + box.height / 2);
        };
        const row = centre(top);
        return {
          sign: Math.round(top.querySelector(".k2-mk")!.getBoundingClientRect().width),
          brief: seen(".k2-ohead-brief"),
          kinds: seen(":scope > .k2-chip"),
          meta: seen(".k2-ohead-meta"),
          away: [...document.querySelectorAll(".k2-ohead-facts, .k2-ohead-note")].every((part) => part.getClientRects().length === 0),
          pdf: top.querySelector(".k2-btn:not([data-variant='primary'])[data-k2-folded]")?.textContent?.trim(),
          primary: seen(".k2-btn[data-variant='primary']"),
          more: seen(".k2-btn[aria-label='Weitere Aktionen']"),
          // what stands in the line is centred on it
          centred: [
            ...(innerWidth < 1024 ? [] : [".k2-mk"]),
            ".k2-record-title",
            ".k2-ohead-brief",
            ".k2-btn[aria-label='Weitere Aktionen']",
          ].every((selector) => Math.abs(centre(top.querySelector(selector)!) - row) <= 1),
          heading: document.querySelector("h1")?.textContent,
          // the name in the head's 18/24, and where it leads (the phone), at the head's own edge
          name: (() => {
            const title = top.querySelector<HTMLElement>(".k2-record-title")!;
            const font = getComputedStyle(title);
            const head = top.parentElement!;
            const edge = head.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(head).paddingLeft);
            return { font: `${font.fontSize}/${font.lineHeight}`, leads: Math.abs(title.getBoundingClientRect().left - edge) <= 1 };
          })(),
          hidden: top.querySelector(".k2-ohead-brief")?.getAttribute("aria-hidden"),
        };
      });
      expect(line).toEqual({
        // on the phone the name leads the line without its sign
        sign: phone ? 0 : 32,
        brief: true,
        kinds: !phone,
        meta: false,
        away: true,
        pdf: "PDF",
        primary: !phone,
        more: true,
        centred: true,
        heading: "RE-2612-00004",
        name: { font: "18px/24px", leads: phone },
        hidden: "true",
      });
      // the "…" holds every other deed, never the primary (the floating button on the phone)
      await page.locator(".k2-ohead-top .k2-btn[aria-label='Weitere Aktionen']:visible").click();
      const entries = (await page.getByRole("menuitem").allTextContents()).map((entry) => entry.trim());
      expect(entries).toContain("PDF");
      expect(entries).toEqual(expect.arrayContaining(["Mahnen", "Stornieren"]));
      expect(entries.some((entry) => entry.includes("Per E-Mail senden"))).toBe(false);
      await page.keyboard.press("Escape");
      expect((await measureV2Layout(page)).problems).toEqual([]);

      // between 120 and 200 px it stays as it is: one change down, one back
      expect((await step(150)).condensed).toBe(true);
      expect((await step(201)).condensed).toBe(true);
      const back = await step(100);
      expect(back.condensed).toBe(false);
      expect(back.scrollTop).toBe(100);
      await settled(page);
      expect((await step(0)).condensed).toBe(false);
      const changes = states.filter((state, index) => index > 0 && state !== states[index - 1]).length + (states[0] ? 1 : 0);
      expect(changes).toBe(2);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

for (const width of [1440, 390])
  test(`${width} px: a column that would not stay past 200 px with the head in one line keeps the full head`, async () => {
    // rows until the column's scroll ends between 200 px and 200 px more than the head gives up
    const { page, errors } = await open(width);
    try {
      const fit = await page.evaluate(() => {
        const column = window.__condense.column();
        const head = document.querySelector<HTMLElement>(".k2-ohead")!;
        head.setAttribute("data-k2-condense-measuring", "");
        const line = head.offsetHeight;
        head.removeAttribute("data-k2-condense-measuring");
        const gives = head.offsetHeight - line;
        const rows = [...column.querySelectorAll<HTMLElement>(".k2-row")];
        while (rows.length > 1 && column.scrollHeight - column.clientHeight > 200 + gives - 10) rows.pop()!.remove();
        return { end: column.scrollHeight - column.clientHeight, gives };
      });
      expect(fit.end).toBeGreaterThan(200);
      expect(fit.end).toBeLessThanOrEqual(200 + fit.gives);
      await page.evaluate((end) => window.__condense.scroll(end), fit.end);
      expect(await page.evaluate(() => window.__condense.state().condensed)).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

test("a scroll the page made, and a column that stands scrolled when the head comes, condense it at once without motion", async () => {
  const { page, errors } = await open(1440, { startAt: 300 });
  try {
    expect(await page.evaluate(() => window.__condense.state())).toMatchObject({ condensed: true, scrollTop: 300, head: 53 });
    await page.evaluate(() => window.__condense.scroll(0, false));
    expect(await page.evaluate(() => window.__condense.state().condensed)).toBe(false);
    expect(await motion(page, "end")).toBe(0);
    await page.evaluate(() => window.__condense.scroll(260, false));
    expect(await page.evaluate(() => window.__condense.state().condensed)).toBe(true);
    expect(await motion(page, "end")).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("where a person asks for less motion the head changes at once", async () => {
  const { page, errors } = await open(1440, { still: true });
  try {
    await page.evaluate(() => window.__condense.scroll(260));
    expect(await page.evaluate(() => window.__condense.state().condensed)).toBe(true);
    expect(await motion(page, "end")).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test(`the focus on a deed that goes into "…" moves to the "…"`, async () => {
  const { page, errors } = await open(1440);
  try {
    await page.getByRole("button", { name: "PDF" }).focus();
    await page.evaluate(() => window.__condense.scroll(260));
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Weitere Aktionen");
    expect(await page.evaluate(() => document.activeElement?.closest(".k2-ohead-top") !== null)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

for (const width of [1024, 390])
  test(`${width} px: in the line a long name is cut with "…" and keeps 6ch, while its brief and its deeds stay whole`, async () => {
    const { page, errors } = await open(width, {
      name: "Rechnung RE-2612-00004 an Kunsthandel Brunner für die Auktion im Dezember mit Nachlieferung",
    });
    try {
      await page.evaluate(() => window.__condense.scroll(260));
      await settled(page);
      const line = await page.evaluate(() => {
        const top = document.querySelector<HTMLElement>(".k2-ohead-top")!;
        const name = top.querySelector<HTMLElement>(".k2-record-title")!;
        const whole = (element: HTMLElement) => element.scrollWidth <= element.clientWidth + 0.5;
        const deeds = [...top.querySelectorAll<HTMLElement>(":scope > .k2-ohead-end > .k2-btn")].filter(
          (deed) => deed.getClientRects().length > 0,
        );
        const end = top.getBoundingClientRect().right;
        return {
          condensed: document.querySelector(".k2-ohead")!.hasAttribute("data-condensed"),
          cut: name.scrollWidth > name.clientWidth + 0.5,
          // 6ch of the name's own font
          least: (() => {
            const probe = document.createElement("span");
            probe.style.cssText = "display: inline-block; width: 6ch";
            name.append(probe);
            const six = probe.getBoundingClientRect().width;
            probe.remove();
            return name.getBoundingClientRect().width >= six - 0.5;
          })(),
          oneLine: Math.round(top.getBoundingClientRect().height) === 36,
          brief: whole(top.querySelector<HTMLElement>(".k2-ohead-brief")!),
          deeds: deeds.every((deed) => whole(deed) && deed.getBoundingClientRect().right <= end + 0.5),
        };
      });
      expect(line).toEqual({ condensed: true, cut: true, least: true, oneLine: true, brief: true, deeds: true });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

// The approved line on the phone (the mockup's case beleg-frisch-kompakt): "RE-2612-00004" stands whole beside its
// open amount and "…"; the room comes from the line's other parts, and cutting the name stays the last resort.
for (const width of [1440, 390])
  test(`${width} px: in the real fonts the line holds the whole name of the mockup's record beside its brief and "…"`, async () => {
    const { page, errors } = await open(width, { fonts: true });
    try {
      await page.evaluate(() => window.__condense.scroll(260));
      await settled(page);
      const line = await page.evaluate(() => {
        const top = document.querySelector<HTMLElement>(".k2-ohead-top")!;
        const name = top.querySelector<HTMLElement>(".k2-record-title")!;
        const brief = top.querySelector<HTMLElement>(".k2-ohead-brief")!;
        return {
          condensed: document.querySelector(".k2-ohead")!.hasAttribute("data-condensed"),
          fonts: [...document.fonts].some((face) => face.family.includes("Onest") && face.status === "loaded"),
          name: name.textContent,
          whole: name.scrollWidth <= name.clientWidth,
          brief: brief.scrollWidth <= brief.clientWidth,
          oneLine: Math.round(top.getBoundingClientRect().height) === 36,
        };
      });
      expect(line).toEqual({ condensed: true, fonts: true, name: "RE-2612-00004", whole: true, brief: true, oneLine: true });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
