import { Link } from "@k2b/ssr/nav";
import {
  batch,
  type ChildrenReturn,
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  DEV,
  For,
  Index,
  type JSX,
  on,
  onCleanup,
  onMount,
  children as resolveChildren,
  Show,
  sharedConfig,
  untrack,
  useContext,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { escapeLeft, holdEscape, noteOpened } from "../internal/open-layers";
import { useLocale } from "../intl/locale";
import { useUiMessages } from "../intl/messages";
import { type Fold, InBarStart, refold, watchFold } from "./bar-fold";
import { BarFold } from "./bar-fold-context";
import { useTip } from "./behavior/tip";
import { ActionButton, CopyButton } from "./button";
import { RailContext } from "./columns-context";
import { RowOpen } from "./content";
import { Input, MarkCheck } from "./controls";
import { type FoldParts, measureSteps, measureTabs, settleTabs } from "./fold-measure";
import { HeadScrollsContext } from "./head-scrolls";
import type { MenuKeys } from "./kbd";
import { linkOr } from "./link";
import { ListGroup } from "./list-group";
import { Avatar, Chip, custom, Dot, digitsRoom, Icon, Mark, type MarkProps, RecordMark } from "./marks";
import { Menu, type MenuEntry, type MenuItem, MenuTab } from "./menu";
import type { NavDrop } from "./nav-drop";
import type { NavFace } from "./nav-face";
import type { NavTreeGroup } from "./nav-tree";
import { noMemo } from "./no-memo";
import { useOverlayMessages } from "./overlay-messages";
import { PaneFloatContext, type StatusSelection } from "./pane-float";
import { type RecordPager, RecordPagerControls } from "./record-pager";
import { keepEventFocus } from "./row-focus";
import { safeProps } from "./safe-props";
import { useStatusToolbar } from "./status-toolbar";
import { useStepsMessages } from "./steps-messages";
import { tipText } from "./tips";
import type { Action, FourActions, OnNavigate, Person, Status, TwoActions } from "./types";
import { wordsOf } from "./words";
import { resolveWorkspaceMessages } from "./workspace-messages";

// Layer 2: components made only of the primitives. They exist where a form must be the same everywhere.

// ── Nav ──────────────────────────────────────────────────────────────────────────────────────────────────────────

type NavEntryBase = {
  /** The words of the entry. */
  label: string;
  /** A quiet second line under the label: wraps in full and describes the entry, also while its fold is closed. */
  hint?: string;
  /**
   * The entry's whole name for a screen reader where its words alone do not say what it shows, such as "988 weitere
   * Tabellen" for an entry "988 weitere" at the end of a long group. It starts with the entry's words (the name holds
   * what is seen) and takes the place of the words and the count as the entry's name. The hint stays its description.
   */
  spokenLabel?: string;
  /** A count at the end, such as unread mails: a number in the page's language and in full (12.345, never cut to "9.999+"); words such as "99+" stay as given. */
  count?: number | string;
  /** The open one. */
  current?: boolean;
  /** One level in, such as the folders of a mailbox. */
  nested?: boolean;
  /**
   * Something here: `"ok"` new, `"warn"` or `"bad"` a problem, `"running"` work that runs now (a chat that answers, a
   * sync), a small turning mark in the place of the dot that says "Läuft".
   */
  dot?: Status | "running";
  /**
   * What is special about the place, as a quiet sign at the end before the count, such as a lock for "Chats stay
   * private". `label` is its tip, and a screen reader hears it with the entry (say it in `spokenLabel` too, where the
   * entry has one).
   */
  sign?: { icon: string; label: string };
};

/**
 * An entry of the sidebar: a place to go (`icon`, `href` or `onClick`), or, with `items`, entries tucked away under
 * one entry that folds open, such as "Mehr" with the archive, the bin and spam. A folding entry has a chevron in the
 * place of the symbol and starts open for a current descendant or with `open`. A manual close lasts until another entry
 * becomes current.
 */
export type NavItem = NavEntryBase &
  (
    | {
        /** A Tabler icon before the words. */
        icon: string;
        /** A person's place, such as their mailbox: their face (20 px) in the place of the symbol, from `navFace(person)`. */
        face?: NavFace;
        /**
         * The data colour of the place, such as a base, a storage or a mailbox: the symbol then stands on a tint of it,
         * as the place's mark (`Mark`), so the same thing looks the same in the sidebar, a list and a tile.
         */
        color?: string;
        /** The page the entry leads to. */
        href?: string;
        /** With `href`: opens the page in place on a plain click (see `OnNavigate`). */
        onNavigate?: OnNavigate;
        /** A deed instead of a page, for what has no address. */
        onClick?: () => void;
        /**
         * The place takes a row dragged onto it (`Row drag`), such as a mail onto a folder: `navDrop({ accepts, onDrop })`,
         * which brings its code along, so a `Nav` that takes nothing loads none of it.
         */
        drop?: NavDrop;
        /**
         * The deeds of this entry, such as "Anheften" and "Ausblenden" of a mailbox: a "…" at its end that shows
         * under the pointer and with the keyboard's focus, always reached by Tab.
         */
        menu?: readonly MenuEntry[];
        items?: undefined;
        open?: undefined;
      }
    | {
        /** The entries it folds away; they stand one level further in. */
        items: readonly NavItem[];
        /**
         * Starts open, also in the server's markup, such as the folds a person works in every day; like a current
         * descendant, it decides only the start, so the person can still close it.
         */
        open?: boolean;
        /**
         * Its symbol in the rail, where the entry opens its entries as a menu beside it (`navRail`). A fold
         * without one keeps its sidebar from the rail.
         */
        icon?: string;
        face?: undefined;
        color?: undefined;
        href?: undefined;
        onNavigate?: undefined;
        onClick?: undefined;
        menu?: undefined;
        drop?: undefined;
      }
  );

export type NavGroup = {
  /** A quiet heading over the group, such as "Postfächer". */
  label?: string;
  /**
   * The group's one deed as a quiet icon button, or, with `items`, a "…" with the group's deeds, such as "Neues
   * Postfach" and "Gelöschte Postfächer"; `label` names the button.
   */
  action?: Action | { label: string; items: readonly MenuEntry[] };
} & (
  | {
      /** The entries of the group. */
      items: readonly NavItem[];
      /** What a group without entries says in their place, as a quiet line such as "None yet". */
      empty?: string;
      /**
       * The entries are on their way: bars stand in their place while there are none, and a screen reader hears these
       * words, such as "Loading agents". Entries that are there stay.
       */
      loading?: string;
      tree?: undefined;
    }
  | {
      /**
       * Places in levels, such as the folders of Files or the pages of a notebook, in the place of `items`: made with
       * `navTree`, which brings the tree's code along, so a `Nav` without a tree loads none of it.
       */
      tree: NavTreeGroup;
      items?: undefined;
      empty?: undefined;
      loading?: undefined;
    }
);

/** The search of the sidebar under the app's name, such as Chat's search of its conversations. */
export type NavSearch = {
  /** The field's name, and its placeholder. */
  label: string;
  value: string;
  onInput: (value: string) => void;
  /** Keys in the field, such as arrows into the results. */
  onKeyDown?: (event: KeyboardEvent) => void;
};

export type NavProps = {
  /** The app's name and symbol at the top. */
  title: string;
  /** A Tabler icon beside the app's name. */
  icon: string;
  /** The search under the name. */
  search?: NavSearch;
  /**
   * The container the page works in, such as a base or a notebook, with the way to switch to another (a `Menu`, its
   * words in a `Canvas`): it stands under the app's name, before the groups, as wide as the entries. Made once, like
   * the other parts of a frame. On the phone `V2WorkspaceNavigation` `switcher` shows it in the platform's menu.
   */
  switcher?: JSX.Element;
  /**
   * The main action, such as "Neuer Chat": a button with its icon at the end of the name's row, its label as its name
   * and tooltip. The sidebar is away on the phone; there the `Workspace`'s `primary` floats, so pass the same action
   * to both.
   */
  primary?: Action;
  /**
   * Further actions as symbols before the main one, such as the app's search (which opens Cloud's search with the app
   * as its scope, never a field). They stay in the sidebar; the phone has the platform's own search.
   */
  actions?: readonly Action[];
  /** The app's places in groups, each with an optional heading and deed. */
  groups: readonly NavGroup[];
  /**
   * The app's own rows after the groups, such as Chat's conversations as a `List` of `Row`s: they reach the column's
   * edges and scroll on their own above the foot, as a tree does. Made once, like the other parts of a frame, so new
   * groups or counts keep the list, its rows and its scroll. A long list is virtualized by the app.
   */
  list?: JSX.Element;
  /**
   * `"page"`: on the phone the `list`, under the `search`, is the page while no pane is open beside it; an open pane
   * is the page in its place. The title, the groups and the foot are in the platform's menu there, and the main
   * action floats (`Workspace` `primary`). Without it the list stays in the sidebar, away on the phone.
   *
   * `"groups"`: the entries themselves are that page, 48 px high with marks and faces of 30 px, for an app whose places
   * are what a person picks from, such as agents. The title and the foot are in the platform's menu there.
   */
  phone?: "page" | "groups";
  /** Entries at the foot, such as "Hidden (2)". */
  foot?: readonly NavItem[];
  /**
   * What the open place uses of what it may, above the foot: a `NavQuota`, such as
   * `<NavQuota label="Werkstatt" value={38.2} of={100} text="38,2 von 100 GB" />`. A part of its own, so a sidebar
   * without one loads none of it.
   */
  quota?: JSX.Element;
};

export type NavQuotaProps = { label: string; value: number; of: number; text: string };

/**
 * What the open place uses of what it may, in the `quota` of a `Nav`: a storage of 100 GB, seats of a plan. Its name
 * and the words ("38,2 von 100 GB") on one line, a bar under them in the app colour, amber from 75 % and red from 90 %.
 */
export const NavQuota = (props: NavQuotaProps) => {
  const share = () => (props.of > 0 ? Math.max(0, Math.min(1, props.value / props.of)) : 0);
  return (
    <div
      class="k2-nav-quota"
      data-k2-part="Nav.Quota"
      data-status={share() >= 0.9 ? "bad" : share() >= 0.75 ? "warn" : undefined}
      role="meter"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={props.of}
      aria-valuenow={props.value}
      aria-valuetext={props.text}
    >
      <span class="k2-nav-quota-line">
        <span>{props.label}</span>
        <span>{props.text}</span>
      </span>
      <span class="k2-nav-quota-track" style={custom({ "--k2-p": `${Math.round(share() * 1000) / 10}%` })}>
        <i />
      </span>
    </div>
  );
};

/**
 * A count as the page says it: a number in the page's language and whole (12.345 in German, 12,345 in English, never
 * "9.999+"), words such as "99+" as the app gives them.
 */
export const countIn = (count: number | string, locale: string) => (typeof count === "number" ? count.toLocaleString(locale) : count);

/** The level of an entry: a top entry 1, `nested` 2; the entries of a folding entry one further in. */
const levelOf = (item: NavItem, within?: number) => within ?? (item.nested ? 2 : 1);

const NavEnd = (props: { item: NavItem; hintId?: string }) => {
  const locale = useLocale();
  const status = (): Status | undefined => (props.item.dot === "running" ? undefined : props.item.dot);
  return (
    <>
      <span class="k2-ni-name">{props.item.label}</span>
      {/* one place for the dot or the running mark, so an entry without either renders as it did before */}
      <Show when={props.item.dot}>
        <Show when={status()} fallback={<NavRunning label={resolveWorkspaceMessages(locale()).running} />}>
          {(dot) => <Dot status={dot() === "ok" ? "new" : dot()} />}
        </Show>
      </Show>
      <Show when={props.item.sign}>
        {(sign) => (
          <span class="k2-ni-sign" role="img" aria-label={sign().label} data-k2-tip={tipText()}>
            <Icon name={sign().icon} />
          </span>
        )}
      </Show>
      <Show when={props.item.count !== undefined}>
        <span class="k2-ni-count" style={digitsRoom(countIn(props.item.count ?? "", locale()))}>
          {countIn(props.item.count ?? "", locale())}
        </span>
      </Show>
      <Show when={props.item.hint}>
        {(hint) => (
          /* Read once through aria-describedby, outside the entry's accessible name. */
          <span class="k2-ni-hint" id={props.hintId} aria-hidden="true">
            {hint()}
          </span>
        )}
      </Show>
    </>
  );
};

/** Work that runs in an entry: a mark that turns in the place of the dot, as wide as the dot, so nothing moves. */
const NavRunning = (props: { label: string }) => (
  <span class="k2-ni-running" role="img" aria-label={props.label}>
    <Icon name="loader-2" />
  </span>
);

/** What stands in a group without entries: bars while they are on their way, otherwise its quiet line. */
const NavBlank = (props: { loading?: string; empty?: string }) => (
  <Show when={props.loading} fallback={<Show when={props.empty}>{(empty) => <p class="k2-nav-empty">{empty()}</p>}</Show>}>
    {(words) => (
      <div class="k2-nav-loading">
        <span class="k2-hidden-text" role="status">
          {words()}
        </span>
        <span class="k2-skel" aria-hidden="true" />
        <span class="k2-skel" aria-hidden="true" />
        <span class="k2-skel" aria-hidden="true" />
        <span class="k2-skel" aria-hidden="true" />
      </div>
    )}
  </Show>
);

const NavEntry = (props: { item: NavItem; level?: number }): JSX.Element => (
  <Show when={props.item.items} fallback={<NavPlace item={props.item} level={levelOf(props.item, props.level)} />}>
    {(items) => <NavFold item={props.item} items={items()} level={levelOf(props.item, props.level)} top={props.level === undefined} />}
  </Show>
);

const NavPlace = (props: { item: NavItem; level: number }) => (
  <Show when={props.item.menu} fallback={<NavLink item={props.item} level={props.level} />}>
    {(menu) => <NavWithMenu item={props.item} level={props.level} menu={menu()} />}
  </Show>
);

/** An entry with its own deeds: the entry and its "…" side by side, never one inside the other. */
const NavWithMenu = (props: { item: NavItem; level: number; menu: readonly MenuEntry[] }) => {
  const t = useOverlayMessages();
  return (
    <div class="k2-ni-row">
      <NavLink item={props.item} level={props.level} />
      <Menu label={t().actionsFor({ name: props.item.label })} items={props.menu} />
    </div>
  );
};

const NavLink = (props: { item: NavItem; level: number }) => {
  const rail = useContext(RailContext);
  // Plain entries need no SSR context; allocate the description id only when a hint first appears.
  let hintId: string | undefined;
  const describedBy = createMemo(() => {
    if (!props.item.hint) return undefined;
    hintId ??= `${createUniqueId()}-hint`;
    return hintId;
  });
  return (
    <Dynamic
      component={linkOr(props.item.href, "button")}
      type={props.item.href !== undefined ? undefined : "button"}
      href={props.item.href}
      onNavigate={noMemo(() => (props.item.href !== undefined ? props.item.onNavigate : undefined))}
      onClick={() => props.item.onClick?.()}
      ref={(element: HTMLElement) => props.item.drop?.bind(element)}
      class="k2-ni"
      data-k2-part="Nav.Item"
      aria-label={props.item.spokenLabel}
      // where the sidebar can narrow to symbols; the rail's own hint (its name and count, at its side) takes its place there
      data-k2-tip={rail?.look() ? tipText(props.item.label) : undefined}
      aria-describedby={describedBy()}
      data-hint={props.item.hint ? "" : undefined}
      aria-current={props.item.current ? "page" : undefined}
      data-level={props.level > 1 ? String(props.level) : undefined}
    >
      <Show
        when={props.item.face}
        fallback={
          <Show when={props.item.color} fallback={<Icon name={props.item.icon ?? "point"} />}>
            {(color) => <Mark icon={props.item.icon ?? "point"} color={color()} />}
          </Show>
        }
      >
        {(face) => face().render()}
      </Show>
      <NavEnd item={props.item} hintId={describedBy()} />
    </Dynamic>
  );
};

// A stable path survives a rebuilt navigation model, including count updates, but changes for another current page.
const currentNavPath = (items: readonly NavItem[]): string[] | undefined => {
  for (const item of items) {
    const key = item.href ?? item.label;
    if (item.current) return [key];
    const child = item.items && currentNavPath(item.items);
    if (child) return [key, ...child];
  }
};

/** A folding entry: a button that shows or hides its entries below it, one level further in. */
const NavFold = (props: { item: NavItem; items: readonly NavItem[]; level: number; top: boolean }) => {
  const rail = useContext(RailContext);
  const id = createUniqueId();
  const current = createMemo(() => JSON.stringify(currentNavPath(props.items)));
  const holdsCurrent = () => current() !== undefined;
  const [open, setOpen] = createSignal(untrack(() => props.item.open === true || holdsCurrent()));
  // Only navigation reopens a manually closed fold; fresh objects for the same page do not.
  createComputed(() => {
    if (current() !== undefined) setOpen(true);
  });
  return (
    <>
      <button
        type="button"
        id={`${id}-fold`}
        class="k2-ni"
        data-k2-part="Nav.Item"
        data-fold=""
        aria-label={props.item.spokenLabel}
        aria-describedby={props.item.hint ? `${id}-hint` : undefined}
        data-hint={props.item.hint ? "" : undefined}
        aria-expanded={open() ? "true" : "false"}
        aria-controls={id}
        data-holds-current={holdsCurrent() ? "" : undefined}
        data-level={props.level > 1 ? String(props.level) : undefined}
        onClick={() => setOpen(!open())}
      >
        <Icon name={open() ? "chevron-down" : "chevron-right"} />
        <NavEnd item={props.item} hintId={`${id}-hint`} />
      </button>
      {/* always there and hidden while closed: `attachWorkspace` folds the server's Nav */}
      <div class="k2-nav-fold" id={id} role="group" aria-labelledby={`${id}-fold`} hidden={!open()}>
        <Index each={props.items}>{(item) => <NavEntry item={item()} level={props.level + 1} />}</Index>
      </div>
      {/* the rail's way to the same entries: v2.css shows one of the two */}
      <Show when={props.top && rail?.look()}>
        {(look) => <Dynamic component={look().fold} item={props.item} items={props.items} current={holdsCurrent()} />}
      </Show>
    </>
  );
};

const groupMenu = (action: NavGroup["action"]) => (action?.items ? { label: action.label, items: action.items } : undefined);
const groupDeed = (action: NavGroup["action"]) => (action && !action.items ? action : undefined);

export type NavTitleProps = Pick<NavProps, "title" | "icon" | "actions" | "primary">;

/** The same app name and commands for a sidebar that owns its own navigation tree. */
export const NavTitle = (props: NavTitleProps) => (
  <div class="k2-nav-title">
    <Icon name={props.icon} />
    {props.title}
    <Show when={props.primary || props.actions?.length}>
      <span
        class="k2-nav-primary"
        ref={(group) => {
          // A fast response can clear busy before the first animation frame.
          createEffect(() => {
            const fetching = (action: Action) => action.icon === "refresh" && action.busy;
            if (!(props.primary && fetching(props.primary)) && !props.actions?.some(fetching)) return;
            if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
            for (const icon of group.querySelectorAll('[data-busy] > .k2-icon[data-name="refresh"]')) {
              icon.toggleAttribute("data-turning", true);
            }
          });
        }}
        onAnimationIteration={(event) => {
          const icon = event.target;
          if (icon instanceof HTMLElement && !icon.closest("[data-busy]")) icon.removeAttribute("data-turning");
        }}
        on:animationcancel={(event) => {
          if (event.target instanceof HTMLElement) event.target.removeAttribute("data-turning");
        }}
      >
        <For each={props.actions ?? []}>{(action) => <ActionButton action={action} variant="ghost" iconOnly />}</For>
        <Show when={props.primary}>{(primary) => <ActionButton action={primary()} variant="ghost" iconOnly />}</Show>
      </span>
    </Show>
  </div>
);

/**
 * The sidebar of an app: its name, its search and main action, groups of round entries with counts, its own rows, and
 * entries at the foot.
 */
export const Nav = (props: NavProps) => {
  // A part passed as JSX is made once, here, and read from here (as `Workspace` does with its parts).
  const list = resolveChildren(() => props.list);
  const switcher = resolveChildren(() => props.switcher);
  const release = useContext(RailContext)?.claim(props, () => list() || switcher());
  if (release) onCleanup(release);
  return (
    <nav
      class="k2-nav"
      data-k2-part="Nav"
      data-primary={props.primary ? "" : undefined}
      data-phone={props.phone === "groups" ? "groups" : undefined}
      aria-label={props.title}
    >
      <NavTitle title={props.title} icon={props.icon} actions={props.actions} primary={props.primary} />
      <Show when={props.search}>
        {(search) => (
          <div class="k2-nav-search">
            <Input
              type="search"
              icon="search"
              label={search().label}
              placeholder={search().label}
              value={search().value}
              onInput={(value) => search().onInput(value)}
              onKeyDown={(event) => search().onKeyDown?.(event)}
            />
          </div>
        )}
      </Show>
      <Show when={switcher()}>
        <div class="k2-nav-switcher">{switcher()}</div>
      </Show>
      {/* the groups scroll between the head and the foot, so many places never push the foot out of the sidebar */}
      <div class="k2-nav-groups">
        <Index each={props.groups}>
          {(group) => (
            <>
              <Show when={group().label}>
                <div class="k2-nav-label">
                  {group().label}
                  <Show when={groupMenu(group().action)}>{(menu) => <Menu label={menu().label} items={menu().items} />}</Show>
                  <Show when={groupDeed(group().action)}>{(action) => <ActionButton action={action()} variant="ghost" iconOnly />}</Show>
                </div>
              </Show>
              <Show
                when={group().tree}
                fallback={
                  <Index each={group().items} fallback={<NavBlank loading={group().loading} empty={group().empty} />}>
                    {(item) => <NavEntry item={item()} />}
                  </Index>
                }
              >
                {(tree) => <Dynamic component={tree().view} {...tree()} />}
              </Show>
            </>
          )}
        </Index>
      </div>
      <Show when={list()}>
        <div class="k2-nav-list" data-phone={props.phone === "page" ? "page" : undefined}>
          {list()}
        </div>
      </Show>
      {props.quota}
      <Show when={props.foot?.length}>
        <div class="k2-nav-foot">
          <Index each={props.foot}>{(item) => <NavEntry item={item()} />}</Index>
        </div>
      </Show>
    </nav>
  );
};

// ── Tabs ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export type Tab = {
  /** The name of the view. */
  label: string;
  /** A Tabler icon before the name. */
  icon?: string;
  /** A quiet count after the name: a number in the page's language and in full (12.345, never cut to "9.999+"); words such as "99+" stay as given. */
  count?: number | string;
  /** A quiet decorative Tabler icon after the name and count, also under More. */
  endIcon?: string;
  /** Extra words for assistive technology when `endIcon` carries meaning; appended to the tab's name. */
  iconLabel?: string;
  /** The tab leads to this page … */
  href?: string;
  /** … opens it in place on a plain click, while the link still opens in a new tab (see `OnNavigate`) … */
  onNavigate?: OnNavigate;
  /** … or switches the view in place. */
  onClick?: () => void;
  /** The view shown now. */
  current?: boolean;
  /**
   * The tab opens a menu of further views, such as "Weitere +8": the entries of a `Menu` (links with `href` and
   * `onNavigate`, or `onClick`). It is the menu's button and has no address of its own. Its `count` counts these
   * entries; tabs that hide for lack of room join the menu and its count ("+8" with one hidden shows "+9").
   */
  menu?: readonly MenuEntry[];
};

