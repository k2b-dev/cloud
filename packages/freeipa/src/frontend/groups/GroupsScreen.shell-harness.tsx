import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import GroupsScreen, { type GroupsScreenProps } from "./GroupsScreen";

/**
 * The real screen inside the real page, for pictures of what a click opens: it takes the place of the page's island
 * with the props the test wrote into `#harness-props`.
 */
const props: GroupsScreenProps = JSON.parse(document.getElementById("harness-props")?.textContent ?? "null");
const island = document.querySelector('solid-island[data-file="GroupsScreen.island.tsx"]');
if (!island) throw new Error("The page has no GroupsScreen.island.tsx");
island.replaceChildren();
render(
  () => (
    <LocaleProvider locale="de">
      <GroupsScreen {...props} />
    </LocaleProvider>
  ),
  island,
);
document.body.dataset.ready = "true";
