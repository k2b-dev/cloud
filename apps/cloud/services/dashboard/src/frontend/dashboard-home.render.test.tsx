import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import type { DashboardCatalogWidget } from "../shared";

const root = mkdtempSync(join(tmpdir(), "dashboard-home-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const [{ LocaleProvider }, { default: DashboardHome }] = await Promise.all([import("@k2b/ui"), import("./dashboard-home")]);

const widget = (key: string, title: string, sizes: DashboardCatalogWidget["sizes"]): DashboardCatalogWidget => ({
  key,
  appId: key.split("/")[0]!,
  appName: key.split("/")[0]!,
  appIcon: "ti ti-box",
  appHref: `/app/${key.split("/")[0]}`,
  title,
  description: `${title} widget`,
  sizes,
  defaultSize: sizes.at(-1)!,
  suggest: true,
});
const props = (board: { id: string; key: string; size: "small" | "medium" | "large" }[]) => ({
  greeting: "Hallo, Mara",
  timeZone: "UTC",
  today: "Samstag, 10. Oktober",
  apps: [],
  legalLinks: [],
  shortcuts: [],
  catalog: [
    widget("spaces/today", "Heute", ["medium", "large"]),
    widget("weather/current", "Wetter", ["small", "medium"]),
    widget("quotes/quote", "Zitat", ["small"]),
  ],
  board,
  kept: [],
  followsDefault: true,
});
const render = (input: ReturnType<typeof props>) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(DashboardHome, input);
      },
    }),
  );

test("the page renders every widget of the board at its final size and loading, before any app answered", () => {
  const html = render(
    props([
      { id: "spaces/today", key: "spaces/today", size: "large" },
      { id: "weather/current", key: "weather/current", size: "small" },
      { id: "quotes/quote", key: "quotes/quote", size: "small" },
    ]),
  );
  const tiles = [...html.matchAll(/<div[^>]*data-k2-board-tile="([^"]+)"[^>]*>/g)].map((match) => [
    match[1],
    match[0].match(/data-size="([^"]+)"/)?.[1],
  ]);
  expect(tiles).toEqual([
    ["spaces/today", "large"],
    ["weather/current", "small"],
    ["quotes/quote", "small"],
  ]);
  // Each tile has its declared title until the app answers, and holds its rows' place: no spinner, no v1 parts.
  expect(html).toContain("Heute");
  expect(html.match(/data-k2-part="Loading"/g)).toHaveLength(3);
  // Both entry points use the same live region. Only a legacy class denotes a v1 component.
  expect(html.match(/data-k2-part="Announcer"/g)).toHaveLength(1);
  expect(html).not.toMatch(/\bclass="[^"]*\bk2b-/);
  // The slow notice already has its line, empty until an app is slow, so its words move nothing.
  expect(html).not.toContain("braucht länger als sonst");
  expect(html).toContain("Samstag, 10. Oktober");
  // The tools of an arranged board exist only while it is arranged.
  expect(html).not.toContain("k2-board-tools");
  // the way into arranging stands in the foot line, not in the head
  expect(html).toContain("Dashboard anpassen");
});

test("an empty board offers to add a widget instead of a blank page", () => {
  const html = render(props([]));
  expect(html).not.toContain("data-k2-board-tile");
  expect(html).toContain("etwa deine Termine, deine Schichten oder das Wetter.");
  expect(html).toContain("Widgets hinzufügen");
});

test("widgets the server render has show at once, and the page renders the same from their JSON", () => {
  const input = {
    ...props([
      { id: "spaces/today", key: "spaces/today", size: "large" },
      { id: "weather/current", key: "weather/current", size: "small" },
    ]),
    answered: {
      "spaces/today": {
        type: "widget" as const,
        id: "spaces/today",
        key: "spaces/today",
        status: "ok" as const,
        widget: { title: "Heute", blocks: [{ kind: "status" as const, tone: "ok" as const, title: "3 Aufgaben fällig" }] },
        ms: 18,
      },
    },
  };
  const html = render(input);
  // the answered tile shows its answer, only the other one holds its place
  expect(html.match(/data-k2-part="Loading"/g)).toHaveLength(1);
  expect(html).toContain("3 Aufgaben fällig");
  // the island gets the same props as JSON: its first render is the server's markup
  expect(render(JSON.parse(JSON.stringify(input)))).toBe(html);
});

test("a capability widget renders its bound view through WidgetBlockTree in SSR and hydration props", () => {
  const input = {
    ...props([{ id: "spaces/today", key: "spaces/today", size: "large" }]),
    answered: {
      "spaces/today": {
        type: "widget" as const,
        id: "spaces/today",
        key: "spaces/today",
        status: "ok" as const,
        ms: 1,
        widget: {
          title: "Today",
          headline: "Three tasks due",
          view: { version: 1 as const, blocks: [{ kind: "Text" as const, text: "A capability answer" }] },
          blocks: [{ kind: "status" as const, tone: "info" as const, title: "Reload the page" }],
        },
      },
    },
  };
  const html = render(input);
  expect(html).toContain('data-host="widget"');
  expect(html).toContain("A capability answer");
  expect(html).toContain("Three tasks due");
  // the blocks are for a page opened before views: this page draws the view alone
  expect(html).not.toContain("Reload the page");
  expect(render(JSON.parse(JSON.stringify(input)))).toBe(html);
  // an answer that names its tile stands in the head, with its note above the view and its link behind the title
  const answer = input.answered["spaces/today"];
  const own = { ...answer, widget: { ...answer.widget, title: "Studio", meta: "2 of 9", href: "/app/spaces/studio" } };
  const ownInput = { ...input, answered: { "spaces/today": own } };
  const named = render(ownInput);
  for (const text of ["Studio", "2 of 9", "/app/spaces/studio"]) expect(named).toContain(text);
  expect(named.indexOf("2 of 9")).toBeLessThan(named.indexOf("A capability answer"));
  // the state stays first: a view that opens with a Status has the note under it
  const status = { kind: "Status" as const, items: [{ tone: "warning" as const, text: "Two apps need attention" }] };
  const stateInput = {
    ...input,
    answered: {
      "spaces/today": { ...own, widget: { ...own.widget, view: { version: 1 as const, blocks: [status, ...own.widget.view.blocks] } } },
    },
  };
  const state = render(stateInput);
  expect(state.indexOf("Two apps need attention")).toBeLessThan(state.indexOf("2 of 9"));
  expect(state.indexOf("2 of 9")).toBeLessThan(state.indexOf("A capability answer"));
});