export type TabsProps = {
  /** The tabs in their order; a tab with `menu` stands at the end. */
  items: readonly Tab[];
  /**
   * Tabs that lead to other places, such as a related record or the source, after the views and behind one quiet line:
   * `Übersicht · Verlauf | Kunde ↗ · Quelle ↗`. Give each its `href` and an `endIcon` (normally `arrow-up-right`).
   * They hide for lack of room after the views, into the same menu, where a line parts them from the views too.
   */
  links?: readonly Tab[];
  /** The name of the tab list, such as "Ansichten", for assistive technology. */
  label: string;
};

/**
 * The words of a tab: its symbol, its name and its count. `base`: the count of the views' own menu tab before the
 * hidden tabs join it, written for the page's script, which grows it before the first paint (fold-prepaint.ts).
 */
const TabFace = (props: { tab: Tab; base?: Tab["count"] }) => {
  const locale = useLocale();
  return (
    <>
      <Show when={props.tab.icon}>{(name) => <Icon name={name()} />}</Show>
      {props.tab.label}
      <Show when={props.tab.count !== undefined}>
        <span
          class="k2-tab-count"
          style={digitsRoom(countIn(props.tab.count ?? "", locale()))}
          data-k2-base={props.base === undefined ? undefined : JSON.stringify(props.base)}
          data-k2-locale={props.base === undefined ? undefined : locale()}
        >
          {countIn(props.tab.count ?? "", locale())}
        </span>
      </Show>
      <Show when={props.tab.endIcon}>
        {(name) => (
          <>
            <Show when={props.tab.iconLabel}>{(label) => <span class="k2-hidden-text">{`, ${label()}`}</span>}</Show>
            <span data-end="">
              <Icon name={name()} />
            </span>
          </>
        )}
      </Show>
    </>
  );
};

/** A tab that hides for lack of room, as an entry of the menu of further views. */
const asEntry = (tab: Tab, locale: string): MenuEntry => ({
  label: tab.label,
  icon: tab.icon,
  meta: tab.count === undefined ? undefined : countIn(tab.count, locale),
  href: tab.href,
  endIcon: tab.endIcon,
  iconLabel: tab.iconLabel,
  onNavigate: tab.href !== undefined ? tab.onNavigate : undefined,
  onClick: tab.onClick,
  checked: tab.current ? true : undefined,
});

/**
 * The count of the menu tab: the app counts its own entries ("+8"); the tabs that hide for lack of room join them,
 * so a count of a number or of "+n" grows by them. Other words stay as the app gives them.
 */
const countWith = (count: Tab["count"], hidden: number): Tab["count"] => {
  if (hidden === 0 || count === undefined) return count;
  if (typeof count === "number") return count + hidden;
  const more = /^\+(\d+)$/.exec(count);
  return more ? `+${Number(more[1]) + hidden}` : count;
};

/**
 * The views of a head or of an object. In the start of a head bar they share it with the actions and give way to
 * them; as the head of a pane they are a bar of their own, 44 px. The open tab stands on the line of its bar. Each
 * tab is a link or a button the Tab key reaches; a tab with `menu` is the button of a menu of further views and
 * stands at the end. A tab is never cut: one that has no room hides whole and is an entry of that menu (without a
 * menu tab a tab "More" opens them), opened from there as its tab opens it, and the menu tab itself always stays whole.
 * The open tab stays on the line: where it would hide, it stands right after the tabs before it that leave it room;
 * only where not even it has room beside the menu tab does the menu tab stand for it, marked as open.
 * A tab that holds the focus and hides hands it to the menu tab; a "More" that goes hands it to the last tab.
 * Known: while tabs hide, the menu tab stands at the end of the room the tabs measure, so a wider gap than between the
 * tabs may stand before it (closing it would move the menu tab after the page loads).
 */
