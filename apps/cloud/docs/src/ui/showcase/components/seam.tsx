import { Canvas, List, Row, Seam, Section, Text } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const clauses = [
  { title: "Scope", text: "The contractor maintains the heating system twice a year and repairs faults that occur in between." },
  { title: "Fees", text: "The yearly fee is due in January. Spare parts are charged at cost." },
  { title: "Response time", text: "A technician arrives within one working day after a fault is reported." },
  { title: "Notice", text: "Either side may end the contract with three months' notice to the end of a year." },
];

export default showcase(Seam, {
  lead: "The line between two columns that people drag to change a width.",
  start: { after: false, min: 160, reset: 240 },
  options: [
    { name: "after", label: "Second column has the width" },
    { name: "min", min: 120, max: 200, step: 10 },
    { name: "reset", label: "Default width", min: 200, max: 400, step: 20 },
  ],
  variants: {
    "First column": {},
    "Second column": { after: true },
  },
  place: "pane",
  height: 280,
  example: (p) => {
    const [width, setWidth] = createSignal(p.reset);
    const [open, setOpen] = createSignal(clauses[0]!);
    const list = () => (
      <List label="Clauses">
        {clauses.map((clause) => (
          <Row lines={[clause.title]} current={clause === open()} onOpen={() => setOpen(clause)} />
        ))}
      </List>
    );
    const text = () => (
      <Section title={open().title}>
        <Text>{open().text}</Text>
      </Section>
    );
    return (
      <Canvas label="Maintenance contract" height="fill">
        <div
          style={{
            display: "grid",
            height: "100%",
            "grid-template-columns": p.after
              ? `minmax(160px, 1fr) 1px minmax(0, ${width()}px)`
              : `minmax(0, ${width()}px) 1px minmax(160px, 1fr)`,
          }}
        >
          <div>{p.after ? text() : list()}</div>
          <Seam
            label="Width of the clauses"
            after={p.after}
            value={width()}
            onChange={setWidth}
            min={p.min}
            reset={p.reset}
            max={(row) => row.clientWidth * 0.6}
          />
          <div>{p.after ? list() : text()}</div>
        </div>
      </Canvas>
    );
  },
});
