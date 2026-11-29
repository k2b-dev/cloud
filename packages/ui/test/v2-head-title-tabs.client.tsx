import { render } from "solid-js/web";
import { Bar, Field, Input, Pane, Path, Section, Tabs, Workspace } from "../src/v2";

// A settings page whose head holds its name and its areas in one row (Path + Tabs in the head Bar's start): "Planung ›
// Einstellungen" beside "Allgemein, Ablauf, Anbindungen, Zugriff, Vorlagen". On the phone the path gives way to the
// shell's bar as before, and the tabs stay in the head (they fold into "Mehr" where they have no room); nothing of the
// head disappears.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const areas = [
  { label: "Allgemein", current: true, href: "#allgemein" },
  { label: "Ablauf", href: "#ablauf" },
  { label: "Anbindungen", href: "#anbindungen" },
  { label: "Zugriff", href: "#zugriff" },
  { label: "Vorlagen", href: "#vorlagen" },
];

const root = document.getElementById("root");
if (!root) throw new Error("head-title-tabs: #root is missing");
render(
  () => (
    <Workspace
      head={
        <Bar
          start={
            <>
              <Path label="Ort" items={[{ label: "Planung", href: "#planung" }, { label: "Einstellungen" }]} />
              <Tabs label="Bereiche" items={areas} />
            </>
          }
        />
      }
    >
      <Pane label="Einstellungen">
        <Section title="Name">
          <Field label="Name">
            <Input value="Planung" />
          </Field>
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
