import { Menu, Nav, NavQuota, navTree } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Nav, {
  lead: "The sidebar of an app: its name, its places in groups, and the action people start with.",
  start: { folders: "entries", primary: true, search: false, switcher: false, hint: false, quota: false, foot: true },
  options: [
    { name: "folders", values: { entries: "Entries", fold: "Under one entry", tree: "Tree" } },
    { name: "primary", label: "Main action" },
    "search",
    "switcher",
    { name: "hint", label: "Explanation" },
    "quota",
    { name: "foot", label: "Entry at the foot" },
  ],
  variants: {
    Groups: {},
    "Folding entry": { folders: "fold", hint: true },
    Tree: { folders: "tree" },
    Search: { search: true },
    "Switcher and quota": { switcher: true, quota: true },
  },
  place: "pane",
  height: 420,
  example: (p) => {
    const [place, setPlace] = createSignal("Inbox");
    const [box, setBox] = createSignal("Office");
    const [words, setWords] = createSignal("");
    const entry = (label: string, icon: string, count?: number) => ({
      label,
      icon,
      count,
      current: place() === label,
      href: `#${label}`,
      onNavigate: () => void setPlace(label),
    });
    const write = { label: "New message", icon: "pencil-plus", onClick: () => {} };
    return (
      <div style={{ width: "248px", margin: "0 auto" }}>
        <Nav
          title="Mail"
          icon="mail"
          primary={p.primary ? write : undefined}
          search={p.search ? { label: "Search mail", value: words(), onInput: setWords } : undefined}
          switcher={
            p.switcher && (
              <Menu
                switches
                icon="mailbox"
                items={[
                  {
                    title: "Mailbox",
                    choice: box(),
                    onChoose: setBox,
                    items: [
                      { label: "Office", value: "Office" },
                      { label: "Mira Solberg", value: "Mira Solberg" },
                    ],
                  },
                ]}
              >
                {box()}
              </Menu>
            )
          }
          groups={[
            { items: [entry("Inbox", "inbox", 3), entry("Drafts", "file"), entry("Sent", "send")] },
            ...(p.folders === "entries"
              ? [
                  {
                    label: "Folders",
                    action: { label: "New folder", icon: "plus", onClick: () => {} },
                    items: [entry("Customers", "folder", 1), entry("Archive", "archive")],
                  },
                ]
              : []),
            ...(p.folders === "fold"
              ? [
                  {
                    items: [
                      {
                        label: "More",
                        hint: p.hint ? "Folders you rarely open" : undefined,
                        open: true,
                        items: [entry("Customers", "folder", 1), entry("Archive", "archive")],
                      },
                    ],
                  },
                ]
              : []),
            ...(p.folders === "tree"
              ? [
                  {
                    label: "Folders",
                    tree: navTree({
                      label: "Folders",
                      current: place(),
                      items: [
                        {
                          key: "Customers",
                          ...entry("Customers", "folder"),
                          children: [
                            { key: "Galleries", ...entry("Galleries", "folder") },
                            { key: "Hotels", ...entry("Hotels", "folder") },
                          ],
                        },
                        { key: "Archive", ...entry("Archive", "archive") },
                      ],
                    }),
                  },
                ]
              : []),
          ]}
          quota={p.quota && <NavQuota label="Storage" value={38} of={100} text="38 of 100 GB" />}
          foot={p.foot ? [entry("Settings", "settings")] : undefined}
        />
      </div>
    );
  },
});
