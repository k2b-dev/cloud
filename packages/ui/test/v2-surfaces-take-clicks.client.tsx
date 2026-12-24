import { createSignal, For, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import {
  Bar,
  Button,
  Calendar,
  CodeField,
  ColorInput,
  type Column,
  Combobox,
  createSettings,
  DateInput,
  Dialog,
  FilterBar,
  IconInput,
  Lightbox,
  Menu,
  menuPanel,
  Nav,
  openDialog,
  Pane,
  PeriodPicker,
  Picker,
  Popover,
  SearchDialog,
  Select,
  SettingsDialog,
  Table,
  TagsInput,
  Text,
  useToast,
  Workspace,
} from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

// Every surface of v2 that opens above the page, one per address (`#popover`), on a page that takes no clicks itself
// (`body { pointer-events: none }` in the test). What a press inside the surface did lands in `__k2Did`.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Did?: string[];
  }
}

window.__k2Did = [];
const did = (deed: string) => window.__k2Did!.push(deed);
const Page = (props: { children: JSX.Element }) => (
  <Workspace>
    <Pane label="Orders">{props.children}</Pane>
  </Workspace>
);
const towns = ["Aalen", "Biberach", "Crailsheim"];
const clock = { now: new Date("2026-12-15T09:00:00Z"), timeZone: "UTC" } as const;
const presets = [{ value: "this-month", label: "This month" }] as const;
const due = field.dateRange({ label: "Due", ...clock, presets });
const query = defineListQuery({
  key: "orders",
  fields: { town: field.choice({ label: "Town", options: towns.map((value) => ({ value, label: value })) }) },
  sort: { options: { town: { label: "Town" } }, default: { field: "town", direction: "asc" } },
});

const AskDialog = (props: { search?: boolean }) => {
  const [open, setOpen] = createSignal(false);
  const discard = () => <Button onClick={() => did("discard")}>Discard</Button>;
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open</Button>
      <Show
        when={props.search}
        fallback={
          <Dialog title="Discard the order?" open={open()} onOpenChange={setOpen} foot={discard()}>
            <Text>The entries are lost.</Text>
          </Dialog>
        }
      >
        <SearchDialog label="Search" open={open()} onOpenChange={setOpen}>
          {discard()}
        </SearchDialog>
      </Show>
    </>
  );
};

const Settings = (props: { close: () => void }) => {
  const settings = createSettings();
  return (
    <SettingsDialog
      title="Settings"
      settings={settings}
      onClose={props.close}
      tabs={[{ id: "general", label: "General", icon: "settings", content: () => <Button onClick={() => did("rename")}>Rename</Button> }]}
    />
  );
};

const Code = () => {
  const [value, setValue] = createSignal("SELECT ");
  const [popup, setPopup] = createSignal(false);
  return (
    <>
      <Button onClick={() => setPopup(true)}>Open</Button>
      <CodeField
        label="Query"
        value={value()}
        onInput={setValue}
        popup={
          popup()
            ? { at: 7, content: <CodeField.Option id="sum" label="SUM" active onChoose={() => did("sum")} />, active: "sum" }
            : undefined
        }
      />
    </>
  );
};

type Order = { id: string; amount: number | null };
const Cells = () => {
  const [order, setOrder] = createSignal<Order>({ id: "A-1042", amount: 3 });
  const columns: Column<Order>[] = [
    { title: "Order", cell: (row) => row.id },
    {
      id: "amount",
      title: "Amount",
      cell: (row) => String(row.amount ?? "–"),
      editor: {
        input: "number",
        nullable: true,
        value: (row) => row.amount,
        save: async (row, amount) => {
          did(`amount:${amount}`);
          setOrder({ ...row, amount });
        },
      },
    },
  ];
  return (
    <Table
      label="Orders"
      rows={[order()]}
      rowKey={(row) => row.id}
      columns={columns}
      phone={(row) => ({ lines: [row.id, String(row.amount)] })}
    />
  );
};

const Pictures = () => {
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open</Button>
      <Show when={open()}>
        <Lightbox
          renderers={null}
          index={0}
          onIndexChange={() => {}}
          onClose={() => {
            did("close");
            setOpen(false);
          }}
          items={[{ name: "Kitchen", content: () => <Text>Kitchen</Text> }]}
        />
      </Show>
    </>
  );
};

const Report = () => {
  const toast = useToast();
  return <Button onClick={() => toast("Order deleted", { undo: () => did("undo") })}>Open</Button>;
};

