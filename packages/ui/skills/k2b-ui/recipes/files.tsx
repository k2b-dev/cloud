// Recipe: the sidebar identifies the folder. The same filters serve the table and grid.
// The address opens the selected file beside the list and keeps the filters on close.
import {
  Bar,
  Button,
  Dialog,
  Empty,
  Facts,
  FilterBar,
  Icon,
  Illustration,
  Input,
  ListOrder,
  Nav,
  NavQuota,
  Pane,
  Preview,
  Row,
  Section,
  SelectionBar,
  Table,
  Text,
  Tiles,
  Workspace,
} from "@k2b/ui/v2";
import { defineListQuery, field, type ListQueryStateOf } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, Show } from "solid-js";
import { createAddress } from "./address";

// Small drawings stand in for the thumbnails the server would send.
const picture = (body: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120" viewBox="0 0 160 120">${body}</svg>`)}`;
const thumbs = {
  oak: picture(
    '<rect width="160" height="120" fill="#c99d66"/><g stroke="#a87d4c" stroke-width="2"><path d="M0 20h160M0 44h160M0 70h160M0 96h160"/></g><path d="M52 0v120M106 0v120M0 58h160" stroke="#5d4330" stroke-width="3"/>',
  ),
  kitchen: picture(
    '<rect width="160" height="120" fill="#ece7df"/><rect y="56" width="160" height="6" fill="#5d4330"/><rect y="62" width="160" height="58" fill="#a87d52"/><path d="M53 62v58M107 62v58" stroke="#5d4330" stroke-width="2"/><circle cx="124" cy="24" r="18" fill="#fff"/>',
  ),
  stone: picture(
    '<rect width="160" height="120" fill="#3f3f46"/><circle cx="30" cy="34" r="9" fill="#a1a1aa"/><circle cx="112" cy="70" r="6" fill="#71717a"/><circle cx="64" cy="96" r="12" fill="#d4d4d8"/><circle cx="136" cy="24" r="16" fill="#e4e4e7"/>',
  ),
  window: picture(
    '<rect width="160" height="120" fill="#d6d3d1"/><rect y="48" width="160" height="6" fill="#a8a29e"/><rect y="84" width="160" height="36" fill="#78716c"/><rect x="84" y="18" width="46" height="58" fill="#f5f5f4" stroke="#a8a29e" stroke-width="3"/>',
  ),
  page: picture(
    '<rect width="160" height="120" fill="#f4f4f5"/><rect x="42" y="12" width="76" height="108" fill="#fff"/><rect x="52" y="24" width="40" height="6" fill="#27272a"/><g fill="#d4d4d8"><rect x="52" y="40" width="56" height="4"/><rect x="52" y="50" width="50" height="4"/><rect x="52" y="60" width="56" height="4"/><rect x="52" y="70" width="36" height="4"/></g>',
  ),
  sheet: picture(
    '<rect width="160" height="120" fill="#f4f4f5"/><rect x="34" y="14" width="92" height="106" fill="#fff"/><rect x="34" y="14" width="92" height="14" fill="#15803d"/><g stroke="#e4e4e7"><path d="M57 28v92M80 28v92M103 28v92M34 44h92M34 60h92M34 76h92M34 92h92"/></g>',
  ),
  plan: picture(
    '<rect width="160" height="120" fill="#0f172a"/><rect x="34" y="20" width="92" height="80" fill="none" stroke="#38bdf8" stroke-width="2"/><path d="M80 20v80M34 64h92" stroke="#7dd3fc" stroke-width="2"/>',
  ),
};
const type = {
  folder: { icon: "folder", color: "#c2410c" },
  photo: { icon: "photo", color: "#be185d" },
  pdf: { icon: "file-type-pdf", color: "#dc2626" },
  sheet: { icon: "file-spreadsheet", color: "#15803d" },
  plan: { icon: "vector", color: "#0284c7" },
  text: { icon: "markdown", color: "#52525b" },
  video: { icon: "movie", color: "#475569" },
};
const people = {
  felix: { id: "felix", name: "Felix Thal" },
  jonas: { id: "jonas", name: "Jonas Kern" },
  mira: { id: "mira", name: "Mira Solberg" },
  sami: { id: "sami", name: "Sami Yilmaz" },
};
type Sharing = "team" | "link" | "private";
const sharing = {
  team: { icon: "users", label: "Team" },
  link: { icon: "link", label: "Link" },
  private: { icon: "lock", label: "Only me" },
};

type Entry = {
  key: string;
  name: string;
  kind: keyof typeof type;
  image?: string;
  badge?: string;
  owner: { name: string; id: string };
  sharing: Sharing;
  changed: string;
  changeOrder: number;
  size: string;
  folder?: boolean;
};

const entries: Entry[] = [
  {
    key: "measurements",
    name: "Survey",
    kind: "folder",
    folder: true,
    owner: people.felix,
    sharing: "team",
    changeOrder: 10,
    changed: "today, 08:10",
    size: "6 files",
  },
  {
    key: "photos",
    name: "Site photos",
    kind: "folder",
    folder: true,
    owner: people.jonas,
    sharing: "link",
    changeOrder: 6,
    changed: "yesterday",
    size: "48 files",
  },
  {
    key: "front",
    name: "Oak front view.jpg",
    kind: "photo",
    image: thumbs.oak,
    owner: people.felix,
    sharing: "link",
    changeOrder: 11,
    changed: "today, 09:42",
    size: "4.2 MB",
  },
  {
    key: "quote",
    name: "Quote 2026-118.pdf",
    kind: "pdf",
    image: thumbs.page,
    badge: "PDF",
    owner: people.mira,
    sharing: "link",
    changeOrder: 9,
    changed: "today, 08:31",
    size: "312 KB",
  },
  {
    key: "dxf",
    name: "Kitchen survey.dxf",
    kind: "plan",
    image: thumbs.plan,
    badge: "DXF",
    owner: people.felix,
    sharing: "team",
    changeOrder: 8,
    changed: "yesterday, 17:05",
    size: "1.8 MB",
  },
  {
    key: "before",
    name: "Kitchen before.jpg",
    kind: "photo",
    image: thumbs.kitchen,
    owner: people.jonas,
    sharing: "team",
    changeOrder: 7,
    changed: "yesterday, 15:20",
    size: "5.6 MB",
  },
  {
    key: "material",
    name: "Material list.xlsx",
    kind: "sheet",
    image: thumbs.sheet,
    badge: "XLS",
    owner: people.sami,
    sharing: "team",
    changeOrder: 5,
    changed: "yesterday, 11:48",
    size: "48 KB",
  },
  {
    key: "granite",
    name: "Granite worktop sample.jpg",
    kind: "photo",
    image: thumbs.stone,
    owner: people.felix,
    sharing: "team",
    changeOrder: 4,
    changed: "Last week",
    size: "3.1 MB",
  },
  {
    key: "window",
    name: "North side window.jpg",
    kind: "photo",
    image: thumbs.window,
    owner: people.jonas,
    sharing: "team",
    changeOrder: 1,
    changed: "Two weeks ago",
    size: "2.7 MB",
  },
  {
    key: "notes",
    name: "Customer meeting notes.md",
    kind: "text",
    badge: "MD",
    owner: people.mira,
    sharing: "private",
    changeOrder: 2,
    changed: "Last week",
    size: "3 KB",
  },
  {
    key: "tour",
    name: "Survey walkthrough.mp4",
    kind: "video",
    badge: "2:14",
    owner: people.jonas,
    sharing: "team",
    changeOrder: 2,
    changed: "Last week",
    size: "164 MB",
  },
];

const owners = Object.entries(people).map(([value, person]) => ({ value, label: person.name }));
// In the app this lives in a module of its own, imported by the server route and the island.
export const fileQuery = defineListQuery({
  key: "files",
  fields: {
    kind: field.choice({
      label: "Type",
      options: [
        { value: "photo", label: "Image" },
        { value: "pdf", label: "PDF" },
        { value: "sheet", label: "Table" },
      ],
      common: true,
    }),
    owner: field.lookup({
      label: "Person",
      common: true,
      load: async (query, { signal, limit }) => {
        signal.throwIfAborted();
        return { items: owners.filter((person) => person.label.toLowerCase().includes(query.toLowerCase())).slice(0, limit) };
      },
      resolve: async (values) => owners.filter((person) => values.includes(person.value)),
    }),
  },
  search: { label: "Search files" },
  sort: {
    options: { name: { label: "Name", directions: ["asc", "desc"] }, changed: { label: "Changed", directions: ["desc", "asc"] } },
    default: { field: "name", direction: "asc" },
  },
});

// `grid`: the photos and pages as media tiles; `selecting`: three photos chosen in the grid.
type Props = { address?: string; selected?: readonly string[] };

export default function Folder(props: Props) {
  const { params, link, replace, update } = createAddress(props.address, "file=front");
  const state = createMemo(() => fileQuery.parse(params()).state);
  const grid = () => params().get("layout") === "grid";
  const back = () => link({ file: undefined });
  const target = (row: Entry) => link({ file: row.key });
  const [selected, setSelected] = createSignal<readonly string[]>(props.selected ?? []);
  const toggle = (key: string, on: boolean) => setSelected((now) => (on ? [...now, key] : now.filter((each) => each !== key)));
  const create = {
    label: "New",
    icon: "plus",
    items: [
      { label: "Upload", icon: "upload", href: "?new=upload" },
      { label: "New folder", icon: "folder-plus", href: "?new=folder" },
    ],
  };
  const [available, setAvailable] = createSignal(entries);
  const items = createMemo(() => {
    const { filters, search, sort } = state();
    const matches = available().filter(
      (row) =>
        (!filters.kind || filters.kind.some((kind) => kind === row.kind)) &&
        (!filters.owner || filters.owner.includes(row.owner.id)) &&
        (!search || row.name.toLowerCase().includes(search.toLowerCase())),
    );
    return matches.sort(
      (a, b) =>
        Number(!!b.folder) - Number(!!a.folder) ||
        (sort.direction === "asc" ? 1 : -1) * (sort.field === "name" ? a.name.localeCompare(b.name, "en") : a.changeOrder - b.changeOrder),
    );
  });
  const change = (next: ListQueryStateOf<typeof fileQuery>) => {
    const updated = fileQuery.serialize(next, params());
    updated.delete("file");
    replace(updated);
    setSelected((keys) => keys.filter((key) => items().some((row) => row.key === key)));
  };
  const selectionPath = (operation: string) => {
    const params = new URLSearchParams({ operation });
    for (const key of selected()) params.append("item", key);
    return `?${params}`;
  };
  const open = () => items().find((row) => row.key === params().get("file"));
  const remove = async (keys: readonly string[]) => {
    if (!(await Dialog.confirm({ title: `Delete ${keys.length} selected items?`, confirm: "Delete", danger: true }))) return;
    if (keys.includes(params().get("file") ?? "")) update({ file: undefined });
    setAvailable((rows) => rows.filter((row) => !keys.includes(row.key)));
    setSelected((before) => before.filter((key) => !keys.includes(key)));
  };
  return (
    <Workspace
      detail
      detailEmpty={{ widen: !items().length }}
      sidebar={
        <Nav
          primary={create}
          title="Files"
          icon="folders"
          groups={[
            {
              items: [
                { label: "Recent", icon: "clock" },
                { label: "Favourites", icon: "star" },
                { label: "Shared", icon: "share" },
              ],
            },
            {
              label: "Drives",
              items: [
                { label: "My files", icon: "user", color: "#475569" },
                { label: "Workshop", icon: "tool", color: "#c2410c" },
                { label: "Kitchen plans", icon: "folder", nested: true, current: true },
                { label: "Bathroom plans", icon: "folder", nested: true },
                { label: "Office", icon: "building-store", color: "#0f766e" },
                { label: "Photo archive", icon: "photo", color: "#db2777" },
              ],
            },
          ]}
          quota={<NavQuota label="Workshop" value={38.2} of={100} text="38.2 of 100 GB" />}
          foot={[{ label: "Bin", icon: "trash" }]}
        />
      }
      primary={create}
    >
      <Pane.Split>
        <Pane
          label="Kitchen plans"
          status={
            <FilterBar
              query={fileQuery}
              history="manual"
              statements="below"
              search={
                <Input
                  type="search"
                  icon="search"
                  label="Search files"
                  placeholder="Search files"
                  value={state().search ?? ""}
                  onInput={(text) => {
                    const next = fileQuery.set(state(), "q", text);
                    if (next) change(next);
                  }}
                />
              }
              state={state()}
              onChange={change}
              icons={{ kind: "file", owner: "user" }}
              results={`${items().length} items`}
              end={<ListOrder history="manual" query={fileQuery} state={state()} onChange={change} />}
              // list or grid: a menu beside the order on the desktop, in the one menu "View" on the phone
              display={[
                {
                  title: "Layout",
                  choice: grid() ? "grid" : "list",
                  onChoose: (layout) => update({ layout }),
                  items: [
                    { label: "List", icon: "list", value: "list" },
                    { label: "Grid", icon: "layout-grid", value: "grid" },
                  ],
                },
              ]}
            />
          }
        >
          {!items().length && state().search ? (
            <Empty
              fill
              illustration={<Illustration name="search" />}
              title={`No matches for “${state().search}”`}
              text="You can {action} or enter another term."
              inlineAction={{ label: "clear the search", onClick: () => change(fileQuery.set(state(), "q", "") ?? state()) }}
            />
          ) : !available().length ? (
            <Empty
              fill
              illustration={<Illustration name="folder" />}
              title="This folder is empty"
              text="You can {action} from your device."
              inlineAction={{ label: "choose files", href: "?new=upload" }}
            />
          ) : !items().length ? (
            <Empty
              fill
              illustration={<Illustration name="filter" />}
              title="No files match these filters"
              text="You can {action} to see more results."
              inlineAction={{ label: "clear the filters", onClick: () => change({ ...state(), filters: fileQuery.reset().filters }) }}
            />
          ) : grid() ? (
            <Tiles
              variant="media"
              label="Files"
              select={{ selected: selected(), onChange: toggle }}
              items={items().map((entry) => ({
                key: entry.key,
                ...type[entry.kind],
                title: entry.name,
                image: entry.image,
                kind: entry.badge,
                meta: entry.changed,
                people: [entry.owner],
                sign: sharing[entry.sharing],
                ...target(entry),
              }))}
            />
          ) : (
            <Table
              label="Files"
              rows={items()}
              rowKey={(row) => row.key}
              select={{ selected: selected(), onChange: (keys) => setSelected(keys), all: "All items", row: (row) => row.name }}
              current={open()?.key}
              open={target}
              rowAction={[
                (row) => ({ icon: "arrow-right", label: "Open: " + row.name, ...target(row) }),
                (row) =>
                  row.folder
                    ? undefined
                    : { icon: "trash", label: "Delete: " + row.name, danger: true, onClick: () => void remove([row.key]) },
              ]}
              group={(row) => (row.folder ? { key: "folder", head: () => "Folders" } : { key: "files", head: () => "Files" })}
              phone={(row) => ({
                lines: [row.name, `${row.size} · ${row.changed} · ${sharing[row.sharing].label}`],
                mark: { ...type[row.kind], image: row.image, kind: row.badge },
              })}
              columns={[
                {
                  title: "Name",
                  width: { min: 200, default: 240 },
                  mark: (row) => ({ ...type[row.kind], image: row.image, kind: row.badge }),
                  cell: (row) => row.name,
                },
                {
                  title: "From",
                  width: { min: 120, default: 140 },
                  avatar: (row) => row.owner,
                  cell: (row) => row.owner.name,
                  drop: true,
                },
                {
                  title: "Sharing",
                  width: { min: 100, default: 110 },
                  cell: (row) => (
                    <Text>
                      <Icon name={sharing[row.sharing].icon} /> {sharing[row.sharing].label}
                    </Text>
                  ),
                  drop: true,
                },
                { title: "Changed", width: { min: 130, default: 140 }, cell: (row) => row.changed, drop: true },
                { title: "Size", width: { min: 72, default: 90 }, align: "end", cell: (row) => row.size },
              ]}
            />
          )}
          <SelectionBar
            count={selected().length}
            onClear={() => setSelected([])}
            actions={[
              { label: "Share", icon: "share", onClick: () => location.assign(selectionPath("share")) },
              { label: "Move", icon: "folder-symlink", onClick: () => location.assign(selectionPath("move")) },
              { label: "Download as ZIP", icon: "download", onClick: () => location.assign(selectionPath("download")) },
            ]}
            more={[{ label: "Delete", icon: "trash", danger: true, onClick: () => void remove(selected()) }]}
          />
        </Pane>
        <Show when={open()} keyed>
          {(entry) => (
            <Pane
              detail
              label={entry.name}
              width={{ min: 320, default: 380 }}
              back={{ label: "Kitchen plans", ...back() }}
              head={
                <Bar
                  start={
                    <Text type="body" weight="strong">
                      {entry.name}
                    </Text>
                  }
                  end={<Button variant="ghost" icon="x" closes label="Close" {...back()} />}
                />
              }
            >
              <Preview label={`Preview of ${entry.name}`} {...type[entry.kind]} image={entry.image} kind={entry.badge} />
              <Bar
                start={
                  <>
                    <Button variant="ghost" icon="share" href={`/files/${entry.key}/share`}>
                      Share
                    </Button>
                    <Button variant="ghost" icon="download" href={`/files/${entry.key}/download`}>
                      Download
                    </Button>
                  </>
                }
                end={<Text type="meta">{entry.size}</Text>}
              />
              <Facts
                items={[
                  { label: "Changed", value: entry.changed },
                  { label: "Owner", value: <Text href={`/people/${entry.owner.id}`}>{entry.owner.name}</Text> },
                  { label: "Sharing", value: sharing[entry.sharing].label },
                ]}
              />
              {!entry.folder && (
                <Section title="Versions" more={{ label: "All versions", href: `/files/${entry.key}/versions`, forward: true }}>
                  <Row avatar={entry.owner} lines={[entry.changed]} meta="current" time={entry.size} />
                </Section>
              )}
            </Pane>
          )}
        </Show>
      </Pane.Split>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  grid: () => <Folder address="layout=grid" />,
  selecting: () => <Folder address="layout=grid" selected={["front", "before", "granite"]} />,
};
