import { generateHydrationScript, renderToString } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { SideForm } from "./v2-side-sheet.fixture";

export const render = () => ({
  html: renderToString(() => (
    <LocaleProvider locale="de">
      <SideForm />
    </LocaleProvider>
  )),
  script: generateHydrationScript(),
});
