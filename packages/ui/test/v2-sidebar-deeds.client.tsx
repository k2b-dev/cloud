import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, List, Nav, Pane, Path, Row, Workspace } from "../src/v2";

// A frame as Gustav's chats have it after the head rule (29.11.): no head; the main action and the app's search stand
// at the top of the sidebar, beside the app's name. With `__sidebarDeedsHead` the frame keeps a head that holds the
// main action, and only the search moves up. The search tells the page it was asked (`__sidebarSearches`), as an app's
// `requestGlobalSearch({ scope })` would open the platform's search.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __sidebarSearches?: number;
    /** A screen that keeps a head and its main action in it. */
    __sidebarDeedsHead?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("sidebar deeds: #root is missing");
window.__sidebarSearches = 0;
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace
        sidebar={
          <Nav
            title="Gustav"
            icon="sparkles"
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
        head={
          window.__sidebarDeedsHead ? (
            <Bar
              start={<Path label="Ort" items={[{ label: "Meine Apps & Automationen" }]} />}
              end={
                <Button variant="primary" floats icon="plus" href="/gustav/new">
                  Neuer Chat
                </Button>
              }
            />
          ) : undefined
        }
        primary={{ label: "Neuer Chat", icon: "plus", href: "/gustav/new" }}
        search={{
          label: "Gustav durchsuchen",
          onClick: () => {
            window.__sidebarSearches = (window.__sidebarSearches ?? 0) + 1;
          },
        }}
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
