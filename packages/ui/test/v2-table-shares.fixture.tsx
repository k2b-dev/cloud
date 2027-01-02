import { batch, createSignal, For, Match, Show, Switch } from "solid-js";
import { Bar, Input, Notice, Pane, RecordHead, Section, Table, Tabs, Text, Workspace } from "../src/v2";

/**
 * A large table under a record's head that shares its column with other content (src/v2/table-shares.browser.test.ts),
 * windowed (`virtual`), large (`sticky`) or both. All names are invented.
 */
export type Shares = {
  table: "virtual" | "sticky" | "both";
  rows: number;
  group?: boolean;
  /** A narrow pane shows the phone's list of the rows. */
  phone?: boolean;
  /** What stands in the column from the start; `window.__shares` changes it. */
  parts?: readonly SharePart[];
  /** The table stands in an element of the application. */
  wrapped?: boolean;
  /** A hidden element and one without a height stand before the table; the parts `hidden` and `empty` fill them. */
  quiet?: boolean;
  /** A record with much to say: the way it took, four facts, a problem, and a line of status under the head. */
  tall?: boolean;
  /** What stands above the column from the start; `window.__sharesHead` changes it. */
  head?: ShareHead;
};
/** `second` is another large table of the same kind, `filters` a line of status under the head. */
export type SharePart = "search" | "notice" | "section" | "footer" | "totals" | "hidden" | "empty" | "second" | "filters";
/**
 * The record, another record with more to say, one whose head is taller than a low window, or a plain bar as a page shows
 * it until its record is there.
 */
export type ShareHead = "record" | "other" | "long" | "bar";

declare global {
  interface Window {
    /** Shows or takes away a part of the column. */
    __shares?: (part: SharePart, shown: boolean) => void;
    /** Gives the table another number of rows, as a filter does; none shows its empty state. */
    __sharesRows?: (count: number) => void;
    /** Shows another head, in the same step with another number of rows. */
    __sharesHead?: (head: ShareHead, count: number) => void;
  }
}

const things = ["Oak dresser", "Crystal decanter", "Candlestick", "Porcelain plate"];

export const Fixture = (props: Shares) => {
  const [parts, setParts] = createSignal<readonly SharePart[]>(props.parts ?? []);
  const has = (part: SharePart) => parts().includes(part);
  const [count, setCount] = createSignal(props.rows);
  const [head, setHead] = createSignal<ShareHead>(props.head ?? "record");
  if (typeof window !== "undefined") {
    window.__shares = (part, shown) => setParts((all) => [...all.filter((each) => each !== part), ...(shown ? [part] : [])]);
    window.__sharesRows = setCount;
    window.__sharesHead = (head, count) =>
      batch(() => {
        setHead(head);
        setCount(count);
      });
  }
  const rows = (word: string) =>
    Array.from({ length: count() }, (_, index) => ({
      key: `P-${index}`,
      name: `${word} ${index + 1} · ${things[index % 4]}`,
      reason: index % 5 === 0 ? "sorted out" : "not sold",
      place: `Shelf ${(index % 4) + 1}`,
      group: Math.floor(index / 25),
    }));
  const table = (word = "Item") => (
    <Table
      label={`${word}s`}
      rows={rows(word)}
      empty={{ text: "No item matches." }}
      rowKey={(row) => row.key}
      sticky={props.table !== "virtual"}
      virtual={props.table === "sticky" ? undefined : {}}
      phone={props.phone ? (row) => ({ lines: [row.name, `${row.reason} · ${row.place}`] }) : undefined}
      group={props.group ? (row) => ({ key: `g${row.group}`, head: () => `Delivery ${row.group + 1}` }) : undefined}
      columns={[
        { title: "Item", cell: (row) => row.name },
        { title: "Reason", cell: (row) => row.reason },
        { title: "Place", cell: (row) => row.place },
      ]}
    />
  );
  const record = (name: string, tall?: boolean, long?: boolean) => (
    <RecordHead
      avatar={{ name }}
      name={name}
      meta="Customer 10511 · Returns from the warehouse"
      facts={[
        { label: "Status", value: "free from 16 February 2027" },
        { label: "Returns", value: "198 not sold, 16 sorted out" },
        { label: "Contract", value: <Text href="#contract">CT-2610-00012</Text> },
        ...(tall ? [{ label: "Warehouse", value: "North gate, second floor" }] : []),
        ...(long ? Array.from({ length: 8 }, (_, index) => ({ label: `Shelf ${index + 1}`, value: "checked on 12 November 2026" })) : []),
      ]}
      steps={
        tall
          ? {
              label: "Progress of the return",
              items: [
                { label: "Recorded", meta: "12 Nov", state: "done" },
                { label: "Checked", meta: "16 of 214", state: "partial", share: 1 / 2 },
                { label: "Billed", state: "next" },
              ],
            }
          : undefined
      }
      problem={tall ? "One delivery has no shelf yet." : undefined}
      tabs={
        <Tabs
          label="Views"
          items={[
            { label: "Open", count: 33, href: "#open" },
            { label: "All", count: 214, href: "#all", current: true },
          ]}
        />
      }
    />
  );
  return (
    <Workspace>
      <Pane
        label="Nora Lindqvist"
        head={
          <Switch>
            <Match when={head() === "record"}>{record("Nora Lindqvist", props.tall)}</Match>
            <Match when={head() === "other"}>{record("Ada Brandt", true)}</Match>
            <Match when={head() === "long"}>{record("Ida Solberg", true, true)}</Match>
            <Match when={head() === "bar"}>
              <Bar start={<Text>Customer</Text>} />
            </Match>
          </Switch>
        }
        status={props.tall || has("filters") ? <Bar start={<Text muted>214 items, sorted by delivery</Text>} /> : undefined}
      >
        <Show when={has("totals")}>
          <Table
            label="Totals"
            rows={[
              { key: "a", name: "Not sold", value: 198 },
              { key: "b", name: "Sorted out", value: 16 },
            ]}
            rowKey={(row) => row.key}
            columns={[
              { title: "State", cell: (row) => row.name },
              { title: "Items", cell: (row) => row.value },
            ]}
          />
        </Show>
        <Show when={has("notice")}>
          <Notice tone="warn" title="The warehouse is not reachable">
            The list shows what was known at 10:42.
          </Notice>
        </Show>
        <Show when={props.quiet}>
          <div data-part="hidden" hidden={!has("hidden")}>
            <Text>Two items changed.</Text>
          </div>
          <div data-part="empty">
            <Show when={has("empty")}>
              <Text>Three items changed.</Text>
            </Show>
          </div>
        </Show>
        <Show when={has("search")}>
          <Input type="search" label="Search items" placeholder="Search items" icon="search" />
        </Show>
        <Show when={has("section")}>
          <Section title="Notes">
            <For each={Array.from({ length: 20 }, (_, index) => index + 1)}>{(line) => <Text>Note {line}</Text>}</For>
          </Section>
        </Show>
        <Show when={props.wrapped} fallback={table()}>
          <div>{table()}</div>
        </Show>
        <Show when={has("second")}>{table("Good")}</Show>
        <Show when={has("footer")}>
          <Text muted>Prices without tax.</Text>
        </Show>
      </Pane>
    </Workspace>
  );
};