export const Tabs = (props: TabsProps) => {
  const t = useUiMessages();
  const locale = useLocale();
  const views = createMemo(() => props.items.filter((tab) => !tab.menu));
  // the views, then the links: one row of tabs, measured and hidden whole tab by whole tab from its end
  const plain = createMemo(() => [...views(), ...(props.links ?? []).filter((tab) => !tab.menu)]);
  // the first link carries the line before it, inside its own box, so it hides with it and is measured with it
  const divided = (index: number) => index === views().length && index > 0;
  const withMenu = createMemo(() => props.items.filter((tab) => tab.menu));
  // How many plain tabs have room, from the start, each whole (the first one too, so none is ever cut); the rest wrap
  // below the line of the tabs, where nothing shows. The open tab stays: where it would hide, it takes its place right
  // after the tabs before it that still leave it room (`kept`). Measured by `measureTabs` (fold-measure.ts), before the
  // first paint by the page's script and here once the page is alive (fold-prepaint.ts); the stylesheet hides what wraps.
  const [fit, setFit] = createSignal(Number.POSITIVE_INFINITY);
  const [kept, setKept] = createSignal(-1);
  let row: HTMLDivElement | undefined;
  let nav: HTMLElement | undefined;
  // A tab that holds the focus and hides for lack of room hands it to the menu tab ("Mehr" or the views' own), so it
  // never falls to the page; a "Mehr" that holds it and goes, as every tab has room again, hands it to the last tab.
  const place = (next: number, keep = -1) => {
    const held = document.activeElement;
    const fromMore = held !== null && nav?.querySelector(":scope > .k2-tab[data-k2-more]")?.contains(held) === true;
    batch(() => {
      setFit(next);
      setKept(keep);
    });
    if (!row || !nav || !held) return;
    if (row.contains(held) && held.closest(".k2-tab")?.hasAttribute("data-overflow"))
      [...nav.querySelectorAll<HTMLElement>(":scope > .k2-tab[data-menu]")].at(-1)?.focus();
    // "Mehr" stays in the page, hidden, once every tab has room again
    else if (fromMore && (!held.isConnected || held.closest("[hidden]") !== null))
      [...row.querySelectorAll<HTMLElement>(":scope > .k2-tab:not([data-overflow])")].at(-1)?.focus();
  };
  onMount(() => {
    if (!row) return;
    // The page's script showed the tabs before the first paint (fold-prepaint.ts). Where the page hydrates, Solid keeps
    // what it found and writes only what changes, so the marks go back to the state's start (every tab, "Mehr" hidden
    // with no count, the views' own menu tab with its own) before the first measure, in the same task: nothing shows in
    // between. A count is written in the text node Solid holds, with the room of its signs as `digitsRoom` gives it, so
    // what Solid writes later starts from what it holds. A browser drops the focus of what it lays out hidden: the tab
    // that holds it ("Mehr" the script showed) gets it back once the row has measured, below.
    const held = document.activeElement;
    const holds = held instanceof HTMLElement && nav?.contains(held) ? held : undefined;
    // the page's script stops folding the heads again (fold-prepaint.ts): from here on, they fold themselves
    // marked for good, as `Bar` does, so the page's script leaves the tabs whenever it runs
    if (nav) Object.assign(nav, { k2Alive: true });
    nav?.dispatchEvent(new Event("k2-alive", { bubbles: true }));
    const write = (element: Element | null | undefined, words: string) => {
      const only = element?.childNodes.length === 1 ? element.firstChild : null;
      if (only?.nodeType === 3) only.nodeValue = words;
      else if (element) element.textContent = words;
      if (element instanceof HTMLElement) element.style.setProperty("--k2-digits", String(words.length));
    };
    for (const tab of row.children) {
      tab.removeAttribute("data-overflow");
      tab.removeAttribute("data-kept");
    }
    const menuTab = nav?.querySelector<HTMLElement>(":scope > .k2-tab[data-k2-more]");
    menuTab?.setAttribute("hidden", "");
    menuTab?.removeAttribute("aria-current");
    write(menuTab?.querySelector(".k2-tab-count"), countIn("+0", locale()));
    const last = withMenu().at(-1);
    const own = [...(nav?.querySelectorAll(":scope > .k2-tab[data-menu]:not([data-k2-more]) .k2-tab-count[data-k2-base]") ?? [])].at(-1);
    if (last?.count !== undefined) write(own, countIn(last.count, locale()));
    // the one measuring of a row of tabs, the same as before the first paint (fold-measure.ts), until it settles
    const measure = () => row && settleTabs(row, measureTabs, ({ fit, kept }) => place(fit, kept));
    // What the measurement changes (the count of the menu tab, "+8" to "+12") can change the room of the tabs again.
    // So it runs in the next frame, once per frame, never inside the observer's own turn (WebKit reports that as a
    // resize loop); the next frame measures what it changed.
    let frame = 0;
    const later = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    // First once the bar around it has folded its end (its effect runs before this one, in the same task), as the
    // page's script does: the tabs take the room the bar leaves, the bar folds again with "Mehr" as it then stands,
    // and the tabs take what that leaves. The browser paints only the last.
    // A row gone before it (a view that closed in the same task) measures nothing.
    queueMicrotask(() => {
      if (!row?.isConnected) return;
      measure();
      if (row && refold(row)) measure();
      // the focus that fell to the page goes back to the same tab where it is in sight; a tab that hid hands it to the
      // menu tab, a "Mehr" that went to the last tab, as `place` does
      const now = document.activeElement;
      if (!holds?.isConnected || (now !== null && now !== document.body)) return;
      const to =
        holds.getClientRects().length > 0
          ? holds
          : holds.closest(".k2-tab")?.hasAttribute("data-overflow")
            ? [...(nav?.querySelectorAll<HTMLElement>(":scope > .k2-tab[data-menu]") ?? [])].at(-1)
            : [...(row?.querySelectorAll<HTMLElement>(":scope > .k2-tab:not([data-overflow])") ?? [])].at(-1);
      to?.focus({ preventScroll: true });
    });
    const sizes = new ResizeObserver(later);
    sizes.observe(row);
    const watchAll = () => {
      for (const child of row?.children ?? []) sizes.observe(child);
    };
    const parts = new MutationObserver(() => {
      watchAll();
      later();
    });
    watchAll();
    parts.observe(row, { childList: true });
    onCleanup(() => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      parts.disconnect();
    });
  });
  const hidden = () => plain().filter((_, index) => index >= fit() && index !== kept());
  // in the menu a line parts hidden links from hidden views, as in the row
  const more = (): MenuEntry[] => {
    const entries: MenuEntry[] = [];
    plain().forEach((tab, index) => {
      if (index < fit() || index === kept()) return;
      if (divided(index) && entries.length > 0) entries.push("separator");
      entries.push(asEntry(tab, locale()));
    });
    return entries;
  };
  return (
    <nav class="k2-tabs-nav" data-k2-part="Tabs" aria-label={props.label} ref={nav}>
      <div class="k2-tabs" ref={row}>
        <Index each={plain()}>
          {(tab, index) => (
            <Dynamic
              component={linkOr(tab().href, "button")}
              type={tab().href !== undefined ? undefined : "button"}
              class="k2-tab"
              href={tab().href}
              onNavigate={noMemo(() => (tab().href !== undefined ? tab().onNavigate : undefined))}
              onClick={() => tab().onClick?.()}
              aria-current={tab().current ? "page" : undefined}
              data-overflow={index >= fit() && index !== kept() ? "" : undefined}
              data-kept={index === kept() ? "" : undefined}
              data-divided={divided(index) ? "" : undefined}
            >
              <TabFace tab={tab()} />
            </Dynamic>
          )}
        </Index>
      </div>
      <Index each={withMenu()}>
        {(tab, index) => (
          <MenuTab
            items={
              index === withMenu().length - 1 && hidden().length > 0 ? [...more(), "separator", ...(tab().menu ?? [])] : (tab().menu ?? [])
            }
            current={tab().current}
          >
            <TabFace
              tab={index === withMenu().length - 1 ? { ...tab(), count: countWith(tab().count, hidden().length) } : tab()}
              base={index === withMenu().length - 1 ? tab().count : undefined}
            />
          </MenuTab>
        )}
      </Index>
      <Show when={withMenu().length === 0}>
        {/* marked, so a bar that measures its start's whole width leaves it out (see `Bar`); sent hidden while every
            tab has room, so the page's script can show it before the first paint (fold-prepaint.ts) */}
        <MenuTab items={more()} current={hidden().some((tab) => tab.current)} more hidden={hidden().length === 0}>
          <TabFace tab={{ label: t().more, count: `+${hidden().length}` }} />
        </MenuTab>
      </Show>
    </nav>
  );
};

// ── Path ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Where a page stands, in the start of its head instead of tabs: the places before it quiet, the page itself in 600.
 * Without room the places before the page shorten first, each down to its own width or 12 characters, whichever is
 * less; the page itself shortens last, with "…". When the places do not fit even so, they go into a "…" that opens them
 * as a menu: first the ones between the first place and the parent (from four places on), then all of them. The
 * server sends every place, shortened to its least, so a path with room never moves when the page comes alive; only a
 * path that has no room even so folds once, in the browser. On the phone the path gives way to the phone bar of the
 * shell, which names the page; its head stays only for a search.
 */
export type PathProps = { items: readonly { label: string; href?: string; onNavigate?: OnNavigate }[]; label: string };

/** How much of a path stands in "…": nothing, the places between the first one and the parent, or every place. */
type PathFold = 0 | 1 | 2;

export const Path = (incoming: PathProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const t = useUiMessages();
  // the server sends every place, shortened by the stylesheet; the browser folds only where even their least has no room
  const [level, setLevel] = createSignal<PathFold>(0);
  const last = () => props.items.length - 1;
  const folds = (index: number, at: PathFold = level()) => index < last() && (at === 2 || (at === 1 && index > 0 && index < last() - 1));
  let nav: HTMLElement | undefined;
  onMount(() => {
    if (!nav) return;
    // a length as it lays out in the type of the element it is for
    const width = (length: string, within: HTMLElement) => {
      const probe = document.createElement("span");
      probe.style.cssText = `position:absolute;visibility:hidden;width:${length}`;
      within.append(probe);
      const found = probe.offsetWidth;
      probe.remove();
      return found;
    };
    const measure = () => {
      if (!nav) return;
      const places = [...nav.querySelectorAll<HTMLElement>(":scope > .k2-path-step")];
      const current = nav.querySelector<HTMLElement>(":scope > b");
      if (places.length === 0 || !current) return setLevel(0);
      // each place at its least (its own width or 12 characters), the page at its own or the start's least
      // (`--k2-start-least`, the same least the bar's fold gives the start)
      const cap = width("12ch", places[0]!);
      const least = places.map((place) => Math.min(place.scrollWidth, cap));
      const page = Math.min(current.scrollWidth, width("var(--k2-start-least)", current));
      const more = nav.querySelector<HTMLElement>(":scope > .k2-path-fold")?.scrollWidth ?? 0;
      const chevron = current.previousElementSibling instanceof HTMLElement ? current.previousElementSibling.offsetWidth : 0;
      const step = chevron + 2 * (Number.parseFloat(getComputedStyle(nav).columnGap) || 0);
      const room = nav.clientWidth + 0.5;
      const sum = (widths: number[]) => widths.reduce((total, each) => total + each, 0);
      // the whole path, every place unfolded: where its room comes from its own width (a pane's head block, whose
      // grid gives the start the width of what it holds), it asks for this, so a path that folded unfolds again
      nav.style.setProperty(
        "--k2-path-whole",
        `${Math.ceil(sum(places.map((place) => place.scrollWidth)) + current.scrollWidth + places.length * step)}px`,
      );
      const next: PathFold =
        sum(least) + page + places.length * step <= room
          ? 0
          : places.length >= 3 && least[0]! + least.at(-1)! + more + page + 3 * step <= room
            ? 1
            : 2;
      // a place that has the focus and folds hands it to "…", which holds it now
      const focused = document.activeElement;
      const at = places.findIndex((place) => place === focused);
      const handsOver = at >= 0 && folds(at, next) && !folds(at);
      setLevel(next);
      if (handsOver) nav.querySelector<HTMLElement>(":scope > .k2-path-fold .k2-btn")?.focus();
    };
    let frame = 0;
    const later = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    measure();
    // the room, and the words of every place (a late font, new labels) change what fits
    const sizes = new ResizeObserver(later);
    const watch = () => {
      if (!nav) return;
      sizes.disconnect();
      sizes.observe(nav);
      for (const part of nav.querySelectorAll(":scope > .k2-path-step, :scope > b")) sizes.observe(part);
    };
    watch();
    document.fonts?.addEventListener("loadingdone", later);
    createEffect(
      on(
        () => props.items.map((item) => item.label).join("\u0000"),
        () => {
          watch();
          later();
        },
        { defer: true },
      ),
    );
    onCleanup(() => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      document.fonts?.removeEventListener("loadingdone", later);
    });
  });
  // The least of the whole path, from its words alone, so the server's page and the live one keep the same: each place
  // at most 12 characters, the page at most 16 (`--k2-start-least`), a chevron and two gaps between each two. Beside a
  // title in a bar's start, the title gives way until the path has this.
  const least = () => {
    const chars = props.items.reduce(
      (sum, item, index) => sum + Math.min(item.label.length, index === props.items.length - 1 ? 16 : 12),
      0,
    );
    return `calc(${chars}ch + ${Math.max(0, props.items.length - 1) * 30}px)`;
  };
  const fold = (): MenuEntry[] =>
    props.items
      .filter((_, index) => folds(index))
      .map((item) =>
        item.href !== undefined
          ? { label: item.label, href: item.href, onNavigate: item.onNavigate }
          : { label: item.label, disabled: true },
      );
  return (
    <nav
      ref={nav}
      class="k2-path"
      data-k2-part="Path"
      data-fold={level()}
      aria-label={props.label}
      style={custom({ "--k2-path-least": least() })}
    >
      <For each={props.items}>
        {(item, index) => {
          const away = () => folds(index());
          return (
            <>
              <Show when={index() > 0}>
                <Icon name="chevron-right" />
              </Show>
              <Show
                when={index() === last()}
                fallback={
                  <Show
                    when={item.href !== undefined}
                    fallback={
                      <span class="k2-path-step" data-folded={away() ? "" : undefined}>
                        {item.label}
                      </span>
                    }
                  >
                    <Link
                      class="k2-path-step"
                      href={item.href ?? ""}
                      onNavigate={item.onNavigate}
                      data-folded={away() ? "" : undefined}
                      tabIndex={away() ? -1 : undefined}
                    >
                      {item.label}
                    </Link>
                  </Show>
                }
              >
                <b aria-current="page">{item.label}</b>
              </Show>
              {/* "…" stands after the first place, where it is laid out also while nothing folds, so the path can measure
                  it; it shows only while it holds places */}
              <Show when={index() === 0 && props.items.length > 1}>
                <Icon name="chevron-right" />
                <span class="k2-path-fold">
                  <Menu variant="text" icon="dots" label={t().morePlaces} items={fold()} />
                </span>
              </Show>
            </>
          );
        }}
      </For>
    </nav>
  );
};

