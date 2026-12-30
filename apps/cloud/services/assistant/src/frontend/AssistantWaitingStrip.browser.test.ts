import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AiConversation, AiOpenQuestion, AiOpenQuestions, AiStoredMessage, AiTurnBlock } from "@k2b/cloud/ai";
import { aiOpenQuestionFixture, aiQuestionFixtures } from "@k2b/cloud/ai/testing";
import type { Browser, Page, Route } from "playwright";
import { browserName, launchBrowser, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { emptySidebarSnapshot } from "./AssistantChatSidebar.fixture";

// "Waiting for you" is layout and focus: its reserved row, whether it shows while a card's answers are in view, a
// jump into another chat that lands on the sentence, and the slash list over it. The whole workspace runs here against
// routes that answer like the Assistant's server, with live updates driven by the test.

const ui = resolve(import.meta.dir, "../../../../../../packages/ui");
const cloud = resolve(import.meta.dir, "../../../../../../packages/cloud");
const entry = resolve(import.meta.dir, "AssistantWaitingStrip.browser-entry.tsx");
const fakeLive = resolve(import.meta.dir, "AssistantWaitingStrip.browser-live.ts");
const entrySource = `
import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import AssistantWorkspace from ${JSON.stringify(resolve(import.meta.dir, "AssistantWorkspace.island.tsx"))};
import AssistantPanel from ${JSON.stringify(resolve(import.meta.dir, "AssistantPanel.island.tsx"))};

render(
  () => (
    <LocaleProvider locale={window.harness.locale}>
      {window.harness.props.embedded ? <AssistantPanel {...window.harness.props} /> : <AssistantWorkspace {...window.harness.props} />}
    </LocaleProvider>
  ),
  document.getElementById("root"),
);
`;
// The live socket is the test's: \`window.live\` holds the handlers the workspace subscribed with.
const fakeLiveSource = `
export const live = { create: () => ({ status: () => "live", retry() {} }) };
export const liveConnection = () => ({
  subscribe: (_channel, _scope, handlers) => {
    window.live = handlers;
    return { close() {} };
  },
});
`;

// One fixed clock for fixtures and page.
const now = Date.parse("2026-10-17T12:10:00.000Z");
/** Pins only the page's Date to `at`; timers and animation frames keep running as in a real browser. */
const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};
const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();

type Locale = "de" | "en";
type Scenario = "three" | "two" | "one" | "none";
type ChatId = "Wart42" | "Tops42" | "Urlb42";

const titles = (locale: Locale): Record<ChatId, string> => ({
  Wart42: locale === "de" ? "Wartung Oktober" : "October maintenance",
  Tops42: "Team Ops Wochenplanung",
  Urlb42: locale === "de" ? "Urlaubsplanung" : "Vacation planning",
});

/** Which question is open where, as the multi scenario of the card mockup: 3, 2 and none pending, plus one alone. */
const pendingKeys = (scenario: Scenario): { Wart42: ("mail" | "del")[]; Tops42: "routine"[] } =>
  scenario === "three"
    ? { Wart42: ["mail", "del"], Tops42: ["routine"] }
    : scenario === "two"
      ? { Wart42: ["del"], Tops42: ["routine"] }
      : scenario === "one"
        ? { Wart42: ["mail"], Tops42: [] }
        : { Wart42: [], Tops42: [] };

const conversation = (locale: Locale, id: ChatId, minutesAgo: number, waiting: boolean): AiConversation => ({
  id,
  shortId: id,
  title: titles(locale)[id],
  titleSource: "user",
  description: "",
  descriptionSource: "default",
  keywords: [],
  pinnedAt: null,
  done: null,
  isDone: false,
  lastUsedAt: at(minutesAgo),
  archivedAt: null,
  runStatus: waiting ? "needs_attention" : "idle",
  runError: null,
  unreadCompletion: false,
  createdByUserId: "user123",
  createdAt: at(600),
  updatedAt: at(minutesAgo),
});

const message = (id: string, seq: number, role: "user" | "assistant", text: string, minutesAgo: number): AiStoredMessage => ({
  id,
  shortId: id,
  conversationId: "Wart42",
  seq,
  kind: "message",
  message: role === "user" ? { role, content: [{ type: "text", text }] } : { role, content: [{ type: "text", text }] },
  loopId: null,
  modelId: role === "assistant" ? "standard" : null,
  providerModel: null,
  usage: null,
  stopReason: null,
  loopAggregate: null,
  loopDoneReason: null,
  compactedAt: null,
  meta: null,
  createdAt: at(minutesAgo),
});

/** The server state the routes answer from; a test changes it and tells the page through `window.live`. */
type State = { locale: Locale; scenario: Scenario /** The chat has a web page left open beside it. */; tabs?: boolean };

const tools = (locale: Locale) => {
  const fixtures = aiQuestionFixtures(locale);
  return { mail: fixtures.mail!.block, del: fixtures.del!.block, routine: fixtures.routine!.block };
};

const toolBlock = (locale: Locale, key: "mail" | "del" | "routine", open: boolean): AiTurnBlock => {
  const block = tools(locale)[key];
  return open ? block : { ...block, status: key === "del" ? "rejected" : "completed", result: { ok: true } };
};

/** A question as the server's read presents it from the chat's tool block. */
const question = (locale: Locale, key: "mail" | "del" | "routine", chat: ChatId, minutesAgo: number): AiOpenQuestion => {
  return aiOpenQuestionFixture(
    {
      id: `req-${key}`,
      conversationId: chat,
      conversationTitle: titles(locale)[chat],
      createdAt: at(minutesAgo),
      block: tools(locale)[key],
    },
    { locale, timeZone: "Europe/Berlin" },
  );
};

