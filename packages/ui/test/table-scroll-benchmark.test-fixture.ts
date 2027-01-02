// Compares what a frame of a long scrolling table costs (#7612). Explicit entry point for a machine without other work:
//   TABLE_SCROLL_REFERENCE=<folder> bun test ./packages/ui/test/table-scroll-benchmark.test-fixture.ts
// The folder is a checkout of the release to compare with, installed and built (`bun run --cwd packages/ui build`), as this
// one must be. On a busy machine the clock tells more about the machine than about the table. TABLE_SCROLL_CPU names
// the `cpu.stat` of a cgroup that holds the browser and nothing else, and the processor time of a frame is judged instead.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { copyFileSync, readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs } from "./browser";
import { type BuiltTable, buildTable, withTable } from "./table-scroll.browser-harness";
import type { TableScene } from "./v2-table-scroll.client";
import { change, compare, measuredPairs, type Pair, type Side, sidesOf } from "./virtual-list-comparison";

const allowed = 1.05;
const frames = 300;
/** The "…" shows only under the pointer, on the focus and while its menu is open, as it did before it stood in each row. */
const underPointer =
  "@media (hover: hover) and (pointer: fine) { .k2-ui .k2-table tr:not(:hover, :focus-within, [data-menu-open]) > td[data-row-menu] > button { opacity: 0 } }";

type Shown = { kind: TableScene["kind"]; style?: string; release?: true };
const comparisons: { name: string; current: Shown; reference: Shown }[] = [
  { name: "'…' in each row and only under the pointer", current: { kind: "menu" }, reference: { kind: "menu", style: underPointer } },
  { name: "two actions and text in the same place", current: { kind: "actions" }, reference: { kind: "text" } },
  { name: "a plain table and the release", current: { kind: "plain" }, reference: { kind: "plain", release: true } },
  { name: "groups with chosen rows and the release", current: { kind: "groups" }, reference: { kind: "groups", release: true } },
];

const cpuFile = process.env.TABLE_SCROLL_CPU;
const cpuMs = () => (cpuFile ? Number(/usage_usec (\d+)/.exec(readFileSync(cpuFile, "utf8"))?.[1]) / 1000 : Number.NaN);

/** Scrolls from the first row to the last in as many steps and takes the time of each frame, from its scroll event until it is drawn. */
const scrollToEnd = (page: Page) =>
  page.evaluate(async (frames) => {
    const view = [...document.querySelectorAll(".k2-table-scroll, .k2-pane > .k2-scroll")].find(
      (box) => box.scrollHeight > box.clientHeight + 100 && /auto|scroll/.test(getComputedStyle(box).overflowY),
    );
    if (!view) throw new Error("No box of the table scrolls.");
    const channel = new MessageChannel();
    let drawn = () => {};
    channel.port1.onmessage = () => drawn();
    const end = view.scrollHeight - view.clientHeight;
    const times: number[] = [];
    for (let frame = 1; frame <= frames; frame++)
      await new Promise<void>((done) => {
        // a frame begins with the scroll event, in which the table makes the rows that come into view
        let start = 0;
        window.addEventListener("scroll", () => (start = performance.now()), { capture: true, once: true });
        view.scrollTop = (end * frame) / frames;
        requestAnimationFrame(() => {
          if (!start) throw new Error("The frame came without a scroll event.");
          // a message posted in a frame comes after the browser has drawn it
          drawn = () => {
            times.push(performance.now() - start);
            done();
          };
          channel.port2.postMessage(0);
        });
      });
    return {
      times,
      last: [...document.querySelectorAll("tbody tr")].some(
        (row) => row.textContent?.includes(" 4999") || row.textContent?.includes(" 399"),
      ),
    };
  }, frames);

let browser: Browser;
let tables: Record<"own" | "release", BuiltTable>;
const lines: string[] = [];
beforeAll(async () => {
  const release = process.env.TABLE_SCROLL_REFERENCE;
  if (!release) throw new Error("TABLE_SCROLL_REFERENCE names no folder with the release.");
  // the release draws the same table as this checkout
  const client = "packages/ui/test/v2-table-scroll.client.tsx";
  const own = resolve(import.meta.dir, "../../..");
  copyFileSync(resolve(own, client), resolve(release, client));
  tables = { own: await buildTable(own), release: await buildTable(resolve(release)) };
  browser = await launchBrowser();
  lines.push(`${browserName} on ${cpus()[0]?.model.trim()}, ${cpus().length} threads, load ${loadavg()[0]?.toFixed(1)} before`);
}, 4 * launchHookMs);
afterAll(async () => {
  await browser?.close();
  console.info([...lines, `load ${loadavg()[0]?.toFixed(1)} after`].join("\n"));
});

const mean = (times: readonly number[]) => times.reduce((sum, time) => sum + time, 0) / times.length;
const median = (times: readonly number[]) => times.toSorted((a, b) => a - b)[Math.floor(times.length / 2)]!;

for (const { name, ...sides } of comparisons)
  for (const rows of [400, 5000])
    test(
      `${name}, ${rows} rows: a frame costs at most 5 % more`,
      async () => {
        const pairs: Record<"frame" | "cpu", Pair[]> = { frame: [], cpu: [] };
        for (let pair = 0; pair < measuredPairs; pair++) {
          const [frame, cpu]: [Pair, Pair] = [{}, {}];
          for (const side of sidesOf(pair, 0)) {
            const { kind, style, release } = sides[side];
            await withTable(
              browser,
              tables[release ? "release" : "own"],
              { kind, rows },
              async (page) => {
                const before = cpuMs();
                const { times, last } = await scrollToEnd(page);
                expect(last).toBe(true);
                frame[side] = mean(times);
                cpu[side] = (cpuMs() - before) / times.length;
              },
              style,
            );
          }
          pairs.frame.push(frame);
          pairs.cpu.push(cpu);
        }
        for (const ruler of cpuFile ? (["frame", "cpu"] as const) : (["frame"] as const)) {
          const { ratios, median: middle } = compare(pairs[ruler], allowed);
          const ms = (side: Side) => median(pairs[ruler].map((pair) => pair[side]!)).toFixed(2);
          lines.push(
            `${name}, ${rows} rows, ${ruler}: ${ms("current")} and ${ms("reference")} ms, ${change(middle)} (${change(Math.min(...ratios))} to ${change(Math.max(...ratios))})`,
          );
          console.info(lines.at(-1));
        }
        expect(compare(pairs[cpuFile ? "cpu" : "frame"], allowed)).toMatchObject({ passed: true });
      },
      20 * 60_000,
    );
