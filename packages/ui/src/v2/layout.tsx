import {
  type Accessor,
  createContext,
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  createUniqueId,
  DEV,
  For,
  type JSX,
  Match,
  on,
  onCleanup,
  onMount,
  children as resolveChildren,
  Show,
  Switch,
  splitProps,
  untrack,
  useContext,
} from "solid-js";
import { Dynamic, isServer } from "solid-js/web";
import { MotifFrame } from "../internal/motif-frame";
import { previewDrawing } from "../internal/state-drawings";
import { showPopover } from "../internal/top-layer";
import { useLocale } from "../intl/locale";
import type { PageAccent } from "./accent";
import { Announcer } from "./announce";
import { type Fold, InBarStart, watchFold } from "./bar-fold";
import { BarFold } from "./bar-fold-context";
import { type GripOptions, RAIL_PX, useGrip } from "./behavior/resize";
import { useVirtualPaging, VIRTUAL_PREFETCH_PX, type VirtualPaging } from "./behavior/virtual";
import { ActionButton, ButtonPart, CopyButton } from "./button";
import {
  type Column,
  ColumnsContext,
  type DetailEmpty,
  type HostedSplit,
  InnerContext,
  type Rail,
  RailContext,
  type RailLook,
} from "./columns-context";
import { type RowAction, RowOpen } from "./content";
import { MarkCheck } from "./controls";
import { Failed } from "./failed";
import { HeadScrollsContext } from "./head-scrolls";
import { linkOr } from "./link";
import { saysOnly, splitAtList } from "./list-place";
import { Avatar, Chip, custom, Icon, Mark, Spark, type SparkProps } from "./marks";
import { FabMenu, Menu, type MenuEntry, type MenuItem } from "./menu";
import { useOverlayMessages } from "./overlay-messages";
import { createPaneFloat, PaneFloatContext } from "./pane-float";
import { safeProps } from "./safe-props";
import { boxesOf, columnsOf, keptAt, rowOf, standAtPlace, standing } from "./seam-pane";
import { EmptyFrame, HeldValue, LoadingRows } from "./states";
import { ListFiltersContext, type StatusToolbar, StatusToolbarContext } from "./status-toolbar";
import { createGroupFolds, type TableGroup, TableGroupRow, watchGroupHeads } from "./table-group";
import { tipText } from "./tips";
import { watchTouch } from "./touch";
import { type Action, columnPx, draggable, type OnNavigate, type PaneWidth, type Person, type Status, type Width } from "./types";
import { useVirtualMessages } from "./virtual-messages";
import { retainedWidth, type WidthPersistence, widthCookieAttrs, writeWidthCookie } from "./width-cookie";
import { resolveWorkspaceMessages } from "./workspace-messages";

/** The floating main action of the phone (`Workspace` `primary` without `items`): the one `Button`, with its reason. */
const FabButton = (props: { action: Action }) => (
  <ButtonPart
    fab
    variant="primary"
    icon={props.action.icon}
    href={props.action.href}
    onNavigate={props.action.onNavigate}
    onClick={() => props.action.onClick?.()}
    disabled={props.action.disabled}
    reason={props.action.reason}
    busy={props.action.busy}
    danger={props.action.danger}
  >
    {props.action.label}
  </ButtonPart>
);

// ── Grip ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What brings a frame to life (attach.tsx) comes as a chunk of its own once an island's Workspace or grip is mounted,
 * so an island's first chunk does not carry it (7 KB). `use` runs once it is there, unless the owner went first, and
 * what it returns ends with the owner; `failed` hears a chunk that did not load.
 */
const withAttach = (use: (attach: typeof import("./attach")) => () => void, failed?: () => void) => {
  let stop: (() => void) | undefined;
  let gone = false;
  import("./attach").then(
    (attach) => {
      if (!gone) stop = use(attach);
    },
    () => failed?.(),
  );
  onCleanup(() => {
    gone = true;
    stop?.();
  });
};

/** A grip an island renders stays in the middle of its line in sight; the server's come from `attachWorkspace`. */
const centerGrip = (grip: HTMLElement) => {
  onMount(() => withAttach(({ trackGrip }) => trackGrip(grip)));
};

/** A grip on a seam: its name and the one column it moves. */
type SeamGrip = Omit<GripOptions, "label" | "min" | "reset" | "observe"> & {
  label: string;
  width: Width;
  /** The least the column can take where a neighbour's limits ask more than its own `min`. */
  min?: () => number;
};

/** The grip of a seam: a pointer drag or the keys move the width of its column (`useGrip`). */
const SeamGrip = (props: { grip: SeamGrip }) => {
  const grip = useGrip({
    label: () => props.grip.label,
    value: () => props.grip.value(),
    onChange: (px) => props.grip.onChange(px),
    min: () => props.grip.min?.() ?? props.grip.width.min,
    reset: () => props.grip.width.default,
    get rest() {
      return props.grip.rest;
    },
    get onReset() {
      return props.grip.onReset;
    },
    direction: () => props.grip.direction(),
    measure: (element) => props.grip.measure(element),
    // read where it is used: a sidebar that becomes collapsible keeps its grip
    get collapse() {
      return props.grip.collapse;
    },
    // the row of columns around the seam and every column in it; a `Seam` stands in a root of its own, whose parent is
    // that row (a host of 1 px never changes size, so watching it would leave the grip's value behind its column)
    observe: (element) => {
      const seam = element.parentElement;
      const row = seam?.parentElement?.classList.contains("k2-seam-host") ? seam.parentElement.parentElement : seam?.parentElement;
      return row ? [row, ...boxesOf(row)] : [];
    },
  });
  const [ref, attrs] = splitProps(grip, ["ref"]);
  return (
    <span
      ref={(element) => {
        ref.ref(element);
        centerGrip(element);
      }}
      class="k2-grip"
      data-k2-grip=""
      {...attrs}
    />
  );
};

/** The seam between two columns: the one 1 px line, and on a line that moves its grip. */
const PaneSeam = (props: { grip?: SeamGrip }) => (
  <div class="k2-seam" aria-hidden={props.grip ? undefined : "true"}>
    <Show when={props.grip}>{(grip) => <SeamGrip grip={grip()} />}</Show>
  </div>
);

export type SeamProps = {
  /** The grip's name, such as the column's: "Width of search results". */
  label: string;
  /** The width of the column before the seam, in px; with `after`, of the column after it. */
  value: number;
  /**
   * The width belongs to the column after the seam, such as a preview at the end of a row: it grows as the grip moves
   * towards the start, and the arrow keys move the grip the way they point.
   */
  after?: boolean;
  /** Called with the new width while the grip moves, and with `reset` on Enter or a double click. */
  onChange: (px: number) => void;
  /** The narrowest the column gets. */
  min: number;
  /** The width Enter and a double click put the column back to: its default. */
  reset: number;
  /** The most the column may take now, from the row of columns the seam stands in, such as 55 % of its width. */
  max: (row: HTMLElement) => number;
};

/**
 * The seam between two columns that a layout of its own places (a grid in a dialog), with the grip of `Workspace` and
 * `Pane.Split`: the 1 px line, blue with its pill on hover and focus, a separator that a drag or the keys move (8 px,
 * Shift 64; Home and End to the minimum and the most; Enter and a double click back to the default). The column
 * before it has the width `value`; the layout clamps it as it likes, the grip reads the width the column has. Place
 * it between the two columns, as their row's child; its root is one 1 px column of that row.
 */
export const Seam = (incoming: SeamProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  return (
    // its own root, so the seam inside stays an inner part of a primitive (scripts/v2-parts.ts), as in a Pane.Split
    <div class="k2-seam-host" data-k2-part="Seam">
      <PaneSeam
        grip={{
          label: props.label,
          width: { min: props.min, default: props.reset },
          value: () => props.value,
          onChange: (px) => props.onChange(px),
          direction: () => (props.after ? -1 : 1),
          measure: (grip) => {
            // grip → seam → this root, which stands between the two columns of the row
            const host = grip.parentElement?.parentElement;
            const column = props.after ? host?.nextElementSibling : host?.previousElementSibling;
            const row = host?.parentElement;
            if (!column || !row) return undefined;
            const now = column.getBoundingClientRect().width;
            return now > 0 ? { now, max: props.max(row) } : undefined;
          },
        }}
      />
    </div>
  );
};

/** How much `element` can give: its rendered width above its own minimum. */
const slackOf = (element: Element) => {
  const width = element.getBoundingClientRect().width;
  return Math.max(0, width - (Number.parseFloat(getComputedStyle(element).minWidth) || 0));
};

// ── Workspace ────────────────────────────────────────────────────────────────────────────────────────────────────

export type WorkspaceProps = {
  /**
   * Larger targets and a floating primary action at any width, including with a mouse connected.
   * Supply the places at bottom left as actions. A menu can open a searchable Dialog or hold items.
   * Row and table selection still need an explicit select.mode of "row".
   */
  touch?: boolean | { menu?: Action; back?: Action };
  /** The sidebar column, such as `Nav`. */
  sidebar?: JSX.Element;
  /** The sidebar's minimum and default width; 200 and 248 px when not set. */
  sidebarWidth?: Width;
  /**
   * The name of the sidebar's grip, such as "Width of the sidebar", where the sidebar only changes its width; one that
   * narrows to its rail (`collapsible`) names its seam itself.
   */
  sidebarLabel?: string;
  /**
   * The sidebar also narrows to a rail of symbols, 56 px wide; it never leaves the page. No button does it: the seam,
   * dragged below half the sidebar's minimum, snaps to the rail, and dragged out again opens the sidebar (at least at its
   * minimum, as wide as it was with Enter). The seam is a separator in the Tab order: the arrows move it, the arrow past
   * the minimum narrows and the other arrow opens, Enter does both; Mod+Alt+S does the same from anywhere, and a focus on
   * what the rail does not show goes to the seam. Where the columns leave the sidebar no room (a drawer otherwise), the
   * rail stands. In the rail an entry is its symbol with its name as a hint, a count is a mark, a group's label is a
   * line, and a fold opens as a menu to the side (in an island; the server's page has no menus); the deeds of entries and
   * groups are in the open sidebar. Off by default. It has no effect while the sidebar's first `Nav` holds something
   * without a symbol: a fold or a deed without an `icon`, a tree, a `list`, a
   * `switcher` or a `search`. `attachWorkspace` reports each change
   * (`onSidebarCollapsedChange`) for the page to keep, and a command of the page does the same with
   * `toggleWorkspaceSidebar()`. Pass `navRail`, which brings its code along.
   */
  collapsible?: RailLook | false;
  /**
   * The sidebar starts as its rail, as the person left it; read it on the server (a cookie), so the page comes with the
   * right width. Inside `WorkspaceLayout` it comes from there when not set. A changed value also updates a mounted
   * workspace, without changing the saved preference for the next page.
   */
  sidebarCollapsed?: boolean;
  /** The head across the main column: a `Bar` with tabs or a path and actions; 56 px, or 44 px with standalone phone navigation. */
  head?: JSX.Element;
  /**
   * What stands across every column under the head, above a list and its open detail alike: the page as a whole, such
   * as a mirror's last sync and its exceptions (a `Band`, or the `Canvas` of a port). It keeps its
   * place and its height when a detail opens or closes, from the server's markup on. On the phone it scrolls away with
   * the page, and while a detail is the page it gives way, as the list does.
   */
  top?: JSX.Element;
  /**
   * The main action floats at the bottom right on phones and at every width with `touch`. With `items` it opens a menu, as its
   * twin in the sidebar or the head does. `onClick` and `items` need the Workspace in an island.
   */
  primary?: Action;
  /**
   * A detail opens beside the columns at times (a reader beside a list), and keeps at least this width (`true`:
   * 400 px). The workspace keeps its room also while it is closed: the sidebar never moves between column and drawer
   * when it opens, and `detailEmpty` stands in its place, so the column beside it keeps its width. It is the room of a
   * detail at any depth: also of one in a split inside a column (Files: a list beside its open file, under a status
   * row), which counts nothing else for it.
   */
  detail?: true | number;
  /**
   * What stands in the detail's place while none is open: the same placeholder in every app, the motif `preview`
   * over the localized message "Nothing selected", in the middle of the free place. Leave it out; an app passes no
   * `text` of its own unless the place is no choice of an entry (say why where it does). `icon` is not drawn any more. Not on the phone, where the list is the page. `hero` stands above the sentence: a picture of
   * the place as a whole, such as a `Heat` of the mails received per day with a line that sums it up.
   *
   * With `widen` nothing stands in the place: while no detail is open, the column before it takes the free width, and
   * the rows of three lines of a `List` in it stand on one line, 44 px high, their parts side by side (the title, line
   * 2, line 3, the marks and the time), so a list of mails reads like a table. When a detail opens, the column takes its
   * own width again. The room still counts, so the sidebar does not move between column and drawer. `icon`, `text` and
   * `hero` are not drawn. Not on the phone, where the list is the page anyway.
   */
  detailEmpty?: { icon?: string; text?: string; hero?: JSX.Element; widen?: boolean };
  /**
   * The page's own accent, a colour from data (such as the colour a place or a team chose), as
   * `pageAccent("#c2410c")` works it out (`#rrggbb` or `#rgb`): a part of its own, so a page without an accent loads
   * none of its contrast work. It takes the place of the app's colour in this workspace: the primary action, the open
   * row's tint, `Text` and `Band` `tone="app"`, and the bars of a `RangeBar` (the open row's the strongest). Its
   * readable tones are worked out where the colour arrives, on the server too, so the first paint is final: the
   * primary's words are white or near-black, whichever keeps 4.5:1 on it (a colour on which neither does is darkened
   * until white does), and the colour as text is darkened in light and lightened in dark until it keeps 4.5:1 on the
   * surface and on its tint. A bar's quiet tone keeps 3:1 also on a chosen row's tint, and a primary that would vanish
   * on the surface gets an edge of its colour at 3:1. Focus rings and the colours of states stay; dialogs and menus
   * rendered outside the Workspace keep the app's colour. Any other value (an `oklch()`, a custom property, no colour)
   * gives no accent, and the app's colour stands.
   */
  accent?: PageAccent;
  /**
   * The workspace lays its content on the page itself, without its card: no surface, edge or corners, and no line
   * under its head. For a page of tiles that are cards of their own, such as a start page's widgets on the page's
   * background. A page with lists, tables or a reader keeps the card.
   */
  plain?: boolean;
  /**
   * A `Pane` or `Pane.Split`, written inside the Workspace: its columns tell it their widths, so it knows when the
   * sidebar becomes a drawer. A column made before the Workspace (kept in a variable) is not counted.
   */
  children: JSX.Element;
};

