/**
 * Measures where a page swap spends its time: click to response, body, parse, module loading, disposal, commit,
 * and the next frame. Usage: `bun packages/ssr/test/engine/nav-speed.bench.ts [--delay ms] [--hold ms] [--runs n] [--prefetch]`.
 * `--hold` keeps the mouse button down that long before the click, as a person does (about 100 ms).
 * TEST_BROWSER=webkit measures WebKit. Prints one JSON line per scenario.
 */
import { rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { toJSON } from "seroval";
import { browserName, launchBrowser } from "../../../ui/test/browser";
import { buildIslands } from "../../src/build";
import { islandIdFromFile } from "../../src/island-id";
import { makeTempRoot } from "../temp-root";

const { values } = parseArgs({
  options: {
    delay: { type: "string", default: "0" },
    hold: { type: "string", default: "0" },
    runs: { type: "string", default: "20" },
    prefetch: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});
if (values.help) {
  console.log("bun nav-speed.bench.ts [--delay ms] [--hold ms] [--runs n] [--prefetch]");
  process.exit(0);
}
const delay = Number(values.delay);
const hold = Number(values.hold);
const runs = Number(values.runs);

const root = makeTempRoot(".ssr-nav-speed-");
const navPath = JSON.stringify(resolve(import.meta.dir, "../../src/nav.ts"));
writeFileSync(
  join(root, "Rail.island.tsx"),
  `import { onMount, onCleanup } from "solid-js";
  import { installPageSwap } from ${navPath};
  export default function Rail(props) {
    onMount(() => { onCleanup(installPageSwap(${values.prefetch ? '{ generationCookie: "sg", prefetch: true }' : "{}"})); document.documentElement.dataset.ready = "yes"; });
    return <nav>{props.links.map((href) => <a href={href}>{href}</a>)}</nav>;
  }`,
);
writeFileSync(
  join(root, "List.island.tsx"),
  `import { createSignal, For } from "solid-js";
  export default function List(props) {
    const [selected, setSelected] = createSignal("");
    return <ul><For each={props.rows}>{(row) => <li classList={{ on: selected() === row.id }} onClick={() => setSelected(row.id)}>
      <b>{row.title}</b><span>{row.subtitle}</span><time>{row.date}</time></li>}</For></ul>;
  }`,
);
writeFileSync(
  join(root, "Action.island.tsx"),
  `import { createSignal } from "solid-js";
  export default function Action(props) {
    const [count, setCount] = createSignal(0);
    return <button type="button" onClick={() => setCount(count() + 1)}>{props.label} {count()}</button>;
  }`,
);
const ids = Object.fromEntries(["Rail", "List", "Action"].map((name) => [name, islandIdFromFile(join(root, `${name}.island.tsx`), root)]));
await buildIslands({ pattern: "**/*.island.tsx", cwd: root, outdir: join(root, "_ssr"), dev: false, verbose: false });

const wrapper = (id: string, props: unknown, body: string) =>
  `<solid-island data-id="${id}"><!--ssr-props:${JSON.stringify(toJSON(props)).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e")}-->${body}</solid-island>`;
const pages = Array.from({ length: 8 }, (_, index) => `/app/p${index}`);
const page = (path: string) => {
  const rows = Array.from({ length: 200 }, (_, index) => ({
    id: `${path}-${index}`,
    title: `Row ${index} of ${path} with a longer title`,
    subtitle: "Someone <someone@example.com> wrote something worth reading",
    date: "2026-11-30",
  }));
  const listBody = `<ul>${rows.map((row) => `<li><b>${row.title}</b><span>${row.subtitle.replaceAll("<", "&lt;")}</span><time>${row.date}</time></li>`).join("")}</ul>`;
  const actions = Array.from({ length: 12 }, (_, index) =>
    wrapper(ids.Action!, { label: `Action ${index}` }, `<button>Action ${index} 0</button>`),
  ).join("");
  const filler = `<section>${"<p>Static server text that makes the page as large as a real one.</p>".repeat(400)}</section>`;
  return `<!doctype html><html lang="en"><head><title>${path}</title><link rel="stylesheet" href="/base.css"></head><body>
  <div data-nav-shell="sig" data-nav-scope="/app">
  ${wrapper(ids.Rail!, { links: pages }, "<nav></nav>")}
  <main data-nav-root><h1>${path}</h1>${actions}${wrapper(ids.List!, { rows }, listBody)}${filler}</main></div>
  <script type="module" data-ssr-assets="/_ssr/v1">const p="/_ssr/v1";document.querySelectorAll('solid-island,solid-client').forEach(e=>import(p+'/'+e.dataset.id+'.js'));</script>
  </body></html>`;
};
const htmlBytes = page("/app/p0").length;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.endsWith(".css")) return new Response("body{font:14px sans-serif}", { headers: { "content-type": "text/css" } });
    if (url.pathname.startsWith("/_ssr/")) {
      return new Response(Bun.file(join(root, "_ssr", url.pathname.split("/").at(-1)!)), {
        headers: { "content-type": "text/javascript" },
      });
    }
    if (delay) await Bun.sleep(delay);
    const generation = request.headers.get("cookie")?.match(/(?:^|;\s*)sg=([^;]+)/)?.[1];
    return new Response(page(url.pathname), {
      headers: {
        "content-type": "text/html",
        "cache-control": "private, no-store",
        ...(generation ? { "Nav-Generation": generation } : {}),
      },
    });
  },
});
const origin = `http://127.0.0.1:${server.port}`;
const browser = await launchBrowser();

