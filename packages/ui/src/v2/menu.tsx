import {
  type Accessor,
  createContext,
  createEffect,
  createMemo,
  createSignal,
  DEV,
  For,
  type JSX,
  mergeProps,
  onCleanup,
  onMount,
  children as resolveChildren,
  Show,
  untrack,
  useContext,
} from "solid-js";
import { watchMenuGroups } from "../internal/menu-groups";
import { submenus } from "./bar-fold";
import { BarFold } from "./bar-fold-context";
import { type MenuLevelParts, useMenuLevels } from "./behavior/menu";
import { safeColor } from "./colors";
import type { MenuKeys } from "./kbd";
import { custom, Icon } from "./marks";
import { noMemo } from "./no-memo";
import { useOverlayMessages } from "./overlay-messages";
import { PageLayer } from "./page-layer";
import { type DataColor, isDataColor } from "./palette";
import { usePhone } from "./phone";
import { safeProps } from "./safe-props";
import { tipText } from "./tips";
import { useToast } from "./toast";
import type { OnNavigate, Status } from "./types";

/**
 * One entry of a menu, as data. `onClick` runs it; a Promise keeps the menu open and the entry busy until it settles.
 * `href` makes it a link. `checked` makes it an entry that toggles (the tick stands at its end, like in a selection).
 * `items` opens a submenu to the side, `panel` a panel such as a calendar. `danger` is red and stands after a line.
 */
export type MenuItem = {
  /** The words of the entry. */
  label: string;
  /** A Tabler icon name without the `ti-` prefix. */
  icon?: string;
  /** A quiet decorative Tabler icon after the words and metadata. */
  endIcon?: string;
  /** Extra words for assistive technology when `endIcon` carries meaning; appended to the entry's name. */
  iconLabel?: string;
  /**
   * The data colour of the thing the entry stands for, such as an area or a calendar: a dot before its words where
   * the entry has no icon, else its icon in that colour (a hex colour kept at 3:1 on the menu, light and dark). It goes
   * through the colour guard (a value that is no colour leaves a neutral dot and a neutral icon) and is decoration: the
   * entry's name stays its words.
   */
  color?: string;
  /**
   * The state of the thing the entry stands for, as a dot before its words where the entry has no icon, such as the
   * version that runs (`ok`), one that waits (`warn`) or an earlier one (`neutral`). It is decoration: the words (often
   * `aside`) say the same. It takes the place of `color` on the dot, and the entry's words stand a little stronger.
   */
  status?: Status | "neutral";
  /**
   * Quiet words right after `label` on its line, such as when a version ran ("aktiv seit 24.11."): smaller and muted,
   * after a "·", and part of the entry's name; in the colour of its `status` where that warns or fails.
   */
  aside?: string;
  /**
   * A palette colour for the entry's words and symbol, for the one entry that stands apart from the deeds around it,
   * such as starting something with the assistant. The words keep 4.5:1 on the menu and on a marked entry, light and
   * dark. It takes the place of `color` on the symbol; `danger` and `disabled` take its place.
   */
  accent?: DataColor;
  /** The deed; a returned Promise keeps the menu open and the entry busy until it settles. */
  onClick?: () => unknown;
  /** The page the entry opens, as a link. */
  href?: string;
  /** With `href`: opens the page in place on a plain click or Enter, as a tab or a row does (see `OnNavigate`). */
  onNavigate?: OnNavigate;
  /** Red, for a deed that destroys; the menu puts a line before the first one. */
  danger?: boolean;
  /** The entry cannot be chosen now: dimmed, and focus passes over it. */
  disabled?: boolean;
  /** A quiet note at the end, such as a count; the keys that do the same go in `keys`. */
  meta?: string;
  /**
   * The keys that do the same, at the end: `menuKeys("mod+d")` draws them as keycaps, ⌘ D on a Mac and Strg + D
   * elsewhere, and brings the keycaps' code along, so a menu without shortcuts loads none of it; words such as "F2" or
   * "Entf" stand as a quiet hint. A touch screen without a pointer that hovers has no keyboard to speak of, so neither
   * is drawn there.
   */
  keys?: MenuKeys | string;
  /**
   * The key that runs the entry while the thing the menu belongs to has the focus (a `Table` row's link, or the row),
   * as `KeyboardEvent.key` names it, such as "F2" or "Delete"; name it in `keys` too ("Entf"). Only a named key without
   * Ctrl, Alt, Cmd or Shift, never one that moves or opens (arrows, Home, End, Page Up and Down, Enter, Tab, Escape) nor
   * a letter, which stays the page's (such as "U"). It runs `onClick` once per press, not again for the same row while
   * a Promise it returned runs, and a failure says so in a toast. A Promise that never settles keeps the key waiting on
   * that row; a deed that may hang gives itself a timeout.
   */
  key?: string;
  /**
   * One quiet sentence under the words that says what the entry means, such as what a level of access allows
   * ("Sieht den Inhalt."), or why a disabled entry cannot be chosen now. The entry grows to two lines.
   */
  description?: string;
  /**
   * The value set now through this entry's submenu or panel, such as the time a reminder is due: it stands at the end
   * in the app's colour, as a filter shows a bound that is set, and is part of the entry's name. It takes the place
   * of `meta`, which does not show beside it.
   */
  current?: string;
  /** An entry that toggles: `onClick` flips it. */
  checked?: boolean;
  /** The entry leads to the page that is open (`aria-current`): it keeps its link and carries the app's tint. */
  page?: boolean;
  /** A submenu, opened to the side by default. */
  items?: readonly MenuEntry[];
  /** Open below the parent menu. In short windows the pair moves up and both levels can scroll. */
  submenuBelow?: boolean;
  /**
   * In place of `items`: a panel, such as a `DatePicker`, opened as the next step: it takes the place of the menu the
   * entry stands in (on the phone a sheet of its own) under a head that leads back, and Escape leads back too. Made with
   * `menuPanel((close) => …)`, which brings the panel's code along, so a menu without a panel loads none of it. Its keys
   * stay its own (the arrows walk a calendar, not the menu); `close` closes the menu once the panel has picked.
   */
  panel?: MenuPanel;
  /** In a section with `choice`: what choosing this entry gives; its `label` by default. */
  value?: string;
};

/**
 * An option of a choice (`MenuChoiceSection`): its words, its look and its `value`. Choosing it calls the section's
 * `onChoose`, so it has no deed, address, tick, submenu or panel of its own: the menu would drop them without a word,
 * and the types refuse them, also on entries made elsewhere and handed over.
 */
export type MenuChoiceItem = Omit<MenuItem, "onClick" | "href" | "onNavigate" | "checked" | "page" | "items" | "panel"> & {
  onClick?: never;
  href?: never;
  onNavigate?: never;
  checked?: never;
  page?: never;
  items?: never;
  submenuBelow?: never;
  panel?: never;
};

/** What a section of entries and a choice share. */
type SectionHead = {
  /**
   * The quiet heading over the entries, such as "Sortieren nach". "" leaves it out, for a choice whose entries say
   * enough by themselves (offered times, with the one set now ticked).
   */
  title: string;
  /**
   * A Tabler icon name without the `ti-` prefix: a small tile in the app's colour before the heading, which names the
   * section at a glance in a menu of columns (`Menu columns`).
   */
  icon?: string;
};

/** Entries under a heading, such as "Ablage": each entry does its own deed. */
export type MenuGroupSection = SectionHead & {
  /** The entries under the heading. */
  items: readonly MenuItem[];
  choice?: undefined;
  onChoose?: never;
};

/**
 * A section that is one choice, such as "Antwortart": its entries are options, the one whose `value` (or `label`) is
 * `choice` carries the tick, and choosing one closes the menu and calls `onChoose` with its value; choosing the ticked
 * one only closes it.
 */
export type MenuChoiceSection = SectionHead & {
  /** The options. */
  items: readonly MenuChoiceItem[];
  /** The value of the chosen option, which carries the tick; "" when none is chosen yet. */
  choice: string;
  /** Called with the value of the option chosen; choosing closes the menu. */
  onChoose: (value: string) => void;
};

