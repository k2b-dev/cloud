import { createSignal } from "solid-js";
import { Bar, Button, Chip, Facts, Pane, Section, Text, Workspace } from "../src/v2";

declare global {
  interface Window {
    __factsLoading?: (loading: boolean) => void;
    __factsStacked?: (stacked: boolean) => void;
    __factsEdited?: number;
  }
}

export const FactsStackedFixture = () => {
  const [loading, setLoading] = createSignal(false);
  const [stacked, setStacked] = createSignal(true);
  if (typeof window !== "undefined") {
    window.__factsLoading = setLoading;
    window.__factsStacked = setStacked;
    window.__factsEdited = 0;
  }
  const edit = () => {
    window.__factsEdited = (window.__factsEdited ?? 0) + 1;
  };
  return (
    <Workspace>
      <Pane label="Project details" head={<Bar start="Aurora workshop" />}>
        <Section title="Delivery details">
          <Facts
            stacked={stacked()}
            fixedLabels
            loading={loading()}
            items={[
              {
                label: "Person responsible for the delivery",
                value: "Mira Chen",
                hint: "Workshop team",
                end: <Button variant="ghost" icon="pencil" label="Edit contact" onClick={edit} />,
              },
              { label: "Reference used in correspondence", value: "AURORA-2026-1208", mono: true, copy: "AURORA-2026-1208" },
              {
                label: "Special instructions for arrival",
                value: "Please use the garden entrance and call the workshop team before unloading.",
                end: <Text href="#instructions">Details</Text>,
              },
            ]}
          />
        </Section>
        <Section title="Review history">
          <Facts
            stacked={stacked()}
            lines
            loading={loading()}
            items={[
              { label: "Current review state", value: <Chip status="ok">Ready for review</Chip> },
              { label: "Review notes from the workshop", value: "Packaging and delivery instructions have been checked." },
            ]}
          />
        </Section>
      </Pane>
    </Workspace>
  );
};
