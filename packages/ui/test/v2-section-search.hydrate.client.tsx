import { hydrate } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Members } from "./v2-section-search.fixture";

declare global {
  interface Window {
    __k2Hydrated?: boolean;
    /** What the server sent, cloned before hydration, for the test to compare with the live page. */
    __k2Sent?: Node;
  }
}

// Hydrates the server's markup (v2-section-search.server.tsx) in the same tree: the development build of Solid throws
// on any node it cannot find.
const root = document.getElementById("root");
if (!root) throw new Error("section-search: #root is missing");
hydrate(
  () => (
    <LocaleProvider locale="de">
      <Members start="Nora" />
    </LocaleProvider>
  ),
  root,
);
window.__k2Hydrated = true;
