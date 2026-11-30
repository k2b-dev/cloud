import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, Input, List, Menu, Nav, Pane, Row, StatusRow, Text, Workspace } from "../src/v2";

// An admin list after the head rule (29.11.), as Cloud's metrics have it: no workspace head; the list's status row holds
// the lead, the search and the main action, which also floats on the phone (`Workspace primary`, `Button floats`). The
// workspace declares the token's detail, so at a window of 1024 px the sidebar is a drawer. `__headless` sets the case:
// `open` opens the token beside the list, `actions` gives the list a head with only a menu.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __headless?: { open?: boolean; actions?: boolean };
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("headless admin: #root is missing");
const at = window.__headless ?? {};
const newToken = { label: "Neues Token", icon: "plus" };
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace
        sidebarLabel="Breite der Seitenleiste"
        detail
        detailEmpty={{ icon: "key", text: "Kein Token ausgewählt" }}
        sidebar={
          <Nav
            title="Administration"
            icon="settings"
            groups={[
              {
                items: [
                  { label: "Übersicht", icon: "home", href: "#overview" },
                  { label: "Metriken", icon: "chart-line", href: "#metrics", current: true },
                  { label: "Protokolle", icon: "file-text", href: "#logs" },
                ],
              },
            ]}
          />
        }
        primary={newToken}
      >
        <Pane.Split>
          <Pane
            label="Metriken"
            width={{ min: 320, default: 432 }}
            head={
              at.actions ? <Bar end={<Menu label="Weitere Aktionen" items={[{ label: "Exportieren", icon: "download" }]} />} /> : undefined
            }
            status={
              <StatusRow
                lead="2 von 3 Metriken"
                facts={[{ value: "vor 2 Min." }]}
                filters={
                  <>
                    <Input type="search" icon="search" label="Metriken durchsuchen" placeholder="Suchen" />
                    <Button variant="text" icon="plus" floats>
                      Neues Token
                    </Button>
                  </>
                }
              />
            }
          >
            <List label="Metriken">
              <Row lines={["Werkstatt Nord", "12 Anfragen je Minute"]} href="#t1" />
              <Row lines={["Lager Süd", "3 Anfragen je Minute"]} href="#t2" />
            </List>
          </Pane>
          {at.open ? (
            <Pane
              label="Token Werkstatt Nord"
              detail
              head={
                <Bar
                  start={
                    <Text type="row" weight="strong">
                      Token Werkstatt Nord
                    </Text>
                  }
                  end={<Button variant="ghost" icon="x" label="Schließen" closes />}
                />
              }
            >
              <Text>Gültig bis 31. Dezember.</Text>
            </Pane>
          ) : undefined}
        </Pane.Split>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
