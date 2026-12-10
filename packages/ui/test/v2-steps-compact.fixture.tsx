import { createSignal } from "solid-js";
import { Bar, Pane, RecordHead, Section, type Step, Steps, Workspace } from "../src/v2";

const items: Step[] = [
  { label: "Received", state: "done", meta: "8 Dec." },
  { label: "Prepared", state: "partial", share: 0.6, meta: "6 of 10 copies", href: "#reference" },
  { label: "Packed", state: "partial", share: 0.2 },
  { label: "Delivered", state: "next" },
];
const stopped: Step[] = [
  { label: "Received", state: "done" },
  { label: "Review", state: "late", reason: "Waiting for approval" },
  { label: "Print", state: "failed" },
  { label: "Pack", state: "skipped" },
  { label: "Closed", state: "ended", reason: "Cancelled by the organiser" },
];
export const StepsCompactFixture = () => {
  const [compact, setCompact] = createSignal(true);
  if (typeof window !== "undefined") window.__stepsCompact = setCompact;
  return (
    <Workspace head={<Bar start={<RecordHead name="Print workshop" />} />}>
      <Pane label="Workshop progress">
        <Section title="Standard">
          <Steps label="Standard delivery" items={items} />
        </Section>
        <Section title="Compact">
          <Steps label="Compact delivery" compact={compact()} items={items} />
        </Section>
        <Section title="Compact run">
          <Steps label="Compact run" compact vertical items={stopped} />
        </Section>
      </Pane>
    </Workspace>
  );
};
