import { render } from "solid-js/web";
import { Digest, List, ListGroup, Loading, Pane, Row, Table, VirtualList, Workspace } from "../src/v2";

// The heads of groups side by side: of a table, of a list, of a long list and of a list that loads, and the days of
// two histories, which are no such heads. The row before a list's second group opens something (positioned).

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** Names one group so long that its head cuts it. */
    __longGroup?: boolean;
  }
}

type Person = { id: string; name: string; group: string };
const first = window.__longGroup ? "Leute aus der Werkstatt am Fluss ".repeat(12).trim() : "Werkstatt";
const people: Person[] = [
  { id: "ada", name: "Ada Renz", group: first },
  { id: "felix", name: "Felix Thal", group: first },
  { id: "lena", name: "Lena Hartwig", group: "Lager" },
  { id: "jonas", name: "Jonas Kern", group: "Lager" },
];
const counts: Record<string, number> = { [first]: 20, Lager: 1284 };
const said = (group: string) => counts[group]!.toLocaleString("de");
const entry = (person: Person) => ({ id: person.id, icon: "user", text: `${person.name} angelegt`, time: "09:00" });

const root = document.getElementById("root");
if (!root) throw new Error("list-group: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Personen">
        <Table
          label="Tabelle"
          rows={people}
          rowKey={(person) => person.id}
          group={(person) => ({ key: person.group, head: () => person.group, count: said(person.group) })}
          columns={[{ title: "Name", cell: (person) => person.name }]}
          phone={(person) => ({ lines: [person.name, person.group] })}
        />
        <List label="Liste">
          <ListGroup label={first} count={20} />
          <Row lines={["Ada Renz"]} />
          <Row lines={["Felix Thal"]} href="#felix" />
          <ListGroup label="Lager" count={1284} action={{ label: "Alle zeigen", href: "#lager" }} />
          <Row lines={["Lena Hartwig"]} />
          <Row lines={["Jonas Kern"]} />
        </List>
        <VirtualList
          label="Lange Liste"
          items={people}
          rowKey={(person) => person.id}
          group={(person) => ({ key: person.group, label: person.group, count: counts[person.group] })}
          row={(person) => <Row lines={[person().name]} />}
        />
        <Loading groups={[1, 1]} />
        <Digest day="Heute" timeline activity={people.slice(0, 2).map(entry)} />
        <VirtualList
          label="Verlauf"
          lines={2}
          loadingShape={{ lead: "timeline" }}
          items={people}
          rowKey={(person) => person.id}
          group={(person) => ({ key: person.group, label: person.group === first ? "Heute" : "Gestern", count: 2 })}
          row={(person) => <Digest.Event virtual timeline entry={entry(person())} />}
        />
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
