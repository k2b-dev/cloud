import { createSignal, For, type JSX, Show } from "solid-js";
import {
  Bar,
  Button,
  FilterBar,
  Input,
  List,
  Menu,
  Pane,
  RecordHead,
  type RecordHeadProps,
  Row,
  StatusRow,
  Table,
  Tabs,
  Text,
  Workspace,
} from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

/** What the heads of src/v2/record-head-place.browser.test.ts hold. All names and numbers are invented. */
export type Place = {
  name?: string;
  meta?: string | "link";
  facts?: number;
  lead?: boolean;
  tabs?: number;
  actions?: number;
  kinds?: number;
  sign?: boolean;
  deeds?: boolean;
  steps?: boolean;
  note?: boolean;
  problem?: boolean;
  /** The list beside the record, by what its head is; without one the record stands alone. */
  list?: "title" | "tabs" | "title-tabs" | "filter" | "filter-set" | "status" | "status-row" | "search";
  /** The name of the list, how many tabs it has, and its width beside the record, for a list with both. */
  listName?: string;
  listTabs?: number;
  listWidth?: number;
  /** The list stands alone on the page, not in a split a record can open in. */
  alone?: boolean;
  /** The first fact and the quiet line hold parts that change on their own: `window.__place.say` and `.quiet`. */
  live?: boolean;
  /** The first fact keeps the room of these words. */
  reserve?: string[];
  /** The record is not open at first; `window.__place.open` opens it. */
  closed?: boolean;
  content?: "rows" | "table" | "split" | "fields";
  back?: boolean;
};

declare global {
  interface Window {
    __place?: {
      open: (open: boolean) => void;
      say: (words: string) => void;
      quiet: (words: string) => void;
      /** Another name of the record. */
      rename: (name: string) => void;
      /** A number behind the words of the first tab of the list. */
      count: (count: number) => void;
      /** Draws the record anew in one task, as a page read again after a save does, with the focus in its first field. */
      again: () => void;
    };
    __placeProps?: Place;
    __placeLive?: boolean;
  }
}

const words = [
  "Status",
  "Created",
  "Owner",
  "Location",
  "Amount",
  "Contract",
  "Due",
  "Warehouse",
  "Carrier",
  "Weight",
  "Language",
  "Version",
];
const values = [
  "Active",
  "12 Nov 2026",
  "Erika Brandl",
  "Hall 4",
  "€1,284.50",
  "CT-2610-00012",
  "24 Jan 2027",
  "North gate",
  "Rail",
  "148 kg",
  "German",
  "7",
];
const sections = ["Overview", "Members", "Permissions", "History", "Attachments", "Automations"];
const query = defineListQuery({
  key: "requests",
  fields: {
    state: field.choice({
      label: "State",
      options: [
        { value: "open", label: "Open" },
        { value: "done", label: "Done" },
      ],
    }),
  },
  search: { label: "Search requests" },
  sort: { fixed: { field: "created", direction: "desc", label: "Newest first" } },
});
const quiet = query.parse("").state;
const set = { ...quiet, filters: { state: ["open" as const] } };

const tabs = (many: number, label = "Sections") => (
  <Tabs
    label={label}
    items={sections.slice(0, many).map((name, index) => ({
      label: index === 0 && label === "Views" && counted() ? `${name} ${counted()}` : name,
      href: `#${name}`,
      current: index === 0,
    }))}
  />
);

const record = (props: Place): RecordHeadProps => ({
  name: props.name ?? "Service request 38",
  avatar: props.sign === false ? undefined : { name: props.name ?? "Service request" },
  meta: props.live ? (
    <Line />
  ) : props.meta === "link" ? (
    <Text href="#customer">Erika Brandl · IT team in the building at the north gate</Text>
  ) : (
    props.meta
  ),
  kinds: props.kinds ? ["Local", "Guest"].slice(0, props.kinds) : undefined,
  facts: props.facts
    ? words.slice(0, props.facts).map((label, index) => ({
        label,
        value: index === 0 && props.live ? <Said /> : values[index],
        reserve: index === 0 ? props.reserve : undefined,
        hint: index === 1 ? "2 months ago" : undefined,
        status: index === 0 ? "ok" : undefined,
        lead: props.lead && index === 4 ? true : undefined,
      }))
    : undefined,
  deeds: props.deeds ? <Button icon="link-off">Revoke</Button> : undefined,
  steps: props.steps
    ? {
        label: "Progress",
        items: [
          { label: "Recorded", meta: "12 Nov", state: "done" },
          { label: "Checked", state: "next" },
        ],
      }
    : undefined,
  note: props.note
    ? { tone: "note" as const, icon: "info-circle", title: "The contract ends soon.", text: "Renew it before 24 January." }
    : undefined,
  problem: props.problem ? "One device has no location yet." : undefined,
  actions: props.actions ? (
    <>
      <For each={["Edit", "Print", "Share", "Archive", "Delete"].slice(0, props.actions)}>
        {(label, index) => <Button icon={["pencil", "printer", "share", "archive", "trash"][index()]}>{label}</Button>}
      </For>
      <Menu label="More actions" items={[{ label: "Duplicate", icon: "copy" }]} />
    </>
  ) : undefined,
  tabs: props.tabs ? tabs(props.tabs) : undefined,
});

