import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { type Action, List, Nav, Pane, Row, Workspace } from "../src/v2";

// A frame as Gustav's chats have it after the head rule (29.11.): no head; the app's search and its main action stand
// at the top of the sidebar, beside the app's name (`Nav` `actions` and `primary`), and the main action floats on the
// phone (`Workspace` `primary`). The search tells the page it was asked (`__sidebarSearches`), as an app's
// `requestGlobalSearch({ scope })` would open the platform's search.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __sidebarSearches?: number;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("sidebar deeds: #root is missing");
window.__sidebarSearches = 0;
const newChat: Action = { label: "Neuer Chat", icon: "plus", href: "/gustav/new" };
const search: Action = {
  label: "Gustav durchsuchen",
  icon: "search",
  onClick: () => {
    window.__sidebarSearches = (window.__sidebarSearches ?? 0) + 1;
  },
};
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace
        sidebar={
          <Nav
            title="Gustav"
            icon="sparkles"
            actions={[search]}
            primary={newChat}
            groups={[
              {
                items: [
                  { label: "Wartet auf dich", icon: "inbox", href: "/gustav/inbox", count: 2 },
                  { label: "Meine Apps & Automationen", icon: "apps", href: "/gustav/apps", current: true },
                  { label: "Alle Chats", icon: "messages", href: "/gustav/chats" },
                ],
              },
            ]}
          />
        }
        primary={newChat}
      >
        <Pane label="Meine Apps & Automationen">
          <List label="Apps">
            <Row lines={["Tagesbericht Werkstatt", "täglich 06:00 · zuletzt heute 06:00"]} />
            <Row lines={["Eingangsbestätigung", "bei neuem Auftrag · zuletzt 09:41"]} />
          </List>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
