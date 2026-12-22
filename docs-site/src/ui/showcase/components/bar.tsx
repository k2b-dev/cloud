import { Bar, Button, Chip, Inline, Pane, Section, Tabs, Text } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const texts = {
  Letter: "Dear Ms Weber, thank you for your order. We will deliver the oak table on 14 January between 9:00 and 12:00.",
  Notes: "Two people for the delivery. The entrance is on the courtyard side.",
  History: "Written by Mira Solberg on 9 December, changed by Felix Thal on 11 December.",
};
type View = keyof typeof texts;

export default showcase(Bar, {
  lead: "One line with a start and an end: what is open, and what can be done with it.",
  start: { start: "title", actions: 2, primary: true, close: false, status: false },
  options: [
    { name: "start", values: { title: "Title", tabs: "Tabs" } },
    { name: "actions", label: "Secondary actions", min: 0, max: 5 },
    { name: "primary", label: "Main action" },
    { name: "close", label: "Close button" },
    { name: "status", label: "Second bar below" },
  ],
  variants: {
    "Title and actions": {},
    "Tabs and action": { start: "tabs", actions: 0 },
    "Title only": { actions: 0, primary: false },
    "Many actions": { actions: 5, close: true },
    "State below": { actions: 1, status: true },
  },
  place: "pane",
  height: 240,
  example: (p) => {
    const [view, setView] = createSignal<View>("Letter");
    const tab = (name: View) => ({ label: name, current: view() === name, onClick: () => setView(name) });
    return (
      <Pane
        label="Letter to Lena Weber"
        head={
          <Bar
            start={
              p.start === "tabs" ? (
                <Tabs label="Letter" items={[tab("Letter"), tab("Notes"), tab("History")]} />
              ) : (
                <Text type="lead">Letter to Lena Weber</Text>
              )
            }
            end={
              <>
                {p.actions > 0 && <Button icon="pencil">Edit</Button>}
                {p.actions > 1 && <Button icon="printer">Print</Button>}
                {p.actions > 2 && <Button icon="copy">Duplicate</Button>}
                {p.actions > 3 && <Button icon="folder">Move to folder</Button>}
                {p.actions > 4 && <Button icon="archive">Archive</Button>}
                {p.primary && (
                  <Button variant="primary" icon="send">
                    Send
                  </Button>
                )}
                {p.close && <Button variant="ghost" icon="x" label="Close" closes />}
              </>
            }
          />
        }
        status={
          p.status && (
            <Bar
              start={
                <Inline>
                  <Chip status="neutral">Draft</Chip>
                  <Text type="meta">changed 11 Dec</Text>
                </Inline>
              }
            />
          )
        }
      >
        <Section title={view()}>
          <Text>{texts[view()]}</Text>
        </Section>
      </Pane>
    );
  },
});
