import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { transformAsync } from "@babel/core";
import typescript from "@babel/preset-typescript";
import solid from "babel-preset-solid";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../test/browser";

// The month as the server sends it is already the final picture: how many rows a cell draws follows from its height in
// the stylesheet, so hydrating changes no entry, no "+N" and no place. A crowded Thursday holds seven entries and the
// last day of a bar; in a frame as tall as Spaces' month at 1440 px a cell has room for five rows: the bar, three
// reviews and "+4".
const NOW = "2026-11-30T09:40:00Z";
const ui = resolve(import.meta.dir, "../..");
const directory = mkdtempSync(resolve(tmpdir(), "k2b-ui-month-hydration-"));
process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
const fixturePath = resolve(import.meta.dir, "calendar-month-hydration.fixture.tsx");
const fixture = (entry: string) => `
import { Calendar, LocaleProvider } from ${JSON.stringify(entry)};
const at = (day, hour) => "2026-11-" + day + "T" + String(hour).padStart(2, "0") + ":00:00";
const events = [
  ...Array.from({ length: 7 }, (_, index) => ({
    id: "review" + index, title: "Review " + (index + 1), start: at("05", 8 + index), end: at("05", 9 + index), color: index % 2 ? "amber" : "blue",
  })),
  ...Array.from({ length: 3 }, (_, index) => ({ id: "call" + index, title: "Call " + (index + 1), start: at("10", 9 + index), end: at("10", 10 + index) })),
  ...Array.from({ length: 4 }, (_, index) => ({ id: "sent" + index, title: "Sent " + (index + 1), start: at("12", 9 + index), end: at("12", 10 + index) })),
  { id: "fair", title: "Fair", start: "2026-11-03", end: "2026-11-06", allDay: true, color: "emerald" },
  { id: "launch", title: "Launch", start: "2026-11-11", end: "2026-11-11", allDay: true, color: "violet" },
];
export function Fixture(props) {
  return <LocaleProvider locale="de">
    <div class="frame">
      <Calendar view={props.view ?? "month"} date="2026-11-05" timeZone="Europe/Berlin" events={events}
        omittedByDay={{ "2026-11-12": 16, "2026-11-13": 6, "2026-11-14": -1, "2026-11-15": 1.5, "2026-11-16": Infinity, "2026-11-17": NaN }}
        getDateHref={(day, view) => "?view=" + view + "&date=" + day.toISOString().slice(0, 10)} />
    </div>
  </LocaleProvider>;
}
`;
const compile = async (source: string, path: string, generate: "ssr" | "dom") => {
  const result = await transformAsync(source, {
    filename: path,
    babelrc: false,
    configFile: false,
    presets: [typescript, [solid, { generate, hydratable: true }]],
  });
  if (!result?.code) throw new Error(`Could not compile ${path} for ${generate}`);
  return result.code;
};
const serverEntry = resolve(import.meta.dir, "calendar-month-hydration.server-fixture.ts");
const serverBuild = await Bun.build({
  entrypoints: [serverEntry],
  files: {
    [serverEntry]: `import { createComponent } from "solid-js";
import { renderToString, generateHydrationScript } from "solid-js/web";
import { Fixture } from "./calendar-month-hydration.fixture";
export const render = (view) => renderToString(() => createComponent(Fixture, { view }));
export const hydrationScript = generateHydrationScript();`,
  },
  target: "node",
  conditions: ["node"],
  plugins: [
    {
      name: "month-hydration-ssr",
      setup(builder) {
        builder.onResolve({ filter: /calendar-month-hydration\.fixture$/ }, () => ({ path: fixturePath, namespace: "month-fixture" }));
        builder.onLoad({ filter: /\.tsx$/, namespace: "month-fixture" }, async ({ path }) => ({
          contents: await compile(fixture(resolve(ui, "src/index.ts")), path, "ssr"),
          loader: "js",
          resolveDir: import.meta.dir,
        }));
        builder.onLoad({ filter: /\.tsx$/, namespace: "file" }, async ({ path }) => ({
          contents: await compile(await Bun.file(path).text(), path, "ssr"),
          loader: "js",
        }));
      },
    },
  ],
});
if (!serverBuild.success) throw new AggregateError(serverBuild.logs, "Could not bundle the month SSR fixture");
const modulePath = resolve(directory, "server.mjs");
writeFileSync(modulePath, await serverBuild.outputs[0]!.text());
const { render, hydrationScript }: { render: (view: string) => string; hydrationScript: string } = await import(modulePath);
const clientEntry = resolve(import.meta.dir, "calendar-month-hydration.client-fixture.ts");
const clientBuild = await Bun.build({
  entrypoints: [clientEntry],
  target: "browser",
  format: "iife",
  files: {
    [clientEntry]: `import { createComponent } from "solid-js";
import { hydrate } from "solid-js/web";
import { Fixture } from "./calendar-month-hydration.fixture";
hydrate(() => createComponent(Fixture, { view: new URLSearchParams(location.search).get("view") ?? "month" }), document.getElementById("app"));
document.body.dataset.ready = "true";`,
  },
  plugins: [
    {
      name: "month-hydration-dom",
      setup(builder) {
        builder.onResolve({ filter: /calendar-month-hydration\.fixture$/ }, () => ({ path: fixturePath, namespace: "month-fixture" }));
        builder.onLoad({ filter: /\.tsx$/, namespace: "month-fixture" }, async ({ path }) => ({
          contents: await compile(fixture(resolve(ui, "dist/browser/index.js")), path, "dom"),
          loader: "js",
          resolveDir: import.meta.dir,
        }));
      },
    },
  ],
});
if (!clientBuild.success) throw new AggregateError(clientBuild.logs, "Could not bundle the month hydration fixture");
const script = await clientBuild.outputs[0]!.text();
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8");
let browser: Browser | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
let origin: string;
beforeAll(async () => {
  browser = await launchBrowser();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/client.js") {
        return new Response(script, { headers: { "Content-Type": "application/javascript" } });
      }
      return new Response(
        `<!doctype html><html lang="de"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><style>.frame{height:1000px;display:flex;flex-direction:column}.frame>*{flex:1;min-height:0}</style></head>
<body class="k2b-ui" style="margin:0"><div id="app">${render(new URL(request.url).searchParams.get("view") ?? "month")}</div>${hydrationScript}</body></html>`,
        { headers: { "Content-Type": "text/html" } },
      );
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
}, 30_000);
afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    server?.stop(true);
    rmSync(directory, { recursive: true, force: true });
  }
});