// ── StatusRow ────────────────────────────────────────────────────────────────────────────────────────────────────

/** A fact beside the lead: words before and after, the value itself in 600 (leave it out for words alone, such as "paused"). */
export type StatusFact = {
  /** The number's target; omit for state words or a target already on this page. */
  href?: string;
  onNavigate?: OnNavigate;
  /** Words before the value, such as "Next sync". */
  before?: string;
  /** The value itself, in 600. */
  value?: string | number;
  /** Words after the value, such as "today". */
  after?: string;
};

/** One shortcut a `StatusRow` names: its keycaps (one combination or several, such as ↑ and ↓) and their deed. */
export type StatusShortcut = { keys: MenuKeys | readonly MenuKeys[]; label: string };

export type StatusRowProps = {
  /** The lead's target. A lead with a status stays a state and ignores this link. */
  href?: string;
  onNavigate?: OnNavigate;
  /**
   * The one main statement, such as "Synced 09:42". The number of entries belongs on the tab or in the sidebar, not
   * here. Where the lead does not fit before the filters it is cut with "…", so it never runs under them; with two
   * filters that fold to their symbols, about a word stays down to a row of 320 px. The whole statement stays as a hint
   * on hover, always, also where it is not cut: one plain `title`, the same in the server's markup, with nothing
   * measured in the browser.
   */
  lead: string;
  /**
   * The state of what the statement sums up, such as all sources up to date or two that fail: its sign before the lead
   * in its colour, a check for ok, a circle with "!" for waiting, a triangle for wrong. The lead says it in words; the
   * sign repeats it at a glance, so it is not read twice.
   */
  status?: Status;
  /**
   * The results refresh in place, such as after a filter changed: `true` shows a quiet turning mark after the lead
   * while the old entries stay, and assistive technology hears "Wird geladen…". Pass `false` while nothing loads, so
   * the mark's place of 16 px stays and nothing moves when it comes and goes; leave it out where the row never
   * refreshes.
   */
  loading?: boolean;
  /**
   * Facts after the lead. They share the room before the filters with the lead, each up to its own width:
   * beside a short lead they take all the rest (without filters, the row's room); beside a long lead they keep their
   * width and the lead is cut with "…"; where both are long the lead keeps 40 % and the later figures give way, whole,
   * so the filters keep their words and no figure runs under them. Below 600 px (the phone, a list beside its detail)
   * the lead comes first: it stands whole where the row holds it and the figures take what it leaves, in the row's one
   * line, whole (the row keeps its 52 px). Put what must stay in `lead`.
   */
  facts?: readonly StatusFact[];
  /**
   * The keys of the column, each as keycaps with its deed in a quiet word, such as
   * `{ keys: [menuKeys("arrowup"), menuKeys("arrowdown")], label: "Wählen" }`: at the end of the statement, before the
   * filters. They take only what the lead and the figures leave, on one line; where not all fit, the later ones give
   * way, whole. A touch screen without a pointer that hovers does not show them (the stylesheet alone, so the server's
   * page is the same and nothing moves). `menuKeys` brings the keycaps' code along, so a row without them loads none.
   */
  shortcuts?: readonly StatusShortcut[];
  /**
   * Tinted chips that belong to the statement, such as an exception: `<Chip status="bad">1 ohne Zugriff</Chip>`
   * (rule 2). They stand after the lead. In a row of 600 px and more they keep their width while the lead is cut with
   * "…", and give way whole, the later ones first, only where about a word of the lead would no longer fit beside them.
   * In a narrower row (the phone, a list beside its detail) the lead stays whole, cut only where it is longer than the
   * row: the chips that do not fit beside it take a line of their own under it, and the row grows by that line. A chip
   * that must never leave belongs in `lead` itself. Chips only, no buttons or links: a chip that gave way is out of sight
   * but still in the page, so a control there would still take the focus. `cond && <Chip …/>` is fine: a place that
   * holds only `false`, `null` or `undefined` draws nothing.
   */
  marks?: JSX.Element;
  /** A box at the start that selects all entries. */
  select?: { label: string; checked?: boolean | "mixed"; onChange?: (checked: boolean) => void };
  /**
   * Filters or a segment at the end; on the phone they stay in the row: what has no room folds into one "+n" menu.
   * They keep their words while the lead gives way; in a row narrower than 600 px a button with a symbol keeps only
   * the symbol, and its words stay its name. Give each one a symbol, so it can fold; a toggle is a `Button pressed`
   * with an `icon`, which folds, not a switch.
   */
  filters?: JSX.Element;
  /**
   * While entries are selected the row becomes the bar of what can be done with them (rule 6): the count, the
   * actions, and the way out. The count is never cut; actions without room go whole into a "…" menu from the end,
   * right after the last one in sight (the bar's fold), and the way out stays at the end of the bar. While the pane's
   * `UnsavedBar` shows, the pane's `SelectionBar` puts what is chosen here by itself: one floating bar at a time.
   */
  selection?: StatusSelection;
};

/**
 * Whether resolved children hold anything to draw: `cond && <Chip/>` passes `false` while the condition is off, and a
 * place holding only `false`, `null` or `undefined` must draw no group, so nothing moves when it comes or goes.
 */
const holdsContent = (resolved: ChildrenReturn) =>
  resolved.toArray().some((child) => child != null && typeof child !== "boolean" && child !== "");

/** The sign of a status row's state; the same as a tile's figure brings. */
const statusSign: Record<Status, string> = { ok: "circle-check", warn: "alert-circle", bad: "alert-triangle" };

/** The status row of a pane (52 px): the one lead statement, its loading mark, facts, filters on the right. */

export const StatusRow = (incoming: StatusRowProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  useStatusToolbar();
  const t = useUiMessages();
  // Made once and kept while entries are chosen (hidden and inert then, not removed), so a filter keeps what it holds
  // (a pressed toggle, words typed) and a page the server sent with a selection already holds them as it comes alive.
  const filters = resolveChildren(() => props.filters);
  const marks = resolveChildren(() => props.marks);
  // The bar's fold watches the row while entries are selected (the actions without room fold into "…" from the end,
  // the way out never), and on the phone (the end that has no room beside the shortened lead folds into one "+n",
  // the last first, which opens what it holds as a menu: a pressed chip is an entry with a check). Wider and without
  // a selection, nothing folds. None on the server's page.
  let bar: HTMLDivElement | undefined;
  const [folded, setFolded] = createSignal<readonly MenuItem[]>([]);
  const [phone, setPhone] = createSignal(false);
  onMount(() => {
    const query = matchMedia("not all and (min-width: 1024px)");
    const follow = () => setPhone(query.matches);
    follow();
    query.addEventListener("change", follow);
    onCleanup(() => query.removeEventListener("change", follow));
  });
  // the pane's SelectionBar gives way to its UnsavedBar and hands what is chosen to this row
  const float = useContext(PaneFloatContext);
  const selection = createMemo(() => props.selection ?? (float?.unsaved() ? float.selection() : undefined));
  const selecting = createMemo(() => selection() !== undefined);
  createEffect(() => {
    // both are read, so the fold starts again on the row's other end when a selection begins or ends
    const watch = selecting();
    const narrow = phone();
    if (!bar || !(watch || narrow)) return;
    const fold = watchFold(bar, (entries) => setFolded(entries));
    // measured: the deeds of a selection may now take the focus (until then those without room stood out of sight)
    bar.querySelector(":scope > .k2-bar-end > .k2-status-acts")?.removeAttribute("inert");
    onCleanup(() => {
      fold.stop();
      setFolded([]);
    });
  });
  // A part of the selection that had the focus goes with the selection: its box ("all") hands the focus to the row's
  // box, a deed to the row's first filter in sight; without either the row takes it, never the page.
  let focused: "box" | "deed" | undefined;
  createEffect(
    on(
      selecting,
      (now) => {
        const part = focused;
        if (now || !bar || !part) return;
        focused = undefined;
        if (document.activeElement && document.activeElement !== document.body) return;
        const inSight = (element: HTMLElement) => element.getClientRects().length > 0 && !element.closest("[inert], [hidden]");
        const takes = (element: HTMLElement) => {
          element.focus();
          return document.activeElement === element;
        };
        const boxes = part === "box" ? [...bar.querySelectorAll<HTMLElement>(":scope > .k2-bar-start input[type='checkbox']")] : [];
        const filters = [
          ...bar.querySelectorAll<HTMLElement>(
            ":scope > .k2-bar-end :is(button, a[href], input, select, textarea, [tabindex]):not([tabindex='-1'], :disabled)",
          ),
        ];
        if ([...boxes, ...filters].filter(inSight).some(takes)) return;
        bar.tabIndex = -1;
        bar.focus();
      },
      { defer: true },
    ),
  );
  // The row without a selection: its filters and marks are the ones made above.
  const Plain = () => {
    return (
      <>
        <div class="k2-bar-start">
          <Show when={props.select}>
            {(select) => <MarkCheck label={select().label} checked={select().checked} onChange={select().onChange} />}
          </Show>
          <Show when={props.status}>
            {(status) => (
              <span class="k2-status-sign" data-status={status()}>
                <Icon name={statusSign[status()]} />
              </span>
            )}
          </Show>
          {/* where the lead is cut with "…", its whole statement stays as a hint on hover */}
          <span class="k2-status-lead" title={props.lead}>
            <Show when={props.href !== undefined && !props.status} fallback={props.lead}>
              <Dynamic component={linkOr(props.href, "span")} class="k2-number-link" href={props.href} onNavigate={props.onNavigate}>
                <span class="k2-number-link-value">{props.lead}</span>
                <span aria-hidden="true">›</span>
              </Dynamic>
            </Show>
          </span>
          {/* the place of the loading mark is there while the row can refresh, so the mark moves nothing */}
          <Show when={props.loading !== undefined}>
            <span class="k2-status-busy" role="status">
              <Show when={props.loading}>
                <Icon name="loader-2" />
                <span class="k2-hidden-text">{t().loading}</span>
              </Show>
            </span>
          </Show>
          <Show when={holdsContent(marks)}>
            <span class="k2-status-marks">{marks()}</span>
          </Show>
          <Show when={props.facts?.length}>
            <span class="k2-status-facts">
              <For each={props.facts}>
                {(fact) => (
                  <span
                    class="k2-fact"
                    ref={(element) => {
                      onMount(() => {
                        if (fact.href === undefined) return;
                        const parent = element.parentElement!;
                        let frame = 0;
                        const measure = () => {
                          frame = 0;
                          const box = element.getBoundingClientRect();
                          const limit = parent.getBoundingClientRect();
                          element.inert = box.top >= limit.bottom - 1;
                        };
                        const later = () => {
                          frame ||= requestAnimationFrame(measure);
                        };
                        const sizes = new ResizeObserver(later);
                        sizes.observe(parent);
                        sizes.observe(element);
                        measure();
                        onCleanup(() => {
                          cancelAnimationFrame(frame);
                          sizes.disconnect();
                        });
                      });
                    }}
                  >
                    {fact.before ?? ""}
                    {fact.before && fact.value !== undefined ? " " : ""}
                    <Show when={fact.value !== undefined}>
                      <b>
                        <Show when={fact.href !== undefined} fallback={fact.value}>
                          <Dynamic
                            component={linkOr(fact.href, "span")}
                            class="k2-number-link"
                            href={fact.href}
                            onNavigate={fact.onNavigate}
                            aria-label={[fact.before, fact.value, fact.after].filter((word) => word !== undefined).join(" ")}
                          >
                            <span class="k2-number-link-value">{fact.value}</span>
                            <span aria-hidden="true">›</span>
                          </Dynamic>
                        </Show>
                      </b>
                    </Show>
                    {fact.after ? ` ${fact.after}` : ""}
                  </span>
                )}
              </For>
            </span>
          </Show>
          <Show when={props.shortcuts?.length}>
            <span class="k2-status-keys">
              <For each={props.shortcuts}>
                {(shortcut) => (
                  <span class="k2-status-key">
                    <For each={[shortcut.keys].flat()}>{(keys) => keys.Caps()}</For>
                    {shortcut.label}
                  </span>
                )}
              </For>
            </span>
          </Show>
        </div>
        <Show when={holdsContent(filters)}>
          <div class="k2-bar-end">
            {filters()}
            <Show when={folded().length > 0}>
              <span class="k2-bar-fold">
                <Menu items={folded()}>
                  <span aria-hidden="true">+{folded().length}</span>
                  <span class="k2-hidden-text">{t().moreFilters({ count: folded().length })}</span>
                </Menu>
              </span>
            </Show>
          </div>
        </Show>
      </>
    );
  };
  return (
    <div
      class="k2-bar"
      data-k2-part="StatusRow"
      data-status-row=""
      data-selecting={selection() ? "" : undefined}
      ref={bar}
      onFocusIn={(event) => {
        const target = event.target instanceof Element && bar?.hasAttribute("data-selecting") ? event.target : null;
        focused = !target
          ? undefined
          : target.matches(".k2-bar-start input[type='checkbox']")
            ? "box"
            : target.closest(".k2-status-acts, .k2-status-clear, .k2-bar-fold")
              ? "deed"
              : undefined;
      }}
    >
      <Show when={selection()} fallback={<Plain />}>
        {(selection) => (
          <>
            <div class="k2-bar-start">
              <Show when={props.select}>
                {(select) => <MarkCheck label={select().label} checked={select().checked} onChange={select().onChange} />}
              </Show>
              <span class="k2-status-lead" aria-live="polite">
                {selection().count}
              </span>
            </div>
            {/* the actions fold from the end into "…" where they have no room (the bar's fold), the way out never; in a
                narrow column they keep only their symbols first, the way out its ×; the words stay their names */}
            <div class="k2-bar-end">
              {/* laid out as its contents; before the first fit it shows only the actions with room (v2.css), and none
                  of them takes the focus until then: one that wrapped out of sight would be reached */}
              <span class="k2-status-acts" inert>
                <Index each={selection().actions}>{(action) => <ActionButton action={action()} />}</Index>
              </span>
              <Show when={folded().length > 0}>
                <span class="k2-bar-fold">
                  <Menu items={selection().menu?.(folded()) ?? folded()} />
                </span>
              </Show>
              <span class="k2-status-clear" data-closes="">
                <ActionButton action={{ icon: "x", ...selection().clear }} variant="text" />
              </span>
            </div>
            <SelectionHints bar={() => bar} />
            {/* the row's filters and marks, kept while the selection stands */}
            <div class="k2-status-held" hidden inert>
              {marks()}
              {filters()}
            </div>
          </>
        )}
      </Show>
    </div>
  );
};