const scenes: Record<string, () => JSX.Element> = {
  popover: () => (
    <Popover title="Hint" content={<Button onClick={() => did("remember")}>Remember</Button>}>
      Open
    </Popover>
  ),
  menu: () => (
    <Menu
      label="Open"
      items={[
        { label: "Archive", onClick: () => did("archive") },
        { label: "Move", items: [{ label: "Shelf B", onClick: () => did("shelf") }] },
        { label: "Later", panel: menuPanel(() => <Button onClick={() => did("apply")}>Apply</Button>) },
      ]}
    />
  ),
  context: () => (
    <Menu.Context label="Order" items={[{ label: "Archive", onClick: () => did("archive") }]}>
      <div data-testid="area">A-1042</div>
    </Menu.Context>
  ),
  dialog: () => <AskDialog />,
  search: () => <AskDialog search />,
  question: () => (
    <Button onClick={() => void Dialog.confirm({ title: "Go on?", confirm: "Yes" }).then((yes) => did(`answer:${yes}`))}>Open</Button>
  ),
  settings: () => <Button onClick={() => void openDialog<void>((close) => <Settings close={close} />)}>Open</Button>,
  select: () => <Select label="Town" options={towns} placeholder="Choose" onChange={did} />,
  long: () => <Select label="Town" options={[...towns, ..."DEFGHIJ"]} placeholder="Choose" onChange={did} />,
  field: () => <Select label="Town" search options={towns} placeholder="Choose" onChange={did} />,
  combobox: () => {
    const [value, setValue] = createSignal("");
    return (
      <Combobox
        label="Town"
        value={value()}
        onChange={(text, item) => {
          setValue(text);
          if (item) did(item.value);
        }}
        load={async () => ({ items: towns.map((town) => ({ value: town, label: town })) })}
      />
    );
  },
  tags: () => <TagsInput label="Towns" suggestions={towns} onChange={(values) => did(values.join())} />,
  picker: () => (
    <Picker label="Towns" placeholder="Search" options={towns} value={[]} onChange={(values) => did(values.join())}>
      Open
    </Picker>
  ),
  date: () => <DateInput label="Due" value="2026-12-15" onInput={did} />,
  period: () => (
    <PeriodPicker {...due} value={{ kind: "range", from: "2026-11-02", to: "2026-11-03" }} onChange={(value) => did(value.kind)} />
  ),
  color: () => <ColorInput compact value="#2563eb" onCommit={() => did("color")} />,
  icon: () => <IconInput label="Symbol" options={[{ value: "database", label: "Database" }]} onChange={(value) => did(String(value))} />,
  filter: () => {
    const [state, setState] = createSignal(query.reset());
    return (
      <FilterBar
        query={query}
        state={state()}
        history="manual"
        onChange={(next) => {
          did("filter");
          setState(next);
        }}
      />
    );
  },
  calendar: () => (
    <Calendar
      month="2026-12"
      onMonthChange={() => {}}
      timeZone="UTC"
      today="2026-12-15"
      events={[9, 10, 11, 12, 13].map((hour) => ({
        id: `${hour}`,
        start: `2026-12-17T${`${hour}`.padStart(2, "0")}:15Z`,
        title: `Visit ${hour}`,
      }))}
      onEventActivate={(event) => did(event.id)}
    />
  ),
  code: Code,
  cells: Cells,
  lightbox: Pictures,
  toast: Report,
  tip: () => <Button icon="archive" label="Archive" />,
};

const Scene = () => {
  const name = location.hash.slice(1);
  if (name === "drawer")
    return (
      <Workspace
        sidebar={
          <Nav title="Orders" icon="box" groups={[{ items: [{ icon: "inbox", label: "Open orders", onClick: () => did("orders") }] }]} />
        }
        head={<Bar start={<Text>Orders</Text>} />}
      >
        <Pane label="Orders">
          <Text>Order</Text>
        </Pane>
      </Workspace>
    );
  if (name === "side")
    return (
      <Workspace>
        <Pane.Split>
          <Pane label="Orders" head={<Bar end={<Button opensSide>Open</Button>} />} />
          <Pane label="Details" side={{ from: 1340 }} width={{ fixed: 360 }}>
            <Button onClick={() => did("pay")}>Pay</Button>
          </Pane>
        </Pane.Split>
      </Workspace>
    );
  return (
    <Page>
      <For each={[name]}>{(scene) => scenes[scene]!()}</For>
    </Page>
  );
};

const root = document.getElementById("root");
if (!root) throw new Error("surfaces: #root is missing");
render(
  () => (
    <LocaleProvider locale="en">
      <Scene />
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
