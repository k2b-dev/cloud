// Recipe: a folder of files. Two full-width rows above list and detail: the path with the deeds, then the filters with
// the count, the order and the display. Every file leads with its thumbnail or the mark of its type; the open file
// shows a large preview beside the list. In the grid, photos and pages stand as media tiles that people select.
import {
  Bar,
  Button,
  Facts,
  FilterBar,
  Icon,
  ListOrder,
  Nav,
  NavQuota,
  Pane,
  Path,
  Preview,
  Row,
  Section,
  StatusRow,
  Table,
  Text,
  Tiles,
  Workspace,
} from "@k2b/ui/v2";
import { defineListQuery, field, type ListQueryStateOf } from "@k2b/ui/v2/list-query";
import { createSignal } from "solid-js";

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
  felix: { name: "Felix Thal" },
  jonas: { name: "Jonas Kern" },
  mira: { name: "Mira Solberg" },
  sami: { name: "Sami Yilmaz" },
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
  owner: { name: string };
  sharing: Sharing;
  changed: string;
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
    changed: "today, 08:31",
    size: "312 KB",
  },
  {
    key: "dxf",
    name: "Lindqvist kitchen survey.dxf",
    kind: "plan",
    image: thumbs.plan,
    badge: "DXF",
    owner: people.felix,
    sharing: "team",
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
    changed: "22 Nov 2026",
    size: "3.1 MB",
  },
  {
    key: "window",
    name: "North side window.jpg",
    kind: "photo",
    image: thumbs.window,
    owner: people.jonas,
    sharing: "team",
    changed: "19 Nov 2026",
    size: "2.7 MB",
  },
  {
    key: "notes",
    name: "Customer meeting notes.md",
    kind: "text",
    badge: "MD",
    owner: people.mira,
    sharing: "private",
    changed: "20 Nov 2026",
    size: "3 KB",
  },
  {
    key: "tour",
    name: "Survey walkthrough.mp4",
    kind: "video",
    badge: "2:14",
    owner: people.jonas,
    sharing: "team",
    changed: "20 Nov 2026",
    size: "164 MB",
  },
];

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
    owner: field.choice({
      label: "Person",
      options: [
        { value: "felix", label: "Felix Thal" },
        { value: "mira", label: "Mira Solberg" },
        { value: "jonas", label: "Jonas Kern" },
      ],
      common: true,
    }),
  },
  sort: {
    options: { name: { label: "Name", directions: ["asc", "desc"] }, changed: { label: "Changed", directions: ["desc", "asc"] } },
    default: { field: "name", direction: "asc" },
  },
});

// `grid`: the photos and pages as media tiles; `selecting`: three photos chosen in the grid.
type Props = { grid?: boolean; selected?: readonly string[] };