/** Entries under a heading, or one choice. The menu leaves air between a section and what stands around it. */
export type MenuSection = MenuGroupSection | MenuChoiceSection;

/** An entry, a section of entries under a heading, or the air between groups of entries. */
export type MenuEntry = MenuItem | MenuSection | "separator";

const isSection = (entry: MenuEntry): entry is MenuSection => entry !== "separator" && "title" in entry;

/** Keys a table or a list moves or opens with: an entry's `key` never takes them. */
const movingKeys = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Enter",
  "Tab",
  "Escape",
]);

/** The entry whose `key` was pressed (see `MenuItem key`), or none. */
const entryForKey = (event: KeyboardEvent, entries: readonly MenuEntry[]) => {
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  if (event.key.length === 1 || movingKeys.has(event.key)) return;
  return entries
    .flatMap((each): readonly MenuItem[] => (each === "separator" ? [] : isSection(each) ? each.items : [each]))
    .find((each) => each.key === event.key && !each.disabled && each.onClick);
};

type Variant = "primary" | "secondary" | "ghost" | "text" | "ai";

/** How a menu's or popover's button looks: the same props as `Button`. */
export type TriggerProps = {
  /** `ghost` by default for a symbol alone, framed (`secondary`) with words. */
  variant?: Variant;
  /** A Tabler icon name; a button without words shows `dots`. */
  icon?: string;
  /** The button cannot open now: dimmed, and pressed no time. */
  disabled?: boolean;
  /**
   * The head's twin of `Workspace`'s `primary` (a main action that opens a menu, such as "Neu"): on the phone the
   * floating button stands for it, so the head lets it go there. As `Button floats`.
   */
  floats?: boolean;
  /** A deed for a wide screen only: on the phone it is not there (the app keeps it elsewhere, such as in its foot). As `Button wideOnly`. */
  wideOnly?: boolean;
  /** A `ghost` or `text` button with words that starts a value: its words stand on the text edge. As `Button flush`. */
  flush?: boolean;
} & (
  | {
      /** The words on the button; a chevron follows them. They are its name (a `Menu` can put a `name` before them). */
      children: JSX.Element;
      /** Not used while the button has words: its words are its name. */
      label?: string;
    }
  | {
      children?: undefined;
      /** The name of the button without words; it shows as its tip. Defaults to "More actions". */
      label?: string;
    }
);

export type MenuProps = TriggerProps & {
  /**
   * Without words: the small mark that a filter has while it narrows something, for a menu whose choice differs from the
   * usual one. It is decoration: the `label` or an entry of the menu says the same in words.
   */
  marked?: boolean;
  /** Without words: what the tip says instead of the name, short where the name says more ("Actions" for "Actions for Invoices"). */
  tip?: string;
  /** The entries: items, sections under a heading, and `"separator"` between groups. */
  items: readonly MenuEntry[];
  /** The menu opens or closes, such as for a page that moves nothing under it while it is open. */
  onOpenChange?: (open: boolean) => void;
  /**
   * The page's own menu "…" in its head (the end of a head `Bar`, or a `RecordHead`'s `actions`), which a host repeats
   * in a bar of its own on the phone (Cloud's phone bar, as `V2WorkspaceNavigation` `menu`): where the host says so
   * (`data-k2-host-menu` on the v2 scope), the head lets it go under 48rem, where such a bar shows, so the head's start
   * keeps the room. Elsewhere it stays, and takes the head's folded buttons as any "…" does. Where it has left, it
   * still takes them, and the host's "…" opens this very menu (`hostedMenus`): one "…" holds all at every width, with
   * the same submenus, ticks, choices and panels. A button that folds there while it has the focus, or this "…" as it
   * leaves with the focus, hands it to the host's "…" (`data-k2-host-menu-button`).
   */
  hosted?: boolean;
  /**
   * Lays the menu's sections side by side in up to this many columns, as a wide menu of a record's deeds (order,
   * shipping and money, views): a line runs between rows of sections. On the phone the sections stand one under the
   * other. Use it for three or more sections of a few entries each.
   */
  columns?: number;
  /**
   * The menu leaves the focus where it is, such as a text style in an editor's toolbar: a press on its button or an
   * entry takes no focus, so the caret stays in the text and a phone's keyboard stays open. It opens beside its
   * button also on the phone, never as a sheet, and a press beside it reaches what it hits. Only the pointer's way
   * holds the focus: keys open and walk it as any menu's, also after the pointer opened it. It holds entries, choices
   * and submenus, which open by a press, on the phone under their entry; a panel takes the focus.
   */
  keepFocus?: boolean;
  /**
   * With words: what they name, said before them to assistive technology, so a button that shows a value has the
   * name "Textstil: Normal" while it shows "Normal" (its words stay in its name).
   */
  name?: string;
  /**
   * With words: every value the button can show, such as "Normal", "H1" … "H6" of a text style, so it keeps the width
   * of the longest and a new value moves nothing beside it. A menu whose words are the chosen option of one of its
   * `choice` sections does so by itself.
   */
  values?: readonly string[];
  /**
   * With words: the button switches between peers in place, such as the base or the workspace a sidebar shows, and
   * its words are the current one. It ends in the up and down sign (⇕) instead of the chevron, which opens deeds.
   */
  switches?: boolean;
};

/**
 * Internal to @k2b/ui: the button is a shortcut for the pointer only, from the first markup on: no Tab stop, hidden
 * from assistive technology, such as the "…" on a place of a tree or a tile of a grid that is one Tab stop. Only
 * together with `Menu.Context` on the thing (a right-click and a long press, also with VoiceOver on a phone), an own
 * Shift+F10 binding named in the thing's `aria-keyshortcuts`, and the hint of the thing (`aria-description`). That is
 * why no app gets it: `PointerMenu` is used where those three stand.
 */
type MenuRootProps = MenuProps & {
  pointerOnly?: boolean;
  /** Made from an `Action` with `items`: it folds into a bar's "…" as a submenu with these entries (see `ActionMenu`). */
  folds?: boolean;
  /** Opens to this side of its button, at its top, as the entries of a fold beside the rail do. */
  side?: "left" | "right";
  /** The grouping of a list's order (`ListOrder`): on the phone it waits in the filter line's "Ansicht" (v2.css). */
  grouping?: boolean;
  /**
   * The floating main action of the phone (`Workspace primary` with `items`): its button, its entries its menu. Its
   * chevron says that it opens entries, as on its twin in the head.
   */
  fab?: boolean;
  /**
   * A hint under the pointer for a button with words, as `Button title`: an action in a head whose words give way to its
   * symbol on the phone (`ActionButton titled`). A button without words shows its name as the hint by itself.
   */
  title?: string;
};

/**
 * Lines between groups: before the first dangerous entry after others, and around a section; no line at the start,
 * the end or twice.
 */
export const menuEntries = (entries: readonly MenuEntry[]): MenuEntry[] => {
  const out: MenuEntry[] = [];
  const danger = (entry: MenuEntry) => entry !== "separator" && !isSection(entry) && !!entry.danger;
  for (const entry of entries) {
    const last = out.at(-1);
    const apart = last !== undefined && last !== "separator" && entry !== "separator";
    if (apart && (isSection(entry) || isSection(last) || (danger(entry) && !danger(last)))) out.push("separator");
    if (entry === "separator" && (last === undefined || last === "separator")) continue;
    out.push(entry);
  }
  if (out.at(-1) === "separator") out.pop();
  return out;
};