const questionsOf = (state: State): AiOpenQuestions => {
  const pending = pendingKeys(state.scenario);
  const items: AiOpenQuestion[] = [
    ...pending.Wart42.map((key, index) => ({ key, chat: "Wart42" as const, minutesAgo: 4 - index })),
    ...pending.Tops42.map((key) => ({ key, chat: "Tops42" as const, minutesAgo: 40 })),
  ]
    .map(({ key, chat, minutesAgo }) => question(state.locale, key, chat, minutesAgo))
    // Newest first, as the server reads them.
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { items, count: items.length };
};

const conversationsOf = (state: State) => {
  const pending = pendingKeys(state.scenario);
  return [
    conversation(state.locale, "Wart42", 2, pending.Wart42.length > 0),
    conversation(state.locale, "Tops42", 40, pending.Tops42.length > 0),
    conversation(state.locale, "Urlb42", 90, false),
  ];
};

const detailOf = (state: State, id: ChatId) => {
  const de = state.locale === "de";
  const pending = pendingKeys(state.scenario);
  const chat = conversationsOf(state).find((item) => item.id === id)!;
  // A long history above the questions, so they can scroll out of view.
  const history = Array.from({ length: 6 }, (_, index) => [
    message(
      `u${index}`,
      index * 2 + 1,
      "user",
      de ? `Frage ${index + 1} zur Wartung im Oktober.` : `Question ${index + 1} about the October maintenance.`,
      300 - index * 20,
    ),
    message(
      `a${index}`,
      index * 2 + 2,
      "assistant",
      de
        ? "Ich habe die Termine geprüft. Das Wartungsfenster liegt am Dienstag von 18 bis 20 Uhr, Mail und Files sind in der Zeit kurz nicht erreichbar. Die Retro am Freitag steht einmal im Kalender."
        : "I checked the dates. The maintenance window is on Tuesday from 6 to 8 pm; Mail and Files are briefly unavailable then. Friday's retro is in the calendar once.",
      299 - index * 20,
    ),
  ]).flat();
  const blocks: AiTurnBlock[] =
    id === "Wart42"
      ? [
          { id: "intro", kind: "text", text: de ? "Zwei Dinge brauchen dein Ja:" : "Two things need your yes:" },
          toolBlock(state.locale, "mail", pending.Wart42.includes("mail")),
          ...(state.scenario === "one" ? [] : [toolBlock(state.locale, "del", pending.Wart42.includes("del"))]),
        ]
      : id === "Tops42"
        ? [
            { id: "intro", kind: "text", text: de ? "Das richte ich als Routine ein." : "I'll set this up as a routine." },
            toolBlock(state.locale, "routine", pending.Tops42.length > 0),
          ]
        : [];
  const waiting = blocks.some((block) => block.kind === "tool" && block.status === "awaiting_approval");
  return {
    conversation: chat,
    messages: id === "Wart42" ? history : [],
    hasMoreMessages: false,
    activeTurn: blocks.length
      ? {
          turnId: `turn-${id}`,
          attempt: 1,
          seq: 20,
          status: waiting ? "waiting_for_action" : "completed",
          blocks,
          modelId: "standard",
          createdAt: at(5),
        }
      : null,
    timeline: [],
  };
};

const propsOf = (state: State, url: URL) => {
  const id = (url.searchParams.get("conversation") ?? "Wart42") as ChatId;
  const detail = detailOf(state, id);
  return {
    userId: "user123",
    cloudUrl: assets.url.origin,
    status: {
      ok: true,
      enabled: true,
      status: "ok",
      selection: null,
      effectiveDefault: { class: "balanced" },
      classes: [],
      visionModelConfigured: false,
      error: null,
      options: [],
    },
    models: [{ id: "standard", label: "Standard", description: "", icon: { kind: "mark", text: "AI", color: "0" }, classes: ["balanced"] }],
    selection: null,
    timeZone: "Europe/Berlin",
    renderedAt: new Date(now).toISOString(),
    initialLiveCursor: "s6t.cloud-live-core.0",
    initialConversations: conversationsOf(state),
    initialDoneCount: 0,
    initialQuestions: questionsOf(state),
    initialConversationId: id,
    initialArtifactPath: null,
    initialWorkspaceHref: `${url.pathname}${url.search}`,
    initialDetail: detail,
    initialDraft: { content: [], revision: 0, updatedAt: null },
    initialContext: null,
    initialTabs: state.tabs
      ? {
          chatId: id,
          snapshot: {
            revision: 1,
            state: {
              tabs: [{ id: "web-1", key: JSON.stringify(["web", id, "https://lieferant.example.org/katalog"]), title: "Lieferant" }],
              layout: null,
              front: "web-1",
            },
          },
        }
      : null,
    approvals: { page: { items: [], nextCursor: null, count: 0, elsewhere: 0 }, open: false },
  };
};

