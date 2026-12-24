import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import GroupsScreen, { type GroupsScreenProps } from "../groups/GroupsScreen";
import PeopleScreen, { type PeopleScreenProps } from "./PeopleScreen";

/**
 * Personen or Gruppen alive inside the real page: the screen takes the place of the page's island, under the shell's own
 * rail, with the props the page itself got (`#screen-props`).
 */
const data = document.getElementById("screen-props");
const screen = data?.dataset.screen;
const island = document.querySelector(`solid-island[data-file="${screen}.island.tsx"]`);
if (!island || !data?.textContent) throw new Error("The page has no such island or no props");
const text = data.textContent;
island.replaceChildren();
render(
  () => (
    <LocaleProvider locale="de">
      {screen === "GroupsScreen" ? (
        <GroupsScreen {...(JSON.parse(text) as GroupsScreenProps)} />
      ) : (
        <PeopleScreen {...(JSON.parse(text) as PeopleScreenProps)} />
      )}
    </LocaleProvider>
  ),
  island,
);
document.body.dataset.ready = "true";