/** The inside of a menu's or popover's button, as `Button` draws it. */
export const TriggerFace = (props: {
  icon?: string;
  label: JSX.Element;
  iconOnly: boolean;
  chevron: boolean;
  /** The chevron is the up and down sign of a switcher (`Menu switches`). */
  switches?: boolean;
  /** Said before the words to assistive technology only, such as "Textstil" before "Normal". */
  prefix?: string;
  /**
   * The other words the button can show, laid unseen into the words' one place, so the button is as wide as the
   * longest from the first paint and a new value moves nothing beside it.
   */
  reserve?: readonly string[];
}) => (
  <>
    <Show when={props.icon}>{(name) => <Icon name={name()} />}</Show>
    <Show when={!props.iconOnly}>
      <span class="k2-btn-label" data-reserve={props.reserve ? "" : undefined}>
        {props.prefix && <span class="k2-hidden-text">{`${props.prefix}: `}</span>}
        {props.reserve ? <span>{props.label}</span> : props.label}
        {/* drawn by the stylesheet (`content: attr(…)`), so no text of the page holds them: a fold, a name or a test reading
            the button's words reads the shown value alone */}
        <For each={props.reserve}>{(words) => <span aria-hidden="true" data-value={words} />}</For>
      </span>
    </Show>
    <Show when={props.chevron}>
      <Icon name={props.switches ? "selector" : "chevron-down"} />
    </Show>
  </>
);

/** Where a popup lines up with its button: under its start, or under its end when the button sits on the right. */
export const alignTo = (element: HTMLElement | undefined): "start" | "end" => {
  if (!element) return "start";
  const box = element.getBoundingClientRect();
  return box.left + box.width / 2 > document.documentElement.clientWidth / 2 ? "end" : "start";
};

/** The room a menu, a submenu or a panel keeps from the edges of the window, in px. */
export const edgeRoom = 8;

/** Whether any entry, also one in a section, has a symbol: then every entry keeps its place, so the words line up. */
const hasLead = (entries: readonly MenuEntry[]): boolean =>
  entries.some(
    (entry) => entry !== "separator" && (isSection(entry) ? hasLead(entry.items) : !!entry.icon || !!entry.color || !!entry.status),
  );

const Entries = (props: { level: MenuLevelParts; entries: readonly MenuEntry[]; lead?: boolean; columns?: number }) => {
  if (DEV && props.lead === undefined) watchMenuGroups(props.level, () => props.entries);
  const lead = () => props.lead ?? hasLead(props.entries);
  // Keyed by kind and by its `value` or its place among the entries of its kind, not by object or words: new data for
  // an open menu (a tick that flipped, an entry that turned disabled or got new words, "Favorit" to "Favorit
  // entfernen") keeps every entry's element, so the highlight and the focus stay. An entry that turns into another
  // kind gets a new key and is made anew, with the right role and handler. A line belongs to the entry after it: with a
  // key by its place, a section that arrives in an open menu would make every later line anew, and Solid would move the
  // entries between them, which takes the focus out of the one that has it (#6739).
  const keyed = createMemo(() => {
    const seen = new Map<string, number>();
    let line: { key: string } | undefined;
    return menuEntries(props.entries).map((entry) => {
      const each = { key: "", entry };
      if (entry === "separator") line = each;
      else {
        const base = isSection(entry)
          ? `${entry.choice === undefined ? "section" : "choice"}:${entry.title}`
          : entry.value !== undefined
            ? `${kindOf(entry)}:${entry.value}`
            : kindOf(entry);
        const count = seen.get(base) ?? 0;
        seen.set(base, count + 1);
        each.key = count ? `${base}#${count}` : base;
        if (line) line.key = `before ${each.key}`;
        line = undefined;
      }
      return each;
    });
  });
  return (
    <For each={keyed().map((each) => each.key)}>
      {(key) => {
        const entry = () => keyed().find((each) => each.key === key)?.entry ?? "separator";
        const first = untrack(entry);
        if (first === "separator") return <props.level.Separator class="k2-msep" />;
        if (isSection(first)) {
          const section = () => {
            const now = entry();
            return now !== "separator" && isSection(now) ? now : first;
          };
          // in a menu of columns, the row of sections it stands in (`Menu columns`)
          const row = () => {
            const at = keyed()
              .filter((each) => each.entry !== "separator" && isSection(each.entry))
              .findIndex((each) => each.key === key);
            return props.columns ? { row: Math.floor(Math.max(0, at) / props.columns), start: at % props.columns === 0 } : undefined;
          };
          return <Section level={props.level} section={section()} name={key} lead={lead()} place={row()} />;
        }
        return <Entry level={props.level} kind={kindOf(first)} item={itemOf(entry())} value={key} lead={lead()} />;
      }}
    </For>
  );
};

/** How many columns of sections a window of `width` px has room for: 196 px each, 8 apart, inside 8 px and its edge. */
const columnsIn = (width: number) => Math.floor((width - 16 - 18 + 8) / 204);

/**
 * A menu in columns holds only sections: entries that stand on their own (a bar's folded buttons, deeds between
 * separators) become a section without a heading, and the air between sections gives way to the rows' line.
 */
const inSections = (entries: readonly MenuEntry[]): MenuEntry[] => {
  const out: MenuEntry[] = [];
  let loose: MenuItem[] = [];
  const close = () => {
    if (loose.length) out.push({ title: "", items: loose });
    loose = [];
  };
  for (const entry of entries) {
    if (entry === "separator") close();
    else if (isSection(entry)) {
      close();
      out.push(entry);
    } else loose.push(entry);
  }
  close();
  return out;
};

/**
 * In a menu of columns, Left and Right move to the entry at the same place in the section beside (the nearest one
 * where that section is shorter); an entry that opens a submenu keeps the arrow for its submenu. Right to left turns
 * them round. Up and Down stay with core: they walk the entries in their order.
 */
const acrossColumns = (event: KeyboardEvent) => {
  if ((event.key !== "ArrowLeft" && event.key !== "ArrowRight") || event.altKey || event.ctrlKey || event.metaKey) return;
  const entry = event.target instanceof Element ? event.target.closest<HTMLElement>(".k2-mi") : null;
  const group = entry?.closest<HTMLElement>(".k2-mgroup");
  const menu = group?.parentElement;
  if (!entry || !group || !menu || entry.getAttribute("aria-haspopup") === "menu") return;
  const groups = [...menu.querySelectorAll<HTMLElement>(":scope > .k2-mgroup")];
  const forward = (event.key === "ArrowRight") !== (getComputedStyle(menu).direction === "rtl");
  const beside = groups[groups.indexOf(group) + (forward ? 1 : -1)];
  if (!beside) return;
  const entries = (of: HTMLElement) => [...of.querySelectorAll<HTMLElement>(".k2-mi")].filter((each) => each.closest(".k2-mgroup") === of);
  // the place in the section beside, by every entry; a disabled one gives way to the next one that can be chosen, else
  // the one before
  const at = entries(group).indexOf(entry);
  const there = entries(beside);
  const open = (each: HTMLElement) => each.getAttribute("aria-disabled") !== "true";
  const place = Math.min(at, there.length - 1);
  const target = there.slice(place).find(open) ?? there.slice(0, place).reverse().find(open);
  if (!target) return;
  event.preventDefault();
  target.focus();
};

/**
 * A section: its heading names the group for assistive technology too. A choice is a radio group of core: arrows walk
 * it, the chosen one is `aria-checked`, choosing closes the menu.
 */
