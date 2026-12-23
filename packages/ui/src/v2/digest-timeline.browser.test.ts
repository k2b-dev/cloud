import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type axeCore from "axe-core";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-digest-timeline.client";
import { measureV2Layout } from "./testing";

declare global {
  interface Window {
    axe?: typeof axeCore;
  }
}

const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", import.meta.dir), "utf8");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-digest-timeline.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (
  width: number,
  dark: boolean,
  run: (page: Page) => Promise<void>,
  virtual: boolean | "expand" | "nested" | "days" = false,
) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${dark ? ' data-theme="dark"' : ""}><div id="root"></div></body></html>`,
    );
    if (virtual)
      await page.evaluate((mode) => {
        window.virtualDigest = mode;
      }, virtual);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const timeline = (page: Page) =>
  page.evaluate(() => {
    const [joined, plain] = [...document.querySelectorAll<HTMLElement>('[data-k2-part="Digest"]')];
    const read = (digest: HTMLElement) =>
      [...digest.querySelectorAll<HTMLElement>(":scope > .k2-event")].map((row) => {
        const sign = row.querySelector<HTMLElement>(".k2-row-lead")!.getBoundingClientRect();
        const face = row.querySelector<HTMLElement>(".k2-row-lead > *")!.getBoundingClientRect();
        const title = row.querySelector<HTMLElement>(".k2-row-l1")!;
        const text = title.getBoundingClientRect();
        const meta = row.querySelector<HTMLElement>(".k2-event-time")!;
        const style = getComputedStyle(meta);
        const line = getComputedStyle(row, "::before");
        const box = row.getBoundingClientRect();
        return {
          height: box.height,
          edge: sign.left - digest.getBoundingClientRect().left,
          right: digest.getBoundingClientRect().right - text.right,
          gap: text.left - sign.right,
          mark: [face.width, face.height],
          centre: sign.left + sign.width / 2,
          top: sign.top + sign.height / 2,
          line:
            line.content !== "none" && line.display !== "none"
              ? {
                  width: line.width,
                  centre: box.left + Number.parseFloat(line.left) + Number.parseFloat(line.width) / 2,
                  top: box.top + Number.parseFloat(line.top),
                  bottom: box.bottom - Number.parseFloat(line.bottom),
                }
              : null,
          offset: meta.getBoundingClientRect().top - text.bottom,
          // the end of the time, or of an action after it, from the list's own end
          end: digest.getBoundingClientRect().right - row.querySelector(".k2-row-l2")!.getBoundingClientRect().right,
          cue: row.querySelector(".k2-event-cue")?.textContent,
          arrow: row.querySelectorAll(".k2-event-cue > .k2-icon").length,
          type: [style.fontSize, style.lineHeight],
          meta: meta.textContent,
          sentence: title.textContent,
        };
      });
    return { joined: read(joined!), plain: read(plain!) };
  });

for (const width of [260, 300, 320, 390, 480, 1024, 1440])
  for (const dark of [false, true])
    test(`at ${width}${dark ? " in dark" : ""} the timeline joins faces and symbols, two lines in a narrow list and one line in a wide one`, async () => {
      await withPage(width, dark, async (page) => {
        const { joined, plain } = await timeline(page);
        const wide = width >= 1024;
        // every entry that opens says so, with or without a number before the arrow
        expect(joined.map((entry) => [entry.cue, entry.arrow])).toEqual([
          [undefined, 0],
          ["", 1],
          ["4", 1],
        ]);
        expect(joined.map((entry) => entry.meta)).toEqual([
          "Kim Beispiel · vor 8 Min. · Messe 2026",
          "Automatisch · vor 25 Min.",
          "Lee Beispiel · Gestern, 16:20 · Ideen",
        ]);
        expect(joined[0]!.sentence).toBe("Standplan v3 geändert");
        expect(joined.map((entry) => entry.mark)).toEqual([
          [17, 17],
          [15, 16],
          [17, 17],
        ]);
        expect(joined[1]!.height).toBe(wide ? 42 : 52);
        for (const [index, entry] of joined.entries()) {
          // the marker starts on the text edge of its place, as the head over it does
          const edge = wide ? 20 : 16;
          expect([entry.edge, entry.gap, entry.end]).toEqual([edge, 9, edge]);
          expect(entry.type).toEqual(["12px", wide ? "20px" : "16px"]);
          // on one line the time stands on the sentence's own line
          if (wide) expect(entry.offset).toBe(-20);
          else {
            expect(entry.right).toBe(edge);
            expect(entry.offset).toBeGreaterThanOrEqual(1);
          }
          const next = joined[index + 1];
          if (!next) {
            expect(entry.line).toBeNull();
            continue;
          }
          expect(entry.line?.width).toBe("1px");
          expect(entry.line!.centre).toBe(entry.centre);
          expect(entry.line!.top).toBe(entry.top);
          expect(entry.line!.bottom).toBe(next.top);
        }
        for (const entry of plain) {
          expect(entry.mark).toEqual([24, 24]);
          expect(entry.line).toBeNull();
        }
        expect((await measureV2Layout(page)).problems).toEqual([]);
      });
    });

const accessible = async (page: Page) => {
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => {
    const result = await window.axe!.run('[role="list"]', {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] },
    });
    return result.violations.map((rule) => [rule.id, rule.nodes.map((node) => node.target)]);
  });
  expect(violations).toEqual([]);
};

for (const width of [390, 1200])
  test(`at ${width} the days of a history stand quiet over their entries, without a line, and the tabs on the search's line`, async () => {
    await withPage(
      width,
      false,
      async (page) => {
        const days = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('[data-k2-part="Digest"]')].map((digest) => {
            const head = digest.querySelector<HTMLElement>(":scope > .k2-list-group")!;
            const style = getComputedStyle(head);
            const colours = [...digest.querySelectorAll<HTMLElement>(".k2-row-lead > .k2-icon")].map(
              (icon) => getComputedStyle(icon).color,
            );
            return {
              name: digest.getAttribute("aria-label"),
              words: head.textContent,
              line: style.borderTopWidth,
              air: style.paddingTop,
              muted: style.color === getComputedStyle(digest.querySelector(".k2-event-time")!).color,
              // only the newest entry of the day carries the app's colour
              newest: colours.map((colour) => colour !== colours[2]),
            };
          }),
        );
        expect(days).toEqual([
          { name: "Heute", words: "Heute", line: "0px", air: "24px", muted: true, newest: [true, false, false] },
          { name: "Gestern", words: "Gestern", line: "0px", air: "16px", muted: true, newest: [true, false, false] },
        ]);
        const middle = async (locator: ReturnType<Page["getByRole"]>) => {
          const box = (await locator.boundingBox())!;
          return box.y + box.height / 2;
        };
        const words = await page.getByRole("link", { name: "Alle", exact: true }).evaluate((tab) => {
          const range = document.createRange();
          range.selectNodeContents(tab);
          const box = range.getBoundingClientRect();
          return box.top + box.height / 2;
        });
        expect(Math.abs(words - (await middle(page.getByRole("searchbox", { name: "Suchen" }))))).toBeLessThanOrEqual(1);
        await accessible(page);
        expect((await measureV2Layout(page)).problems).toEqual([]);
      },
      "days",
    );
  }, 30000);

