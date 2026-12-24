import { createSignal, For } from "solid-js";
import { Illustration } from "../src/internal/illustration";
import { List, Row, Table, Text } from "../src/v2/content";
import { Pane, Workspace } from "../src/v2/layout";
import { Section } from "../src/v2/structure";

const invoices = [
  { id: "a", name: "Holzwerk Brandt" },
  { id: "b", name: "Stadtwerke Auental" },
  { id: "c", name: "Jule Amsel" },
];
export const reason = "Already part of payment run 1042";
export const Demo = (props: { tree?: boolean }) => {
  const [locked, setLocked] = createSignal(true);
  const [lockAll, setLockAll] = createSignal(false);
  const [filtered, setFiltered] = createSignal<"all" | "last" | "none">("all");
  const [emptyState, setEmptyState] = createSignal<"none" | "plain" | "way">("none");
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  const [listSelected, setListSelected] = createSignal<readonly string[]>([]);
  const [opened, setOpened] = createSignal("none");
  const unavailable = (row: (typeof invoices)[number]) => (lockAll() || (locked() && row.id === "b") ? reason : undefined);
  let anchor = 0;
  const selectRow = (index: number, on: boolean, range: boolean) => {
    if (!range) anchor = index;
    const keys = invoices
      .slice(range ? Math.min(anchor, index) : index, range ? Math.max(anchor, index) + 1 : index + 1)
      .filter((row) => unavailable(row) === undefined)
      .map((row) => row.id);
    setListSelected((before) => (on ? [...new Set([...before, ...keys])] : before.filter((key) => !keys.includes(key))));
  };
  return (
    <Workspace>
      <Pane label="Invoices">
        <Section
          title="Payment selection"
          actions={[
            {
              label: "Unlock invoice",
              icon: "lock-open",
              onClick: () => {
                setLocked(false);
                setLockAll(false);
              },
            },
            { label: "Lock all invoices", icon: "lock", onClick: () => setLockAll(true) },
          ]}
        >
          <Text>Table keys: {selected().join(",") || "none"}</Text>
          <Text>List keys: {listSelected().join(",") || "none"}</Text>
          <Text>Opened: {opened()}</Text>
        </Section>
        <Section
          title="Grid invoices"
          actions={[
            { label: "Only last invoice", icon: "filter", onClick: () => setFiltered("last") },
            { label: "No invoice", icon: "filter-off", onClick: () => setFiltered("none") },
          ]}
        >
          <Table
            label="Grid invoices"
            empty={
              emptyState() === "none"
                ? undefined
                : {
                    illustration: <Illustration name="filter" />,
                    text: "No invoice with this filter.",
                    action: emptyState() === "way" ? { label: "Reset filter", onClick: () => setFiltered("all") } : undefined,
                  }
            }
            tree={props.tree ? { branch: () => false, children: () => undefined } : undefined}
            rows={filtered() === "none" ? [] : filtered() === "last" ? invoices.slice(2) : invoices}
            rowKey={(row) => row.id}
            columns={[{ title: "Invoice", cell: (row) => ({ lines: [row.name, "Invoice 2026-1042"] }) }]}
            open={(row) => ({ onOpen: () => setOpened(row.id) })}
            select={{
              selected: selected(),
              onChange: setSelected,
              all: "Select grid invoices",
              row: (row) => `Grid ${row.name}`,
              unavailable,
            }}
          />
        </Section>
        <Section
          title="Responsive invoices"
          actions={[
            { label: "Empty state", icon: "mood-empty", onClick: () => setEmptyState("plain") },
            { label: "Empty state with a way out", icon: "mood-smile", onClick: () => setEmptyState("way") },
          ]}
        >
          <Table
            label="Responsive invoices"
            rows={invoices}
            rowKey={(row) => row.id}
            columns={[{ title: "Invoice", cell: (row) => ({ lines: [row.name, "Invoice 2026-1042"] }) }]}
            open={(row) => ({ onOpen: () => setOpened(row.id) })}
            phone={(row) => ({ lines: [`Phone ${row.name}`, "Invoice 2026-1042"] })}
            select={{
              selected: selected(),
              onChange: setSelected,
              all: "Select responsive invoices",
              row: (row) => `Responsive ${row.name}`,
              unavailable,
            }}
          />
        </Section>
        <Section title="List invoices">
          <List label="List invoices">
            <For each={invoices}>
              {(row, index) => (
                <Row
                  lines={[`List ${row.name}`, "Invoice 2026-1042"]}
                  icon="file-invoice"
                  onOpen={() => setOpened(row.id)}
                  select={{
                    selected: listSelected().includes(row.id),
                    unavailable: unavailable(row),
                    onChange: (on, how) => selectRow(index(), on, how.range),
                  }}
                />
              )}
            </For>
          </List>
        </Section>
      </Pane>
    </Workspace>
  );
};

export const TreeDemo = () => <Demo tree />;