const Section = (props: {
  level: MenuLevelParts;
  section: MenuSection;
  name: string;
  lead: boolean;
  /** In a menu of columns: the row of sections it stands in, and whether it starts that row. */
  place?: { row: number; start: boolean };
}) => {
  // Core names a group by its heading once the heading is on the page. Its radio group listens to its value only and
  // misses that moment, so the heading's id is handed to it here, once the heading is there.
  const [headingId, setHeadingId] = createSignal<string>();
  const heading = (
    <Show when={props.section.title}>
      {(title) => (
        <props.level.GroupLabel
          group={props.name}
          class="k2-mh"
          ref={(element: HTMLElement) => queueMicrotask(() => setHeadingId(element.id))}
        >
          <Show when={props.section.icon}>
            {(icon) => (
              <span class="k2-mh-tile" aria-hidden="true">
                <Icon name={icon()} />
              </span>
            )}
          </Show>
          {title()}
        </props.level.GroupLabel>
      )}
    </Show>
  );
  if (untrack(() => props.section.choice) === undefined) {
    return (
      <props.level.Group
        id={props.name}
        // core names only the last group by its heading when several come at once; each names its own here, as a
        // choice does below
        aria-labelledby={headingId()}
        class="k2-mgroup"
        data-row={props.place?.row}
        data-row-start={props.place?.start && props.place.row > 0 ? "" : undefined}
      >
        {heading}
        <Entries level={props.level} entries={props.section.items} lead={props.lead} />
      </props.level.Group>
    );
  }
  const valueOf = (item: MenuItem) => item.value ?? item.label;
  // The choice arrives through the menu, never through the group alone: core does not call the group's handler when
  // it does not hold the group at that moment, and the choice would end in its own memory (#4361).
  onCleanup(props.level.onChoice(props.name, (value) => props.section.onChoose?.(value)));
  const holds = useContext(HoldsFocus);
  return (
    <props.level.RadioGroup
      name={props.name}
      value={props.section.choice}
      aria-labelledby={headingId()}
      class="k2-mgroup"
      data-row={props.place?.row}
      data-row-start={props.place?.start && props.place.row > 0 ? "" : undefined}
    >
      {heading}
      <For each={props.section.items.map(valueOf)}>
        {(value) => {
          const item = () => props.section.items.find((each) => valueOf(each) === value) ?? { label: value };
          return (
            <props.level.RadioItem
              {...quietPointer(holds)}
              group={props.name}
              value={value}
              label={item().label}
              disabled={item().disabled}
              closeOnSelect
              class="k2-mi"
            >
              <EntryFace
                item={item()}
                lead={props.lead}
                end={
                  <span class="k2-mi-tick">
                    <Show when={props.section.choice === value}>
                      <Icon name="check" />
                    </Show>
                  </span>
                }
              />
            </props.level.RadioItem>
          );
        }}
      </For>
    </props.level.RadioGroup>
  );
};

/** What `menuPanel` makes: the panel's content and the entry that opens it. */
export type MenuPanel = {
  readonly content: (close: () => void) => JSX.Element;
  readonly Entry: (props: MenuPanelEntryProps) => JSX.Element;
};

/** What a panel's entry gets from its menu (internal: `menu-panel.tsx`). */
export type MenuPanelEntryProps = { level: MenuLevelParts; item: MenuItem; keyed: Record<string, unknown>; lead: boolean };

type EntryKind = "submenu" | "panel" | "tick" | "link" | "deed";

// A link stays a link while it is disabled (it then leads nowhere, see `Entry`): its kind keys its element, and an
// element made anew would lose the focus of the keys.
const kindOf = (entry: MenuItem): EntryKind =>
  entry.panel ? "panel" : entry.items ? "submenu" : entry.checked !== undefined ? "tick" : entry.href !== undefined ? "link" : "deed";

const itemOf = (entry: MenuEntry): MenuItem => (entry === "separator" || isSection(entry) ? { label: "" } : entry);

/** The words of an entry, its symbol and what it set (internal: also `menu-panel.tsx`). */
export const EntryFace = (props: { item: MenuItem; lead: boolean; end?: JSX.Element }) => {
  // an icon takes the entry's colour where it is one (a value that is no colour leaves it neutral); without an icon a
  // dot stands in its place
  const tinted = () =>
    props.item.icon !== undefined && props.item.accent === undefined && safeColor(props.item.color) !== undefined
      ? props.item.color
      : undefined;
  // its words, with its quiet `aside` after them on the same line; one template for both places below
  const words = () => (
    <span class="k2-mi-label">
      {props.item.label}
      {props.item.aside && <span class="k2-mi-aside"> · {props.item.aside}</span>}
    </span>
  );
  return (
    <>
      <Show when={props.lead}>
        <span
          class="k2-mi-lead"
          data-color={tinted() ? "" : undefined}
          data-status={props.item.status}
          style={custom({ "--k2-c": tinted() })}
        >
          <Show
            when={props.item.icon}
            fallback={
              <Show when={(props.item.color ?? props.item.status) !== undefined}>
                <span class="k2-mi-dot" aria-hidden="true" style={custom({ "--k2-c": props.item.color })} />
              </Show>
            }
          >
            {(name) => <Icon name={name()} />}
          </Show>
        </span>
      </Show>
      <Show when={props.item.description} fallback={words()}>
        {(description) => (
          <span class="k2-mi-text">
            {words()}
            <span class="k2-mi-desc">{description()}</span>
          </span>
        )}
      </Show>
      <Show when={props.item.current ?? props.item.meta ?? (typeof props.item.keys === "string" ? props.item.keys : undefined)}>
        {(meta) => (
          <span
            class="k2-mi-meta"
            data-set={props.item.current ? "" : undefined}
            data-keys={(props.item.current ?? props.item.meta) ? undefined : ""}
          >
            {meta()}
          </span>
        )}
      </Show>
      {typeof props.item.keys === "object" && props.item.keys.Caps()}
      <Show when={props.item.endIcon}>
        {(name) => (
          <>
            <Show when={props.item.iconLabel}>{(label) => <span class="k2-hidden-text">{`, ${label()}`}</span>}</Show>
            <span data-end="">
              <Icon name={name()} />
            </span>
          </>
        )}
      </Show>
      {props.end}
    </>
  );
};

/**
 * A menu that leaves the focus where it is (`Menu keepFocus`): the pointer moves over its entries and presses them
 * without core's roving focus. An author's handler runs before core's and its `preventDefault` skips core's (adapter).
 */
const HoldsFocus = createContext<Accessor<boolean>>(() => false);
/** When the pointer opens a menu that keeps focus, neither hover nor press may take it. */
const quietPointer = (holds: Accessor<boolean>, popup = false) => {
  const prevent = (event: Event) => {
    if (holds()) event.preventDefault();
  };
  return popup ? { onPointerLeave: prevent, onPointerDown: prevent } : { onPointerMove: prevent, onPointerDown: prevent };
};

