import { render } from "solid-js/web";
import { Band, Pane, Steps, Workspace } from "../src/v2";

// Three ways of deliveries (Steps): one paid out in part (half filled, without a share), its settlement's number a link;
// one with 12 of 30 articles listed (a pie to 0.4); one cancelled after it arrived; one listed in part and sold in part,
// two parts in a row.
// A press on a link is taken in place here (no page loads): `__k2Pages` holds the addresses pressed.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Pages?: string[];
  }
}

window.__k2Pages = [];
document.addEventListener(
  "click",
  (event) => {
    const link = (event.target as Element).closest("a[href]");
    if (!link) return;
    event.preventDefault();
    window.__k2Pages!.push(link.getAttribute("href")!);
  },
  true,
);

const root = document.getElementById("root");
if (!root) throw new Error("steps-states: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Einlieferungen">
        <Band>
          <Steps
            label="Weg der Einlieferung EL-2610-00031"
            items={[
              { label: "Angekommen", meta: "14. Okt.", state: "done" },
              { label: "Abgerechnet", meta: "AB-2611-00004", href: "#ab-2611-00004", state: "done" },
              { label: "Ausgezahlt", meta: "312,00 von 412,00 €", state: "partial" },
              { label: "Abgeholt", state: "next" },
            ]}
          />
        </Band>
        <Band>
          <Steps
            label="Weg der Einlieferung EL-2611-00047"
            items={[
              { label: "Angekommen", meta: "28. Nov.", state: "done" },
              { label: "Eingestellt", meta: "12 von 30 Artikeln", state: "partial", share: 12 / 30 },
              { label: "Ausgelaufen", meta: "ab So., 13. Dez.", state: "next" },
              { label: "Abgerechnet", state: "next" },
              { label: "Ausgezahlt", state: "next" },
            ]}
          />
        </Band>
        <Band>
          <Steps
            label="Weg der Einlieferung EL-2608-00012"
            items={[
              { label: "Angekommen", meta: "28. Aug.", state: "done" },
              { label: "Verkauf", state: "ended", reason: "Storniert von der Kundin am 2. Sep." },
            ]}
          />
        </Band>
        <Band>
          <Steps
            label="Weg der Einlieferung EL-2612-00003"
            items={[
              { label: "Angekommen", meta: "1. Dez.", state: "done" },
              { label: "Eingestellt", meta: "20 von 30 Artikeln", state: "partial", share: 20 / 30 },
              { label: "Verkauft", meta: "8 von 30 Artikeln", state: "partial", share: 8 / 30 },
              { label: "Abgerechnet", state: "next" },
            ]}
          />
        </Band>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
