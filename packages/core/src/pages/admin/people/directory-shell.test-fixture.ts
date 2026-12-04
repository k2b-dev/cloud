import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import { loadShellAssets, openShellPage, type ShellAssets } from "@k2b/cloud/ssr/shell-page.test-fixture";
import type { Browser, Page } from "playwright";
import { cloudShellSheets } from "../../../../../../scripts/fixtures/cloud-shell-sheets";
import { browserTestConditions } from "../../../../../ui/test/browser";

// What the browser tests of Personen and Gruppen share: the person at the screen, the apps of the shell, the screens
// alive inside the real page, and what axe and the layout say about it.

const ui = resolve(import.meta.dir, "../../../../../ui");

export const user = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "ada.renz",
  roles: ["user", "admin"],
  provider: "local",
  profile: "user",
  givenname: "Ada",
  sn: "Renz",
  displayName: "Ada Renz",
  mail: "ada.renz@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;

const app = (id: string, name: string, icon: string) => ({
  id,
  name,
  icon: `ti ti-${icon}`,
  description: "",
  routes: [`/app/${id}`],
});
export const runtime = {
  apps: [
    { ...app("files", "Dateien", "folder"), adminHref: "/admin/files" },
    { ...app("mail", "Mail", "mail"), adminHref: "/admin/mail" },
    app("spaces", "Spaces", "layout-kanban"),
    app("grids", "Grids", "table"),
    app("notebooks", "Notizen", "notebook"),
    app("chat", "Chat", "message"),
    {
      ...app("gateway-ops", "Observability", "heart-rate-monitor"),
      routes: ["/admin/observability"],
      adminNav: [{ section: "observability", label: "O", links: [{ href: "/admin/observability", icon: "ti-x", label: "O" }] }],
    },
  ],
} as unknown as CloudRuntime;

export const shellAssets = async (): Promise<ShellAssets> =>
  loadShellAssets(await cloudShellSheets({ id: "core", css: resolve(import.meta.dir, "../../../styles/app.css") }, import.meta.dir));

/** The screens' harness: the real screen alive in the real page's island. */
export const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "directory.shell-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: browserTestConditions,
    plugins: [
      {
        name: "solid-directory-shell",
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
  if (!build.success) throw new AggregateError(build.logs, "Directory shell harness build failed");
  return build.outputs[0]!.text();
};

/** The page at `path` with its screen alive; `api` answers the list's own requests. */
export const openAlive = (
  browser: Browser,
  assets: ShellAssets,
  harness: string,
  page: { path: string; html: string; width: number; screen: "PeopleScreen" | "GroupsScreen"; props: object; api: Record<string, object> },
) =>
  openShellPage(browser, assets, {
    path: page.path,
    html: page.html,
    width: page.width,
    extra: {
      html: `<script type="application/json" id="screen-props" data-screen="${page.screen}">${JSON.stringify(page.props).replaceAll("<", "\\u003c")}</script><script src="/__directory-harness.js"></script>`,
      files: {
        "/__directory-harness.js": { type: "text/javascript; charset=utf-8", body: harness },
        ...Object.fromEntries(
          // a key with a method ("DELETE /api/…") answers that method only; a bare path answers GET
          Object.entries(page.api).map(([path, body]) => [
            path.includes(" ") ? path : `GET ${path}`,
            { type: "application/json", body: JSON.stringify(body) },
          ]),
        ),
      },
    },
  });

/** Where the hero, the column head, the first rows and an open record's lines stand. */
export const places = (tab: Page) =>
  tab.evaluate(() =>
    [...document.querySelectorAll(".pl-hero, .pl-cols, .pl-row, .pl-sec, .pl-line")]
      // rows below the window come and go with the virtual list
      .filter((element) => element.getClientRects().length > 0 && element.getBoundingClientRect().top < innerHeight)
      .slice(0, 40)
      .map((element) => {
        const box = element.getBoundingClientRect();
        const shown = Math.min(box.bottom, innerHeight) - box.top;
        return [element.className, Math.round(box.top), Math.round(box.left), Math.round(box.width), Math.round(shown)].join(" ");
      }),
  );

// axe-core is a test dependency of @k2b/ui, whose browser helpers these tests already use
const axeSource = readFileSync(createRequire(resolve(ui, "package.json")).resolve("axe-core/axe.min.js"), "utf8");
/** What axe finds against WCAG 2.0 and 2.1 A and AA, one line per rule and element. */
export const axeViolations = async (tab: Page): Promise<string[]> => {
  await tab.addScriptTag({ content: axeSource });
  return tab.evaluate(async () => {
    const { axe } = window as unknown as {
      axe: { run: (context: Document, options: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> };
    };
    const result = await axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    });
    return result.violations.flatMap((violation) => violation.nodes.map((node) => `${violation.id}: ${node.target.join(" ")}`));
  });
};