/** What the page knows about its workspaces before they render, such as the sidebar a person hid (a cookie). */
export type WorkspaceLayoutProps = {
  sidebarCollapsed?: boolean;
  /**
   * The name of the cookie (JSON) whose `sidebarCollapsed` keeps the sidebar for the next page. A change is then kept at
   * once, also one made before the page's frame has loaded, and changes nothing else in the cookie; the server reads it
   * back as `sidebarCollapsed`. Without it the page hears the change (`onSidebarCollapsedChange`) and keeps it itself.
   */
  sidebarCookie?: string;
  /**
   * The host's own buttons to the places, as a selector: on the phone the sidebar leaves, and a focus it held goes to the
   * first of them that shows.
   */
  navigation?: string;
  children: JSX.Element;
};
const LayoutContext = createContext<{ sidebarCollapsed?: boolean }>({});

/**
 * Hands every `Workspace` inside it the page's layout, such as whether its sidebar starts hidden. It also writes that
 * state into the page as a hidden mark, for a Workspace an island renders again in the browser, where this provider is
 * not: it starts as the server rendered it, so nothing moves.
 */
export const WorkspaceLayout = (props: WorkspaceLayoutProps) => (
  <LayoutContext.Provider
    value={{
      get sidebarCollapsed() {
        return props.sidebarCollapsed;
      },
    }}
  >
    {props.children}
    <span
      hidden
      data-k2-workspace-layout=""
      data-sidebar-collapsed={props.sidebarCollapsed ? "" : undefined}
      data-cookie={props.sidebarCookie}
      data-navigation={props.navigation}
    />
  </LayoutContext.Provider>
);

/** The page's layout as `WorkspaceLayout` wrote it (and `attachWorkspace` keeps it), for a Workspace in an island. */
const pageLayout = (): { sidebarCollapsed?: boolean } => {
  if (isServer || typeof document === "undefined") return {};
  const mark = document.querySelector("[data-k2-workspace-layout]");
  return mark ? { sidebarCollapsed: mark.hasAttribute("data-sidebar-collapsed") } : {};
};

const sidebarDefault: Width = { min: 200, default: 248 };
/** What a column without a width keeps at least: the concept's main column, 400 px (as in v2.css). */
const flexibleMin = 400;

/**
 * A pane's head and its toolbar as one block (look rule 30): the pane hands its toolbar to its head's `Bar`, which
 * stands it between its start and its end, so the bar stays one box (it measures what it folds) and the order of the
 * Tab key is the order on the screen. The first bar made in the head claims the block, so a bar inside it finds it
 * taken; it tells the pane what it made of it: `""` (the toolbar under the start and the end, or beside them where the
 * pane is wide), `"row"` (no start: the toolbar beside the end) or `undefined` (no toolbar). Told while the parts are
 * made, so the server and the first render agree.
 */
type HeadBlock = () =>
  | {
      /** The pane's toolbar, while its status is one. */
      toolbar: () => JSX.Element | undefined;
      /** Whether the toolbar holds nothing set (a FilterBar without a filter): it then stands in the head's own row. */
      quiet: () => boolean;
      /** A FilterBar beside a StatusRow: `"quiet"` while it ends the status row's row, `"set"` once it has a row of its own. */
      pair: () => "quiet" | "set" | undefined;
      tell: (block: string | undefined) => void;
    }
  | undefined;
const HeadBlockContext = createContext<HeadBlock>();

/**
 * The working surface of an app: a sidebar, a head and the columns below it, with one hairline between columns and
 * a grip on every line that moves. On the phone the sidebar leaves and columns become pages.
 *
 * It renders on the server: the frame, its columns, heads and bars are markup, and only what needs the browser loads
 * script, through `attachWorkspace` (the page's frame entry calls `attachWorkspaces`; a Workspace inside an island
 * attaches itself). Keep the islands small: a control, a row's actions, a list that updates.
 *
 * The sidebar stands beside the columns while the workspace holds it at its default width and every column at its
 * minimum, with the lines between them; a detail it declares (`detail`) counts also while it is closed. Where it does
 * not (a tablet, a narrow window), the sidebar is a drawer from the start of the window, opened by a button at the
 * start of the head; on a standalone phone the same sidebar opens as a sheet. Picking an entry closes it. The stylesheet decides this from the workspace's own width, on
 * the server's page too, so nothing moves when the page comes alive. The drawer holds the sidebar's own nodes while it
 * is open, so its scroll position and open folds stay. The rule is a `<style>` of the workspace; a page whose content
 * security policy allows no inline style keeps the sidebar as a column.
 */
export const Workspace = (incoming: WorkspaceProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const dock = createMemo(() => (typeof props.touch === "object" ? props.touch : undefined));
  const locale = useLocale();
  const words = () => resolveWorkspaceMessages(locale());
  const layout = useContext(LayoutContext);
  const width = () => props.sidebarWidth ?? sidebarDefault;
  // A part passed as JSX is made once, here, and read from here: reading the prop again would make it again (the
  // server's `Show` reads `when` more than once), and the browser would look for nodes the server never sent.
  const id = createUniqueId();
  // what each Nav of the sidebar holds, so the Workspace knows whether its rail can show it all
  const [navs, setNavs] = createSignal<readonly ((look: RailLook) => boolean)[]>([]);
  const rail: Rail = {
    look: () => props.collapsible || undefined,
    claim: (nav, own) => {
      const fits = (look: RailLook) => look.fits(nav, !!own());
      setNavs((all) => [...all, fits]);
      return () => setNavs((all) => all.filter((each) => each !== fits));
    },
  };
  const sidebar = resolveChildren(() => <RailContext.Provider value={rail}>{props.sidebar}</RailContext.Provider>);
  const head = resolveChildren(() => props.head);
  const top = resolveChildren(() => props.top);
  // `detailEmpty` written as an object in JSX is a getter that makes its hero anew on every read: read it once here.
  const detailEmpty = createMemo(() => props.detailEmpty);
  const emptyHero = resolveChildren(() => detailEmpty()?.hero);
  const [columns, setColumns] = createSignal<readonly Column[]>([]);
  const register = (column: Column) => {
    setColumns((list) => [...list, column]);
    onCleanup(() => setColumns((list) => list.filter((other) => other !== column)));
  };
  // the detail the workspace declares, at its minimum; it counts open or closed
  const declared = () => (props.detail === undefined ? undefined : props.detail === true ? flexibleMin : props.detail);
  // Read where it is drawn, never ahead: on the server the panes register their columns while they render, after this
  // line, so a value computed here would not know an open detail yet.
  const empty = () =>
    declared() === undefined || columns().some((column) => column.detail)
      ? undefined
      : {
          text: detailEmpty()?.text ?? words().nothingSelected,
          hero: emptyHero(),
          widen: detailEmpty()?.widen === true,
        };
  // The columns are made here, before the workspace's own element: they register their widths as they are made, and the
  // server writes the element's attributes (its room) before it renders what stands inside it.
  const body = resolveChildren(() => <ColumnsContext.Provider value={{ register, empty }}>{props.children}</ColumnsContext.Provider>);
  // The room the sidebar needs beside the columns: its default, every column's minimum and the lines between them, in
  // the workspace's content box (inside its edge), which the container query measures. A declared detail counts at
  // its declared minimum, open or closed, so the room stays the same when it opens.
  const room = () => {
    const counted = columns().filter((column) => !column.away);
    const list = counted.filter((column) => !column.detail);
    const open = counted.filter((column) => column.detail);
    const detail = declared() ?? (open.length > 0 ? Math.max(...open.map((column) => column.need)) : 0);
    const panes = list.length + (detail ? 1 : 0);
    return width().default + 1 + list.reduce((sum, column) => sum + column.need, 0) + detail + Math.max(0, panes - 1);
  };
  const railSays = () => rail.look()?.words(locale());
  const collapsible = () => {
    const look = rail.look();
    return !!look && !!sidebar() && !!navs()[0] && navs().every((fits) => fits(look));
  };
  // without the provider (an island in the browser) from the page's mark, read once
  const page = layout.sidebarCollapsed === undefined ? pageLayout() : {};
  // whether the sidebar is shut now: the server's state, then every change `attachWorkspace` makes (its seam, Mod+Alt+S)
  const [shut, setShut] = createSignal(props.sidebarCollapsed ?? layout.sidebarCollapsed ?? page.sidebarCollapsed ?? false);
  createRenderEffect(() => {
    if (props.sidebarCollapsed !== undefined) setShut(props.sidebarCollapsed);
  });
  const accent = () => props.accent?.vars;
  // Below that room (from 1024 px on; the phone has its own pages) the sidebar is a drawer: one container query on
  // this workspace's width. It is the one rule here that is made per workspace, since the room is the workspace's own.
  // A sidebar its grip made wider gives way first when the window narrows, so the columns keep their minimum.
  const drawerRule = () => {
    const part = `.k2-ui [data-k2-ws="${id}"] > .k2-ws-`;
    return (
      `@media (min-width: 1024px) { ${part}side { max-width: calc(100% - ${room() - width().default}px); } ` +
      `@container k2-ws-${id} (width < ${room()}px) { ` +
      (collapsible()
        ? `${part}side { width: ${RAIL_PX}px; min-width: 0; max-width: none; } ${part}side + .k2-seam > .k2-grip { display: none; } } }`
        : `${part}side, ${part}side + .k2-seam { display: none; } ${part}main { --k2-ws-toggle: inline-flex; --k2-ws-drawer: 1; } } }`)
    );
  };
  let element: HTMLDivElement | undefined;
  // The sidebar's width while its grip has moved it; its default until then. It gives the columns at most what they
  // need beyond their minimum (the room above without the sidebar's default).
  const [side, setSide] = createSignal<number>();
  const sideWidth = () => side() ?? width().default;
  const sideGrip = (): SeamGrip => ({
    label: (collapsible() && railSays()?.[shut() ? "sidebarSeamCollapsed" : "sidebarSeam"]) || (props.sidebarLabel ?? "Sidebar"),
    width: width(),
    value: sideWidth,
    onChange: setSide,
    direction: () => 1,
    measure: () => {
      if (!element) return undefined;
      const now = element.querySelector(":scope > .k2-ws-side")?.getBoundingClientRect().width;
      return now ? { now, max: element.clientWidth - room() + width().default } : undefined;
    },
    collapse: collapsible()
      ? {
          collapsed: shut,
          onCollapse: (next) => element && rail.look()?.collapse(element, next),
          text: () => railSays()?.sidebarCollapsed ?? "",
        }
      : undefined,
  });
  // In an island the Workspace is alive itself; on the server's page the frame entry attaches it. A sidebar or a collapse
  // button that comes or goes renders its elements anew, so the workspace attaches again to the new ones.
  const bound = createMemo(() => `${Boolean(sidebar())}:${collapsible()}`);
  // A chunk that did not load leaves the page's controls dead: the notice says so and offers to reload the page, the
  // likely cause being a page from an older release.
  const [attachFailed, setAttachFailed] = createSignal(false);
  createEffect(() => {
    if (props.touch && element) onCleanup(watchTouch(element));
  });
  onMount(() => {
    if (element) {
      const target = element;
      const follow = new MutationObserver(() => collapsible() && setShut(target.hasAttribute("data-collapsed")));
      follow.observe(target, { attributeFilter: ["data-collapsed"] });
      onCleanup(() => follow.disconnect());
    }
    createEffect(
      on(bound, () => {
        const target = element;
        if (target)
          withAttach(
            ({ attachRenderedWorkspace }) => attachRenderedWorkspace(target),
            () => setAttachFailed(true),
          );
      }),
    );
  });
  return (
    <div
      ref={element}
      class="k2-ws"
      data-k2-workspace=""
      data-k2-touch={props.touch ? "" : undefined}
      data-dock={
        props.touch && (dock()?.menu || dock()?.back || props.primary)
          ? dock()?.menu && dock()?.back
            ? "two"
            : dock()?.menu || dock()?.back
              ? "one"
              : "action"
          : undefined
      }
      data-k2-part="Workspace"
      data-k2-ws={id}
      data-collapsible={collapsible() ? "" : undefined}
      data-collapsed={collapsible() && shut() ? "" : undefined}
      // the room its sidebar's grip leaves the columns, for the grip of a server's workspace (`attachWorkspace`)
      data-k2-room={sidebar() ? room() : undefined}
      data-k2-accent={accent() ? "" : undefined}
      data-plain={props.plain ? "" : undefined}
      style={custom({
        ...accent(),
        "--k2-ws-side": `${sideWidth()}px`,
        "--k2-ws-side-min": `${width().min}px`,
        "container-name": sidebar() ? `k2-ws-${id}` : undefined,
      })}
    >
      <Show when={sidebar()}>
        <aside id={`${id}-side`} class="k2-ws-side" data-k2-column="">
          {/* one stable box (no box of its own) around the sidebar: the drawer holds it, with what Solid renders in it */}
          <div class="k2-ws-side-body">{sidebar()}</div>
        </aside>
        <PaneSeam grip={sideGrip()} />
      </Show>
      <div class="k2-ws-main" data-k2-column="">
        <Show when={head() || sidebar()}>
          <div class="k2-slot" data-slot="head" data-toggle-only={head() ? undefined : ""}>
            <Show when={sidebar()}>
              {/* the drawer's button: it shows while the sidebar is a drawer, and `attachWorkspace` binds it */}
              <button
                type="button"
                class="k2-btn k2-ws-toggle"
                data-variant="ghost"
                data-icon-only=""
                aria-label={words().showSidebar}
                data-k2-tip={tipText()}
              >
                <Icon name="layout-sidebar" />
              </button>
              {/* the main action beside it while the sidebar is a drawer, as it stands in the sidebar's name row: from
                  1024 px no floating button, and the drawer would hide it (the phone floats it instead) */}
              {props.primary && (
                <span class="k2-ws-primary">
                  <ActionButton action={{ icon: "plus", ...props.primary }} variant="ghost" iconOnly />
                </span>
              )}
            </Show>
            {head()}
          </div>
        </Show>
        <Show when={top()}>
          <div class="k2-slot" data-slot="top">
            {top()}
          </div>
        </Show>
        {body()}
      </div>
      <Show when={sidebar()}>
        <style>{drawerRule()}</style>
      </Show>
      {/* Before the browser first paints, every head of the workspace folds as the live page will: the browser runs
          this line once, where it stands, after every rule of the workspace (a rule after it would change the room it
          measures). It calls `k2Fold`, which the page's head defines once (`foldScript`, fold-prepaint.ts); a page
          without it does nothing here. Made again in the browser it is empty, and a script made so never runs. */}
      <script innerHTML={isServer ? "self.k2Fold&&k2Fold(document.currentScript.parentElement)" : ""} />
      <Show when={dock()?.menu || dock()?.back}>
        <div class="k2-touch-nav">
          <Show when={dock()?.menu}>{(menu) => <ActionButton action={{ icon: "menu-2", ...menu() }} iconOnly />}</Show>
          <Show when={dock()?.back}>{(back) => <ActionButton action={{ icon: "arrow-left", ...back() }} iconOnly />}</Show>
        </div>
      </Show>
      <Show when={props.touch && props.primary}>
        {(action) => (
          <div class="k2-touch-action">
            <ActionButton action={action()} variant="primary" />
          </div>
        )}
      </Show>
      <Show when={!props.touch && props.primary}>
        {(action) => (
          <Show
            when={action().items}
            fallback={
              // the one `Button`, with the place's look: its reason, progress and disabled link come with it
              <FabButton action={action()} />
            }
          >
            {/* further choices, such as what "Neu" makes: the floating button opens them as its menu, a sheet on the phone */}
            {(items) => (
              <FabMenu icon={action().icon} disabled={action().disabled} items={items()}>
                {action().label}
              </FabMenu>
            )}
          </Show>
        )}
      </Show>
      {/* the page's one live region: `announce` says its news here, also from another island */}
      <Announcer />
      <Show when={attachFailed()}>
        <div class="k2-ui" data-k2-ws-failed="" style={{ display: "contents" }}>
          <section
            class="k2-ui k2-toasts"
            data-theme="light"
            data-k2-part="Toast"
            role="alert"
            popover="manual"
            ref={(region) => queueMicrotask(() => showPopover(region))}
          >
            <ol>
              <li class="k2-toast" data-type="error">
                <span class="k2-toast-text">{words().controlsFailed}</span>
                <button type="button" class="k2-btn" data-variant="text" onClick={() => window.location.reload()}>
                  <span class="k2-btn-label">{words().reloadPage}</span>
                </button>
              </li>
            </ol>
          </section>
        </div>
      </Show>
    </div>
  );
};

