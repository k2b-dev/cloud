import type { MenuChoiceItem, MenuEntry, MenuItem, MenuSection } from "./menu";

// A choice's options choose through their section's `onChoose`: the menu drops a deed, an address, a tick, a submenu
// or a panel of an option without a word, so the types refuse them, also on entries made elsewhere and handed over
// (where `Omit` alone lets a wider object through). A choice always says what is chosen and what choosing does.

const choose = (_value: string) => {};

// a choice with options, and a section of deeds, as they are meant
export const fine: readonly MenuEntry[] = [
  { title: "Antwortart", choice: "reply", onChoose: choose, items: [{ label: "Antworten", value: "reply", icon: "arrow-back-up" }] },
  { title: "", choice: "", onChoose: choose, items: [{ label: "Heute" }, { label: "Morgen", disabled: true, description: "Voll." }] },
  {
    title: "Ablage",
    items: [
      { label: "Verschieben", onClick: () => {} },
      { label: "Öffnen", href: "/a" },
    ],
  },
];

// an option with an address, a navigation, a deed, a tick or a submenu
// @ts-expect-error an option has no address: choosing it calls onChoose
export const optionLink: MenuSection = {
  title: "Ansicht",
  choice: "a",
  onChoose: choose,
  items: [{ label: "A", href: "/a" }],
};
// @ts-expect-error an option opens no page in place
export const optionNavigate: MenuSection = {
  title: "Ansicht",
  choice: "a",
  onChoose: choose,
  items: [{ label: "A", onNavigate: () => {} }],
};
// @ts-expect-error an option has no deed of its own
export const optionDeed: MenuSection = {
  title: "Ansicht",
  choice: "a",
  onChoose: choose,
  items: [{ label: "A", onClick: () => {} }],
};
// @ts-expect-error an option's tick is the choice's
export const optionTick: MenuSection = {
  title: "Ansicht",
  choice: "a",
  onChoose: choose,
  items: [{ label: "A", checked: true }],
};
// @ts-expect-error an option opens no submenu
export const optionSubmenu: MenuSection = {
  title: "Ansicht",
  choice: "a",
  onChoose: choose,
  items: [{ label: "A", items: [] }],
};

// an entry made elsewhere as a MenuItem with an address is no option, also when it is handed over as a whole
const made: MenuItem = { label: "A", href: "/a" };
// @ts-expect-error a MenuItem may carry an address; an option may not
export const handedOver: MenuSection = {
  title: "Ansicht",
  choice: "a",
  onChoose: choose,
  items: [made],
};
const wide = { label: "A", onNavigate: () => {} };
// @ts-expect-error an object with a navigation is no option, whatever else it carries
export const wideOption: MenuChoiceItem = wide;

// a choice says what is chosen and what choosing does
// @ts-expect-error a choice without onChoose would drop the choice
export const noOnChoose: MenuSection = { title: "Ansicht", choice: "a", items: [{ label: "A" }] };
// @ts-expect-error onChoose belongs to a choice: a section of deeds has none
export const onChooseWithoutChoice: MenuSection = { title: "Ablage", onChoose: choose, items: [{ label: "A" }] };