let browser: Browser;
let assets: ReturnType<typeof Bun.serve>;
let css: string;
let script: string;
beforeAll(async () => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [entry],
    files: { [entry]: entrySource, [fakeLive]: fakeLiveSource },
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "assistant-waiting-strip",
        setup(builder) {
          builder.onResolve({ filter: /^@k2b\/cloud\/browser\/live$/ }, () => ({ path: fakeLive }));
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const source = path === entry ? entrySource : await Bun.file(path).text();
            const result = await transformAsync(source, {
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
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the Assistant workspace harness.");
  script = await build.outputs[0]!.text();
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", cloud))).default;
  const stylesheets = [
    resolve(import.meta.dir, "../styles/app.css"),
    resolve(import.meta.dir, "../../../../../../packages/cloud/src/styles/global.css"),
  ];
  const outputs = await Promise.all(
    stylesheets.map(async (path) => {
      const output = await Bun.build({ entrypoints: [path], plugins: [tailwind] });
      if (!output.success) throw new AggregateError(output.logs, `Could not compile ${path}.`);
      return output.outputs[0]!.text();
    }),
  );
  // Icons and the typeface load from @k2b/ui's build, so rows look and measure as they do in Cloud.
  const fonts = ["onest.css", "tabler.css"]
    .map((file) => readFileSync(resolve(ui, "dist", file), "utf8").replace(/url\((["']?)(?:\.\/)?(?!data:|https?:)/g, "url($1/ui/"))
    .join("\n");
  css = [fonts, "@layer properties, theme, base, components, utilities;", ...outputs].join("\n");
  // Keep compiled assets off the Playwright route-fulfillment channel, including remote WebKit.
  assets = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/harness.js") return new Response(script, { headers: { "content-type": "text/javascript" } });
      if (path === "/harness.css") return new Response(css, { headers: { "content-type": "text/css" } });
      if (path.startsWith("/ui/")) return new Response(Bun.file(resolve(ui, "dist", path.slice(4))));
      return new Response("Not found", { status: 404 });
    },
  });
  browser = await launchBrowser();
}, 180_000);
afterAll(async () => {
  await browser?.close();
  assets?.stop(true);
});

type View = { name: string; width: number; height: number; touch: boolean; embedded?: true };
const desktop: View = { name: "1440", width: 1440, height: 900, touch: false };
const phone: View = { name: "390", width: 390, height: 844, touch: true };
// The side panel the Assistant moves into: its own page of 22 rem beside a wide screen, so v2 measures the panel itself.
const panel: View = { name: "panel", width: 352, height: 900, touch: false, embedded: true };

// Longer than the stream's 500 ms reconnect delay, with room for a busy machine.
const slowDocumentMs = 800;

const open = async (
  view: View,
  state: State,
  options: {
    theme?: "light" | "dark";
    path?: string;
    heldChat?: { id: ChatId; answer: Promise<void> };
    slowMessageDocument?: boolean;
  } = {},
) => {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    locale: state.locale,
  });
  await context.addInitScript(pinPageClock, now);
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  // Loads the harness does not answer: each one would leave part of the page broken without failing it.
  const unrouted: string[] = [];
  const sidebarLoads: string[] = [];
  const errors = pageErrors(page);
  await page.route(`${assets.url.href}**`, async (route: Route) => {
    const url = new URL(route.request().url());
    if (
      url.pathname === "/harness.js" ||
      url.pathname === "/harness.css" ||
      url.pathname.startsWith("/ui/") ||
      url.pathname === "/api/assistant/artifacts/runtime/chart-parts"
    )
      return route.continue();
    if (url.pathname === "/app/assistant") {
      // A chat opened at a message that answers later than the stream's 500 ms reconnect delay, so the stream that
      // the navigation cancelled always opens again while the page waits, and WebKit refuses it.
      if (options.slowMessageDocument && url.searchParams.has("message")) await new Promise((done) => setTimeout(done, slowDocumentMs));
      // The page and the panel are both v2: their main area is the v2 scope, as Layout ui="v2" and PanelLayout ui="v2".
      const harness = { locale: state.locale, props: { ...propsOf(state, url), ...(view.embedded ? { embedded: true } : {}) } };
      const column = "display:flex;height:100vh";
      const inner = `<div id="root" ${view.embedded ? "" : "data-k2-host-navigation "}class="k2-ui" style="display:flex;width:100%;height:100vh"></div>`;
      return route.fulfill({
        contentType: "text/html",
        body:
          `<!doctype html><html lang="${state.locale}" class="${options.theme ?? "light"}"><head><meta charset="utf-8">` +
          `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/harness.css"></head>` +
          `<body class="k2b-ui" style="margin:0"><div style="${column}">${inner}</div>` +
          `<script>window.harness = ${JSON.stringify(harness).replace(/</g, "\\u003c")};</script><script type="module" src="/harness.js"></script></body></html>`,
      });
    }
    if (url.pathname === "/api/assistant/workspace/sidebar") {
      sidebarLoads.push(url.pathname);
      return route.fulfill({ json: { conversations: conversationsOf(state), doneCount: 0, questions: questionsOf(state) } });
    }
    const chat = /^\/api\/ai\/conversations\/(Wart42|Tops42|Urlb42)$/.exec(url.pathname);
    if (chat) {
      // A chat that opens only when the test lets it, for presses while it loads.
      if (options.heldChat && chat[1] === options.heldChat.id) await options.heldChat.answer;
      return route.fulfill({ json: detailOf(state, chat[1] as ChatId) });
    }
    if (/^\/api\/ai\/conversations\/\w+\/draft$/.test(url.pathname))
      return route.fulfill({ json: { content: [], revision: 0, updatedAt: null } });
    // The chat's stream stays open and quiet.
    if (url.pathname.endsWith("/stream")) return;
    if (url.pathname === "/api/approvals") return route.fulfill({ json: { items: [], nextCursor: null, count: 0, elsewhere: 0 } });
    if (url.pathname === "/api/capabilities/v1/queries/core/code.attention.list")
      return route.fulfill({ json: { data: { items: [], nextCursor: null } } });
    if (url.pathname === "/api/capabilities/v1/catalog")
      return route.fulfill({ json: { protocolVersion: 2, apps: [], page: { hasMore: false } } });
    // The rest of the chat's own loads answer empty, so the page shows nothing but the chat.
    const empty: Record<string, unknown> = {
      "/api/ai/resources/recent": { resources: [] },
      "/api/ai/quotas": { enabled: false, balances: [] },
      "/api/ai/skills": { skills: [] },
      "/api/ai/tasks": [],
    };
    if (url.pathname in empty) return route.fulfill({ json: empty[url.pathname] });
    if (url.pathname.endsWith("/viewed")) return route.fulfill({ status: 204 });
    if (url.pathname.endsWith("/queue")) return route.fulfill({ json: [] });
    if (url.pathname.endsWith("/dictations")) return route.fulfill({ json: { items: [], nextCursor: null } });
    // No reading view here, and every chat starts without tabs; a stored web page that asks for its text gets none.
    if (url.pathname === "/api/assistant/workspace/web-reader") return route.fulfill({ json: { available: false } });
    if (/^\/api\/assistant\/workspace\/conversations\/\w+\/web-reader$/.test(url.pathname))
      return route.fulfill({ status: 503, json: { message: "unavailable" } });
    if (/^\/api\/assistant\/workspace\/conversations\/\w+\/tabs$/.test(url.pathname))
      return route.fulfill({
        json:
          route.request().method() === "GET"
            ? { state: { tabs: [], layout: null, front: null }, revision: 0 }
            : { conflict: false, revision: 1 },
      });
    const contextPath = /^\/api\/assistant\/workspace\/conversations\/(\w+)\/context$/.exec(url.pathname);
    if (contextPath) return route.fulfill({ json: emptySidebarSnapshot({ chatId: contextPath[1]! }) });
    unrouted.push(`${route.request().method()} ${url.pathname}`);
    return route.fulfill({ status: 503, json: { message: "unavailable" } });
  });
  await page.goto(`${assets.url.origin}${options.path ?? "/app/assistant?conversation=Wart42"}`);
  await page.locator("textarea").first().waitFor({ timeout: 30_000 });
  return { page, unrouted, errors, sidebarLoads, close: () => context.close() };
};

const strip = (page: Page) => page.locator("nav.assistant-waiting");
const entries = (page: Page) =>
  strip(page)
    .locator(".assistant-waiting__entry")
    .evaluateAll((buttons) => buttons.map((button) => (button.textContent ?? "").replace(/\s+/g, " ").trim()));
const rect = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const box = element.getBoundingClientRect();
      return {
        top: Math.round(box.top),
        bottom: Math.round(box.bottom),
        left: Math.round(box.left),
        right: Math.round(box.right),
        height: Math.round(box.height),
      };
    });
const settle = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
const until = async (page: Page, condition: () => Promise<boolean>, what: string) => {
  for (let i = 0; i < 100; i++) {
    if (await condition()) return;
    await page.waitForTimeout(25);
  }
  throw new Error(`Did not settle: ${what}`);
};
// Each live event carries its own cursor, counted from the fixed clock.
let liveCursor = now;
/** Tells the page that the owner's chats changed, as Core's socket does. */
const changed = (page: Page, conversationId: string | null) =>
  page.evaluate(
    ([conversationId, at, cursor]) =>
      (window as unknown as { live: { apply: (events: unknown[]) => Promise<void> } }).live.apply([
        {
          data: {
            type: "ai.invalidated",
            changeId: crypto.randomUUID(),
            conversationId,
            domains: ["conversation-list", "conversation-detail"],
            at,
          },
          cursor: `s6t.cloud-live-core.${cursor}`,
        },
      ]),
    [conversationId, new Date(now).toISOString(), ++liveCursor] as const,
  );
/** Scrolls the chat's timeline: the scrollable ancestor of its first message. */
const scrollTimeline = (page: Page, to: "top" | "end") =>
  page
    .locator(".cloud-approval-frame")
    .first()
    .evaluate((card, to) => {
      let scroller: HTMLElement | null = card.parentElement;
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY)))
        scroller = scroller.parentElement;
      if (!scroller) throw new Error("No scrolling timeline");
      scroller.scrollTop = to === "top" ? 0 : scroller.scrollHeight;
    }, to);