// ── Pane and Pane.Split ──────────────────────────────────────────────────────────────────────────────────────────

type SplitEntry = {
  readonly width?: PaneWidth;
  readonly label?: string;
  readonly persistIndex?: number;
  /** A context column (`side`): the split lets it give way to the end of the main column where it lacks the room. */
  readonly side?: PaneProps["side"];
  /** What the pane needs: its minimum, or what a split inside it needs beside each other, whichever is more. */
  readonly need: number;
  /** A detail (`Pane detail`): its room is the workspace's declared `detail`, open or closed. */
  readonly detail: boolean;
  /** A default preview occupies its detail's room but is not open on the phone. */
  readonly detailDefault?: boolean;
  element?: HTMLElement;
  /** What the server made of the pane, which the markup of an island around it holds. */
  sent?: unknown;
  /** The pane's width in px while its grip has moved it. */
  size?: Accessor<number | undefined>;
  /** Gives the pane a width; `undefined`: it stands at its own again. */
  resize?: (px: number | undefined) => void;
  persistence?: ReturnType<typeof widthCookieAttrs>;
};
/** The place of a declared detail while none is open: a pane without a width, which needs no room of its own. */
const emptyDetail: SplitEntry = { need: 0, detail: true };
/** A pane inside a split registers its width and name for the seam beside it, for as long as it exists. */
const SplitContext = createContext<(entry: SplitEntry) => void>();
/** Whether the split is a main column with one context column after it: then the context gives way where there is no room. */
const ContextualContext = createContext<Accessor<boolean>>();
/** The markup the server made of a part. */
const markupOf = (made: unknown): string | undefined =>
  typeof made === "object" && made !== null && "t" in made && typeof made.t === "string" ? made.t : undefined;
/** The same of an island or a client component around a part. */
const islandMarkup = (made: unknown): string | undefined => {
  const markup = markupOf(made);
  return markup && /^<solid-(?:island|client)\b/.test(markup) ? markup : undefined;
};
/** What a list of resolved children holds that renders something (`Show` and `{open && …}` leave the rest). */
const rendered = (item: unknown) => item !== undefined && item !== null && typeof item !== "boolean" && item !== "";
/** The motif of a place that waits for a choice; alone, so an island with a Workspace loads no other. */
const Preview = () => (
  <MotifFrame name="preview" auto>
    <g innerHTML={previewDrawing} />
  </MotifFrame>
);
/** What a column that is for a wide screen only says on the phone (`Pane wideOnly`). */
export type WideOnlyNote = {
  /** A few words above the sentence, such as "Set up tables on a computer". */
  title?: string;
  /** What the phone does instead, such as "You can edit records on your phone." */
  text: string;
  /** The way out on the phone, such as "Go to table". */
  action?: Action;
};
const wideNote = (note: string | WideOnlyNote): WideOnlyNote => (typeof note === "string" ? { text: note } : note);

export type PaneProps = {
  /** The head of this column: a `Bar` (56 px; 52 px for a reader beside a list) or `Tabs`. */
  head?: JSX.Element;
  /**
   * What stays under the head while the column scrolls: a `StatusRow` (52 px) above a list, or a `Bar` (40 px) with
   * the state of an open entry, such as "3 messages · Waiting for a reply · Tag" above a reader. With a `head` it is
   * one block: no line between them, close together; from 1080 px of the pane, or under a head of actions only, it
   * joins the head's row. The `FilterBar` of a list belongs in `filters`, right above the list. Here it stands above
   * everything else, for a view whose filters change several lists or only figures and charts:
   * a `FilterBar` joins the head only while nothing is set ("+ Filter"); with a filter set its
   * statements take a row of their own under the head on every width, and the head's start and end stay where they were.
   * A `FilterBar` with a `search` never joins it: it stands in the column, right above the table or the list and under
   * what `above` holds. It scrolls away with them while nothing is set, and stays under the head, above the column
   * heads, while a word or a filter is set or somebody uses it. A `StatusRow` beside it stays with the head.
   * Any other status (a `Bar`) keeps its own row under the head and draws no line under it; only a bar of tabs keeps
   * the line under its tabs.
   */
  status?: JSX.Element;
  /**
   * What stands above the search and the filters of the list and scrolls away with them: figures, a chart, `Pending`, a
   * `Notice`, the heading of the list. While somebody uses the search it stays on its place,
   * whatever comes or goes here. What replaces the list, such as a failure to load it, belongs in the `children`.
   */
  above?: JSX.Element;
  /**
   * The search and the filters of the list: a `FilterBar`, with or without a `search`. The pane draws it right above its
   * `children`, which then begin with the list, and below everything else: figures, charts, notices and the heading of
   * the list stand in `above`. Words, notices and figures that stand before the list among the `children` are drawn
   * above the bar as well. The bar scrolls away while nothing is set and stays in view while something is set or
   * somebody uses it; no row moves as that begins or ends.
   *
   * @example
   * <Pane
   *   head={<Bar start={<Tabs label="Views" items={views} />} />}
   *   above={<Figures label="Open orders" value={open()} />}
   *   filters={<FilterBar statements="below" query={query} state={state()} onChange={change} search={search} />}
   * >
   *   <Table label="Orders" rows={rows()} columns={columns} />
   * </Pane>
   */
  filters?: JSX.Element;
  /**
   * A column that can be dragged wider: its minimum and default width; `narrow`: the default in a split narrower than
   * 1080 px, such as a list of 432 px that gives an open record more room at 340. With `wide: "table"` a list beside
   * a detail starts at 41% of the viewport when the split has 1400 px (clamped to 768–1100 px). `{ fixed }`: one width, no grip. Only
   * inside `Pane.Split`.
   */
  width?: PaneWidth;
  /** Let three-line list rows read as a table from 768 px of desktop column width. Reports changes for the column's controls. */
  onTabularChange?: (tabular: boolean) => void;
  /** Stable cookie slot (0–63) inside a persistent split. Omit to keep this pane transient; never reuse a slot. */
  persistIndex?: number;
  /** The name of the column and of its grip, such as "List". */
  label?: string;
  /**
   * The detail of a list (a reader): beside the list on a wide screen. On the phone, while it is there (something is
   * open), it is the page and the list gives way; render it only while something is open. What is open belongs in
   * the address, so reload, back and forward show the same. A detail that closes in place hands the focus back to
   * what opened it, such as the row. Its room is the workspace's `detail`, also for a detail in a split inside a column:
   * declare it there, so the sidebar does not jump when the detail opens.
   */
  detail?: boolean;
  /** With `detail`: an automatic preview on wide screens; on the phone keep the list until an explicit selection. */
  detailDefault?: boolean;
  /**
   * The way back to the list on the phone, where the detail is a page of its own, such as "Inbox". Give it an
   * `href`: the address of the list without the open entry. While it is there, the head of the workspace gives way on
   * the phone, so the way back is the one bar above the detail; it is the part `Back`, which a shell may show in its
   * own bar instead. Mark the close × of the detail's head `Button closes`: with `back` it gives way on the phone, so
   * the detail has one way back there. A pane without a `head` (an editor, whose name stood in the workspace's head)
   * names itself after the way back by its `label`: "‹ Werkstatt  Notizen.md".
   */
  back?: Action;
  /**
   * `"sheet"`: on the phone the detail opens as a sheet over what it belongs to, instead of a page of its own: the list
   * or the note stays in sight behind it, dimmed, and keeps its head. The sheet stands 14 px below the window's top
   * with a grip, scrolls inside, and closes by a swipe down, a tap on the dimmed content, Escape or its head's
   * `Button closes`; each of them takes its `back`, so the address stays the one truth. While it is open the focus stays
   * inside. On a wide screen it is the detail beside the list as before. Needs `detail` and `back`.
   */
  phone?: "sheet";
  /**
   * The content brings the pane's identity head itself, such as a ported screen's head with the item's name and facts:
   * the way back then carries itself alone ("‹ Planning"), so the name stands once on the page, in that head.
   */
  ownHead?: boolean;
  /**
   * With `ownHead`: that head's deeds (its buttons and its "…") on the phone, at the end of the way back's row, as a
   * `RecordHead`'s stand there with `headScrolls`: each a symbol without a frame, room for two and "…". The way back's
   * name ends before them; a deed that `closes` gives way to the way back, and one that `floats` to the floating button.
   * A deed with a symbol keeps only its symbol, its words stay its name. Give the same deeds the head shows on a
   * wide screen and leave them out of the head on the phone, so each deed is there once. On a wide screen they are not
   * there, also with `wideBack`. The server draws them, so nothing moves when the page comes alive.
   */
  backActions?: JSX.Element;
  /**
   * The head scrolls away with the column: for a record's page whose `RecordHead` (the pane's `head`) is tall, with its
   * facts. The full head stands first in the column and scrolls like the rest; once no more of it is in sight than its
   * line, that line fades in over the pane's top (56 px): its sign, its name (whole: the facts give way first; no sign
   * of a problem or a note beside it), its facts as far as they fit beside it (from the first) and the same deeds. The
   * head's `tabs` stick under the line. On the phone the head scrolls away whole, its tabs with it, and no line comes:
   * the way back (`back`) stays and carries the head's deeds at its end, room for two and "…" (`Button wideOnly` leaves one
   * out there); without a way back the deeds go with the head.
   * Nothing changes its height, so nothing moves while it scrolls. The server draws the full head
   * and the line unseen and out of reach; while it shows, its deeds are there to press and to reach with the Tab key,
   * and what repeats the head is hidden from assistive technology. A fact repeats in the line only with a text or a
   * number as its value. Not for a pane whose content scrolls itself (a large table): there the `RecordHead` gives way
   * to the rows on its own on a wide screen, down to its line of 60 px (pane-head-shrink.ts), and on the phone it
   * scrolls away with them (pane-head-away.ts). Not in a phone's sheet
   * (`phone="sheet"`), whose head stays where its grip is.
   */
  headScrolls?: boolean;
  /**
   * The way back shows on a wide screen too: for a page that stands in the place of another one, not beside a list,
   * such as a discussion in the place of its room's stream ("‹ Spring exhibition").
   */
  wideBack?: boolean;
  /**
   * The context column (quieter sections): the info column of a record, what a form feeds, a chart beside a table, or
   * the right half of a detail that grows on a large screen (who and what happened, beside what it is).
   *
   * In a `Pane.Split` of exactly one main column and this context column after it, the context stands beside the main
   * column only where the split holds both at their default widths (a column without a `width` at 400 px). With less
   * room it gives way to the end of the main column: the split then scrolls in one piece, the main column first and
   * the context under it at the full width, so the main column is never squeezed and nothing hides; and it needs no
   * room of the workspace, so the sidebar never becomes a drawer for it. `{ from }` asks for more room, in px of the
   * split, for a main column that needs it, such as a table (`{ from: 1400 }`: a large screen); never less than the
   * defaults. The rule is a `<style>` beside the split, made from these widths on the server too; a page whose content
   * security policy allows no inline style keeps the context column beside, as in any other split, and so does a split
   * with no place above it that measures (`k2-host`: a Workspace's main column or a pane), such as one in a dialog or a
   * sidebar. `side` belongs on the inner column only: an outer `Pane detail` with `side` becomes the context column of
   * the list and moves under it. Outside a `Pane.Split` (both columns right in a `Workspace`) `side` does nothing: the
   * context column stands under the main column at every width at its own width, and leaves the main column a sliver.
   *
   * In any other split (a list, its reader and an info column) it stands beside as every column does and counts
   * toward the room of the workspace. An island of its own around a pane changes none of this; a `.client.tsx` around one
   * does, as the server does not draw it and so counts it nowhere: the split then never gives way.
   *
   * A context column that does not belong under a long list, such as figures beside a list of receipts, gives way to a
   * `Button opensSide` in the main column (its head or its status row) instead: while the split stacks it, the column
   * and its line are not there, the button is, and it opens the column as a drawer from the end of the window (on the
   * phone as a sheet), as wide as the column; Escape, a press beside it or the split's room coming back close it, not
   * a bar that moves the button into its "…" meanwhile (the focus then goes to the "…"), and
   * the column is the same column again, with what Solid renders in it. Beside, the button is not there. Whatever stands
   * in the split can tell how its context column stands: wrapped, the split sets `--k2-stacked: 1` (on the phone every
   * split), for a style query or `getComputedStyle`; beside, it is not set.
   */
  side?: boolean | { from: number };
  /**
   * A name under which the page keeps this column's scroll position, such as "mail-list": back and forward bring
   * the list back where it was (the page restores every `data-scroll-preserve` region, as v1's `ScrollArea` does).
   */
  scrollKey?: string;
  /**
   * The content stands in the middle of the column: across at its own measure, at most that of four cards (4 × 240 px
   * with their gaps, between the text edges), and in the middle of the height where it fits. Taller content starts at
   * the top and scrolls, as in any pane; on the phone it always starts at the top. For a page with little on it and
   * nothing beside it, such as the first start of an app without any data: one line and a few `Tiles`. A line of text
   * stands centred over them, on the phone at the start. It draws no
   * line and no box of its own, and it is CSS alone, so the server's first render already stands there.
   */
  center?: boolean;
  /**
   * A task for a wide screen only, such as setting up a table, which is done on a computer: on the phone the column
   * shows this one sentence (`Empty` with the motif `preview`) in place of its content, under its head and its way back.
   * Server and phone draw the same; the stylesheet chooses, so nothing moves when the page comes alive. Its head stays
   * above the column (`headScrolls` does not apply), so the phone keeps it while the column gives way. With a
   * `title`, the sign, the title, the sentence and a way out (`action`, such as "Go to table") stand in the middle of
   * the column.
   */
  wideOnly?: string | WideOnlyNote;
  /**
   * This column is what the page prints, such as the open conversation of a reader: on paper the column alone at its
   * full length, with its head's title and its content, and without the page around it or its controls (buttons,
   * menus, fields, tabs, the way back, chips that only act). Rows and notices stay whole on a page. Paper is light,
   * also from a dark page. Any print prints it: the app's "Print" only calls `window.print()`, and Ctrl+P or the
   * browser's menu do the same. One column of a page has it. It changes nothing on screen.
   */
  print?: boolean;
  /**
   * The buttons that end a form with a page of its own, the main one last, such as "Cancel" and "Save", as in
   * a dialog's foot. On a wide screen they stand in a bar at the end of the content. On the phone (under 1024 px) the bar
   * stands fixed at the bottom of the window across its whole width, above the safe area, whatever scrolls (the
   * column, the page of a split, a sheet), its buttons 48 px high and the main one taking the room the others leave. The
   * page keeps 24 px and the bar free under its end and a field that takes the focus scrolls above the bar, so the bar
   * covers nothing; toasts and a `ProgressTray` stand above it. An on-screen keyboard covers the bar, which stays on the
   * window's bottom. The fixed bar is the one marked `footFixed`; every other foot stays a bar at the end of its pane.
   * A form whose main action must stay in reach takes a foot; a short one may end in a plain `Bar`, which as the pane's
   * last part draws no line below, as the last section. Bars and sections share one rule: the floating bars after them
   * do not count, a foot that shows at that width does (a `footPhoneOnly` foot only on the phone), so a bar or a
   * section right before it keeps its line. A form whose foot
   * saves needs no `UnsavedBar`; where a pane has both, the bar stands 8 px above the fixed foot on the phone.
   * Without `footFixed`, a quiet `Text` note wraps in its own area after the content; a preceding Canvas is separated
   * by the pane's line. With `Canvas height="fill"`, the drawing scrolls above the foot.
   * A single `Bar` with both `start` and `end` and no `footFixed` spans the pane. It sits at the bottom of a short
   * pane and follows the last row of a long table as you scroll.
   */
  foot?: JSX.Element;
  /**
   * On the phone (under 1024 px) this pane's `foot` stands fixed at the bottom of the window, as described there. Mark
   * the one foot that holds the page's main action: at most one marked foot shows at a time (in development a second
   * one is warned about in the console). A marked foot counts only while its pane shows: not under a hidden element,
   * not in a column beside an open detail of its split (the phone shows the detail alone, or a sheet over the page)
   * and not in a pane that is `wideOnly`. So a list and its detail may both mark their foot, and the detail's stands
   * fixed while it is open. The mark is in the server's markup, so nothing moves when the page comes alive. While the
   * marked foot shows, the `Workspace primary` does not float on the phone: the foot holds the page's main action.
   */
  footFixed?: boolean;
  /**
   * The foot is for the phone only (under 1024 px): a wide screen does not draw it, so its action stands once, in the
   * head as a `Button wideOnly`, and on the phone once, in the foot (marked `footFixed`, it stands fixed there). Server
   * and phone draw the same; the stylesheet alone hides it, so nothing moves when the page comes alive or the window
   * crosses 1024 px. Read once, as the pane is made.
   */
  footPhoneOnly?: boolean;
  /** Bands, rows, sections; the pane pads nothing. */
  children?: JSX.Element;
};

