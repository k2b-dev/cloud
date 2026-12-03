import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Members } from "./v2-section-search.fixture";

// The members fixture rendered in the browser alone; `window.__k2Query`, set before it mounts, is the words it starts with.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Query?: string;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("section-search: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Members start={window.__k2Query ?? ""} />
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