// One tooltip for the whole selection. CSS keeps the accessible label in the button
// even when it shrinks to one pixel. Wrapping each action would break the fold.
const SelectionHints = (props: { bar: () => HTMLElement | undefined }) => {
  const [hint, setHint] = createSignal("");
  const tip = useTip(() => ({ onPayloadChange: (value) => setHint(String(value)) }), "visual");
  onMount(() => {
    const bar = props.bar();
    const end = bar?.querySelector(":scope > .k2-bar-end");
    if (!bar || !end) return;
    const bound = new Map<HTMLElement, { name: string; release: () => void }>();
    const update = () => {
      const current = new Map<HTMLElement, string>();
      for (const button of end.querySelectorAll<HTMLElement>(":is(.k2-status-acts, .k2-status-clear, .k2-bar-fold) > .k2-btn")) {
        const label = button.querySelector<HTMLElement>(":scope > .k2-btn-label");
        if (button.hasAttribute("aria-description") || (label && label.offsetWidth !== 1)) continue;
        const name = button.getAttribute("aria-label") ?? label?.textContent;
        if (name) current.set(button, name);
      }
      for (const [button, entry] of bound) {
        if (current.get(button) === entry.name) continue;
        entry.release();
        bound.delete(button);
      }
      for (const [button, name] of current) {
        if (!bound.has(button)) bound.set(button, { name, release: tip.bindTrigger(button, name) });
      }
    };
    const size = new ResizeObserver(update);
    size.observe(bar);
    const changes = new MutationObserver(update);
    changes.observe(end, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-label", "aria-description", "data-k2-folded"],
    });
    onCleanup(() => {
      changes.disconnect();
      size.disconnect();
      for (const entry of bound.values()) entry.release();
    });
  });
  return (
    <tip.Popup class="k2-tip" data-k2-part="Popover" side="top" sideOffset={6} collisionPadding={8}>
      {hint()}
    </tip.Popup>
  );
};

// ── Notice ───────────────────────────────────────────────────────────────────────────────────────────────────────

type NoticeBase = {
  /**
   * What it is: a calm hint or a note of a person (`note`), words to read that are no warning such as an internal note
   * (`neutral`; both on the quiet grey ground with a sign in the ink of the words), a summary by AI, something wrong,
   * something waiting (`warn`, the one warm tone).
   */
  tone: "note" | "neutral" | "ai" | "bad" | "warn";
  /**
   * A symbol other than the one of the tone, such as a pin for a pinned note; `false` for none, such as an internal note
   * whose title says what it is: its words then start at the notice's inner edge.
   */
  icon?: string | false;
  /** A short title; the text then runs under it across the full width. */
  title?: string;
  /** Quiet words after the title: who and when. */
  meta?: string;
  /** The sentence and its consequence: what is the matter, and what follows from it. */
  children: JSX.Element;
  /**
   * @deprecated A notice is always a band from line to line: its tint from edge to edge, its words on the text edge,
   * no frame and no line of its own. `inset` changes nothing.
   */
  inset?: boolean;
  /**
   * `false` for a problem that is already there when the page loads, such as a record that stands in error: a `bad`
   * notice then reads as a note and is not announced as an alert. By default a `bad` notice is an alert, so a problem
   * that arrives while a person works is read out at once.
   */
  announce?: boolean;
};

/**
 * At most two deeds at the end: two quiet text buttons, or the one thing to do and one quiet deed beside it. A state
 * with more ways out takes up to four `deeds` on a line of their own under the words instead.
 */
export type NoticeProps = NoticeBase &
  (
    | {
        /** Text buttons at the end; at most two. */
        actions?: TwoActions;
        primary?: undefined;
      }
    | {
        /** One quiet text button before the primary deed. */
        actions?: readonly [Action];
        /**
         * The one thing to do, such as "Neu laden" when the page is offline: a framed button at the end, after the
         * quiet deed. It is no primary of the page; the page keeps its own one.
         */
        primary: Action;
      }
  ) & {
    /**
     * Up to four deeds for a state with several ways out, such as a copy that a device could not save ("Erneut
     * versuchen", "In diesem Tab bearbeiten", "Text kopieren", "Verwerfen"): on a line of their own under the words, on
     * their edge, all of one size; the first is framed (the one thing to do), the others quiet. They wrap, two to a
     * line on a phone. The notice then has as much room above and below as at its side. With them, `actions` and
     * `primary` do not show.
     */
    deeds?: FourActions;
  };

const toneIcon = { note: "note", neutral: "info-circle", ai: "sparkles", bad: "alert-circle", warn: "alert-triangle" } as const;

let warnedDeedsBeside = false;

/** A deed without the symbol its notice already shows as its sign, so the sign stands once. */
const withoutSign = (action: Action, sign: string | false): Action => (action.icon === sign ? { ...action, icon: undefined } : action);

/** A band with a sign, a sentence and its consequence, and at most two deeds (or four under it). The tint is its edge. */
export const Notice = (props: NoticeProps) => {
  // Read the caller's getter in one owning computation; a child must not re-read cleared failure state during disposal.
  const actions = createMemo((): readonly Action[] => props.actions ?? []);
  const deeds = createMemo((): readonly Action[] => props.deeds ?? []);
  const sign = () => (props.icon === false ? false : props.icon || toneIcon[props.tone]);
  if (DEV)
    createEffect(() => {
      if (warnedDeedsBeside || !deeds().length || !(actions().length || props.primary)) return;
      warnedDeedsBeside = true;
      console.warn("Notice: `deeds` replace `actions` and `primary`; give the notice one of them. The deeds show, the others do not.");
    });
  return (
    <div
      class="k2-notice"
      data-k2-part="Notice"
      data-tone={props.tone}
      data-title={props.title ? "" : undefined}
      data-bare={props.icon === false ? "" : undefined}
      data-deeds={deeds().length ? "" : undefined}
      role={props.tone === "bad" && props.announce !== false ? "alert" : "note"}
    >
      <Show when={sign()}>{(name) => <Icon name={name()} />}</Show>
      <Show when={props.title}>
        <span class="k2-notice-title">
          {props.title}
          <Show when={props.meta}>
            {" "}
            <span class="k2-notice-meta">· {props.meta}</span>
          </Show>
        </span>
      </Show>
      <span class="k2-notice-text">{props.children}</span>
      <Show when={deeds().length}>
        <span class="k2-notice-deeds">
          <For each={deeds().map((deed) => deed.label)}>
            {(_, index) => {
              const deed = createMemo<Action>(
                (previous) => deeds()[index()] ?? previous,
                untrack(() => deeds()[index()]!),
              );
              // a long name wraps to two lines; one longer still ends in "…" and keeps its whole name as its title
              return <ActionButton action={withoutSign(deed(), sign())} variant={index() === 0 ? "secondary" : "text"} titled />;
            }}
          </For>
        </span>
      </Show>
      <Show when={!deeds().length && (actions().length || props.primary)}>
        <span class="k2-notice-end">
          {/* A deed keeps its words while busy: key those, so rebuilt action data keeps focus and a reorder cannot give it to another deed. */}
          <For each={actions().map((action) => action.label)}>
            {(_, index) => {
              // A shrinking list keeps this deed's last value until For disposes it, never another read of the caller.
              const action = createMemo<Action>(
                (previous) => actions()[index()] ?? previous,
                untrack(() => actions()[index()]!),
              );
              return <ActionButton action={withoutSign(action(), sign())} variant="text" />;
            }}
          </For>
          <Show when={props.primary}>{(primary) => <ActionButton action={withoutSign(primary(), sign())} variant="secondary" />}</Show>
        </span>
      </Show>
    </div>
  );
};

// ── Digest ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type DigestEntry = {
  /** A Tabler icon for the kind of thing. */
  icon: string;
  /** The data colour of its area. */
  color?: string;
  /** A short date, such as "17. Nov.". */
  date: string;
  /** The number or name of the thing. */
  title: string;
  /** Its state: a symbol and a word. */
  state: { icon: string; label: string; tone?: Status };
  /** One sentence about it; `<Text weight="strong">` stresses a word. */
  text: JSX.Element;
  /** The page of the thing: its number becomes a link. */
  href?: string;
};

/** One thing a person (or a form, a workflow) did: who, a sentence, where and when. */
export type ActivityEntry = {
  /** A stable identity holds disclosure state and focus when refreshing or prepending a page. */
  id?: string;
  /** A dot by default. Choose a symbol for different kinds of events, or a face for a person. */
  icon?: string;
  person?: Person;
  /** A symbol on the corner of the person's picture, as `Avatar badge`, such as `key` when a key of the person acted. */
  badge?: string;
  /**
   * Name before the time in a timeline, otherwise before the sentence. Use null for an automatic event and omit to show no
   * actor. It can hold emphasis, such as a person who stands out before the key that acted.
   */
  actor?: JSX.Element;
  /** A spoken label for a meaningful symbol, for example a failed operation. */
  iconLabel?: string;
  tone?: Status;
  /** A sentence that can include emphasis and links. Keep important information in this line. */
  text: JSX.Element;
  /** The time in the reader's locale. Pass the original ISO value as `at` when available. */
  time: string;
  at?: string;
  place?: string;
  /** Extra visible information, such as a file size. */
  description?: JSX.Element;
  /** Where the event came from, such as `<Chip yours>Web</Chip>`: a small round before the time at the end of a wide line. */
  tag?: JSX.Element;
  /** The number of grouped events, before the arrow. */
  count?: number;
  /** Supply only when there is more to show. The body mounts on expansion. */
  detail?: () => JSX.Element;
  /** Control expansion for rows that leave the viewport in a virtual list. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** A current version, for example. Its disclosure button announces this state. */
  current?: boolean;
  /** For restoring focus after an update replaces the active event. */
  toggleRef?: (button: HTMLButtonElement) => void;
  selected?: boolean;
  /** An independent action such as a download, outside the disclosure button. */
  end?: JSX.Element;
  onOpen?: () => void;
  /** The page of the thing that changed: the sentence becomes the link … */
  href?: string;
  /** … which opens in place on a plain click, while it still opens in a new tab (see `OnNavigate`). */
  onNavigate?: OnNavigate;
};

export type DigestProps =
  | {
      /** The dated entries, newest first. */
      items: readonly DigestEntry[];
      activity?: never;
      timeline?: never;
      day?: never;
      children?: never;
      /** The name of the list, for assistive technology. */
      label?: string;
    }
  | {
      items?: never;
      /** What happened, newest first. Wide lists put the metadata at the end of the row. */
      activity: readonly ActivityEntry[];
      /**
       * Connect compact markers. The actor, the time and an optional place stand below the sentence, and from 700 px at the
       * end of its line. Emphasize the object in `text`.
       */
      timeline?: boolean;
      /**
       * The day over the entries, such as "Heute": quiet, without a line. A history by days is one Digest per day; the day
       * also names the list when it has no `label`.
       */
      day?: string;
      children?: never;
      /** The name of the list, for assistive technology. */
      label?: string;
    }
  | {
      items?: never;
      activity?: never;
      timeline?: never;
      day?: never;
      /** Plain `Row`s whose second line is a sentence, instead of dated entries. */
      children: JSX.Element;
      /** The name of the list, for assistive technology. */
      label?: string;
    };