// A column that scrolls (`Pane`, below, with `Pane.Split`).
const PaneColumn = (incoming: PaneProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  // the width the grip beside it gave it; its default until then
  const [size, setSize] = createSignal<number>();
  // what a split inside this column needs beside each other (see `InnerContext`); the column needs the larger of that
  // and its own minimum, and says so to the split it stands in or to the workspace, at any depth
  const [inner, setInner] = createSignal<readonly Accessor<number>[]>([]);
  // the split that stands in this column's content, at any depth; `splitOnly` below asks whether it is all the column
  // holds, by its box, so a split that has gone (`Show`) no longer counts
  const [hosted, hostSplit] = createSignal<HostedSplit>();
  const registerInner = (need: Accessor<number>) => {
    setInner((list) => [...list, need]);
    onCleanup(() => setInner((list) => list.filter((other) => other !== need)));
    return hostSplit;
  };
  // a fixed column needs its one width; one that can be dragged, its minimum
  const own = () => (props.width === undefined ? flexibleMin : draggable(props.width) ? props.width.min : columnPx(props.width));
  const need = () => Math.max(own(), ...inner().map((each) => each()));
  const narrow = () => (draggable(props.width) ? props.width.narrow : undefined);
  const entry: SplitEntry = {
    get width() {
      return props.width;
    },
    get label() {
      return props.label;
    },
    get persistIndex() {
      return props.persistIndex;
    },
    get side() {
      return props.side;
    },
    get need() {
      return need();
    },
    get detail() {
      return props.detail === true;
    },
    get detailDefault() {
      return props.detail === true && props.detailDefault === true;
    },
    size,
    resize: setSize,
  };
  const split = useContext(SplitContext);
  split?.(entry);
  // an island that draws this column knows nothing of the split around it in the server's page: the column takes the
  // width of its place there (`standAtPlace`)
  if (!split)
    createEffect(() => {
      const pane = section;
      const width = props.width;
      if (pane && draggable(width))
        standAtPlace(pane, setSize, () => {
          const at = keptAt(pane);
          return at && retainedWidth(at, at.index, width);
        });
    });
  const contextual = useContext(ContextualContext);
  // a column at the top of a workspace tells it what it needs; panes inside this one are not its columns, but what a
  // split inside it needs counts. A context column beside a single main column needs nothing: where there is no room
  // beside, it stands under the main column.
  useContext(ColumnsContext)?.register({
    get need() {
      return need();
    },
    get detail() {
      return props.detail === true;
    },
    get away() {
      return Boolean(props.side) && (contextual?.() ?? false);
    },
  });
  // whether the status is a toolbar of the list (StatusRow, FilterBar): only a toolbar joins the head as one block
  const [toolbars, setToolbars] = createSignal<readonly StatusToolbar[]>([]);
  // A FilterBar beside the list's StatusRow (#5792): while nothing is set "+ Filter" ends the status row's row, never a
  // row of its own; once a filter is set the statements take a row under it (v2.css `data-pair`)
  const pair = () => {
    const filter = toolbars().find((toolbar) => toolbar.filter);
    if (!filter || !toolbars().some((toolbar) => !toolbar.filter)) return undefined;
    return filter.quiet() ? "quiet" : "set";
  };
  // the pane's floating bars, never two at once (pane-float.ts): its head, status and content share them
  const float = createPaneFloat();
  const foot = resolveChildren(() => props.foot);
  // the deeds of the content's own head at the way back's end (`backActions`), resolved once for the check and the row
  const backActions = resolveChildren(() => props.backActions);
  // the foot that stands fixed on the phone (`footFixed`): `unsaved` while an UnsavedBar of this pane shows and stands
  // on it; the bar holds the pane's float while it is made, before this foot, so the server writes the same
  const fixed = () => (props.footFixed && foot() ? (float.unsaved() ? "unsaved" : "") : undefined);
  // a foot for the phone only (`footPhoneOnly`), read once as the pane is made: the stylesheet leaves it out on a wide screen
  const phoneOnly = props.footPhoneOnly ? "" : undefined;
  // The content is made first, also on the server: its floating bars tell the pane which of them shows before the
  // status row (which may take what is chosen) is made, so the server's picture is the live one.
  const content = resolveChildren(() => (
    <ColumnsContext.Provider value={undefined}>
      <PaneFloatContext.Provider value={float}>
        <InnerContext.Provider value={registerInner}>{props.children}</InnerContext.Provider>
      </PaneFloatContext.Provider>
    </ColumnsContext.Provider>
  ));
  const status = resolveChildren(() => (
    <PaneFloatContext.Provider value={float}>
      <StatusToolbarContext.Provider value={setToolbars}>{props.status}</StatusToolbarContext.Provider>
    </PaneFloatContext.Provider>
  ));
  // the search and the filters of the list (`filters`): they count themselves in on their own, never with the head
  const [listBars, setListBars] = createSignal<readonly StatusToolbar[]>([]);
  const filters = resolveChildren(() => (
    <PaneFloatContext.Provider value={float}>
      <StatusToolbarContext.Provider value={setListBars}>
        <ListFiltersContext.Provider value={true}>{props.filters}</ListFiltersContext.Provider>
      </StatusToolbarContext.Provider>
    </PaneFloatContext.Provider>
  ));
  // the head's bar takes the toolbar between its start and its end, and says what it made of it
  const [block, setBlock] = createSignal<string>();
  // a head that scrolls away draws its line with the pane's way back (`headScrolls`); not in a phone's sheet, whose head
  // is its grip's place and stays
  const scrolls = { back: () => props.back };
  const scrolling = () => props.headScrolls === true && !(props.detail === true && props.phone === "sheet" && props.back !== undefined);
  const head = resolveChildren(() => {
    let taken = false;
    const claim: HeadBlock = () => {
      if (taken) return;
      taken = true;
      onCleanup(() => {
        taken = false;
        setBlock();
      });
      return {
        toolbar: () =>
          toolbars().length > 0 &&
          !toolbars().some((toolbar) => toolbar.search?.() || toolbar.ownRow?.()) &&
          !listBars().some((bar) => bar.field?.())
            ? status()
            : undefined,
        quiet: () => toolbars().length > 0 && toolbars().every((toolbar) => toolbar.quiet()),
        pair,
        tell: setBlock,
      };
    };
    return (
      <PaneFloatContext.Provider value={float}>
        <HeadScrollsContext.Provider value={scrolling() ? scrolls : undefined}>
          <HeadBlockContext.Provider value={claim}>{props.head}</HeadBlockContext.Provider>
        </HeadScrollsContext.Provider>
      </PaneFloatContext.Provider>
    );
  });
  // a task for a wide screen keeps its head above the column: on the phone the column gives way to its sentence
  const rolls = () => scrolling() && Boolean(head()) && !props.wideOnly;
  // A split that is all the column holds (no head that scrolls away, no foot): from 1024 px it takes the column's
  // height and each of its panes scrolls on its own (v2.css `data-split-only`). The split's box is the same object on
  // the server and in the browser, so both draw the same.
  const splitOnly = () => {
    const split = hosted();
    if (!split || rolls() || foot() || filters.toArray().some(rendered)) return false;
    const items = content.toArray().filter(rendered);
    // (a bar of unsaved changes floats over the column)
    return items.length === (split.styled() ? 2 : 1) + (float.unsaved() ? 1 : 0) && items.some((item) => item === split.box);
  };
  const above = resolveChildren(() => <PaneFloatContext.Provider value={float}>{props.above}</PaneFloatContext.Provider>);
  // A FilterBar with a search leaves the head and stands in the column, above its table (`k2-filters`, v2.css): the
  // whole status, or beside a StatusRow the bar alone, found by its box, the same on the server and in the browser. In
  // a column that does not scroll (a split that is all it holds), or whose head scrolls away, it stays with the head.
  const parted = createMemo(() => {
    const searches = toolbars().flatMap((toolbar) => toolbar.search?.() ?? []);
    if (searches.length === 0 || rolls() || splitOnly()) return { head: status() };
    const held = () => searches.some((search) => search.held());
    const block = () => searches.some((search) => search.block());
    if (searches.length === toolbars().length) return { list: status(), held, block };
    const boxes = searches.map((search) => search.box());
    const items = status.toArray();
    if (!boxes.every((box) => items.some((item) => item === box))) return { head: status() };
    const own = (item: unknown) => boxes.some((box) => box === item);
    return { head: items.filter((item) => !own(item)), list: items.filter(own), held, block };
  });
  // What the column draws: first what stands above the bar, then the bar, then the list. Words, notices and figures that
  // an application puts beside the bar or before the list go above the bar (list-place.ts).
  const raised = new WeakSet<object>();
  const column = createMemo(() => {
    const status = parted();
    const given = filters.toArray().filter(rendered);
    const items = content.toArray();
    const split = splitAtList(items, given.length > 0, raised);
    // (a bar of controls of the application's own, such as a period, is the bar where it stands there alone)
    const bare = given.every(saysOnly);
    const lead = bare ? split.lead : [...given.filter(saysOnly), ...split.lead];
    const bars = listBars().flatMap((toolbar) => toolbar.search?.() ?? []);
    const own = bare ? given : given.filter((item) => !saysOnly(item));
    return {
      list: own.length === 0 ? status.list : status.list === undefined ? own : [status.list, own],
      held: () => (status.held?.() ?? false) || bars.some((bar) => bar.held()),
      block: () => (status.block?.() ?? false) || bars.some((bar) => bar.block()),
      lead: lead.length > 0 ? lead : undefined,
      content: split.lead.length > 0 ? split.list : content(),
    };
  });
  // A part that moves from the list to above the bar leaves the list first: the two places are drawn one after the other.
  const [lead, setLead] = createSignal(untrack(() => column().lead));
  createEffect(
    on(
      () => column().lead,
      (next) => setLead(next),
      { defer: true },
    ),
  );
  // The head and its status, above the column or, for a head that scrolls away, first in it. A head with a toolbar in
  // its bar is one block; any other status keeps its own place under the head (the bar that told the block takes it
  // back when it goes).
  const slots = () => (
    <>
      <Show when={head()}>
        <div
          class="k2-slot"
          data-slot="head"
          data-block={block()}
          data-over-search={block() === undefined && column().block?.() ? "" : undefined}
        >
          {head()}
        </div>
      </Show>
      <Show when={parted().head && block() === undefined}>
        <div class="k2-slot" data-slot="status" data-pair={pair()}>
          {parted().head}
        </div>
      </Show>
    </>
  );
  let section: HTMLElement | undefined;
  const [tabular, setTabular] = createSignal<boolean>();
  onMount(() => {
    const pane = section;
    if (!pane || !props.onTabularChange) return;
    const desktop = window.matchMedia("(min-width: 64rem)");
    const update = () => {
      const wide = desktop.matches && pane.clientWidth >= 768;
      if (wide === tabular()) return;
      setTabular(wide);
      props.onTabularChange?.(wide);
    };
    const observer = new ResizeObserver(update);
    observer.observe(pane);
    desktop.addEventListener("change", update);
    update();
    onCleanup(() => {
      observer.disconnect();
      desktop.removeEventListener("change", update);
    });
  });
  const sheet = () => props.detail === true && !props.detailDefault && props.phone === "sheet" && props.back !== undefined;
  // `phone="sheet"`: the detail watches the phone's sheet (pane-sheet.ts), loaded only for such a detail
  createEffect(() => {
    const pane = section;
    if (!sheet() || !pane) return;
    let stop: (() => void) | undefined;
    let gone = false;
    void import("./pane-sheet").then(({ watchPaneSheet }) => {
      if (!gone) stop = watchPaneSheet(pane);
    });
    onCleanup(() => {
      gone = true;
      stop?.();
    });
  });
  // `print`: the column watches the browser's print (pane-print.ts), loaded only for such a column
  createEffect(() => {
    const pane = section;
    if (!props.print || !pane) return;
    let stop: (() => void) | undefined;
    let gone = false;
    void import("./pane-print").then(({ watchPanePrint }) => {
      if (!gone) stop = watchPanePrint(pane);
    });
    onCleanup(() => {
      gone = true;
      stop?.();
    });
  });
  // In development: a second marked foot that the page shows stands fixed on the same place; the workspace is watched
  // while this pane's foot is marked, and says so once (`watchFixedFeet`).
  // Loaded only in development (pane-foot-watch.ts): production pays nothing for it, not even its bytes.
  if (DEV)
    createEffect(() => {
      const workspace = props.footFixed ? section?.closest("[data-k2-workspace]") : undefined;
      if (!workspace) return;
      let stop: (() => void) | undefined;
      let gone = false;
      void import("./pane-foot-watch").then(({ watchFixedFeet }) => {
        if (!gone) stop = watchFixedFeet(workspace);
      });
      onCleanup(() => {
        gone = true;
        stop?.();
      });
    });
  // A detail appears because something opened it, which then has the focus (the row). When the detail goes while the
  // focus is in it (its way back, its close button), the focus returns there instead of falling to the page.
  onMount(() => {
    if (!props.detail) return;
    const opener = document.activeElement;
    if (!(opener instanceof HTMLElement) || opener === document.body || section?.contains(opener)) return;
    onCleanup(() => {
      const inside = section?.contains(document.activeElement) ?? false;
      queueMicrotask(() => {
        const lost = inside || document.activeElement === null || document.activeElement === document.body;
        if (lost && opener.isConnected) opener.focus();
      });
    });
  });
  const pane = (
    <section
      ref={(element) => {
        entry.element = element;
        section = element;
      }}
      class="k2-pane"
      data-k2-part="Pane"
      data-k2-column=""
      aria-label={props.label}
      data-width={props.width ? "" : undefined}
      data-tabular-first={props.onTabularChange && tabular() === undefined ? "" : undefined}
      data-tabular={tabular() ? "" : undefined}
      data-wide-table={draggable(props.width) && props.width.wide && size() === undefined ? "" : undefined}
      data-narrow={narrow() !== undefined && size() === undefined ? "" : undefined}
      data-k2-width-key={entry.persistence?.["data-k2-width-key"]}
      data-k2-width-index={entry.persistence?.["data-k2-width-index"] ?? (split ? undefined : props.persistIndex)}
      data-k2-width-max={entry.persistence?.["data-k2-width-max"]}
      data-k2-width-default={draggable(props.width) ? props.width.default : undefined}
      data-detail={props.detail ? "" : undefined}
      data-detail-default={props.detail && props.detailDefault ? "" : undefined}
      data-phone={sheet() ? "sheet" : undefined}
      data-sheet-head={sheet() && head() ? "" : undefined}
      data-side={props.side ? "" : undefined}
      data-wide-back={props.wideBack && props.back ? "" : undefined}
      data-center={props.center ? "" : undefined}
      data-wide-only={props.wideOnly ? "" : undefined}
      data-head-scrolls={rolls() ? "" : undefined}
      data-print-region={props.print ? "" : undefined}
      style={custom({
        "--k2-pane-w": props.width ? `${size() ?? columnPx(props.width)}px` : undefined,
        "--k2-pane-min": props.width ? `${draggable(props.width) ? props.width.min : columnPx(props.width)}px` : undefined,
        "--k2-pane-narrow": narrow() === undefined ? undefined : `${narrow()}px`,
      })}
    >
      {/* the way back shows on the phone (with `wideBack` everywhere), above the head; a public part, so a shell can find it */}
      <Show when={props.back}>
        {(back) => (
          // a sheet's way back closes it; it is no part `Back` a shell takes into its bar, as the list stays the page
          <div class="k2-pane-back" data-k2-part={sheet() ? undefined : "Back"}>
            {/* a long name is cut with "…"; the whole name is the hint under the pointer */}
            <ActionButton action={{ icon: "chevron-left", ...back() }} variant="text" titled />
            {/* the workspace's head gives way here: a pane without a head of its own names what stands open */}
            <Show when={!head() && !props.ownHead && props.label}>
              {(label) => (
                // the page's name for assistive technology too: it heads the pane as its title would
                <span class="k2-pane-back-name" role="heading" aria-level={2}>
                  {label()}
                </span>
              )}
            </Show>
            {/* the deeds of the content's own head stand at the row's end on the phone (`backActions`) */}
            <Show when={backActions()}>
              <span class="k2-pane-back-end">{backActions()}</span>
            </Show>
          </div>
        )}
      </Show>
      {/* A head and its status row are one block (look rule 30): no line between them, close together, and where
          the pane is wide, or the head has no start, the status row joins the head's row. Decided while the parts are
          made, the same on the server. */}
      <Show when={!rolls()}>{slots()}</Show>
      <div
        class="k2-scroll"
        data-scroll-preserve={props.scrollKey}
        data-split-only={splitOnly() ? "" : undefined}
        // the search of the list stands in this column: it scrolls away (`""`) or stays in view (`"held"`)
        data-filters={column().list === undefined ? undefined : column().held?.() ? "held" : ""}
      >
        {/* a head that scrolls away stands first in the column, its status after it (`headScrolls`) */}
        <Show when={rolls()}>{slots()}</Show>
        <Show when={above() !== undefined || lead() !== undefined || column().list !== undefined}>
          <div class="k2-above" data-empty={above.toArray().some(rendered) || lead() ? undefined : ""}>
            {above()}
            {lead()}
          </div>
        </Show>
        <Show when={column().list !== undefined}>
          <div class="k2-filters">{column().list}</div>
        </Show>
        {column().content}
        {/* the form's buttons, in the column after its content; on the phone the marked one stands on the window's
            bottom (`footFixed`, v2.css) */}
        <Show when={foot()}>
          <div class="k2-slot" data-slot="foot" data-phone-only={phoneOnly} data-foot-fixed={fixed()}>
            <div class="k2-bar">
              <div class="k2-bar-end">{foot()}</div>
            </div>
          </div>
        </Show>
      </div>
      {/* beside the column, not in it: the column's own order (its last part, a centred start) stays as it is */}
      <Show when={props.wideOnly}>
        {(note) => (
          <div class="k2-wide-note">
            <EmptyFrame {...wideNote(note())} picture={<Preview />} />
          </div>
        )}
      </Show>
    </section>
  );
  if (isServer) entry.sent = pane;
  return pane;
};