/** One entry of one kind (submenu, tick, link, deed); its words and states follow the data. */
const Entry = (props: { level: MenuLevelParts; kind: EntryKind; item: MenuItem; value: string; lead: boolean }) => {
  const holds = useContext(HoldsFocus);
  const shared = {
    // keepFocus, opened by the pointer: no focus from hovering or pressing an entry; its click still chooses it
    ...quietPointer(holds),
    class: "k2-mi",
    get "data-danger"() {
      return props.item.danger ? "" : undefined;
    },
    // a name of the palette only: anything else leaves the entry in the menu's colours
    get "data-accent"() {
      const accent = props.item.accent;
      return accent !== undefined && isDataColor(accent) ? accent : undefined;
    },
    get disabled() {
      return props.item.disabled;
    },
    get "aria-current"() {
      return props.item.page ? ("page" as const) : undefined;
    },
  };
  // merged, not spread: a spread would read the getters of `shared` (disabled, danger) once
  const keyed = mergeProps(shared, {
    value: props.value,
    get label() {
      return props.item.label;
    },
  });
  const kind = props.kind;
  if (kind === "submenu") {
    const sub = props.level.useSubmenu();
    let trigger: HTMLElement | undefined;
    let panel: HTMLElement | undefined;
    // Keep a bottom submenu under the whole row. Reserve at most half the viewport for
    // the child, then lift the parent only by the shortfall. Both levels can scroll.
    let lift = 0;
    const menu = () => trigger?.closest<HTMLElement>(".k2-menu");
    const below = {
      getBoundingClientRect: () => {
        const parent = menu();
        if (!parent || !trigger) return new DOMRect();
        const limit = window.innerHeight - edgeRoom - 4 - (panel?.offsetHeight ?? 0);
        parent.style.maxHeight = `${limit - edgeRoom}px`;
        const { bottom } = parent.getBoundingClientRect();
        // Scrolling and lifting affect only y, so the first measurement also gives the anchor's x and width.
        const item = trigger.getBoundingClientRect();
        const excess = item.bottom - bottom;
        if (excess > 0) parent.scrollTop += excess + 4;
        const resting = bottom + lift;
        lift = Math.max(0, resting - limit);
        parent.style.translate = lift ? `0 -${lift}px` : "";
        return new DOMRect(item.x, resting - lift, item.width, 0);
      },
    };
    // Highlight changes also update the store. Only restore the parent on close.
    const shown = createMemo(() => props.item.submenuBelow && sub.shown());
    createEffect(() => {
      if (!shown()) return;
      const parent = menu();
      if (!parent || parent.dataset.presentation === "sheet") return;
      onCleanup(() => {
        parent.style.translate = parent.style.maxHeight = "";
        lift = 0;
      });
    });
    // keepFocus: core's Escape would put the focus on the entry that opened the submenu; here it only closes it
    createEffect(() => {
      if (!sub.shown() || !holds()) return;
      const escape = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopImmediatePropagation();
        sub.toggleQuietly(event);
      };
      window.addEventListener("keydown", escape, true);
      onCleanup(() => window.removeEventListener("keydown", escape, true));
    });
    // A submenu of a submenu that opened to the left goes on to the left, so it never covers the way it came. A phone has
    // no room beside a menu that is no sheet (keepFocus): there it opens under its entry, which closes it again.
    const phone = usePhone();
    const side = () => (props.item.submenuBelow || phone() ? "bottom" : menu()?.dataset.side === "left" ? "left" : undefined);
    return (
      <>
        <sub.Trigger
          {...shared}
          ref={(element: HTMLElement) => {
            trigger = element;
          }}
          onClick={(event: MouseEvent) => {
            if (!holds() || event.detail === 0) return;
            event.preventDefault();
            sub.toggleQuietly(event);
          }}
        >
          <EntryFace item={props.item} lead={props.lead} end={<Icon name={props.item.submenuBelow ? "chevron-down" : "chevron-right"} />} />
        </sub.Trigger>
        <sub.Popup
          class="k2-menu"
          data-k2-part="Menu"
          data-submenu-below={props.item.submenuBelow ? "" : undefined}
          data-keep-focus={holds() ? "" : undefined}
          {...quietPointer(holds, true)}
          side={side()}
          ref={(element: HTMLElement) => {
            panel = element;
            // Keyboard focus can arrive without scrolling. Reveal the row before it anchors a side menu.
            if (!props.item.submenuBelow && menu()?.dataset.presentation === "popover") {
              trigger?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
            }
          }}
          // no spread: it would be read again with every new entry, and make the open submenu anew, without its focus
          anchor={props.item.submenuBelow ? below : undefined}
          sideOffset={4}
          collisionPadding={edgeRoom}
        >
          <Entries level={sub} entries={props.item.items ?? []} />
        </sub.Popup>
      </>
    );
  }
  if (kind === "panel") {
    const PanelEntry = props.item.panel!.Entry;
    return <PanelEntry level={props.level} item={props.item} keyed={keyed} lead={props.lead} />;
  }
  if (kind === "tick") {
    return (
      <props.level.CheckboxItem {...keyed} checked={props.item.checked ?? false} onCheckedChange={() => props.item.onClick?.()}>
        <EntryFace
          item={props.item}
          lead={props.lead}
          end={
            <span class="k2-mi-tick">
              <Show when={props.item.checked}>
                <Icon name="check" />
              </Show>
            </span>
          }
        />
      </props.level.CheckboxItem>
    );
  }
  if (kind === "link") {
    return (
      <Show
        when={props.item.onNavigate}
        fallback={
          <props.level.LinkItem {...keyed} href={noMemo(() => (props.item.disabled ? undefined : props.item.href))}>
            <EntryFace item={props.item} lead={props.lead} />
          </props.level.LinkItem>
        }
      >
        {(onNavigate) => (
          <props.level.NavLinkItem
            {...keyed}
            href={noMemo(() => (props.item.disabled ? undefined : props.item.href))}
            onNavigate={noMemo(() => (props.item.disabled ? undefined : onNavigate()))}
          >
            <EntryFace item={props.item} lead={props.lead} />
          </props.level.NavLinkItem>
        )}
      </Show>
    );
  }
  return (
    <props.level.Item {...keyed} onSelect={() => props.item.onClick?.()}>
      <EntryFace item={props.item} lead={props.lead} />
    </props.level.Item>
  );
};

/** An attribute without a value, there or not. Every page with a menu loads this file, so its button writes them short. */
const flag = (on: unknown) => (on ? "" : undefined);

/**
 * A menu behind a button: entries of 32 px, 4 px inside a floating surface of 8 px radius, lines only between
 * groups, dangerous deeds red after a line, submenus to the side. Without words the button is the quiet "…" of a
 * head or a section; with words it is a framed button with a chevron. Keys, typeahead, focus and placement come from
 * the behaviour layer; the menu lines up with the end of a button on the right and the start of one on the left.
 */
