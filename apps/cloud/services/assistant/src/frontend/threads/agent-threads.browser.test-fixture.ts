import { afterAll, beforeAll, expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import {
  AGENT_THREAD_FILTERS,
  type AgentThread,
  type AgentThreadFilter,
  type AgentThreadsAnswer,
  AgentThreadsQuerySchema,
  agentThreadGroupKey,
  encodeAgentThreadsCursor,
  mergeAgentThreads,
} from "@k2b/cloud/contracts/agent-threads";
import { appAccentStyle, appV2InkStyle } from "@k2b/cloud/ssr/app-appearance";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import type {} from "./agent-threads.browser-fixture";

// The list of an agent's threads in a browser, with the thread that is open beside it. The server is this process: it
// holds the threads and answers like the route, with the cursor and the order of the contract.

const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const cloud = resolve(import.meta.dir, "../../../../../../../packages/cloud");
const shots = process.env.AGENT_THREADS_SCREENSHOTS?.trim();
const ORIGIN = "http://threads.test";
export const LIST = "/app/assistant/agents/agent-one";
export const PAGE_SIZE = 20;
const TODAY = "2026-10-14";
const plum = "#8e1b6f";

const ssrRoot = mkdtempSync(resolve(tmpdir(), "agent-threads-browser-"));
registerSsrTestPlugin({ dev: true, rootDir: ssrRoot });

let browser: Browser;
let script: string;
let css: string;
beforeAll(async () => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "agent-threads.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    conditions: ["browser"],
    plugins: [
      {
        name: "agent-threads",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the page with the threads.");
  script = await build.outputs.find((output) => output.kind === "entry-point")!.text();
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", cloud))).default;
  const sheets = await Promise.all(
    [resolve(import.meta.dir, "../../styles/app.css"), resolve(cloud, "src/styles/global.css")].map(async (path) => {
      const output = await Bun.build({ entrypoints: [path], plugins: [tailwind] });
      if (!output.success) throw new AggregateError(output.logs, `Could not compile ${path}.`);
      return output.outputs[0]!.text();
    }),
  );
  const fonts = ["onest.css", "tabler.css"]
    .map((file) => readFileSync(resolve(ui, "dist", file), "utf8").replace(/url\((["']?)(?:\.\/)?(?!data:|https?:)/g, "url($1/ui/"))
    .join("\n");
  css = [
    fonts,
    "@layer properties, theme, base, components, utilities;",
    ...sheets,
    readFileSync(resolve(ui, "dist/v2.css"), "utf8"),
    "#root { position: fixed; inset: 0; display: flex; }",
  ].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  rmSync(ssrRoot, { recursive: true, force: true });
  await browser?.close();
});

/** The threads of a server and how it answers. */
export const threadServer = (threads: AgentThread[] = exampleThreads()) => {
  let second = 0;
  /** The clock of the server: every look at it is later than the one before. */
  const now = () => `${TODAY}T10:${String(Math.floor(second / 60)).padStart(2, "0")}:${String(second++ % 60).padStart(2, "0")}.000000Z`;
  const server = {
    threads,
    personal: false,
    /** `refuse`: an error of the server. `gone`: the agent is not there for this person. `cut`: no answer at all. */
    mode: "answer" as "answer" | "refuse" | "gone" | "cut",
    /** Set while a test holds the answers back. */
    held: undefined as Promise<void> | undefined,
    /** The query of every request, in their order. */
    asked: [] as string[],
    /** Changes a thread as an answer, a job or a person would, now. */
    change(id: string, change: Partial<AgentThread>) {
      const at = now();
      server.threads = server.threads.map((thread) => (thread.id === id ? { ...thread, day: TODAY, changedAt: at, ...change } : thread));
    },
    add(thread: Partial<AgentThread> & { id: string }) {
      server.threads = [...server.threads, exampleThread({ day: TODAY, changedAt: now(), ...thread })];
    },
    remove(id: string) {
      server.threads = server.threads.filter((thread) => thread.id !== id);
    },
    answer(params: URLSearchParams): AgentThreadsAnswer {
      const { filter, search, cursor } = AgentThreadsQuerySchema.parse(Object.fromEntries(params));
      const all = server.threads.filter((thread) => fits(thread, filter) && thread.title.toLowerCase().includes(search.toLowerCase()));
      const groups: Record<string, number> = {};
      for (const thread of all) groups[agentThreadGroupKey(thread)] = (groups[agentThreadGroupKey(thread)] ?? 0) + 1;
      const upTo = (end: string | null) => mergeAgentThreads([{ threads: all, groups, nextCursor: end }]).threads;
      const before = new Set(cursor ? upTo(encodeAgentThreadsCursor(cursor)) : []);
      const next = upTo(null).filter((thread) => !before.has(thread));
      const page = next.slice(0, PAGE_SIZE);
      const last = page.at(-1);
      const changed = [...before].filter(({ changedAt }) => cursor && changedAt >= cursor.pageAt);
      const readAt = now();
      return {
        threads: [...page, ...changed],
        groups,
        nextCursor:
          last && next.length > page.length
            ? encodeAgentThreadsCursor({
                firstAt: cursor?.firstAt ?? readAt,
                pageAt: readAt,
                group: last.group,
                changedAt: last.changedAt,
                id: last.id,
              })
            : null,
        overview: cursor ? null : server.overview(),
      };
    },
    overview(): NonNullable<AgentThreadsAnswer["overview"]> {
      const count = (filter: AgentThreadFilter) => server.threads.filter((thread) => fits(thread, filter)).length;
      const here = server.threads.filter(({ archived }) => !archived);
      const today = here.filter(({ day }) => day === TODAY);
      return {
        personal: server.personal,
        counts: Object.fromEntries(AGENT_THREAD_FILTERS.map((filter) => [filter, count(filter)])) as Record<AgentThreadFilter, number>,
        today: TODAY,
        changedToday: today.length,
        doneToday: today.filter(({ state }) => state === "done").length,
        costToday: today.length ? { amount: 4.13, currency: "EUR" } : null,
        days: BARS.map(([day, threads]) => ({ day, threads: here.length ? threads : 0 })),
        lastDay:
          here
            .map(({ day }) => day)
            .sort()
            .at(-1) ?? null,
      };
    },
  };
  return server;
};
export type ThreadServer = ReturnType<typeof threadServer>;

const BARS: [string, number][] = [
  ["2026-09-25", 6],
  ["2026-09-28", 9],
  ["2026-09-29", 4],
  ["2026-09-30", 11],
  ["2026-10-01", 8],
  ["2026-10-02", 3],
  ["2026-10-05", 12],
  ["2026-10-06", 10],
  ["2026-10-07", 7],
  ["2026-10-08", 14],
  ["2026-10-09", 5],
  ["2026-10-12", 9],
  ["2026-10-13", 6],
  ["2026-10-14", 9],
];

const fits = ({ archived, state }: AgentThread, filter: AgentThreadFilter) =>
  ({
    all: !archived,
    open: !archived && state === "waiting",
    running: !archived && (state === "running" || state === "queued"),
    failed: !archived && state === "failed",
    archived,
  })[filter];

const exampleThread = (thread: Partial<AgentThread> & Pick<AgentThread, "id" | "day" | "changedAt">): AgentThread => ({
  title: `Thread ${thread.id}`,
  about: null,
  state: "done",
  text: null,
  group: "ended",
  pinned: false,
  archived: false,
  ...thread,
});

/** 46 threads: one is pinned, two wait, one runs, one is queued, five of today have ended, six of yesterday, and the rest is older. */
export const exampleThreads = (): AgentThread[] => {
  const today = (time: string) => ({ day: TODAY, changedAt: `${TODAY}T${time}:00.000000Z` });
  const on = (day: string, time: string) => ({ day, changedAt: `${day}T${time}:00.000000Z` });
  const open = [
    {
      id: "pin-1",
      title: "Weekly figures for Clara",
      pinned: true,
      group: "pinned",
      text: "The figures are in the sheet",
      ...on("2026-10-09", "07:00"),
    },
    {
      id: "wait-1",
      title: "Offer for Example Kitchens",
      about: "Offer 1042",
      state: "waiting",
      group: "waiting",
      text: "Which discount applies to the worktops?",
      ...today("08:40"),
    },
    {
      id: "wait-2",
      title: "Invoice without an order number",
      about: "Mail from David",
      state: "waiting",
      group: "waiting",
      text: "Who ordered the spare parts?",
      ...today("08:10"),
    },
    {
      id: "run-1",
      title: "Check the delivery notes of September",
      about: "Folder Delivery notes",
      state: "running",
      group: "running",
      text: "Reads the delivery note 14 of 31",
      ...today("08:55"),
    },
    { id: "queue-1", title: "Sort the photos of the fair", state: "queued", group: "queued", ...today("08:50") },
    {
      id: "today-1",
      title: "Reply to Ben about the delivery date",
      about: "Mail from Ben",
      text: "The reply is a draft",
      ...today("08:30"),
    },
    { id: "today-2", title: "Compare three suppliers", state: "failed", text: "No model is available", ...today("08:20") },
    { id: "today-3", title: "Move the meeting with Clara", text: "The meeting is on Friday at 10:00", ...today("07:45") },
    { id: "today-4", title: "Translate the price list", state: "stopped", ...today("07:30") },
    { id: "today-5", title: "Opening hours on the website", text: "The page shows the new hours", ...today("07:05") },
  ] as const satisfies (Partial<AgentThread> & Pick<AgentThread, "id" | "day" | "changedAt">)[];
  const yesterday = Array.from({ length: 6 }, (_, index) => ({ id: `yesterday-${index + 1}`, ...on("2026-10-13", `1${5 - index}:20`) }));
  const older = Array.from({ length: 30 }, (_, index) => ({
    id: `older-${index + 1}`,
    ...on(`2026-10-${String(12 - Math.floor(index / 5)).padStart(2, "0")}`, `1${5 - (index % 5)}:10`),
  }));
  return [...open, ...yesterday, ...older].map(exampleThread);
};

type Visit = {
  server?: ThreadServer;
  /** The address below the list, such as `/today-1?filter=failed`. */
  at?: string;
  width?: 1440 | 390;
  /** A screen that is touched, as on a phone. A narrow window on a computer has a mouse. */
  touch?: boolean;
  locale?: "en" | "de";
  /** Without the first page of the server, the browser asks for it. */
  first?: boolean;
};

/** The browser has drawn the page. Its body has no height of its own, so it never counts as visible. */
export const ready = (page: Page) => page.locator("body[data-ready]").waitFor({ state: "attached" });

/** Opens the page, runs the test, and fails on every error that the page reported. */
export const visit = async (
  { server = threadServer(), at = "", width = 1440, touch = width === 390, locale = "en", first = true }: Visit,
  run: (page: Page, server: ThreadServer) => Promise<void>,
) => {
  const context = await browser.newContext({
    viewport: { width, height: touch ? 844 : 900 },
    isMobile: touch,
    hasTouch: touch,
    reducedMotion: "reduce",
    locale,
    timezoneId: "UTC",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  const errors = pageErrors(page);
  const { ThreadsPage } = await import("./agent-threads.browser-fixture");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: script });
    if (url.pathname === "/harness.css") return route.fulfill({ contentType: "text/css; charset=utf-8", body: css });
    if (url.pathname.startsWith("/ui/")) return route.fulfill({ path: resolve(ui, "dist", url.pathname.slice(4)) });
    if (url.pathname === "/api/ai/agents/agent-one/threads") {
      server.asked.push(url.search);
      await server.held;
      if (server.mode === "cut") return route.abort();
      if (server.mode === "gone") return route.fulfill({ status: 404, json: { message: "Agent not found" } });
      if (server.mode === "refuse") return route.fulfill({ status: 500, json: { message: "Internal error" } });
      return route.fulfill({ json: server.answer(url.searchParams) });
    }
    if (url.pathname !== LIST && !url.pathname.startsWith(`${LIST}/`)) return route.fulfill({ status: 404, body: "" });
    const props = { locale, url: url.href, first: first ? server.answer(new URLSearchParams(placeOf(url))) : null };
    const served = renderToString(() => createComponent(ThreadsPage, props));
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body:
        `<!doctype html><html lang="${locale}" class="light"><head><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/harness.css"></head>` +
        `<body class="k2b-ui k2-ui app-accent-scope" style="margin:0;${[appAccentStyle(plum), appV2InkStyle(plum)].filter(Boolean).join(";")}">` +
        `<div id="root">${served}</div><script>window.threadsPage = ${JSON.stringify(props).replace(/</g, "\\u003c")};</script>` +
        `<script type="module" src="/harness.js"></script></body></html>`,
    });
  });
  try {
    await page.goto(`${ORIGIN}${LIST}${at}`);
    await ready(page);
    await settled(page);
    await run(page, server);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};
const placeOf = ({ searchParams }: URL) =>
  Object.fromEntries([...searchParams].filter(([name, value]) => ["filter", "search"].includes(name) && value));

export const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.screenshot({ path: resolve(shots, `${name}.png`) });
};