// Panes side by side inside content (`Pane.Split`, below).
const PaneSplit = (props: {
  /** A separate history key for the stack on narrow screens. Changing it starts the new stack at the top. */
  scrollKey?: string;
  /** Stable cookie key, server-read widths, and the largest retained width. Panes opt in with `persistIndex`. */
  persist?: WidthPersistence;
  /** The panes side by side; a pane that is not there is `undefined`. */
  children: JSX.Element;
}) => {
  const [entries, setEntries] = createSignal<readonly SplitEntry[]>([]);
  const register = (entry: SplitEntry) => {
    const index = entry.persistIndex;
    const persist = props.persist;
    // Explicit slots survive conditional siblings and a pane that unmounts and returns in the same split.
    if (index !== undefined && Number.isInteger(index) && index >= 0 && index < 64 && draggable(entry.width) && persist) {
      const initial = retainedWidth(persist, index, entry.width);
      if (initial !== undefined) entry.resize?.(initial);
      entry.persistence = widthCookieAttrs(persist, index);
      const resize = entry.resize;
      const width = entry.width;
      entry.resize = (px) => {
        const next = px === undefined ? undefined : (retainedWidth({ ...persist, widths: [px] }, 0, width) ?? px);
        resize?.(next);
        writeWidthCookie(persist.key, index, next ?? null);
      };
    }
    setEntries((list) => [...list, entry]);
    onCleanup(() => setEntries((list) => list.filter((other) => other !== entry)));
  };
  // at the top of a workspace that declares a detail: what stands in its place while none is open
  const columns = useContext(ColumnsContext);
  // exactly one main column and one context column after it, and no place of a detail: only then the context gives way
  // (a list, its reader and an info column keep their own columns and scrollers)
  // a client component is a column the server does not know: the two others are then not all there is
  let late: Accessor<boolean> = () => false;
  const contextual = () => {
    const [main, context, ...rest] = entries();
    return !late() && rest.length === 0 && main !== undefined && !main.side && Boolean(context?.side) && !columns?.empty();
  };
  // inside a column: what its panes need beside each other, each at its minimum (a column without a width at 400 px)
  // with the lines between them; a context column that gives way needs nothing
  // A context column that gives way asks nothing beyond its column's own minimum; a detail counts nothing either (the
  // workspace's declared `detail` holds its room, open or closed, so the sidebar does not jump when it opens).
  const host = columns
    ? undefined
    : useContext(InnerContext)?.(() => {
        if (contextual()) return 0;
        const beside = entries().filter((entry) => !entry.detail);
        return beside.reduce((sum, entry) => sum + entry.need, 0) + Math.max(0, beside.length - 1);
      });
  return (
    <SplitContext.Provider value={register}>
      <ContextualContext.Provider value={contextual}>
        <SplitBody
          scrollKey={props.scrollKey}
          persist={props.persist}
          entries={entries()}
          empty={columns?.empty()}
          contextual={contextual()}
          late={(read) => {
            late = read;
          }}
          top={Boolean(columns)}
          host={host}
        >
          {props.children}
        </SplitBody>
      </ContextualContext.Provider>
    </SplitContext.Provider>
  );
};

/**
 * Renders the panes first (each registers its width), then puts a seam after every pane; the stylesheet hides the one
 * after the last. Panes may come and go (`Show`): each takes its own seam with it, and the grips follow. Every entry
 * of the list is the same two nodes, so nothing in it comes and goes on its own (that would not be removed cleanly
 * after hydration). A pane's entry is found by its element, on the server by its markup, never by its order: a client
 * component, or an island that is empty at first, stands in the list and has no entry there.
 */