/** What a person sees in the month: per day the drawn entries and "+N" with their text and place, and the row count. */
const picture = (page: Page) =>
  page.evaluate(() => {
    const drawn = (element: Element) => element.getClientRects().length > 0;
    const place = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)];
    };
    const days = Array.from(document.querySelectorAll("[data-calendar-day-key]")).map((day) => ({
      day: day.getAttribute("data-calendar-day-key"),
      entries: Array.from(day.querySelectorAll(".k2b-calendar-month__segment"))
        .filter(drawn)
        .map((segment) => [segment.querySelector(".k2b-calendar-event__title")?.textContent ?? "", ...place(segment)]),
      more: Array.from(day.querySelectorAll(".k2b-calendar-month__more"))
        .filter(drawn)
        .map((more) => [
          (more as HTMLElement).innerText,
          // a count shows as `display: contents`, which has no box of its own
          Array.from(more.querySelectorAll(".k2b-calendar-month__more-count")).filter((count) => getComputedStyle(count).display !== "none")
            .length,
          ...place(more),
        ]),
    }));
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    const lanes = document.querySelector(".k2b-calendar-month__lanes")!.getBoundingClientRect().height / rem;
    return { days, lanes };
  });

for (const viewport of [
  { width: 1440, height: 1000 },
  { width: 390, height: 1000 },
]) {
  test(`the server's month is the hydrated one at ${viewport.width} px, with as many rows as its cells have room for`, async () => {
    const context = await browser!.newContext({ viewport, reducedMotion: "reduce", timezoneId: "Europe/Berlin" });
    await context.addInitScript((now: number) => {
      const Real = Date;
      window.Date = new Proxy(Real, {
        construct: (target, args) => new target(...((args.length > 0 ? args : [now]) as [number])),
        get: (target, key) => (key === "now" ? () => now : Reflect.get(target, key)),
      });
    }, Date.parse(NOW));
    const page = await context.newPage();
    const errors = pageErrors(page);
    try {
      await page.goto(origin);
      await settled(page);
      const server = await picture(page);
      await page.addScriptTag({ url: `${origin}/client.js` });
      await page.waitForSelector('body[data-ready="true"]');
      await settled(page);
      expect(errors).toEqual([]);
      expect(await picture(page)).toEqual(server);
      const thursday = server.days.find((day) => day.day === "2026-11-05")!;
      // Rows of 1.25rem with 0.125rem between them: the cell draws as many as fit, the last one "+N" when it must.
      const rows = Math.floor((server.lanes + 0.125) / 1.375);
      // The fair's bar is drawn in Tuesday's cell, its first day, and reaches over Thursday in the first row; below it
      // Thursday draws its own entries and gives its last row to "+N", which counts the hidden reviews.
      const tuesday = server.days.find((day) => day.day === "2026-11-03")!;
      expect(tuesday.entries.map(([title]) => title)).toEqual(["Fair"]);
      expect(thursday.entries.length).toBe(rows - 2);
      expect(thursday.more).toHaveLength(1);
      // the text for this row count only: the others are hidden, also from screen readers
      expect(thursday.more[0]![0]).toContain(String(7 - (rows - 2)));
      expect(thursday.more[0]![1]).toBe(1);
      if (viewport.width === 1440) {
        expect(rows).toBe(5);
        // the fair, three reviews, then "+4"
        expect(thursday.entries.map(([title]) => title)).toEqual(["Review 1", "Review 2", "Review 3"]);
      }
    } finally {
      await context.close();
    }
  }, 30_000);
}

