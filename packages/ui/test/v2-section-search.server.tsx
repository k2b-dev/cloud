import { generateHydrationScript, renderToString } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Members } from "./v2-section-search.fixture";

/** The members as the server sends them with words in the search ("Nora"): hydratable markup and the hydration script. */
export const render = () => ({
  html: renderToString(() => (
    <LocaleProvider locale="de">
      <Members start="Nora" />
    </LocaleProvider>
  )),
  script: generateHydrationScript(),
});