const SplitBody = (props: {
  scrollKey?: string;
  persist?: WidthPersistence;
  entries: readonly SplitEntry[];
  empty: DetailEmpty | undefined;
  /** One main column and one context column after it (see `Pane side`). */
  contextual: boolean;
  /** Told how to ask whether a client component stands among the columns. */
  late: (read: Accessor<boolean>) => void;
  /** At the top of a workspace: the workspace gives its columns their room (its sidebar gives way). */
  top: boolean;
  /** Where the split tells the column it stands in what it renders (`InnerContext`); none at the top of a workspace. */
  host?: (split: HostedSplit) => unknown;
  children: JSX.Element;
}) => {
  const resolved = resolveChildren(() => props.children);
  // a pane hidden by `Show` or `{open && <Pane …/>}` stays in the list as what renders nothing: it gets no seam
  const panes = () => resolved.toArray().filter(rendered);
  const entryOf = (index: number) => {
    const pane = panes()[index];
    if (pane === undefined) return undefined;
    if (!isServer)
      return props.entries.find(
        ({ element }) => element !== undefined && pane instanceof Node && (element === pane || pane.contains(element)),
      );
    const markup = markupOf(pane);
    return (
      props.entries.find((entry) => entry.sent === pane) ??
      props.entries.find((entry) => {
        const column = markupOf(entry.sent);
        return column !== undefined && markup?.includes(column);
      })
    );
  };
  const islands = () => panes().some((pane) => islandMarkup(pane) !== undefined);
  if (isServer) props.late(() => panes().some((pane) => islandMarkup(pane)?.startsWith("<solid-client")));
  // A column with a width the grip may move, and no `narrow` of its own.
  const pairable = (entry: SplitEntry): boolean => draggable(entry.width) && entry.width?.narrow === undefined;
  // `left` is the pane at `index`, the column after it; every pane but the first stands after a line
  const pairGrip = (left: SplitEntry, right: SplitEntry, index: number): SeamGrip | undefined => {
    const width = left.width;
    const other = right.width;
    if (!draggable(width) || !draggable(other)) return undefined;
    const most = (entry: SplitEntry) => entry.persistence?.["data-k2-width-max"] ?? Number.POSITIVE_INFINITY;
    // its minimum as the grip counts it: a column after a line stands at its `min` without the line (v2.css)
    const least = { left: width.min + (index > 0 ? 1 : 0), right: other.min + 1 };
    // what the two have together, from their widths: the same on the server and in the browser
    const both = () => Math.max(left.size?.() ?? width.default, least.left) + Math.max(right.size?.() ?? other.default, least.right);
    // the first goes down to its minimum, or as far as the second can grow
    const min = () => Math.max(least.left, both() - most(right));
    return {
      label: left.label ?? "Column",
      width,
      min,
      value: () => left.size?.() ?? width.default,
      onChange: (px) => {
        // the two share what they have now; each stays within its own limits, on whole pixels
        const total = both();
        const next = Math.round(Math.min(Math.max(px, min()), most(left), total - least.right));
        left.resize?.(next);
        right.resize?.(total - next);
      },
      // back to both defaults; kept widths are forgotten (`persist`)
      onReset: () => {
        left.resize?.(undefined);
        right.resize?.(undefined);
      },
      direction: () => 1,
      measure: () => {
        const now = left.element && standing(left.element);
        return now ? { now, max: Math.min(both() - least.right, most(left)) } : undefined;
      },
    };
  };
  // The seam after pane `index`: the pane on its right moves it if it has a width, else the pane on its left. The place
  // of a detail that is not open counts as a pane without a width, so the grip stays where it is when it opens.
  const grip = (index: number): SeamGrip | undefined => {
    const left = entryOf(index);
    const right = entryOf(index + 1) ?? (props.empty && !props.empty.widen && index === panes().length - 1 ? emptyDetail : undefined);
    // A fixed neighbour cannot give way. A grip here would move the next seam instead. What an island will draw before
    // the seam is not known either: the page adds the grip once its column is there (attach.tsx).
    if (!right || (left ? left.width && !draggable(left.width) : isServer && islandMarkup(panes()[index]) !== undefined)) return undefined;
    // Two columns with a width at the grip: the grip moves the line between them, one grows as the other gives way, and
    // no other column changes (#5387).
    if (left && pairable(left) && pairable(right)) return pairGrip(left, right, index);
    const moving = right.width ? right : left?.width ? left : undefined;
    const width = moving?.width;
    // a fixed width has no grip: it keeps its width
    if (!moving || !draggable(width)) return undefined;
    return {
      label: moving.label ?? "Column",
      width,
      value: () => moving.size?.() ?? width.default,
      // whole pixels, so the line stands on one
      onChange: (px) => moving.resize?.(Math.round(px)),
      // where the width is kept (`persist`): back to the default, and the kept width is forgotten; elsewhere Enter puts
      // the default back within the room there is
      onReset: moving.persistence ? () => moving.resize?.(undefined) : undefined,
      rest:
        width.narrow === undefined && width.wide === undefined
          ? undefined
          : { on: () => moving.size?.() === undefined, back: () => moving.resize?.(undefined) },
      direction: () => (moving === right ? -1 : 1),
      measure: () => {
        const pane = moving.element;
        const split = pane && rowOf(pane);
        const now = pane && standing(pane);
        if (!split || !now) return undefined;
        // the flexible panes beside it give way down to their minimum (a pane with a width keeps it)
        let slack = 0;
        for (const other of columnsOf(split)) if (other.matches(".k2-pane:not([data-width])")) slack += slackOf(other);
        return { now, max: Math.min(now + slack, moving.persistence?.["data-k2-width-max"] ?? Infinity) };
      },
    };
  };
  // The room a context column needs beside its main column: both at their default width (a column without a width at
  // 400 px; the context's default includes the line before it), or the more its `from` asks. The panes registered while
  // they rendered above, so the server's page and the first render in the browser make the same rule. Any other split
  // that is not at the top of a workspace (inside a column, outside a workspace) and holds no detail needs all its
  // columns at their minimum with the lines between them, as the column it stands in asks the workspace for (#6118).
  const id = createUniqueId();
  const room = () => {
    const entries = props.entries;
    if (!props.contextual) {
      if (props.top || entries.length < 2 || entries.some((entry) => entry.detail)) return undefined;
      return entries.reduce((sum, entry) => sum + entry.need, 0) + entries.length - 1;
    }
    const [main, context] = entries;
    // a fixed column counts its one width
    const both = (main?.width ? columnPx(main.width) : flexibleMin) + (context?.width ? columnPx(context.width) : flexibleMin);
    return typeof context?.side === "object" ? Math.max(context.side.from, both) : both;
  };
  // Below that room (from 1024 px on; the phone stacks every split) the split wraps: every column after the first and
  // the line before it take a row each, at the full width, and the split scrolls in one piece, to the end of its
  // content. Above it nothing wraps, whatever width a grip gave a column. An element cannot ask its own width: the
  // split itself asks its place (`k2-host`: the workspace's main column, or the pane the split stands in), which is as
  // wide as the split. What stands inside the split asks the split too, under a name only this split carries: the
  // nearest `k2-host` of a column's scroller is that column, which is narrower than the room, so that alone would
  // always hold (#4340: the main column could not scroll). A split with no place to ask (in a dialog) never wraps. The
  // grips' reach (their `::after`) stays inside its line, so the scroller ends at the content. Made per split, as the
  // room is the split's own. Wrapped, the split says so to what stands in it (`--k2-stacked: 1`, as on the phone). A
  // context column with a `Button opensSide` in the split gives way then, with its line, and the button shows: the
  // workspace opens the column as a drawer (attach.tsx).
  const split = `.k2-ui .k2-split[data-k2-split="${id}"][data-flows]`;
  const own = `k2-split-${id}`;
  // a rule's selectors; where an island draws a column, each also through the island's element, as the shipped sheet
  // reads its own rules (scripts/v2-island-css.ts)
  const each = (...selectors: string[]) =>
    (isServer && islands()
      ? selectors.flatMap((selector) => [
          selector,
          selector.replace(
            /([>+] )(?=\.k2-pane(:first-child)?)/,
            (_, by, first = "") => `${by}:where(solid-island, solid-client)${first} > `,
          ),
        ])
      : selectors
    ).join(", ");
  const flowRule = (px: number) =>
    `.k2-ui .k2-split[data-k2-split="${id}"] { container: ${own} / inline-size; } ` +
    `@media (min-width: 1024px) { @container k2-host (width < ${px}px) { ` +
    `${split} { flex-wrap: wrap; align-content: flex-start; overflow-x: hidden; overflow-y: auto; scrollbar-width: none; --k2-stacked: 1; } ` +
    `${split}::-webkit-scrollbar { display: none; } ` +
    `@container ${own} (width < ${px}px) { ` +
    `${each(`${split} > .k2-pane`, `${split} > .k2-seam + .k2-pane[data-width]`)} { flex: 0 0 100%; width: auto; min-width: 0; min-height: auto; overflow: visible; } ` +
    // a column that follows its content measures no height of its own for a sticky drawing (`container-type`, v2.css)
    `${each(`${split} > .k2-pane > .k2-scroll`)} { flex: none; overflow: visible; container-type: normal; -webkit-mask-image: none; mask-image: none; animation: none; } ` +
    `${split} > .k2-seam { flex: 0 0 100%; width: auto; height: 1px; } ${split} > .k2-seam > .k2-grip { display: none; } ` +
    (props.contextual
      ? // no stronger than the rule that hides a button its bar moved into the "…" (`data-k2-folded`, v2.css)
        `.k2-ui .k2-split:where([data-k2-split="${id}"][data-flows]) .k2-btn[data-opens-side]{display:inline-flex}` +
        `${each(`${split}:has(.k2-btn[data-opens-side]) > .k2-seam`, `${split}:has(.k2-btn[data-opens-side]) > .k2-pane[data-side]`)}{display:none}` +
        // The only remaining column fills a short page. Long content still scrolls in the split.
        `${each(`${split} > .k2-pane:has(.k2-btn[data-opens-side])`)}{min-height:100%}` +
        `${each(`${split} > .k2-pane:has(.k2-btn[data-opens-side]) > .k2-scroll`)}{flex:1 0 auto}`
      : "") +
    // the line across under the main column is the one line there: the last line inside the main column gives way
    `${each(
      `${split} > .k2-pane:first-child > .k2-scroll > .k2-sec:last-child`,
      `${split} > .k2-pane:first-child > .k2-scroll > .k2-row:last-child`,
      `${split} > .k2-pane:first-child > .k2-scroll > .k2-list:last-child > .k2-row:last-child`,
      `${split} > .k2-pane:first-child > .k2-scroll > .k2-table-phone:last-child > .k2-list > .k2-row:last-child`,
    )} { border-bottom: 0; } } } }`;
  // The rule stays once it is made, also while a detail stands in the place of the context (the split then drops its
  // `data-flows`): no `<style>` comes and goes, so the browser does not restyle the page each time.
  const rule = createMemo<string | undefined>((made) => {
    const px = room();
    return px === undefined ? made : flowRule(px);
  });
  // made in this order, as they stand: the rule's `<style>`, then the split's box, which the column around it is told
  const style = <Show when={rule()}>{(text) => <style data-k2-rule="">{text()}</style>}</Show>;
  const box = (
    <div
      ref={(stack) => {
        // A tab switch can keep the split mounted. History restores the destination after its view commits.
        createEffect(
          on(
            () => props.scrollKey,
            () => stack.scrollTo(0, 0),
            { defer: true },
          ),
        );
      }}
      class="k2-split"
      data-scroll-preserve={props.scrollKey}
      data-k2-part="Pane.Split"
      data-k2-split={rule() === undefined ? undefined : id}
      // for a column that an island draws: its kept width and where the page keeps it (`keptAt`, seam-pane.ts)
      data-k2-width-key={widthCookieAttrs(props.persist, 0)["data-k2-width-key"]}
      data-k2-width-max={props.persist?.max}
      data-k2-widths={props.persist && JSON.stringify(props.persist.widths ?? [])}
      data-flows={room() === undefined ? undefined : ""}
      // a detail is open: on the phone it stands alone or as a sheet over the page, so a fixed foot beside it does
      // not count (`Pane footFixed`, v2.css); the panes registered while they rendered above, also on the server
      data-detail-open={props.entries.some((entry) => entry.detail && !entry.detailDefault) ? "" : undefined}
      // no detail is open and its place is given to the column before it (`detailEmpty widen`)
      data-widen={props.empty?.widen ? "" : undefined}
    >
      <For each={panes()}>
        {(pane, index) => (
          <>
            {pane}
            <PaneSeam grip={grip(index())} />
          </>
        )}
      </For>
      {/* the place of the declared detail while none is open: the column beside it keeps its width (not on the phone) */}
      <Show when={props.empty?.widen ? undefined : props.empty}>
        {(empty) => (
          <section class="k2-pane" data-k2-part="Pane" data-detail-empty="" aria-label={empty().text}>
            <div class="k2-scroll">
              <Show when={empty().hero}>
                <div class="k2-detail-hero">{empty().hero}</div>
              </Show>
              <EmptyFrame text={empty().text} picture={<Preview />} />
            </div>
          </section>
        )}
      </Show>
    </div>
  );
  props.host?.({ box, styled: rule });
  return (
    <>
      {style}
      {box}
    </>
  );
};

/**
 * A column that scrolls. It has no padding and no gutter, so every band in it reaches both edges. One object without
 * side effects (`Object.assign`, not `Pane.Split = …`), so an island without a `Pane` (a `Workspace` with a `Nav` and a
 * `Menu`) loads neither the column nor its split (v2-only.bundle.test.ts).
 */
export const Pane = /* @__PURE__ */ Object.assign(PaneColumn, {
  /**
   * Panes side by side inside content: a list beside its reader, a main column beside its info column. One hairline
   * between them; where a pane has a `width`, its line carries a grip. A split that is all the column around it holds
   * takes that column's height from 1024 px, and each of its panes scrolls on its own, as at the top of the workspace.
   */
  Split: PaneSplit,
});

// ── Bar ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export type BarProps = {
  /** The start place: a title, a path, tabs, an inline line. */
  start?: JSX.Element;
  /** The end place: buttons, a search, a person. */
  end?: JSX.Element;
};

/**
 * A bar of fixed height with a line below. Its height comes from its place: 56 as the head of a workspace or pane,
 * 52 as a status row, 40 on its own. Controls in it take the height that leaves equal air above and below. The
 * stylesheet reads the place from the slot the bar stands in, so a bar built ahead and passed on behaves the same.
 * In a column narrower than 480 px, a bar in the flow whose start is an `Inline` wraps instead of cutting: its things
 * and its end flow as one line, one line stays 40, and only a second line makes the bar higher.
 *
 * The start keeps a least: its name at `--k2-start-least` (16ch; its whole content, where narrower), or its open
 * tab. Where the end does not fit beside the whole start (six actions beside tabs on the phone), the end folds first:
 * its buttons that do not fit move into a menu "…" at its end, in their order, the last first. Where the end's last
 * `Menu` "…" (no symbol of its own, whatever its `label`) is followed only by parts that never fold (the primary, a
 * closing ×, a menu with a symbol or words of its own), they are that menu's first section; an end made outside
 * the bar (an island of its own) gets the bar's own "…" instead. The primary action, a closing ×, a menu and a search
 * never fold. Only when nothing more can fold does the start shorten its words with "…", down to its least.
 * `Workspace`'s script measures the fold before the browser first paints, with the measuring the live page uses
 * (fold-prepaint.ts), so the server's page is the live one. A bar no script measures (a page that never comes alive)
 * stands as it does when nothing folds: the end whole, the start given way down to its least, and an end that has to
 * fold cuts from its start.
 */
export const Bar = (props: BarProps) => {
  const t = useOverlayMessages();
  // the entries of the buttons that do not fit, and the menu of the end that holds them; none on the server's page
  const [folded, setFolded] = createSignal<readonly MenuItem[]>([]);
  const [host, setHost] = createSignal<HTMLElement>();
  // the bar's own "…" takes another name where the end holds a menu of the same name that does not take the buttons
  const [twin, setTwin] = createSignal(false);
  let bar: HTMLDivElement | undefined;
  let watch: Fold | undefined;
  // menus that offered themselves before the bar watched (children mount before the bar's effect runs)
  const waiting = new Map<HTMLElement, () => void>();
  const offer = (trigger: HTMLElement) => {
    if (watch) return watch.offer(trigger);
    waiting.set(trigger, () => {});
    return () => {
      waiting.get(trigger)?.();
      waiting.delete(trigger);
    };
  };
  // the first bar of a pane's head claims its block, before its parts are made (a bar inside them finds it taken)
  const headBlock = useContext(HeadBlockContext)?.();
  // whether tabs have stood in the start
  const [tabbed, setTabbed] = createSignal(false);
  const start = resolveChildren(() => <InBarStart.Provider value={setTabbed}>{props.start}</InBarStart.Provider>);
  // the pane's toolbar, which this head bar stands between its start and its end (one block, one box, one Tab order)
  const toolbar = () => headBlock?.toolbar();
  // `"line"`: a quiet toolbar (no filter set) stands in the head's own row between the start and the end, on every
  // width, so the head takes one row until a filter is set; then the toolbar takes its row under them (`""`)
  createRenderEffect(() =>
    headBlock?.tell(toolbar() === undefined ? undefined : start() === undefined ? "row" : headBlock.quiet() ? "line" : ""),
  );
  // the end and its own "…", sent hidden; the page's script may have shown them before the first paint (fold-prepaint.ts)
  let ends: HTMLDivElement | undefined;
  let ownFold: HTMLSpanElement | undefined;
  const own = () => (
    <span ref={ownFold} class="k2-bar-fold" hidden={folded().length === 0 || host() !== undefined}>
      <BarFold.Provider value={undefined}>
        <Menu items={folded()} label={twin() ? t().moreInBar : undefined} />
      </BarFold.Provider>
    </span>
  );
  // a closing × of the end sets the "…" right before itself (`Button closes`): "…", then ×
  const [closes, setCloses] = createSignal(0);
  const beforeClose = () => {
    setCloses((count) => count + 1);
    onCleanup(() => setCloses((count) => count - 1));
    return own();
  };
  // the end is made inside the fold's context, so a menu "…" in it can offer itself to take the folded buttons
  const end = resolveChildren(() => <BarFold.Provider value={{ offer, host, entries: folded, beforeClose }}>{props.end}</BarFold.Provider>);
  const hasEnd = createMemo(() => end() !== undefined);
  // a head without an end is measured as one with an empty end: the least of the toolbar in its row (quiet or a
  // selection) and the quiet toolbar's steps, its last ones into a "…" of its own (bar-fold.ts)
  const folds = createMemo(() => hasEnd() || toolbar() !== undefined);
  // a bar with tabs is measured as well: it has nothing to fold, but until it is fitted v2.css draws its tabs as on the
  // server's page, where the ones before the open tab narrow instead of going into "More"
  const measured = createMemo(() => folds() || tabbed());
  // the page's script stops folding again what it folded before the first paint (fold-prepaint.ts)
  onMount(() => {
    if (!bar) return;
    // marked for good, not as an attribute, so the server's markup and the live one stay the same
    Object.assign(bar, { k2Alive: true });
    bar.dispatchEvent(new Event("k2-alive", { bubbles: true }));
  });
  // Where the page hydrates, Solid keeps what it found: the page's script folded the bar before the first paint. Its
  // marks go back to the state's start (nothing folded, the "…" hidden) right before the first fold, which shows the
  // bar as the script did, in the same task, so nothing moves. Only the script's marks (`"pre"`) go: a bar inside this
  // one, or one whose deeds sit in this bar's end, may have folded live already, and its fold knows what it marked, so
  // a mark taken from it stays taken. A page the script never folded stays as the server sent it.
  let fresh = true;
  createEffect(() => {
    if (!bar || !measured()) return;
    if (fresh) {
      fresh = false;
      for (const part of bar.querySelectorAll('[data-k2-folded="pre"]')) part.removeAttribute("data-k2-folded");
      if (ownFold && !ownFold.hidden) ownFold.hidden = true;
      if (ends && !ends.hidden && !untrack(hasEnd)) ends.hidden = true;
    }
    const own = t().moreActions;
    const fold = watchFold(bar, (entries, menu) => {
      setFolded(entries);
      setHost(menu);
      setTwin(
        !menu &&
          [...(bar?.querySelectorAll('.k2-bar-end [aria-haspopup="menu"][data-icon-only]') ?? [])].some(
            (other) => !other.closest(".k2-bar-fold") && other.getAttribute("aria-label") === own,
          ),
      );
    });
    watch = fold;
    for (const trigger of waiting.keys()) waiting.set(trigger, fold.offer(trigger));
    onCleanup(() => {
      watch = undefined;
      fold.stop();
    });
  });
  return (
    <div ref={bar} class="k2-bar" data-k2-part="Bar">
      <Show when={start() !== undefined}>
        <div class="k2-bar-start">{start()}</div>
      </Show>
      <Show when={toolbar()}>
        {(part) => (
          <div class="k2-slot" data-slot="status" data-pair={headBlock?.pair()}>
            {part()}
          </div>
        )}
      </Show>
      {/* A head without an end shows one for its "…" once its fold takes a part of its toolbar (bar-fold.ts). The end
          and the bar's own "…" come with the server's page, hidden while nothing folds, so the page's script shows
          them before the first paint where the bar folds (fold-prepaint.ts). */}
      <Show when={folds()}>
        <div ref={ends} class="k2-bar-end" hidden={!hasEnd() && folded().length === 0}>
          {end()}
          <Show when={closes() === 0}>{own()}</Show>
        </div>
      </Show>
    </div>
  );
};

