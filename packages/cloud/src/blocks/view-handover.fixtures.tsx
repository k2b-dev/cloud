import { LocaleProvider } from "@k2b/ui";
import { Check, Field, Input, List, VirtualList, VirtualTableBody } from "@k2b/ui/v2";
import { For, type JSX } from "solid-js";
import { createStore, produce } from "solid-js/store";

/** A view as the server draws it (`drawn`) and as its code brings it (`later`), after the data changed. */
export type Side = "drawn" | "later";
/** What the view knows of what a person set in it, by the row or the field it belongs to. */
export type Known = { done: string[]; read: string[]; notes: Record<string, string>; loads: number };

const [known, setKnown] = createStore<Known>({ done: [], read: [], notes: {}, loads: 0 });

export { known };

const toggle = (list: "done" | "read", name: string) =>
  setKnown(list, (names) => (names.includes(name) ? names.filter((other) => other !== name) : [...names, name]));

/** Everything a person can set in a row. */
const Controls = (props: { name: string }) => (
  <>
    <button type="button" aria-pressed={known.done.includes(props.name)} onClick={() => toggle("done", props.name)}>
      Done
    </button>
    <Check label="Read" checked={known.read.includes(props.name)} onChange={() => toggle("read", props.name)} />
    <input
      type="text"
      aria-label="Note"
      value={known.notes[props.name] ?? ""}
      onInput={(event) => setKnown("notes", props.name, event.currentTarget.value)}
    />
    <details>
      <summary>More</summary>
      About {props.name}
    </details>
  </>
);

const invoices = Array.from({ length: 200 }, (_, index) => `Invoice ${index}`);
/** Of a list that reads on near its end, so a test sees what the scroll places load. */
const paging = {
  hasMore: () => true,
  loadingMore: () => false,
  error: () => null,
  loadMore: async () =>
    setKnown(
      produce((now) => {
        now.loads += 1;
      }),
    ),
};
const Labelled = (props: { label: string; name?: string }) => (
  <Field label={props.label}>
    <Input value={known.notes[props.name ?? props.label] ?? ""} onInput={(value) => setKnown("notes", props.name ?? props.label, value)} />
  </Field>
);

export const scenes = {
  list: () => (
    <div data-area style={{ height: "400px", "overflow-y": "auto" }}>
      <VirtualList
        items={invoices}
        rowKey={(name) => name}
        label="Invoices"
        rowHeight={44}
        paging={paging}
        row={(name) => <Row name={name()} />}
      />
    </div>
  ),
  table: () => (
    <div data-area style={{ height: "400px", "overflow-y": "auto" }}>
      <table style={{ "table-layout": "fixed", "border-collapse": "collapse", width: "100%" }}>
        <VirtualTableBody
          items={invoices}
          rowKey={(name) => name}
          columns={1}
          estimate={() => 44}
          paging={paging}
          row={(name) => (
            <tr>
              <td>
                <Row name={name()} />
              </td>
            </tr>
          )}
        />
      </table>
    </div>
  ),
  /** One field more than before. */
  more: (side: Side) => <Fields labels={side === "drawn" ? ["Name", "Role"] : ["Mail", "Name", "Role"]} />,
  /** One field less, once with the one typed in and once without it. */
  less: (side: Side) => <Fields labels={side === "drawn" ? ["Mail", "Name", "Role"] : ["Name", "Role"]} />,
  gone: (side: Side) => <Fields labels={side === "drawn" ? ["Name", "Role"] : ["Mail", "Role"]} />,
  /** Rows with a field that says the same in each of them. */
  sorted: (side: Side) => (
    <List label="People">
      <For each={side === "drawn" ? ["Mira", "Jonas"] : ["Jonas", "Mira"]}>
        {(name) => (
          <div role="listitem">
            {name} <Labelled label="Note" name={name} />
          </div>
        )}
      </For>
    </List>
  ),
  /** A list in a row that keeps its key while the inner entries change. */
  inner: (side: Side) => <Mail entries={side === "drawn" ? ["Offer", "Plan"] : ["Plan", "Offer"]} />,
  innerGone: (side: Side) => <Mail entries={side === "drawn" ? ["Offer"] : ["Plan"]} />,
} satisfies Record<string, (side: Side) => JSX.Element>;

function Row(props: { name: string }) {
  return (
    <div style={{ display: "flex", gap: "8px", height: "43px", overflow: "hidden" }}>
      <span>{props.name}</span>
      <Controls name={props.name} />
    </div>
  );
}
function Fields(props: { labels: string[] }) {
  return <For each={props.labels}>{(label) => <Labelled label={label} />}</For>;
}
function Mail(props: { entries: string[] }) {
  return (
    <VirtualList items={["mail"]} rowKey={(key) => key} label="Mail" rowHeight={200}>
      {() => (
        <ul>
          <For each={props.entries}>
            {(name) => (
              <li>
                {name} <Controls name={name} />
              </li>
            )}
          </For>
        </ul>
      )}
    </VirtualList>
  );
}

export const Scene = (props: { name: keyof typeof scenes; side: Side }) => (
  <LocaleProvider locale="en">{scenes[props.name](props.side)}</LocaleProvider>
);
