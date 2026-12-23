import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ContextAwareCommand } from "@k2b/cloud/browser/commands";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { ItemFilterSchema, type SpaceColumn, type SpaceItem, type SpaceItemReaction, type SpaceWormhole } from "@/contracts";
import {
  browserName,
  hoverInPlace,
  keptThrough,
  launchBrowser,
  pageErrors,
  storedCookie,
  waitInPage,
} from "../../../../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../ui/test/ssr-test-plugin";
import { kanbanBrowserPart as selectedPart } from "../../../../../test/kanban-browser";
import type { KanbanBucketInitial } from "./types";

// Where the board starts, whether the toolbar stays one row, and how a folded column takes a drop are
// layout questions, so the route renders on the server and then runs its real island bundle in a real browser,
// as the workspace page does. The island bundle resolves Solid from its root, so the scratch root sits
// inside this package's dependencies.
const packageCache = resolve(import.meta.dir, "../../../../../node_modules/.cache");
mkdirSync(packageCache, { recursive: true });
const root = mkdtempSync(join(packageCache, "spaces-kanban-browser-"));
const workspaceDir = resolve(import.meta.dir, "../workspace");
registerSsrTestPlugin({
  dev: false,
  verbose: false,
  rootDir: root,
  componentRoots: [workspaceDir, resolve(import.meta.dir, "../filter")],
});

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: KanbanFixture } = await import("./kanban-board.browser-fixture");

const ui = resolve(import.meta.dir, "../../../../../../ui/dist");
const styleEntries = [
  resolve(import.meta.dir, "../../../../styles/app.css"),
  resolve(import.meta.dir, "../../../../../../cloud/src/styles/global.css"),
];

const columns: SpaceColumn[] = [
  { id: "Col001", spaceId: "Space1", name: "To do", color: "#3b82f6", rank: "1", isDone: false },
  { id: "Col002", spaceId: "Space1", name: "In progress", color: "#f59e0b", rank: "2", isDone: false },
  { id: "Col003", spaceId: "Space1", name: "Review", color: "#8b5cf6", rank: "3", isDone: false },
  { id: "Col004", spaceId: "Space1", name: "Done", color: null, rank: "4", isDone: true },
];
const item = (id: string, columnId: string, title: string, extra: Partial<SpaceItem> = {}): SpaceItem => ({
  id,
  spaceId: "Space1",
  columnId,
  title,
  description: null,
  location: null,
  url: null,
  startsAt: null,
  endsAt: null,
  allDay: false,
  deadline: null,
  deadlineAllDay: false,
  estimatedDurationMinutes: null,
  activeBlockerCount: 0,
  priority: null,
  recurrence: null,
  recurringEventId: null,
  recurrenceId: null,
  rank: id,
  completedAt: columnId === "Col004" ? "2026-09-30T10:00:00.000Z" : null,
  createdBy: null,
  createdAt: "2026-09-20T10:00:00.000Z",
  updatedAt: new Date().toISOString(),
  assignees: [],
  tags: [],
  ...extra,
});
const me = { id: "11111111-1111-4111-8111-111111111111", kind: "user" as const, displayName: "Robin Example", avatarHash: null };
const kim = { id: "22222222-2222-4222-8222-222222222222", kind: "user" as const, displayName: "Kim Example", avatarHash: null };
const items = [
  item("Item01", "Col001", "Order banners for the spring fair", { assignees: [me], priority: "high" }),
  item("Item02", "Col001", "Ask the bakery about a stand"),
  item("Item03", "Col001", "Draft the volunteer schedule", { description: "Two shifts per day, one lead per shift." }),
  item("Item04", "Col002", "Book the stage", {
    assignees: [me, kim],
    claim: {
      id: "44444444-4444-4444-8444-444444444444",
      actor: { kind: "user", id: kim.id },
      displayName: kim.displayName,
      avatarHash: null,
      claimedAt: "2026-10-01T08:00:00.000Z",
    },
  }),
  item("Item05", "Col002", "Collect insurance quotes"),
  item("Item06", "Col003", "Proofread the flyer"),
  item("Item07", "Col004", "Reserve the town square"),
];
let claimedItem: SpaceItem | null = null;
/** The moves the case's server stored, in order: as the real route, a moved card keeps its new column and place. */
const storedMoves: Array<{ itemId: string; columnId: string; completedAt: string | null; afterItemId?: string; beforeItemId?: string }> =
  [];
const withStoredMoves = (list: SpaceItem[]) =>
  storedMoves.reduce((current, move) => {
    // A card the base board leaves out, such as a blocked or overdue one, joins it where it was moved to.
    const moved = current.find((entry) => entry.id === move.itemId) ?? allItems.find((entry) => entry.id === move.itemId);
    if (!moved) return current;
    const rest = current.filter((entry) => entry.id !== move.itemId);
    const anchor = rest.findIndex((entry) =>
      move.afterItemId
        ? entry.id === move.afterItemId
        : move.beforeItemId
          ? entry.id === move.beforeItemId
          : entry.columnId === move.columnId,
    );
    rest.splice(anchor < 0 ? rest.length : anchor + (move.afterItemId ? 1 : 0), 0, {
      ...moved,
      columnId: move.columnId,
      completedAt: move.completedAt,
    });
    return rest;
  }, list);
const bucketsFor = (filter?: (entry: SpaceItem) => boolean): KanbanBucketInitial[] =>
  columns.map((column) => {
    const all = withStoredMoves(items.map((entry) => (entry.id === claimedItem?.id ? claimedItem : entry))).filter(
      (entry) => entry.columnId === column.id,
    );
    const shown = filter ? all.filter(filter) : all;
    return {
      key: `column:${column.id}`,
      label: column.name,
      color: column.color,
      kind: "column",
      columnId: column.id,
      isDone: column.isDone,
      items: shown,
      page: 1,
      totalPages: shown.length > 0 ? 1 : 0,
      total: shown.length,
      ...(filter ? { unfilteredTotal: all.length } : {}),
    };
  });
const unfiltered = () => bucketsFor();

// A board with both automatic columns: Blocked after "To do", Overdue before "Done".
const yesterday = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
const waiting = [
  item("Item08", "Col001", "Hang the signs", { activeBlockerCount: 1 }),
  item("Item09", "Col002", "Pay the deposit", { deadline: yesterday }),
  item("Item10", "Col003", "Print the badges", { activeBlockerCount: 2, deadline: yesterday }),
];
const allItems = [...items, ...waiting];
const isBlocked = (entry: SpaceItem) => !entry.completedAt && entry.activeBlockerCount > 0;
const isOverdue = (entry: SpaceItem) => !entry.completedAt && entry.deadline !== null && !isBlocked(entry);
const bucket = (
  base: Pick<KanbanBucketInitial, "key" | "label" | "color" | "kind" | "columnId" | "isDone">,
  shown: SpaceItem[],
): KanbanBucketInitial => ({ ...base, items: shown, page: 1, totalPages: shown.length > 0 ? 1 : 0, total: shown.length });
const statusBucket = (column: SpaceColumn) =>
  bucket(
    { key: `column:${column.id}`, label: column.name, color: column.color, kind: "column", columnId: column.id, isDone: column.isDone },
    withStoredMoves(allItems).filter((entry) => entry.columnId === column.id && !isBlocked(entry) && !isOverdue(entry)),
  );
const blockedBucket = (label: string) =>
  bucket(
    { key: "virtual:blocked", label, color: null, kind: "blocked", columnId: null, isDone: false },
    withStoredMoves(allItems).filter(isBlocked),
  );
const overdueBucket = (label: string) =>
  bucket(
    { key: "virtual:overdue", label, color: null, kind: "overdue", columnId: null, isDone: false },
    withStoredMoves(allItems).filter(isOverdue),
  );
const withAutomaticColumns = (locale: "en" | "de" = "en") => [
  statusBucket(columns[0]!),
  blockedBucket(locale === "de" ? "Blockiert" : "Blocked"),
  statusBucket(columns[1]!),
  statusBucket(columns[2]!),
  overdueBucket(locale === "de" ? "Überfällig" : "Overdue"),
  statusBucket(columns[3]!),
];
// A Wormhole to another Space; the board shows the Wormholes section after the last column.
const wormhole: SpaceWormhole = {
  id: "Worm01",
  sourceSpaceId: "Space1",
  color: "#10b981",
  rank: "1",
  target: {
    spaceId: "Space2",
    spaceName: "Fair logistics",
    spaceColor: "#10b981",
    columnId: "Col101",
    columnName: "Inbox",
    columnIsDone: false,
  },
  createdAt: "2026-09-20T10:00:00.000Z",
  updatedAt: "2026-09-20T10:00:00.000Z",
};
const assignedToMe = () =>
  bucketsFor((entry) => entry.assignees?.some((assignee) => assignee.kind === "user" && assignee.id === me.id) ?? false);

type Scenario = {
  now?: string;
  locale: "en" | "de";
  query?: string;
  folded?: string[];
  /** The person has made no fold choice yet (no list in the settings cookie): the board folds its done columns. */
  noFoldChoice?: boolean;
  buckets?: KanbanBucketInitial[];
  canWrite?: boolean;
  wormholes?: SpaceWormhole[];
  /** Column reloads answer with these buckets and the reactions saved so far, as the real route reads them. */
  served?: boolean;
};
const serverBody = (scenario: Scenario) => {
  if (scenario.now) setSystemTime(new Date(scenario.now));
  try {
    return renderToString(() =>
      createComponent(KanbanFixture, {
        locale: scenario.locale,
        spaceId: "Space1",
        baseUrl: `/app/spaces/Space1${scenario.query ?? ""}`,
        columns,
        tags: [{ id: "Tag001", spaceId: "Space1", name: "Logistics", color: "#0ea5e9" }],
        wormholes: scenario.wormholes ?? [],
        initialBuckets: scenario.buckets ?? unfiltered(),
        // an explicit choice, nothing folded, unless the case says the person has made none yet
        foldedColumns: scenario.noFoldChoice ? undefined : (scenario.folded ?? []),
        selectedItemId: "",
        canWrite: scenario.canWrite ?? true,
        currentUserId: me.id,
      }),
    );
  } finally {
    if (scenario.now) setSystemTime();
  }
};

let css = "";
let server: ReturnType<typeof Bun.serve>;
const pages = new Map<string, string>();
const moves: unknown[] = [];
const filterRequests: unknown[] = [];
const columnOrders: unknown[] = [];
const reactionRequests: Array<{ method: string; item: string; emoji: string }> = [];
const reactionSummaries = new Map<string, SpaceItemReaction[]>();
let servedBuckets: KanbanBucketInitial[] | null = null;
let browser: Browser;

beforeAll(async () => {
  const built = await Promise.all(styleEntries.map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })));
  for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  css = [
    "@layer properties, theme, base, components, utilities;",
    ...(await Promise.all(built.map((build) => build.outputs[0]!.text()))),
  ].join("\n");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/_ssr/")) return new Response(Bun.file(join(root, url.pathname)));
      if (url.pathname.startsWith("/ui/")) return new Response(Bun.file(join(ui, url.pathname.slice(4))));
      if (url.pathname === "/api/spaces/Space1/items/Item01/claim" && request.method === "POST") {
        const { claimId } = await request.json();
        claimedItem = {
          ...items[0]!,
          claim: {
            id: claimId,
            actor: { kind: "user", id: me.id },
            displayName: me.displayName,
            avatarHash: null,
            claimedAt: "2026-10-02T08:00:00.000Z",
          },
        };
        return Response.json(claimedItem);
      }
      const reactionRoute = /^\/api\/spaces\/Space1\/items\/(\w+)\/reactions\/([^/]+)$/.exec(url.pathname);
      if (reactionRoute && (request.method === "PUT" || request.method === "DELETE")) {
        const itemId = reactionRoute[1]!;
        const emoji = decodeURIComponent(reactionRoute[2]!);
        reactionRequests.push({ method: request.method, item: itemId, emoji });
        const current = reactionSummaries.get(itemId) ?? [];
        const found = current.find((entry) => entry.emoji === emoji);
        const own = request.method === "PUT";
        const count = (found?.count ?? 0) + Number(own) - Number(found?.own ?? false);
        const reactions = found
          ? current.flatMap((entry) => (entry.emoji !== emoji ? [entry] : count > 0 ? [{ ...entry, own, count }] : []))
          : own
            ? [...current, { emoji, count: 1, own: true, people: [] }]
            : current;
        reactionSummaries.set(itemId, reactions);
        return Response.json({ reactions });
      }
      const move = /^\/api\/spaces\/Space1\/items\/(\w+)\/move$/.exec(url.pathname);
      if (move && request.method === "POST") {
        const body = (await request.json()) as { columnId: string; completed?: boolean; afterItemId?: string; beforeItemId?: string };
        moves.push(body);
        // As the real route: completion changes only when the request asks for it.
        const moved = [...allItems, ...reactionScenario().buckets!.flatMap((entry) => entry.items)].find((entry) => entry.id === move[1])!;
        const completedAt = body.completed === undefined ? moved.completedAt : body.completed ? new Date().toISOString() : null;
        // As the real route: a write response carries no reactions.
        const { reactions: _reactions, ...written } = moved;
        storedMoves.push({
          itemId: moved.id,
          columnId: body.columnId,
          completedAt,
          afterItemId: body.afterItemId,
          beforeItemId: body.beforeItemId,
        });
        return Response.json({ ...written, columnId: body.columnId, completedAt });
      }
      if (url.pathname === "/api/spaces/Space1/items/filter") {
        // As strict as the real route: the schema answers 400, a tag the Space does not have 404.
        const parsed = ItemFilterSchema.safeParse(await request.json());
        filterRequests.push(parsed.success ? parsed.data : null);
        if (!parsed.success) return Response.json({ message: "Invalid filter" }, { status: 400 });
        if (parsed.data.tagIds?.some((tagId) => tagId !== "Tag001")) return Response.json({ message: "Tag not found" }, { status: 404 });
        if (servedBuckets) {
          const key = parsed.data.overdue
            ? "virtual:overdue"
            : parsed.data.blocked
              ? "virtual:blocked"
              : `column:${parsed.data.columnIds?.[0]}`;
          const served = servedBuckets.find((entry) => entry.key === key);
          const found = served?.items.map((task) => ({ ...task, reactions: reactionSummaries.get(task.id) ?? [] })) ?? [];
          return Response.json({ items: found, total: found.length, page: 1, pageSize: 30, totalPages: found.length > 0 ? 1 : 0 });
        }
        // A board with automatic columns asks for them by flag; a status column then leaves their tasks out.
        const automatic = parsed.data.blocked !== undefined || parsed.data.overdue !== undefined;
        const found = automatic
          ? parsed.data.blocked
            ? blockedBucket("Blocked")
            : parsed.data.overdue
              ? overdueBucket("Overdue")
              : statusBucket(columns.find((column) => column.id === parsed.data.columnIds?.[0])!)
          : unfiltered().find((entry) => entry.columnId === parsed.data.columnIds?.[0])!;
        return Response.json({ items: found.items, total: found.total, page: 1, pageSize: 30, totalPages: found.totalPages });
      }
      if (url.pathname === "/api/spaces/Space1/columns/order" && request.method === "PUT") {
        columnOrders.push(await request.json());
        return Response.json({ message: "Columns reordered" });
      }
      if (url.pathname === "/api/spaces/workspace/view") {
        const href = new URL(url.searchParams.get("href") ?? "", url.origin);
        const buckets = href.searchParams.get("assignedTo") === "me" ? assignedToMe() : unfiltered();
        return Response.json({ kind: "kanban", buckets, wormholes: [] });
      }
      const html = pages.get(url.searchParams.get("case") ?? "");
      return html
        ? new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } })
        : new Response("Not found", { status: 404 });
    },
  });
  browser = await launchBrowser();
}, 120_000);

/** The page errors of each page the current case opened; a case passes only when none of its pages broke. */
const pageErrorLists: string[][] = [];
afterEach(() => {
  const errors = pageErrorLists.flat();
  pageErrorLists.length = 0;
  storedMoves.length = 0;
  expect(errors).toEqual([]);
});
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

type PointerEnvironment = { hover: string; "any-hover": string; pointer: string; "any-pointer": readonly string[] };
const tabletWithMouse: PointerEnvironment = { hover: "none", "any-hover": "hover", pointer: "coarse", "any-pointer": ["coarse", "fine"] };

// Neither engine emulates a touch primary pointer with a hovering secondary one, so the stylesheet answers the
// pointer media queries itself, as in @k2b/ui's row-action-reveal browser test.
const pointerCss = (source: string, environment: PointerEnvironment) =>
  source.replace(/\((hover|any-hover|pointer|any-pointer)\s*:\s*(hover|none|fine|coarse)\)/g, (_, feature: string, value: string) => {
    const matches =
      feature === "any-pointer"
        ? environment["any-pointer"].some((pointer) => pointer === value)
        : feature === "hover"
          ? environment.hover === value
          : feature === "any-hover"
            ? environment["any-hover"] === value
            : environment.pointer === value;
    return matches ? "(min-width:0)" : "(max-width:0)";
  });

const pageHtml = (scenario: Scenario, theme: "light" | "dark", pointer?: PointerEnvironment) =>
  `<!doctype html><html lang="${scenario.locale}" class="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<link rel="stylesheet" href="/ui/onest.css"><link rel="stylesheet" href="/ui/tabler.css"><style>${pointer ? pointerCss(css, pointer) : css}</style>` +
  "<style>solid-client,solid-island{display:contents}</style></head>" +
  // The page as the Space page draws it: the v2 workspace fills the window.
  `<body class="k2b-ui" style="margin:0"><main class="k2-ui" data-k2-host-navigation style="display:flex;flex-direction:column;height:100dvh;box-sizing:border-box">${serverBody(scenario)}</main>` +
  `<script type="module">document.querySelectorAll('solid-island').forEach((e)=>import('/_ssr/'+e.dataset.id+'.js'))</script></body></html>`;

