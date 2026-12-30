import { afterAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Hono } from "hono";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { PAGE_ANCHOR } from "../../../../scripts/checks/css-has-scope";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { User } from "../contracts/shared";
import type { RuntimeContext } from "./runtime";

// Two repository checks need to know which elements hold a page, because a name of such an element says nothing about
// the place of a CSS rule: `css-has-scope` and `css-page-wide-rules` read `PAGE_ANCHOR`. This test renders the frames
// that Cloud puts around content and takes every class between the document and that content. Their ids are made for each
// instance, so no stylesheet can name one. A new frame, or a
// new element in one, belongs in the list too. Give it a line here when its content is a page, a column, a window or a
// scroll area. A section, a card or a field inside them is a part of the page and stays out.
const root = mkdtempSync(resolve(tmpdir(), "cloud-page-frames-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { defineApp } = await import("../_internal/define-app");
const { person } = await import("../_internal/define-app.test-fixture");
const { default: AdminLayout } = await import("./AdminLayout");
const { default: Layout } = await import("./Layout");
const { default: MinimalLayout } = await import("./MinimalLayout");
const { default: PanelLayout } = await import("./PanelLayout");
const { default: PwaLayout } = await import("./PwaLayout");
const rail = await import("../services/rail-snapshot");
const settings = await import("../server/middleware/settings");
const consent = await import("./panel-consent");
const { defaultRailPreferences } = await import("../contracts/rail-preferences");
const ui = await import("@k2b/ui");
const v2 = await import("@k2b/ui/v2");
const spies = [
  spyOn(rail, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
  spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  spyOn(consent, "preloadPanelConsent").mockResolvedValue(undefined),
];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
});

const CONTENT = "[[content]]";

/** The classes from the document down to each place that holds the content. */
const namesAround = async (html: string): Promise<string[]> => {
  const open: string[][] = [];
  const found = new Set<string>();
  let places = 0;
  await new HTMLRewriter()
    .on("*", {
      element(element) {
        if (!element.canHaveContent) return;
        const names = (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
        open.push(names.map((name) => `.${name}`));
        element.onEndTag(() => void open.pop());
      },
      text(chunk) {
        if (!chunk.text.includes(CONTENT)) return;
        places++;
        for (const name of open.flat()) found.add(name);
      },
    })
    .transform(new Response(html))
    .text();
  expect(places, "places with content").toBeGreaterThan(0);
  return [...found];
};

const app = defineApp({
  id: "example",
  name: "Example",
  icon: "ti ti-box",
  description: "Example",
  baseUrl: "http://example:3000",
  routes: ["/"],
  panel: { href: "/panel", label: "Example", icon: "ti ti-box" },
});
type Env = { Variables: { runtime: RuntimeContext; user: User | undefined } };
const each = [undefined, "v2"] as const;
const server = new Hono<Env>().use(async (c, next) => {
  c.set("runtime", { apps: [{ ...app.meta, appearance: { accent: "#0f766e" } }] });
  if (c.req.query("user")) c.set("user", person);
  await next();
});
const pages: string[] = [];
type PageContext = Parameters<Parameters<typeof app.ssr<Env>>[0]>[0];
const page = (path: string, render: (c: PageContext) => JSX.Element) => {
  server.get(path, ...app.ssr<Env>((c) => () => render(c)));
  pages.push(path);
};
for (const look of each) {
  const at = look ?? "v1";
  page(`/${at}/page`, (c) => createComponent(Layout, { c, ui: look, title: "Page", children: CONTENT }));
  page(`/${at}/full-page`, (c) => createComponent(Layout, { c, ui: look, title: "Page", fullPage: true, children: CONTENT }));
  page(`/${at}/full-width`, (c) => createComponent(Layout, { c, ui: look, title: "Page", fullWidth: true, children: CONTENT }));
  page(`/${at}/focus`, (c) => createComponent(Layout, { c, ui: look, title: "Page", focusMode: true, children: CONTENT }));
  page(`/${at}/admin`, (c) => createComponent(AdminLayout, { c, ui: look, title: "Page", children: CONTENT }));
  page(`/${at}/minimal`, (c) => createComponent(MinimalLayout, { c, ui: look, children: CONTENT }));
  page(`/${at}/panel`, (c) => createComponent(PanelLayout, { c, ui: look, title: "Page", children: CONTENT }));
}
page("/reception", (c) =>
  createComponent(MinimalLayout, { c, ui: "v2", reception: { width: "share", align: "middle" }, children: CONTENT }),
);
page("/phone", (c) => createComponent(PwaLayout, { c, title: "Page", children: CONTENT }));
page("/phone/bare", (c) => createComponent(PwaLayout, { c, title: "Page", bare: true, screen: true, children: CONTENT }));

const { AppOverview, AppWorkspace, DetailPanel, PanelDialog, Panes, PullToRefresh, ScrollArea, SettingsPage } = ui;
const { Canvas, Pane, Workspace } = v2;
const mainWith = (props: { level?: string }) =>
  createComponent(AppWorkspace.Main, {
    ...props,
    get children() {
      return ["list", "item"].map((id) => createComponent(AppWorkspace.MainPane, { id, label: id, href: `/${id}`, children: CONTENT }));
    },
  });
const parts: Record<string, () => JSX.Element> = {
  "a workspace": () =>
    createComponent(AppWorkspace, {
      get children() {
        return [
          createComponent(AppWorkspace.Sidebar, {
            label: "Lists",
            get children() {
              return createComponent(AppWorkspace.SidebarBody, { children: CONTENT });
            },
          }),
          createComponent(AppWorkspace.Content, {
            get children() {
              return [
                createComponent(AppWorkspace.Main, { children: CONTENT }),
                createComponent(AppWorkspace.Detail, { id: "detail", label: "Detail", open: true, children: CONTENT }),
                createComponent(AppWorkspace.BottomDrawer, { id: "drawer", label: "Drawer", open: true, children: CONTENT }),
              ];
            },
          }),
        ];
      },
    }),
  "a workspace with panes": () => mainWith({}),
  "a workspace with levels": () => mainWith({ level: "item" }),
  "a workspace with a main column and a pane": () =>
    createComponent(AppWorkspace.Main, {
      get children() {
        return [CONTENT, createComponent(AppWorkspace.MainPane, { id: "item", label: "Item", children: CONTENT })];
      },
    }),
  "a workspace of v2": () =>
    createComponent(Workspace, {
      sidebar: CONTENT,
      get children() {
        return createComponent(Pane.Split, {
          get children() {
            return [
              createComponent(Pane, { label: "List", children: CONTENT }),
              createComponent(Pane, {
                label: "Item",
                detail: true,
                get children() {
                  return createComponent(Canvas, { label: "Drawing", children: CONTENT });
                },
              }),
            ];
          },
        });
      },
    }),
  panes: () =>
    createComponent(Panes, {
      layout: {
        version: 2,
        root: {
          type: "split",
          direction: "horizontal",
          ratio: 0.5,
          first: { type: "group", items: ["one"], active: "one" },
          second: { type: "group", items: ["two"], active: "two" },
        },
      },
      onLayoutChange: () => undefined,
      items: ["one", "two"].map((id) => ({ id, title: id, render: () => CONTENT })),
    }),
  "a detail panel": () =>
    createComponent(DetailPanel, {
      get children() {
        return createComponent(DetailPanel.Body, { children: CONTENT });
      },
    }),
  "a dialog": () =>
    createComponent(PanelDialog, {
      get children() {
        return createComponent(PanelDialog.Body, { children: CONTENT });
      },
    }),
  "a scroll area": () => createComponent(ScrollArea, { children: CONTENT }),
  "a list to pull": () => createComponent(PullToRefresh, { onRefresh: async () => undefined, children: CONTENT }),
  "a settings page": () => createComponent(SettingsPage, { title: "Settings", children: CONTENT }),
  "an overview": () =>
    createComponent(AppOverview, {
      title: "Overview",
      icon: "box",
      get children() {
        return [
          createComponent(AppOverview.Main, { title: "Main", children: CONTENT }),
          createComponent(AppOverview.Aside, { title: "Aside", children: CONTENT }),
        ];
      },
    }),
};

/** Only the browser opens a dialog, so the classes of its frame come from the options an application passes. */
const dialogs = [
  ui.panelDialogOptions,
  ui.panelDialogWideOptions,
  ui.panelDialogFixedOptions,
  ui.panelDialogWorkspaceOptions,
  ui.bottomSheetOptions,
  ui.bottomSheetAdaptiveOptions,
]
  .flatMap(({ panelClassName, contentClassName }) => `${panelClassName} ${contentClassName}`.split(" "))
  .map((name) => `.${name}`);

/** The names a component gives itself. Utilities (`flex-1`) and states (`has-panes`) name no element. */
const isOwnName = (name: string) => /^\.(?:k2b|k2|cloud|layout|minimal|app)-/.test(name);
const missing = (names: string[]) => [...new Set(names)].filter((name) => isOwnName(name) && !PAGE_ANCHOR.test(name)).sort();

test.each(pages.flatMap((path) => [path, `${path}?user=1`]))("the checks know every element that holds the page %s", async (path) => {
  const response = await server.request(path);
  expect(response.status).toBe(200);
  expect(missing(await namesAround(await response.text()))).toEqual([]);
});

test.each(Object.entries(parts))("the checks know every element that holds the content of %s", async (_name, part) => {
  expect(missing(await namesAround(renderToString(part)))).toEqual([]);
});

test("the checks know the frames of the dialogs", () => {
  expect(missing(dialogs)).toEqual([]);
});
