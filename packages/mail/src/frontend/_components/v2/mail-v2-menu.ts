import type { DropdownAction, DropdownChoice, DropdownItem, DropdownSection } from "@k2b/ui";
import type { MenuEntry, MenuGroupSection, MenuItem, MenuSection } from "@k2b/ui/v2";

const iconName = (icon: string | undefined) => icon?.replace(/^ti\s+ti-/, "").replace(/\s.*$/, "") || undefined;

const toMenuItem = (item: DropdownAction | DropdownChoice): MenuItem => {
  const href = "href" in item ? item.href : undefined;
  return {
    label: item.label,
    ...(iconName(item.icon) ? { icon: iconName(item.icon) } : {}),
    ...(href ? { href } : {}),
    ...("action" in item && item.action ? { onClick: item.action } : {}),
    ...(item.variant === "danger" ? { danger: true } : {}),
    ...(item.disabled ? { disabled: true } : {}),
    ...("checked" in item ? { checked: typeof item.checked === "function" ? item.checked() : item.checked } : {}),
  };
};

const isSection = (item: DropdownItem): item is DropdownSection => "items" in item && !("label" in item);

/**
 * Mail's menus as the v2 `Menu` takes them: the same entries the v1 menus build (one builder per menu, so the two
 * cannot drift apart), with each section after a line. A section's label has no place in a v2 menu and is left out.
 */
export const mailV2MenuEntries = (items: readonly DropdownItem[]): MenuEntry[] =>
  items.flatMap((item): MenuEntry[] => (isSection(item) ? ["separator", ...item.items.map(toMenuItem), "separator"] : [toMenuItem(item)]));

/**
 * A menu of several named parts as a v2 `Menu` with its sections side by side (`Menu columns`): each labelled section
 * keeps its heading and gets the sign `icons` names for that heading; a row of choices (`layout: "row"`) becomes one
 * choice; a section without a label stands between lines; an empty section is left out.
 */
export const mailV2SectionEntries = (items: readonly DropdownItem[], icons: Readonly<Record<string, string>>): MenuEntry[] =>
  items.flatMap((item): MenuEntry[] => {
    if (!isSection(item)) return [toMenuItem(item)];
    if (item.items.length === 0) return [];
    const title = item.sectionLabel;
    if (!title) return ["separator", ...item.items.map(toMenuItem), "separator"];
    const icon = icons[title];
    if (item.layout === "row") {
      const chosen = item.items.find(
        (entry) => "checked" in entry && (typeof entry.checked === "function" ? entry.checked() : entry.checked),
      );
      const section: MenuSection = {
        title,
        ...(icon ? { icon } : {}),
        items: item.items.map((entry) => ({
          label: entry.label,
          value: entry.label,
          ...(iconName(entry.icon) ? { icon: iconName(entry.icon) } : {}),
        })),
        choice: chosen?.label ?? "",
        onChoose: (value) => {
          const entry = item.items.find((each) => each.label === value);
          if (entry && "action" in entry) entry.action?.();
        },
      };
      return [section];
    }
    return [{ title, ...(icon ? { icon } : {}), items: item.items.map(toMenuItem) }];
  });

/**
 * The rare parts of a long menu as one entry each that opens them beside it (a submenu), after the others and each in a
 * part of its own without a heading: a menu in columns lays them as one short row along its foot, the phone's sheet as
 * entries that open a level of their own. Every deed stays; only the frequent parts stand open.
 */
export const mailV2RareAsSubmenus = (entries: readonly MenuEntry[], rare: readonly string[]): MenuEntry[] => {
  const isRare = (entry: MenuEntry): entry is MenuGroupSection =>
    entry !== "separator" && "title" in entry && entry.choice === undefined && rare.includes(entry.title);
  const opens = (section: MenuGroupSection): MenuSection => ({
    title: "",
    items: [{ label: section.title, ...(section.icon ? { icon: section.icon } : {}), items: section.items }],
  });
  const danger = (entry: MenuEntry) => entry !== "separator" && "label" in entry && entry.danger;
  const regular = entries.filter((entry) => !isRare(entry) && !danger(entry));
  return [...regular, ...entries.filter(isRare).map(opens), ...entries.filter(danger)];
};
