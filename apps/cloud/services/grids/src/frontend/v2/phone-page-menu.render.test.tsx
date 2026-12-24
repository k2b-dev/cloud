import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import "./_harness/ssr-test-plugin";

const { ShellContentStateContext } = await import("@k2b/cloud/ssr/shell-content-state");
const { LocaleProvider } = await import("@k2b/ui");
const { default: BaseHome } = await import("./bases/BaseHome.island.tsx");
const { default: RecordScreen } = await import("./record/RecordScreen.island.tsx");
const { default: TableScreen } = await import("./table/TableScreen.island.tsx");
const { FIXTURE_NOW, FIXTURE_TIME_ZONE, SWITCHER, WERKSTATT_BASE } = await import("./_fixtures/bases");
const { WERKSTATT, WERKSTATT_BASES } = await import("./_fixtures/werkstatt");
const { recordProps, tableProps, werkstattEngine } = await import("./_fixtures/werkstatt-engine");

// A Grids v2 page with a "…" in its head gives it to the Cloud shell's phone bar (`GridsV2Frame` `menu`): the server's
// render marks the page for the shell, so `Layout` shows the bar's "…" from the first frame, and the page carries the
// menu's entries for a press before its island runs. The head's own "…" is `Menu hosted`, so it leaves the head there.

/** The page as the server renders it inside `Layout`, and what it marked for the shell. */
const render = (page: () => JSX.Element) => {
  const state = { workspaceNavigation: false, ownTitle: false, pageMenu: false };
  const html = renderToString(() =>
    createComponent(ShellContentStateContext.Provider, {
      value: state,
      get children() {
        return createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return page();
          },
        });
      },
    }),
  );
  return { html, state };
};

/** The head's button of the menu with this name. */
const button = (html: string, label: string) => html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? "";

/** The menu the page carries for the phone bar: its name and its entries' labels. */
const carried = (html: string) => {
  const json = html.match(/<script[^>]*data-cloud-workspace-navigation[^>]*>([\s\S]*?)<\/script>/)?.[1];
  const menu = json ? (JSON.parse(json) as { menu?: { label: string; items: { label: string }[] } }).menu : undefined;
  return menu && { label: menu.label, items: menu.items.map((item) => item.label) };
};

test("a base's home gives its head's \"…\" to the phone bar from the server's first frame", () => {
  const { html, state } = render(() =>
    createComponent(BaseHome, { base: WERKSTATT_BASE, bases: SWITCHER, members: 4, now: FIXTURE_NOW, timeZone: FIXTURE_TIME_ZONE }),
  );
  expect(state.pageMenu).toBe(true);
  expect(button(html, "Mehr zu dieser Base")).toContain("data-hosted");
  expect(carried(html)).toEqual({ label: "Mehr zu dieser Base", items: ["Einstellungen", "Zugriff", "In den Papierkorb"] });
});

test("a record gives its head's \"…\" to the phone bar from the server's first frame", async () => {
  const { engine, ids } = await werkstattEngine();
  const props = await recordProps(engine, `/app/grids/werkstatt/rechnungen/${ids.get("re-mia")}`);
  if (!props) throw new Error("the fixture has no record re-mia");
  const { html, state } = render(() =>
    createComponent(RecordScreen, { base: WERKSTATT, bases: WERKSTATT_BASES, timeZone: "Europe/Berlin", ...props }),
  );
  expect(state.pageMenu).toBe(true);
  expect(button(html, "Weitere Aktionen")).toContain("data-hosted");
  expect(carried(html)?.label).toBe("Weitere Aktionen");
  expect(carried(html)?.items).toHaveLength(1);
  expect(carried(html)?.items[0]).toStartWith("Zu ");
});

test("a table gives the kinds of view its phone head lets go to the phone bar from the server's first frame", async () => {
  const { engine } = await werkstattEngine();
  const props = await tableProps(engine, "/app/grids/werkstatt/rechnungen", "");
  if (!props) throw new Error("the fixture has no table rechnungen");
  const { html, state } = render(() => createComponent(TableScreen, { base: WERKSTATT, bases: WERKSTATT_BASES, ...props }));
  expect(state.pageMenu).toBe(true);
  expect(carried(html)).toEqual({ label: "Mehr zu Rechnungen", items: ["Kacheln", "Kalender"] });
});

// The shell shows its bar's "…" and a head lets its own go at one breakpoint, or at some width (a browser with a
// smaller font) the page shows two or none: both rules stand under the same media condition. `@k2b/ui` lets a hosted
// "…" go wherever it stands, also from the base's canvas head, so Grids keeps no rule of its own.
test('the shell\'s "…" and the heads that let theirs go share one breakpoint', () => {
  const condition = (file: string, selector: string) => {
    const css = readFileSync(resolve(import.meta.dir, file), "utf8");
    const at = css.indexOf(`  ${selector} {`);
    expect(at, `${file}: ${selector}`).toBeGreaterThan(0);
    return css
      .slice(0, at)
      .match(/@media ([^{]+)\{\s*$/)?.[1]
      ?.trim();
  };
  const shell = condition(
    "../../../../../../../packages/cloud/src/styles/global.css",
    ".layout-shell-content[data-page-menu] .layout-header .layout-header-page-menu",
  );
  expect(shell).toBe("not all and (min-width: 64rem)");
  expect(condition("../../../../../../../packages/ui/src/v2/v2.css", ".k2-ui[data-k2-host-menu] [data-hosted]")).toBe(shell);
});