for (const view of ["month", "mobile-month"]) {
  test(`${view} includes host-omitted entries in visible overflow before and after hydration`, async () => {
    const context = await browser!.newContext({
      viewport: { width: 1440, height: 1000 },
      reducedMotion: "reduce",
      timezoneId: "Europe/Berlin",
    });
    await context.addInitScript((now: number) => {
      const Real = Date;
      window.Date = new Proxy(Real, {
        construct: (target, args) => new target(...((args.length > 0 ? args : [now]) as [number])),
        get: (target, key) => (key === "now" ? () => now : Reflect.get(target, key)),
      });
    }, Date.parse(NOW));
    const page = await context.newPage();
    const errors = pageErrors(page);
    const overflow = async () => {
      const day = page.locator('[data-calendar-day-key="2026-11-12"]');
      const sent = await day.locator("[data-calendar-event]:visible").count();
      const more = day.locator(".k2b-calendar-month__more:visible");
      const text = (await more.innerText()).trim();
      expect(text).toMatch(new RegExp(`^\\+${20 - sent}(?:\\s|$)`));
      expect(sent).toBe(view === "month" ? 4 : 3);
      const omittedOnly = page.locator('[data-calendar-day-key="2026-11-13"] .k2b-calendar-month__more:visible');
      expect((await omittedOnly.innerText()).trim()).toMatch(/^\+6(?:\s|$)/);
      for (const key of ["14", "15", "16", "17"]) {
        expect(await page.locator(`[data-calendar-day-key="2026-11-${key}"] .k2b-calendar-month__more:visible`).count()).toBe(0);
      }
      if (view === "mobile-month") expect(await more.getAttribute("href")).toContain("view=day");
      return { sent, text, omittedOnly: (await omittedOnly.innerText()).trim() };
    };
    try {
      await page.goto(`${origin}/?view=${view}`);
      await settled(page);
      const server = await overflow();
      await page.addScriptTag({ url: `${origin}/client.js` });
      await page.waitForSelector('body[data-ready="true"]');
      await settled(page);
      expect(await overflow()).toEqual(server);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
}