/**
 * A short list of dated records, plain rows or a history. A full history can use one Digest per day.
 * A virtual feed renders Digest.Event for each visible event.
 */
const DigestList = (props: DigestProps) => {
  // the entries hold JSX (their sentence): made once, here
  const items = createMemo(() => props.items);
  const activity = createMemo(() => props.activity);
  return (
    <div
      class="k2-list k2-digest"
      data-k2-part="Digest"
      role="list"
      aria-label={props.label ?? props.day}
      data-timeline={activity() && props.timeline ? "" : undefined}
    >
      <Show when={props.day}>{(day) => <ListGroup label={day()} />}</Show>
      <Show when={activity()}>
        {(list) => (
          <For each={list().map((entry) => entry.id ?? entry)}>
            {(_, index) => <DigestEvent entry={list()[index()]!} timeline={props.timeline} connected={index() < list().length - 1} />}
          </For>
        )}
      </Show>
      <Show when={items()} fallback={activity() ? undefined : props.children}>
        {(list) => (
          <For each={list()}>
            {(entry) => (
              <div
                class="k2-row"
                data-k2-part="Digest.Entry"
                data-lead=""
                data-digest=""
                data-open={entry.href !== undefined ? "" : undefined}
                role="listitem"
                style={custom({ "--k2-c": entry.color })}
              >
                <span class="k2-row-lead">
                  <Icon name={entry.icon} />
                </span>
                <span class="k2-digest-date">{entry.date}</span>
                <span class="k2-row-l1">
                  <RowOpen href={entry.href}>{entry.title}</RowOpen>
                </span>
                <span class="k2-digest-state">
                  <Icon name={entry.state.icon} tone={entry.state.tone} />
                  {entry.state.label}
                </span>
                <span class="k2-digest-text">{entry.text}</span>
                <Show when={entry.href !== undefined}>
                  <i class="ti ti-chevron-right k2-icon k2-digest-go" aria-hidden="true" />
                </Show>
              </div>
            )}
          </For>
        )}
      </Show>
    </div>
  );
};

/** A single activity. `timeline` uses the same layout as a Digest timeline. Use `connected` when the next
 * row belongs to this group. `virtual` lets VirtualList own the list semantics and its slot. */
const DigestEvent = (props: { entry: ActivityEntry; connected?: boolean; timeline?: boolean; virtual?: boolean }) => {
  // The object can contain JSX. Read it once under the component owner, including for later button clicks.
  let node: HTMLDivElement | undefined;
  const event = createMemo((before?: ActivityEntry) => {
    const next = props.entry;
    if (node && next.id !== undefined && before?.id === next.id) keepEventFocus(node);
    return next;
  });
  const t = useUiMessages();
  const [expanded, setExpanded] = createSignal(false);
  const titleId = createUniqueId();
  const bodyId = createUniqueId();
  const timeId = () => (props.timeline || props.virtual ? bodyId + "-time" : undefined);
  const joined = () => props.timeline ?? !event().person;
  const open = () => !!event().detail && (event().open ?? expanded());
  const toggle = () => {
    const next = !open();
    setExpanded(next);
    event().onOpenChange?.(next);
  };
  createEffect(() => {
    if (props.timeline && open() && node) noteOpened(node);
  });
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape from a control inside the detail returns focus to its disclosure button.
    <div
      class="k2-event"
      ref={node}
      data-virtual-event={props.virtual ? "" : undefined}
      role={props.virtual ? undefined : "listitem"}
      data-k2-part="Digest.Entry"
      data-face={event().person ? "" : undefined}
      data-timeline={props.timeline ? "" : undefined}
      data-connected={joined() && props.connected ? "" : undefined}
      data-link-next={joined() && props.connected === undefined ? "" : undefined}
      data-tagged={event().tag ? "" : undefined}
      data-current={event().current ? "" : undefined}
      data-selected={event().selected ? "" : undefined}
      on:keydown={(e) => {
        if (e.key === "Escape" && props.timeline && open()) holdEscape(e.currentTarget);
      }}
      onKeyDown={(e) => {
        if (!props.timeline || !open() || !escapeLeft(e, e.currentTarget)) return;
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.querySelector<HTMLButtonElement>(":scope > .k2-row > .k2-event-toggle")?.focus({ preventScroll: true });
        toggle();
      }}
    >
      <div
        class="k2-row"
        data-lead=""
        data-activity=""
        data-selected={event().selected ? "" : undefined}
        data-expandable={event().detail ? "" : undefined}
        data-time-only={!props.timeline && !event().tag && !event().end && event().count === undefined && !event().person ? "" : undefined}
        data-open={event().href !== undefined || event().onOpen ? "" : undefined}
      >
        <span class="k2-row-lead">
          <Show
            when={event().person}
            fallback={
              <Show when={event().icon} fallback={<span class="k2-event-dot" aria-hidden="true" />}>
                {(icon) => <Icon name={icon()} tone={event().tone} label={event().iconLabel} />}
              </Show>
            }
          >
            {(person) => <Avatar {...person()} badge={event().badge} decorative={event().actor !== undefined} />}
          </Show>
        </span>
        <div class="k2-row-l1" id={titleId}>
          <Show when={!props.timeline && event().actor !== undefined}>{event().actor ?? t().automatic} · </Show>
          <RowOpen
            href={event().href}
            current={event().current}
            describedBy={timeId()}
            onNavigate={event().onNavigate}
            onOpen={event().onOpen}
          >
            {event().text}
          </RowOpen>
          <Show when={event().description}>{(description) => <div class="k2-event-description">{description()}</div>}</Show>
        </div>
        <Show when={event().detail}>
          <button
            type="button"
            class="k2-event-toggle"
            ref={(button) => event().toggleRef?.(button)}
            aria-current={event().current ? "true" : undefined}
            aria-labelledby={titleId}
            aria-describedby={timeId()}
            aria-expanded={open()}
            aria-controls={open() ? bodyId : undefined}
            onClick={toggle}
          />
        </Show>
        <div class="k2-row-l2">
          <Show when={event().detail}>
            <span class="k2-event-cue" aria-hidden="true">
              {event().count}
              <Icon name={open() ? "chevron-up" : "chevron-down"} />
            </span>
          </Show>
          {event().tag}
          <span class="k2-event-time" id={timeId()}>
            <Show when={props.timeline && event().actor !== undefined}>
              <span class="k2-event-actor">{event().actor ?? t().automatic}</span>
              {" · "}
            </Show>
            <Show when={event().at} fallback={<span>{event().time}</span>}>
              {(at) => <time datetime={at()}>{event().time}</time>}
            </Show>
            <Show when={event().place}>{(place) => <span class="k2-event-place">{` · ${place()}`}</span>}</Show>
          </span>
          <Show when={event().end}>{(end) => <span class="k2-event-end">{end()}</span>}</Show>
        </div>
      </div>
      <Show when={open()}>
        <div class="k2-event-detail" id={bodyId}>
          {event().detail?.()}
        </div>
      </Show>
    </div>
  );
};

export const Digest = /* @__PURE__ */ Object.assign(DigestList, { Event: DigestEvent });

// ── Steps ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type Step = {
  /** The name of the step, such as "Angekommen". */
  label: string;
  /** A quiet line under the step, such as a date or "10 von 18". */
  meta?: string;
  /** Makes `meta` a link, such as a document number that opens the document ("AB-2611-00004"). */
  href?: string;
  /** Opens `href` in place, where the app does that. */
  onNavigate?: OnNavigate;
} & (
  | {
      /**
       * Done (grey with a tick), the one running now (a blue ring), still to come (empty). For a run of a workflow,
       * where a step fails and the steps after it do not happen: failed (red with a cross) and skipped (a quiet dash,
       * its words quiet).
       */
      state: "done" | "now" | "next" | "failed" | "skipped";
      reason?: never;
      share?: never;
    }
  | {
      /**
       * Partly done, such as a part payment or 12 of 30 articles listed: the running step, its blue ring holding a blue
       * pie filled to `share`. Say how much in `meta` ("312,00 von 412,00 €", "12 von 30 Artikeln"); assistive
       * technology hears "partly done" and the words of `meta`. The first `now` or `partial` step is the current one; a
       * part that follows a part is joined to it by a dashed line.
       */
      state: "partial";
      /**
       * The part done, from 0 to 1, such as `12 / 30`; values outside are held at 0 or 1, and without it the pie is
       * half full. The way does not count for you: when all is done, the step is `done`.
       */
      share?: number;
      reason?: never;
    }
  | {
      /**
       * Late or overdue: an amber warning instead of a completion tick. Ended: the way stopped here and goes no
       * further, such as a cancelled or refused delivery (a dark ring with a square); leave out the steps it never
       * reaches.
       */
      state: "late" | "ended";
      share?: never;
      /**
       * In words: why it is late, such as "14 days overdue", or how it ended and by whom, such as "Storniert von der
       * Kundin am 2. Sep.". Visible and read by assistive technology.
       */
      reason: string;
    }
);

/**
 * A way of a few steps: done grey, running blue (partly done: with a pie filled to its share), next empty, late amber
 * and ended dark, both with their reason in words; in a run, failed red and skipped quiet.
 */
export type StepsProps = {
  /** The steps in their order. */
  items: readonly Step[];
  /** The name of the way, such as "Weg der Einlieferung", for assistive technology. */
  label: string;
  /**
   * The way runs down at every width, each step's `meta` (a time, "2,3 s · Vorlage Rechnung") on a quiet line under
   * its words: the steps of a run. Without it the way runs across where every step's words stand whole on one line in
   * its column, and runs down where they do not (a narrow column, the phone): each step's dot, words and `meta` on one
   * row.
   */
  vertical?: boolean;
};

/** A partly done step's share as the pie's fill, held to 0 … 1; none (the CSS's half) without a finite share. */
const stepShare = (step: Step): string | undefined =>
  step.state === "partial" && step.share !== undefined && Number.isFinite(step.share)
    ? String(Math.min(1, Math.max(0, step.share)))
    : undefined;

export const Steps = (props: StepsProps) => {
  const t = useStepsMessages();
  // the current step: the first running one, partly done or not; a part that follows it is not current
  const current = () => props.items.findIndex((step) => step.state === "now" || step.state === "partial");
  // Across or down by what fits (`measureSteps`): measured once it stands, before the first paint, then on every new
  // width, font and words. The server sends it across; the page's script folds it before the first paint
  // (fold-prepaint.ts), and from here on the live way folds itself (`k2Alive`), so nothing moves as the page comes alive.
  let list: HTMLOListElement | undefined;
  onMount(() => {
    if (!list) return;
    const element = list;
    Object.assign(element, { k2Alive: true });
    const fold = () => element.toggleAttribute("data-fold", !props.vertical && !measureSteps(element));
    fold();
    // Folding changes the height of the box it watches, so it waits for the next frame: inside the observer's own delivery
    // the new height would stay undelivered, which the browser reports as an error of the page.
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fold);
    };
    const sizes = typeof ResizeObserver === "function" ? new ResizeObserver(later) : undefined;
    sizes?.observe(element);
    void document.fonts?.ready.then(() => element.isConnected && fold());
    createEffect(on(() => [props.vertical, ...props.items.map((step) => `${step.state} ${step.label}`)], fold, { defer: true }));
    onCleanup(() => {
      cancelAnimationFrame(frame);
      sizes?.disconnect();
    });
  });
  return (
    <ol
      ref={list}
      class="k2-steps"
      data-k2-part="Steps"
      data-k2-figure=""
      data-vertical={props.vertical ? "" : undefined}
      aria-label={props.label}
      style={custom({ "--k2-steps": String(props.items.length) })}
    >
      <For each={props.items}>
        {(step, index) => (
          <li
            class="k2-step"
            data-state={step.state}
            aria-current={index() === current() ? "step" : undefined}
            style={custom({ "--k2-step-share": stepShare(step) })}
          >
            {/* the state in words for assistive technology; the current step is aria-current as well */}
            <span class="k2-step-mark" role="img" aria-label={t()[step.state]}>
              <Show when={step.state === "done"}>
                <Icon name="check" />
              </Show>
              <Show when={step.state === "late"}>
                <Icon name="exclamation-mark" />
              </Show>
              <Show when={step.state === "failed"}>
                <Icon name="x" />
              </Show>
              <Show when={step.state === "skipped"}>
                <Icon name="minus" />
              </Show>
            </span>
            <span class="k2-step-label">{step.label}</span>
            <Show when={step.meta}>
              {(meta) => (
                <Dynamic
                  component={linkOr(step.href, "span")}
                  class={step.href === undefined ? "k2-t-meta" : "k2-t-meta k2-link"}
                  href={step.href}
                  onNavigate={step.onNavigate}
                >
                  {meta()}
                </Dynamic>
              )}
            </Show>
            <Show when={step.state === "late" || step.state === "ended" ? step.reason : undefined}>
              {(reason) => <span class="k2-t-meta">{reason()}</span>}
            </Show>
          </li>
        )}
      </For>
    </ol>
  );
};

// ── RecordHead ───────────────────────────────────────────────────────────────────────────────────────────────────

export type RecordId = {
  /** A quiet word before the value, such as "Kunde". */
  label?: string;
  /** The identifier itself. */
  value: string;
  /** Link to the referenced record. The copy button remains a separate action. */
  href?: string;
  onNavigate?: OnNavigate;
  /** A Tabler icon instead of the label, such as `phone`. */
  icon?: string;
  /** Offers a copy button for the value. */
  copy?: boolean;
};