test("an entry is one line from 700 px of its own width, and with a chip its narrow second line has 4 px more air", async () => {
  await withPage(1200, false, async (page) => {
    const list = page.getByRole("list", { name: "Aktivität", exact: true });
    const heights = async (width: number) => {
      await list.evaluate((element, to) => {
        element.style.width = `${to}px`;
      }, width);
      return list.locator(".k2-event > .k2-row").evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
    };
    // the last one has a tag and a button
    expect(await heights(699)).toEqual([52, 52, 62]);
    expect(await heights(700)).toEqual([42, 42, 42]);
  });
}, 30000);

for (const width of [320, 1440]) {
  test(`at ${width} only the object takes the hover, and the link, disclosure and end action stay independent`, async () => {
    await withPage(width, width === 320, async (page) => {
      const feed = page.getByRole("list", { name: "Aktivität", exact: true });
      const row = feed.locator(".k2-event").filter({ hasText: "Agenda" });
      const toggle = row.getByRole("button", { name: "Agenda angelegt" });
      const style = () =>
        row.evaluate((el) => {
          const words = getComputedStyle(el.querySelector("strong")!);
          return {
            background: getComputedStyle(el.querySelector(".k2-row")!).backgroundColor,
            title: words.textDecorationLine,
            color: words.color,
            verb: getComputedStyle(el.querySelector(".k2-row-l1")!).textDecorationLine,
          };
        });
      await toggle.waitFor();
      const before = await style();
      const marker = { x: 20, y: 17 };
      await hoverInPlace(row, marker);
      await settled(page);
      const after = await style();
      expect(after).toEqual({ ...before, title: "underline", color: after.color, verb: "none" });
      expect(after.color).not.toBe(before.color);
      await row.click({ position: marker });
      const log = row.getByRole("button", { name: "Protokoll" });
      await log.waitFor();
      const { joined } = await timeline(page);
      expect(joined[1]!.line!.bottom).toBe(joined[2]!.top);
      expect(
        await row.evaluate(
          (el) =>
            el.querySelector(".k2-event-detail")!.getBoundingClientRect().left +
            Number.parseFloat(getComputedStyle(el.querySelector(".k2-event-detail")!).paddingLeft) -
            el.querySelector(".k2-row-l1")!.getBoundingClientRect().left,
        ),
      ).toBe(0);
      await hoverInPlace(log);
      await settled(page);
      expect(await style()).toEqual(before);
      await log.press("Escape");
      await log.waitFor({ state: "detached" });
      expect(await toggle.evaluate((el) => document.activeElement === el)).toBe(true);
      expect((await style()).title).toBe("underline");
      expect(await toggle.evaluate((el) => document.getElementById(el.getAttribute("aria-describedby")!)?.textContent)).toBe(
        "Automatisch · vor 25 Min.",
      );
      const link = feed.getByRole("link", { name: "Standplan v3 geändert" });
      await link.focus();
      await settled(page);
      expect(await link.locator(".k2-strong").evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("underline");
      expect(await feed.locator("time").getAttribute("datetime")).toBe("2026-03-02T09:52:00Z");
      const combined = feed.locator(".k2-event").filter({ hasText: "Ideenrunde" });
      const details = combined.getByRole("button", { name: "Ideenrunde verschoben" });
      await combined.click({ position: marker });
      expect(await details.getAttribute("aria-expanded")).toBe("true");
      await settled(page);
      expect((await measureV2Layout(page)).problems).toEqual([]);
      expect((await combined.locator(".k2-event-detail").boundingBox())?.height).toBe(34);
      await combined.getByRole("button", { name: "Kopieren" }).click();
      await combined.getByRole("link", { name: "Ideenrunde verschoben" }).click();
      expect(page.url()).toContain("#ideen");
      expect(await details.getAttribute("aria-expanded")).toBe("true");
      await details.press("Escape");
      expect(await details.getAttribute("aria-expanded")).toBe("false");
      await accessible(page);
    });
  }, 30000);

  test(`at ${width} an open entry of a virtual timeline holds entries that wrap, and a long name never cuts the time`, async () => {
    await withPage(
      width,
      false,
      async (page) => {
        const feed = page.getByRole("list", { name: "Läufe" });
        await feed.getByText("Kurz.pdf").waitFor();
        const seen = await feed.evaluate((list) => {
          const box = (node: Element) => node.getBoundingClientRect();
          const inner = [...list.querySelectorAll(".k2-event-detail .k2-event")];
          const colour = (node: Element | undefined) => node && getComputedStyle(node.querySelector(".k2-row-lead > .k2-icon")!).color;
          const [run, last] = [...list.querySelectorAll(".k2-virtual-item > .k2-event")];
          return {
            over: inner.map((event) => {
              const row = event.querySelector(".k2-row")!;
              return Math.max(...[...row.querySelectorAll(".k2-row-l1, .k2-row-l2")].map((part) => box(part).bottom)) - box(row).bottom;
            }),
            wraps: box(inner[0]!.querySelector(".k2-row-l1")!).height,
            next: box(last!).top - box(run!).bottom,
            times: [run!, last!].map((event) => {
              const [time, line] = [box(event.querySelector("time")!), box(event.querySelector(".k2-event-time")!)];
              return time.width > 0 && time.right <= line.right + 0.5 && line.right <= box(event).right;
            }),
            colours: [colour(run!) === colour(last!), colour(last!) === colour(inner[0]!), colour(inner[0]!) === colour(inner[1]!)],
          };
        });
        for (const over of seen.over) expect(over).toBeLessThanOrEqual(0);
        expect(seen.wraps).toBeGreaterThan(20);
        expect(seen.next).toBe(0);
        expect(seen.times).toEqual([true, true]);
        // only the newest entry of the list itself has the app's colour
        expect(seen.colours).toEqual([false, true, true]);
      },
      "nested",
    );
  }, 30000);

  test(`at ${width} virtual timeline details resize only their own row and survive scrolling`, async () => {
    await withPage(
      width,
      false,
      async (page) => {
        const feed = page.getByRole("list", { name: "Ereignisse" });
        const second = feed.locator('[data-virtual-key="2"]');
        const toggle = second.getByRole("button", { name: /^Vorgang 2 / });
        const measure = () =>
          feed.evaluate((list) => {
            const bounds = (key: number) => list.querySelector(`[data-virtual-key="${key}"]`)!.getBoundingClientRect();
            const item = bounds(2);
            return { total: list.scrollHeight, height: item.height, next: bounds(3).height, gap: bounds(3).top - item.bottom };
          });
        const closed = await measure();
        await toggle.press("Enter");
        const detail = second.getByRole("button", { name: "Protokoll" });
        await detail.waitFor();
        await settled(page);
        const expanded = await measure();
        expect(expanded.height).toBeGreaterThan(closed.height);
        expect(expanded.next).toBe(closed.next);
        expect(expanded.gap).toBe(0);
        expect(expanded.total - closed.total).toBe(expanded.height - closed.height);
        await feed.getByRole("link", { name: /^Vorgang 1 / }).focus();
        await feed.evaluate((list) => {
          const scroll = list.closest(".k2-scroll")!;
          scroll.scrollTop = scroll.scrollHeight;
        });
        await feed.getByRole("link", { name: /^Vorgang 200 / }).waitFor();
        await settled(page);
        expect(await second.count()).toBe(0);
        expect(await feed.evaluate((list) => list.scrollHeight)).toBe(expanded.total);
        await feed.evaluate((list) => {
          list.closest(".k2-scroll")!.scrollTop = 0;
        });
        await detail.waitFor();
        await settled(page);
        expect(await measure()).toEqual(expanded);
        await detail.press("Escape");
        await settled(page);
        expect(await toggle.evaluate((button) => button === document.activeElement)).toBe(true);
        expect(await measure()).toEqual(closed);
      },
      "expand",
    );
  }, 30000);

  test(`at ${width} virtual timeline rows keep the rail, actions and equal slots across the window`, async () => {
    await withPage(
      width,
      width === 320,
      async (page) => {
        const feed = page.getByRole("list", { name: "Ereignisse" });
        await feed.getByRole("link", { name: /^Vorgang 1 / }).waitFor();
        const windowState = () =>
          feed.evaluate((list) => {
            const wide = innerWidth >= 1024;
            const edge = wide ? 20 : 16;
            const rows = [...list.querySelectorAll<HTMLElement>(".k2-virtual-item")];
            const slots = rows.map((item) => {
              const row = item.querySelector(".k2-event")!;
              const marker = row.querySelector(".k2-row-lead")!.getBoundingClientRect();
              const text = row.querySelector(".k2-row-l1")!.getBoundingClientRect();
              const meta = row.querySelector(".k2-event-time")!.getBoundingClientRect();
              const box = item.getBoundingClientRect();
              const rail = getComputedStyle(row, "::before");
              return (
                item.getAttribute("role") === "listitem" &&
                !row.hasAttribute("role") &&
                box.height === row.getBoundingClientRect().height &&
                meta.bottom <= box.bottom &&
                marker.width === 17 &&
                marker.left === box.left + edge &&
                text.left === marker.right + 9 &&
                text.height === 20 &&
                box.height === (wide ? 42 : 53) &&
                (wide ? meta.top === text.top && meta.height === 20 : meta.top === text.bottom + 1 && meta.height === 16) &&
                (item.hasAttribute("data-last") ? rail.content === "none" : rail.width === "1px" && rail.left === `${edge + 8}px`) &&
                row.scrollWidth <= row.clientWidth
              );
            });
            return { visible: rows.length, valid: slots.every(Boolean) };
          });
        const first = await windowState();
        expect(first.visible).toBeGreaterThan(1);
        expect(first.visible).toBeLessThan(200);
        expect(first.valid).toBe(true);
        await feed.evaluate((list) => {
          const scroll = list.closest(".k2-scroll")!;
          scroll.scrollTop = scroll.scrollHeight;
        });
        const last = feed.getByRole("link", { name: /^Vorgang 200 / });
        await last.waitFor();
        await settled(page);
        expect((await windowState()).valid).toBe(true);
        await last.press("Enter");
        expect(page.url()).toContain("#vorgang-200");
        await accessible(page);
      },
      true,
    );
  }, 30000);
}

for (const width of [390, 1440]) {
  test(`at ${width} replacing activity entries restores the same action without closing the details`, async () => {
    await withPage(width, false, async (page) => {
      const feed = page.getByRole("list", { name: "Verlauf", exact: true });
      const toggle = feed.getByRole("button", { name: /Bilder in/ });
      await toggle.press("Enter");
      for (const action of [
        feed.getByRole("link", { name: "Motive" }),
        feed.getByRole("button", { name: "Herunterladen" }),
        feed.getByRole("button", { name: "Infos" }),
      ]) {
        await action.focus();
        await page.evaluate(() => window.refreshDigest());
        await settled(page);
        expect(await action.evaluate((el) => document.activeElement === el)).toBe(true);
        expect(await toggle.getAttribute("aria-expanded")).toBe("true");
      }
    });
  }, 30000);

  test(`at ${width} an event owns its hover and preserves its disclosure through refresh`, async () => {
    await withPage(width, width === 390, async (page) => {
      const feed = page.getByRole("list", { name: "Verlauf", exact: true });
      const row = feed.locator(".k2-event").filter({ hasText: "Bilder in" });
      const plain = feed.locator(".k2-event").filter({ hasText: "Projektmappe" });
      const toggle = row.getByRole("button", { name: /Bilder in/ });
      const shade = () => feed.locator(".k2-row").evaluateAll((rows) => rows.map((el) => getComputedStyle(el).backgroundColor));
      expect(await plain.locator("a,button,[tabindex]").count()).toBe(0);
      const before = await shade();
      // Hit-test the marker through the disclosure button's stretched target.
      const marker = await row.evaluate((el) => {
        const mark = el.querySelector(".k2-row-lead")!.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return { x: mark.x - box.x + mark.width / 2, y: mark.y - box.y + mark.height / 2 };
      });
      await hoverInPlace(row, marker);
      await settled(page);
      const during = await shade();
      expect(during[0]).not.toBe(before[0]);
      expect(during.slice(1)).toEqual(before.slice(1));
      await hoverInPlace(plain);
      await settled(page);
      expect((await shade())[0]).toBe(before[0]);
      const stacked = await row.evaluate((el) => {
        const rect = (selector: string) => el.querySelector(selector)!.getBoundingClientRect();
        return rect(".k2-event-time").top >= rect(".k2-row-l1").bottom;
      });
      expect(stacked).toBe(width === 390);
      await row.click({ position: marker });
      expect(await toggle.getAttribute("aria-expanded")).toBe("true");
      await row.getByRole("button", { name: "Herunterladen" }).click();
      await row.getByRole("link").click();
      expect(page.url()).toContain("#motive");
      expect(await toggle.getAttribute("aria-expanded")).toBe("true");
      await toggle.focus();
      await page.keyboard.press("Space");
      expect(await toggle.getAttribute("aria-expanded")).toBe("false");
      await page.keyboard.press("Enter");
      await settled(page);
      expect(await toggle.evaluate((el) => getComputedStyle(el, "::after").boxShadow)).not.toBe("none");
      await page.evaluate(() => window.refreshDigest());
      expect(await toggle.evaluate((el) => document.activeElement === el)).toBe(true);
      expect(await toggle.getAttribute("aria-expanded")).toBe("true");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }, 30000);
}

test("a refreshed activity never focuses an ambiguous or changed action and respects a new focus", async () => {
  await withPage(1440, false, async (page) => {
    const feed = page.getByRole("list", { name: "Verlauf", exact: true });
    const toggle = feed.getByRole("button", { name: /Bilder in/ });
    const download = feed.getByRole("button", { name: "Herunterladen" });
    await toggle.press("Enter");
    await feed.getByRole("link", { name: "Motive" }).focus();
    await page.evaluate(() => window.refreshDigest("changedLink"));
    await settled(page);
    expect(await toggle.evaluate((el) => document.activeElement === el)).toBe(true);
    await download.focus();
    await page.evaluate(() => window.refreshDigest("duplicates"));
    await settled(page);
    expect(await toggle.evaluate((el) => document.activeElement === el)).toBe(true);
    await download.first().focus();
    await page.evaluate(() => window.refreshDigest());
    await settled(page);
    expect(await toggle.evaluate((el) => document.activeElement === el)).toBe(true);
    await download.focus();
    const other = feed.getByRole("button", { name: "Zeit geändert" });
    await other.evaluate((button) => {
      window.refreshDigest();
      button.focus();
    });
    await settled(page);
    expect(await other.evaluate((el) => document.activeElement === el)).toBe(true);
    await download.focus();
    await page.evaluate(() => window.refreshDigest("noDetails"));
    await settled(page);
    const row = feed.locator(".k2-row").filter({ hasText: "Bilder in" });
    expect(await row.evaluate((el) => document.activeElement === el)).toBe(true);
    await other.focus();
    expect(await row.getAttribute("tabindex")).toBeNull();
  });
}, 30000);