const MenuRoot = (incoming: MenuRootProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const t = useOverlayMessages();
  const words = resolveChildren(() => props.children);
  const iconOnly = () => words() === undefined;
  const name = () => props.label ?? t().moreActions;
  // A menu named by a value ("Monat ▾", "Normal ▾"): its button keeps the width of the longest value it can show, those
  // its author names or the options of the choice whose chosen one its words are.
  const reserve = () => {
    const shown = words();
    if (props.values || typeof shown !== "string") return props.values;
    // the choice whose chosen option the words are: its value (or its label) is the section's `choice`
    for (const entry of props.items)
      if (
        entry !== "separator" &&
        isSection(entry) &&
        entry.choice !== undefined &&
        entry.items.some((item) => (item.value ?? item.label) === entry.choice && item.label === shown)
      )
        return entry.items.map((item) => item.label);
  };
  let trigger: HTMLElement | undefined;
  // The "…" at the end of a bar takes the buttons the bar has no room for, as its first section (see `Bar`), so no
  // second "…" stands beside it. Every "…" offers itself: no words and no symbol of its own, whatever its name says
  // ("Weitere Aktionen", "Mehr zum Angebot"). A `Menu icon="filter" label="Filter"` is another thing and takes none.
  const fold = useContext(BarFold);
  // A hosted "…" offers itself too. Where it has left the head (the host's phone bar), it still takes the folded buttons
  // (bar-fold.ts), and the host's "…" opens it (`hostedMenus`), so the head draws no second "…".
  onMount(() => {
    if (fold && trigger && iconOnly() && props.icon === undefined) onCleanup(fold.offer(trigger));
  });
  // a hosted "…" opens from the host's own "…" too; the focus goes there as it closes (`openAt`)
  onMount(() => {
    const own = trigger;
    if (!props.hosted || !own) return;
    const entry: HostedMenu = { trigger: own, open: (anchor) => level.openAt(anchor) };
    hosted.add(entry);
    onCleanup(() => hosted.delete(entry));
    onCleanup(handOnLeaving(own));
  });
  const items = (): readonly MenuEntry[] => {
    const folded = fold && trigger && fold.host() === trigger ? fold.entries() : [];
    const all: readonly MenuEntry[] = folded.length ? [...folded, "separator", ...props.items] : props.items;
    // the menu's own `columns`, not the count the window has room for: a resize changes only the layout and the rows,
    // so every entry keeps its element and the focus stays
    return asked() === 0 ? all : inSections(all);
  };
  const [align, setAlign] = createSignal<"start" | "end">("end");
  // Where the popup opens, as plain reads: the behaviour reads these props from its key handlers, outside any owner,
  // and a condition written in the JSX would make a memo there on every read.
  // sections side by side: 2 to 4 columns, as many as the window has room for when the menu opens, else one
  const [room, setRoom] = createSignal(Number.POSITIVE_INFINITY);
  const asked = () => (props.columns && props.columns >= 2 ? Math.min(4, Math.round(props.columns)) : 0);
  const columns = () => {
    const fit = Math.min(asked(), columnsIn(room()));
    return fit >= 2 ? fit : undefined;
  };
  const popup = () =>
    props.side
      ? { class: "k2-menu k2-nav-rail-menu", side: props.side, align: "start" as const, offset: 8 }
      : { class: "k2-menu", side: "bottom" as const, align: align(), offset: 4 };
  const phone = usePhone();
  // the behaviour reads it from its key and pointer handlers, outside any owner: read here, in the menu's own scope
  const disabled = createMemo(() => props.disabled);
  // keepFocus: the menu holds the focus where it is only when the pointer opened it; keys open it as any menu's, and
  // keys used in a menu the pointer opened hand it back to core's way (its focus in the menu)
  const [quiet, setQuiet] = createSignal(false);
  const byKeys = (event: KeyboardEvent) => {
    if (quiet() && ["ArrowDown", "ArrowUp", "Home", "End", "Enter", " "].includes(event.key)) setQuiet(false);
  };
  // keepFocus holds entries, choices and submenus; a panel takes the focus as any (tell the author while building)
  if (DEV && untrack(() => props.keepFocus))
    createEffect(() => {
      if (props.items.some((entry) => entry !== "separator" && !isSection(entry) && !!entry.panel))
        console.warn("Menu keepFocus holds entries, choices and submenus only: a panel takes the focus.");
    });
  // A menu for a wide screen only (`wideOnly`) keeps its open state here: when the window turns there it closes the usual
  // way, instead of staying beside a button that has gone; in a head, the pane's watcher hands the focus on
  // (pane-head-scroll.ts).
  const [opened, setOpened] = createSignal(false);
  createEffect(() => props.wideOnly && phone() && setOpened(false));
  const level = useMenuLevels(() => ({
    // keepFocus: beside its button also on the phone (a sheet traps the focus), and a press beside it reaches the page
    presentation: phone() && !props.keepFocus ? "sheet" : "popover",
    ...(props.keepFocus ? { modal: false } : {}),
    ...(props.wideOnly ? { open: opened() } : {}),
    onOpenChange: (open: boolean) => {
      setOpened(open);
      props.onOpenChange?.(open);
      // a menu at a field's end (a search's filter) keeps that field open while it is: its sheet or popup takes the
      // focus out of the field, which would fold a head's search on the phone and take the menu with it (#6134)
      trigger?.closest(".k2-input")?.toggleAttribute("data-held", open);
      if (!open) {
        setQuiet(false);
        return;
      }
      setAlign(alignTo(trigger));
      if (props.columns && typeof window !== "undefined") setRoom(window.innerWidth);
    },
  }));
  // a window that narrows while the menu is open takes columns away; only a menu in columns listens, and only in the
  // browser: a server's render never listens, also where a test gave it a `window` for a while
  onMount(() => {
    if (!props.columns) return;
    const resized = () => setRoom(window.innerWidth);
    window.addEventListener("resize", resized);
    onCleanup(() => window.removeEventListener("resize", resized));
  });
  return (
    <>
      <level.Trigger
        ref={(element: HTMLElement) => {
          trigger = element;
          // An action's entries are registered here, as the button is made, not in `onMount`: a bar around it (a
          // `StatusRow`) starts its fold in its own `onMount`, which Solid runs before its children's, so its first
          // measure would find no entries and fold this menu as a plain deed. The map lets go of them with the button.
          if (props.folds) submenus.set(element, () => props.items);
        }}
        disabled={disabled()}
        onKeyDown={byKeys}
        onClick={(event: MouseEvent) => {
          // keepFocus: a click of the pointer opens it without moving the focus into it; keys open it as any menu's
          if (!props.keepFocus || event.detail === 0) return;
          event.preventDefault();
          setQuiet(true);
          level.toggleQuietly(event);
        }}
        onPointerDown={(event: PointerEvent) => {
          // keepFocus: the press takes no focus, and core's press (which opens with the focus in the menu) is skipped
          if (props.keepFocus && event.button === 0) return event.preventDefault();
          // A sheet can cover its trigger before release; open on click so that release cannot dismiss it.
          if (phone() && event.button === 0 && event.pointerType !== "touch") event.preventDefault();
        }}
        class={props.fab ? "k2-btn k2-fab" : "k2-btn"}
        data-k2-part="Button"
        data-variant={
          props.fab
            ? "primary"
            : (props.variant ?? (iconOnly() ? "ghost" : "secondary")) === "secondary"
              ? undefined
              : (props.variant ?? "ghost")
        }
        data-icon-only={flag(iconOnly())}
        data-menu={iconOnly() || props.fab ? undefined : ""}
        data-floats={flag(props.floats)}
        data-wide-only={flag(props.wideOnly)}
        data-flush={flag(props.flush)}
        data-hosted={flag(props.hosted)}
        data-marked={flag(props.marked)}
        // written by the server as well, so the fold's measuring before the first paint knows them (fold-measure.ts):
        // an action's menu that folds as a submenu, and a "…" of a bar's end that takes the folded buttons
        data-k2-submenu={flag(props.folds)}
        data-k2-offers={flag(fold && iconOnly() && props.icon === undefined)}
        data-grouping={flag(props.grouping)}
        aria-label={iconOnly() ? name() : undefined}
        data-k2-tip={iconOnly() ? tipText(props.tip) : props.title ? tipText(props.title) : undefined}
        tabindex={props.pointerOnly ? -1 : undefined}
        aria-hidden={props.pointerOnly ? "true" : undefined}
      >
        <TriggerFace
          icon={props.icon ?? (iconOnly() ? "dots" : undefined)}
          label={words()}
          iconOnly={iconOnly()}
          chevron={!iconOnly()}
          switches={props.switches}
          prefix={props.name}
          reserve={reserve()}
        />
      </level.Trigger>
      <level.Popup
        class={popup().class}
        data-k2-part="Menu"
        data-columns={columns() === undefined ? undefined : String(columns())}
        style={noMemo(() => (columns() === undefined ? undefined : { "--k2-menu-columns": String(columns()) }))}
        data-keep-focus={quiet() ? "" : undefined}
        {...quietPointer(quiet, true)}
        onKeyDown={(event: KeyboardEvent) => {
          byKeys(event);
          if (columns() !== undefined) acrossColumns(event);
        }}
        side={popup().side}
        align={popup().align}
        sideOffset={popup().offset}
        collisionPadding={edgeRoom}
      >
        <HoldsFocus.Provider value={quiet}>
          <Entries level={level} entries={items()} columns={columns()} />
        </HoldsFocus.Provider>
      </level.Popup>
    </>
  );
};

/** A `Menu hosted` as its host sees it (`hostedMenus`). */
export type HostedMenu = {
  /** The "…" in the page's head; under 64rem, where the host's bar shows, it has left the head. */
  trigger: HTMLElement;
  /**
   * Opens the menu itself, with every entry as in the head (the head's folded buttons first, submenus, ticks, choices
   * and panels), against the host's own "…", with the focus on its first entry; on the phone as a sheet. As it
   * closes, the focus goes to that "…", unless an entry moved it on purpose. Gives the menu's id and a promise that
   * resolves once it closes, so the host's "…" names the menu (`aria-controls`) and says it is open (`aria-expanded`)
   * for exactly as long.
   */
  open: (anchor: HTMLElement) => { menu: string; closed: Promise<void> };
};
const hosted = new Set<HostedMenu>();
/**
 * Every `Menu hosted` on the page within reach now (none in an inert part, such as a record's line while its head
 * shows), for a host whose bar stands in for them on the phone (Cloud's phone bar). The host picks the one of its own
 * page and opens it from its own "…", which it marks `data-k2-host-menu-button`: a button of the head that folds while
 * it has the focus, or the hosted "…" itself as it leaves the head with the focus, hands the focus there.
 */
export const hostedMenus = (): readonly HostedMenu[] => [...hosted].filter((menu) => !menu.trigger.closest("[inert]"));

/** The host's "…" that stands for a hosted one (`data-k2-host-menu-button`), where it shows. */
const hostButton = () =>
  [...document.querySelectorAll<HTMLElement>("[data-k2-host-menu-button]")].find((button) => button.getClientRects().length > 0);

/**
 * A hosted "…" that has the focus as it leaves the head (the window narrows under 64rem) hands it to the host's "…".
 * The browser drops the focus of a button that stops showing, now or with its next frame: both ways are caught.
 */
const handOnLeaving = (own: HTMLElement) => {
  const gone = () => own.getClientRects().length === 0;
  const hand = () => hostButton()?.focus();
  const sizes = new ResizeObserver(() => {
    if (gone() && document.activeElement === own) hand();
  });
  sizes.observe(own);
  const lost = (event: FocusEvent) => {
    if (event.relatedTarget !== null) return;
    requestAnimationFrame(() => {
      const now = document.activeElement;
      if (gone() && (!now || now === document.body)) hand();
    });
  };
  own.addEventListener("focusout", lost);
  return () => {
    sizes.disconnect();
    own.removeEventListener("focusout", lost);
  };
};

