import { createSignal, For } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Check, Group, List, Row, Section, Table, Text } from "../src/v2";

// Lists from which src/v2/row-restyle.browser.test.ts takes one row and puts it back: `?list=…&rows=…`.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2TakeRow?: (at: number) => void;
    __k2PutRowsBack?: () => void;
  }
}

const query = new URLSearchParams(location.search);
const kind = query.get("list");
const all = Array.from({ length: Number(query.get("rows")) }, (_, index) => index + 1);
const [rows, setRows] = createSignal(all);
const noop = () => {};
const name = (row: number) => <Text href={`#${row}`}>{`Order ${row}`}</Text>;
const marks = () => <Check label="Checked" checked={false} onChange={noop} />;
const end = () => [
  <Button variant="ghost" icon="phone" label="Call" onClick={noop} />,
  <Button variant="ghost" icon="mail" label="Write" onClick={noop} />,
];
const Rows = (props: { choice?: boolean }) => (
  <For each={rows()}>
    {(row) => (
      <Row
        lines={[name(row), "Two chairs, collected"]}
        marks={marks()}
        end={end()}
        select={props.choice ? { mode: "row", selected: false, onChange: noop } : undefined}
      />
    )}
  </For>
);
const List_ = (props: { choice?: boolean }) => (
  <List label="Orders">
    <Rows choice={props.choice} />
  </List>
);
const Shown = () => {
  if (kind === "choice") return <List_ choice />;
  if (kind === "section")
    return (
      <Section title="Orders">
        <List_ choice />
      </Section>
    );
  if (kind === "section-rows")
    return (
      <Section title="Orders">
        <Rows />
      </Section>
    );
  if (kind === "group")
    return (
      <Section title="Shop">
        <Group title="Orders">
          <List_ choice />
        </Group>
      </Section>
    );
  if (kind === "table")
    return (
      <Table
        label="Orders"
        rows={rows()}
        rowKey={String}
        select={{ mode: "row", selected: [], onChange: noop, all: "All", row: String }}
        columns={[
          { title: "Order", cell: name, rest: true },
          { title: "Done", cell: marks },
        ]}
        phone={(row) => ({ lines: [name(row), "Two chairs"], time: "40 €", marks: [marks(), end()] })}
      />
    );
  return <List_ />;
};
render(
  () => (
    <LocaleProvider locale="en">
      <Shown />
    </LocaleProvider>
  ),
  document.getElementById("root")!,
);
window.__k2TakeRow = (at) => setRows(all.filter((_, index) => index !== at));
window.__k2PutRowsBack = () => setRows(all);
window.__k2Mounted = true;
