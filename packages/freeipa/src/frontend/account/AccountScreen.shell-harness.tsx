import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import AccountScreen, { type AccountScreenProps } from "./AccountScreen";

/**
 * The real screen inside the real page, for pictures of what a click opens: it takes the place of the page's island
 * with the props the test wrote into `#harness-props`.
 */
const props: AccountScreenProps = JSON.parse(document.getElementById("harness-props")?.textContent ?? "null");
const island = document.querySelector('solid-island[data-file="AccountScreen.island.tsx"]');
if (!island) throw new Error("The page has no AccountScreen.island.tsx");
island.replaceChildren();
render(
  () => (
    <LocaleProvider locale="de">
      <AccountScreen {...props} />
    </LocaleProvider>
  ),
  island,
);
document.body.dataset.ready = "true";