/** A fact in a record's own head: its quiet label over its value, and a quiet word after the value. */
export type RecordFact = {
  /**
   * Emphasize one amount or count. Give it a string or number so the compact head can repeat it safely. It breaks only
   * where it is longer than the whole row of facts.
   */
  lead?: boolean;
  label: string;
  /** The value, 13/500, such as a date, a count, a state's word or faces. */
  value: JSX.Element;
  /** The value is a state: its dot in the state's colour stands before it. */
  status?: Status;
  /**
   * A quiet word after the value, such as "vor 8 Tagen" after a date. Small beside a `lead` value as well, where it
   * moves below if the two do not fit side by side.
   */
  hint?: string;
  /** A fact for a wide screen only: on the phone it is not there, where the app keeps it elsewhere, such as in its "…". As `Button wideOnly`. */
  wideOnly?: boolean;
};

export type RecordNote = {
  /** `bad` and `warn`: a problem; `note`: what is so, such as who decides about the record. */
  tone: "bad" | "warn" | "note";
  /** A Tabler icon for it. */
  icon: string;
  /** What it is, such as "Morgen löscht die Cloud dieses Konto". */
  title: string;
  /** What follows from it, in a sentence. */
  text?: string;
  /** The one deed that answers it. */
  action?: Action;
};

export type RecordHeadProps = {
  /**
   * The record's heading. In a pane's expanded head words wrap by default. A single overlong word ends in an ellipsis. In a Bar it takes one line
   * unless `wrap` or `clampName` is set.
   */
  name: string;
  /** For a long generated heading, show at most two lines and keep the full name in the heading and its tooltip. */
  clampName?: boolean;
  /**
   * As a pane's `head` (the record's own page): its deeds at the end of the name's line. Buttons with a symbol keep
   * only the symbol on the phone. In the start of a `Bar` the bar's `end` holds them instead.
   */
  actions?: JSX.Element;
  /**
   * As a pane's `head`: the facts that sum the record up (usually up to four) under the name, each its label over its
   * value, side by side without boxes or lines; they fold to a second line where the room ends (each as wide as its
   * words). Phones show two facts per row where they fit. Text wraps, and a `Chip` amount keeps
   * its arrow, number and currency together. Values start on a 24 px line. A word, a face (`Avatar`) and
   * a control share it, so a face that comes and goes keeps its row's height. Every fact given shows; the rest of the record stands in the page's `Facts`. A head that scrolls
   * away shows in its line the facts with a word or a number as far as they fit beside the name, whole, from the first.
   * A fact that comes and goes while the page is open (who reads along) stays, with a quiet "–", where its row would
   * move the content.
   */
  facts?: readonly RecordFact[];
  /**
   * As a pane's `head`: the record's way (`Steps`), such as a document's way from draft to paid, under the facts at
   * the name's edge, as data: the head draws it. It runs across where every step's words fit and down where they do not
   * (the phone), measured as a `Steps` is. A head in its one line (`condense`) leaves it out whole.
   */
  steps?: StepsProps;
  /**
   * As a pane's `head`: the record's deeds that stand with their words under the facts (after its way), at the name's
   * edge, such as "Widerrufen" of a shared link: buttons that never fold into "…", on every width and on the phone.
   * A head in its one line (`condense`) leaves the row out; its deeds are then in the "…", after the folded `actions`.
   */
  deeds?: JSX.Element;
  /** As a pane's `head`: the record's one problem, a line in the waiting tone under the facts. */
  problem?: JSX.Element;
  /** As a pane's `head`: the record's one problem, or a fact to know first, with what follows from it and its deed. */
  note?: RecordNote;
  /**
   * As a pane's `head`: paging through the records of the list it was opened from, such as the next delivery of a
   * filtered list. "‹ 3 von 17 ›" stands before the deeds at the end of the name's line; "3 von 17" leads back to the
   * list (on the phone only "‹" and "›" stand). ← and → page too, but not in a field, a dialog or a menu, and not on a
   * key that is held. A missing `prev` or `next` (the first or the last record) leaves its button there, disabled,
   * so nothing moves from record to record.
   */
  pager?: RecordPager;
  /**
   * As a pane's `head`: the record's views as the last line of its head, standing on its bottom edge: a `Tabs`, or a
   * `Bar` with `Tabs` in its start and the views' own controls at its end.
   */
  tabs?: JSX.Element;
  /**
   * In a head `Bar`: wrap the name between words. An overlong word ends in an ellipsis.
   * The full name remains in the heading and tooltip. As a pane's `head` this is the default. Its deeds
   * fold into "…" first while the name would need more than two lines. `clampName` limits either form to two lines.
   * The head grows with the name before hydration. Renaming to a longer name can move the content below.
   */
  wrap?: boolean;
  /**
   * As the head of a pane whose columns scroll under it, not with it, such as a record's document beside its facts
   * (`Pane.Split` in the pane): once a column has scrolled more than 200 px, the head draws itself in one line: its
   * sign (32 px), its name, its kinds, its `brief`, its primary deed and "…". Its quiet line, facts, way, problem and
   * note fold away, and its other deeds go into the "…". It turns full again only when the column is back under 120 px,
   * so it never flickers, and only a column that stays past 200 px with the head in one line makes it change. The
   * column keeps its scroll: its content moves up by what the head gives up, smoothly (at once where a person asks for
   * less motion). On the phone the line leaves the kinds and the sign out, and the name leads it; a primary deed marked `floats` stays the floating button
   * there. The server draws the full head. Not with `Pane headScrolls`, nor over a table that scrolls itself, whose head
   * gives way to its rows on its own.
   */
  condense?: boolean;
  /**
   * With `condense`: what stands beside the name only in the one line, such as the open amount
   * (`<Chip amount="in">1.456,60 €</Chip>`). It repeats what the page says elsewhere, so assistive technology skips it.
   */
  brief?: JSX.Element;
  /**
   * Supporting text under the name, including a reference such as `<Text href={url}>{customer}</Text>`.
   * Only plain text repeats in a scrolling head's summary. A head Bar grows beyond its usual 56 px
   * to fit a touch link. The mark or avatar stands before both lines. On the phone the line gives way to the name, as identifiers
   * do, so it says nothing that is not also in the record. With `wrap`, the name stays complete above the quiet line.
   */
  meta?: JSX.Element;
  /**
   * In a narrow place, such as a side panel's head: the name in the size of a row's strong words (14/600) instead of
   * the head's 18/600 in a head `Bar`. As a pane head, keep the full title type and use a compact
   * row of actions and deeds on the surface, including the line left when scrolling.
   */
  compact?: boolean;
  /**
   * What the record shows, chosen right beside its name, such as a chat's thread: a `Menu` with words and
   * `variant="text"`; its words may end with a `Dot` for news in another choice. In the start of a head `Bar`. Where the
   * row is short the name is cut first, down to 6ch; then the switcher cuts its words with "…", while its dot and
   * chevron stay whole and its whole words stay its name and its hint on hover.
   */
  switcher?: JSX.Element;
  /**
   * Kinds of the record, such as "Private". Kinds sum up: whatever a kind says also stands in the record's `Facts`,
   * because on the phone kinds give way to the name.
   */
  kinds?: readonly string[];
  /**
   * Identifiers and contact in a head `Bar`. In an expanded head put a link in `meta`. They give way when the head has no room (cut, then out of sight; always on
   * the phone), before the name is cut with "…"; the head's actions keep their place.
   */
  ids?: readonly RecordId[];
} & (
  | {
      /** A person's picture or initials before the name, round. */
      avatar?: Person;
      mark?: never;
    }
  | {
      avatar?: never;
      /**
       * A place's or thing's sign before the name, square with rounded corners: its symbol on a tint of its colour, or
       * its picture (a logo), as `Mark` draws it. The name beside it names it.
       */
      mark?: Omit<MarkProps, "label">;
    }
);

/**
 * The identity of a record. As a pane's `head` it is the record's own head (look rule 5, the tinted head of the open
 * object): on a tint of the app, its sign of 40 px, the name in 18/600 with one quiet line under it, the deeds at the
 * end, the facts that sum it up (label over value, usually up to four; more wrap), its way (`steps`), its one problem or note, and its tabs as the last line on the head's bottom edge.
 * In the start of a head `Bar` it is the identity in the bar's line: avatar or mark, name, kinds, identifiers.
 * In both, its name (`h1[data-k2-name]`) takes focus from a script and never from the Tab key: move focus there once
 * the keyboard opened a detail, so a screen reader says what opened.
 */
export const RecordHead = (props: RecordHeadProps) => {
  // Resolve the slot once, even when a scrolling head also needs its plain text in the summary.
  const meta = resolveChildren(() => props.meta);
  return useContext(InBarStart) ? <RecordLine {...props} meta={meta()} /> : <RecordBlock {...props} meta={meta()} />;
};

/**
 * A record's own head: the tinted block of a pane's head. In a pane whose head scrolls away (`Pane headScrolls`) its
 * line stands over the pane's top as well (on the phone only its deeds, at the way back's end), and its tabs stand
 * after the block, where they can stick under that line.
 */
const RecordBlock = (props: RecordHeadProps) => {
  const scrolls = useContext(HeadScrollsContext);
  // Each slot that takes JSX is made once and read from here: a `Show` that read the prop again would make it again,
  // and a hydrating browser would look for nodes the server never sent (#5378). The line and the block each make their
  // own deeds, once.
  const problem = resolveChildren(() => props.problem);
  const tabs = resolveChildren(() => props.tabs);
  // The facts are read once as well: a fact's value can be JSX (a link), which each read of the prop would make anew.
  const facts = createMemo(() => props.facts);
  // the line's brief, only for a head that condenses (never with a head that scrolls away)
  const brief = resolveChildren(() => (props.condense && !scrolls ? (props.brief ?? leadFact(facts())?.value) : undefined));
  return (
    <>
      <Show when={scrolls}>{(scrolls) => <RecordHeadLine {...props} facts={facts()} problem={problem()} back={scrolls().back()} />}</Show>
      <RecordHeadBlock
        {...props}
        condense={props.condense === true && !scrolls}
        facts={facts()}
        made={{ problem, tabs, brief }}
        tabsAfter={scrolls !== undefined}
      />
      <Show when={scrolls && tabs()}>
        <div class="k2-ohead-tabs" data-sticks="">
          {tabs()}
        </div>
      </Show>
    </>
  );
};

/**
 * The fold of a record's head row, its block's or its line's: the deeds that do not fit beside the whole name go into
 * a "…" at the end, the last first, as a bar's do (bar-fold.ts); an icon-only `Menu` among the deeds takes them as its
 * first section. Only then does the name shorten.
 */
const useHeadFold = (parts: FoldParts, deeds: () => JSX.Element) => {
  const [folded, setFolded] = createSignal<readonly MenuItem[]>([]);
  const [host, setHost] = createSignal<HTMLElement>();
  let row: HTMLElement | undefined;
  let watch: Fold | undefined;
  // menus that offered themselves before the row was watched (children mount first)
  const waiting = new Map<HTMLElement, () => void>();
  const offer = (trigger: HTMLElement) => {
    if (watch) return watch.offer(trigger);
    waiting.set(trigger, () => {});
    return () => {
      waiting.get(trigger)?.();
      waiting.delete(trigger);
    };
  };
  // the server drew the row (hydration): its name keeps the height of that page (bar-fold.ts)
  const served = sharedConfig.context !== undefined;
  let ownFold: HTMLSpanElement | undefined;
  // the row's own "…", where no menu of the deeds takes them; sent hidden, so the page's script may show it before
  // the first paint (fold-prepaint.ts)
  const own = () => (
    <span ref={ownFold} class="k2-bar-fold" hidden={folded().length === 0 || host() !== undefined}>
      <BarFold.Provider value={undefined}>
        <Menu items={folded()} />
      </BarFold.Provider>
    </span>
  );
  // a closing × among the deeds sets it right before itself (`Button closes`): "…", then ×
  const [closes, setCloses] = createSignal(0);
  const beforeClose = () => {
    setCloses((count) => count + 1);
    onCleanup(() => setCloses((count) => count - 1));
    return own();
  };
  onMount(() => {
    if (!row) return;
    // The page's script folded the row before the first paint (fold-prepaint.ts) and leaves it from now on. The first
    // fold reads the row as the script left it (the name keeps that height) and marks what it folds; then the script's
    // marks (`"pre"`) that it did not take go, and its "…" shows as the fold says, in the same task, so nothing moves.
    Object.assign(row, { k2Alive: true });
    row.dispatchEvent(new Event("k2-alive", { bubbles: true }));
    const fold = watchFold(row, (entries, menu) => batch(() => (setFolded(entries), setHost(menu))), parts, served);
    for (const part of row.querySelectorAll('[data-k2-folded="pre"]')) part.removeAttribute("data-k2-folded");
    if (ownFold) ownFold.hidden = untrack(() => folded().length === 0 || host() !== undefined);
    watch = fold;
    for (const trigger of waiting.keys()) waiting.set(trigger, fold.offer(trigger));
    onCleanup(() => {
      watch = undefined;
      fold.stop();
    });
  });
  return {
    ref: (element: HTMLElement) => {
      row = element;
    },
    // the deeds, made once, inside the fold's context
    deeds: resolveChildren(() => <BarFold.Provider value={{ offer, host, entries: folded, beforeClose }}>{deeds()}</BarFold.Provider>),
    // the row's own "…" at the end of its deeds, unless a closing × took it
    more: () => <Show when={closes() === 0}>{own()}</Show>,
  };
};