const median = (numbers: number[]) => {
  const sorted = [...numbers].sort((a, b) => a - b);
  return Math.round(sorted[Math.floor(sorted.length / 2)]! * 10) / 10;
};
try {
  const context = await browser.newContext();
  const tab = await context.newPage();
  await tab.addInitScript(() => {
    const marks: Record<string, number> = {};
    Object.assign(window, { __marks: marks });
    addEventListener("click", () => Object.assign(marks, { click: performance.now() }), true);
    const fetch = window.fetch;
    window.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
      const response = await fetch(...args);
      marks.response ??= performance.now();
      const text = response.text.bind(response);
      response.text = async () => {
        const body = await text();
        marks.body = performance.now();
        return body;
      };
      return response;
    }, fetch);
    const parse = DOMParser.prototype.parseFromString;
    DOMParser.prototype.parseFromString = function (...args) {
      const result = parse.apply(this, args);
      marks.parse = performance.now();
      return result;
    };
    addEventListener("ssr:island-dispose", () => (marks.dispose ??= performance.now()), true);
    const push = history.pushState;
    history.pushState = function (...args) {
      marks.history = performance.now();
      return push.apply(this, args);
    };
    addEventListener("ssr:nav-swapped", () => {
      marks.swapped = performance.now();
      requestAnimationFrame(() => requestAnimationFrame(() => (marks.frame = performance.now())));
    });
  });
  await tab.goto(`${origin}/app/p0`);
  await tab.evaluate(() => {
    document.cookie = "sg=bench; path=/";
  });
  await tab.waitForFunction(() => document.documentElement.dataset.ready === "yes");
  const steps: Record<string, number[]> = {};
  for (let run = 0; run < runs; run++) {
    const target = pages[(run % (pages.length - 1)) + 1]!;
    await tab.evaluate(() => {
      const marks = (window as unknown as { __marks: Record<string, number> }).__marks;
      for (const key of Object.keys(marks)) delete marks[key];
    });
    const link = tab.locator(`nav a[href="${target}"]`);
    await link.hover();
    await tab.mouse.down();
    // fixed wait: the press duration is the measured condition.
    if (hold) await tab.waitForTimeout(hold);
    await tab.mouse.up();
    await tab.waitForFunction(() => (window as unknown as { __marks: Record<string, number> }).__marks.frame !== undefined);
    const marks = await tab.evaluate(() => (window as unknown as { __marks: Record<string, number> }).__marks);
    const at = (key: string, fallback: number) => marks[key] ?? fallback;
    const click = marks.click!;
    const response = Math.max(at("response", click), click);
    const body = Math.max(at("body", response), response);
    const parsed = Math.max(at("parse", body), body);
    const step = {
      fetch: response - click,
      body: body - response,
      parse: parsed - body,
      modules: at("dispose", parsed) - parsed,
      dispose: marks.history! - at("dispose", parsed),
      commit: marks.swapped! - marks.history!,
      frame: marks.frame! - marks.swapped!,
      total: marks.frame! - click,
    };
    if (run === 0) continue;
    for (const [key, value] of Object.entries(step)) steps[key] = [...(steps[key] ?? []), value];
  }
  console.log(
    JSON.stringify({
      browser: browserName,
      delayMs: delay,
      holdMs: hold,
      prefetch: values.prefetch,
      htmlKB: Math.round(htmlBytes / 1024),
      runs: runs - 1,
      medianMs: Object.fromEntries(Object.entries(steps).map(([key, list]) => [key, median(list)])),
    }),
  );
  await context.close();
} finally {
  await browser.close();
  await server.stop(true);
  rmSync(root, { recursive: true, force: true });
}
