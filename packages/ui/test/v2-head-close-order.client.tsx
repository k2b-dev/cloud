import { render } from "solid-js/web";
import { Bar, Button, Pane, RecordHead, Section, Text, Workspace } from "../src/v2";

// A head whose deeds fold beside its closing × (src/v2/head-close-order.browser.test.ts): `__closeOrder` picks a
// record's head with a name long enough to fold its deeds, or a head bar whose end has no room for its deeds.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __closeOrder?: "record" | "bar";
  }
}

/** A name that needs more than two lines beside the deeds even at 1440 px, so they fold. */
const LONG = Array(3)
  .fill("Unterlagen für den Jahresabschluss der Werkstatt Lindqvist-Hohenberg mit Bilanz, Belegen, Kassenbuch und Inventur")
  .join(" · ");
const deeds = () => (
  <>
    <Button icon="copy">Kopieren</Button>
    <Button icon="share">Teilen</Button>
    <Button icon="download">Herunterladen</Button>
    <Button icon="x" variant="ghost" label="Schließen" closes />
  </>
);

const root = document.getElementById("root");
if (!root) throw new Error("head-close-order: #root is missing");
render(
  () => (
    <Workspace>
      <Pane
        label="Freigabe"
        head={
          window.__closeOrder === "bar" ? (
            <Bar start={<Text type="body">{LONG}</Text>} end={deeds()} />
          ) : (
            <RecordHead mark={{ icon: "link", color: "#2563eb" }} name={LONG} meta="Download-Link" actions={deeds()} />
          )
        }
      >
        <Section title="Inhalt">
          <p>Ansicht Front Eiche.jpg</p>
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