const leadFact = (facts?: readonly RecordFact[]) =>
  facts?.find((fact) => fact.lead && (typeof fact.value === "string" || typeof fact.value === "number"));

/**
 * The line of a head that has scrolled away: its sign, its name, its quiet line and the facts that fit, which repeat
 * the head and stay hidden from assistive technology, and the same deeds (its own copies of them; on
 * the phone their symbols), which are there to press and to reach while the line shows. Unseen it is `inert`, from
 * the server on, so nothing in it is a stop of the Tab key (pane-head-scroll.ts takes `inert` while it shows).
 * A fact stands here only with a value that can be said twice, a text or a number; a fact with other content stays in
 * the head alone. No sign of a problem or a note stands beside the name: the line stays quiet there, and the head
 * says it (Valentin 03.12.).
 */
const RecordHeadLine = (props: RecordHeadProps & { back?: Action }) => {
  const lead = createMemo(() => leadFact(props.facts));
  const meta = createMemo(() => {
    const value = props.meta;
    return typeof value === "string" ? value : undefined;
  });
  // its own copy of the deeds, made once (#5378), which fold as the block's do
  const head = useHeadFold(
    { start: ":scope > :is(.k2-av, .k2-mk, .k2-ohead-line-name, .k2-ohead-lead)", end: ":scope > .k2-ohead-line-end" },
    () => props.actions,
  );
  const actions = head.deeds;
  // its pane says when the head has scrolled away (pane-head-scroll.ts), loaded only for such a pane; a server page
  // that only attaches its workspace starts the same watch from there (attach.tsx)
  let line: HTMLDivElement | undefined;
  onMount(() => {
    const pane = line?.closest<HTMLElement>(".k2-pane[data-head-scrolls]");
    if (!pane) return;
    let stop: (() => void) | undefined;
    let gone = false;
    void import("./pane-head-scroll").then(({ watchHeadScroll }) => {
      if (!gone) stop = watchHeadScroll(pane);
    });
    onCleanup(() => {
      gone = true;
      stop?.();
    });
  });
  return (
    <div
      ref={(element) => {
        line = element;
        head.ref(element);
      }}
      class="k2-ohead-line"
      data-compact={props.compact ? "" : undefined}
      inert
    >
      <Show when={props.back}>
        {(back) => (
          <span class="k2-ohead-line-back">
            <ActionButton action={{ icon: "chevron-left", ...back() }} variant="ghost" iconOnly />
          </span>
        )}
      </Show>
      <Show when={props.avatar}>{(person) => <Avatar {...person()} decorative />}</Show>
      <Show when={props.mark}>{(mark) => <RecordMark {...mark()} />}</Show>
      <b class="k2-ohead-line-name" aria-hidden="true">
        {props.name}
      </b>
      <Show when={lead()}>
        {(fact) => (
          <span class="k2-ohead-lead" aria-hidden="true" title={fact().label}>
            {fact().value}
          </span>
        )}
      </Show>
      <span class="k2-ohead-line-facts" aria-hidden="true">
        {/* The summary is aria-hidden. Never repeat a focusable link here. */}
        <Show when={meta()}>
          <span class="k2-ohead-line-fact k2-ohead-line-meta">{meta()}</span>
        </Show>
        <For each={props.facts?.filter((fact) => fact !== lead() && (typeof fact.value === "string" || typeof fact.value === "number"))}>
          {(fact) => (
            <span class="k2-ohead-line-fact">
              <Show when={fact.status} fallback={<span class="k2-ohead-line-label">{fact.label}</span>}>
                {(status) => <Dot status={status()} />}
              </Show>
              <span class="k2-ohead-line-value">{fact.value}</span>
            </span>
          )}
        </For>
      </span>
      <Show when={actions() || props.pager}>
        <span class="k2-ohead-line-end k2-ohead-end">
          <Show when={props.pager}>
            {(pager) => (
              // a copy, as the deeds are: the keys stay with the head's own pager
              <BarFold.Provider value={undefined}>
                <RecordPagerControls pager={pager()} keys={false} />
              </BarFold.Provider>
            )}
          </Show>
          {actions()}
          {head.more()}
        </span>
      </Show>
    </div>
  );
};

/**
 * The tinted block itself; with `tabsAfter` its tabs stand after it (a head that scrolls away). Its problem and its
 * tabs come made once from `RecordBlock` (`made`), which the line reads as well.
 */
const RecordHeadBlock = (
  props: Omit<RecordHeadProps, "problem" | "tabs" | "brief"> & {
    made: { problem: () => JSX.Element; tabs: () => JSX.Element; brief: () => JSX.Element };
    tabsAfter: boolean;
  },
) => {
  // the deeds under the facts, made once (#5378): they stand with their words and never fold
  const deeds = resolveChildren(() => <BarFold.Provider value={undefined}>{props.deeds}</BarFold.Provider>);
  // its own deeds, made once (#5378); where they do not fit beside the whole name, they fold into "…"
  const head = useHeadFold(
    {
      start: ":scope > :is(.k2-av, .k2-mk, .k2-ohead-name, .k2-chip)",
      end: ":scope > .k2-ohead-end",
      name: ":scope > .k2-ohead-name > .k2-record-title",
    },
    // A head in its one line (`condense`) keeps its deeds under the facts in its "…": copies of them after its own
    // deeds, which v2.css shows only in that line, where every deed but the primary folds (`data-k2-fold-all`).
    () =>
      props.condense && deeds() ? (
        <>
          {props.actions}
          <span class="k2-ohead-twins">{props.deeds}</span>
        </>
      ) : (
        props.actions
      ),
  );
  const actions = head.deeds;
  // a head that condenses while a column under it scrolls (record-head-condense.ts), loaded only for such a head
  let block: HTMLElement | undefined;
  onMount(() => {
    if (!props.condense || !block) return;
    const element = block;
    let stop: (() => void) | undefined;
    let gone = false;
    void import("./record-head-condense").then(({ watchCondense }) => {
      if (!gone) stop = watchCondense(element);
    });
    onCleanup(() => {
      gone = true;
      stop?.();
    });
  });
  return (
    <header
      ref={block}
      class="k2-ohead"
      data-compact={props.compact ? "" : undefined}
      data-k2-part="RecordHead"
      data-sign={props.avatar || props.mark ? "" : undefined}
      data-condenses={props.condense ? "" : undefined}
    >
      <div ref={head.ref} class="k2-ohead-top">
        <Show when={props.avatar}>{(person) => <Avatar {...person()} decorative />}</Show>
        <Show when={props.mark}>{(mark) => <RecordMark {...mark()} />}</Show>
        <div class="k2-ohead-name">
          <h1 class="k2-record-title" data-k2-name="" tabindex="-1" title={props.name} data-clamp={props.clampName ? "" : undefined}>
            {props.name}
          </h1>
          <Show when={props.meta}>{(value) => <span class="k2-ohead-meta">{value()}</span>}</Show>
        </div>
        <For each={props.kinds}>{(kind) => <Chip>{kind}</Chip>}</For>
        <Show when={props.made.brief()}>
          <span class="k2-ohead-brief" aria-hidden="true" inert>
            {props.made.brief()}
          </span>
        </Show>
        <Show when={actions() || props.pager}>
          <div class="k2-ohead-end">
            <Show when={props.pager}>
              {(pager) => (
                // its steps are no deeds of the record: they never fold into its "…"
                <BarFold.Provider value={undefined}>
                  <RecordPagerControls pager={pager()} />
                </BarFold.Provider>
              )}
            </Show>
            {actions()}
            {head.more()}
          </div>
        </Show>
      </div>
      <Show when={props.facts?.length}>
        <dl class="k2-ohead-facts">
          <For each={props.facts}>
            {(fact) => (
              <div class="k2-ohead-fact" data-lead={fact.lead ? "" : undefined} data-wide-only={fact.wideOnly ? "" : undefined}>
                <dt>{fact.label}</dt>
                <dd>
                  <Show when={fact.status}>{(status) => <Dot status={status()} />}</Show>
                  {fact.value}
                  <Show when={fact.hint}>
                    <span class="k2-ohead-hint">{fact.hint}</span>
                  </Show>
                </dd>
              </div>
            )}
          </For>
        </dl>
      </Show>
      {/* what stands under the facts at the name's edge, in one rhythm: the record's way, then its deeds */}
      <Show when={props.steps || deeds()}>
        <div class="k2-ohead-under">
          <Show when={props.steps}>
            {(steps) => (
              <div class="k2-ohead-steps">
                <Steps {...steps()} />
              </div>
            )}
          </Show>
          <Show when={deeds()}>
            <div class="k2-ohead-deeds">{deeds()}</div>
          </Show>
        </div>
      </Show>
      <Show when={props.made.problem()}>
        <p class="k2-ohead-problem">
          <Icon name="alert-triangle" />
          <span>{props.made.problem()}</span>
        </p>
      </Show>
      <Show when={props.note}>
        {(note) => (
          <div class="k2-ohead-note" data-tone={note().tone}>
            <Icon name={note().icon} />
            <p>
              <b>{note().title}</b>
              <Show when={note().text}>{(text) => <small>{text()}</small>}</Show>
            </p>
            <Show when={note().action}>{(action) => <ActionButton action={action()} variant="secondary" />}</Show>
          </div>
        )}
      </Show>
      <Show when={props.made.tabs() && !props.tabsAfter}>
        <div class="k2-ohead-tabs">{props.made.tabs()}</div>
      </Show>
    </header>
  );
};

/** A record's identity in the start of a head `Bar`. */
const RecordLine = (props: RecordHeadProps) => {
  const wraps = () => props.wrap || props.clampName;
  // made once, as the block's slots (#5378)
  const switcher = resolveChildren(() => props.switcher);
  return (
    <>
      {/* a name of two lines on the phone: the row keeps the avatar's height, also without one (see v2.css) */}
      <Show when={wraps()}>
        <span class="k2-record-strut" aria-hidden="true" />
      </Show>
      <Show when={props.avatar}>{(person) => <Avatar {...person()} decorative />}</Show>
      <Show when={props.mark}>{(mark) => <RecordMark {...mark()} />}</Show>
      {/* with a line under it, the name and its line are one block in the head's place of the name (see v2.css) */}
      <Show
        when={props.meta}
        fallback={
          <h1
            class="k2-record-name"
            data-k2-part="RecordHead"
            data-k2-name=""
            tabindex="-1"
            title={props.name}
            data-clamp={props.clampName ? "" : undefined}
            data-wrap={wraps() ? "" : undefined}
            data-compact={props.compact ? "" : undefined}
          >
            {props.name}
          </h1>
        }
      >
        {(meta) => (
          <div class="k2-record-name" data-meta="" data-wrap={wraps() ? "" : undefined} data-compact={props.compact ? "" : undefined}>
            <h1
              class="k2-record-title"
              data-k2-part="RecordHead"
              data-k2-name=""
              tabindex="-1"
              title={props.name}
              data-clamp={props.clampName ? "" : undefined}
            >
              {props.name}
            </h1>
            <span class="k2-record-meta">{meta()}</span>
          </div>
        )}
      </Show>
      <Show when={switcher()}>
        {/* where its words are cut with "…", their whole stays as a hint on hover (its name has them whole) */}
        <span
          class="k2-record-switch"
          onPointerEnter={(event) => {
            const button = event.currentTarget.querySelector<HTMLElement>(":scope > .k2-btn");
            const label = button?.querySelector<HTMLElement>(":scope > .k2-btn-label");
            if (!button || !label) return;
            if (label.scrollWidth > label.clientWidth + 0.5) button.title = wordsOf(label);
            else button.removeAttribute("title");
          }}
        >
          {switcher()}
        </span>
      </Show>
      <For each={props.kinds}>{(kind) => <Chip>{kind}</Chip>}</For>
      <For each={props.ids}>
        {(id) => (
          <span class="k2-record-id">
            <Show when={id.icon && !id.label}>
              <Icon name={id.icon!} />
            </Show>
            {/* the words in a part of their own, so a short place cuts them with "…" (a flex box alone cuts without) */}
            <Dynamic component={linkOr(id.href, "span")} class="k2-record-id-text" href={id.href} onNavigate={id.onNavigate}>
              <Show when={id.label}>{id.label} </Show>
              <Show when={id.label} fallback={id.value}>
                <b>{id.value}</b>
              </Show>
            </Dynamic>
            <Show when={id.copy}>
              <CopyButton label={id.label ?? id.value} value={id.value} />
            </Show>
          </span>
        )}
      </For>
    </>
  );
};

// ── CodeFigure ───────────────────────────────────────────────────────────────────────────────────────────────────

export type CodeFigureProps = {
  /** The code, such as "482913": it shows in groups (of three by default). */
  value: string;
  /** What the code is for assistive technology, such as "Vergleichscode"; it is read with the code itself. */
  label: string;
  /** Signs per group; 3 by default. */
  group?: number;
};

/**
 * A code a person compares with another screen or types elsewhere, such as the code a sign-in by app shows on both
 * devices: large, monospaced, in groups, so two codes read the same at a glance. Not for secrets.
 */
export const CodeFigure = (props: CodeFigureProps) => {
  const groups = () => props.value.match(new RegExp(`.{1,${Math.max(1, props.group ?? 3)}}`, "g")) ?? [props.value];
  return (
    <p class="k2-code-figure" data-k2-part="CodeFigure">
      {/* read sign by sign, with what the code is for; the groups are for the eye */}
      <span class="k2-hidden-text">{`${props.label}: ${props.value.split("").join(" ")}`}</span>
      <For each={groups()}>{(group) => <span aria-hidden="true">{group}</span>}</For>
    </p>
  );
};