// ── Band ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export type BandProps = {
  /**
   * A tone only by meaning: a note, AI, "yours", wrong, waiting, or `app`: the tint of the app's colour (the page's
   * own with `Workspace accent`), for the one statement that belongs to it, such as the name of a place without a `Cover`.
   */
  tone?: "note" | "ai" | "yours" | "bad" | "warn" | "app";
  /** A name for the band, for assistive technology. */
  label?: string;
  /** What prints of the page: the band alone, without the page around it (`data-print-region`), such as a legal text. */
  print?: boolean;
  /** `Text`, `Row`s, `Prose`, `Tiles` or fields. */
  children: JSX.Element;
};

/** A band of free height with one line below, from edge to edge. What stands in it draws no line of its own. */
export const Band = (props: BandProps) => (
  <section
    class="k2-band"
    data-k2-part="Band"
    data-tone={props.tone}
    aria-label={props.label}
    data-print-region={props.print ? "" : undefined}
  >
    {props.children}
  </section>
);

// ── Cells ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type CellProps = {
  /** A Tabler icon before the label. */
  icon: string;
  /** The data colour of the symbol, such as the colour of an area. */
  color?: string;
  /** What the cell is about, such as "Cash today". */
  label: string;
  /** A short count beside the label; it keeps its own room before the link's chevron. */
  count?: string | number;
  /** The cell names the current view: app tint and `aria-current`, also without a link. */
  current?: boolean;
  /** The key statement: words, a number or a `Chip`. */
  value: JSX.Element;
  /** A quiet line under the value. */
  meta?: JSX.Element;
  /** The cell leads to this page: a chevron at its end. */
  href?: string;
  /** A short history beside the value, such as orders per day this week (`Spark`). */
  trend?: SparkProps;
  /**
   * The value is on its way: a quiet bar lies on the value and on its quiet line, while symbol and label stay. What is
   * there (a refresh) keeps its exact room unseen under the bar, a quiet line of several lines too; a value not there
   * yet is a bar of one line. So nothing moves when it comes. Assistive technology hears "Loading…" at the value.
   * A `trend` keeps its place unseen meanwhile.
   */
  loading?: boolean;
};

/** Two to four equal cells side by side with a line between them; one under the other on the phone. */
export const Cells = /* @__PURE__ */ Object.assign(
  (props: {
    /** Two to four `Cells.Cell`. */
    children: JSX.Element;
  }) => (
    <div class="k2-cells" data-k2-part="Cells">
      {props.children}
    </div>
  ),
  {
    Cell: (incoming: CellProps) => {
      // read anywhere: its link reads `href` and `onNavigate` in its click (safe-props.ts)
      const props = safeProps(incoming);
      const meta = resolveChildren(() => props.meta);
      return (
        // a cell that leads somewhere: its label is the link, stretched over the cell, so a value may hold its own controls
        <div
          class="k2-cell"
          data-k2-part="Cells.Cell"
          data-open={props.href !== undefined ? "" : undefined}
          data-current={props.current ? "" : undefined}
          aria-current={props.current ? "true" : undefined}
          aria-busy={props.loading ? "true" : undefined}
          style={custom({ "--k2-c": props.color })}
        >
          <Icon name={props.icon} />
          <span class="k2-cell-label">
            <RowOpen href={props.href}>{props.label}</RowOpen>
            <Show when={props.count !== undefined}>
              <span class="k2-cell-count">{props.count}</span>
            </Show>
          </span>
          <Show when={props.href} fallback={<span />}>
            <i class="ti ti-chevron-right k2-icon k2-cell-go" aria-hidden="true" />
          </Show>
          <span class="k2-cell-value">
            <HeldValue loading={props.loading}>{props.value}</HeldValue>
            <Show when={props.trend}>{(trend) => <Spark {...trend()} />}</Show>
          </span>
          <Show when={meta() !== undefined}>
            <span class="k2-cell-meta">
              <HeldValue loading={props.loading} said={false}>
                {meta()}
              </HeldValue>
            </span>
          </Show>
        </div>
      );
    },
  },
);

// ── Tiles ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A figure on a card, such as "6 tables" or a state such as "8 low in stock". */
/** The symbol a state brings when a figure names none, so a state is always colour, symbol and word. */
const statIcon: Record<Status, string> = { ok: "circle-check", warn: "alert-circle", bad: "alert-triangle" };

export type TileStat = {
  /** A number's target, only on an unlinked tile and without a state. */
  href?: string;
  onNavigate?: OnNavigate;
  /** A Tabler icon before the words. */
  icon?: string;
  /** The figure in words, such as "6 tables". */
  label: string;
  /**
   * A state: its colour, its symbol and its words, never a colour alone. Without an `icon` the state brings its own:
   * a check for ok, a circle with "!" for waiting, a triangle for wrong.
   */
  status?: Status;
  /** "Waits for you", in the blue of selection, such as "3 requests". */
  yours?: boolean;
};

export type Tile = {
  /** A Tabler icon for the kind of thing, such as `file-type-pdf`. */
  icon: string;
  /** The name, such as a file name. */
  title: string;
  /** A quiet line under the name, such as the size or a description. */
  meta?: string;
  /** The tile opens this page or file … */
  href?: string;
  /** … in place on a plain click (see `OnNavigate`). */
  onNavigate?: OnNavigate;
  /**
   * Without `href`: the deed of the whole tile, such as opening the dialog that makes a notebook from a template. The
   * tile's name is then a button, and the whole tile presses it.
   */
  onOpen?: () => void;
  /** The data colour of the thing: its symbol becomes its mark on a tint of this colour. */
  color?: string;
  /**
   * Plain tiles only: a copy button at the end for a value of the thing, such as an endpoint's address (`label` names
   * what it copies).
   */
  copy?: { label: string; value: string };
  /** Plain tiles only: the thing's further deeds behind a "…" at the end. */
  menu?: readonly MenuEntry[];
  /** Cards only: figures and states under the name, such as tables, forms and "8 low in stock". */
  stats?: readonly TileStat[];
  /** Cards only: the people at the foot, such as who changed it last (`Avatar.Stack`). */
  people?: readonly Person[];
  /** Cards only: quiet words at the end of the foot, such as "Felix · 2 min ago". */
  foot?: string;
  /** Cards only: a short history at the top end, in the thing's colour (`Spark`). */
  trend?: SparkProps;
  /** Media only: the picture of the thing, such as a photo or the first page of a PDF; its symbol stands without one. */
  image?: string;
  /**
   * Media only: the address of a video whose first frame is the picture, where the app has no `image` of it. The
   * browser reads only the video's start; the symbol stands until the frame shows, and stays where it cannot be read.
   */
  video?: string;
  /** Media only: the type on the picture's corner, such as `PDF`, or a video's length. */
  kind?: string;
  /** Media only: a separate shortcut on the picture, with the same icon, label and target as a Table rowAction. */
  action?: RowAction & { danger?: never };
  /** Media only: a quiet symbol at the end of the second line with its name, such as the sharing state. */
  sign?: { icon: string; label: string };
  /** The stable key of the tile, which a selection names; its `href` or title when not set. */
  key?: string;
  /**
   * Cards only: a glance of what the thing holds, across the top of the card above its name: a small table (its
   * columns and first rows, as words), a page (its title and first words), or a sign for a thing that holds nothing yet.
   * It is a picture of the content: assistive technology reads the card by its name. Keep its values short: the app
   * chooses columns and rows whose words fit, at most about 12 characters a cell, so nothing is cut with "…" at 1440 or
   * on the phone; leave out what does not fit, such as a book's author. A cut cell reads as cheap. The phone shows a
   * table's first two columns, so a column that matters, such as an amount, comes second.
   */
  preview?: TilePreview;
};

/** What a card's preview shows: the app gives the words, the card draws them. */
export type TilePreview =
  | { table: { columns: readonly TilePreviewColumn[]; rows: readonly (readonly string[])[] }; page?: never; icon?: never }
  | { page: { title: string; text?: string }; table?: never; icon?: never }
  | { icon: string; table?: never; page?: never };

/**
 * A column of a preview's table: its head, or its head and its place. `align: "end"` sets the column at the end with
 * figures of one width, for amounts and counts.
 */
export type TilePreviewColumn = string | { label: string; align?: "end" };

const columnLabel = (column: TilePreviewColumn) => (typeof column === "string" ? column : column.label);
const columnAlign = (column: TilePreviewColumn | undefined) =>
  column !== undefined && typeof column !== "string" ? column.align : undefined;

/** The columns of a preview's table that the phone's narrow card shows; the rest are marked `data-past`. */
const TILE_PREVIEW_PHONE_COLUMNS = 2;

