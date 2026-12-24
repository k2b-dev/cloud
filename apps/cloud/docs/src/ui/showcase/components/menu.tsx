import { Menu } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Menu, {
  lead: "Opens a list of actions or choices from a button.",
  start: { open: true, text: "View", icon: "adjustments-horizontal", entries: "choice", remove: false, disabled: false },
  options: [
    "text",
    "icon",
    { name: "entries", values: { actions: "Actions", choice: "Choice", checks: "Ticks", nested: "Submenu" } },
    { name: "remove", label: "Deleting entry" },
    "disabled",
  ],
  variants: {
    Choice: {},
    Ticks: { text: "Filter", icon: "filter", entries: "checks" },
    Actions: { text: "Invoice", icon: "", entries: "actions", remove: true },
    "Icon only": { text: "", icon: "", entries: "actions", remove: true },
    Submenu: { text: "New", icon: "plus", entries: "nested" },
    Disabled: { disabled: true, open: false },
  },
  opens: "Open",
  height: 340,
  example: (p) => {
    const [sort, setSort] = createSignal("due");
    const [mine, setMine] = createSignal(true);
    const [late, setLate] = createSignal(false);
    const act = () => {};
    return (
      <Menu
        label={p.text ? undefined : "More actions"}
        icon={p.icon}
        disabled={p.disabled}
        items={[
          ...(p.entries === "choice"
            ? [
                {
                  title: "Sort by",
                  choice: sort(),
                  onChoose: setSort,
                  items: [
                    { label: "Due date", value: "due" },
                    { label: "Customer", value: "customer" },
                    { label: "Amount", value: "amount" },
                  ],
                },
              ]
            : []),
          ...(p.entries === "checks"
            ? [
                { label: "Only mine", checked: mine(), onClick: () => setMine(!mine()) },
                { label: "Only overdue", checked: late(), onClick: () => setLate(!late()) },
              ]
            : []),
          ...(p.entries === "nested"
            ? [
                { label: "Blank invoice", icon: "file", onClick: act },
                {
                  label: "From template",
                  icon: "template",
                  items: [
                    { label: "Maintenance", onClick: act },
                    { label: "Repair", onClick: act },
                  ],
                },
              ]
            : []),
          ...(p.entries === "actions"
            ? [
                { label: "Download PDF", icon: "download", onClick: act },
                { label: "Duplicate", icon: "copy", onClick: act },
                { label: "Send reminder", icon: "bell", onClick: act },
              ]
            : []),
          ...(p.remove ? [{ label: "Delete", icon: "trash", danger: true, onClick: act }] : []),
        ]}
      >
        {p.text}
      </Menu>
    );
  },
});
