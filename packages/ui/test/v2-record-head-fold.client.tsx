import { render } from "solid-js/web";
import { Button, hostedMenus, List, Menu, menuPanel, Pane, RecordHead, Row, Workspace } from "../src/v2";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** The record's name: short, or long enough that its deeds no longer fit beside it. */
    __foldName: string;
    /** The record is a detail with its way back, as on a list's page. */
    __foldBack?: boolean;
    /** The deeds without a menu of their own: the head and its line each show a "…" of their own for what folds. */
    __foldNoMenu?: boolean;
    /** The "…" is `Menu hosted`: a host's bar (the page marks `data-k2-host-menu`) holds it on the phone. */
    __foldHosted?: boolean;
    /** How many hosted "…" the page has (`hostedMenus`). */
    __hostedCount?: () => number;
    /** Opens the hosted "…" against the host's button without focusing it, as a press in Safari does. */
    __openHosted?: () => void;
  }
}
window.__hostedCount = () => hostedMenus().length;
window.__openHosted = () => {
  const button = document.querySelector<HTMLElement>("[data-k2-host-menu-button]");
  if (button) void hostedMenus()[0]?.open(button);
};
// a host's button (`data-k2-host-menu-button`) that stands in for the hosted "…": it opens that menu against itself
document.querySelector<HTMLElement>("[data-k2-host-menu-button]")?.addEventListener("click", (event) => {
  if (event.currentTarget instanceof HTMLElement) void hostedMenus()[0]?.open(event.currentTarget);
});

// A record's head with more deeds than fit beside a long name (src/v2/record-head-fold.browser.test.ts), in a pane whose
// head scrolls away, so its line folds as well.
const root = document.getElementById("root");
if (!root) throw new Error("record-head-fold: #root is missing");
render(
  () => (
    <Workspace>
      <Pane
        headScrolls
        detail={window.__foldBack}
        back={window.__foldBack ? { label: "Alarme", href: "#alarme" } : undefined}
        label="Alarm"
        head={
          <RecordHead
            mark={{ icon: "alert-triangle", color: "#b45309" }}
            name={window.__foldName}
            meta="Gateway · seit 09:12"
            facts={[{ label: "Stand", value: "offen" }]}
            actions={
              <>
                <Button icon="check">Bestätigen</Button>
                <Button icon="bell-off">Stummschalten</Button>
                <Button icon="share">Teilen</Button>
                <Button icon="pencil">Bearbeiten</Button>
                {window.__foldNoMenu ? null : (
                  <Menu
                    hosted={window.__foldHosted}
                    label="Weitere Aktionen"
                    items={
                      window.__foldHosted
                        ? [
                            { label: "Später", icon: "clock", items: [{ label: "Morgen" }, { label: "Gesperrt", disabled: true }] },
                            { label: "Andere Zeit …", panel: menuPanel(() => <p>Kalender</p>) },
                            { label: "Löschen", icon: "trash" },
                            // an entry that moves the focus on purpose keeps it where it put it
                            { label: "Suchen", icon: "search", onClick: () => document.querySelector<HTMLElement>("#suche")?.focus() },
                          ]
                        : [{ label: "Löschen", icon: "trash" }]
                    }
                  />
                )}
              </>
            }
          />
        }
      >
        <List label="Ereignisse">
          {Array.from({ length: 40 }, (_, index) => (
            <Row lines={[`Ereignis ${index + 1}`, "Gateway"]} />
          ))}
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