const TilePreviewView = (props: { preview: TilePreview }) => (
  <div class="k2-tile-preview" aria-hidden="true">
    <Switch>
      <Match when={"table" in props.preview && props.preview.table}>
        {(table) => (
          <table class="k2-tile-pv-table">
            <thead>
              <tr>
                <For each={table().columns}>
                  {(column, index) => (
                    <th data-past={index() >= TILE_PREVIEW_PHONE_COLUMNS ? "" : undefined} data-align={columnAlign(column)}>
                      {columnLabel(column)}
                    </th>
                  )}
                </For>
              </tr>
            </thead>
            <tbody>
              <For each={table().rows}>
                {(row) => (
                  <tr>
                    <For each={row}>
                      {(cell, index) => (
                        <td
                          data-past={index() >= TILE_PREVIEW_PHONE_COLUMNS ? "" : undefined}
                          data-align={columnAlign(table().columns[index()])}
                        >
                          {cell}
                        </td>
                      )}
                    </For>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        )}
      </Match>
      <Match when={"page" in props.preview && props.preview.page}>
        {(page) => (
          <span class="k2-tile-pv-page">
            <b>{page().title}</b>
            <Show when={page().text}>{(text) => <span>{text()}</span>}</Show>
          </span>
        )}
      </Match>
      <Match when={"icon" in props.preview && props.preview.icon}>{(icon) => <Icon name={icon()} />}</Match>
    </Switch>
  </div>
);

/** The last card, which makes a new thing: a dashed frame, its name, and optional quick choices such as templates. */
export type TileCreate = {
  /** What it makes, such as "New base". */
  title: string;
  /** A quiet line, such as "Start from scratch or use a template". */
  meta?: string;
  /** The page that makes it … */
  href?: string;
  /** … or the deed. */
  onClick?: () => void;
  /** Quick choices as round chips, such as the templates "CRM" and "Inventory". */
  choices?: readonly Action[];
};

/** Like things side by side, such as attachments. Each is pressed, so each is round; never nested. */
export type TilesProps = {
  /** Lines available to the title in a media grid. Defaults to one for file names. */
  titleLines?: 1 | 2;
  /** The tiles, in order. */
  items: readonly Tile[];
  /** A shared heading for each run of adjacent tiles, as in Table. */
  group?: (tile: Tile) => TableGroup;
  /** Continue the same server result when changing between table and tiles. */
  paging?: VirtualPaging;
  /**
   * `card`: each thing a card in a grid (at least 240 px a card), with its mark, figures, people and a short history,
   * such as the bases of Grids or the projects of a team. Without it: small tiles in one wrapping line (attachments).
   */
  variant?: "card" | "media";
  /** The last tile makes a new thing: a dashed card, or among media a dashed picture with a plus ("New folder"). */
  create?: TileCreate;
  /**
   * Media only: the tiles stand in a selection (pair it with `StatusRow selection`). Each tile has a box on its
   * picture, named by its title; it shows under the pointer, with the focus, on touch, and on every tile while one is
   * selected. A selected tile is tinted blue with a line inside its edge.
   */
  select?: {
    selected: readonly string[];
    onChange: (key: string, selected: boolean) => void;
    unavailable?: (tile: Tile) => string | undefined;
  };
  /**
   * Media only: flat pictures, 72 px high across the tile instead of 4:3, for media among other sections, such as a
   * task's attachments beside its checklist and comments. A library of photos keeps 4:3.
   */
  flat?: boolean;
  /**
   * At most this many tiles share a row and grow with its width, such as the four ways to start a notebook across
   * the page. A tile never gets narrower than 240 px for it: where n do not fit, they stand in rows of half of them
   * (four as 2 × 2, never 3 + 1), and below that one under the other. On the phone a row always holds half of them,
   * even below 240 px a tile. Fewer tiles than n keep the width a tile has in a full row; in a `Pane center` they
   * stand in the middle under its centred line, as a full row does.
   */
  perRow?: number;
  /** One deed after the tiles, such as "Download all". */
  more?: Action;
  /** A name for the tiles, for assistive technology. */
  label?: string;
};

const TileName = (props: { tile: Tile }) => (
  <span class="k2-tile-name">
    {/* a name of one word cannot take a second line without breaking inside it: it stays one line and ends in "…" */}
    <span class="k2-tile-title" data-one-word={/\s/.test(props.tile.title.trim()) ? undefined : ""}>
      <RowOpen href={props.tile.href} onNavigate={props.tile.onNavigate} onOpen={props.tile.onOpen}>
        {props.tile.title}
      </RowOpen>
    </span>
    <Show when={props.tile.meta}>
      <span class="k2-tile-meta">{props.tile.meta}</span>
    </Show>
  </span>
);

/** `signed`: every card of the grid shows only a sign as its preview, so the sign stands there and not again by the name. */
const TileCard = (props: { tile: Tile; signed?: boolean }) => (
  <div
    class="k2-tile"
    role="listitem"
    data-open={props.tile.href !== undefined || props.tile.onOpen ? "" : undefined}
    data-preview={props.tile.preview ? "" : undefined}
    data-color={props.tile.color ? "" : undefined}
    style={custom({ "--k2-c": props.tile.color })}
  >
    <Show when={props.tile.preview}>{(preview) => <TilePreviewView preview={preview()} />}</Show>
    <span class="k2-tile-top">
      <Show when={!props.signed}>
        <Mark icon={props.tile.icon} color={props.tile.color} />
      </Show>
      <TileName tile={props.tile} />
      <Show when={props.tile.trend}>{(trend) => <Spark {...trend()} />}</Show>
    </span>
    <Show when={props.tile.stats?.length}>
      <span class="k2-tile-stats">
        <For each={props.tile.stats}>
          {(stat) => (
            <span class="k2-tile-stat" data-status={stat.status} data-yours={stat.yours ? "" : undefined}>
              <Show when={stat.icon ?? (stat.status ? statIcon[stat.status] : undefined)}>{(name) => <Icon name={name()} />}</Show>
              <Show
                when={stat.href !== undefined && props.tile.href === undefined && !props.tile.onOpen && !stat.status && !stat.yours}
                fallback={
                  <span class="k2-tile-stat-label" title={stat.label}>
                    {stat.label}
                  </span>
                }
              >
                <Dynamic component={linkOr(stat.href, "span")} class="k2-number-link" href={stat.href} onNavigate={stat.onNavigate}>
                  <span class="k2-number-link-value" title={stat.label}>
                    {stat.label}
                  </span>
                  <span aria-hidden="true">›</span>
                </Dynamic>
              </Show>
            </span>
          )}
        </For>
      </span>
    </Show>
    <Show when={props.tile.people?.length || props.tile.foot}>
      <span class="k2-tile-foot">
        <Show when={props.tile.people?.length}>
          <Avatar.Stack people={props.tile.people ?? []} />
        </Show>
        <Show when={props.tile.foot}>
          <span class="k2-tile-foot-text">{props.tile.foot}</span>
        </Show>
      </span>
    </Show>
  </div>
);

const TileMake = (props: { create: TileCreate }) => (
  <div class="k2-tile" role="listitem" data-create="" data-open={props.create.href !== undefined || props.create.onClick ? "" : undefined}>
    <span class="k2-tile-top">
      <Mark icon="plus" />
      <span class="k2-tile-name">
        <span class="k2-tile-title">
          <RowOpen href={props.create.href} onOpen={props.create.onClick}>
            {props.create.title}
          </RowOpen>
        </span>
        <Show when={props.create.meta}>
          <span class="k2-tile-meta">{props.create.meta}</span>
        </Show>
      </span>
    </span>
    <Show when={props.create.choices?.length}>
      <span class="k2-tile-choices">
        <For each={props.create.choices}>
          {(choice) => (
            <Chip href={choice.href} onNavigate={choice.onNavigate} onClick={choice.onClick} icon={choice.icon}>
              {choice.label}
            </Chip>
          )}
        </For>
      </span>
    </Show>
  </div>
);

/** The place to make a new thing among media: a dashed picture with a plus, then what it makes and a quiet hint. */
const TileMakeMedia = (props: { create: TileCreate }) => (
  <div class="k2-tile" role="listitem" data-create="" data-open={props.create.href !== undefined || props.create.onClick ? "" : undefined}>
    <span class="k2-tile-media">
      <span class="k2-tile-make">
        <Icon name="plus" />
      </span>
    </span>
    <span class="k2-tile-title" title={props.create.title}>
      <RowOpen href={props.create.href} onOpen={props.create.onClick}>
        {props.create.title}
      </RowOpen>
    </span>
    <Show when={props.create.meta}>
      <span class="k2-tile-line">
        <span class="k2-tile-meta">{props.create.meta}</span>
      </span>
    </Show>
  </div>
);

const keyOf = (tile: Tile) => tile.key ?? tile.href ?? tile.title;

/**
 * A photo, a page or a video as a tile in a grid of at least 160 px (three a row where fewer fit, two on the phone):
 * its picture 4:3 (`flat`: 72 px high) above its name and a quiet line with its owner, its meta and a sign. The whole tile opens its `href`
 * (or presses `onOpen`); the box on the picture selects it.
 */
const TileMedia = (props: { tile: Tile; select?: TilesProps["select"] }) => {
  const title = createUniqueId();
  const selected = () => props.select?.selected.includes(keyOf(props.tile)) ?? false;
  const owner = () => props.tile.people?.[0];
  return (
    <div
      class="k2-tile"
      role="listitem"
      data-open={props.tile.href !== undefined || props.tile.onOpen ? "" : undefined}
      data-selected={selected() ? "" : undefined}
    >
      <span class="k2-tile-media">
        <Mark icon={props.tile.icon} color={props.tile.color} image={props.tile.image} video={props.tile.video} kind={props.tile.kind} />
        <Show when={props.select}>
          {(select) => (
            <span class="k2-tile-check">
              <MarkCheck
                labelledBy={title}
                unavailable={select().unavailable?.(props.tile)}
                checked={selected()}
                onChange={(on) => select().onChange(keyOf(props.tile), on)}
              />
            </span>
          )}
        </Show>
        <Show when={props.tile.action}>{(action) => <ButtonPart {...action()} />}</Show>
      </span>
      <span class="k2-tile-title" id={title} title={props.tile.title}>
        <RowOpen href={props.tile.href} onNavigate={props.tile.onNavigate} onOpen={props.tile.onOpen}>
          {props.tile.title}
        </RowOpen>
      </span>
      {/* the quiet line only with something in it: a tile of a name alone ends under its name */}
      <Show when={owner() || props.tile.meta || props.tile.sign}>
        <span class="k2-tile-line">
          <Show when={owner()}>{(person) => <Avatar {...person()} />}</Show>
          <Show when={props.tile.meta}>
            <span class="k2-tile-meta">{props.tile.meta}</span>
          </Show>
          <Show when={props.tile.sign}>{(sign) => <Icon name={sign().icon} label={sign().label} />}</Show>
        </span>
      </Show>
    </div>
  );
};

/** How many tiles share a row, a whole number of at least one, and the half (rounded up) they fall back to. */
const perRowStyle = (perRow: number) => {
  const count = Math.max(1, Math.floor(perRow));
  return custom({ "--k2-per-row": String(count), "--k2-per-row-half": String(Math.ceil(count / 2)) });
};

/** Cards can vary in height. Observe the actual end instead of estimating grid rows. */
const TileEnd = (props: Pick<TilesProps, "items" | "paging"> & { visible: readonly Tile[] }) => {
  const words = useVirtualMessages();
  const positions = createMemo(() => new Map(props.visible.map((tile, index) => [keyOf(tile), index])));
  let end: HTMLDivElement | undefined;
  let container: HTMLElement | null = null;
  const [near, setNear] = createSignal(false);
  const paging = useVirtualPaging({
    rows: () => props.items,
    key: keyOf,
    paging: () => props.paging,
    restoring: () => false,
    loaded: (count) => words().loaded({ count }),
    folded: (tile) => !positions().has(keyOf(tile)),
    focus: (key, scroll) => {
      const index = positions().get(key);
      if (index === undefined) {
        if (!props.items.some((tile) => keyOf(tile) === key)) return;
        const heads = container?.querySelectorAll<HTMLButtonElement>(":scope > .k2-tile-group .k2-group-toggle");
        heads?.[heads.length - 1]?.focus({ preventScroll: true });
        return;
      }
      const tile = container?.querySelectorAll<HTMLElement>(":scope > .k2-tile")[index];
      tile?.querySelector<HTMLElement>(".k2-row-open")?.focus({ preventScroll: !scroll });
    },
  });
  const watch = (el: HTMLDivElement) => {
    end = el;
    onMount(() => {
      container = el.parentElement;
      const observer = new IntersectionObserver((entries) => setNear(entries.at(-1)?.isIntersecting ?? false), {
        root: el.closest(".k2-scroll"),
        rootMargin: `${VIRTUAL_PREFETCH_PX}px 0px`,
      });
      observer.observe(el);
      onCleanup(() => {
        observer.disconnect();
        setNear(false);
      });
    });
  };
  createEffect(() => {
    if (near() && props.paging?.hasMore() && !paging.failed() && !paging.waiting() && !props.paging.loadingMore()) {
      const frame = requestAnimationFrame(() => {
        // An intersection from before the last append may still be queued.
        if (!end?.isConnected || !near() || !props.paging?.hasMore()) return;
        const bottom = end.closest(".k2-scroll")?.getBoundingClientRect().bottom ?? innerHeight;
        if (end.getBoundingClientRect().top <= bottom + VIRTUAL_PREFETCH_PX) void paging.load();
      });
      onCleanup(() => cancelAnimationFrame(frame));
    }
  });
  return (
    <Show when={props.paging?.hasMore()}>
      <div class="k2-tile-end-page" role="listitem" ref={watch}>
        <Show when={paging.failed()} fallback={<LoadingRows rows={3} />}>
          <Failed quiet text={words().failed} onRetry={() => void paging.retry(end)} />
        </Show>
      </div>
    </Show>
  );
};

export const Tiles = (props: TilesProps) => {
  const folds = createGroupFolds();
  type Head = { group: TableGroup };
  // An unchanged run keeps its toggle (and keyboard focus) after appending a page or folding.
  const groups = createMemo(() => {
    const group = props.group;
    if (!group) return;
    const sections = new Map<string, TableGroup>();
    const rows = props.items.map((tile) => {
      const section = group(tile);
      if (!sections.has(section.key)) sections.set(section.key, section);
      return { tile, section };
    });
    return { sections, rows };
  });
  let previous = new Map<string, Head[]>();
  const entries = createMemo((): readonly (Tile | Head)[] => {
    const grouped = groups();
    const earlier = previous;
    previous = new Map();
    if (!grouped) return props.items;
    const out: (Tile | Head)[] = [];
    let last: string | undefined;
    for (const { tile, section } of grouped.rows) {
      if (last !== section.key) {
        const heads = previous.get(section.key) ?? [];
        const head = earlier.get(section.key)?.[heads.length] ?? {
          get group() {
            return groups()?.sections.get(section.key) ?? section;
          },
        };
        heads.push(head);
        previous.set(section.key, heads);
        out.push(head);
      }
      last = section.key;
      if (!folds.collapsed(section)) out.push(tile);
    }
    return out;
  });
  const t = useOverlayMessages();
  // with the tile that makes a new one: fewer than a row stand together (`data-short`)
  const tiles = () => props.items.length + (props.create ? 1 : 0);
  // ways to start whose previews are all signs (mockup grids-v2-templates-board v5): a lower preview, no second sign
  const signs = () => props.variant === "card" && props.items.length > 0 && props.items.every((tile) => Boolean(tile.preview?.icon));
  return (
    <div
      class="k2-tiles"
      data-k2-part="Tiles"
      ref={(element) => watchGroupHeads(element, () => Boolean(props.group), entries)}
      data-variant={props.variant}
      data-title-lines={props.titleLines}
      data-selecting={props.select && props.select.selected.length > 0 ? "" : undefined}
      data-flat={props.variant === "media" && props.flat ? "" : undefined}
      data-per-row={props.perRow ? "" : undefined}
      data-short={props.perRow && tiles() < Math.floor(props.perRow) ? "" : undefined}
      data-signs={signs() ? "" : undefined}
      style={props.perRow ? perRowStyle(props.perRow) : undefined}
      role="list"
      aria-label={props.label}
    >
      <For each={entries()}>
        {(tile) =>
          "group" in tile ? (
            <div class="k2-tile-group" role="listitem">
              <TableGroupRow group={tile.group} folds={folds} />
            </div>
          ) : (
            <Switch
              fallback={
                <div class="k2-tile" role="listitem" data-open={tile.href !== undefined || tile.onOpen ? "" : undefined}>
                  <Show when={tile.color} fallback={<Icon name={tile.icon} />}>
                    {(color) => <Mark icon={tile.icon} color={color()} />}
                  </Show>
                  <TileName tile={tile} />
                  <Show when={tile.copy || tile.menu}>
                    <span class="k2-tile-end">
                      <Show when={tile.copy}>{(copy) => <CopyButton label={copy().label} value={copy().value} />}</Show>
                      <Show when={tile.menu}>{(items) => <Menu label={`${t().moreActions}: ${tile.title}`} items={items()} />}</Show>
                    </span>
                  </Show>
                </div>
              }
            >
              <Match when={props.variant === "media"}>
                <TileMedia tile={tile} select={props.select} />
              </Match>
              <Match when={props.variant === "card"}>
                <TileCard tile={tile} signed={signs()} />
              </Match>
            </Switch>
          )
        }
      </For>
      <Show when={props.create}>
        {(create) => (
          <Switch>
            <Match when={props.variant === "media"}>
              <TileMakeMedia create={create()} />
            </Match>
            <Match when={props.variant === "card"}>
              <TileMake create={create()} />
            </Match>
          </Switch>
        )}
      </Show>
      <Show when={props.paging}>
        <TileEnd items={props.items} paging={props.paging} visible={entries().filter((item): item is Tile => !("group" in item))} />
      </Show>
      <Show when={props.more}>{(more) => <ActionButton action={more()} variant="text" />}</Show>
    </div>
  );
};
