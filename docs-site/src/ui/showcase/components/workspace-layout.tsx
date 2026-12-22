import { List, Nav, navRail, Pane, Row, Workspace, WorkspaceLayout } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const folders = [
  { name: "Contracts", icon: "folder", files: ["Rental agreement.pdf", "Cleaning service.pdf", "Insurance 2026.pdf"] },
  { name: "Photos", icon: "photo", files: ["Front door.jpg", "Roof repair.jpg"] },
  { name: "Plans", icon: "vector", files: ["Ground floor.dxf", "First floor.dxf", "Garden.dxf"] },
];

export default showcase(WorkspaceLayout, {
  lead: "Tells every workspace of a page how the person left the sidebar.",
  start: { sidebarCollapsed: false },
  options: [{ name: "sidebarCollapsed", label: "Saved as a rail" }],
  variants: {
    "Saved open": {},
    "Saved as a rail": { sidebarCollapsed: true },
  },
  place: "screen",
  height: 320,
  example: (p) => {
    const saved = { sidebarCollapsed: p.sidebarCollapsed };
    const [folder, setFolder] = createSignal(folders[0]!);
    return (
      <WorkspaceLayout sidebarCollapsed={saved.sidebarCollapsed}>
        <Workspace
          collapsible={navRail}
          sidebar={
            <Nav
              title="Files"
              icon="folders"
              groups={[
                {
                  items: folders.map((item) => ({
                    label: item.name,
                    icon: item.icon,
                    count: item.files.length,
                    current: item === folder(),
                    href: `#${item.name}`,
                    onNavigate: () => void setFolder(item),
                  })),
                },
              ]}
            />
          }
        >
          <Pane label={folder().name}>
            <List label={folder().name}>
              {folder().files.map((file) => (
                <Row icon="file" lines={[file]} href={`#${file}`} />
              ))}
            </List>
          </Pane>
        </Workspace>
      </WorkspaceLayout>
    );
  },
});
