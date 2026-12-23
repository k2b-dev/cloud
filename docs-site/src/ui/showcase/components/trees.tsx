import { Empty, Illustration, Nav, type NavTree, type NavTreeNode, navTree, Pane, Table, type TableTree } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

type Entry = { id: string; name: string; changed: string; size?: string; folder?: boolean; children?: Entry[] };

const files: Entry[] = [
  {
    id: "drafts",
    name: "Drafts",
    changed: "Today",
    folder: true,
    children: [
      { id: "home", name: "Home page.md", changed: "Today", size: "14 KB" },
      { id: "legal", name: "Legal notice.md", changed: "Yesterday", size: "3 KB" },
    ],
  },
  {
    id: "photos",
    name: "Photos",
    changed: "12 Dec",
    folder: true,
    children: [{ id: "studio", name: "Studio.jpg", changed: "12 Dec", size: "3.2 MB" }],
  },
  { id: "archive", name: "Archive", changed: "3 Dec", folder: true },
  { id: "offer", name: "Offer Northwind.pdf", changed: "1 Dec", size: "220 KB" },
];
const archived: Entry[] = [
  { id: "plan-2025", name: "Plan 2025.pdf", changed: "9 Dec 2025", size: "1.1 MB" },
  { id: "plan-2024", name: "Plan 2024.pdf", changed: "4 Dec 2024", size: "980 KB" },
];

const folders: NavTreeNode[] = [
  {
    key: "projects",
    label: "Projects",
    icon: "folder",
    href: "#projects",
    children: [
      { key: "website", label: "Website", icon: "folder", href: "#website", count: 4 },
      { key: "opening", label: "Opening", icon: "folder", href: "#opening", count: 12 },
    ],
  },
  {
    key: "customers",
    label: "Customers",
    icon: "folder",
    href: "#customers",
    children: [{ key: "northwind", label: "Northwind", icon: "folder", href: "#northwind", count: 3 }],
  },
  { key: "archive", label: "Archive", icon: "archive", href: "#archive", branch: true },
];
const archivedFolders: NavTreeNode[] = [
  { key: "2025", label: "2025", icon: "folder", href: "#2025" },
  { key: "2024", label: "2024", icon: "folder", href: "#2024" },
];
/** Stands for a request: the answer comes after a moment. */
const answer = () => new Promise((done) => setTimeout(done, 700));

export default showcase((_: NavTree | TableTree<Entry>) => null, {
  lead: "Entries in levels that open and close: folders in a table or places in the sidebar.",
  start: { part: "table", open: "one" },
  options: [
    { name: "part", label: "Shown in", values: { table: "Table", nav: "Sidebar" } },
    { name: "open", label: "Open at the start", values: { none: "None", one: "The first", all: "All" } },
  ],
  variants: {
    "Table rows": {},
    "Everything open": { open: "all" },
    "Everything closed": { open: "none" },
    Sidebar: { part: "nav" },
    "Sidebar, all open": { part: "nav", open: "all" },
  },
  place: "pane",
  height: 360,
  example: (p) => {
    const [old, setOld] = createSignal<Entry[]>();
    const [oldFolders, setOldFolders] = createSignal<NavTreeNode[]>();
    const [expanded, setExpanded] = createSignal<readonly string[]>(
      p.open === "none"
        ? []
        : p.part === "nav"
          ? p.open === "all"
            ? ["projects", "customers"]
            : ["projects"]
          : p.open === "all"
            ? ["drafts", "photos"]
            : ["drafts"],
    );
    return p.part === "nav" ? (
      <Pane.Split>
        <Pane label="Sidebar" width={{ min: 200, default: 240 }}>
          <Nav
            title="Files"
            icon="folder"
            groups={[
              {
                label: "Folders",
                tree: navTree({
                  label: "Folders",
                  items: folders.map((folder) => (folder.key === "archive" ? { ...folder, children: oldFolders() } : folder)),
                  current: "website",
                  expanded: expanded(),
                  onExpandedChange: setExpanded,
                  load: () => answer().then(() => setOldFolders(archivedFolders)),
                }),
              },
            ]}
          />
        </Pane>
        <Pane label="Files">
          <Empty illustration={<Illustration name="folder" />} text="Website holds 4 files." />
        </Pane>
      </Pane.Split>
    ) : (
      <Table
        label="Files"
        columns={[
          { title: "Name", cell: (entry) => entry.name, rest: true },
          { title: "Changed", cell: (entry) => entry.changed },
          { title: "Size", cell: (entry) => entry.size ?? "–", align: "end" },
        ]}
        rows={files}
        rowKey={(entry) => entry.id}
        open={(entry) => ({ href: `#${entry.id}` })}
        phone={(entry) => ({ lines: [entry.name, entry.size ?? "Folder"], time: entry.changed })}
        tree={{
          branch: (entry) => entry.folder === true,
          children: (entry) => (entry.id === "archive" ? old() : entry.children),
          expanded: expanded(),
          onExpandedChange: setExpanded,
          load: () => answer().then(() => setOld(archived)),
        }}
      />
    );
  },
});