const focusedSentence = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    return active?.matches("[data-chat-question]") ? (active.closest("[data-chat-anchor]")?.getAttribute("data-chat-anchor") ?? "") : null;
  });

const short = (locale: Locale, key: "mail" | "del" | "routine") => question(locale, key, "Wart42", 0).short;
/** The row is 32 px everywhere; touch screens get 44 px hit areas that reach past it without changing it. */
const height = (_view: View) => 32;
/** What the row shows: one entry on a narrow chat, at most three otherwise. */
const visibleEntries = (page: Page) =>
  strip(page)
    .locator(".assistant-waiting__entry")
    .evaluateAll((buttons) =>
      buttons
        .filter((button) => button.getClientRects().length > 0)
        .map((button) => (button.textContent ?? "").replace(/\s+/g, " ").trim()),
    );
/**
 * Goes to an entry the way a person does: its chip when the row shows it, otherwise through "+n" and the list, which
 * opens as a menu, or as a sheet on a phone.
 */
const openEntry = async (page: Page, name: string | RegExp) => {
  const chip = strip(page).getByRole("button", { name });
  if ((await chip.count()) > 0 && (await chip.first().isVisible())) return chip.first().click();
  await strip(page).locator(".assistant-waiting__more:visible").click();
  await page.getByRole("menuitem", { name }).first().click();
};
const moreLabel = (page: Page) =>
  strip(page)
    .locator(".assistant-waiting__more")
    .evaluateAll((buttons) =>
      buttons.filter((button) => button.getClientRects().length > 0).map((button) => (button as HTMLElement).innerText.trim()),
    );

