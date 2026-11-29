import { LocaleProvider } from "@k2b/ui";
import { Empty, Pane } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import DocumentsScreen from "../documents/DocumentsScreen";
import BasesOverview from "../overview/BasesOverview";
import { basesQuery, parseBasesAddress } from "../overview/bases-query";
import { navigationState } from "../workspace/navigation-catalog";
import type { PublicOkWorkspaceState } from "../workspace/workspace-public-state-model";
import BaseHome from "./BaseHome";
import {
  baseHomeFixture,
  basesFixture,
  documentsFixture,
  type FixtureVariant,
  homeActivityFixture,
  templateDocumentsFixture,
} from "./frame.browser-fixture";
import GridsFrame from "./GridsFrame";
import { homeTab, resourcesQuery } from "./resources-query";

/**
 * The bases overview and a base home for a browser test, rendered as the server renders them for the page's
 * address: the address is parsed with the same declarations, the data comes from the invented fixtures. `…/query`
 * renders the bare frame of another screen of the base, as the query screen passes it its main action (with `?open=`
 * a table's page).
 */
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const variant = (document.documentElement.dataset.variant ?? "plain") as FixtureVariant;
const params = new URLSearchParams(location.search);

/** Another screen of the base in the shared frame: its main action through `primary`, its body left empty. */
const QueryFrame = () => {
  const state = {
    ...baseHomeFixture(variant, { edit: params.get("edit") === "true", groups: params.has("groups") }),
    route: { kind: "query" },
  } as PublicOkWorkspaceState;
  // `?open=<table>`: the frame as a table's page holds it, with that table as the open place of the sidebar
  const open = params.get("open");
  const nav = navigationState(state);
  return (
    <GridsFrame
      state={open ? { ...nav, route: { kind: "records", activeKey: `table:${open}`, activeTableId: open } } : nav}
      activeKeys={[]}
      primary={() => ({ label: "Neue Abfrage", icon: "plus", href: "/app/grids/Bas001/query" })}
    >
      <Pane label="Abfrage">
        <Empty icon="code" text="Abfrage" />
      </Pane>
    </GridsFrame>
  );
};

render(
  () => (
    <LocaleProvider locale="de">
      {location.pathname.endsWith("/documents") ? (
        <DocumentsScreen {...documentsFixture(variant, params)} />
      ) : location.pathname.includes("/document/") ? (
        <DocumentsScreen {...templateDocumentsFixture(variant, params)} />
      ) : location.pathname === "/app/grids" ? (
        <BasesOverview state={parseBasesAddress(basesQuery("de"), params).state} {...basesFixture(variant, params)} />
      ) : location.pathname.endsWith("/query") ? (
        <QueryFrame />
      ) : (
        (() => {
          const state = baseHomeFixture(variant, { edit: params.get("edit") === "true", groups: params.has("groups") });
          return (
            <BaseHome
              state={state}
              query={resourcesQuery("de").parse(params).state}
              tab={homeTab(params)}
              activity={homeActivityFixture(variant)}
            />
          );
        })()
      )}
    </LocaleProvider>
  ),
  host,
);
