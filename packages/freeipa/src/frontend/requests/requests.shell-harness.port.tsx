import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import RequestScreen, { type RequestView } from "./RequestScreen.port";
import RequestsScreen, { type RequestsPage } from "./RequestsScreen";

type Harness =
  | { island: "RequestsScreen.island.tsx"; props: { nav: Parameters<typeof RequestsScreen>[0]["nav"]; initial: RequestsPage } }
  | { island: "RequestScreen.port.island.tsx"; props: { view: RequestView } };

/**
 * The real screen inside the real page, for pictures of what a click opens: it takes the place of the page's island
 * with the props the test wrote into `#harness-props`. It is a port file: the request page is a port, which only a Canvas
 * or another port places.
 */
const data: Harness = JSON.parse(document.getElementById("harness-props")?.textContent ?? "null");
const island = document.querySelector(`solid-island[data-file="${data.island}"]`);
if (!island) throw new Error(`The page has no ${data.island}`);
island.replaceChildren();
render(
  () => (
    <LocaleProvider locale="de">
      {data.island === "RequestsScreen.island.tsx" ? <RequestsScreen {...data.props} /> : <RequestScreen {...data.props} />}
    </LocaleProvider>
  ),
  island,
);
document.body.dataset.ready = "true";