const [said, say] = createSignal("Active");
const [line, quietLine] = createSignal("Erika Brandl");
const [renamed, rename] = createSignal<string>();
const [counted, count] = createSignal(0);
const [round, setRound] = createSignal(1);
const again = () => {
  setRound(round() + 1);
  document.querySelector<HTMLInputElement>('input[type="text"], input:not([type])')?.focus({ preventScroll: true });
};
/** Parts of an app that change without a new prop of the head. */
const Said = () => <span>{said()}</span>;
const Line = () => <span>{line()}</span>;

/** Made once: a spread of a call would make the parts again at every read, and the page could not hydrate them. */
const Head = (props: Place) => {
  const shown = record(props);
  return <RecordHead {...shown} name={renamed() ?? shown.name} />;
};

const listHead = (props: Place): JSX.Element => {
  const kind = props.list;
  // made only where a head shows it: the browser looks for every part that is made in what the server sent
  const end = () => (
    <Button variant="primary" icon="plus">
      New
    </Button>
  );
  if (kind === "title" || kind === "filter" || kind === "filter-set" || kind === "status-row")
    return <Bar start={<Text type="lead">Service requests</Text>} end={end()} />;
  if (kind === "tabs") return <Bar start={tabs(3, "Views")} end={end()} />;
  if (kind === "title-tabs")
    return (
      <Bar
        start={
          <>
            <Text type="lead">{props.listName ?? "Service requests"}</Text>
            {tabs(props.listTabs ?? 3, "Views")}
          </>
        }
        end={end()}
      />
    );
  return undefined;
};

const listStatus = (kind: Place["list"]): JSX.Element => {
  if (kind === "filter") return <FilterBar query={query} state={quiet} onChange={() => {}} results="41 open" />;
  if (kind === "filter-set") return <FilterBar query={query} state={set} onChange={() => {}} results="12 open" />;
  if (kind === "status" || kind === "status-row") return <StatusRow lead="41 open" />;
  if (kind === "search")
    return (
      <FilterBar
        statements="below"
        search={<Input type="search" icon="search" label="Search requests" value="" onInput={() => {}} />}
        query={query}
        state={quiet}
        onChange={() => {}}
      />
    );
  return undefined;
};

export const Fixture = (props: Place) => {
  const [open, setOpen] = createSignal(!props.closed);
  if (typeof window !== "undefined") window.__place = { open: setOpen, say, quiet: quietLine, rename, count, again };
  const content = () =>
    props.content === "table" ? (
      <Table
        label="Items"
        rows={Array.from({ length: 200 }, (_, index) => ({ key: `${index}`, name: `Item ${index + 1}`, place: `Shelf ${index % 9}` }))}
        rowKey={(row) => row.key}
        virtual={{}}
        columns={[
          { title: "Item", cell: (row) => row.name },
          { title: "Place", cell: (row) => row.place },
        ]}
      />
    ) : props.content === "split" ? (
      <Pane.Split>
        <Pane label="Document">{rows(40, "Line")}</Pane>
        <Pane label="Details">{rows(30, "Fact")}</Pane>
      </Pane.Split>
    ) : props.content === "fields" ? (
      <For each={Array.from({ length: 40 }, (_, index) => index + 1)}>{(index) => <Input label={`Field ${index}`} value="" />}</For>
    ) : (
      rows(60, "Entry")
    );
  const pane = (inSplit: boolean) => (
    <Pane
      detail={inSplit || props.back}
      label="Record"
      back={inSplit || props.back ? { label: "Service requests", href: "#back" } : undefined}
      head={<Head {...props} />}
    >
      {content()}
    </Pane>
  );
  if (props.alone)
    return (
      <Workspace>
        <Pane label="List" head={listHead(props)}>
          {rows(50, "Request")}
        </Pane>
      </Workspace>
    );
  return (
    <Workspace>
      <Show
        when={props.list}
        fallback={
          <Show when={round()} keyed>
            {(_) => pane(false)}
          </Show>
        }
      >
        <Pane.Split>
          <Pane
            label="List"
            width={open() ? { min: Math.min(props.listWidth ?? 420, 420), default: props.listWidth ?? 520 } : undefined}
            head={listHead(props)}
            status={listStatus(props.list)}
          >
            {rows(50, "Request")}
          </Pane>
          <Show when={open()}>{pane(true)}</Show>
        </Pane.Split>
      </Show>
    </Workspace>
  );
};

const rows = (count: number, word: string) => (
  <List label={word}>
    <For each={Array.from({ length: count }, (_, index) => index + 1)}>
      {(index) => <Row lines={[`${word} ${index}`, "Recorded in hall 4"]} href={`#${word}${index}`} />}
    </For>
  </List>
);
