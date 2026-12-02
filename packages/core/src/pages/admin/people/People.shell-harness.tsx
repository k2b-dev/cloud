import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import PeopleScreen, { type PeopleScreenProps } from "./PeopleScreen";

/**
 * The Personen screen alive inside the real page: it takes the place of the page's island, under the shell's own rail,
 * with the props the page itself got (`#people-props`).
 */
const island = document.querySelector('solid-island[data-file="PeopleScreen.island.tsx"]');
const data = document.getElementById("people-props")?.textContent;
if (!island || !data) throw new Error("The page has no Personen island or no props");
const props: PeopleScreenProps = JSON.parse(data);
island.replaceChildren();
render(
  () => (
    <LocaleProvider locale="de">
      <PeopleScreen {...props} />
    </LocaleProvider>
  ),
  island,
);
document.body.dataset.ready = "true";