/**
 * A tab that opens a menu of further views (internal to `Tabs`): it looks like a tab, with the chevron after its
 * words, and is the menu's button, so Enter, Space and the arrow down open it and Escape brings the focus back.
 */
export const MenuTab = (props: {
  items: readonly MenuEntry[];
  current?: boolean;
  /** The "Mehr" that `Tabs` adds for the tabs without room (`data-k2-more`). */
  more?: boolean;
  /** Out of sight while every tab has room: the server sends "Mehr" so the page can show it before it is alive. */
  hidden?: boolean;
  children: JSX.Element;
}) => {
  let trigger: HTMLElement | undefined;
  const [align, setAlign] = createSignal<"start" | "end">("start");
  const phone = usePhone();
  const level = useMenuLevels(() => ({
    presentation: phone() ? "sheet" : "popover",
    onOpenChange: (open: boolean) => {
      if (open) setAlign(alignTo(trigger));
    },
  }));
  return (
    <>
      <level.Trigger
        ref={(element: HTMLElement) => {
          trigger = element;
        }}
        onPointerDown={(event: PointerEvent) => {
          if (phone() && event.button === 0 && event.pointerType !== "touch") event.preventDefault();
        }}
        class="k2-tab"
        data-menu=""
        data-k2-more={props.more ? "" : undefined}
        hidden={props.hidden}
        aria-current={props.current ? "page" : undefined}
      >
        {props.children}
        <Icon name="chevron-down" />
      </level.Trigger>
      <level.Popup class="k2-menu" data-k2-part="Menu" side="bottom" align={align()} sideOffset={4} collisionPadding={edgeRoom}>
        <Entries level={level} entries={props.items} />
      </level.Popup>
    </>
  );
};

export type MenuContextProps = {
  /** The entries, the same as those of the "…" beside the element. */
  items: readonly MenuEntry[];
  /** The one element the menu belongs to, such as a `Row`; it gets no wrapper. */
  children: JSX.Element;
  /** No menu opens on a right-click or a long press; the browser's own menu shows instead. */
  disabled?: boolean;
  /** What the menu does ("Status ändern"): on the phone the sheet's title, and the menu's name for a screen reader. */
  title?: string;
  /** The thing it belongs to ("Navigation umbauen"): on the phone the line under the title, and part of the name. */
  label?: string;
};

/**
 * The same menu on a thing itself: a right-click or a long press opens it at the pointer, Shift+F10 or the context
 * menu key at the thing. On the phone it is a sheet from the bottom, as a menu behind a button is there, headed by its
 * `title` and the thing's `label`. The thing keeps its own element; nothing wraps it.
 */
const MenuContext = (props: MenuContextProps) => {
  const phone = usePhone();
  const resolved = resolveChildren(() => props.children);
  const element = () => resolved.toArray().find((node): node is HTMLElement => node instanceof HTMLElement);
  // a level presents one way for its life: a window that crosses to the phone or back gets a new one
  return (
    <>
      {resolved()}
      <Show when={phone()} fallback={<ContextLevel {...props} element={element} sheet={false} />}>
        <ContextLevel {...props} element={element} sheet />
      </Show>
    </>
  );
};

const ContextLevel = (props: MenuContextProps & { element: () => HTMLElement | undefined; sheet: boolean }) => {
  const name = () => [props.title, props.label].filter(Boolean).join(": ") || undefined;
  // the thing keeps its look of the pointer over it while its menu is open, so it is clear what the menu is about
  const level = useMenuLevels(() => ({
    presentation: props.sheet ? "sheet" : "popover",
    onOpenChange: (open: boolean) => props.element()?.toggleAttribute("data-menu-open", open),
  }));
  createEffect(() => {
    const area = props.element();
    if (!area || props.disabled) return;
    onCleanup(level.bindContext(area));
  });
  // The menu stands at the end of the page, not beside the thing: a role="menu" inside a list is no list item, and
  // a sibling after a row would end the list's last-row rules while the menu is open. Its layer comes only while the
  // menu shows: one for every row of a list, added as the page went live, made Solid replace every row and restyle the
  // page (#5605).
  return (
    <Show when={level.shown()}>
      <PageLayer from={props.element}>
        <level.Popup class="k2-menu" data-k2-part="Menu" aria-label={name()} collisionPadding={edgeRoom}>
          {/* the sheet's head, beside the pointer none: the menu's name carries the same words for a screen reader */}
          <Show when={props.sheet && name()}>
            <div class="k2-mhead" aria-hidden="true">
              <Show when={props.title}>
                <b>{props.title}</b>
              </Show>
              <Show when={props.label}>
                <span>{props.label}</span>
              </Show>
            </div>
          </Show>
          <Entries level={level} entries={props.items} />
        </level.Popup>
      </PageLayer>
    </Show>
  );
};

/** What a field is: it keeps the browser's own menu (cut, paste, spelling) and its keys. */
const fields = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";

/**
 * Where a row's focus stands (internal: `Table`'s rows, its virtual moves and `RowsMenu`): the row itself where it
 * takes the focus, else its link or button that opens it, else a row inside that takes the focus (a phone's row in
 * its virtual place). Never the "…", which is the pointer's only.
 */
export const rowFocus = (row: Element): HTMLElement | undefined =>
  ((row.matches("[tabindex]") ? row : row.querySelector(".k2-row-open, .k2-row[tabindex]")) as HTMLElement | undefined) ?? undefined;

/** A table's row as `RowsMenu` meets it: its stable key and the element that shows it where the event came from. */
export type DeedsRow = { key: string; element: HTMLElement };

/**
 * The menu of a table's rows (internal to `Table menu`): one menu and one set of listeners for all rows of a table
 * and of its phone list, not a menu on each row. A right-click or a long press on a row opens the row's deeds at the
 * pointer, its "…" (`data-row-deeds`) beside it, Shift+F10 on the row's focus at its "…" (also in WebKit, which sends
 * no context menu event for it). An entry's `key` runs it there. Only the row's focus takes these keys: a control, a
 * field or an overlay in a cell keeps its own; a field keeps the browser's menu too.
 *
 * The menu belongs to a row's key, not to its element: its entries follow the row's data while it is open (a new name,
 * an entry that turned disabled), it stands for the row that shows the key now (a virtual list keeps that row while the
 * focus is in the menu), and it closes once the key has no deeds any more (the row was removed). The focus a closing
 * menu gives back goes to the row's focus while the row is there; where the focus goes after a removed row is the
 * list's own rule. A deed that a key started runs once per row at a time, also across the table and the phone list; a
 * Promise that never settles keeps its key waiting (give the deed its own timeout where that matters).
 */
