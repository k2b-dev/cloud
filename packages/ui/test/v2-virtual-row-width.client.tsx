import { createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { type Column, List, Menu, Pane, Row, Table, VirtualList, VirtualTableBody, Workspace } from "../src/v2";

// Long lists of every kind in a page that gets narrower and wider (src/v2/virtual-row-width.browser.test.ts). Every third row
// has words that need two lines in the narrow page. `?kind=…` names the list; with `page` the document scrolls it, else
// its pane. With `two` a short table stands above the list. All words are invented.

type Entry = { id: string; name: string; group: string };

declare global {
  interface Window {
    __width: {
      /** Takes the last rows away. */
      drop: (count: number) => void;
      /** Puts more rows after the last one, as the next page does. */
      append: (count: number) => void;
      /** Puts more rows before the first one, as an older page does. */
      prepend: (count: number) => void;
      /** Puts a box of this height above the list, as a notice or a line of filters; it is `more` higher in a narrow page. */
      above: (height: number, more?: number) => void;
      /** Puts a box of this height below the list, as the settings of a page that stand there on a phone. */
      below: (height: number) => void;
    };
  }
}

const query = new URLSearchParams(location.search);
const kind = query.get("kind");
const page = query.has("page");
const two = query.has("two");

const entry = (index: number): Entry => ({
  id: `E${index}`,
  name:
    index % 3 === 0
      ? `Entry ${index} with a long name that says more than one line of a narrow page can hold, as the names of some things do when nobody cuts them, and that a wide page still shows in one`
      : `Entry ${index}`,
  group: `Group ${Math.floor(index / 12)}`,
});
const range = (from: number, count: number) => Array.from({ length: count }, (_, index) => entry(from + index));

const [rows, setRows] = createSignal<readonly Entry[]>(range(1000, 150));
const [below, setBelow] = createSignal(0);
const [above, setAbove] = createSignal<{ height: number; more: number }>();
window.__width = {
  above: (height, more = 0) => setAbove({ height, more }),
  below: setBelow,
  drop: (count) => setRows((rows) => rows.slice(0, -count)),
  append: (count) => setRows((rows) => [...rows, ...range(Number(rows.at(-1)!.id.slice(1)) + 1, count)]),
  prepend: (count) => setRows((rows) => [...range(Number(rows[0]!.id.slice(1)) - count, count), ...rows]),
};

const both = {
  hasMore: () => false,
  loadingMore: () => false,
  error: () => null,
  loadMore: async () => {},
  hasPrevious: () => false,
  loadPrevious: async () => {},
};
const columns: Column<Entry>[] = [
  { title: "Name", wrap: true, rest: true, width: { min: 120, default: 240 }, cell: (row) => row.name },
  { title: "Number", width: { fixed: 110 }, cell: (row) => row.id },
];
const words = (name: string) => <div style={{ padding: "10px 16px", "line-height": "20px" }}>{name}</div>;

const AnyTable = () => (
  <Table
    label="Entries"
    rows={rows()}
    rowKey={(row) => row.id}
    columns={columns}
    virtual={kind === "table-all" ? undefined : { phoneRowHeight: "auto" }}
    paging={kind === "table-backwards" ? both : undefined}
    group={kind === "table-groups" || kind === "phone-groups" ? (row) => ({ key: row.group, head: () => row.group }) : undefined}
    phone={kind?.startsWith("phone") ? (row) => ({ lines: [row.name, row.id] }) : undefined}
    tree={
      kind === "tree"
        ? {
            branch: (row) => row.id.endsWith("5"),
            children: (row) => [{ ...row, id: `${row.id}-1` }],
            expanded: range(1000, 150).map((row) => row.id),
          }
        : undefined
    }
  />
);
/** Rows that each have a menu of their own, as the files of a tool. */
const MenuList = () => (
  <VirtualList
    label="Entries"
    lines={2}
    items={rows()}
    rowKey={(row) => row.id}
    rowHeight="auto"
    row={(row) => (
      <Menu.Context items={[{ label: "Open", onClick: () => {} }]}>
        <Row lines={[row().name, row().id]} />
      </Menu.Context>
    )}
  />
);
const AnyList = () => (
  <VirtualList
    label="Entries"
    items={rows()}
    rowKey={(row) => row.id}
    rowHeight="auto"
    paging={kind === "list-backwards" ? both : undefined}
    group={kind === "list-groups" ? (row) => ({ key: row.group, label: row.group }) : undefined}
    row={(row) => words(row().name)}
  />
);
const Body = () => (
  <table style={{ width: "100%", "table-layout": "fixed", "border-collapse": "collapse" }}>
    <VirtualTableBody
      items={rows()}
      rowKey={(row) => row.id}
      columns={1}
      headRows={0}
      estimate={() => 40}
      row={(row) => (
        <tr>
          <td style={{ padding: 0 }}>{words(row().name)}</td>
        </tr>
      )}
    />
  </table>
);
const content = () => (
  <>
    <Show when={above()}>
      <div data-above="" />
      <style>{`[data-above] { flex: none; height: ${above()!.height}px; }
        @media (max-width: ${kind?.startsWith("phone") ? 400 : 1100}px) { [data-above] { height: ${above()!.height + above()!.more}px; } }`}</style>
    </Show>
    <Show when={two}>
      <Table label="First entries" rows={range(100, 40)} rowKey={(row) => row.id} columns={columns} virtual={{ phoneRowHeight: "auto" }} />
    </Show>
    <Show
      when={kind === "list-all"}
      fallback={kind === "body" ? <Body /> : kind === "list-menu" ? <MenuList /> : kind?.startsWith("list") ? <AnyList /> : <AnyTable />}
    >
      <List label="Entries">
        <For each={rows()}>{(row) => <Row lines={[row.name]} />}</For>
      </List>
    </Show>
    <Show when={below()}>
      <div data-below="" style={{ flex: "none", height: `${below()}px` }} />
    </Show>
  </>
);

const root = document.getElementById("root");
if (!root) throw new Error("virtual-row-width: #root is missing");
render(
  () =>
    page ? (
      content()
    ) : (
      <Workspace>
        <Pane label="Entries">{content()}</Pane>
      </Workspace>
    ),
  root,
);
