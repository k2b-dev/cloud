import { Button, Chip, Inline, List, Menu, type MenuEntry, Row, TileButton } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";
import { showcase } from "../showcase";

const files = [
  { name: "Floor plan.pdf", icon: "file-type-pdf", changed: "Today" },
  { name: "Budget.xlsx", icon: "file-spreadsheet", changed: "18 Dec" },
];
const folders = ["Offers", "Photos"];
const tags = [
  { name: "Urgent", color: "#dc2626" },
  { name: "Workshop", color: "#0e7490" },
  { name: "Garden", color: "#047857" },
];

export default showcase(Menu.Context, {
  lead: "Opens the same actions on a right-click, or by pressing and holding on a touch screen.",
  start: { on: "rows", title: "", disabled: false },
  options: [
    { name: "on", label: "Right-click on", values: { rows: "Rows", tiles: "Folder tiles", tags: "Tags" } },
    { name: "title", label: "Title on the phone" },
    "disabled",
  ],
  variants: {
    Rows: {},
    "Folder tiles": { on: "tiles", title: "Folder" },
    Tags: { on: "tags" },
  },
  place: "field",
  height: 300,
  example: (p) => {
    const [starred, setStarred] = createSignal<readonly string[]>([]);
    const actions = (name: string): MenuEntry[] => [
      { label: "Rename", icon: "pencil", onClick: () => {} },
      { label: "Duplicate", icon: "copy", onClick: () => {} },
      {
        label: "Favourite",
        icon: "star",
        checked: starred().includes(name),
        onClick: () => setStarred(starred().includes(name) ? starred().filter((item) => item !== name) : [...starred(), name]),
      },
      { label: "Delete", icon: "trash", danger: true, onClick: () => {} },
    ];
    return p.on === "rows" ? (
      <List label="Files">
        <For each={files}>
          {(file) => (
            <Menu.Context items={actions(file.name)} title={p.title || undefined} label={file.name} disabled={p.disabled}>
              <Row
                icon={file.icon}
                lines={[file.name, file.changed]}
                end={<Menu label={`Actions for ${file.name}`} items={actions(file.name)} />}
              />
            </Menu.Context>
          )}
        </For>
      </List>
    ) : p.on === "tiles" ? (
      <Inline wrap>
        <For each={folders}>
          {(folder) => (
            <Menu.Context items={actions(folder)} title={p.title || undefined} label={folder} disabled={p.disabled}>
              <TileButton icon="folder" label={folder} href={`/files/${folder}`} />
            </Menu.Context>
          )}
        </For>
      </Inline>
    ) : (
      <Inline wrap>
        <For each={tags}>
          {(tag) => (
            <Menu.Context items={actions(tag.name)} title={p.title || undefined} label={tag.name} disabled={p.disabled}>
              <Chip tag color={tag.color} onClick={() => {}}>
                {tag.name}
              </Chip>
            </Menu.Context>
          )}
        </For>
        <Button icon="plus" label="Add a tag" variant="ghost" />
      </Inline>
    );
  },
});
