import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { FilterHeadScreen } from "./v2-filter-head.fixture";

// The filter head fixture in the browser; its address decides the case (see `v2-filter-head.fixture.tsx`).

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("filter head: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <FilterHeadScreen search={location.search} />
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