export const RowsMenu = (props: {
  /** Where the rows stand: the table, and its phone list once it shows. */
  areas: readonly HTMLElement[];
  /** The row an element stands in; none outside a row of this table (also in a table or a menu area inside one). */
  rowOf: (element: Element) => DeedsRow | undefined;
  /** A row's deeds now, read reactively; none once the row is gone. */
  deedsOf: (key: string) => readonly MenuEntry[] | undefined;
  /** The element that shows the row of a key now, if any. */
  elementOf: (key: string) => HTMLElement | undefined;
  /** The row whose menu is open, for its look (`data-menu-open`). */
  onOpen: (key: string | undefined) => void;
  /** The rows that run a deed a key started, for their look (`data-pending`). */
  onPending: (keys: ReadonlySet<string>) => void;
  /** The toast's words when a deed a key started fails (the table's, so an island without a table loads none). */
  failed: (deed: string) => string;
}) => {
  const toast = useToast();
  const [aimed, setAimed] = createSignal<string>();
  const [open, setOpen] = createSignal(false);
  const entries = createMemo(() => {
    const key = aimed();
    return key === undefined ? [] : (props.deedsOf(key) ?? []);
  });
  // the row that event in hand belongs to has deeds (read by core as the area's `disabled`)
  let ready = false;
  const level = useMenuLevels(() => ({ onOpenChange: setOpen }));
  createEffect(() => props.onOpen(open() ? aimed() : undefined));
  // a row that is gone takes its menu with it: nothing in it acts on that row any more
  createEffect(() => {
    if (open() && !entries().length) level.close();
  });
  /** Makes the row of `target` the menu's; false outside a row with deeds and in a field. */
  const aim = (target: EventTarget | null) => {
    const row = target instanceof Element && !target.closest(fields) ? props.rowOf(target) : undefined;
    if (!row || !props.deedsOf(row.key)?.length) return false;
    setAimed(row.key);
    return true;
  };
  const running = new Map<string, Set<string>>();
  const pending = () => props.onPending(new Set(running.keys()));
  /** As a click in the menu: once per row at a time, and a failure says so. */
  const run = (row: string, entry: MenuItem, key: string) => {
    const busy = running.get(row) ?? new Set<string>();
    if (busy.has(key)) return;
    const failed = () => void toast(props.failed(entry.label), { status: "bad" });
    let result: unknown;
    try {
      result = entry.onClick?.();
    } catch {
      return failed();
    }
    if (!(result instanceof Promise)) return;
    busy.add(key);
    running.set(row, busy);
    pending();
    result.catch(failed).finally(() => {
      busy.delete(key);
      if (!busy.size) running.delete(row);
      pending();
    });
  };
  const keys = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !(event.target instanceof HTMLElement)) return;
    const row = props.rowOf(event.target);
    const deeds = row && props.deedsOf(row.key);
    if (!row || !deeds?.length || rowFocus(row.element) !== event.target) return;
    if (event.key === "F10" && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      // one menu: the browser that sends a context menu event for these keys sends none now
      event.preventDefault();
      const dots = row.element.querySelector<HTMLElement>("[data-row-deeds]");
      // a context menu event that no pointer sent opens the menu at its target, with the focus on the first entry
      (dots?.getClientRects().length ? dots : event.target).dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
      return;
    }
    const entry = entryForKey(event, deeds);
    if (!entry?.key) return;
    event.preventDefault();
    if (!event.repeat) run(row.key, entry, entry.key);
  };
  /** The "…": the menu opens below its end, as from the pointer there. */
  const dots = (event: MouseEvent) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-row-deeds]") : null;
    if (!button) return;
    const box = button.getBoundingClientRect();
    const at = { clientX: box.right, clientY: box.bottom, button: 2, pointerType: "mouse" };
    button.dispatchEvent(new PointerEvent("contextmenu", { bubbles: true, cancelable: true, ...at }));
  };
  // a right-click and a finger aim before core's own listeners on the area decide (capture runs first)
  const press = (event: Event) => {
    ready = aim(event.target);
  };
  const touch = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") press(event);
  };
  createEffect(() => {
    for (const area of props.areas) {
      area.addEventListener("contextmenu", press, true);
      area.addEventListener("pointerdown", touch, true);
      area.addEventListener("keydown", keys);
      area.addEventListener("click", dots);
      const unbind = level.bindContext(area, () => !ready);
      onCleanup(() => {
        unbind();
        area.removeEventListener("contextmenu", press, true);
        area.removeEventListener("pointerdown", touch, true);
        area.removeEventListener("keydown", keys);
        area.removeEventListener("click", dots);
      });
    }
  });
  /** The element of the menu's row now: what the page layer stands for, and where the focus goes back. */
  const origin = () => {
    const key = aimed();
    return key === undefined ? undefined : props.elementOf(key);
  };
  return (
    <PageLayer from={origin}>
      <level.Popup
        class="k2-menu"
        data-k2-part="Menu"
        collisionPadding={edgeRoom}
        finalFocus={() => {
          const row = origin();
          return row && rowFocus(row);
        }}
      >
        <Entries level={level} entries={entries()} />
      </level.Popup>
    </PageLayer>
  );
};

/**
 * One menu for many things in one area (internal to `TimeCalendar`): `entriesFor` answers what lies below a right-click,
 * and without entries the browser's own menu opens. A finger never opens it, because holding is how things are picked up
 * there. Shift+F10 opens it at the element with the focus, also in WebKit, which sends no context menu event for it.
 */
export const AreaMenu = (props: {
  area: HTMLElement;
  label: string;
  entriesFor: (event: MouseEvent) => readonly MenuEntry[] | undefined;
  /** `close` closes the menu, for an area that rolls away below it. */
  onOpenChange: (open: boolean, close: () => void) => void;
  /** Where the focus goes as the menu closes. */
  focusAfter: () => HTMLElement | undefined;
}) => {
  const [entries, setEntries] = createSignal<readonly MenuEntry[]>([]);
  let ready = false;
  const level = useMenuLevels(() => ({ onOpenChange: (open: boolean) => props.onOpenChange(open, level.close) }));
  const aim = (event: MouseEvent) => {
    ready = false;
    if (event.target instanceof Element && event.target.closest(fields)) return;
    const found = props.entriesFor(event);
    if (!found?.length) return;
    ready = true;
    setEntries(found);
  };
  const press = () => {
    ready = false;
  };
  const keys = (event: KeyboardEvent) => {
    const asked = event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
    if (!asked || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || !(event.target instanceof HTMLElement))
      return;
    if (event.target.closest(fields)) return;
    // One menu: the browser that sends a context menu event for these keys sends none now.
    event.preventDefault();
    event.target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  };
  createEffect(() => {
    const { area } = props;
    // before core's own listeners on the area decide (capture runs first)
    area.addEventListener("contextmenu", aim, true);
    area.addEventListener("pointerdown", press, true);
    area.addEventListener("keydown", keys);
    const unbind = level.bindContext(area, () => !ready);
    onCleanup(() => {
      unbind();
      area.removeEventListener("contextmenu", aim, true);
      area.removeEventListener("pointerdown", press, true);
      area.removeEventListener("keydown", keys);
    });
  });
  return (
    <Show when={level.shown()}>
      <PageLayer from={() => props.area}>
        <level.Popup class="k2-menu" data-k2-part="Menu" aria-label={props.label} collisionPadding={edgeRoom} finalFocus={props.focusAfter}>
          <Entries level={level} entries={entries()} />
        </level.Popup>
      </PageLayer>
    </Show>
  );
};

/** The "…" of a row whose menu `RowsMenu` holds: the pointer's only, as a tree place's (no Tab stop, unseen by readers). */
export const RowDeedsButton = () => {
  const t = useOverlayMessages();
  return (
    <button
      type="button"
      class="k2-btn"
      data-k2-part="Button"
      data-variant="ghost"
      data-icon-only=""
      data-row-deeds=""
      data-k2-tip={tipText(t().moreActions)}
      tabindex={-1}
      aria-hidden="true"
    >
      <Icon name="dots" />
    </button>
  );
};

/** A menu behind a button, or with `Menu.Context` on a thing itself. */
const PublicMenu: (props: MenuProps) => JSX.Element = (props) => <MenuRoot {...props} />;
export const Menu = Object.assign(PublicMenu, { Context: MenuContext });

/** The menu of an `Action` with `items` (internal to `ActionButton`): a bar's "…" takes it in as a submenu. */
export const ActionMenu = (props: MenuProps & { title?: string }) => <MenuRoot {...props} folds />;

/** The floating main action of the phone that opens a menu (internal to `Workspace`, its `primary` with `items`). */
export const FabMenu = (props: MenuProps) => <MenuRoot {...props} fab />;

/** The menu of a fold beside the rail (internal to `Nav`). */
export const RailMenu = (props: MenuProps & { side: "left" | "right" }) => <MenuRoot {...props} />;

/** The "…" of a tree place or a media tile (internal, see `MenuRootProps`). */
export const PointerMenu = (props: MenuProps) => <MenuRoot {...props} pointerOnly />;

/** Internal to @k2b/ui: the grouping menu of `ListOrder`, which the phone's filter line moves into "Ansicht". */
export const GroupingMenu = (props: MenuProps) => <MenuRoot {...props} grouping />;
