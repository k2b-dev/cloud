import { Kbd, Menu, menuKeys, Text } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(Kbd, {
  lead: "Shows a keyboard shortcut in the reader's own keys: ⌘ on a Mac, Ctrl elsewhere.",
  start: { open: true, keys: "mod+k", platform: "", place: "menu" },
  options: [
    { name: "keys", values: { "mod+k": "mod+k", "mod+shift+p": "mod+shift+p", escape: "escape", enter: "enter", "?": "?" } },
    { name: "platform", values: { "": "Reader's own", apple: "Mac", other: "Windows, Linux" } },
    { name: "place", label: "Stands in", values: { menu: "A menu", sentence: "A sentence", alone: "Alone" } },
  ],
  variants: {
    "In a menu": {},
    "In a sentence": { open: false, place: "sentence" },
    "Three keys": { open: false, place: "alone", keys: "mod+shift+p" },
    "One key": { open: false, place: "alone", keys: "escape" },
    Mac: { open: false, place: "alone", platform: "apple", keys: "mod+shift+p" },
  },
  opens: "Open menu",
  height: 260,
  example: (p) =>
    p.place === "sentence" ? (
      <Text>Press {p.platform ? <Kbd keys={p.keys} platform={p.platform} /> : <Kbd keys={p.keys} />} to search all projects.</Text>
    ) : p.place === "alone" ? (
      p.platform ? (
        <Kbd keys={p.keys} platform={p.platform} />
      ) : (
        <Kbd keys={p.keys} />
      )
    ) : (
      <Menu
        items={[
          { label: "Search", icon: "search", keys: p.platform ? menuKeys(p.keys, p.platform) : menuKeys(p.keys), onClick: () => {} },
          { label: "Duplicate", icon: "copy", keys: p.platform ? menuKeys("mod+d", p.platform) : menuKeys("mod+d"), onClick: () => {} },
          { label: "Print", icon: "printer", keys: p.platform ? menuKeys("mod+p", p.platform) : menuKeys("mod+p"), onClick: () => {} },
        ]}
      >
        Project
      </Menu>
    ),
});
