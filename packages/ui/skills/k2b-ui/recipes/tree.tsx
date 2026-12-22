// Recipe: folders as a tree. The sidebar's `Nav` group holds the folder tree, the table shows the open folder's
// content as rows in levels. Both load a folder's children the first time it opens and page a long level.
// The open folder comes from the address: its way stands open in the tree, on the server's page too.
import { Bar, Nav, type NavTreeNode, navTree, Pane, Path, StatusRow, Table, Workspace } from "@k2b/ui/v2";

type Entry = { id: string; name: string; size?: string; changed: string; children?: Entry[]; folder?: boolean };

const content: Entry[] = [
  {
    id: "drafts",
    name: "Drafts",
    changed: "today",
    children: [
      { id: "home", name: "Home page.md", size: "14 KB", changed: "today" },
      { id: "legal", name: "Legal notice.md", size: "3 KB", changed: "yesterday" },
    ],
  },
  { id: "images", name: "Images", changed: "12 Nov", folder: true },
  {
    id: "photos",
    name: "Trade fair photos",
    changed: "3 Nov",
    children: [{ id: "f1", name: "IMG_00001.jpg", size: "3.2 MB", changed: "3 Nov" }],
  },
  { id: "quote", name: "Quote Northgate Paints.pdf", size: "220 KB", changed: "28 Oct" },
];

// The folders of the sidebar: only folders, the way to the open one loaded.
const folders: NavTreeNode[] = [
  {
    key: "projects",
    label: "Projects",
    icon: "folder",
    href: "/files/projects",
    children: [
      {
        key: "website",
        label: "Website",
        icon: "folder",
        href: "/files/website",
        children: [
          { key: "texts", label: "Texts", icon: "folder", href: "/files/texts", branch: true },
          { key: "web-images", label: "Images", icon: "folder", href: "/files/web-images", branch: true },
        ],
      },
      { key: "trade-fair", label: "Trade fair 2027", icon: "folder", href: "/files/trade-fair", branch: true },
    ],
  },
  { key: "archive", label: "Archive", icon: "archive", href: "/files/archive", branch: true },
  // a level of 2 400 folders: the first 50 are loaded, "Load more" brings the next
  { key: "customers", label: "Customers", icon: "folder", href: "/files/customers", branch: true, more: 2350 },
];

export default function FilesTree() {
  return (
    <Workspace
      sidebar={
        <Nav
          primary={{ label: "Upload", icon: "upload" }}
          title="Files"
          icon="folder"
          groups={[
            {
              items: [
                { label: "Recent", icon: "clock", href: "/files/recent" },
                { label: "Favourites", icon: "star", href: "/files/favourites" },
              ],
            },
            {
              label: "Folder",
              tree: navTree({
                label: "Folder",
                items: folders,
                current: "website",
                // the app fetches the children and puts them into `items`; a rejection marks the folder failed
                load: async () => {},
                loadMore: async () => {},
              }),
            },
          ]}
        />
      }
      // The tree already links to Projekte; the path names it without a second link.
      head={<Bar start={<Path label="Location" items={[{ label: "Projects" }, { label: "Website" }]} />} />}
      primary={{ label: "Upload", icon: "upload" }}
    >
      <Pane label="Website" status={<StatusRow lead="4 items" facts={[{ value: "3.4 MB" }]} />}>
        <Table
          label="Contents of Website"
          columns={[
            { title: "Name", cell: (entry: Entry) => entry.name, width: { min: 220, default: 420 } },
            { title: "Changed", cell: (entry: Entry) => entry.changed, width: { min: 100, default: 140 }, drop: true },
            { title: "Size", cell: (entry: Entry) => entry.size ?? "–", align: "end", width: { min: 80, default: 110 } },
          ]}
          rows={content}
          rowKey={(entry) => entry.id}
          // the open file: its row is tinted, and the way to it starts open
          current="home"
          open={(entry) => ({ href: `/files/${entry.id}` })}
          phone={(entry) => ({ lines: [entry.name, entry.size ?? "Folder"], time: entry.changed })}
          tree={{
            children: (entry) => entry.children,
            branch: (entry) => entry.children !== undefined || entry.folder === true,
            load: async () => {},
          }}
        />
      </Pane>
    </Workspace>
  );
}
