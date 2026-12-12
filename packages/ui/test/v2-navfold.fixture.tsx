import { createSignal } from "solid-js";
import { Button, Nav, Pane, Text, Workspace } from "../src/v2";

export const Fixture = () => {
  const [current, setCurrent] = createSignal("open");
  const [count, setCount] = createSignal(1);
  return (
    <Workspace
      sidebar={
        <Nav
          title="Buchhaltung"
          icon="receipt"
          groups={[
            {
              items: [
                {
                  label: "Mehr",
                  items: [
                    {
                      label: "Rechnungen",
                      items: [
                        { label: "Offen", icon: "receipt", href: "/open", current: current() === "open", count: count() },
                        { label: "Bezahlt", icon: "check", href: "/paid", current: current() === "paid" },
                      ],
                    },
                  ],
                },
                { label: "Archiv", items: [{ label: "2025", icon: "archive", href: "/archive" }] },
                { label: "Belege", open: true, items: [{ label: "Eingang", icon: "inbox", href: "/receipts" }] },
              ],
            },
          ]}
        />
      }
    >
      <Pane label="Rechnungen">
        <Text>Rechnungen</Text>
        <Button onClick={() => setCount(count() + 1)}>Anzahl aktualisieren</Button>
        <Button onClick={() => setCurrent("paid")}>Bezahlte öffnen</Button>
        <Button onClick={() => setCurrent("elsewhere")}>Andere Seite öffnen</Button>
        <Button onClick={() => setCurrent("open")}>Offene öffnen</Button>
      </Pane>
    </Workspace>
  );
};
