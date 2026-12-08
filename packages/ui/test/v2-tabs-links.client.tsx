import { render } from "solid-js/web";
import { Tabs } from "../src/v2";

// A record's views and the places it leads to (src/v2/tabs-links.browser.test.ts): "Übersicht" (open) and "Verlauf",
// then behind one quiet line the links "Kunde" and "Quelle". The room is a bar of its own whose width the test sets, so
// the links hide first and then the views.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const away = "öffnet eine andere Seite";

const views = [
  { label: "Übersicht", current: true, onClick: () => {} },
  { label: "Verlauf", count: 12, onClick: () => {} },
];
const links = [
  { label: "Kunde", href: "#kunde", endIcon: "arrow-up-right", iconLabel: away },
  { label: "Quelle", href: "#quelle", endIcon: "arrow-up-right", iconLabel: away },
];
// `?flat`: all four in `items`, as a screen had to give them before `links` (the picture of before)
const flat = new URLSearchParams(location.search).has("flat");

const Fixture = () => (
  <div id="room" style={{ display: "flex", height: "44px", width: "640px", padding: "0 16px", "box-sizing": "border-box" }}>
    <Tabs label="Ansichten des Auftrags" items={flat ? [...views, ...links] : views} links={flat ? undefined : links} />
  </div>
);

const root = document.getElementById("root");
if (!root) throw new Error("tabs links: #root is missing");
render(() => <Fixture />, root);
window.__k2Mounted = true;