let caseCounter = 0;
type View = { width: number; height: number; touch: boolean };
const phone: View = { width: 390, height: 844, touch: true };
const tablet: View = { width: 820, height: 1180, touch: true };
const iPadLandscape: View = { width: 1180, height: 820, touch: true };
const desktop: View = { width: 1280, height: 800, touch: false };

const open = async (
  view: View,
  scenario: Scenario,
  options: { javaScript?: boolean; theme?: "light" | "dark"; pointer?: PointerEnvironment } = {},
) => {
  const id = `case${++caseCounter}`;
  for (const entry of scenario.buckets ?? []) {
    for (const task of entry.items) reactionSummaries.set(task.id, task.reactions ?? []);
  }
  servedBuckets = scenario.served ? (scenario.buckets ?? null) : null;
  pages.set(id, pageHtml(scenario, options.theme ?? "light", options.pointer));
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    isMobile: view.touch,
    hasTouch: view.touch,
    javaScriptEnabled: options.javaScript ?? true,
  });
  const page = await context.newPage();
  // v2 `announce` keeps only its latest news in the page's region; the case records every news it said.
  await page.addInitScript(() => {
    const said: string[] = [];
    Reflect.set(window, "__news", said);
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (node instanceof HTMLElement && node.parentElement?.matches('[data-k2-news="polite"]')) said.push(node.textContent ?? "");
    }).observe(document, { childList: true, subtree: true });
  });
  // Every page of a case reports its errors; the case fails after it when one broke (see afterEach).
  pageErrorLists.push(pageErrors(page));
  if (scenario.now) await page.clock.setFixedTime(new Date(scenario.now));
  await page.goto(`${server.url}app/spaces/Space1?case=${id}${scenario.query ? `&${scenario.query.slice(1)}` : ""}`);
  await page.evaluate(() => window.document.fonts.ready);
  if (options.javaScript ?? true) await rendered(page);
  return page;
};
/**
 * The island has replaced the server markup: a column's fold control answers a click (Solid's delegated handler). A
 * miss names the island modules that failed, were refused or are still loading, and the page's errors (#1016).
 */
const rendered = (page: Page) =>
  waitInPage(
    page,
    "the Kanban island rendered",
    () =>
      Boolean(
        (document.querySelector("[data-spaces-kanban-fold] button, button[data-spaces-kanban-fold]") as { $$click?: unknown } | null)
          ?.$$click,
      ),
    () => pageErrors(page),
    { timeout: 15_000 },
  );

const layout = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element | null) => {
      const rect = element!.getBoundingClientRect();
      return { left: Math.round(rect.left), top: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) };
    };
    const board = window.document.querySelector('[role="region"]')!;
    return {
      toolbar: box(window.document.querySelector('[data-k2-part="FilterBar"]')),
      board: box(board),
      boardScroll: { width: board.scrollWidth, client: board.clientWidth },
      documentScroll: { width: window.document.documentElement.scrollWidth, client: window.document.documentElement.clientWidth },
      columns: Array.from(board.querySelectorAll("section")).map(box),
      cards: Array.from(board.querySelectorAll("article")).map(box),
      /** How far a card's title sits below the card's top edge; its corner buttons must not push it down. */
      titleOffset: Math.round(
        board.querySelector("article p")!.getBoundingClientRect().top - board.querySelector("article")!.getBoundingClientRect().top,
      ),
    };
  });

/** Drags with the mouse in small steps, as a person does, and releases over the target's center. */
const drag = async (page: Page, from: { x: number; y: number; width: number; height: number }, to: { x: number; y: number }) => {
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  for (let step = 1; step <= 12; step++) {
    await page.mouse.move(
      from.x + from.width / 2 + ((to.x - from.x - from.width / 2) * step) / 12,
      from.y + from.height / 2 + ((to.y - from.y - from.height / 2) * step) / 12,
    );
  }
};
/** A finger's pointer event, dispatched in the page: Playwright drives WebKit's touch input only as a whole tap. */
const touchPointer = (
  locator: ReturnType<Page["locator"]>,
  type: "pointerdown" | "pointermove" | "pointerup",
  pointerId: number,
  point: { x: number; y: number },
) =>
  locator.evaluate(
    (element, { type, pointerId, point }) =>
      element.dispatchEvent(
        new PointerEvent(type, {
          pointerType: "touch",
          pointerId,
          isPrimary: true,
          button: type === "pointermove" ? -1 : 0,
          bubbles: true,
          cancelable: true,
          clientX: point.x,
          clientY: point.y,
        }),
      ),
    { type, pointerId, point },
  );
/** Whether the board kept a finger's move from scrolling it; the board reads no touch data, so a plain event will do. */
const touchMovePrevented = (locator: ReturnType<Page["locator"]>) =>
  locator.evaluate((element) => {
    const event = new Event("touchmove", { bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  });
const center = async (locator: ReturnType<Page["locator"]>) => {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const cardHandle = async (page: Page, title: string) => {
  const card = page.locator("article").filter({ hasText: title });
  await hoverInPlace(card);
  return (await card.locator("[data-dnd-card-handle]").boundingBox())!;
};
const columnTitles = (page: Page) =>
  page
    .locator('[role="region"] section[data-spaces-kanban-column] h3')
    .evaluateAll((titles) => titles.map((title) => title.firstChild?.textContent ?? ""));
/** What the drag-and-drop live regions last told screen readers. */
const dragAnnouncements = (page: Page) => page.locator('body > [role="status"][aria-live="polite"]').allTextContents();
/** Everything the board said politely so far, in order (v2 `announce`, recorded by `open`). */
const announcements = (page: Page) => page.evaluate(() => [...(Reflect.get(window, "__news") as string[])]);
const waitForAnnouncement = async (page: Page, text: string) => {
  await page.waitForFunction((text) => (Reflect.get(window, "__news") as string[]).includes(text), text);
  expect(await announcements(page)).toContain(text);
};
const focusedGrip = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("data-spaces-kanban-grip"));
const waitForGripFocus = async (page: Page, itemId: string) => {
  await page.waitForFunction((id) => document.activeElement?.getAttribute("data-spaces-kanban-grip") === id, itemId);
  expect(await focusedGrip(page)).toBe(itemId);
};
/** The toast rail; the live region repeats each toast's text for screen readers. */
const notifications = (page: Page, locale: "en" | "de" = "en") =>
  page.getByRole("region", { name: locale === "de" ? "Benachrichtigungen" : "Notifications" });
const cardsIn = (page: Page, key: string) =>
  page
    .locator(`[data-spaces-kanban-column="${key}"] [data-spaces-kanban-card]`)
    .evaluateAll((cards) => cards.map((card) => (card as HTMLElement).dataset.itemId));

/** Card lift state is shared by keyboard pick-up and touch hold. */
const liftedCards = (page: Page) =>
  page
    .locator('[role="region"] article[data-spaces-kanban-card-state="held"] [data-spaces-kanban-card]')
    .evaluateAll((cards) => cards.map((card) => card.getAttribute("data-item-id")));

/** Wait until exactly these cards are held, without depending on the ring's paint or transition. */
const waitForLiftedCards = (page: Page, ids: string[]) =>
  page.waitForFunction((expected) => {
    const lifted = Array.from(
      document.querySelectorAll('[role="region"] article[data-spaces-kanban-card-state="held"] [data-spaces-kanban-card]'),
    ).map((card) => card.getAttribute("data-item-id"));
    return lifted.join() === expected.join();
  }, ids);

const waitForCards = (page: Page, key: string, ids: string[]) =>
  page.waitForFunction(
    ([column, expected]) =>
      Array.from(
        document.querySelectorAll<HTMLElement>(`[data-spaces-kanban-column="${column}"] [data-spaces-kanban-card]`),
        (card) => card.dataset.itemId,
      ).join() === expected.join(),
    [key, ids] as const,
  );

const cardControls = (page: Page, title: string) =>
  page
    .locator("article")
    .filter({ hasText: title })
    .evaluate((article) => {
      const box = (element: Element) => {
        const { x, y, width, height, top, right } = element.getBoundingClientRect();
        return { x, y, width, height, top, right };
      };
      const control = (selector: string) => {
        const button = article.querySelector(selector);
        if (!button) throw new Error(`Missing card control: ${selector}`);
        let opacity = 1;
        for (let node: Element | null = button; node; node = node === article ? null : node.parentElement) {
          opacity *= Number(getComputedStyle(node).opacity);
        }
        const rect = box(button);
        const horizontalReach = (44 - rect.width) / 2 - 2;
        const verticalReach = (44 - rect.height) / 2 - 2;
        const hits = (x: number, y: number) => document.elementFromPoint(x, y)?.closest(selector) === button;
        const centerX = rect.x + rect.width / 2;
        return {
          opacity,
          cursor: getComputedStyle(button).cursor,
          box: rect,
          horizontalReach,
          verticalReach,
          leftHit: hits(rect.x - horizontalReach, rect.y + rect.height / 2),
          topHit: hits(centerX, rect.y - verticalReach),
          // On a one-line card the grip sits right above the claim button: each keeps the strip next to its own box.
          bottomHit: hits(centerX, rect.y + rect.height + verticalReach),
          bottomEdgeHit: hits(centerX, rect.y + rect.height - 1),
        };
      };
      const link = article.querySelector("[data-spaces-kanban-card]")!;
      const linkBox = link.getBoundingClientRect();
      const firstLine = article.querySelector("p")!.getBoundingClientRect();
      return {
        // The last pixel the title's first line can reach still opens the item.
        textEndHit:
          document
            .elementFromPoint(linkBox.right - Number.parseFloat(getComputedStyle(link).paddingRight) - 1, firstLine.top + 2)
            ?.closest("[data-spaces-kanban-card]") === link,
        article: box(article),
        border: {
          top: Number.parseFloat(getComputedStyle(article).borderTopWidth),
          right: Number.parseFloat(getComputedStyle(article).borderRightWidth),
        },
        grip: control("[data-dnd-card-handle]"),
        claim: control("[data-spaces-claim-action]"),
      };
    });
/** Hover and focus fade the controls in; wait until the fade has finished. */
const settled = (page: Page) =>
  page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.timeline === document.timeline)
        .map((animation) => animation.finished),
    ),
  );
const expectGripBox = (state: Awaited<ReturnType<typeof cardControls>>) => {
  expect([state.grip.box.width, state.grip.box.height]).toEqual([20, 20]);
  // Absolute offsets start inside the article's border.
  expect(state.article.right - state.border.right - state.grip.box.right).toBe(6);
  expect(state.grip.box.top - state.article.top - state.border.top).toBe(6);
};
const expectHitArea = (control: Awaited<ReturnType<typeof cardControls>>["grip"]) => {
  expect(control.horizontalReach).toBeGreaterThanOrEqual(6);
  expect(control.verticalReach).toBeGreaterThanOrEqual(6);
  expect(control.leftHit).toBe(true);
  expect(control.topHit).toBe(true);
  expect(control.bottomHit).toBe(true);
  expect(control.bottomEdgeHit).toBe(true);
};

/** The claim is a v2 button in v2's small place (`Tools`, 28 px) at the card's bottom-right corner, 4 px in. */
const expectClaimBox = (state: Awaited<ReturnType<typeof cardControls>>) => {
  expect([state.claim.box.width, state.claim.box.height]).toEqual([28, 28]);
  expect(Math.round(state.article.right - state.claim.box.right)).toBe(4);
  expect(state.claim.bottomEdgeHit).toBe(true);
};

// Each `kanban-*.browser.test.ts` runs one part in a child process of its own, so every part keeps its own budget
// (#3026). Run directly, the suite runs every part.
const parts = ["board", "keyboard", "head", "columns", "cards"] as const;
export type KanbanPart = (typeof parts)[number];
if (selectedPart !== undefined && !parts.some((part) => part === selectedPart))
  throw new Error(`Unknown SPACES_KANBAN_PART "${selectedPart}"; expected one of ${parts.join(", ")}`);
const describePart = (part: KanbanPart, title: string, define: () => void) => {
  if (selectedPart === undefined || selectedPart === part) describe(title, define);
};

