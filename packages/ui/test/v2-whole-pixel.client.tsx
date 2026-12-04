import { onMount } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Cells, Dialog, Pane, Row, Section, Steps, Text, useToast, Workspace } from "../src/v2";

// The framed parts that centre themselves or share a width in equal parts (Warenfluss "Einlieferung"): an open Dialog
// and a Toast in the middle of the window, Steps and Cells in equal columns of a pane whose width the test sets
// (`#root` width, so a column comes out on a fraction of a pixel). `__k2Overlay` "dialog" or "toast" opens one.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Overlay?: "dialog" | "toast";
  }
}

const Toaster = () => {
  const toast = useToast();
  onMount(() => {
    if (window.__k2Overlay === "toast") toast("Lieferung 4711 angenommen");
  });
  return null;
};

const root = document.getElementById("root");
if (!root) throw new Error("whole pixel: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Einlieferung">
          <Section title="Weg">
            <Steps
              label="Weg der Einlieferung"
              items={[
                { label: "Angemeldet", state: "done", meta: "Mo 30.11." },
                { label: "Angekommen", state: "done", meta: "Di 1.12." },
                { label: "Geprüft", state: "now" },
                { label: "Eingelagert", state: "next" },
                { label: "Verkauft", state: "next" },
              ]}
            />
          </Section>
          <Cells>
            <Cells.Cell icon="package" label="Positionen" value="12" />
            <Cells.Cell icon="clock" label="Offen" value="3" />
            <Cells.Cell icon="check" label="Geprüft" value="9" />
          </Cells>
          <Section title="Positionen">
            <Row lines={["Kommode, Eiche"]} />
          </Section>
          <Toaster />
          <Dialog
            title="Lieferung annehmen"
            open={window.__k2Overlay === "dialog"}
            onOpenChange={() => {}}
            foot={<Button variant="primary">Annehmen</Button>}
          >
            <Text>Die Lieferung 4711 kommt mit 12 Positionen.</Text>
          </Dialog>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