describe("Waiting for you", () => {
  // One pane at a time on the phone and in the panel, as in v1: a stored tab stays behind the chat, still mounted.
  for (const view of [desktop, phone, panel])
    test(`at ${view.name} a chat with a stored tab shows ${view === desktop ? "both side by side" : "only the chat"}`, async () => {
      const { page, errors, unrouted, close } = await open(view, { locale: "de", scenario: "none", tabs: true });
      try {
        const chat = page.locator('[data-k2-part="Pane"][aria-label="Chat"]');
        const tabs = page.locator('[data-k2-part="Pane"][aria-label="Offene Tabs des Chats"]');
        await chat.waitFor();
        await tabs.waitFor({ state: "attached" });
        await tabs.waitFor({ state: view === desktop ? "visible" : "hidden" });
        const composer = await page.locator(".assistant-chat-composer").boundingBox();
        expect(composer !== null && composer.y + composer.height <= view.height).toBe(true);
        expect(errors).toEqual([]);
        expect(unrouted).toEqual([]);
      } finally {
        await close();
      }
    }, 60_000);

  for (const view of [desktop, phone, panel])
    for (const theme of ["light", "dark"] as const)
      test(`3, 2 and none pending at ${view.name} in ${theme}: one row above the field, no Approve all`, async () => {
        const state: State = { locale: "de", scenario: "three" };
        const { page, errors, unrouted, close } = await open(view, state, { theme });
        try {
          await strip(page).waitFor();
          expect(await strip(page).getAttribute("aria-label")).toBe("Wartet auf dich");
          // This chat's questions first, in the order they were asked, then the other chat's with its name.
          expect(await entries(page)).toEqual([
            short("de", "mail"),
            short("de", "del"),
            `${short("de", "routine")} in Team Ops Wochenplanung`,
          ]);
          expect(await strip(page).getAttribute("data-quiet")).toBeNull();
          // Every entry is a chip that goes to its question; there is no way to answer several at once.
          expect(await strip(page).locator(".assistant-waiting__entry").count()).toBe(3);
          expect(await page.getByRole("button", { name: /alle (freigeben|bestätigen|erlauben)|approve all/i }).count()).toBe(0);
          // Narrow, one chip and "+2" for the rest. Wide, chips keep their whole sentence (13 px, regular) and what does not
          // fit beside them is counted in "+n" (v12 image 69), so the row and "+n" always add up to every entry.
          const narrow = view !== desktop;
          const visible = await visibleEntries(page);
          const more = await moreLabel(page);
          if (narrow) {
            expect(visible.length).toBe(1);
            expect(more).toEqual(["+2"]);
          } else {
            expect(visible.length).toBeGreaterThanOrEqual(2);
            expect(visible.length + Number(more[0]?.slice(1) ?? 0)).toBe(3);
            const chips = await strip(page)
              .locator(".assistant-waiting__entry")
              .evaluateAll((buttons) =>
                buttons
                  .filter((button) => button.getClientRects().length > 0)
                  .map((button) => {
                    const sentence = button.querySelector(".assistant-waiting__short")!;
                    const style = getComputedStyle(button);
                    // A sentence may fade only in a chip at its full 250 px.
                    const whole = sentence.scrollWidth <= sentence.clientWidth + 1 || button.getBoundingClientRect().width >= 249;
                    return { whole, size: style.fontSize, weight: style.fontWeight };
                  }),
              );
            for (const chip of chips) expect(chip).toEqual({ whole: true, size: "13px", weight: "400" });
          }
          // The row sits right above everything over the field (here the model notice), inside the composer's width, at
          // one fixed height, and never wraps.
          const row = await rect(page, "nav.assistant-waiting");
          const field = await rect(page, ".k2b-chat-composer");
          const column = await rect(page, ".assistant-chat-composer__column");
          expect(row.bottom).toBeLessThanOrEqual(column.top + 1);
          expect(column.top - row.bottom).toBeLessThanOrEqual(8);
          expect(row.left).toBeGreaterThanOrEqual(field.left - 1);
          expect(row.right).toBeLessThanOrEqual(field.right + 1);
          expect(row.height).toBe(height(view));
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          const composerTop = field.top;
          // Evidence for the comparison with the concept's images; the run keeps them in /tmp.
          mkdirSync("/tmp/assistant-waiting-shots", { recursive: true });
          await page.screenshot({ path: `/tmp/assistant-waiting-shots/zeile-${theme}-${view.name}.png` });
          if (narrow && theme === "light") {
            await strip(page).locator(".assistant-waiting__more:visible").click();
            await page.getByRole("menuitem").first().waitFor();
            await settled(page);
            // The list shows each entry's kind in the chip's colour.
            const colors = await page.evaluate(() => {
              const probe = document.createElement("i");
              probe.style.color = "var(--k2b-ai-accent)";
              document.querySelector(".k2b-ui")?.append(probe);
              const accent = getComputedStyle(probe).color;
              probe.remove();
              const icon = document.querySelector(".assistant-waiting__menu-entry:not(.assistant-waiting__menu-entry--attention) > i");
              return { accent, icon: icon ? getComputedStyle(icon).color : null };
            });
            expect(colors.icon).toBe(colors.accent);
            await page.screenshot({ path: `/tmp/assistant-waiting-shots/liste-${theme}-${view.name}.png` });
            await page.keyboard.press("Escape");
            await page.getByRole("menuitem").first().waitFor({ state: "detached" });
            await settled(page);
          }
          // The row lies over the timeline's free end: the timeline keeps its size whether the row is there or not.
          const timeline = () => rect(page, ".k2b-chat-timeline__viewport");
          const timelineBefore = await timeline();
          // Both chats with an open question carry the amber dot in the v2 sidebar, the other chat none.
          if (view === desktop)
            expect(
              await page
                .locator('[data-k2-part="Nav"] a.k2-ni[href*="conversation="]')
                .evaluateAll((rows) =>
                  rows.map((row) => [row.getAttribute("href"), row.querySelector(".k2-dot")?.getAttribute("data-status") ?? null]),
                ),
            ).toEqual([
              ["/app/assistant?conversation=Wart42", "warn"],
              ["/app/assistant?conversation=Tops42", "warn"],
              ["/app/assistant?conversation=Urlb42", null],
            ]);

          // Two pending: the mail was answered elsewhere; the row and the field stay where they were. This chat's one
          // question stands at its end with its answers in view, so the row shows only the other chat's (v12 3m).
          state.scenario = "two";
          await changed(page, "Wart42");
          await until(page, async () => (await entries(page)).length === 1, "one entry");
          expect(await entries(page)).toEqual([`${short("de", "routine")} in Team Ops Wochenplanung`]);
          expect(await rect(page, "nav.assistant-waiting")).toEqual(row);
          expect((await rect(page, ".k2b-chat-composer")).top).toBe(composerTop);

          // None pending: no row, as in the mockup, and nothing moves where it was.
          state.scenario = "none";
          await changed(page, null);
          await strip(page).waitFor({ state: "detached" });
          await settled(page);
          expect((await rect(page, ".k2b-chat-composer")).top).toBe(composerTop);
          expect(await timeline()).toEqual(timelineBefore);
          expect(errors).toEqual([]);
          expect(unrouted).toEqual([]);
        } finally {
          await close();
        }
      }, 60_000);

  for (const view of [desktop, phone, panel])
    test(`one question here at ${view.name}: the row keeps its place hidden while its answers are in view`, async () => {
      const { page, errors, unrouted, close } = await open(view, { locale: "de", scenario: "one" });
      try {
        await page.locator("[data-chat-answers]").first().waitFor();
        await strip(page).waitFor({ state: "attached" });
        await settle(page);
        // The chat opens at its end, where the answers are.
        expect(await strip(page).getAttribute("data-quiet")).toBe("");
        expect(await strip(page).evaluate((nav) => getComputedStyle(nav).visibility)).toBe("hidden");
        const row = await rect(page, "nav.assistant-waiting");
        const field = await rect(page, ".k2b-chat-composer");
        expect(row.height).toBe(height(view));
        // Hidden, it is out of the tab order and the accessibility tree.
        expect(await page.getByRole("navigation", { name: "Wartet auf dich" }).count()).toBe(0);

        await scrollTimeline(page, "top");
        await until(page, async () => (await strip(page).getAttribute("data-quiet")) === null, "row shows");
        expect(await strip(page).evaluate((nav) => getComputedStyle(nav).visibility)).toBe("visible");
        expect(await entries(page)).toEqual([short("de", "mail")]);
        // The reserved place: nothing moved.
        expect(await rect(page, "nav.assistant-waiting")).toEqual(row);
        expect(await rect(page, ".k2b-chat-composer")).toEqual(field);

        // The entry leads back to the question.
        await strip(page).locator(".assistant-waiting__entry").first().click();
        await until(page, async () => (await focusedSentence(page)) === "tool-mail-1", "sentence focused");
        await until(page, async () => (await strip(page).getAttribute("data-quiet")) === "", "row hides again");
        await settled(page);
        expect(await rect(page, "nav.assistant-waiting")).toEqual(row);
        expect(await rect(page, ".k2b-chat-composer")).toEqual(field);
        expect(errors).toEqual([]);
        expect(unrouted).toEqual([]);
      } finally {
        await close();
      }
    }, 60_000);

  for (const view of [desktop, phone])
    test(`a jump into another chat at ${view.name} focuses its sentence; reload and back keep the place`, async () => {
      const state: State = { locale: "de", scenario: "three" };
      const { page, errors, unrouted, close } = await open(view, state, { slowMessageDocument: true });
      try {
        await strip(page).waitFor();
        await openEntry(page, /Team Ops Wochenplanung/);
        await page.waitForURL(/\?conversation=Tops42&question=tool-routine-1$/);
        await until(page, async () => (await focusedSentence(page)) === "tool-routine-1", "sentence of the other chat focused");
        await settled(page);
        // The sentence is in view. The open chat's only question has its answers in view, so it leaves the row (v12 3m);
        // the others name their chat.
        const sentence = await rect(page, '[data-chat-anchor="tool-routine-1"] [data-chat-question]');
        expect(sentence.top).toBeGreaterThanOrEqual(0);
        expect(sentence.bottom).toBeLessThanOrEqual((await rect(page, "nav.assistant-waiting")).top);
        // Its question ends the chat, so the chat stays at its end and keeps following.
        expect(await page.getByText("Zur neuesten Nachricht").count()).toBe(0);
        const there = [`${short("de", "mail")} in Wartung Oktober`, `${short("de", "del")} in Wartung Oktober`];
        expect(await entries(page)).toEqual(there);

        await page.reload();
        await strip(page).waitFor();
        expect(new URL(page.url()).search).toBe("?conversation=Tops42&question=tool-routine-1");
        await until(page, async () => (await focusedSentence(page)) === "tool-routine-1", "sentence focused after reload");
        expect(await entries(page)).toEqual(there);

        await page.goBack();
        await page.waitForURL(/conversation=Wart42$/);
        await until(page, async () => (await entries(page))[0] === short("de", "mail"), "first chat's row");
        expect(await entries(page)).toEqual([
          short("de", "mail"),
          short("de", "del"),
          `${short("de", "routine")} in Team Ops Wochenplanung`,
        ]);

        // A jump in the open chat stays in it and lands on that sentence, also for a reload: here the earlier one, above
        // the chat's end.
        await openEntry(page, short("de", "del"));
        await until(page, async () => (await focusedSentence(page)) === "tool-del-1", "sentence in this chat focused");
        expect(new URL(page.url()).search).toBe("?conversation=Wart42&question=tool-del-1");
        await openEntry(page, short("de", "mail"));
        await until(page, async () => (await focusedSentence(page)) === "tool-mail-1", "earlier sentence focused");
        expect(new URL(page.url()).search).toBe("?conversation=Wart42&question=tool-mail-1");
        await page.reload();
        await until(page, async () => (await focusedSentence(page)) === "tool-mail-1", "earlier sentence focused after reload");
        await settled(page);
        const earlier = await rect(page, '[data-chat-anchor="tool-mail-1"] [data-chat-question]');
        expect(earlier.top).toBeGreaterThanOrEqual(0);
        expect(earlier.bottom).toBeLessThanOrEqual((await rect(page, "nav.assistant-waiting")).top);

        // A chat opened at a message: the question takes that place, so a reload does not return to the message. The
        // message document is slow, so WebKit always refuses the stream's reconnect during this goto, and
        // pageErrors() must drop that report (#1579).
        // The load keeps the page's 5 s budget on top of the document's deliberate delay.
        const refused: string[] = [];
        page.on("pageerror", (error) => {
          if (error.message.endsWith(" due to access control checks.")) refused.push(error.message);
        });
        await page.goto(`${assets.url.origin}/app/assistant?conversation=Wart42&message=3`, { timeout: 5000 + slowDocumentMs });
        // WebKit did refuse a load here, so this step still exercises what pageErrors() drops.
        if (browserName === "webkit") expect(refused).not.toEqual([]);
        await strip(page).waitFor();
        await openEntry(page, short("de", "del"));
        await until(page, async () => (await focusedSentence(page)) === "tool-del-1", "sentence focused over the message");
        expect(new URL(page.url()).search).toBe("?conversation=Wart42&question=tool-del-1");
        expect(errors).toEqual([]);
        expect(unrouted).toEqual([]);
      } finally {
        await close();
      }
    }, 60_000);

  for (const view of [desktop, phone])
    test(`at ${view.name} "To the newest message" stands above the waiting row, and the conversation never shows through it`, async () => {
      const { page, errors, unrouted, close } = await open(view, { locale: "de", scenario: "three" });
      try {
        await strip(page).waitFor();
        const pill = page.getByRole("button", { name: "Zur neuesten Nachricht" });
        // Scrolled up as a person does, again while the chat still lays out its end and follows it (WebKit, 1440).
        await until(
          page,
          async () => {
            await scrollTimeline(page, "top");
            return pill.isVisible();
          },
          "the pill shows",
        );
        await settled(page);
        const withRow = await rect(page, ".k2b-chat-timeline__latest");
        const row = await rect(page, "nav.assistant-waiting");
        // Nothing covers the pill, and the pill covers nothing of the row: no chip, no "+n", no gap between them.
        const topmost = await page.evaluate(
          ([x, y]) => document.elementFromPoint(x!, y!)?.closest(".k2b-chat-timeline__latest") !== null,
          [(withRow.left + withRow.right) / 2, withRow.top + withRow.height / 2],
        );
        expect(topmost).toBe(true);
        expect(withRow.bottom).toBeLessThanOrEqual(row.top);
        // Set ASSISTANT_SHOTS to a directory to keep a picture of the chat at this width.
        if (process.env.ASSISTANT_SHOTS) {
          mkdirSync(process.env.ASSISTANT_SHOTS, { recursive: true });
          await page.screenshot({ path: resolve(process.env.ASSISTANT_SHOTS, `latest-over-waiting-${view.name}.png`) });
        }

        // The row lies on the timeline's free end (v12 §9): from its top down to the field, the conversation scrolled
        // behind it never shows, between the chips neither. The band looks the same with the conversation hidden.
        const field = await rect(page, ".assistant-chat-composer__column");
        const band = { x: row.left, y: row.top, width: row.right - row.left, height: field.top - row.top };
        // Where the scroll stops depends on the frame's height, so a gap between two messages can lie behind the band: then
        // the next line of the conversation moves up behind it, a small scroll that keeps the pill.
        const behind = await page.evaluate((band) => {
          const content = document.querySelector(".k2b-chat-timeline__content")!;
          const lines = () => {
            const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
            const range = document.createRange();
            const boxes: DOMRect[] = [];
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              if (!node.textContent?.trim()) continue;
              range.selectNodeContents(node);
              for (const box of range.getClientRects())
                if (box.right > band.x && box.left < band.x + band.width && box.height > 0) boxes.push(box);
            }
            return boxes;
          };
          const covered = () => lines().some((box) => box.bottom > band.y && box.top < band.y + band.height);
          if (covered()) return true;
          const next = lines()
            .filter((box) => box.top >= band.y + band.height)
            .sort((a, b) => a.top - b.top)[0];
          let scroller: HTMLElement | null = content.parentElement;
          while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY)))
            scroller = scroller.parentElement;
          if (!next || !scroller) return false;
          scroller.scrollTop += Math.ceil(next.top - band.y) + 2;
          return covered();
        }, band);
        // Text of the conversation lies behind the band, so the comparison below means something.
        expect(behind).toBe(true);
        // Only what lies behind the row counts: the row itself steps out of the picture, keeping its place and the mask, so
        // the browser's text rendering of its chips, which can change with what lies under them, compares nothing.
        await page.addStyleTag({ content: "nav.assistant-waiting { visibility: hidden !important; }" });
        await settled(page);
        const shown = await page.screenshot({ clip: band });
        await page.addStyleTag({ content: ".k2b-chat-timeline__content { visibility: hidden !important; }" });
        await settled(page);
        const without = await page.screenshot({ clip: band });
        expect(shown.equals(without)).toBe(true);
        await page.evaluate(() => {
          document.querySelector("style:last-of-type")?.remove();
          document.querySelector("style:last-of-type")?.remove();
        });
        await settled(page);

        // The same place without a row: a floating control never jumps with another one.
        await page.evaluate(() => document.querySelector("nav.assistant-waiting")?.remove());
        await settled(page);
        expect(await rect(page, ".k2b-chat-timeline__latest")).toEqual(withRow);
        expect(errors).toEqual([]);
        expect(unrouted).toEqual([]);
      } finally {
        await close();
      }
    }, 60_000);

  test("a second press while the other chat opens keeps the chat it started from in the history", async () => {
    // Two entries, so the other chat's chip stands in the row beside this chat's one.
    const answer = Promise.withResolvers<void>();
    const { page, errors, unrouted, close } = await open(
      desktop,
      { locale: "de", scenario: "two" },
      { heldChat: { id: "Tops42", answer: answer.promise } },
    );
    try {
      await strip(page).waitFor();
      // By the question, since the entry drops "in Team Ops Wochenplanung" once that chat is the open one.
      const entry = strip(page).locator('[data-entry="req-routine"]');
      await entry.click();
      await entry.click();
      answer.resolve();
      await page.waitForURL(/\?conversation=Tops42&question=tool-routine-1$/);
      await until(page, async () => (await focusedSentence(page)) === "tool-routine-1", "sentence focused");
      await page.goBack();
      await page.waitForURL(/\?conversation=Wart42$/);
      expect(errors).toEqual([]);
      expect(unrouted).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test("a jump started while a reload still looks for a question that is gone keeps its focus", async () => {
    const { page, errors, unrouted, close } = await open(desktop, { locale: "de", scenario: "three" });
    try {
      await page.goto(`${assets.url.origin}/app/assistant?conversation=Wart42&question=tool-gone`);
      await strip(page).waitFor();
      // The landing looks for the gone question for 60 frames, then gives the focus to the composer.
      await strip(page).locator(".assistant-waiting__entry").nth(1).click();
      await until(page, async () => (await focusedSentence(page)) === "tool-del-1", "sentence focused");
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            let frames = 0;
            const tick = () => (++frames > 90 ? resolve() : requestAnimationFrame(tick));
            requestAnimationFrame(tick);
          }),
      );
      expect(await focusedSentence(page)).toBe("tool-del-1");
      expect(errors).toEqual([]);
      expect(unrouted).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  for (const view of [desktop, phone, panel])
    test(`the slash list at ${view.name} opens over the row without moving it or the field`, async () => {
      const { page, unrouted, close } = await open(view, { locale: "de", scenario: "three" });
      try {
        await strip(page).waitFor();
        const row = await rect(page, "nav.assistant-waiting");
        const field = await rect(page, ".k2b-chat-composer");
        // The composer's field: an approval card above it can hold a text field of its own.
        await page.locator(".k2b-chat-composer textarea").first().focus();
        await page.keyboard.type("/");
        const list = page.locator('.k2b-chat-composer-accessory[data-commands] [role="listbox"]');
        await list.waitFor();
        const box = await rect(page, '.k2b-chat-composer-accessory[data-commands] [role="listbox"]');
        // The list stands over the row's place and ends at the field.
        expect(box.bottom).toBeLessThanOrEqual(field.top + 1);
        expect(box.top).toBeLessThan(row.top);
        expect(await strip(page).evaluate((nav) => getComputedStyle(nav).visibility)).toBe("hidden");
        expect(await rect(page, "nav.assistant-waiting")).toEqual(row);
        expect(await rect(page, ".k2b-chat-composer")).toEqual(field);
        await page.keyboard.press("Escape");
        await list.waitFor({ state: "detached" });
        expect(await strip(page).evaluate((nav) => getComputedStyle(nav).visibility)).toBe("visible");
        expect(await rect(page, "nav.assistant-waiting")).toEqual(row);
        expect(unrouted).toEqual([]);
      } finally {
        await close();
      }
    }, 60_000);
});
