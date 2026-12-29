import { List, Row, SelectionBar } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";
import { showcase } from "../showcase";

const files = [
  { name: "Floor plan.pdf", icon: "file-type-pdf", changed: "Today" },
  { name: "Offer Meadowvale.docx", icon: "file-type-docx", changed: "Yesterday" },
  { name: "Budget 2027.xlsx", icon: "file-spreadsheet", changed: "18 Dec" },
  { name: "Site photos.zip", icon: "file-zip", changed: "17 Dec" },
  { name: "Minutes.txt", icon: "file-text", changed: "15 Dec" },
];
const names = files.map((file) => file.name);

export default showcase(SelectionBar, {
  lead: "Appears when rows are selected and offers what can be done with all of them. The main action keeps its words on the phone, and the bar stays in view while the list is longer than the window.",
  start: { count: 2, all: false, primary: false, more: true, disabled: false, reason: "Minutes.txt is locked", busy: false, failed: false },
  options: [
    { name: "count", label: "Selected", min: 0, max: 5 },
    { name: "all", label: "Offer the whole list" },
    { name: "primary", label: "Main action" },
    { name: "more", label: "Rare actions" },
    { name: "disabled", label: "Move not possible" },
    "reason",
    "busy",
    { name: "failed", label: "Failure" },
  ],
  variants: {
    "Two selected": {},
    "Main action": { primary: true },
    "Whole list": { count: 5, all: true },
    "Not possible, with a reason": { disabled: true },
    Busy: { busy: true },
    Failed: { failed: true },
    "Nothing selected": { count: 0 },
  },
  place: "pane",
  height: 340,
  example: (p, retry) => {
    const [selected, setSelected] = createSignal<readonly string[]>(names.slice(0, p.count));
    const [everything, setEverything] = createSignal(false);
    const choose = (name: string, on: boolean) => {
      setEverything(false);
      setSelected(on ? [...selected(), name] : selected().filter((item) => item !== name));
    };
    const clear = () => {
      setEverything(false);
      setSelected([]);
    };
    const whole = () =>
      selected().length === files.length ? { total: 312, selected: everything(), onSelect: () => setEverything(true) } : undefined;
    return (
      <>
        <List label="Files">
          <For each={files}>
            {(file) => (
              <Row
                icon={file.icon}
                lines={[file.name]}
                time={file.changed}
                select={{
                  selected: selected().includes(file.name),
                  active: selected().length > 0,
                  onChange: (on) => choose(file.name, on),
                }}
              />
            )}
          </For>
        </List>
        <SelectionBar
          count={selected().length}
          onClear={clear}
          all={p.all ? whole() : undefined}
          actions={[
            {
              label: "Move",
              icon: "folder",
              primary: p.primary || undefined,
              disabled: p.disabled || undefined,
              reason: p.disabled ? p.reason : undefined,
              busy: p.busy || undefined,
              onClick: () => {},
            },
            { label: "Download", icon: "download", onClick: () => {} },
          ]}
          more={p.more ? [{ label: "Delete", icon: "trash", danger: true, onClick: clear }] : undefined}
          failure={p.failed ? { title: "Files not moved", reason: "The folder is read-only.", onRetry: retry } : undefined}
        />
      </>
    );
  },
});
