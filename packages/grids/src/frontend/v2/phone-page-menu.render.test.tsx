import { expect, test } from "bun:test";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import "../_components/ssr-test-plugin";

const { ShellContentStateContext } = await import("@k2b/cloud/ssr/shell-content-state");
const { LocaleProvider } = await import("@k2b/ui");
const { default: BaseHome } = await import("./bases/BaseHome.island.tsx");
const { default: RecordScreen } = await import("./record/RecordScreen.island.tsx");
const { FIXTURE_NOW, FIXTURE_TIME_ZONE, SWITCHER, WERKSTATT_BASE } = await import("./_fixtures/bases");
const { WERKSTATT } = await import("./_fixtures/werkstatt");
const { recordProps, werkstattEngine } = await import("./_fixtures/werkstatt-engine");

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
  expect(carried(html)).toEqual({ label: "Mehr zu dieser Base", items: ["Einstellungen", "Zugriff", "Papierkorb"] });
});

test("a record gives its head's \"…\" to the phone bar from the server's first frame", async () => {
  const { engine, ids } = await werkstattEngine();
  const props = await recordProps(engine, `/app/grids/v2/werkstatt/rechnungen/${ids.get("re-mia")}`);
  if (!props) throw new Error("the fixture has no record re-mia");
  const { html, state } = render(() => createComponent(RecordScreen, { base: WERKSTATT, timeZone: "Europe/Berlin", ...props }));
  expect(state.pageMenu).toBe(true);
  expect(button(html, "Weitere Aktionen")).toContain("data-hosted");
  expect(carried(html)?.label).toBe("Weitere Aktionen");
  expect(carried(html)?.items).toHaveLength(1);
  expect(carried(html)?.items[0]).toStartWith("Zu ");
});
