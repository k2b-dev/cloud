import { LocaleProvider } from "@k2b/ui";
import { Empty, Pane } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import BasesOverview from "../overview/BasesOverview";
import { basesQuery, parseBasesAddress } from "../overview/bases-query";
import QueryScreen from "../query/QueryScreen";
import { queryFixture, savedQueryFixture } from "../query/query.browser-fixture";
import { navigationState } from "../workspace/navigation-catalog";
import type { PublicOkWorkspaceState } from "../workspace/workspace-public-state-model";
import BaseHome from "./BaseHome";
import { baseHomeFixture, basesFixture, type FixtureVariant, homeActivityFixture } from "./frame.browser-fixture";
import GridsFrame from "./GridsFrame";
import { homeTab, resourcesQuery } from "./resources-query";

/**
 * The bases overview and a base home for a browser test, rendered as the server renders them for the page's
 * address: the address is parsed with the same declarations, the data comes from the invented fixtures. `…/query`
 * renders the bare frame of another screen of the base, as the query screen passes it its main action.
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
  return (
    <GridsFrame
      state={navigationState(state)}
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
      {location.pathname === "/app/grids" ? (
        <BasesOverview state={parseBasesAddress(basesQuery("de"), params).state} {...basesFixture(variant, params)} />
      ) : location.pathname.endsWith("/query") && params.has("probe") ? (
        // a bare screen in the frame, to check the frame itself (its sidebar and the New of a screen's primary)
        <QueryFrame />
      ) : location.pathname.endsWith("/query") ? (
        <QueryScreen {...queryFixture(variant, params)} />
      ) : location.pathname.endsWith("/view/V9") ? (
        <QueryScreen {...savedQueryFixture(variant, params)} />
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
