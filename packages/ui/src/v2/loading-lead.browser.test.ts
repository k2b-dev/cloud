import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { Digest, List, Loading, Row, VirtualList } = await import("./index");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  test(`${width}: the first and next page of a timeline reserve the same marker, words and time as a virtual event`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width === 390 });
    try {
      const lead = "timeline";
      const markup = renderToString(() => [
        createComponent(VirtualList<string>, {
          items: ["Plan"],
          rowKey: (name) => name,
          label: "Activity",
          lines: 2,
          loadingShape: { lead },
          paging: { hasMore: () => true, loadingMore: () => true, error: () => null, loadMore: async () => {} },
          children: (name) =>
            createComponent(Digest.Event, {
              entry: { person: { name: "Alex Turner" }, actor: "Alex Turner", text: name, time: "09:52" },
              virtual: true,
              timeline: true,
            }),
        }),
        createComponent(Loading, { rows: 2, lines: 2, lead }),
        createComponent(Loading, { groups: [1, { rows: 2, head: "section" }], lines: 2, lead }),
      ]);
      await page.setContent(
        `<!doctype html><html lang="en"><style>${css}</style><body class="k2-ui"><div class="k2-scroll">${markup}</div></body></html>`,
      );
      await settled(page);
      const [event, ...loading] = await page.locator(".k2-event").evaluateAll((events) => {
        const wide = innerWidth >= 1024;
        return events.map((event) => {
          const row = event.querySelector(".k2-row")!;
          const box = row.getBoundingClientRect();
          const list = row.closest(".k2-list")!.getBoundingClientRect();
          const rect = (selector: string) => {
            const node = row.querySelector(selector)!;
            const target = node.querySelector(".k2-skel") ?? node;
            const r = target.getBoundingClientRect();
            return [r.left - list.left, r.top - box.top, r.height, r.width];
          };
          const bars = [...row.querySelectorAll(".k2-skel")];
          return {
            geometry: {
              height: box.height,
              marker: rect(".k2-row-lead > .k2-av"),
              title: rect(".k2-row-l1").slice(0, 3),
              // a wide entry holds its time at the end of the line, so the end of the bar counts there
              meta: ((meta) => (wide ? [meta[0]! + meta[3]!, meta[1], meta[2]] : meta.slice(0, 3)))(rect(".k2-row-l2")),
            },
            connected: getComputedStyle(event, "::before").content !== "none",
            hidden: event.getAttribute("aria-hidden") === "true" && !event.querySelector("a, button, [tabindex]"),
            bars: bars.length === 3 && bars.every((bar) => bar.getBoundingClientRect().width > 0),
          };
        });
      });
      if (!event) throw new Error("Missing reference event");
      const { geometry } = event;
      expect(geometry.height).toBe(width === 390 ? 53 : 42);
      // the marker stands on the text edge of the pane, the words 9 px after it
      const edge = width === 390 ? 16 : 20;
      expect(geometry.marker).toEqual([edge, width === 390 ? 8.5 : 12.5, 17, 17]);
      expect(geometry.title[0]).toBe(edge + 26);
      // Three at the tail, two on a first page, then two groups of one and two. The rail stops at each boundary.
      const rails = [true, true, false, true, false, false, true, false];
      expect(loading).toEqual(rails.map((connected) => ({ geometry, connected, hidden: true, bars: true })));
      expect(await page.locator(".k2-loading").getByRole("status").allTextContents()).toEqual(Array(3).fill("Loading..."));
    } finally {
      await page.close();
    }
  });

for (const width of [1440, 390])
  for (const lines of [1, 2, 3] as const)
    for (const lead of [undefined, "mark", "avatar"] as const)
      test(`${width}, ${lines} lines, ${lead ?? "no lead"}: loading reserves the loaded row geometry`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        try {
          const names =
            lines === 1
              ? (["Workshop"] as const)
              : lines === 2
                ? (["Workshop", "Ready for review"] as const)
                : (["Workshop", "Ready for review", "Two open tasks"] as const);
          const markup = renderToString(() => [
            createComponent(Loading, { rows: 1, lines, lead }),
            createComponent(List, {
              label: "Loaded",
              get children() {
                return createComponent(Row, {
                  lines: names,
                  mark: lead === "mark" ? { icon: "folder", color: "#0f766e" } : undefined,
                  avatar: lead === "avatar" ? { name: "Alex Turner" } : undefined,
                });
              },
            }),
          ]);
          await page.route("http://k2-loading.test/**", async (route) => {
            const path = new URL(route.request().url()).pathname;
            if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
            return route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><style>${css}</style></head><body class="k2-ui">${markup}</body></html>`,
            });
          });
          await page.goto("http://k2-loading.test/");
          await page.evaluate(async () => {
            await document.fonts.ready;
          });
          await settled(page);
          const geometry = await page.locator(".k2-row").evaluateAll((rows) =>
            rows.map((row) => {
              const box = row.getBoundingClientRect();
              const lead = row.querySelector(".k2-row-lead > :is(.k2-mk, .k2-av)")?.getBoundingClientRect();
              return {
                height: box.height,
                lead: lead ? [lead.x - box.x, lead.y - box.y, lead.width, lead.height] : null,
                text: [".k2-row-l1", ".k2-row-l2", ".k2-row-l3"].flatMap((selector) => {
                  const line = row.querySelector(selector)?.getBoundingClientRect();
                  return line ? [[line.x - box.x, line.y - box.y, line.height]] : [];
                }),
              };
            }),
          );
          expect(geometry).toHaveLength(2);
          expect(geometry[0]).toEqual(geometry[1]);
          expect(await page.getByRole("status").textContent()).toBeTruthy();
          expect(await page.locator(".k2-loading > .k2-row").getAttribute("aria-hidden")).toBe("true");
        } finally {
          await page.close();
        }
      });