describePart("board", "Spaces Kanban board in a browser", () => {
  for (const [name, view] of [
    ["phone", phone],
    ["tablet", tablet],
  ] as const) {
    test(`${name}: claims stay in the detail, the grip shows on focus, and text still opens the item`, async () => {
      const page = await open(view, { locale: "en" });
      try {
        // A finger sees the people; claiming happens in the detail. Holding the card itself lifts it.
        const rest = await cardControls(page, "Ask the bakery about a stand");
        expect(rest.grip.opacity).toBe(0);
        expect(rest.claim.box.width).toBe(0);
        await page.locator('[data-item-id="Item02"]').focus();
        await settled(page);
        const state = await cardControls(page, "Ask the bakery about a stand");
        expect(state.grip.opacity).toBe(1);
        expect(state.claim.box.width).toBe(0);
        expectGripBox(state);
        expectHitArea(state.grip);
        expect(state.textEndHit).toBe(true);
        // A finger that lands just below the grip, as for a long-press, must not claim the task for everyone.
        const claims: string[] = [];
        page.on("request", (request) => {
          if (request.url().endsWith("/claim")) claims.push(request.url());
        });
        await page.touchscreen.tap(
          state.grip.box.x + state.grip.box.width / 2,
          state.grip.box.y + state.grip.box.height + state.grip.verticalReach,
        );
        await page.waitForTimeout(100);
        expect(claims).toEqual([]);
        // Without the fixture's case parameter the item link differs from the page only in its item, so it opens in place.
        await page.evaluate(() => history.replaceState(null, "", window.location.pathname));
        const opening = page.evaluate(
          () =>
            new Promise<string>((resolve) => {
              window.addEventListener(
                "spaces-detail-navigation",
                (event) => {
                  if (!(event instanceof CustomEvent)) return;
                  const detail: unknown = event.detail;
                  if (typeof detail === "object" && detail !== null && "href" in detail && typeof detail.href === "string")
                    resolve(detail.href);
                },
                { once: true },
              );
            }),
        );
        const text = await center(page.locator('[data-item-id="Item01"] p').first());
        await page.touchscreen.tap(text.x, text.y);
        expect(new URL(await opening, page.url()).searchParams.get("item")).toBe("Item01");
      } finally {
        await page.context().close();
      }
    }, 30_000);
  }

  test("desktop: card controls reveal on hover and focus while my release control stays visible", async () => {
    const buckets = unfiltered().map((entry) => ({
      ...entry,
      items: entry.items.map((task) =>
        task.id === "Item05"
          ? {
              ...task,
              claim: {
                id: "55555555-5555-4555-8555-555555555555",
                actor: { kind: "user" as const, id: me.id },
                displayName: me.displayName,
                avatarHash: null,
                claimedAt: "2026-10-01T08:00:00.000Z",
              },
            }
          : task,
      ),
    }));
    const page = await open(desktop, { locale: "en", buckets });
    try {
      const card = page.locator("article").filter({ hasText: "Ask the bakery about a stand" });
      const rest = await cardControls(page, "Ask the bakery about a stand");
      expect([rest.grip.opacity, rest.claim.opacity]).toEqual([0, 0]);
      expect(rest.grip.cursor).toBe("grab");
      const released = await cardControls(page, "Collect insurance quotes");
      expect(released.claim.opacity).toBe(1);
      expect(await page.locator('[data-spaces-claim-action="release"]').count()).toBe(1);
      await hoverInPlace(card);
      await settled(page);
      const hovered = await cardControls(page, "Ask the bakery about a stand");
      expect([hovered.grip.opacity, hovered.claim.opacity]).toEqual([1, 1]);
      await page.mouse.move(1279, 799);
      await settled(page);
      const parked = await cardControls(page, "Ask the bakery about a stand");
      expect([parked.grip.opacity, parked.claim.opacity]).toEqual([0, 0]);
      await card.locator("[data-spaces-kanban-card]").focus();
      await settled(page);
      const focused = await cardControls(page, "Ask the bakery about a stand");
      expect([focused.grip.opacity, focused.claim.opacity]).toEqual([1, 1]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("tablet with mouse: card controls reveal on focus and keep coarse-pointer hit areas", async () => {
    const page = await open(tablet, { locale: "en" }, { pointer: tabletWithMouse });
    try {
      const rest = await cardControls(page, "Ask the bakery about a stand");
      expect([rest.grip.opacity, rest.claim.opacity]).toEqual([0, 0]);
      await page.locator('[data-item-id="Item02"]').focus();
      await settled(page);
      const focused = await cardControls(page, "Ask the bakery about a stand");
      expect([focused.grip.opacity, focused.claim.opacity]).toEqual([1, 1]);
      expectGripBox(focused);
      expectHitArea(focused.grip);
      expectClaimBox(focused);
      expectHitArea(focused.claim);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  for (const [name, view] of [
    ["iPad portrait", tablet],
    ["iPad landscape", iPadLandscape],
  ] as const) {
    test.skipIf(browserName === "webkit")(
      `${name}: holding a card's title lifts it and dragging moves it to In progress without selecting text`,
      async () => {
        const page = await open(view, { locale: "en" });
        try {
          moves.splice(0);
          await page.evaluate(() => {
            document.body.dataset.contextMenus = "";
            window.addEventListener("contextmenu", (event) => {
              document.body.dataset.contextMenus += event.defaultPrevented ? "1" : "0";
            });
          });
          const from = await center(page.locator('[data-item-id="Item02"] p').first());
          const to = await center(page.locator('[data-spaces-kanban-column="column:Col002"] article').first());
          const before = await layout(page);
          const cdp = await page.context().newCDPSession(page);
          await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
          await waitForLiftedCards(page, ["Item02"]);
          expect(await liftedCards(page)).toEqual(["Item02"]);
          expect(await layout(page)).toEqual(before);
          for (let step = 1; step <= 20; step++) {
            await cdp.send("Input.dispatchTouchEvent", {
              type: "touchMove",
              touchPoints: [{ x: from.x + ((to.x - from.x) * step) / 20, y: from.y + ((to.y - from.y) * step) / 20 }],
            });
            await page.waitForTimeout(16);
          }
          const saved = page.waitForResponse((response) => response.url().endsWith("/items/Item02/move"));
          await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await saved;
          expect(moves).toContainEqual(expect.objectContaining({ columnId: "Col002" }));
          await page.waitForSelector('[data-spaces-kanban-column="column:Col002"] [data-item-id="Item02"]');
          expect(await cardsIn(page, "column:Col002")).toContain("Item02");
          expect(await liftedCards(page)).toEqual([]);
          expect(await page.evaluate(() => document.getSelection()?.toString())).toBe("");
          expect(await page.locator("body").getAttribute("data-context-menus")).not.toContain("0");
        } finally {
          await page.context().close();
        }
      },
      30_000,
    );
  }

  test.skipIf(browserName === "webkit")(
    "iPad portrait: a quick swipe on a card body scrolls the board without lifting or moving a card",
    async () => {
      const page = await open(tablet, { locale: "en" });
      try {
        moves.splice(0);
        const board = page.locator('[role="region"]');
        await board.evaluate((element) => {
          element.scrollLeft = 100;
        });
        const from = await center(page.locator('[data-item-id="Item04"] p').first());
        await page.evaluate(() => {
          window.addEventListener("pointerdown", (event) => {
            const link = event.target instanceof Element ? event.target.closest("[data-spaces-kanban-card]") : null;
            document.body.dataset.touchPressAccepted = String(link?.hasAttribute("data-spaces-kanban-touch-press"));
          });
        });
        const cdp = await page.context().newCDPSession(page);
        const started = cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
        const swiped = cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x - 24, y: from.y }] });
        await Promise.all([started, swiped]);
        // The card body is accepted only for this finger press, before it becomes a swipe.
        expect(await page.locator("body").getAttribute("data-touch-press-accepted")).toBe("true");
        for (let step = 2; step <= 15; step++) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x - 24 * step, y: from.y }] });
          await page.waitForTimeout(16);
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.waitForTimeout(400);
        expect(await board.evaluate((element) => element.scrollLeft)).toBeGreaterThanOrEqual(100);
        expect(moves).toEqual([]);
        expect(await liftedCards(page)).toEqual([]);
        expect(await page.evaluate(() => document.getSelection()?.toString())).toBe("");
      } finally {
        await page.context().close();
      }
    },
    30_000,
  );

  test.skipIf(browserName === "webkit")(
    "iPad portrait: releasing a held card without moving opens nothing and prevents the touch context menu",
    async () => {
      const page = await open(tablet, { locale: "en" });
      try {
        moves.splice(0);
        await page.evaluate(() => {
          history.replaceState(null, "", window.location.pathname);
          document.body.dataset.openedCard = "false";
          document.body.dataset.contextMenus = "";
          window.addEventListener("spaces-detail-navigation", () => {
            document.body.dataset.openedCard = "true";
          });
          window.addEventListener("contextmenu", (event) => {
            document.body.dataset.contextMenus += event.defaultPrevented ? "1" : "0";
          });
        });
        const from = await center(page.locator('[data-item-id="Item02"] p').first());
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
        await waitForLiftedCards(page, ["Item02"]);
        expect(await liftedCards(page)).toEqual(["Item02"]);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.waitForTimeout(300);
        expect(moves).toEqual([]);
        expect(await page.locator("body").getAttribute("data-opened-card")).toBe("false");
        expect(await liftedCards(page)).toEqual([]);
        expect(await page.evaluate(() => document.getSelection()?.toString())).toBe("");
        expect(await page.locator("body").getAttribute("data-context-menus")).not.toContain("0");
      } finally {
        await page.context().close();
      }
    },
    30_000,
  );

  // WebKit takes no finger moves from Playwright, so this drives the board's pointer logic with events dispatched in the page.
  test("iPad landscape: a held card keeps the finger from scrolling and moves, while an early swipe stays a scroll", async () => {
    const page = await open(iPadLandscape, { locale: "en" });
    try {
      moves.splice(0);
      // Both events run together so a protocol delay cannot turn the swipe into a hold.
      const next = page.locator('[data-item-id="Item01"] p').first();
      const start = await center(next);
      await next.evaluate((element, start) => {
        for (const type of ["pointerdown", "pointermove"]) {
          element.dispatchEvent(
            new PointerEvent(type, {
              pointerType: "touch",
              pointerId: 8,
              isPrimary: true,
              button: type === "pointermove" ? -1 : 0,
              bubbles: true,
              cancelable: true,
              clientX: start.x + (type === "pointermove" ? 20 : 0),
              clientY: start.y,
            }),
          );
        }
      }, start);
      expect(await touchMovePrevented(next)).toBe(false);
      await page.waitForTimeout(400);
      expect(await liftedCards(page)).toEqual([]);
      await touchPointer(next, "pointermove", 8, { x: start.x + 200, y: start.y });
      await touchPointer(next, "pointerup", 8, { x: start.x + 200, y: start.y });
      await page.waitForTimeout(100);
      expect(moves).toEqual([]);
      expect(await page.evaluate(() => document.getSelection()?.toString())).toBe("");

      // The swipe runs first: the drop moves this card to another column.
      const title = page.locator('[data-item-id="Item02"] p').first();
      const from = await center(title);
      const to = await center(page.locator('[data-spaces-kanban-column="column:Col002"] article').first());
      await touchPointer(title, "pointerdown", 7, from);
      await waitForLiftedCards(page, ["Item02"]);
      expect(await liftedCards(page)).toEqual(["Item02"]);
      expect(await touchMovePrevented(title)).toBe(true);
      // An engine that opens no menu for this gesture still shows that the board cancels one.
      expect(
        await title.evaluate((element) => {
          const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
          element.dispatchEvent(event);
          return event.defaultPrevented;
        }),
      ).toBe(true);
      for (let step = 1; step <= 20; step++) {
        await touchPointer(title, "pointermove", 7, {
          x: from.x + ((to.x - from.x) * step) / 20,
          y: from.y + ((to.y - from.y) * step) / 20,
        });
      }
      const saved = page.waitForResponse((response) => response.url().endsWith("/items/Item02/move"));
      await touchPointer(title, "pointerup", 7, to);
      await saved;
      expect(moves).toContainEqual(expect.objectContaining({ columnId: "Col002" }));
      await page.waitForSelector('[data-spaces-kanban-column="column:Col002"] [data-item-id="Item02"]');
      // The moved card ends its held press when it leaves the source column.
      await waitForLiftedCards(page, []);
      expect(await liftedCards(page)).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("iPad landscape: a refresh keeps a held card's press until it leaves its column, then its new card scrolls", async () => {
    claimedItem = null;
    const page = await open(iPadLandscape, { locale: "en" });
    try {
      moves.splice(0);
      const card = page.locator('article:has([data-item-id="Item02"])');
      const title = card.locator("p").first();
      const from = await center(title);
      const refresh = () =>
        page.evaluate(async () => {
          const coverage: Promise<void>[] = [];
          window.dispatchEvent(
            new CustomEvent("spaces-data-invalidated", {
              detail: { domains: ["view"], cursor: null, itemId: null, cover: (promise: Promise<void>) => coverage.push(promise) },
            }),
          );
          await Promise.all(coverage);
        });

      await touchPointer(title, "pointerdown", 9, from);
      await waitForLiftedCards(page, ["Item02"]);
      expect(await keptThrough(card, refresh)).toEqual({ replaced: false, heightChange: 0 });
      expect(await liftedCards(page)).toEqual(["Item02"]);
      expect(await touchMovePrevented(title)).toBe(true);
      await touchPointer(title, "pointerup", 9, from);
      await waitForLiftedCards(page, []);
      expect(moves).toEqual([]);
      expect(await cardsIn(page, "column:Col001")).toEqual(["Item01", "Item02", "Item03"]);

      await touchPointer(title, "pointerdown", 10, from);
      await waitForLiftedCards(page, ["Item02"]);
      const moved = await keptThrough(card, async () => {
        // The fixture override also models a card that someone else moved to another column.
        claimedItem = { ...items[1]!, columnId: "Col002" };
        await refresh();
        await page.locator('[data-spaces-kanban-column="column:Col001"] [data-item-id="Item02"]').waitFor({ state: "detached" });
        await page.locator('[data-spaces-kanban-column="column:Col002"] [data-item-id="Item02"]').waitFor();
      });
      expect(moved.replaced).toBe(true);
      expect(await card.count()).toBe(1);
      await waitForLiftedCards(page, []);
      expect(await liftedCards(page)).toEqual([]);
      expect(await touchMovePrevented(title)).toBe(false);
      await touchPointer(title, "pointerup", 10, from);
      expect(moves).toEqual([]);
      expect(await cardsIn(page, "column:Col001")).toEqual(["Item01", "Item03"]);
    } finally {
      claimedItem = null;
      await page.context().close();
    }
  }, 30_000);

  test("iPad landscape: writers' cards select no text and open no callout, while readers' cards and the toolbar still select", async () => {
    // Only iOS WebKit knows the callout property, so the stylesheet shows that a writer's card asks for it.
    expect(css).toMatch(/\.sp-kc\.sp-write\s*\{[^}]*-webkit-touch-callout:\s*none\s*;[^}]*\}/);
    for (const canWrite of [true, false]) {
      const page = await open(iPadLandscape, { locale: "en", canWrite });
      try {
        expect(await page.locator('article:has([data-item-id="Item02"])').evaluate((card) => card.classList.contains("sp-write"))).toBe(
          canWrite,
        );
        const selection = (selector: string) =>
          page
            .locator(selector)
            .first()
            .evaluate((element) => {
              const style = getComputedStyle(element);
              return [style.userSelect, style.getPropertyValue("-webkit-user-select") || style.userSelect];
            });
        expect(await selection('article:has([data-item-id="Item02"])')).toEqual(
          canWrite ? ["none", "none"] : expect.not.arrayContaining(["none"]),
        );
        expect(await selection('[data-k2-part="FilterBar"]')).toEqual(expect.not.arrayContaining(["none"]));
      } finally {
        await page.context().close();
      }
    }
  }, 30_000);

  // Holding and moving a finger needs Chromium's input protocol: WebKit only supports whole taps.
  test.skipIf(browserName === "webkit")(
    "phone: with the grip hidden at rest, holding a card's body moves it to In progress",
    async () => {
      const page = await open(phone, { locale: "en" });
      try {
        moves.splice(0);
        // the grip waits for the pointer or the focus (design QA 01.12.); a finger holds the card itself
        const state = await cardControls(page, "Ask the bakery about a stand");
        expect(state.grip.opacity).toBe(0);
        const board = page.locator('[role="region"]');
        await board.evaluate((element) => {
          element.scrollLeft = 140;
        });
        const from = await center(page.locator('[data-item-id="Item02"] p').first());
        const target = (await page.locator('[data-spaces-kanban-column="column:Col002"] article').first().boundingBox())!;
        const to = { x: Math.min(target.x + target.width / 2, 360), y: target.y + target.height / 2 };
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
        await waitForLiftedCards(page, ["Item02"]);
        for (let step = 1; step <= 20; step++) {
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [
              {
                x: from.x + ((to.x - from.x) * step) / 20,
                y: from.y + ((to.y - from.y) * step) / 20,
              },
            ],
          });
          await page.waitForTimeout(16);
        }
        const saved = page.waitForResponse((response) => response.url().endsWith("/items/Item02/move"));
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await saved;
        expect(moves).toContainEqual(expect.objectContaining({ columnId: "Col002" }));
        await page.waitForSelector('[data-spaces-kanban-column="column:Col002"] [data-item-id="Item02"]');
        expect(await cardsIn(page, "column:Col002")).toContain("Item02");
      } finally {
        await page.context().close();
      }
    },
    30_000,
  );

  for (const [name, view] of [
    ["phone", phone],
    ["desktop", desktop],
  ] as const) {
    test(`${name}: the head and board stay where the server put them`, async () => {
      const scenario: Scenario = { locale: "de", folded: ["column:Col003"] };
      const before = await open(view, scenario, { javaScript: false });
      const server = await layout(before);
      await before.context().close();
      const page = await open(view, scenario);
      try {
        const client = await layout(page);
        expect(client).toEqual(server);
        expect(client.titleOffset).toBeLessThanOrEqual(12);
        // the bar and the board share the one hairline between them
        expect(client.board.top).toBeGreaterThanOrEqual(client.toolbar.top + client.toolbar.height - 1);
        expect(client.documentScroll.width).toBe(client.documentScroll.client);
        // The folded column is a narrow strip; open columns keep their width (cards of 224 px and 6 px of touch reach on
        // each side, the approved board of mockup v6) and scroll sideways on a phone.
        expect(client.columns.map((column) => column.width)).toEqual(view === phone ? [318, 318, 40, 318] : [236, 236, 40, 236]);
        if (view === phone) expect(client.boardScroll.width).toBeGreaterThan(client.boardScroll.client);
        expect(await page.locator('[role="region"]').getAttribute("aria-describedby")).toBe("spaces-kanban-shortcuts-Space1");
        expect(await page.locator("#spaces-kanban-shortcuts-Space1").textContent()).toContain("Pfeiltasten");
      } finally {
        await page.context().close();
      }
    }, 30_000);
  }

  // Done starts folded. The selected tab counts open items, just as on the list.
  test("with no fold choice yet the done columns stand folded, from the server on; a choice wins; the head counts the open items", async () => {
    const open_ = unfiltered()
      .filter((bucket) => bucket.kind === "column" && !bucket.isDone)
      .reduce((sum, bucket) => sum + bucket.total, 0);
    for (const javaScript of [false, true]) {
      const page = await open(desktop, { locale: "en", noFoldChoice: true }, { javaScript });
      try {
        await page.locator('[data-spaces-kanban-fold="column:Col004"][aria-expanded="false"]').waitFor();
        // the port's root carries data-port, so the v2 measurement treats it as ported markup (#4721)
        expect(await page.locator(".sp-board[data-port]").count()).toBe(1);
        const strip = page.locator('[data-spaces-kanban-fold="column:Col004"]');
        expect(await strip.getAttribute("aria-label")).toMatch(/^Done \d+, unfold$/);
        // the strip's visible text, read as one string, starts its name (axe label-content-name-mismatch)
        const shown = await strip.evaluate((element) => (element.textContent ?? "").trim());
        expect((await strip.getAttribute("aria-label"))?.startsWith(`${shown},`)).toBe(true);
        // the other columns stay open: their head holds the v2 fold button
        for (const key of ["column:Col001", "column:Col002", "column:Col003"])
          expect(await page.locator(`[data-spaces-kanban-fold="${key}"] > button`).count()).toBe(1);
        const tab = page.locator('[data-k2-part="Tabs"][aria-label="Views"] [aria-current="page"]');
        expect((await tab.innerText()).trim().match(/\d+$/)?.[0]).toBe(String(open_));
        expect(await page.locator('[data-k2-part="FilterBar"]').getByRole("status").count()).toBe(0);
      } finally {
        await page.context().close();
      }
    }
    // the person's choice (here: nothing folded) wins over the default
    const page = await open(desktop, { locale: "en", folded: [] });
    try {
      expect(await page.locator('[data-spaces-kanban-fold="column:Col004"] > button').count()).toBe(1);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("hovering cards and columns moves nothing", async () => {
    const page = await open(desktop, { locale: "en" });
    try {
      const at = await layout(page);
      await hoverInPlace(page.locator("article").first());
      expect(await layout(page)).toEqual(at);
      await hoverInPlace(page.locator('[data-spaces-kanban-fold="column:Col002"]'));
      expect(await layout(page)).toEqual(at);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a column folds and unfolds by keyboard, keeps focus, and remembers it in the settings cookie", async () => {
    const page = await open(phone, { locale: "en" });
    try {
      const fold = page.locator('[data-spaces-kanban-fold="column:Col002"]');
      await page.locator('[data-spaces-kanban-fold="column:Col002"] > button').focus();
      await page.keyboard.press("Enter");
      await page.waitForSelector('[data-spaces-kanban-fold="column:Col002"][aria-expanded="false"]');
      expect(await page.evaluate(() => window.document.activeElement?.getAttribute("data-spaces-kanban-fold"))).toBe("column:Col002");
      // the strip's name starts with what it shows, its name and count (axe label-content-name-mismatch)
      expect(await fold.getAttribute("aria-label")).toBe("In progress 2, unfold");
      const settings = async () => {
        const cookie = await storedCookie(page, "settings-app-spaces");
        return cookie ? JSON.parse(decodeURIComponent(cookie.value)).spaces.Space1 : undefined;
      };
      expect((await settings())?.foldedColumns).toEqual(["column:Col002"]);
      expect(await page.locator('[data-bucket-key="column:Col002"]').count()).toBe(0);

      await page.keyboard.press("Enter");
      await page.waitForSelector('[data-spaces-kanban-fold="column:Col002"] > button');
      expect(
        await page.evaluate(() =>
          window.document.activeElement?.closest("[data-spaces-kanban-fold]")?.getAttribute("data-spaces-kanban-fold"),
        ),
      ).toBe("column:Col002");
      // unfolding the last column is a choice too: an empty list, so done columns do not fold back by default
      expect((await settings())?.foldedColumns).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 30_000);
});

describePart("keyboard", "Spaces Kanban board in a browser", () => {
  test("keyboard: Space, ArrowDown, Space on a grip moves a card one slot down, says where, and keeps focus on its grip", async () => {
    const page = await open(desktop, { locale: "en" });
    try {
      moves.splice(0);
      filterRequests.splice(0);
      await page.locator('[data-item-id="Item01"]').focus();
      // The claim button sits between the card link and its grip in the tab order.
      await page.keyboard.press("Shift+Tab");
      expect(
        await page.evaluate(() => document.activeElement?.closest("[data-spaces-claim-action]")?.getAttribute("data-spaces-claim-action")),
      ).toBe("claim");
      await page.keyboard.press("Shift+Tab");
      expect(await focusedGrip(page)).toBe("Item01");
      await page.keyboard.press("Space");
      // the pick-up and the place say one sentence: the page says news close together as its last news only
      await waitForAnnouncement(page, "Picked up Order banners for the spring fair. To do, position 1 of 3");
      await page.keyboard.press("ArrowDown");
      expect(await page.locator('[data-spaces-kanban-column="column:Col001"] [data-spaces-kanban-drop-indicator]').count()).toBe(1);
      await waitForAnnouncement(page, "To do, position 2 of 3");
      const moved = page.waitForResponse((response) => response.url().endsWith("/items/Item01/move"));
      const refreshed = page.waitForResponse((response) => response.url().endsWith("/items/filter"));
      await page.keyboard.press("Space");
      await moved;
      expect(moves).toEqual([{ columnId: "Col001", afterItemId: "Item02" }]);
      // The board applies the drop inside a view transition, which WebKit can run a few frames after the response.
      await waitForCards(page, "column:Col001", ["Item02", "Item01", "Item03"]);
      await refreshed;
      await waitForAnnouncement(page, "Dropped Order banners for the spring fair in Column To do");
      expect(filterRequests.length).toBeGreaterThan(0);
      expect(await cardsIn(page, "column:Col001")).toEqual(["Item02", "Item01", "Item03"]);
      await waitForGripFocus(page, "Item01");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("after a move, the board shows what later column reloads bring, such as another person's rename", async () => {
    const page = await open(desktop, { locale: "en" });
    try {
      await page.locator('[data-spaces-kanban-grip="Item01"]').focus();
      await page.keyboard.press("Space");
      await page.keyboard.press("ArrowDown");
      await waitForAnnouncement(page, "To do, position 2 of 3");
      await page.keyboard.press("Space");
      await waitForAnnouncement(page, "Dropped Order banners for the spring fair in Column To do");
      await waitForCards(page, "column:Col001", ["Item02", "Item01", "Item03"]);
      // The refresh after the move has loaded; then someone else renames a card, and the live reload brings it.
      await page.waitForLoadState("networkidle");
      await page.route("**/items/filter", async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as { items: SpaceItem[] };
        const items = body.items.map((entry) => (entry.id === "Item03" ? { ...entry, title: "Draft the volunteer rota" } : entry));
        await route.fulfill({ json: { ...body, items } });
      });
      await page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent("spaces-data-invalidated", { detail: { domains: ["view"], cursor: null, itemId: null, cover: () => undefined } }),
        ),
      );
      await page
        .locator('[data-spaces-kanban-column="column:Col001"] [data-item-id="Item03"]')
        .getByText("Draft the volunteer rota")
        .waitFor({ timeout: 5_000 });
      // The moved card keeps the place Spaces stored for it.
      expect(await cardsIn(page, "column:Col001")).toEqual(["Item02", "Item01", "Item03"]);
    } finally {
      await page.unrouteAll({ behavior: "wait" });
      await page.context().close();
    }
  }, 30_000);

  test("keyboard: ArrowRight then ArrowDown places a card at slot 2 of the next column with its status", async () => {
    const page = await open(desktop, { locale: "en" });
    try {
      moves.splice(0);
      await page.locator('[data-spaces-kanban-grip="Item01"]').focus();
      await page.keyboard.press("Space");
      await page.keyboard.press("ArrowRight");
      await waitForAnnouncement(page, "In progress, position 1 of 3");
      await page.keyboard.press("ArrowDown");
      await waitForAnnouncement(page, "In progress, position 2 of 3");
      const moved = page.waitForResponse((response) => response.url().endsWith("/items/Item01/move"));
      await page.keyboard.press("Enter");
      await moved;
      expect(moves).toEqual([{ columnId: "Col002", afterItemId: "Item04" }]);
      await waitForGripFocus(page, "Item01");
      expect(await cardsIn(page, "column:Col002")).toEqual(["Item04", "Item01", "Item05"]);
      expect(await cardsIn(page, "column:Col001")).toEqual(["Item02", "Item03"]);
      expect(await page.getByRole("dialog").count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  // The grip's hint is its native title (no hint layer of its own), so nothing stands between the grip and Escape.
  test("keyboard: Escape cancels a move: only the next Escape reaches the workspace", async () => {
    const page = await open(desktop, { locale: "en" });
    try {
      moves.splice(0);
      // As the workspace controller: an Escape that reaches the window unprevented closes the detail panel.
      await page.evaluate(() => {
        const escapes: string[] = [];
        Object.assign(window, { __workspaceEscapes: escapes });
        window.addEventListener("keydown", (event) => {
          if (event.key === "Escape" && !event.defaultPrevented) escapes.push(event.key);
        });
      });
      const workspaceEscapes = () => page.evaluate<unknown>(() => Reflect.get(window, "__workspaceEscapes"));
      await page.locator('[data-spaces-kanban-grip="Item01"]').focus();
      expect(await page.locator('[data-spaces-kanban-grip="Item01"]').getAttribute("title")).toBe("Drag");
      await page.keyboard.press("Space");
      await page.keyboard.press("ArrowDown");
      expect(await page.locator("[data-spaces-kanban-drop-indicator]").count()).toBe(1);
      await page.keyboard.press("Escape");
      expect(moves).toEqual([]);
      expect(await page.locator("[data-spaces-kanban-drop-indicator]").count()).toBe(0);
      expect(await cardsIn(page, "column:Col001")).toEqual(["Item01", "Item02", "Item03"]);
      await waitForAnnouncement(page, "Cancelled drag for Order banners for the spring fair");
      expect(moves).toEqual([]);
      expect(await workspaceEscapes()).toEqual([]);
      expect(await focusedGrip(page)).toBe("Item01");
      // Without a move in progress, Escape is the workspace's again.
      await page.keyboard.press("Escape");
      expect(await workspaceEscapes()).toEqual(["Escape"]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("keyboard: ArrowRight skips an automatic column", async () => {
    const page = await open(desktop, { locale: "en", buckets: withAutomaticColumns() });
    try {
      moves.splice(0);
      await page.locator('[data-spaces-kanban-grip="Item02"]').focus();
      await page.keyboard.press("Space");
      await page.keyboard.press("ArrowRight");
      await waitForAnnouncement(page, "In progress, position 2 of 3");
      expect(await page.locator('[data-spaces-kanban-column="column:Col002"] [data-spaces-kanban-drop-indicator]').count()).toBe(1);
      expect(await page.locator('[data-spaces-kanban-column="virtual:blocked"] [data-spaces-kanban-drop-indicator]').count()).toBe(0);
      expect((await announcements(page)).some((text) => text.startsWith("Blocked, position"))).toBe(false);
      await page.keyboard.press("ArrowLeft");
      // Returning to the place the card was picked up from says that place again.
      await page.waitForFunction(
        () => (Reflect.get(window, "__news") as string[]).filter((line) => line === "To do, position 2 of 3").length === 1,
      );
      expect(await page.locator('[data-spaces-kanban-column="column:Col002"] [data-spaces-kanban-drop-indicator]').count()).toBe(0);
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await waitForAnnouncement(page, "Done, position 2 of 2");
      expect(await page.locator('[data-spaces-kanban-column="virtual:overdue"] [data-spaces-kanban-drop-indicator]').count()).toBe(0);
      await page.keyboard.press("Escape");
      expect(moves).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("keyboard: dropping into Done a task someone else claimed asks the take-over question once", async () => {
    const page = await open(desktop, { locale: "en" });
    try {
      moves.splice(0);
      await page.locator('[data-spaces-kanban-grip="Item04"]').focus();
      await page.keyboard.press("Space");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Space");
      // the v2 question is an alert dialog
      const question = page.getByRole("alertdialog", { name: "Take over task" });
      await question.waitFor();
      expect(await question.count()).toBe(1);
      expect(await page.getByRole("alertdialog").count()).toBe(1);
      expect(moves).toEqual([]);
      const moved = page.waitForResponse((response) => response.url().endsWith("/items/Item04/move"));
      await question.getByRole("button", { name: "Take over and complete" }).click();
      await moved;
      expect(moves).toHaveLength(1);
      expect(moves[0]).toMatchObject({ columnId: "Col004", completed: true, claimId: "44444444-4444-4444-8444-444444444444", force: true });
      await question.waitFor({ state: "detached" });
      await waitForGripFocus(page, "Item04");
      expect(await cardsIn(page, "column:Col004")).toContain("Item04");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("keyboard: a picked-up card says where it is in German", async () => {
    const page = await open(desktop, { locale: "de" });
    try {
      moves.splice(0);
      await page.locator('[data-spaces-kanban-grip="Item01"]').focus();
      await page.keyboard.press("Space");
      await waitForAnnouncement(page, "Order banners for the spring fair aufgenommen. To do, Position 1 von 3");
      await page.keyboard.press("ArrowRight");
      await waitForAnnouncement(page, "In progress, Position 1 von 3");
      await page.keyboard.press("Escape");
      await waitForAnnouncement(page, "Verschieben von Order banners for the spring fair abgebrochen");
      expect(moves).toEqual([]);
      await page.keyboard.press("Space");
      await page.keyboard.press("ArrowDown");
      const moved = page.waitForResponse((response) => response.url().endsWith("/items/Item01/move"));
      await page.keyboard.press("Space");
      await moved;
      await waitForAnnouncement(page, "Order banners for the spring fair in Status To do abgelegt");
      expect(moves).toEqual([{ columnId: "Col001", afterItemId: "Item02" }]);
      expect(await cardsIn(page, "column:Col001")).toEqual(["Item02", "Item01", "Item03"]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("keyboard: dropping without moving says the card was not moved in English and sends nothing", async () => {
    const page = await open(desktop, { locale: "en" });
    try {
      moves.splice(0);
      await page.locator('[data-spaces-kanban-grip="Item01"]').focus();
      await page.keyboard.press("Space");
      await page.keyboard.press("Space");
      await waitForAnnouncement(page, "Order banners for the spring fair not moved");
      expect(moves).toEqual([]);
      expect(await cardsIn(page, "column:Col001")).toEqual(["Item01", "Item02", "Item03"]);
      expect(await focusedGrip(page)).toBe("Item01");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  for (const cancellation of ["Tab", "refresh"] as const) {
    test(`keyboard: ${cancellation} while picked up cancels the move`, async () => {
      const page = await open(desktop, { locale: "en" });
      try {
        moves.splice(0);
        await page.locator('[data-spaces-kanban-grip="Item01"]').focus();
        await page.keyboard.press("Space");
        await page.keyboard.press("ArrowDown");
        expect(await page.locator("[data-spaces-kanban-drop-indicator]").count()).toBe(1);
        if (cancellation === "Tab") await page.keyboard.press("Tab");
        else {
          const refreshed = page.waitForResponse((response) => response.url().endsWith("/items/filter"));
          await page.evaluate(() =>
            window.dispatchEvent(
              new CustomEvent("spaces-data-invalidated", {
                detail: { domains: ["view"], cursor: null, itemId: null, cover: () => undefined },
              }),
            ),
          );
          await refreshed;
        }
        await waitForAnnouncement(page, "Cancelled drag for Order banners for the spring fair");
        expect(moves).toEqual([]);
        expect(await page.locator("[data-spaces-kanban-drop-indicator]").count()).toBe(0);
        expect(await cardsIn(page, "column:Col001")).toEqual(["Item01", "Item02", "Item03"]);
      } finally {
        await page.context().close();
      }
    }, 30_000);
  }

  test("keyboard: a card dropped on a folded column goes to its top, and the column's strip takes the focus", async () => {
    const page = await open(desktop, { locale: "en", folded: ["column:Col002"] });
    try {
      moves.splice(0);
      await page.locator('[data-spaces-kanban-grip="Item01"]').focus();
      await page.keyboard.press("Space");
      await page.keyboard.press("ArrowRight");
      // A folded column offers only its top.
      await waitForAnnouncement(page, "In progress, position 1 of 1");
      const moved = page.waitForResponse((response) => response.url().endsWith("/items/Item01/move"));
      await page.keyboard.press("Space");
      await moved;
      expect(moves).toEqual([{ columnId: "Col002" }]);
      await page.waitForFunction(() => document.activeElement?.getAttribute("data-spaces-kanban-fold") === "column:Col002");
      expect(await cardsIn(page, "column:Col001")).toEqual(["Item02", "Item03"]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("keyboard: while a card is picked up, single-key shortcuts wait and the move stays", async () => {
    const page = await open(desktop, { locale: "en" });
    try {
      moves.splice(0);
      // As the workspace controller: an unprevented J or K that reaches the window steps the detail panel.
      await page.evaluate(() => {
        const keys: string[] = [];
        Object.assign(window, { __workspaceKeys: keys });
        window.addEventListener("keydown", (event) => {
          if (!event.defaultPrevented) keys.push(event.key);
        });
      });
      const singleKeyCommandShortcuts = () =>
        page.evaluate(() => {
          const detail = { commands: [] as { shortcut?: string }[] };
          window.dispatchEvent(new CustomEvent("cloud.command.collect", { detail }));
          return detail.commands.flatMap((command) => (command.shortcut?.length === 1 ? [command.shortcut] : []));
        });
      await page.locator('[data-spaces-kanban-grip="Item01"]').focus();
      await page.keyboard.press("Space");
      await page.keyboard.press("ArrowDown");
      // The card's M and D belong to its link, not to the grip that moves it. Head commands use modifier chords.
      // The page's own n (a blank task, as on the v1 page) is the one single key; the board adds none.
      expect(await singleKeyCommandShortcuts()).toEqual(["n"]);
      for (const key of ["j", "k", "m", "d"]) await page.keyboard.press(key);
      expect(await page.evaluate<unknown>(() => Reflect.get(window, "__workspaceKeys"))).toEqual([]);
      expect(await page.locator("[data-spaces-kanban-drop-indicator]").count()).toBe(1);
      expect(await focusedGrip(page)).toBe("Item01");
      await page.keyboard.press("Escape");
      expect(moves).toEqual([]);
      // Once the card is down, the keys are the workspace's again.
      await page.keyboard.press("j");
      expect(await page.evaluate<unknown>(() => Reflect.get(window, "__workspaceKeys"))).toEqual(["j"]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("keyboard: Up and Down on a card from an automatic column keep its place and say so", async () => {
    const page = await open(desktop, { locale: "en", buckets: withAutomaticColumns() });
    try {
      await page.locator('[data-spaces-kanban-grip="Item08"]').focus();
      await page.keyboard.press("Space");
      await waitForAnnouncement(page, "Picked up Hang the signs. Blocked, position 1 of 2");
      await page.keyboard.press("ArrowDown");
      // the card keeps its place and says it again
      await page.waitForFunction(
        () => (Reflect.get(window, "__news") as string[]).filter((line) => line === "Blocked, position 1 of 2").length === 1,
      );
      expect(await page.locator("[data-spaces-kanban-drop-indicator]").count()).toBe(0);
      await page.keyboard.press("Escape");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("keyboard: a click while a dropped card saves ends the focus restore, so its rollback does not pull focus back", async () => {
    const page = await open(desktop, { locale: "en" });
    try {
      let fail!: () => void;
      const failing = new Promise<void>((resolve) => {
        fail = resolve;
      });
      await page.route("**/items/Item01/move", async (route) => {
        await failing;
        await route.fulfill({ status: 500, json: { message: "Move failed" } });
      });
      await page.locator('[data-spaces-kanban-grip="Item01"]').focus();
      await page.keyboard.press("Space");
      await page.keyboard.press("ArrowDown");
      const requested = page.waitForRequest((request) => request.url().endsWith("/items/Item01/move"));
      await page.keyboard.press("Space");
      await requested;
      // While the move saves, a spinner stands in for the grip; the person clicks the page's padding, which takes no focus.
      await page.mouse.click(2, 2);
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
      fail();
      await page.waitForFunction(
        () =>
          Array.from(document.querySelectorAll('[data-spaces-kanban-column="column:Col001"] [data-spaces-kanban-card]'))
            .map((card) => (card as HTMLElement).dataset.itemId)
            .join() === "Item01,Item02,Item03",
      );
      // The grip is back once the move has ended; a restore would focus it in the same task.
      await page.waitForSelector('[data-spaces-kanban-grip="Item01"]', { state: "attached" });
      await page.evaluate(() => new Promise(requestAnimationFrame));
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("keyboard: the grip has an accessible description of how to move a card", async () => {
    const page = await open(desktop, { locale: "en" });
    try {
      const helpId = "spaces-kanban-grip-help-Space1";
      expect(await page.locator(`#${helpId}`).count()).toBe(1);
      expect(await page.locator(`#${helpId}`).textContent()).toBe(
        "Space picks the card up, the arrow keys move it, Space drops it, Escape cancels.",
      );
      expect((await page.locator('[data-spaces-kanban-grip="Item01"]').getAttribute("aria-describedby"))?.split(/\s+/)).toContain(helpId);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("arrow keys skip a folded column", async () => {
    const page = await open(desktop, { locale: "en", folded: ["column:Col002"] });
    try {
      await page.locator('[data-item-id="Item01"]').focus();
      await page.keyboard.press("ArrowRight");
      expect(await page.evaluate(() => (window.document.activeElement as HTMLElement | null)?.dataset.itemId)).toBe("Item06");
    } finally {
      await page.context().close();
    }
  }, 30_000);
});

describePart("head", "Spaces Kanban board in a browser", () => {
  test("a card dropped on a folded column moves to the top of that column, also while a filter hides cards", async () => {
    const page = await open(desktop, { locale: "en", folded: ["column:Col003"], query: "?assignedTo=unassigned" });
    try {
      moves.splice(0);
      const card = page.locator("article").filter({ hasText: "Ask the bakery" });
      await card.hover();
      const handle = card.locator("[data-dnd-card-handle]");
      const from = (await handle.boundingBox())!;
      const to = (await page.locator('[data-spaces-kanban-fold="column:Col003"]').boundingBox())!;
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      for (let step = 1; step <= 12; step++) {
        await page.mouse.move(
          from.x + ((to.x + to.width / 2 - from.x) * step) / 12,
          from.y + ((to.y + to.height / 2 - from.y) * step) / 12,
        );
      }
      const moved = page.waitForResponse((response) => response.url().endsWith("/items/Item02/move"));
      await page.mouse.up();
      await moved;
      // No neighbor: the server puts the card at the top of the whole column, above cards a filter hides.
      expect(moves).toEqual([{ columnId: "Col003" }]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  /** Choose a field and its value. Applying the filter updates the address and the board. */
  const addFilter = async (page: Page, field: RegExp, value: string, touch = false) => {
    if (touch) {
      // The funnel beside search opens the combined view sheet. Applied filters stay in the bar below it.
      await filterBar(page).getByRole("button", { name: "Filter", exact: true }).tap();
      const sheet = page.getByRole("dialog", { name: "Ansicht" });
      await sheet.waitFor();
      // the sheet slides up; it takes a tap once it stands
      let top = Number.NaN;
      for (;;) {
        const now = (await sheet.boundingBox())?.y ?? Number.NaN;
        if (now === top) break;
        top = now;
        await page.waitForTimeout(100);
      }
      await sheet.getByRole("button", { name: field }).first().tap();
      await page.getByRole("option", { name: value, exact: true }).tap();
      return;
    }
    await page.locator('[data-k2-part="FilterBar"]').getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("menuitem", { name: field }).click();
    await page.getByRole("option", { name: value, exact: true }).click();
  };
  const filterBar = (page: Page) => page.locator('[data-k2-part="FilterBar"]');

  test("a filter loads the narrowed board in place, keeps it in the URL, and counts what it hides", async () => {
    const page = await open(desktop, { locale: "en" });
    try {
      await addFilter(page, /Assigned to/, "Me");
      await page.waitForURL((url) => url.searchParams.get("assignedTo") === "me");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() =>
        [...document.querySelectorAll('[role="region"] header em[title] > [aria-hidden="true"]')].some(
          (count) => count.textContent === "1/3",
        ),
      );
      expect(await page.locator('[role="region"] header em[title] > [aria-hidden="true"]').allTextContents()).toEqual([
        "1/3",
        "1/2",
        "0/1",
        "0/1",
      ]);
      expect(await page.locator('[role="region"] section').nth(2).textContent()).toContain("No matching items");
      // A card opens on the address the board shows now (the test's own `case` parameter rides along).
      const card = new URL((await page.locator("[data-spaces-kanban-card]").first().getAttribute("href"))!, "http://spaces.local");
      card.searchParams.delete("case");
      expect(`${card.pathname}${card.search}`).toBe("/app/spaces/Space1?assignedTo=me&item=Item01");
    } finally {
      await page.context().close();
    }
  }, 30_000);
  const allFilters = "?assignedTo=assigned&priority=urgent,high,medium,low&deadline=overdue&activity=inactive&tags=Tag001&q=banners";
  for (const locale of ["de", "en"] as const) {
    test(`${locale}: every active filter and Reset stay reachable at every width, and the page never scrolls sideways`, async () => {
      for (const width of [390, 900, 960, 1040, 1120, 1280]) {
        const page = await open({ width, height: 800, touch: false }, { locale, query: allFilters });
        try {
          const bar = filterBar(page);
          const clip = (await bar.boundingBox())!;
          const controls = bar.locator("button:visible");
          expect(await controls.count()).toBeGreaterThan(0);
          for (const control of await controls.all()) {
            // Check every visible control, including the phone sheet trigger.
            await control.scrollIntoViewIfNeeded();
            const box = (await control.boundingBox())!;
            expect(box.x).toBeGreaterThanOrEqual(clip.x - 0.5);
            expect(box.x + box.width).toBeLessThanOrEqual(clip.x + clip.width + 0.5);
          }
          // All five conditions and Reset stay below the search even in a narrow pane.
          const statements = bar.locator('[data-slot="statements"]');
          expect(await statements.locator(".k2-stmt:visible").count()).toBe(5);
          const reset = statements.getByRole("button", { name: locale === "de" ? "Zurücksetzen" : "Reset", exact: true });
          await reset.focus();
          expect(await reset.evaluate((element) => document.activeElement === element)).toBe(true);
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        } finally {
          await page.context().close();
        }
      }
    }, 60_000);
  }

  for (const view of [desktop, phone]) {
    test(`${view.width}px: a filter applies and moves neither the head's search, the menu, nor the board's start`, async () => {
      const page = await open(view, { locale: "de" });
      try {
        // The statement and Reset appear in the bar; the head above it and the board's columns keep their places.
        const positions = () =>
          page.evaluate(() => {
            const box = (element: Element | null) => {
              const rect = element!.getBoundingClientRect();
              return { left: Math.round(rect.left), width: Math.round(rect.width) };
            };
            return {
              head: box(window.document.querySelector('[data-k2-workspace] > div[data-k2-column] > [data-slot="head"]')),
              board: box(window.document.querySelector('[role="region"]')),
            };
          });
        const before = await positions();
        await addFilter(page, /Zuständig/, "Mir", view.touch);
        await page.waitForURL((url) => url.searchParams.get("assignedTo") === "me");
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });
        await filterBar(page).locator(".k2-stmt").first().waitFor();
        await filterBar(page).getByRole("button", { name: "Zurücksetzen", exact: true }).waitFor();
        expect(
          await filterBar(page)
            .getByRole("button", { name: /^Filter\s*\d+$/ })
            .count(),
        ).toBe(0);
        expect(await positions()).toEqual(before);
      } finally {
        await page.context().close();
      }
    }, 30_000);
  }

  test("filter values the API would reject do not break a column refresh", async () => {
    const page = await open(desktop, { locale: "en", query: "?tags=Gone01&assignedTo=bogus&priority=Urgent&deadline=soon" });
    const remaining = Promise.withResolvers<void>();
    try {
      // Keep later requests behind a gate: one response must never stand in for the whole refresh.
      await page.route("**/items/filter", async (route) => {
        const filter = ItemFilterSchema.parse(route.request().postDataJSON());
        if (!filter.columnIds?.includes(columns[0]!.id)) await remaining.promise;
        await route.continue();
      });
      filterRequests.splice(0);
      const refreshed = columns.map((column) =>
        page.waitForResponse(
          (response) =>
            response.url().endsWith("/items/filter") &&
            ItemFilterSchema.parse(response.request().postDataJSON()).columnIds?.includes(column.id) === true,
        ),
      );
      await page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent("spaces-data-invalidated", { detail: { domains: ["view"], cursor: null, itemId: null, cover: () => undefined } }),
        ),
      );
      await refreshed[0];
      expect(filterRequests).toHaveLength(1);
      remaining.resolve();
      const responses = await Promise.all(refreshed);
      await Promise.all(responses.map((response) => response.finished()));
      await page.waitForFunction(() => !window.document.querySelector('[role="region"] button.text-red-600'));
      // Nothing valid remains of the URL filter, so the board is unfiltered: one plain page per column.
      expect(filterRequests).toHaveLength(4);
      for (const request of filterRequests) expect(request).toMatchObject({ assignedTo: "all", deadlineFilter: "all" });
      expect(
        filterRequests.some((request) => (request as { tagIds?: string[] }).tagIds || (request as { priority?: string[] }).priority),
      ).toBe(false);
      expect(await page.locator('[role="region"] button.text-red-600').count()).toBe(0);
      expect(await filterBar(page).locator(".k2-stmt").count()).toBe(0);
    } finally {
      remaining.resolve();
      await page.unrouteAll({ behavior: "wait" });
      await page.context().close();
    }
  }, 30_000);

  for (const canWrite of [true, false]) {
    test(`the Space menu opens the shortcut list on a tap and names ${canWrite ? "the edit shortcuts" : "no edit shortcuts for a reader"}`, async () => {
      const page = await open(phone, { locale: "en", canWrite });
      try {
        await page.getByRole("button", { name: "Space menu" }).tap();
        // On the phone the menu slides up as a sheet; it takes a tap once it stands, as the filter sheet does.
        const shortcuts = page.getByRole("menuitem", { name: /Keyboard shortcuts/ });
        await shortcuts.waitFor();
        let top = Number.NaN;
        for (;;) {
          const now = (await shortcuts.boundingBox())?.y ?? Number.NaN;
          if (now === top) break;
          top = now;
          await page.waitForTimeout(100);
        }
        await shortcuts.tap();
        const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
        await dialog.waitFor();
        expect(await dialog.textContent()).toContain("Open the card");
        expect((await dialog.textContent())?.includes("Assign it to you")).toBe(canWrite);
        expect((await dialog.textContent())?.includes("On its grip: pick up, move, and drop or cancel")).toBe(canWrite);
        // Each key stands as its sign beside what it does (v2 has no key caps yet).
        expect(await dialog.locator("dt").allTextContents()).toEqual(
          canWrite ? ["← ↑ → ↓", "Enter", "M", "D", "Space, ← ↑ → ↓, Esc"] : ["← ↑ → ↓", "Enter"],
        );
        // The board's own description for screen readers names the same shortcuts.
        expect((await page.locator("#spaces-kanban-shortcuts-Space1").textContent())?.includes("M assigns")).toBe(canWrite);
      } finally {
        await page.context().close();
      }
    }, 30_000);
  }
});

describePart("columns", "Spaces Kanban board in a browser", () => {
  test("automatic columns show blocked and overdue tasks only there, with the status as a badge; Blocked wins", async () => {
    const page = await open(desktop, { locale: "en", buckets: withAutomaticColumns() });
    try {
      expect(await columnTitles(page)).toEqual(["To do", "Blocked", "In progress", "Review", "Overdue", "Done"]);
      expect(await cardsIn(page, "virtual:blocked")).toEqual(["Item08", "Item10"]);
      expect(await cardsIn(page, "virtual:overdue")).toEqual(["Item09"]);
      expect(await cardsIn(page, "column:Col001")).toEqual(["Item01", "Item02", "Item03"]);
      expect(await cardsIn(page, "column:Col003")).toEqual(["Item06"]);
      expect(await page.locator('[role="region"] header em[title] > [aria-hidden="true"]').allTextContents()).toEqual([
        "3",
        "2",
        "2",
        "1",
        "1",
        "1",
      ]);
      const badge = (id: string) => page.locator(`article:has([data-item-id="${id}"]) [data-spaces-kanban-card-status]`);
      expect(await badge("Item08").getAttribute("title")).toBe("Status: To do");
      expect(await badge("Item10").getAttribute("title")).toBe("Status: Review");
      expect(await badge("Item09").getAttribute("title")).toBe("Status: In progress");
      expect(await badge("Item01").count()).toBe(0);
      // Blocked wins; the overdue state stays visible as a badge there, and only there.
      expect(await page.locator('article:has([data-item-id="Item10"]) [data-spaces-kanban-card-overdue]').count()).toBe(1);
      expect(await page.locator('article:has([data-item-id="Item09"]) [data-spaces-kanban-card-overdue]').count()).toBe(0);
      // The footer lies outside the card link, so it describes the link: a focused card still says its status and Overdue.
      const described = await page.evaluate(() => {
        const link = document.querySelector<HTMLElement>('a[data-spaces-kanban-card][data-item-id="Item10"]')!;
        const meta = document.getElementById(link.getAttribute("aria-describedby") ?? "")!.cloneNode(true) as HTMLElement;
        for (const hidden of meta.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
        return meta.textContent?.replace(/\s+/g, " ").trim();
      });
      expect(described).toContain("Status: Review");
      expect(described).toContain("Overdue");
      if (browserName === "chromium") {
        const cdp = await page.context().newCDPSession(page);
        const { nodes } = await cdp.send("Accessibility.getFullAXTree");
        const card = nodes.find((node) => node.role?.value === "link" && node.name?.value === "Print the badges");
        expect(String(card?.description?.value)).toContain("Status: Review");
        expect(String(card?.description?.value)).toContain("Overdue");
        await cdp.detach();
      }

      // Hovering a column header or its menu moves nothing.
      const at = await layout(page);
      await hoverInPlace(page.locator('[data-spaces-kanban-column="virtual:blocked"] [data-spaces-kanban-column-handle]'));
      expect(await layout(page)).toEqual(at);
      await hoverInPlace(page.locator('[data-spaces-kanban-column-menu="virtual:blocked"]'));
      expect(await layout(page)).toEqual(at);

      // Arrow keys walk through an automatic column like any other.
      await page.locator('[data-item-id="Item01"]').focus();
      await page.keyboard.press("ArrowRight");
      expect(await page.evaluate(() => (window.document.activeElement as HTMLElement | null)?.dataset.itemId)).toBe("Item08");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("an automatic column refuses a dropped card and says so", async () => {
    const page = await open(desktop, { locale: "en", buckets: withAutomaticColumns() });
    try {
      moves.splice(0);
      await drag(
        page,
        await cardHandle(page, "Ask the bakery"),
        await center(page.locator('[data-spaces-kanban-column="virtual:blocked"] article').first()),
      );
      await page.waitForSelector('[data-spaces-kanban-column="virtual:blocked"] [data-spaces-kanban-no-drop]');
      expect(await page.locator("[data-spaces-kanban-no-drop]").textContent()).toContain("Cards can't be dropped here");
      expect(await page.locator("[data-spaces-kanban-drop-indicator]").count()).toBe(0);
      await page.mouse.up();
      await page.waitForTimeout(200);
      expect(moves).toEqual([]);
      expect(await page.locator("[data-spaces-kanban-no-drop]").count()).toBe(0);
      expect(await cardsIn(page, "column:Col001")).toContain("Item02");
      // Screen readers hear that nothing moved, not that the card was dropped.
      expect(await dragAnnouncements(page)).toContain("Ask the bakery about a stand not moved; Blocked fills itself");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  for (const locale of ["en", "de"] as const) {
    test(`${locale}: a task someone else claimed moves between open statuses as it is, and into done after one take-over question`, async () => {
      const de = locale === "de";
      const page = await open(desktop, { locale });
      const question = page.getByRole("alertdialog", { name: de ? "Aufgabe übernehmen" : "Take over task" });
      const toDone = async () =>
        drag(
          page,
          await cardHandle(page, "Book the stage"),
          await center(page.locator('[data-spaces-kanban-column="column:Col004"] article').first()),
        );
      try {
        moves.splice(0);
        const before = await layout(page);
        await toDone();
        // Claims coordinate work and do not lock it: the done status takes the drop.
        expect(await page.locator("[data-spaces-kanban-no-drop]").count()).toBe(0);
        await page.mouse.up();
        await question.waitFor();
        expect(await question.textContent()).toContain(
          de ? "Von Kim Example übernommen – übernehmen und abschließen?" : "Claimed by Kim Example – take over and complete?",
        );
        // Cancel: nothing is saved, the card is back where it was, nothing moved, and nothing reports an error.
        await question.getByRole("button", { name: de ? "Abbrechen" : "Cancel" }).click();
        await question.waitFor({ state: "detached" });
        await page.waitForTimeout(200);
        expect(moves).toEqual([]);
        expect(await cardsIn(page, "column:Col002")).toEqual(["Item04", "Item05"]);
        const after = await layout(page);
        expect({ cards: after.cards, columns: after.columns }).toEqual({ cards: before.cards, columns: before.columns });
        expect(await page.locator(".k2-toast").count()).toBe(0);

        // Between open statuses the claim does not matter, and the move sends no completion state at all.
        await drag(
          page,
          await cardHandle(page, "Book the stage"),
          await center(page.locator('[data-spaces-kanban-column="column:Col003"] article').first()),
        );
        const moved = page.waitForResponse((response) => response.url().endsWith("/items/Item04/move"));
        await page.mouse.up();
        await moved;
        expect(await question.count()).toBe(0);
        expect(moves).toEqual([{ columnId: "Col003", beforeItemId: "Item06" }]);

        // Confirm: the claim is taken over and the task completed in the same request.
        await toDone();
        await page.mouse.up();
        await question.waitFor();
        const completed = page.waitForResponse((response) => response.url().endsWith("/items/Item04/move"));
        await question.getByRole("button", { name: de ? "Übernehmen und abschließen" : "Take over and complete" }).click();
        await completed;
        expect(moves[1]).toMatchObject({
          columnId: "Col004",
          completed: true,
          claimId: "44444444-4444-4444-8444-444444444444",
          force: true,
        });
        await page.waitForFunction(() => document.querySelector('[data-spaces-kanban-column="column:Col004"] [data-item-id="Item04"]'));
      } finally {
        await page.context().close();
      }
    }, 30_000);
  }

  test("the drag preview of a card floats with the float shadow token", async () => {
    const page = await open(desktop, { locale: "en", buckets: withAutomaticColumns() });
    try {
      const handle = await cardHandle(page, "Hang the signs");
      await drag(page, handle, { x: handle.x + 30, y: handle.y + 60 });
      await page.waitForFunction(() => document.querySelector('body > .sp-kc[aria-hidden="true"]') !== null);
      const shadows = await page.evaluate(() => {
        const ghost = document.querySelector<HTMLElement>('body > .sp-kc[aria-hidden="true"]');
        const probe = document.body.appendChild(document.createElement("div"));
        probe.style.boxShadow = "var(--k2b-shadow-float)";
        const float = getComputedStyle(probe).boxShadow;
        probe.remove();
        return { ghost: ghost ? getComputedStyle(ghost).boxShadow : null, float };
      });
      await page.mouse.up();
      expect(shadows.ghost).not.toBeNull();
      expect(shadows.ghost).toBe(shadows.float);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a card picked up in an automatic column is not refused there and has no target over the status it has", async () => {
    const page = await open(desktop, { locale: "en", buckets: withAutomaticColumns() });
    try {
      moves.splice(0);
      const handle = await cardHandle(page, "Hang the signs");
      await drag(page, handle, { x: handle.x + 30, y: handle.y + 60 });
      expect(await page.locator("[data-spaces-kanban-no-drop]").count()).toBe(0);
      // Over "To do", the status it already has: no drop line, no highlighted column, and nothing saved.
      const own = await center(page.locator('[data-spaces-kanban-column="column:Col001"] article').first());
      for (let step = 1; step <= 12; step++) {
        await page.mouse.move(handle.x + 30 + ((own.x - handle.x - 30) * step) / 12, handle.y + 60 + ((own.y - handle.y - 60) * step) / 12);
      }
      expect(await page.locator("[data-spaces-kanban-drop-indicator]").count()).toBe(0);
      expect(await page.locator('[data-spaces-kanban-column="column:Col001"] .bg-\\[var\\(--ui-selected\\)\\]').count()).toBe(0);
      await page.mouse.up();
      await page.waitForTimeout(200);
      expect(moves).toEqual([]);
      expect(await dragAnnouncements(page)).toContain("Hang the signs not moved");
      expect(await cardsIn(page, "virtual:blocked")).toEqual(["Item08", "Item10"]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a card dragged out of Blocked into an open status stays there with its new status; one done leaves Overdue", async () => {
    const page = await open(desktop, { locale: "en", buckets: withAutomaticColumns() });
    try {
      moves.splice(0);
      await drag(
        page,
        await cardHandle(page, "Hang the signs"),
        await center(page.locator('[data-spaces-kanban-column="column:Col002"] article').first()),
      );
      const moved = page.waitForResponse((response) => response.url().endsWith("/items/Item08/move"));
      await page.mouse.up();
      await moved;
      expect(moves).toEqual([{ columnId: "Col002", beforeItemId: "Item04" }]);
      await notifications(page).getByText("Moved to In progress, stays under Blocked until its blockers are done.").waitFor();
      expect(await cardsIn(page, "virtual:blocked")).toEqual(["Item08", "Item10"]);
      expect(await page.locator('article:has([data-item-id="Item08"]) [data-spaces-kanban-card-status]').getAttribute("title")).toBe(
        "Status: In progress",
      );
      expect(await cardsIn(page, "column:Col002")).toEqual(["Item04", "Item05"]);

      await drag(
        page,
        await cardHandle(page, "Pay the deposit"),
        await center(page.locator('[data-spaces-kanban-column="column:Col004"] article').first()),
      );
      const completed = page.waitForResponse((response) => response.url().endsWith("/items/Item09/move"));
      await page.mouse.up();
      await completed;
      expect(moves.at(-1)).toMatchObject({ columnId: "Col004", completed: true });
      await page.waitForFunction(
        () => !window.document.querySelector('[data-spaces-kanban-column="virtual:overdue"] [data-item-id="Item09"]'),
      );
      expect(await cardsIn(page, "column:Col004")).toContain("Item09");

      // Reopened while its deadline is still past, it goes straight back to Overdue and says why.
      await drag(
        page,
        await cardHandle(page, "Pay the deposit"),
        await center(page.locator('[data-spaces-kanban-column="column:Col002"] article').first()),
      );
      const reopened = page.waitForResponse((response) => response.url().endsWith("/items/Item09/move"));
      await page.mouse.up();
      // It lands in Overdue, not in the status it was dropped on.
      await page.waitForSelector('[data-spaces-kanban-column="virtual:overdue"] [data-item-id="Item09"]');
      expect(await cardsIn(page, "column:Col002")).toEqual(["Item04", "Item05"]);
      await reopened;
      expect(moves.at(-1)).toMatchObject({ columnId: "Col002", completed: false });
      await notifications(page).getByText("Moved to In progress, stays under Overdue until it is done.").waitFor();
      expect(await cardsIn(page, "virtual:overdue")).toEqual(["Item09"]);
      expect(await cardsIn(page, "column:Col004")).not.toContain("Item09");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("people who may change statuses reorder columns by dragging a header, for everyone", async () => {
    const page = await open(desktop, { locale: "en", buckets: withAutomaticColumns() });
    try {
      columnOrders.splice(0);
      const handle = page.locator('[data-spaces-kanban-column="column:Col003"] [data-spaces-kanban-column-handle]');
      const target = (await page.locator('[data-spaces-kanban-column="column:Col001"]').boundingBox())!;
      await drag(page, (await handle.boundingBox())!, { x: target.x + 20, y: target.y + 40 });
      await page.waitForSelector("[data-spaces-kanban-column-drop-indicator]");
      const saved = page.waitForResponse((response) => response.url().endsWith("/columns/order"));
      await page.mouse.up();
      await saved;
      expect(columnOrders).toEqual([{ columnIds: ["Col003", "Col001", "blocked", "Col002", "overdue", "Col004"] }]);
      expect(await columnTitles(page)).toEqual(["Review", "To do", "Blocked", "In progress", "Overdue", "Done"]);
      expect(await page.locator("[data-spaces-kanban-column-drop-indicator]").count()).toBe(0);
      // Screen readers hear the saved move, not that the column stayed where it was.
      await page.waitForFunction(() => window.document.querySelector("[data-spaces-kanban-column-status]")?.textContent !== "");
      expect(await page.locator("[data-spaces-kanban-column-status]").textContent()).toBe("Review is now column 1 of 6");
      expect(await dragAnnouncements(page)).not.toContain("Column Review not moved");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a dragged column's drop line sits centred in the gap, also next to folded and automatic columns and before the Wormholes, and moves nothing", async () => {
    // Each drag skips the two places beside the column itself, so two drags reach every place. With Wormholes shown,
    // only the end changes: a real gap then follows the last column.
    const variants = [
      {
        wormholes: [],
        drags: [
          ["column:Col004", [0, 1, 2, 3, 4]],
          ["column:Col001", [2, 3, 4, 5, 6]],
        ],
      },
      { wormholes: [wormhole], drags: [["column:Col001", [5, 6]]] },
    ] as const;
    for (const { wormholes, drags } of variants) {
      // Wide enough for the whole board: To do | Blocked (folded) | In progress (folded) | Review | Overdue | Done.
      const page = await open(
        { width: 1440, height: 900, touch: false },
        { locale: "en", buckets: withAutomaticColumns(), folded: ["virtual:blocked", "column:Col002"], wormholes: [...wormholes] },
      );
      try {
        const boxes = () =>
          page.locator('[role="region"] section[data-spaces-kanban-column]').evaluateAll((sections) =>
            sections.map((section) => {
              const rect = section.getBoundingClientRect();
              return { left: rect.left, right: rect.right, top: rect.top, height: rect.height };
            }),
          );
        columnOrders.splice(0);
        const before = await boxes();
        expect(before.length).toBe(6);
        const wormholesLeft = await page
          .locator('[role="region"] section:not([data-spaces-kanban-column])')
          .evaluateAll((sections) => sections.map((section) => section.getBoundingClientRect().left));
        expect(wormholesLeft.length).toBe(wormholes.length);
        // Between two neighbours the line's centre is the gap's midpoint; at the board's ends it lies on the outer column edge.
        const expected = (index: number) =>
          index === 0
            ? before[0]!.left + 1
            : index === before.length
              ? wormholesLeft.length > 0
                ? (before.at(-1)!.right + wormholesLeft[0]!) / 2
                : before.at(-1)!.right - 1
              : (before[index - 1]!.right + before[index]!.left) / 2;
        const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        const misplaced: unknown[] = [];
        const shifted: unknown[] = [];
        for (const [key, indices] of drags) {
          const handle = (await page.locator(`[data-spaces-kanban-column="${key}"] [data-spaces-kanban-column-handle]`).boundingBox())!;
          await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
          await page.mouse.down();
          for (const index of indices) {
            const x = index < before.length ? before[index]!.left + 6 : before.at(-1)!.right - 6;
            await page.mouse.move(x, before[0]!.top + 80, { steps: 10 });
            await frames();
            const lines = await page
              .locator("[data-spaces-kanban-column-drop-indicator]")
              .evaluateAll((elements) =>
                elements.map((element) => element.getBoundingClientRect()).map((rect) => rect.left + rect.width / 2),
              );
            if (lines.length !== 1 || Math.abs(lines[0]! - expected(index)) > 1)
              misplaced.push({ key, index, lines, expected: expected(index) });
            if (JSON.stringify(await boxes()) !== JSON.stringify(before)) shifted.push({ key, index });
          }
          // Released over its own place, the column stays and the order is not saved.
          await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2, { steps: 10 });
          await frames();
          await page.mouse.up();
          await frames();
        }
        expect({ wormholes: wormholes.length, misplaced, shifted }).toEqual({ wormholes: wormholes.length, misplaced: [], shifted: [] });
        expect(columnOrders).toEqual([]);
      } finally {
        await page.context().close();
      }
    }
  }, 30_000);
});

describePart("cards", "Spaces Kanban board in a browser", () => {
  test("the completion shortcut offers one v2 Undo, which restores the card once and dismisses its toast", async () => {
    claimedItem = null;
    const page = await open(desktop, { locale: "en", now: "2026-10-02T10:00:00.000Z" });
    const writes: unknown[] = [];
    try {
      await page.route("**/api/spaces/Space1/items/Item01/completed", async (route) => {
        writes.push(route.request().postDataJSON());
        claimedItem = { ...items[0]!, columnId: "Col004", completedAt: "2026-10-02T10:00:00.000Z" };
        await route.fulfill({ json: claimedItem });
      });
      await page.route("**/api/spaces/Space1/items/Item01/move", async (route) => {
        writes.push(route.request().postDataJSON());
        claimedItem = items[0]!;
        await route.fulfill({ json: claimedItem });
      });
      await page.locator('[data-spaces-kanban-card][data-item-id="Item01"]').focus();
      // This fixture has no Core shell to dispatch D; run the card's registered shortcut/palette command.
      await page.evaluate(async () => {
        const detail = { commands: [] as ContextAwareCommand[] };
        window.dispatchEvent(new CustomEvent("cloud.command.collect", { detail }));
        const command = detail.commands.find((entry) => entry.id === "spaces.Item01.complete");
        if (typeof command?.action !== "function") throw new Error("The focused card has no completion command");
        await command.action();
      });
      // The board uses the page's v2 toaster; completion must not start a second, legacy rail.
      await page.locator(".k2-toast, .k2b-toast").filter({ hasText: "Item completed" }).waitFor();
      const notice = page.locator('.k2-toast[data-type="success"]').filter({ hasText: "Item completed" });
      expect(await notice.count()).toBe(1);
      await page.locator('[data-spaces-kanban-column="column:Col004"] [data-item-id="Item01"]').waitFor();
      expect(await page.locator(".k2-toast").count()).toBe(1);
      expect(await page.locator(".k2b-toast").count()).toBe(0);
      await notice.getByRole("button", { name: "Undo", exact: true }).click();
      await notice.waitFor({ state: "detached", timeout: 1000 });
      await page.locator('[data-spaces-kanban-column="column:Col001"] [data-item-id="Item01"]').waitFor();
      expect(writes).toEqual([{ completed: true }, { columnId: "Col001", rank: "Item01", completed: false }]);
      expect(await page.locator(".k2-toast, .k2b-toast").count()).toBe(0);
    } finally {
      claimedItem = null;
      await page.context().close();
    }
  }, 30_000);

  // Approved mockup v6 (frame "kanban"): a card is its title and one meta line; the description stands in the detail.
  test("a card shows no description, whatever it holds", async () => {
    const raffle = item("Item11", "Col001", "Plan the raffle", {
      description: `**Goal:** sell every ticket before noon

${"Keep the stand calm and friendly. ".repeat(8)}`,
    });
    const buckets = unfiltered().map((entry) =>
      entry.key === "column:Col001" ? { ...entry, items: [raffle, ...entry.items], total: entry.total + 1 } : entry,
    );
    for (const javaScript of [false, true]) {
      const page = await open(desktop, { locale: "en", buckets, served: true }, { javaScript });
      try {
        const card = page.locator('[data-spaces-kanban-card][data-item-id="Item11"]');
        expect(await card.textContent()).not.toContain("sell every ticket");
        expect(await card.locator("p").count()).toBe(1);
      } finally {
        await page.context().close();
      }
    }
  }, 30_000);

  test("a title without a break opportunity, such as a long URL, breaks inside its card, with and without a priority", async () => {
    const url = "https://example.com/a/very/long/unbreakable/path/that/keeps/going/without/any/space/at/all";
    const titled = [item("Item11", "Col003", url), item("Item12", "Col003", url, { priority: "urgent" })];
    const buckets = unfiltered().map((entry) =>
      entry.key === "column:Col003" ? { ...entry, items: [...titled, ...entry.items], total: entry.total + titled.length } : entry,
    );
    for (const javaScript of [false, true]) {
      const page = await open(desktop, { locale: "en", buckets, served: true }, { javaScript });
      try {
        await settled(page);
        const overflow = await page.evaluate(() =>
          ["Item11", "Item12"].map((id) => {
            const link = window.document.querySelector(`[data-spaces-kanban-card][data-item-id="${id}"]`)!;
            const card = link.closest("article")!.getBoundingClientRect();
            const title = link.querySelector(".sp-kt")!;
            return {
              id,
              past: Math.max(0, Math.round(title.getBoundingClientRect().right - card.right)),
              wide: title.scrollWidth > title.clientWidth,
            };
          }),
        );
        expect(overflow).toEqual([
          { id: "Item11", past: 0, wide: false },
          { id: "Item12", past: 0, wide: false },
        ]);
      } finally {
        await page.context().close();
      }
    }
  }, 30_000);

  test("cards keep urgency and people whole, urgency is untinted, and an empty column says one sentence", async () => {
    const tent = { id: "Tag009", spaceId: "Space1", name: "Warehouse", color: "#f59e0b" };
    const mixed = [
      item("Mix01", "Col001", "Order the tents", { deadline: "2026-10-20", deadlineAllDay: true, tags: [tent], assignees: [me] }),
      item("Mix02", "Col001", "Call the band"),
      item("Mix03", "Col001", "Fix the gate", {
        priority: "urgent",
        deadline: "2026-10-12",
        deadlineAllDay: true,
        tags: [tent, { ...tent, id: "Tag010", name: "Gates" }],
        assignees: [me, kim, { ...kim, id: "55555555-5555-4555-8555-555555555555", displayName: "Mia Example" }],
      }),
      item("Mix04", "Col001", "Set up the stage", {
        startsAt: "2026-10-21T08:00:00.000Z",
        endsAt: "2026-10-21T10:00:00.000Z",
        assignees: [me, kim],
      }),
      item("Mix05", "Col001", "Rent the chairs", { priority: "high", assignees: [kim, me] }),
    ];
    const buckets = columns.map((column) =>
      bucket(
        { key: `column:${column.id}`, label: column.name, color: column.color, kind: "column", columnId: column.id, isDone: column.isDone },
        column.id === "Col001" ? mixed : [],
      ),
    );
    for (const javaScript of [false, true]) {
      const page = await open(desktop, { locale: "en", now: reactionNow, buckets }, { javaScript });
      try {
        await settled(page);
        const board = await page.evaluate(() => {
          const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-spaces-kanban-column="column:Col001"] article'));
          const plain = getComputedStyle(cards[1]!).backgroundColor;
          const urgent = cards[2]!;
          const done = document.querySelector('[data-spaces-kanban-column="column:Col004"]')!;
          const body = done.querySelector(":scope > header ~ div")! as HTMLElement;
          return {
            cards: cards.length,
            urgentTinted: getComputedStyle(urgent).backgroundColor !== plain,
            urgentSays: urgent.querySelector('[id^="spaces-kanban-card-meta-"]')?.textContent?.includes("Urgent"),
            emptyColumn: { text: body.innerText.trim(), controls: body.querySelectorAll("button, a, [role='button']").length },
            columnCreate: done.querySelectorAll("header [data-spaces-kanban-column-create]").length,
            // The meta line gives way in its words, never in its people: every face stands whole inside it.
            cutPeople: cards
              .filter((card) => {
                const line = card.querySelector('[id^="spaces-kanban-card-meta-"]')!.getBoundingClientRect();
                return Array.from(card.querySelectorAll('[id^="spaces-kanban-card-meta-"] [data-k2-part="Avatar"]')).some(
                  (face) => face.getBoundingClientRect().right > line.right + 0.5,
                );
              })
              .map((card) => card.querySelector("[data-item-id]")!.getAttribute("data-item-id")),
            // The tag name gives way before the date does.
            dateCut: (() => {
              const date = cards[0]!.querySelector<HTMLElement>("[data-spaces-kanban-card-when] > span")!;
              return date.scrollWidth > date.clientWidth;
            })(),
          };
        });
        expect(board).toEqual({
          cards: 5,
          urgentTinted: false,
          urgentSays: true,
          emptyColumn: { text: "No items", controls: 0 },
          columnCreate: 1,
          cutPeople: [],
          dateCut: false,
        });
      } finally {
        await page.context().close();
      }
    }
  }, 30_000);

  // Crowded metadata wraps: dates, labels and people remain visible and whole.
  test("crowded metadata wraps without clipping labels, dates or people", async () => {
    const escalation = { id: "Tag011", spaceId: "Space1", name: "Partner escalation for the northern region", color: "#6366f1" };
    const backlog = { id: "Tag012", spaceId: "Space1", name: "Backlog", color: "#64748b" };
    const people = [me, kim, { ...kim, id: "55555555-5555-4555-8555-555555555555", displayName: "Mia Example" }];
    const crowded = [
      item("Meta01", "Col001", "Prepare the quarterly inventory count", {
        priority: "urgent",
        deadline: "2026-11-22T20:05:00.000Z",
        tags: [escalation, backlog],
      }),
      item("Meta02", "Col001", "Prepare the quarterly inventory count", {
        priority: "high",
        deadline: "2026-11-29T20:05:00.000Z",
        tags: [escalation],
        assignees: people,
      }),
      item("Meta03", "Col001", "Prepare the quarterly inventory count", {
        priority: "urgent",
        startsAt: "2026-12-10T20:05:00.000Z",
        endsAt: "2026-12-10T21:05:00.000Z",
        tags: [backlog, escalation],
        assignees: people,
      }),
      item("Meta04", "Col001", "Prepare the quarterly inventory count", { deadline: "2026-12-01T20:05:00.000Z", tags: [escalation] }),
      item("Meta05", "Col001", "Prepare the quarterly inventory count", { priority: "high", tags: [escalation], assignees: people }),
    ];
    const buckets = columns.map((column) =>
      bucket(
        { key: `column:${column.id}`, label: column.name, color: column.color, kind: "column", columnId: column.id, isDone: column.isDone },
        column.id === "Col001" ? crowded : [],
      ),
    );
    for (const view of [desktop, phone]) {
      const page = await open(view, { locale: "en", now: reactionNow, buckets });
      try {
        await settled(page);
        const problems = await page.evaluate(() =>
          Array.from(document.querySelectorAll<HTMLElement>('[data-spaces-kanban-column="column:Col001"] article')).flatMap((card) => {
            const id = card.querySelector("[data-item-id]")!.getAttribute("data-item-id");
            const line = card.querySelector<HTMLElement>('[id^="spaces-kanban-card-meta-"]')!.getBoundingClientRect();
            const shown = (box: DOMRect) =>
              box.width > 0 && box.height > 0 && box.top < line.bottom - 0.5 && box.bottom > line.top + 0.5 && box.left < line.right - 0.5;
            const found: string[] = [];
            for (const fact of card.querySelectorAll<HTMLElement>(".spaces-kanban-card-fact")) {
              const box = fact.getBoundingClientRect();
              if (!shown(box)) found.push(`${id} fact hidden`);
              const what =
                fact.dataset.spacesKanbanCardWhen !== undefined ? "date" : fact.dataset.spacesKanbanCardTag !== undefined ? "tag" : "fact";
              if (box.right > line.right + 0.5 || box.bottom > line.bottom + 0.5) found.push(`${id} ${what} cut by the line`);
              const date = fact.matches("[data-spaces-kanban-card-when]") ? fact.querySelector<HTMLElement>(":scope > span") : null;
              if (date && date.scrollWidth > date.clientWidth) found.push(`${id} date cut`);
              const name = fact.matches("[data-spaces-kanban-card-tag]")
                ? fact.querySelector<HTMLElement>(".truncate, .spaces-kanban-card-meta")
                : null;
              if (name && name.getBoundingClientRect().width < 24) found.push(`${id} tag shrunk to its separator`);
              if (name && (name.scrollWidth > name.clientWidth || getComputedStyle(name).textOverflow === "ellipsis"))
                found.push(`${id} tag clipped`);
            }
            for (const face of card.querySelectorAll('[id^="spaces-kanban-card-meta-"] [data-k2-part="Avatar"]'))
              if (face.getBoundingClientRect().right > line.right + 0.5) found.push(`${id} face cut`);
            return found;
          }),
        );
        expect({ width: view.width, problems }).toEqual({ width: view.width, problems: [] });
      } finally {
        await page.context().close();
      }
    }
  }, 30_000);
});

describePart("columns", "Spaces Kanban board in a browser", () => {
  test("keyboard: a column header menu moves a column, announces it, and keeps focus", async () => {
    const page = await open(desktop, { locale: "en", buckets: withAutomaticColumns() });
    try {
      columnOrders.splice(0);
      await page.locator('[data-spaces-kanban-column-menu="virtual:blocked"] button').focus();
      await page.keyboard.press("Enter");
      await page.getByRole("menuitem", { name: "Move right" }).waitFor();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => window.document.querySelector("[data-spaces-kanban-column-status]")?.textContent !== "");
      expect(columnOrders).toEqual([{ columnIds: ["Col001", "Col002", "blocked", "Col003", "overdue", "Col004"] }]);
      expect(await columnTitles(page)).toEqual(["To do", "In progress", "Blocked", "Review", "Overdue", "Done"]);
      expect(await page.locator("[data-spaces-kanban-column-status]").textContent()).toBe("Blocked is now column 3 of 6");
      await page.waitForFunction(
        () =>
          window.document.activeElement?.closest("[data-spaces-kanban-column-menu]")?.getAttribute("data-spaces-kanban-column-menu") ===
          "virtual:blocked",
      );
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a column's + opens the task form directly in that column", async () => {
    const page = await open(desktop, { locale: "en" });
    try {
      const column = page.locator('[data-spaces-kanban-column="column:Col002"]');
      const create = column.getByRole("button", { name: "New task in “In progress”", exact: true });
      expect(await create.count()).toBe(1);
      expect(await create.evaluate((button) => button.closest("[data-spaces-kanban-column-create]") !== null)).toBe(true);
      await create.click();
      await page.getByRole("dialog").getByRole("textbox", { name: "Title" }).waitFor();
      expect(await page.getByRole("menuitem", { name: /^Blank task/ }).count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("readers get no drag affordance and no column menu", async () => {
    const page = await open(desktop, { locale: "en", buckets: withAutomaticColumns(), canWrite: false });
    try {
      expect(await page.locator("[data-spaces-kanban-column-handle]").count()).toBe(0);
      expect(await page.locator("[data-spaces-kanban-column-menu]").count()).toBe(0);
      expect(await page.locator("[data-dnd-card-handle]").count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a folded automatic column is a narrow strip that refuses drops", async () => {
    const page = await open(desktop, { locale: "de", buckets: withAutomaticColumns("de"), folded: ["virtual:blocked"] });
    try {
      moves.splice(0);
      const strip = page.locator('[data-spaces-kanban-fold="virtual:blocked"]');
      expect(await strip.getAttribute("aria-label")).toBe("Blockiert 2, ausklappen");
      expect((await page.locator('[data-spaces-kanban-column="virtual:blocked"]').boundingBox())!.width).toBe(40);
      await drag(page, await cardHandle(page, "Ask the bakery"), await center(strip));
      await page.waitForSelector('[data-spaces-kanban-fold="virtual:blocked"][data-spaces-kanban-no-drop]');
      await page.mouse.up();
      await page.waitForTimeout(200);
      expect(moves).toEqual([]);
      expect(await dragAnnouncements(page)).toContain("Ask the bakery about a stand nicht verschoben; Blockiert füllt sich von selbst");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("phone: automatic columns and their header controls fit at 390 px, and the column menu works by tap", async () => {
    for (const theme of ["light", "dark"] as const) {
      const page = await open(phone, { locale: "de", buckets: withAutomaticColumns("de") }, { theme });
      try {
        const fit = await page.evaluate(() => {
          const sections = Array.from(window.document.querySelectorAll<HTMLElement>('[role="region"] section[data-spaces-kanban-column]'));
          return {
            documentOverflow: window.document.documentElement.scrollWidth > window.document.documentElement.clientWidth,
            widths: sections.map((section) => Math.round(section.getBoundingClientRect().width)),
            headerOverflow: sections.some((section) => {
              const header = section.querySelector("header")!;
              const right = header.getBoundingClientRect().right;
              return Array.from(header.querySelectorAll("button")).some((button) => button.getBoundingClientRect().right > right + 0.5);
            }),
            headerHeights: [
              ...new Set(sections.map((section) => Math.round(section.querySelector("header")!.getBoundingClientRect().height))),
            ],
          };
        });
        expect(fit).toEqual({
          documentOverflow: false,
          widths: [318, 318, 318, 318, 318, 318],
          headerOverflow: false,
          headerHeights: [fit.headerHeights[0]!],
        });

        columnOrders.splice(0);
        // The column stands off screen; the board snaps it in first. A v2 menu closes when its button moves, so the
        // button is tapped once the board has come to rest, as a finger would.
        const trigger = page.locator('[data-spaces-kanban-column-menu="virtual:blocked"] button');
        await trigger.scrollIntoViewIfNeeded();
        await page.evaluate(
          () =>
            new Promise<void>((resolve) => {
              const board = document.querySelector('[role="region"]')!;
              let last = board.scrollLeft;
              let still = 0;
              const tick = () => {
                still = board.scrollLeft === last ? still + 1 : 0;
                last = board.scrollLeft;
                if (still >= 10) resolve();
                else requestAnimationFrame(tick);
              };
              requestAnimationFrame(tick);
            }),
        );
        await trigger.tap();
        // The v2 menu is a sheet on the phone that slides in; a tap during the slide would scroll the page under it, and
        // a v2 menu closes when its button moves. The finger taps the entry once the sheet stands still on screen.
        const entry = page.getByRole("menuitem", { name: "Nach rechts verschieben" });
        await entry.waitFor();
        const at = await entry.evaluate(
          (element) =>
            new Promise<{ x: number; y: number }>((resolve) => {
              let last = "";
              let still = 0;
              const tick = () => {
                const box = element.getBoundingClientRect();
                const now = `${box.x},${box.y},${box.width},${box.height}`;
                const inside = box.top >= 0 && box.bottom <= window.innerHeight && box.left >= 0 && box.right <= window.innerWidth;
                still = now === last && inside ? still + 1 : 0;
                last = now;
                if (still >= 5) resolve({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
                else requestAnimationFrame(tick);
              };
              requestAnimationFrame(tick);
            }),
        );
        await page.touchscreen.tap(at.x, at.y);
        await page.waitForFunction(() => window.document.querySelector("[data-spaces-kanban-column-status]")?.textContent !== "");
        expect(columnOrders).toEqual([{ columnIds: ["Col001", "Col002", "blocked", "Col003", "overdue", "Col004"] }]);
        expect(await columnTitles(page)).toEqual(["To do", "In progress", "Blockiert", "Review", "Überfällig", "Done"]);
      } finally {
        await page.context().close();
      }
    }
  }, 60_000);
});

describePart("cards", "Spaces Kanban board in a browser", () => {
  // Design QA (W3, 01.12.): a card's people are faces in their full colour, as the mockup draws them (v2 Avatar.Stack),
  // whoever works on it first; the stack's name says who is on it.
  test("the worker leads one full-colour avatar stack in the server frame, after hydration, and after reload", async () => {
    const scenario: Scenario = { locale: "en" };
    /** The stack of "Book the stage" (Kim works on it, Robin is assigned too): its name, its faces, their colour, its box. */
    const stackOf = async (page: Page) => {
      const stack = page.locator('article:has([data-spaces-kanban-card][data-item-id="Item04"]) [data-k2-part="Avatar.Stack"]');
      expect(await stack.count()).toBe(1);
      return {
        label: await stack.getAttribute("aria-label"),
        faces: await stack.locator('[data-k2-part="Avatar"]').evaluateAll((faces) =>
          faces.map((face) => {
            const [r = 255, g = 255, b = 255] = (getComputedStyle(face).backgroundColor.match(/\d+(\.\d+)?/g) ?? []).map(Number);
            // a pale tint sits near white; a full colour is a mid tone
            return { initials: face.textContent?.trim(), full: (r + g + b) / 3 < 200 };
          }),
        ),
        box: await stack.boundingBox(),
      };
    };
    const before = await open(desktop, scenario, { javaScript: false });
    const server = await stackOf(before);
    await before.context().close();
    expect(server.label).toBe("Kim Example is on it, Robin Example");
    expect(server.faces).toEqual([
      { initials: "KE", full: true },
      { initials: "RE", full: true },
    ]);
    const page = await open(desktop, scenario);
    try {
      expect(await stackOf(page)).toEqual(server);
      await page.reload();
      await rendered(page);
      expect(await stackOf(page)).toEqual(server);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("claiming a card puts me first in its stack in the same card element and keeps its height", async () => {
    claimedItem = null;
    const page = await open(desktop, { locale: "en" });
    try {
      const card = page.locator("article", { has: page.locator('[data-spaces-kanban-card][data-item-id="Item01"]') });
      const stack = card.locator('[data-k2-part="Avatar.Stack"]');
      expect(await stack.getAttribute("aria-label")).toBe("Robin Example");
      expect(
        await keptThrough(card, async () => {
          await card.hover();
          await card.getByRole("button", { name: "I'm on it", exact: true }).click();
          await page.waitForFunction(
            () =>
              document.querySelector('article:has([data-item-id="Item01"]) [data-k2-part="Avatar.Stack"]')?.getAttribute("aria-label") ===
              "Robin Example is on it",
          );
        }),
      ).toEqual({ replaced: false, heightChange: 0 });
      // the claim reports itself as the page's v2 toast, and the card now offers the release
      await page.locator('.k2-toast[data-type="success"]').filter({ hasText: "You're on it" }).waitFor();
      expect(await card.getByRole("button", { name: "Release", exact: true }).count()).toBe(1);
      expect(await stack.locator('[data-k2-part="Avatar"]').count()).toBe(1);
    } finally {
      claimedItem = null;
      await page.context().close();
    }
  }, 60_000);

  test("a card's faces stand whole inside its line of facts on desktop and phone, and hovering moves nothing", async () => {
    for (const [view, theme] of [
      [desktop, "light"],
      [phone, "dark"],
    ] as const) {
      const page = await open(view, { locale: "en" }, { theme });
      try {
        const card = page.locator('article:has([data-item-id="Item04"])');
        await card.scrollIntoViewIfNeeded();
        const cut = await card.evaluate((element) => {
          const line = element.querySelector('[id^="spaces-kanban-card-meta-"]')!.getBoundingClientRect();
          return Array.from(element.querySelectorAll('[data-k2-part="Avatar"]')).filter((face) => {
            const box = face.getBoundingClientRect();
            return box.left < line.left - 0.5 || box.right > line.right + 0.5 || box.width === 0;
          }).length;
        });
        expect(cut).toBe(0);
        const before = await layout(page);
        await hoverInPlace(card);
        expect(await layout(page)).toEqual(before);
      } finally {
        await page.context().close();
      }
    }
  }, 60_000);

  // A swipe through the browser's touch pipeline needs Chromium's input protocol: Playwright drives WebKit's touch
  // input only as a whole tap.
  test.skipIf(browserName === "webkit")(
    "phone: a swipe that starts on a column title scrolls the board and never reorders it",
    async () => {
      const page = await open(phone, { locale: "en", buckets: withAutomaticColumns() });
      try {
        columnOrders.splice(0);
        const board = page.locator('[role="region"]');
        await board.evaluate((element) => {
          element.scrollLeft = 100;
        });
        const title = (await page.locator('[data-spaces-kanban-column="virtual:blocked"] h3').boundingBox())!;
        const y = title.y + title.height / 2;
        let x = Math.min(title.x + title.width - 8, 380);
        // A plain swipe through the browser's touch pipeline, no hold: one finger moving left in small steps.
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        for (let step = 0; step < 15; step++) {
          x -= 24;
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
          await page.waitForTimeout(16);
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.waitForTimeout(300);
        expect(columnOrders).toEqual([]);
        expect(await columnTitles(page)).toEqual(["To do", "Blocked", "In progress", "Review", "Overdue", "Done"]);
        expect(await board.evaluate((element) => element.scrollLeft)).toBeGreaterThanOrEqual(100);
      } finally {
        await page.context().close();
      }
    },
    30_000,
  );
});

// Reactions live only in these buckets; the default board keeps its original card geometry.
const reactionNow = "2026-10-17T12:00:00.000Z";
const cardReactions: SpaceItemReaction[] = ["👍", "❤️", "🎉", "👀", "🚀"].map((emoji, index) => ({
  emoji,
  count: index === 1 ? 2 : 1,
  own: index === 1,
  people: [{ kind: "user", id: kim.id, displayName: kim.displayName }],
}));
const reactionScenario = (canWrite = true): Scenario => ({
  locale: "en",
  served: true,
  now: reactionNow,
  canWrite,
  buckets: [
    bucket({ key: "column:Col001", label: "To do", color: columns[0]!.color, kind: "column", columnId: "Col001", isDone: false }, [
      item("React01", "Col001", "Discuss the fair", { updatedAt: reactionNow, reactions: cardReactions }),
      item("React02", "Col001", "Order the signs", { updatedAt: reactionNow, deadline: "2026-10-18T12:00:00.000Z", assignees: [me] }),
      item("React03", "Col001", "Keep the queue steady", { updatedAt: reactionNow }),
    ]),
    bucket({ key: "virtual:overdue", label: "Overdue", color: null, kind: "overdue", columnId: null, isDone: false }, [
      item("ReactFull", "Col001", "Confirm all the stands", {
        updatedAt: reactionNow,
        deadline: "2026-10-16",
        deadlineAllDay: true,
        assignees: [me, kim],
        // The automatic column's status is read out but not shown beside the date and tag.
        tags: [{ id: "Tag020", spaceId: "Space1", name: "Main stage and sound", color: "#f59e0b" }],
        // Reactions remain in the item data, while the card shows none.
        reactions: cardReactions.slice(0, 2),
      }),
    ]),
  ],
});
const reactionCard = (page: Page, id = "React01") => page.locator(`article:has(a[data-spaces-kanban-card][data-item-id="${id}"])`);
/** Each card's box and the top of its first facts line, in page pixels. */
const cardBoxes = (page: Page) =>
  page.locator("article").evaluateAll((cards) =>
    cards.map((card) => {
      const { x, y, width, height } = card.getBoundingClientRect();
      return { x, y, width, height };
    }),
  );

// Two title lines, readable facts that may wrap, and people clear of the overlay claim. Reactions stay in the detail.
describePart("cards", "Spaces Kanban cards", () => {
  for (const ownClaim of [false, true])
    test(`390 touch: ${ownClaim ? "release" : "claim"} stays in the detail while card people stay visible`, async () => {
      const scenario = reactionScenario();
      if (ownClaim)
        scenario.buckets![0]!.items[1]!.claim = {
          id: "55555555-5555-4555-8555-555555555555",
          actor: { kind: "user", id: me.id },
          displayName: me.displayName,
          avatarHash: null,
          claimedAt: reactionNow,
        };
      const page = await open(phone, scenario);
      try {
        expect(await page.evaluate(() => matchMedia("(hover: none)").matches && matchMedia("(pointer: coarse)").matches)).toBe(true);
        for (const id of ["React01", "React02", "ReactFull"]) {
          const card = reactionCard(page, id);
          await settled(page);
          const people = await card.locator("[data-spaces-kanban-card-people]").evaluate((slot) => {
            const person = slot.firstElementChild!;
            let opacity = 1;
            for (let node: Element | null = person; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
            return { opacity: String(opacity), visible: person.checkVisibility() };
          });
          expect(people).toEqual({ opacity: "1", visible: true });
          const action = card.locator("[data-spaces-claim-action] button");
          await action.waitFor({ state: "hidden" });
          await action.focus();
          expect(await action.evaluate((button) => button === document.activeElement)).toBe(false);
        }
      } finally {
        await page.context().close();
      }
    }, 30_000);

  // Measured in the approved mockup's live frame, ?only=kanban, at 1440: 87 px card,
  // 36 px title, 8 px gap, 22 px meta line; faces start at y=56 and end 13 px from the edge.
  for (const width of [1440, 390]) {
    for (const reveal of width === 1440 ? (["hover", "focus"] as const) : [])
      test(`${width}: ${reveal} swaps faces for the claim without collisions or moving text`, async () => {
        const page = await open({ width, height: 900, touch: width === 390 }, reactionScenario());
        try {
          for (const id of ["React01", "React02", "ReactFull"]) {
            const card = reactionCard(page, id);
            await page.mouse.move(0, 0);
            await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
            await settled(page);
            const contentBoxes = () =>
              card.evaluate((element) => {
                const card = element.getBoundingClientRect();
                // Focusing an offscreen column scrolls it into view on the phone; compare within the card.
                return [...element.querySelectorAll(".sp-kt, .spaces-kanban-card-text, [data-spaces-kanban-card-people]")].map((part) => {
                  const { x, y, width, height } = part.getBoundingClientRect();
                  return { x: x - card.x, y: y - card.y, width, height };
                });
              });
            const before = await contentBoxes();
            if (reveal === "hover") await hoverInPlace(card);
            else await card.locator("[data-spaces-claim-action] button").focus();
            await settled(page);
            const collision = await card.evaluate((element) => {
              const action = element.querySelector("[data-spaces-claim-action] button")!;
              const button = action.getBoundingClientRect();
              const painted = (node: Element) => {
                for (let part: Element | null = node; part; part = part.parentElement) {
                  const style = getComputedStyle(part);
                  if (style.visibility === "hidden" || Number(style.opacity) === 0) return false;
                }
                return true;
              };
              const faces = [...element.querySelectorAll("[data-k2-part='Avatar'], .spaces-kanban-card-nobody")].filter(painted);
              const slot = element.querySelector("[data-spaces-kanban-card-people]")!.getBoundingClientRect();
              return {
                actionPainted: painted(action),
                actionOnFirstMetaLine: button.top + button.height / 2 === slot.top + slot.height / 2,
                // A swapped-out face keeps its layout box, but paints no content. Test every face still on screen.
                intersectingFaces: faces.filter((face) => {
                  const box = face.getBoundingClientRect();
                  return box.left < button.right && box.right > button.left && box.top < button.bottom && box.bottom > button.top;
                }).length,
              };
            });
            expect(collision).toEqual({ actionPainted: true, actionOnFirstMetaLine: true, intersectingFaces: 0 });
            expect(await contentBoxes()).toEqual(before);
            if (width === 1440) {
              await page.mouse.move(0, 0);
              await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
              await settled(page);
              expect(await card.locator("[data-spaces-kanban-card-people]").evaluate((slot) => getComputedStyle(slot).opacity)).toBe("1");
              expect(await contentBoxes()).toEqual(before);
            }
          }
        } finally {
          await page.context().close();
        }
      }, 30_000);

    test(`${width}: short metadata and faces share the mockup's third row`, async () => {
      const scenario = reactionScenario();
      scenario.buckets![0]!.items[1]!.tags = [{ id: "Tag020", spaceId: "Space1", name: "Hall", color: "#f59e0b" }];
      const page = await open({ width, height: 900, touch: width === 390 }, scenario);
      try {
        const card = reactionCard(page, "React02");
        const geometry = await card.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const meta = element.querySelector("[data-spaces-kanban-card-footer]")!.getBoundingClientRect();
          const face = element.querySelector("[data-k2-part='Avatar']")!.getBoundingClientRect();
          return { height: box.height, metaHeight: meta.height, faceTop: face.top - box.top, faceRight: box.right - face.right };
        });
        expect(Math.abs(geometry.height - 87)).toBeLessThanOrEqual(2);
        expect(geometry.metaHeight).toBe(22);
        expect(Math.abs(geometry.faceTop - 56)).toBeLessThanOrEqual(2);
        expect(Math.abs(geometry.faceRight - 13)).toBeLessThanOrEqual(2);
        const before = await cardBoxes(page);
        await card.locator("a[data-spaces-kanban-card]").focus();
        await settled(page);
        expect(await cardBoxes(page)).toEqual(before);
      } finally {
        await page.context().close();
      }
    }, 30_000);

    test(`${width}: a long label wraps whole words below the first-line faces`, async () => {
      const scenario = reactionScenario();
      scenario.buckets![1]!.items[0]!.tags![0]!.name = "Warehouse purchasing and northern region logistics";
      const page = await open({ width, height: 900, touch: width === 390 }, scenario);
      try {
        const geometry = await reactionCard(page, "ReactFull").evaluate((element) => {
          const meta = element.querySelector("[data-spaces-kanban-card-footer]")!.getBoundingClientRect();
          const faces = element.querySelector("[data-spaces-kanban-card-people]")!.getBoundingClientRect();
          const date = element.querySelector("[data-spaces-kanban-card-when]")!.getBoundingClientRect();
          const label = element.querySelector("[data-spaces-kanban-card-tag] .spaces-kanban-card-meta")!;
          const words = [...label.textContent!.matchAll(/\S+/g)];
          const splitWords = words.filter((word) => {
            const range = document.createRange();
            range.setStart(label.firstChild!, word.index);
            range.setEnd(label.firstChild!, word.index + word[0].length);
            return range.getClientRects().length !== 1;
          });
          return {
            facesOnFirstLine: faces.top === meta.top,
            labelBelowDate: label.getBoundingClientRect().top >= date.bottom,
            clipped: label.scrollWidth > label.clientWidth,
            splitWords: splitWords.map((word) => word[0]),
          };
        });
        expect(geometry).toEqual({ facesOnFirstLine: true, labelBelowDate: true, clipped: false, splitWords: [] });
      } finally {
        await page.context().close();
      }
    }, 30_000);

    test(`${width}: nobody stays at the right end of the first meta line`, async () => {
      const scenario = reactionScenario();
      Object.assign(scenario.buckets![0]!.items[0]!, {
        deadline: "2026-10-18T12:00:00.000Z",
        tags: [{ id: "Tag020", spaceId: "Space1", name: "Hall", color: "#f59e0b" }],
      });
      const page = await open({ width, height: 900, touch: width === 390 }, scenario);
      try {
        const geometry = await reactionCard(page).evaluate((element) => {
          const box = element.getBoundingClientRect();
          const meta = element.querySelector("[data-spaces-kanban-card-footer]")!.getBoundingClientRect();
          const nobody = element.querySelector(".spaces-kanban-card-nobody")!.getBoundingClientRect();
          return { metaHeight: meta.height, top: nobody.top - meta.top, right: box.right - nobody.right };
        });
        expect(geometry.metaHeight).toBe(22);
        expect(geometry.top).toBe(1);
        expect(Math.abs(geometry.right - 13)).toBeLessThanOrEqual(2);
      } finally {
        await page.context().close();
      }
    }, 30_000);
  }

  test("single-line and wrapped titles reserve two title lines without moving on focus", async () => {
    for (const width of [1440, 390]) {
      const scenario = reactionScenario();
      scenario.buckets![0]!.items[2]!.title = "Confirm the warehouse delivery schedule with the transport team before Friday";
      const page = await open({ width, height: 900, touch: width === 390 }, scenario);
      try {
        const oneLine = reactionCard(page, "ReactFull");
        const wrapped = reactionCard(page, "React03");
        for (const card of [oneLine, wrapped]) {
          const title = await card.locator(".sp-kt").evaluate((element) => ({
            height: element.getBoundingClientRect().height,
            lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
          }));
          expect(title.height).toBe(title.lineHeight * 2);
        }
        const before = await cardBoxes(page);
        await oneLine.locator("a[data-spaces-kanban-card]").focus();
        await settled(page);
        expect(await cardBoxes(page)).toEqual(before);
      } finally {
        await page.context().close();
      }
    }
  }, 30_000);

  test("a crowded phone column keeps its people inside their cards", async () => {
    const scenario = reactionScenario();
    const column = scenario.buckets![1]!;
    const full = column.items[0]!;
    column.items = Array.from({ length: 8 }, (_, index) => ({ ...full, id: `Crowd${index}` }));
    column.total = column.items.length;
    const page = await open({ width: 390, height: 500, touch: true }, scenario);
    try {
      const outside = await page.locator("article").evaluateAll((cards) =>
        cards.flatMap((card) => {
          const box = card.getBoundingClientRect();
          return [...card.querySelectorAll("[data-k2-part='Avatar'], .spaces-kanban-card-nobody")]
            .filter((face) => face.getBoundingClientRect().bottom > box.bottom)
            .map(() => card.querySelector("[data-item-id]")!.getAttribute("data-item-id"));
        }),
      );
      expect(outside).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  for (const width of [1440, 390])
    test(`${width}: long meta labels stay whole before and after the claim appears`, async () => {
      const scenario = reactionScenario();
      const name = "Warehouse purchasing and northern region logistics";
      for (const column of scenario.buckets ?? [])
        for (const task of column.items)
          if (task.id === "ReactFull") task.tags = [{ id: "Tag020", spaceId: "Space1", name, color: "#f59e0b" }];
      const page = await open({ width, height: 900, touch: width === 390 }, scenario);
      try {
        const card = reactionCard(page, "ReactFull");
        const label = card.locator("[data-spaces-kanban-card-tag] .spaces-kanban-card-meta").first();
        await settled(page);
        const before = await cardBoxes(page);
        const labelState = () =>
          label.evaluate((element) => ({
            text: element.textContent,
            clipped: element.scrollWidth > element.clientWidth,
            ellipsis: getComputedStyle(element).textOverflow === "ellipsis",
          }));
        expect(await labelState()).toEqual({ text: name, clipped: false, ellipsis: false });
        await card.locator("a[data-spaces-kanban-card]").focus();
        await settled(page);
        expect(await labelState()).toEqual({ text: name, clipped: false, ellipsis: false });
        expect(await cardBoxes(page)).toEqual(before);
      } finally {
        await page.context().close();
      }
    }, 30_000);

  test("a card shows no reactions, also when its item has some, and offers none", async () => {
    const page = await open(desktop, reactionScenario());
    try {
      await settled(page);
      for (const id of ["React01", "ReactFull"]) {
        const text = (await reactionCard(page, id).textContent()) ?? "";
        expect(text).not.toContain("❤️");
        expect(text).not.toContain("👍");
      }
      expect(await page.locator("[data-spaces-reaction-count]").count()).toBe(0);
      await hoverInPlace(reactionCard(page));
      expect(await page.locator('button[aria-label="Add reaction"]').count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  // the German form ("So., 18. Okt.") follows the person's date settings, which this page leaves at their default;
  // presentation/deadline.test.ts pins both languages
  for (const [locale, day] of [["en", "Sun, Oct 18"]] as const)
    test(`${locale}: a task's due date names its day only, no time`, async () => {
      const page = await open(desktop, { ...reactionScenario(), locale });
      try {
        // "Order the signs" is due at 12:00 UTC on Oct 18; the card says the day, the detail the time
        const when = reactionCard(page, "React02").locator("[data-spaces-kanban-card-when]");
        expect((await when.textContent())?.trim()).toBe(day);
      } finally {
        await page.context().close();
      }
    }, 30_000);

  test("a date and long label may grow the card while the people stay in its first meta line", async () => {
    const page = await open(desktop, reactionScenario());
    try {
      await settled(page);
      const full = reactionCard(page, "ReactFull");
      const plain = reactionCard(page, "React03");
      const footer = await full.locator("[data-spaces-kanban-card-footer]").evaluate((element) => element.getBoundingClientRect().height);
      expect(footer).toBeGreaterThan(22);
      expect((await full.boundingBox())!.height).toBeGreaterThan((await plain.boundingBox())!.height);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("the grip shows only under the pointer or with the focus, and showing it moves nothing", async () => {
    for (const view of [desktop, phone]) {
      const page = await open(view, reactionScenario());
      try {
        const card = reactionCard(page, "React02");
        const grip = card.locator("[data-dnd-card-handle]");
        const shown = () => grip.evaluate((element) => Number(getComputedStyle(element.parentElement!).opacity));
        if (view === desktop) await page.mouse.move(0, 0);
        await settled(page);
        expect(await shown()).toBe(0);
        const before = await cardBoxes(page);
        await card.locator("a[data-spaces-kanban-card]").focus();
        await settled(page);
        expect(await shown()).toBe(1);
        expect(await cardBoxes(page)).toEqual(before);
        if (view === desktop) {
          await card.locator("a[data-spaces-kanban-card]").blur();
          await hoverInPlace(card);
          await settled(page);
          expect(await shown()).toBe(1);
          expect(await cardBoxes(page)).toEqual(before);
        }
      } finally {
        await page.context().close();
      }
    }
  }, 30_000);

  test("iPad landscape: holding the card's body still lifts it", async () => {
    const page = await open(iPadLandscape, reactionScenario());
    try {
      await page.evaluate(() => (document.documentElement.dataset.k2bInput = "touch"));
      const body = reactionCard(page).locator("a[data-spaces-kanban-card] p").first();
      const from = await center(body);
      await touchPointer(body, "pointerdown", 72, from);
      try {
        await waitForLiftedCards(page, ["React01"]);
        expect(await liftedCards(page)).toEqual(["React01"]);
      } finally {
        await touchPointer(body, "pointerup", 72, from);
      }
      await waitForLiftedCards(page, []);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("writer Tab order is grip, claim, card link", async () => {
    const page = await open(desktop, reactionScenario());
    try {
      const card = reactionCard(page);
      const grip = card.locator("[data-dnd-card-handle]");
      await grip.focus();
      expect(await grip.evaluate((element) => element === document.activeElement)).toBe(true);
      for (const selector of ["[data-spaces-claim-action] button", "a[data-spaces-kanban-card]"]) {
        await page.keyboard.press("Tab");
        expect(await card.locator(selector).evaluate((element) => element === document.activeElement)).toBe(true);
      }
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("readers see no reactions and no reserved row", async () => {
    const page = await open(desktop, reactionScenario(false));
    try {
      await settled(page);
      expect(await page.locator("[data-spaces-reaction-count]").count()).toBe(0);
      expect(await page.locator('button[aria-label="Add reaction"]').count()).toBe(0);
      // A reader's card is its title and its facts line, nothing more.
      const plain = reactionCard(page, "React03");
      const footer = await plain.locator("[data-spaces-kanban-card-footer]").evaluate((element) => element.getBoundingClientRect().height);
      expect(footer).toBe(22);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  for (const view of [desktop, phone])
    test(`${view.width}: a column whose next page finds no server says so in the page's language, whole, and loads it on retry`, async () => {
      const buckets = unfiltered().map((bucket) => (bucket.columnId === "Col001" ? { ...bucket, total: 4, totalPages: 2 } : bucket));
      const page = await open(view, { locale: "de", buckets });
      const filter = "**/api/spaces/Space1/items/filter";
      try {
        const column = page.locator(".sp-col", { has: page.getByText("Order banners for the spring fair") });
        await page.route(filter, (route) => route.abort("internetdisconnected"));
        await column.locator(".sp-colmore button").click();
        const failed = column.locator('[data-k2-part="Failed"]');
        await failed.waitFor();
        expect(await failed.innerText()).toMatch(/Die Einträge konnten nicht geladen werden\.\s+Erneut versuchen/);
        const placed = await failed.evaluate((state) => {
          const box = state.getBoundingClientRect();
          const retry = state.querySelector("button")!;
          const words = document.createRange();
          words.setStartBefore(retry.parentElement!.firstChild!);
          words.setEndBefore(retry);
          const lines = [...words.getClientRects()].filter((line) => line.width > 0);
          const presses = [...retry.getClientRects()];
          const height = Number.parseFloat(getComputedStyle(retry.parentElement!).lineHeight);
          return {
            inside: [...lines, ...presses].every((line) => line.left >= box.left - 0.5 && line.right <= box.right + 0.5),
            overlaps: lines.some((line) =>
              presses.some(
                (press) =>
                  Math.min(line.right, press.right) - Math.max(line.left, press.left) > 1 &&
                  Math.min(line.bottom, press.bottom) - Math.max(line.top, press.top) > 4,
              ),
            ),
            lines: Math.round(retry.parentElement!.getBoundingClientRect().height / height),
            cards: state.closest(".sp-col")!.querySelectorAll("[data-spaces-kanban-card]").length,
          };
        });
        if (process.env.SPACES_SCREENSHOTS)
          await page.screenshot({
            path: resolve(import.meta.dir, "../../../../../../..", process.env.SPACES_SCREENSHOTS, `board-no-server-${view.width}.png`),
          });
        expect(placed).toMatchObject({ inside: true, overlaps: false, cards: 3 });
        expect(placed.lines).toBeLessThanOrEqual(3);
        await page.unroute(filter);
        const late = { ...items[1]!, id: "Item91", title: "Print the site plan" };
        await page.route(filter, (route) =>
          route.fulfill({ json: { items: [late], total: 4, page: 2, pageSize: 3, totalPages: 2, unfilteredTotal: 4 } }),
        );
        await failed.getByRole("button", { name: "Erneut versuchen" }).click();
        await column.getByText("Print the site plan").waitFor();
        expect(await failed.count()).toBe(0);
      } finally {
        await page.context().close();
      }
    }, 60_000);

  test("the server frame and hydrated board agree with reactions in light and dark", async () => {
    for (const theme of ["light", "dark"] as const) {
      const scenario = reactionScenario();
      const serverPage = await open(desktop, scenario, { javaScript: false, theme });
      let serverLayout: Awaited<ReturnType<typeof layout>>;
      try {
        serverLayout = await layout(serverPage);
      } finally {
        await serverPage.context().close();
      }
      const page = await open(desktop, scenario, { theme });
      try {
        expect(await layout(page)).toEqual(serverLayout);
      } finally {
        await page.context().close();
      }
    }
  }, 30_000);
});
