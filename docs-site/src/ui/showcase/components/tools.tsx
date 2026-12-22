import { Bar, Button, List, Menu, Row, Table, Text, Tiles, Tools } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";
import { showcase } from "../showcase";

const projects = [
  { name: "Harbour office", icon: "building", color: "#0e7490", meta: "12 tasks", changed: "Today" },
  { name: "School kitchen", icon: "tools-kitchen-2", color: "#c2410c", meta: "8 tasks", changed: "Yesterday" },
  { name: "Museum shop", icon: "building-store", color: "#7c3aed", meta: "3 tasks", changed: "18 Dec" },
];

export default showcase(Tools, {
  lead: "Keeps a few small buttons together, for example to switch the view.",
  start: { place: "views", view: "list", menu: true },
  options: [
    { name: "place", label: "Used for", values: { views: "Choice of views", actions: "Actions in a table" } },
    { name: "view", values: { list: "List", tiles: "Tiles" } },
    { name: "menu", label: "Menu in the table" },
  ],
  variants: {
    "List view": {},
    "Tile view": { view: "tiles" },
    "In a table": { place: "actions" },
  },
  place: "pane",
  height: 260,
  example: (p) => {
    const [view, setView] = createSignal(p.view);
    return p.place === "views" ? (
      <>
        <Bar
          start={<Text weight="strong">Projects</Text>}
          end={
            <Tools label="View">
              <Button icon="list" label="List" variant="ghost" pressed={view() === "list"} onClick={() => setView("list")} />
              <Button icon="layout-grid" label="Tiles" variant="ghost" pressed={view() === "tiles"} onClick={() => setView("tiles")} />
            </Tools>
          }
        />
        {view() === "list" ? (
          <List label="Projects">
            <For each={projects}>
              {(project) => <Row mark={{ icon: project.icon, color: project.color }} lines={[project.name]} time={project.meta} />}
            </For>
          </List>
        ) : (
          <Tiles
            label="Projects"
            variant="card"
            items={projects.map((project) => ({ icon: project.icon, color: project.color, title: project.name, meta: project.meta }))}
          />
        )}
      </>
    ) : (
      <Table
        label="Projects"
        rows={projects}
        rowKey={(project) => project.name}
        columns={[
          { title: "Project", rest: true, cell: (project) => project.name },
          { title: "Changed", cell: (project) => project.changed },
          {
            title: "",
            align: "end",
            width: { fixed: 96 },
            cell: (project) => (
              <Tools>
                <Button icon="share" label={`Share ${project.name}`} variant="ghost" onClick={() => {}} />
                {p.menu && (
                  <Menu
                    label={`Actions for ${project.name}`}
                    items={[
                      { label: "Rename", icon: "pencil", onClick: () => {} },
                      { label: "Delete", icon: "trash", danger: true, onClick: () => {} },
                    ]}
                  />
                )}
              </Tools>
            ),
          },
        ]}
      />
    );
  },
});