export default function Folder(props: Props) {
  const [state, setState] = createSignal<ListQueryStateOf<typeof fileQuery>>(fileQuery.parse("owner=felix,mira").state);
  const [selected, setSelected] = createSignal<readonly string[]>(props.selected ?? []);
  const [grid, setGrid] = createSignal(props.grid ?? false);
  const toggle = (key: string, on: boolean) => setSelected((now) => (on ? [...now, key] : now.filter((each) => each !== key)));
  const files = entries.filter((entry) => !entry.folder);
  return (
    <Workspace
      sidebar={
        <Nav
          primary={{
            label: "New",
            icon: "plus",
            items: [
              { label: "Upload", icon: "upload" },
              { label: "New folder", icon: "folder-plus" },
            ],
          }}
          title="Files"
          icon="folders"
          groups={[
            {
              items: [
                { label: "Recent", icon: "clock" },
                { label: "Favourites", icon: "star" },
                { label: "Shared", icon: "share", count: "2 new", dot: "ok" },
              ],
            },
            {
              label: "Drives",
              items: [
                { label: "My files", icon: "user", color: "#475569" },
                { label: "Workshop", icon: "tool", color: "#c2410c" },
                { label: "Lindqvist kitchen", icon: "folder", nested: true, current: true },
                { label: "Oswald bathroom", icon: "folder", nested: true },
                { label: "Office", icon: "building-store", color: "#0f766e" },
                { label: "Photo archive", icon: "photo", color: "#db2777" },
              ],
            },
          ]}
          quota={<NavQuota label="Workshop" value={38.2} of={100} text="38.2 of 100 GB" />}
          foot={[{ label: "Bin", icon: "trash" }]}
        />
      }
      head={
        <Bar
          start={
            <Path
              label="Location"
              items={[{ label: "Workshop", href: "#workshop" }, { label: "Projects", href: "#projects" }, { label: "Lindqvist kitchen" }]}
            />
          }
          // the end of the head: the search in this folder as its symbol; creating stands as the Nav's "+" (Nav primary)
          end={
            <>
              <Button icon="search" label="Search this folder" />
            </>
          }
        />
      }
      primary={{ label: "Upload", icon: "upload" }}
    >
      <Pane
        label="Lindqvist kitchen"
        status={
          selected().length > 0 ? (
            <StatusRow
              lead=""
              select={{ label: "Select all", checked: "mixed" }}
              selection={{
                count: `${selected().length} selected`,
                actions: [
                  { label: "Share", icon: "share" },
                  { label: "Move", icon: "folder-symlink" },
                  { label: "Download as ZIP", icon: "download" },
                  { label: "Delete", icon: "trash" },
                ],
                clear: { label: "Clear selection", onClick: () => setSelected([]) },
              }}
            />
          ) : (
            <FilterBar
              query={fileQuery}
              state={state()}
              onChange={setState}
              icons={{ kind: "file", owner: "user" }}
              results="13 items · 186 MB"
              end={<ListOrder query={fileQuery} state={state()} onChange={setState} />}
              // list or grid: a menu beside the order on the desktop, in the one menu "View" on the phone
              display={[
                {
                  title: "Layout",
                  choice: grid() ? "grid" : "list",
                  onChoose: (value) => setGrid(value === "grid"),
                  items: [
                    { label: "List", icon: "list", value: "list" },
                    { label: "Grid", icon: "layout-grid", value: "grid" },
                  ],
                },
              ]}
            />
          )
        }
      >
        {grid() ? (
          <Pane label="Files">
            <Tiles
              variant="media"
              label="Files"
              select={{ selected: selected(), onChange: toggle }}
              items={files.map((entry) => ({
                key: entry.key,
                ...type[entry.kind],
                title: entry.name,
                image: entry.image,
                kind: entry.badge,
                meta: entry.changed,
                people: [entry.owner],
                sign: sharing[entry.sharing],
                href: `#${entry.key}`,
              }))}
            />
          </Pane>
        ) : (
          <Pane.Split>
            <Pane label="Files">
              <Table
                label="Files"
                rows={entries}
                rowKey={(row) => row.key}
                select={{ selected: selected(), onChange: (keys) => setSelected(keys), all: "All items", row: (row) => row.name }}
                current="front"
                open={(row) => ({ href: `#${row.key}` })}
                group={(row) =>
                  row.folder ? { key: "folder", head: () => "Folder", count: "2" } : { key: "files", head: () => "Files", count: "11" }
                }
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
                  { title: "Changed", width: { min: 100, default: 110 }, cell: (row) => row.changed, drop: true },
                  { title: "Size", width: { min: 72, default: 90 }, align: "end", cell: (row) => row.size },
                ]}
              />
            </Pane>
            <Pane
              detail
              label="Oak front view.jpg"
              width={{ min: 320, default: 380 }}
              back={{ label: "Lindqvist kitchen", href: "#" }}
              head={
                <Bar
                  start={
                    <Text type="body" weight="strong">
                      Oak front view.jpg
                    </Text>
                  }
                  end={
                    <>
                      <Button variant="ghost" icon="star" label="Favourite" pressed={false} />
                      <Button variant="ghost" icon="x" closes label="Close" href="#" />
                    </>
                  }
                />
              }
            >
              <Preview label="Preview of Oak front view.jpg" {...type.photo} image={thumbs.oak} kind="JPG" />
              <Bar
                start={
                  <>
                    <Button icon="external-link">Open</Button>
                    <Button icon="share">Share</Button>
                    <Button icon="download">Shop</Button>
                  </>
                }
                end={<Text type="meta">JPG · 4.2 MB</Text>}
              />
              <Facts
                items={[
                  {
                    label: "Changed",
                    value: (
                      <>
                        <Text href="/people/felix">Felix Thal</Text> · today, 09:42
                      </>
                    ),
                  },
                  { label: "Taken", value: "24 Nov 2026 · 4032 × 3024" },
                  { label: "Location", value: "Workshop › Projects › Lindqvist kitchen" },
                ]}
              />
              <Section title="Sharing" count={2} actions={[{ label: "Manage" }]}>
                <Row mark={{ icon: "users", color: "#c2410c" }} lines={[<Text href="/teams/workshop">Workshop team</Text>]} time="Edit" />
                <Row
                  avatar={{ name: "Petra Lindqvist" }}
                  lines={[
                    <>
                      <Text href="/people/petra">Petra Lindqvist</Text> · Link
                    </>,
                    "View · expires 15 Dec · opened 3×",
                  ]}
                  end={<Button variant="ghost" icon="copy" label="Copy link" />}
                />
              </Section>
              <Section title="Versions" count={3} more={{ label: "All versions", href: "/files/front/versions", forward: true }}>
                <Row avatar={people.felix} lines={["today, 09:42"]} meta="current" time="4.2 MB" />
                <Row avatar={people.felix} lines={["yesterday, 17:12"]} time="4.0 MB" />
              </Section>
            </Pane>
          </Pane.Split>
        )}
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  grid: () => <Folder grid />,
  selecting: () => <Folder grid selected={["front", "before", "granite"]} />,
};
