import { AppWorkspaceSidebarItemStatus, type AppWorkspaceSidebarItemStatusProps } from "./AppWorkspaceSidebarItemStatus";

export type { AppWorkspaceSidebarItemStatusProps } from "./AppWorkspaceSidebarItemStatus";

import { Link, type LinkNavigateEvent, type NavigationScrollMode } from "@k2b/ssr/nav";
import {
  children,
  createContext,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  createUniqueId,
  For,
  getOwner,
  type JSX,
  mergeProps,
  on,
  onCleanup,
  onMount,
  Show,
  useContext,
} from "solid-js";
import { Dynamic, isServer } from "solid-js/web";
import { Button, ButtonLink, type ButtonSize, IconButton, IconButtonLink } from "../actions/Button";
import { Dropdown, type DropdownItem, type DropdownSearch } from "../actions/Dropdown";
import { useFilterMessages } from "../actions/filter-messages";
import { type DialogRender, dialogCore } from "../feedback/dialog-core";
import { DialogHeader } from "../feedback/prompt-header";
import { contentClass, panelClass } from "../feedback/prompt-sheet";
import { Tooltip } from "../feedback/Tooltip";
import { RenderErrorBoundary } from "../internal/render-error";
import {
  APP_WORKSPACE_DETAIL_CLOSE_EVENT,
  APP_WORKSPACE_DETAIL_OPEN_EVENT,
  APP_WORKSPACE_DETAIL_STEP_EVENT,
  APP_WORKSPACE_SIDEBAR_HIDE_EVENT,
  APP_WORKSPACE_SIDEBAR_SHOW_EVENT,
  type AppWorkspaceDetailStep,
  installAppWorkspaceController,
} from "./app-workspace-controller";
import {
  APP_WORKSPACE_DETAIL_DEFAULT,
  APP_WORKSPACE_DETAIL_MAX,
  APP_WORKSPACE_DETAIL_MIN,
  APP_WORKSPACE_DRAWER_DEFAULT,
  APP_WORKSPACE_DRAWER_MAX,
  APP_WORKSPACE_DRAWER_MIN,
  APP_WORKSPACE_MAIN_MIN,
  APP_WORKSPACE_PANE_DEFAULT,
  APP_WORKSPACE_PANE_MAX,
  APP_WORKSPACE_PANE_MIN,
  APP_WORKSPACE_SIDEBAR_COLLAPSED,
  APP_WORKSPACE_SIDEBAR_DEFAULT,
  APP_WORKSPACE_SIDEBAR_MAX,
  APP_WORKSPACE_SIDEBAR_MIN,
  type AppWorkspaceLayoutState,
  appWorkspaceLayoutStyle,
  appWorkspacePanelVariable,
} from "./app-workspace-state";
import {
  type AppWorkspaceWidthShare,
  appWorkspaceInverseWidthCss,
  appWorkspaceWidthCss,
  appWorkspaceWidthToken,
  isAppWorkspaceWidthShare,
} from "./app-workspace-width";
import { preloadBottomSheet, withBottomSheet } from "./bottom-sheet-load";
import { DETAILS_ICON } from "./DetailsToggle";
import { PageTitle, usePageTrail } from "./PageTitle";
import type { ScrollAreaProps } from "./ScrollArea";
import { SidebarItemPreview } from "./SidebarItemPreview";
import { inSidebarRail, SidebarRailHint } from "./SidebarRailHint";
import { AppWorkspaceSidebarSwitcher, type AppWorkspaceSidebarSwitcherProps } from "./SidebarSwitcher";
import { createScrollFade, scrollFadeEdges } from "./scroll-fade";
import { rememberSidebarScroll } from "./sidebar-scroll-memory";
import { assertStableUiId, assertUniqueStableUiIds } from "./stable-id";
import { useWorkspaceMessages } from "./workspace-messages";

export type { AppWorkspaceWidthShare } from "./app-workspace-width";

/** The narrowest container of each levels width class, as the stylesheet's breakpoints define them (64rem, 80rem). */
const LEVEL_CLASS_WIDTH = { 1: 0, 2: 1024, 3: 1280 } as const;
/** The last shown level's minimum width when the level does not declare one; the stylesheet uses the same value. */
const LEVEL_LAST_MIN = 320;
/** The width the last shown level keeps at least: its declared minimum, never below the default. */
const levelLastMin = (minSize: number | undefined) => Math.max(minSize ?? 0, LEVEL_LAST_MIN);
const nonEmptyStyle = (style: Record<string, string>) => (Object.keys(style).length ? style : undefined);
const ResizeContext = createContext(true);
/** The enclosing workspace: its head names the sidebar, and a nested workspace leaves the page title to it. */
const WorkspaceContext = createContext<{
  sidebarId: string;
  /** The sidebar's current DOM ID, for every button that opens it. */
  currentSidebarId: () => string;
  setSidebarId: (id: string) => void;
  initialLayoutState: () => AppWorkspaceLayoutState | null | undefined;
}>();
const LayoutStateContext = createContext<AppWorkspaceLayoutState | null>(null);
const HEAD = Symbol("AppWorkspace.Head");
type HeadSlot = { kind: typeof HEAD; props: AppWorkspaceHeadProps };
const headSlot = (value: unknown): value is HeadSlot => !!value && typeof value === "object" && "kind" in value && value.kind === HEAD;
const MAIN_PANE = Symbol("AppWorkspace.MainPane");
const SIDEBAR_DESKTOP = Symbol("AppWorkspace.SidebarDesktop");
const SIDEBAR_ITEM_ICON = Symbol("AppWorkspace.SidebarItemIcon");
const SIDEBAR_ITEM_LABEL = Symbol("AppWorkspace.SidebarItemLabel");
const SIDEBAR_ITEM_META = Symbol("AppWorkspace.SidebarItemMeta");
const SIDEBAR_ITEM_ACTION = Symbol("AppWorkspace.SidebarItemAction");
const NAV_TREE_ITEM = Symbol("AppWorkspace.NavTree.Item");

type MainPaneSlot = {
  kind: typeof MAIN_PANE;
  props: AppWorkspaceMainPaneProps;
  domId: string;
};
type SidebarChildSlot = { kind: typeof SIDEBAR_DESKTOP; children: JSX.Element };
type SidebarItemSlot =
  | (AppWorkspaceSidebarItemIconProps & { kind: typeof SIDEBAR_ITEM_ICON })
  | (AppWorkspaceSidebarItemLabelProps & { kind: typeof SIDEBAR_ITEM_LABEL })
  | (AppWorkspaceSidebarItemMetaProps & { kind: typeof SIDEBAR_ITEM_META })
  | (AppWorkspaceSidebarItemActionProps & { kind: typeof SIDEBAR_ITEM_ACTION });
type NavTreeItemSlot = AppWorkspaceNavTreeItemProps & { kind: typeof NAV_TREE_ITEM };

const flatten = (value: unknown): unknown[] => {
  // Solid control-flow components such as <For> expose their rendered value
  // through an accessor. Compound slots may therefore be nested behind a
  // function even after `children()` resolves the outer collection.
  if (typeof value === "function") return flatten(value());
  if (Array.isArray(value)) return value.flatMap(flatten);
  return value === null || value === undefined || typeof value === "boolean" ? [] : [value];
};
const mainPaneSlot = (value: unknown): value is MainPaneSlot =>
  Boolean(value && typeof value === "object" && "kind" in value && (value as MainPaneSlot).kind === MAIN_PANE);
const sidebarChildSlot = (value: unknown): value is SidebarChildSlot =>
  Boolean(value && typeof value === "object" && "kind" in value && (value as SidebarChildSlot).kind === SIDEBAR_DESKTOP);
const sidebarItemSlot = (value: unknown): value is SidebarItemSlot =>
  Boolean(
    value &&
      typeof value === "object" &&
      "kind" in value &&
      [SIDEBAR_ITEM_ICON, SIDEBAR_ITEM_LABEL, SIDEBAR_ITEM_META, SIDEBAR_ITEM_ACTION].includes((value as SidebarItemSlot).kind),
  );
const navTreeItemSlot = (value: unknown): value is NavTreeItemSlot =>
  Boolean(value && typeof value === "object" && "kind" in value && (value as NavTreeItemSlot).kind === NAV_TREE_ITEM);

export type AppWorkspaceHeadProps = {
  /** Below 64rem, show this head only with this active Main region. Unsplit Mains keep their head. */
  mobilePane?: string;
  /** View tabs, usually a ViewTabs. */
  views?: JSX.Element;
  /** Filter chips, usually FilterChip elements. */
  filters?: JSX.Element;
  /** Any filter is active: shows Reset and the quiet result count. */
  filtered?: boolean;
  /** Reset target while filtered: a URL (works without JavaScript) and/or a callback. */
  resetHref?: string;
  onReset?: () => void;
  /** Quiet result count shown only while filtered; CSS drops it first when space is short. */
  count?: JSX.Element;
  /** Secondary actions at the end of the row. Never a filled button. */
  actions?: JSX.Element;
  /**
   * The one filled primary action. Below 64rem it becomes a round icon button beside the host's bottom bar. `popup`
   * says it opens a menu, such as one a `Dropdown` with `attach` shows: server HTML then carries `aria-haspopup`, and a
   * chevron follows the label.
   */
  primary?: {
    label: string;
    icon: string;
    href?: string;
    onNavigate?: (navigation: LinkNavigateEvent) => void | Promise<void>;
    onClick?: (event: MouseEvent) => void;
    popup?: "menu" | "dialog";
  };
};

/** Head row slot. Must be a direct child of AppWorkspace; its parts may be islands. */
function AppWorkspaceHeadSlot(props: AppWorkspaceHeadProps): JSX.Element {
  return { kind: HEAD, props } satisfies HeadSlot as unknown as JSX.Element;
}

type ResizeHandleProps = {
  kind: "sidebar" | "pane" | "detail" | "drawer";
  edge: "start" | "end";
  controls?: string;
  panelId?: string;
  defaultSize: number | AppWorkspaceWidthShare;
  minSize: number;
  maxSize: number;
  shadow?: boolean;
  label?: string;
  style?: JSX.CSSProperties;
  levelShown?: string;
};

function ResizeHandle(props: ResizeHandleProps): JSX.Element {
  const workspaceMessages = useWorkspaceMessages();
  const workspace = useContext(WorkspaceContext);
  const providerState = useContext(LayoutStateContext);
  const initialSize = () => {
    const state = workspace?.initialLayoutState() ?? providerState;
    const id = props.panelId ?? "primary";
    const size =
      props.kind === "sidebar"
        ? state?.sidebarCollapsed
          ? APP_WORKSPACE_SIDEBAR_COLLAPSED
          : state?.sidebarWidth
        : props.kind === "pane"
          ? state?.paneWidths?.[id]
          : props.kind === "detail"
            ? state?.detailWidths?.[id]
            : state?.drawerHeights?.[id];
    return Math.min(
      props.maxSize,
      Math.max(props.minSize, size ?? (typeof props.defaultSize === "number" ? props.defaultSize : props.defaultSize.min)),
    );
  };
  return (
    <button
      type="button"
      class="k2b-app-workspace__resize"
      role="separator"
      aria-label={
        props.label ??
        (props.kind === "sidebar"
          ? workspaceMessages().resizeNavigation
          : props.kind === "pane"
            ? workspaceMessages().resizeWorkspacePane
            : props.kind === "detail"
              ? workspaceMessages().resizeDetailPanel
              : workspaceMessages().resizeBottomDrawer)
      }
      aria-controls={props.controls}
      aria-orientation={props.kind === "drawer" ? "horizontal" : "vertical"}
      aria-valuemin={props.minSize}
      aria-valuemax={props.maxSize}
      aria-valuenow={initialSize()}
      data-workspace-level-shown={props.levelShown}
      data-app-workspace-resize={props.kind}
      data-workspace-panel-id={props.panelId}
      data-workspace-resize-edge={props.edge}
      data-workspace-resize-shadow={props.shadow ? "true" : undefined}
      data-workspace-default-size={appWorkspaceWidthToken(props.defaultSize)}
      data-workspace-min-size={props.minSize}
      data-workspace-max-size={props.maxSize}
      style={props.style}
    >
      <span aria-hidden="true" />
    </button>
  );
}

export type AppWorkspaceProps = {
  children: JSX.Element;
  class?: string;
  /** A host with its own phone chrome can use the full canvas below 64rem (1024 px). */
  mobileSurface?: "contained" | "flush";
  /** Removes the workspace's own border, radius, and shadow for an overview that is the page itself.
   * A host may frame the outermost workspace as its app card, as Cloud does from 1024 px on signed-in pages. */
  flat?: boolean;
  /** `quiet` for settings and administration: islands stand flat, only charts, dashboard frames and panels, and key
   * figures keep their shadow (layers and shadows). */
  layer?: "quiet";
  resizable?: boolean;
  /**
   * Restores a persisted layout when the workspace mounts. Persistence itself
   * stays app-owned — the package reads and writes nothing on its own — but
   * the resize handles work without it.
   */
  layoutState?: () => AppWorkspaceLayoutState | null | undefined;
  /** Called with the full layout whenever a resize settles. Persist it here. */
  onLayoutChange?: (state: AppWorkspaceLayoutState) => void;
  /**
   * `false` draws no head row. The application then shows the page's title itself and gives people the sidebar and
   * Detail buttons the head would hold: a control with `data-app-workspace-sidebar-toggle` (it opens the overlay
   * sidebar, and shows or hides a sidebar with `onHiddenChange` where it is a column) and, for each Detail with
   * `toggle={false}`, a control with `data-app-workspace-detail-toggle` and `aria-controls` set to
   * `appWorkspaceDetailElementId(id)`. The controller runs both and keeps their `aria-expanded` current.
   */
  head?: false;
  /**
   * Opt out of the built-in controller. Only needed when the application calls
   * `installAppWorkspaceController` itself — installing twice would double up
   * every listener.
   */
  controller?: false;
};
export type AppWorkspaceLayoutStateProviderProps = {
  children: JSX.Element;
  state: AppWorkspaceLayoutState | null | undefined;
};
export type AppWorkspaceContentProps = { children: JSX.Element; class?: string };
export type AppWorkspaceMainProps = {
  children: JSX.Element;
  class?: string;
  /** `"content"` centers the children as one reading column with the shared page width on large screens. */
  width?: "full" | "content";
  /**
   * The width in px or a workspace width share that Main keeps beside the sidebar and an open Detail,
   * from 64rem (1024 px); at least the default 320. A Detail that does not fit
   * beside it waits behind the head's Details button, and from 64rem of host
   * width a sidebar that does not fit becomes the overlay. CSS decides, so
   * the server renders the first frame.
   */
  minWidth?: number | AppWorkspaceWidthShare;
  mobilePane?: string;
  /** Levels in DOM order, shallowest first. The URL selects the deepest level by id. */
  level?: string;
  /** Enhanced navigation for the back step; otherwise it is a document link. */
  onLevelNavigate?: (event: LinkNavigateEvent) => void | Promise<void>;
  scroll?: boolean;
  scrollFade?: boolean;
  scrollPreserveKey?: string | false;
  "aria-busy"?: boolean | "true" | "false";
};
export type AppWorkspaceMainPaneProps = {
  id: string;
  label: string;
  /** Levels mode: URL selecting this level. Required except on the last level. */
  href?: string;
  /** Quiet one-line text below the level title. */
  description?: JSX.Element;
  /** Levels mode: a small mark before the level title, such as the colour dot of the object's container. */
  lead?: JSX.Element;
  /**
   * Levels mode: the level's own parent inside the same column, such as a sub-view of a detail that replaces the
   * detail in place. Its back step shows at every width and replaces the shared step to the level before.
   */
  back?: { href: string; label: string };
  /** Controls at the end of the level head. */
  actions?: JSX.Element;
  /**
   * Levels mode: the title opens a menu of places to switch to, such as the person's work and each Space; on a phone
   * it opens as a sheet. The title stays the level's heading and gains a chevron; the server HTML already says that
   * it opens a menu.
   */
  switcher?: AppWorkspaceLevelSwitcher;
  /**
   * Levels mode: `"page"` marks the level that holds the page itself, such as a settings form or the list of an
   * area, rather than a column that leads there or a detail beside it. Its title takes the page step of the type
   * scale, above every group title in it, and its content starts at the title's edge without an inset of its own.
   */
  heading?: "page";
  surface?: "default" | "navigation";
  open?: boolean;
  resizable?: boolean;
  resizeShadow?: boolean;
  defaultSize?: number | AppWorkspaceWidthShare;
  /**
   * The narrowest width in px, also for a person resizing it. Levels mode: the level needs it to be shown; when the
   * deepest levels do not fit side by side at their minimum widths, the shallowest of them gives way, so a wide list
   * pushes earlier columns aside.
   */
  minSize?: number;
  maxSize?: number;
  class?: string;
  scroll?: boolean;
  scrollFade?: boolean;
  children: JSX.Element;
};
/** The places a level title switches between; `label` names the menu, such as "Switch Space". */
export type AppWorkspaceLevelSwitcher = {
  label: string;
  items: readonly DropdownItem[];
  /** A search field above the places, for a long list. */
  search?: DropdownSearch;
};
export type AppWorkspaceDetailWidth = "sm" | "md" | "lg" | "xl";
export type AppWorkspaceDetailProps = {
  children: JSX.Element;
  open: boolean;
  /** Keeps the shared head control reachable while closed; set the app's existing open state synchronously. */
  onOpen?: () => void;
  /**
   * `false` draws no Details button of the workspace's own: the application gives one with
   * `data-app-workspace-detail-toggle` and `aria-controls` set to `appWorkspaceDetailElementId(id)`, as with
   * `AppWorkspace head={false}`.
   */
  toggle?: false;
  /** Whether the current object may show details. False disables reopening and hides the panel. */
  available?: boolean;
  /**
   * Whether choosing an item in Main opens this Detail as the drawer while it waits.
   * Set false when Main itself shows the chosen item, such as a reader beside a list:
   * the drawer then opens only from Details or from a toggle in Main.
   */
  openOnChoice?: boolean;
  id: string;
  class?: string;
  width?: AppWorkspaceDetailWidth;
  /** Below 64rem, a full page without sheet gestures for a destination such as chat info; defaults to "sheet". */
  phone?: "sheet" | "page";
  viewTransitionName?: string;
  resizable?: boolean;
  /** In px. A column waits until the larger of this minimum and the width token fits beside Main. */
  minWidth?: number;
  maxWidth?: number;
  /**
   * Closes the column with Escape, or the phone sheet with a downward drag.
   * With onOpen, the shared head control also closes the column or phone sheet.
   * Server-rendered panels mark their close control with
   * `data-workspace-detail-close` instead; those gestures click it.
   * Escape and a rightward touch swipe park an open waiting drawer without
   * calling onClose, so its Details button can open it again.
   */
  onClose?: () => void;
  /**
   * Shows the previous (`-1`) or next (`1`) item; J and K call it while the
   * panel is open. Return the Main element that now shows the selection,
   * usually its link: Escape and F6 then go there, and the workspace reveals
   * it beside the panel or above the phone sheet. Returning nothing keeps the
   * previous item.
   */
  onStep?: (direction: 1 | -1) => HTMLElement | null | undefined | void;
};
export type AppWorkspaceBottomDrawerHeight = "sm" | "md" | "lg";
export type AppWorkspaceBottomDrawerProps = {
  children: JSX.Element;
  open: boolean;
  id: string;
  class?: string;
  height?: AppWorkspaceBottomDrawerHeight;
  minHeight?: number;
  maxHeight?: number;
  viewTransitionName?: string;
  resizable?: boolean;
};
export type AppWorkspaceSidebarProps = {
  /** Stable element id, for a toggle elsewhere that names the sidebar in `aria-controls`. */
  id?: string;
  label?: string;
  children: JSX.Element;
  class?: string;
  /**
   * Below 64rem (1024 px) the sidebar is hidden and the host's mobile
   * navigation takes over; in a host narrower than 64rem on a wider window it
   * is an overlay that a button in the workspace's head opens. `"stacked"` is
   * for overviews whose sidebar is the primary object list: below 64rem its
   * items become one row of chips above the content, and "All" at the end of
   * the row opens the complete sidebar in a sheet (a centered dialog from
   * 64rem). From 64rem it is the regular sidebar column; the element is a
   * `nav` landmark either way.
   */
  mobile?: "hidden" | "stacked";
  resizable?: boolean;
  resizeShadow?: boolean;
  collapsible?: boolean;
  defaultSize?: number;
  minSize?: number;
  maxSize?: number;
  /**
   * Hides the desktop navigation completely: the sidebar renders none of its
   * children and no resize handle, and main panes with `surface="navigation"`
   * hide with it. The state is application-owned, like a persisted layout.
   */
  hidden?: boolean;
  /**
   * Makes the sidebar hideable by dragging its resize handle below half its
   * minimum width. The controller then requests `true`; showing it again is
   * the application's control.
   */
  onHiddenChange?: (hidden: boolean) => void;
};
export type AppWorkspaceSidebarVisibility = "always" | "expanded" | "collapsed";
export type AppWorkspaceSidebarAccessoryVisibility = "always" | "hover";
type AppWorkspaceSidebarContentProps = {
  children: JSX.Element;
  class?: string;
  scrollPreserveKey?: string | false;
  sidebarMode?: AppWorkspaceSidebarVisibility;
};
export type AppWorkspaceSidebarBodyProps = AppWorkspaceSidebarContentProps & { scrollFade?: boolean };
export type AppWorkspaceSidebarSectionProps = AppWorkspaceSidebarContentProps & {
  title?: string;
  icon?: string;
  count?: number;
  collapsible?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  actions?: JSX.Element;
};
export type AppWorkspaceSidebarItemTone = "default" | "success" | "danger";
export type AppWorkspaceSidebarIconActionTone = "default" | "success" | "danger";
export type AppWorkspaceSidebarItemProps = {
  children: JSX.Element;
  /**
   * Card rows add a quiet context header above the main label. Object rows
   * present one resource with a title, a description line, and stacked
   * trailing counts; use them for the objects an overview navigates into.
   */
  variant?: "row" | "card" | "object";
  context?: JSX.Element;
  contextMeta?: JSX.Element;
  /** Passive second line; keep controls in actions or preview. */
  description?: JSX.Element;
  /**
   * A third line with the one fact about the row that needs attention, such as "3 deliveries failed". `noteTone`
   * colours it; the words carry the meaning, the colour only repeats it.
   */
  note?: JSX.Element;
  noteTone?: "neutral" | "warning" | "danger";
  /** Interactive details, also reachable through a dedicated button. */
  preview?: {
    label: string;
    content: JSX.Element | ((close: () => void) => JSX.Element);
    trigger?: "action" | "row";
    align?: "center" | "end";
    viewportSize?: ScrollAreaProps["viewportSize"];
    onOpenChange?: (open: boolean) => void;
  };
  href?: string;
  /** Document navigation by default; opt into enhanced navigation only when the owning island applies the target state. */
  navigation?: "enhanced" | "document";
  replace?: boolean;
  scroll?: NavigationScrollMode;
  onNavigate?: (event: LinkNavigateEvent) => void | Promise<void>;
  onClick?: (event: MouseEvent) => void;
  /**
   * Makes a row without `href` a disclosure: it shows or hides the rows after
   * it, and assistive technology hears whether they are shown.
   */
  expanded?: boolean;
  /**
   * Makes a row without `href` a toggle, such as a quick filter: assistive technology hears whether it is on
   * (`aria-pressed`). Pair it with `active` for the look.
   */
  pressed?: boolean;
  /**
   * Marks the current page (`aria-current="page"`). On a page deeper than the
   * sidebar lists, pass `"ancestor"` for the item that contains it: it keeps
   * the highlight and, while the sidebar shows, is the way up, so the head
   * drops its back link as beside the current page.
   */
  active?: boolean | "ancestor";
  activeClass?: string;
  disabled?: boolean;
  icon?: string;
  meta?: JSX.Element;
  metaVisibility?: AppWorkspaceSidebarAccessoryVisibility;
  actions?: JSX.Element;
  tone?: AppWorkspaceSidebarItemTone;
  title?: string;
  viewTransitionName?: string;
  class?: string;
  depth?: number;
  actionIcon?: string;
  actionLabel?: string;
  onActionClick?: (event: MouseEvent) => void;
  data?: Record<string, string | number | boolean | null | undefined>;
  sidebarMode?: AppWorkspaceSidebarVisibility;
};
export type AppWorkspaceSidebarIconGridProps = AppWorkspaceSidebarContentProps & { title?: string; columns?: 2 | 3 };
export type AppWorkspaceSidebarToggleProps = {
  /** Match the row's other icon buttons. */
  size?: ButtonSize;
  class?: string;
};
export type AppWorkspaceSidebarIconActionProps = {
  href?: string | null;
  /** Document navigation by default; opt into enhanced navigation only when the owning island applies the target state. */
  navigation?: "enhanced" | "document";
  replace?: boolean;
  scroll?: NavigationScrollMode;
  onNavigate?: (event: LinkNavigateEvent) => void | Promise<void>;
  icon: string;
  label: string;
  active?: boolean;
  disabled?: boolean;
  tone?: AppWorkspaceSidebarIconActionTone;
  viewTransitionName?: string;
  onClick?: (event: MouseEvent) => void;
  sidebarMode?: AppWorkspaceSidebarVisibility;
};
export type AppWorkspaceSidebarItemIconProps = { icon?: string; children?: JSX.Element };
export type AppWorkspaceSidebarItemLabelProps = {
  children: JSX.Element;
  /** False keeps one line that fades out; rows wrap long labels onto a second line by default. */
  marquee?: boolean;
};
export type AppWorkspaceSidebarItemMetaProps = {
  children: JSX.Element;
  visibility?: AppWorkspaceSidebarAccessoryVisibility;
};
export type AppWorkspaceSidebarItemActionProps = {
  icon?: string;
  label: string;
  disabled?: boolean;
  /** Hide the action on fine pointers until the row is hovered or keyboard-focused. */
  visibility?: AppWorkspaceSidebarAccessoryVisibility;
  href?: string;
  navigation?: "enhanced" | "document";
  onSelect?: (event: MouseEvent) => void;
  children?: JSX.Element;
};
export type AppWorkspaceSidebarItemActionsProps = {
  children: JSX.Element;
  visibility?: AppWorkspaceSidebarAccessoryVisibility;
};
/**
 * One action in a section header's `actions`. With a mouse or trackpad, header actions show on hover or focus
 * (`"hover"`, the default, as for unwrapped actions); `"always"` keeps an entry point people must find, such as
 * discovering more, shown at all times. Its box is reserved either way, so revealing moves nothing.
 */
export type AppWorkspaceSidebarSectionActionProps = {
  children: JSX.Element;
  visibility?: AppWorkspaceSidebarAccessoryVisibility;
};
export type AppWorkspaceNavTreeProps = {
  children: JSX.Element;
  ariaLabel: string;
  selectedId?: string | null;
  expandedIds?: readonly string[];
  defaultExpandedIds?: readonly string[];
  onSelectedIdChange?: (id: string) => void;
  onExpandedIdsChange?: (ids: readonly string[]) => void;
  indented?: boolean;
  /**
   * Lets people reorder `movable` items among their siblings: by dragging on
   * fine pointers and with Alt+ArrowUp/ArrowDown on a focused item. The tree
   * only reports the requested place; the application saves it and renders
   * the new order, and the tree then keeps focus on the moved item.
   */
  onMove?: (move: AppWorkspaceNavTreeMove) => void;
  class?: string;
};
/** One requested place for an item among its unchanged siblings. */
export type AppWorkspaceNavTreeMove = {
  id: string;
  /** The parent item, unchanged by the move; `null` on the top level. */
  parentId: string | null;
  /** The sibling the item now precedes; `null` when it becomes the last. */
  beforeId: string | null;
  /** The sibling the item now follows; `null` when it becomes the first. */
  afterId: string | null;
};
export type AppWorkspaceNavTreeItemProps = {
  id: string;
  label: JSX.Element;
  /** Passive second line under the label, such as a date; keep controls in actions. */
  description?: JSX.Element;
  children?: JSX.Element;
  href?: string;
  /** Document navigation by default; opt into enhanced navigation only when the owning island applies the target state. */
  navigation?: "enhanced" | "document";
  replace?: boolean;
  scroll?: NavigationScrollMode;
  onNavigate?: (event: LinkNavigateEvent) => void | Promise<void>;
  onSelect?: (event: MouseEvent) => void;
  disabled?: boolean;
  icon?: string;
  /** Names a meaningful icon for screen readers, such as "Homepage"; without it the icon is decorative. */
  iconLabel?: string;
  /** Replaces `icon` while this branch is expanded and makes the icon the disclosure target. */
  expandedIcon?: string;
  meta?: JSX.Element;
  metaVisibility?: AppWorkspaceSidebarAccessoryVisibility;
  actions?: JSX.Element;
  tone?: AppWorkspaceSidebarItemTone;
  title?: string;
  viewTransitionName?: string;
  class?: string;
  /** With the tree's `onMove`, the item can change its place among its siblings. Other items keep theirs, and no item moves past them. */
  movable?: boolean;
  /**
   * Shows the item as a branch before its children are rendered, for a tree that loads a branch when it opens. The
   * application renders the children, or a row that says they load, once the item is expanded.
   */
  hasChildren?: boolean;
  onDragEnter?: JSX.EventHandlerUnion<HTMLDivElement, DragEvent>;
  onDragOver?: JSX.EventHandlerUnion<HTMLDivElement, DragEvent>;
  onDragLeave?: JSX.EventHandlerUnion<HTMLDivElement, DragEvent>;
  onDrop?: JSX.EventHandlerUnion<HTMLDivElement, DragEvent>;
};
type AppWorkspaceNavTreeComponent = ((props: AppWorkspaceNavTreeProps) => JSX.Element) & {
  Item: (props: AppWorkspaceNavTreeItemProps) => JSX.Element;
};

const modeAttrs = (mode?: AppWorkspaceSidebarVisibility) => (mode && mode !== "always" ? { "data-sidebar-mode": mode } : {});
/** Same rule as `modeAttrs`, for the un-prefixed `data` bag on sidebar items. */
const modeData = (mode?: AppWorkspaceSidebarVisibility) => (mode && mode !== "always" ? { "sidebar-mode": mode } : {});
const scrollAttrs = (key?: string | false) => (key ? { "data-scroll-preserve": key } : {});
const iconClass = (icon: string | undefined, fallback = "ti-circle") => (icon?.startsWith("ti ") ? icon : `ti ${icon || fallback}`);
/** A named icon is an image screen readers announce; any other icon is decoration. */
const iconAccessibility = (label: string | undefined) => (label ? { role: "img" as const, "aria-label": label } : { "aria-hidden": true });

function AppWorkspaceMainPane(props: AppWorkspaceMainPaneProps): JSX.Element {
  return {
    kind: MAIN_PANE,
    props,
    domId: `k2b-workspace-pane-${createUniqueId()}`,
  } satisfies MainPaneSlot as unknown as JSX.Element;
}

/** A level's head; `children` is its back step. It mounts and cleans up with its open pane. */
function LevelHead(props: {
  label: string;
  description?: JSX.Element;
  actions?: JSX.Element;
  lead?: JSX.Element;
  switcher?: AppWorkspaceLevelSwitcher;
  children: JSX.Element;
}): JSX.Element {
  // Read each slot once: every read of a JSX prop builds it again, and the
  // server and the client would then disagree on hydration keys.
  const description = children(() => props.description);
  const actions = children(() => props.actions);
  const lead = children(() => props.lead);
  let switchButton: HTMLButtonElement | undefined;
  const title = () => (
    <>
      <Show when={lead()}>
        <span class="k2b-app-workspace__level-lead">{lead()}</span>
      </Show>
      <span class="k2b-truncate-fade">{props.label}</span>
    </>
  );
  return (
    <header class="k2b-app-workspace__level-head">
      {props.children}
      <div class="k2b-app-workspace__level-title">
        <h2 tabIndex={-1} data-switcher={props.switcher ? "" : undefined}>
          <Show when={props.switcher} fallback={title()}>
            {(switcher) => (
              <button
                ref={switchButton}
                type="button"
                class="k2b-app-workspace__level-switch"
                aria-haspopup="menu"
                aria-label={`${props.label}, ${switcher().label}`}
              >
                {title()}
                <i class="ti ti-chevron-down k2b-app-workspace__level-switch-chevron" aria-hidden="true" />
              </button>
            )}
          </Show>
        </h2>
        {/* The menu stands beside the heading, so its entries never become part of the title. */}
        <Show when={props.switcher}>
          {(switcher) => (
            <Dropdown
              items={switcher().items}
              label={switcher().label}
              search={switcher().search}
              phone="sheet"
              variant="touch"
              position="bottom-left"
              attach={() => switchButton}
            />
          )}
        </Show>
        <Show when={description()}>
          <p class="k2b-truncate-fade">{description()}</p>
        </Show>
      </div>
      <Show when={actions()}>
        <div class="k2b-app-workspace__level-actions">{actions()}</div>
      </Show>
    </header>
  );
}

function AppWorkspaceMain(props: AppWorkspaceMainProps): JSX.Element {
  const rootResizable = useContext(ResizeContext);
  const workspaceMessages = useWorkspaceMessages();
  const levelsMode = createMemo(() => props.level !== undefined);
  const resolved = children(() => props.children);
  const values = createMemo(() => {
    const all = flatten(resolved());
    if (levelsMode() && all.some((value) => !mainPaneSlot(value))) {
      throw new Error("AppWorkspace.Main level requires only AppWorkspace.MainPane children.");
    }
    return all;
  });
  const paneIds = createMemo(() => {
    const ids = values()
      .filter(mainPaneSlot)
      .map((slot) => slot.props.id);
    assertUniqueStableUiIds(ids, "AppWorkspace.MainPane id");
    return ids;
  });
  const regions = createMemo(() => {
    const all = values();
    const primary = all.filter((value) => !mainPaneSlot(value));
    const primaryIndex = all.findIndex((value) => !mainPaneSlot(value));
    let inserted = false;
    const result: Array<{ type: "primary"; index: number; children: unknown[] } | { type: "pane"; index: number; slot: MainPaneSlot }> = [];
    all.forEach((value, index) => {
      if (mainPaneSlot(value)) {
        result.push({ type: "pane", index, slot: value });
      } else if (!inserted) {
        inserted = true;
        result.push({ type: "primary", index: primaryIndex, children: primary });
      }
    });
    return result;
  });
  const levels = createMemo(() => {
    const open = values()
      .filter(mainPaneSlot)
      .filter((slot) => slot.props.open !== false);
    if (levelsMode()) {
      for (const pane of open.slice(0, -1)) {
        if (!pane.props.href) throw new Error(`AppWorkspace.MainPane "${pane.props.id}" requires href before the last level.`);
      }
    }
    return open;
  });
  const depth = () => Math.max(1, levels().findIndex((pane) => pane.props.id === props.level) + 1);
  /** How many of the deepest levels a width class shows: up to its count, as long as their minimum widths fit. */
  const levelCount = (widthClass: 1 | 2 | 3) => {
    const all = levels();
    let count = Math.min(widthClass, all.length);
    while (count > 1) {
      const end = Math.max(depth(), count);
      const needed = all
        .slice(end - count, end)
        .reduce(
          (sum, pane, offset) =>
            sum + (end - count + offset + 1 === end ? levelLastMin(pane.props.minSize) : (pane.props.minSize ?? APP_WORKSPACE_PANE_MIN)),
          0,
        );
      if (needed <= LEVEL_CLASS_WIDTH[widthClass]) break;
      count--;
    }
    return count;
  };
  const levelClasses = (index: number, kind: "shown" | "first" | "last" | "handle") =>
    ([1, 2, 3] as const)
      .filter((widthClass) => {
        const count = levelCount(widthClass);
        const end = Math.max(depth(), count);
        const start = end - count + 1;
        return kind === "first"
          ? index === start && index > 1
          : kind === "last"
            ? index === end
            : kind === "handle"
              ? index >= start && index + 1 <= end
              : index >= start && index <= end;
      })
      .join(" ");
  const anchorRegion = createMemo(
    () =>
      (levelsMode() ? regions().find((candidate) => candidate.type === "pane" && candidate.slot === levels().at(-1)) : undefined) ??
      regions().find((candidate) => candidate.type === "primary") ??
      regions().find((candidate) => candidate.type === "pane" && candidate.slot.props.open !== false),
  );
  // A level change can hide the control that made it: the back step, or a row
  // of a list that a phone no longer shows. Focus then moves to the title of
  // the selected level, so keyboard and screen reader users keep their place.
  // The back step to the first level unmounts, and focus has left with it by
  // the time the level changes, so pressing it is remembered.
  let mainElement: HTMLDivElement | undefined;
  let backStepFocused = false;
  const navigateBack = (event: LinkNavigateEvent) => {
    backStepFocused = Boolean(mainElement?.contains(document.activeElement));
    return props.onLevelNavigate?.(event);
  };
  createEffect(
    on(
      () => (levelsMode() ? depth() : 0),
      (current) => {
        const pressedBack = backStepFocused;
        backStepFocused = false;
        const focused = document.activeElement;
        if (!current || !mainElement) return;
        const lost = pressedBack && (!focused || focused === document.body);
        const hidden = focused instanceof HTMLElement && mainElement.contains(focused) && focused.getClientRects().length === 0;
        if (!lost && !hidden) return;
        mainElement
          .querySelector<HTMLElement>(`:scope > [data-workspace-level="${current}"] > .k2b-app-workspace__level-head h2`)
          ?.focus({ preventScroll: true });
      },
      { defer: true },
    ),
  );
  // Presence of a MainPane slot — not of an *open* one — decides the split
  // layout. Deriving it from `regions()` made a workspace whose panes are all
  // closed fall back to `resolved()`, which renders the raw slot objects.
  const hasPanes = createMemo(() => paneIds().length > 0);
  // The workspace's tracks and queries read Main's minimum on the workspace
  // itself, which cannot read Main's own variables, so this rule hands it up,
  // as `AppWorkspace.Detail` does with its width.
  const minWidth = () => {
    const value = props.minWidth;
    return isAppWorkspaceWidthShare(value)
      ? value
      : typeof value === "number" && Number.isFinite(value) && value > APP_WORKSPACE_MAIN_MIN
        ? Math.round(value)
        : undefined;
  };
  const minWidthRule = (value: number | AppWorkspaceWidthShare) => {
    const main = `.k2b-app-workspace__main[data-workspace-main-min="${appWorkspaceWidthToken(value)}"]`;
    const inverse =
      typeof value === "number"
        ? ""
        : `;--k2b-workspace-main-min-grid:${appWorkspaceInverseWidthCss(value, "100%")};--k2b-workspace-main-min-cq:${appWorkspaceInverseWidthCss(value, "100cqi")}`;
    return `.k2b-app-workspace:has(> .k2b-app-workspace__content > ${main}, > .k2b-app-workspace__content > :is(solid-island, solid-client) > ${main}){--k2b-workspace-main-min:${appWorkspaceWidthCss(value, "100%")}${inverse}}`;
  };

  return (
    <>
      <Show when={minWidth()}>{(value) => <style innerHTML={minWidthRule(value())} />}</Show>
      <div
        ref={mainElement}
        class={`k2b-app-workspace__main ${hasPanes() ? "has-panes" : ""} ${props.class ?? ""}`}
        data-workspace-main-min={minWidth() === undefined ? undefined : appWorkspaceWidthToken(minWidth()!)}
        data-workspace-levels={levelsMode() ? "" : undefined}
        data-workspace-level-count={levelsMode() ? levels().length : undefined}
        data-mobile-pane={levelsMode() ? undefined : props.mobilePane}
        data-width={props.width === "content" ? "content" : undefined}
        data-scroll-fade-mode={!hasPanes() && props.scroll !== false && props.scrollFade !== false ? "both" : undefined}
        data-scroll={props.scroll === false ? "false" : undefined}
        aria-busy={props["aria-busy"]}
        {...scrollAttrs(props.scrollPreserveKey)}
      >
        <Show when={hasPanes()} fallback={resolved() as JSX.Element}>
          <For each={regions()}>
            {(region) => {
              const activeMobilePane = () => {
                const anchor = anchorRegion();
                return props.mobilePane ?? (anchor?.type === "pane" ? anchor.slot.props.id : "main");
              };
              if (region.type === "primary") {
                return (
                  <div
                    class="k2b-app-workspace__main-primary"
                    data-workspace-main-region="main"
                    data-workspace-mobile-active={activeMobilePane() === "main" ? "true" : "false"}
                  >
                    {region.children as JSX.Element}
                  </div>
                );
              }
              const pane = region.slot;
              const levelIndex = () => levels().indexOf(pane) + 1;
              const levelAttr = (kind: "shown" | "first" | "last" | "handle") =>
                levelsMode() ? levelClasses(levelIndex(), kind) : undefined;
              const panelId = assertStableUiId(pane.props.id, "AppWorkspace.MainPane id");
              const variable = appWorkspacePanelVariable("pane", panelId);
              const isAnchor = () => region === anchorRegion();
              const resizable = () => !isAnchor() && (pane.props.resizable ?? rootResizable);
              const defaultSize = () => {
                const value = pane.props.defaultSize;
                return typeof value === "number" || isAppWorkspaceWidthShare(value) ? value : APP_WORKSPACE_PANE_DEFAULT;
              };
              const minSize = () => pane.props.minSize ?? APP_WORKSPACE_PANE_MIN;
              const maxSize = () => Math.max(minSize(), pane.props.maxSize ?? APP_WORKSPACE_PANE_MAX);
              const before = () => levelsMode() || region.index < (anchorRegion()?.index ?? 0);
              const handle = () => (
                <ResizeHandle
                  kind="pane"
                  levelShown={levelAttr("handle")}
                  edge={before() ? "end" : "start"}
                  controls={pane.domId}
                  panelId={panelId}
                  defaultSize={defaultSize()}
                  minSize={minSize()}
                  maxSize={maxSize()}
                  shadow={pane.props.resizeShadow !== false}
                  label={`Resize ${pane.props.label}`}
                />
              );
              return (
                <Show when={pane.props.open !== false}>
                  <Show when={resizable() && !before()}>{handle()}</Show>
                  <section
                    id={pane.domId}
                    class={`k2b-app-workspace__main-pane ${isAnchor() ? "is-primary" : ""} ${pane.props.class ?? ""}`}
                    aria-label={pane.props.label}
                    data-workspace-level={levelsMode() ? levelIndex() : undefined}
                    data-workspace-level-shown={levelAttr("shown")}
                    data-workspace-level-first={levelAttr("first")}
                    data-workspace-level-last={levelAttr("last")}
                    data-workspace-main-region={pane.props.id}
                    data-workspace-heading={levelsMode() ? pane.props.heading : undefined}
                    data-workspace-mobile-active={
                      (levelsMode() ? levelClasses(levelIndex(), "shown").split(" ").includes("1") : activeMobilePane() === pane.props.id)
                        ? "true"
                        : "false"
                    }
                    data-workspace-panel-id={panelId}
                    data-workspace-resizable={resizable() ? "true" : "false"}
                    data-surface={pane.props.surface === "navigation" ? "navigation" : undefined}
                    data-scroll={!levelsMode() && pane.props.scroll === false ? "false" : undefined}
                    data-scroll-fade-mode={
                      !levelsMode() && pane.props.scroll !== false && pane.props.scrollFade !== false ? "both" : undefined
                    }
                    style={nonEmptyStyle({
                      ...(isAnchor()
                        ? {}
                        : {
                            // A stored width keeps to this pane's limits before the controller attaches.
                            "--k2b-workspace-panel-size": `clamp(${minSize()}px, var(${variable}, ${appWorkspaceWidthCss(defaultSize(), "var(--k2b-workspace-width)")}), ${maxSize()}px)`,
                            "--k2b-workspace-panel-min": `${minSize()}px`,
                          }),
                      // The last shown level fills the rest, but never below its minimum; set on every level, so a workspace
                      // nested in a wide level does not inherit that minimum.
                      ...(levelsMode() ? { "--k2b-workspace-level-min": `${levelLastMin(pane.props.minSize)}px` } : {}),
                    })}
                  >
                    {levelsMode() ? (
                      <>
                        <LevelHead
                          label={pane.props.label}
                          description={pane.props.description}
                          actions={pane.props.actions}
                          lead={pane.props.lead}
                          switcher={pane.props.switcher}
                        >
                          <Show
                            when={pane.props.back}
                            fallback={
                              <Show when={levelIndex() > 1 && depth() > 1}>
                                <IconButtonLink
                                  class="k2b-app-workspace__level-back"
                                  href={levels()[depth() - 2]?.props.href}
                                  label={workspaceMessages().backTo({ page: levels()[levelIndex() - 2]?.props.label ?? "" })}
                                  navigation={props.onLevelNavigate ? "enhanced" : "document"}
                                  onNavigate={props.onLevelNavigate ? navigateBack : undefined}
                                >
                                  <i class="ti ti-chevron-left" aria-hidden="true" />
                                </IconButtonLink>
                              </Show>
                            }
                          >
                            {(back) => (
                              <IconButtonLink
                                class="k2b-app-workspace__level-back k2b-app-workspace__level-back--own"
                                href={back().href}
                                label={workspaceMessages().backTo({ page: back().label })}
                              >
                                <i class="ti ti-chevron-left" aria-hidden="true" />
                              </IconButtonLink>
                            )}
                          </Show>
                        </LevelHead>
                        <div
                          class="k2b-app-workspace__level-body"
                          data-scroll={pane.props.scroll === false ? "false" : undefined}
                          data-scroll-fade-mode={pane.props.scroll !== false && pane.props.scrollFade !== false ? "both" : undefined}
                        >
                          {pane.props.children}
                        </div>
                      </>
                    ) : (
                      pane.props.children
                    )}
                  </section>
                  <Show when={resizable() && before()}>{handle()}</Show>
                </Show>
              );
            }}
          </For>
        </Show>
      </div>
    </>
  );
}

/** The Detail region's DOM id, for application controls that target it with aria-controls. */
export const appWorkspaceDetailElementId = (id: string): string => `k2b-workspace-detail-${assertStableUiId(id, "AppWorkspace.Detail id")}`;

function AppWorkspaceDetail(props: AppWorkspaceDetailProps): JSX.Element {
  const workspaceMessages = useWorkspaceMessages();
  const rootResizable = useContext(ResizeContext);
  const panelId = () => assertStableUiId(props.id, "AppWorkspace.Detail id");
  const domId = () => appWorkspaceDetailElementId(props.id);
  const variable = () => appWorkspacePanelVariable("detail", panelId());
  // Start widths of 20, 26, 30, and 34 rem. They feed `aria-valuenow` and the
  // `var(…, Npx)` first-paint fallback, so they are behaviour, not taste.
  const widths = { sm: 320, md: 416, lg: 480, xl: 544 };
  const defaultWidth = () => widths[props.width ?? "md"] ?? APP_WORKSPACE_DETAIL_DEFAULT;
  const minWidth = () => props.minWidth ?? APP_WORKSPACE_DETAIL_MIN;
  const maxWidth = () => Math.max(minWidth(), props.maxWidth ?? APP_WORKSPACE_DETAIL_MAX);
  const resizable = () => props.resizable ?? rootResizable;
  const size = () => (resizable() ? `var(${variable()}, ${defaultWidth()}px)` : `${defaultWidth()}px`);
  const sizeStyle = () => ({
    "--k2b-workspace-panel-size": size(),
    "--k2b-workspace-panel-min": `${minWidth()}px`,
    "--k2b-workspace-panel-max": `${maxWidth()}px`,
  });
  // An open panel takes a column at the workspace's end, sized in CSS alone,
  // so a server-rendered page arrives in its final geometry. The workspace
  // cannot read the panel's own variables, so this rule hands the open
  // panel's size to its workspace.
  const workspaceRule = () => {
    const id = `#${domId()}`;
    const open = `${id}:not([hidden])`;
    const owner = (panel: string) =>
      `.k2b-app-workspace:has(> .k2b-app-workspace__content > ${panel}, > .k2b-app-workspace__content > :is(solid-island, solid-client) > ${panel})`;
    const dimensions = `--k2b-detail-size:${size()};--k2b-detail-min:${minWidth()}px;--k2b-detail-max:${maxWidth()}px`;
    if (props.minWidth === undefined) return `${owner(open)}{${dimensions}}`;
    // A size query cannot read var(). Use one threshold for the grid and the waiting
    // state, also on the server. Keep the head row while this panel is closed.
    const fit = `calc(20.5rem + max(${defaultWidth() / 16}rem, ${minWidth()}px))`;
    const detail = `.k2b-app-workspace__detail[data-width]:where(${id})`;
    return `${owner(open)}{${dimensions};--k2b-workspace-detail-fit:${fit}}
@container k2b-workspace (width < ${fit}){
  ${open}{--k2b-workspace-detail-waiting:1}
  ${open}:not([data-workspace-detail-drawer]){display:none;transition:none}
  .k2b-app-workspace__resize:has(+ ${open}){display:none}
  .k2b-app-workspace__content:has(> ${open},> :is(solid-island,solid-client) > ${open}){--k2b-workspace-detail-track:0px}
  .k2b-app-workspace__detail-toggle:has(+ ${open},+ .k2b-app-workspace__resize + ${open}){display:inline-flex}
  .k2b-ui ${owner(detail)} > .k2b-app-workspace__head.k2b-app-workspace__head:is([data-trail],:not([data-trail])){
    position:static;display:flex;width:auto;height:auto;min-height:2.875rem;margin:0;--k2b-workspace-head-end:6.25rem;
    padding:0.25rem 6.25rem 0.25rem 0.5rem;overflow:visible;clip-path:none;white-space:normal
  }
}`;
  };
  let aside: HTMLElement | undefined;
  onMount(() => {
    const close = () => props.onClose?.();
    const open = () => {
      if (props.available !== false) props.onOpen?.();
    };
    const isStep = (detail: unknown): detail is AppWorkspaceDetailStep =>
      typeof detail === "object" && detail !== null && "direction" in detail && (detail.direction === 1 || detail.direction === -1);
    const step = (event: Event) => {
      if (!(event instanceof CustomEvent) || !isStep(event.detail)) return;
      const item = props.onStep?.(event.detail.direction);
      if (item instanceof HTMLElement) event.detail.item = item;
    };
    aside?.addEventListener(APP_WORKSPACE_DETAIL_OPEN_EVENT, open);
    aside?.addEventListener(APP_WORKSPACE_DETAIL_CLOSE_EVENT, close);
    aside?.addEventListener(APP_WORKSPACE_DETAIL_STEP_EVENT, step);
    onCleanup(() => {
      aside?.removeEventListener(APP_WORKSPACE_DETAIL_OPEN_EVENT, open);
      aside?.removeEventListener(APP_WORKSPACE_DETAIL_CLOSE_EVENT, close);
      aside?.removeEventListener(APP_WORKSPACE_DETAIL_STEP_EVENT, step);
    });
  });
  return (
    <>
      <style innerHTML={workspaceRule()} />
      <Show when={props.toggle !== false}>
        <Button
          type="button"
          variant="ghost"
          aria-controls={domId()}
          aria-expanded="false"
          data-app-workspace-detail-toggle=""
          data-workspace-detail-reopen={props.onOpen ? "true" : undefined}
          disabled={props.available === false}
          class="k2b-app-workspace__detail-toggle k2b-details-toggle"
        >
          <i class={DETAILS_ICON} aria-hidden="true" />
          {workspaceMessages().details}
        </Button>
      </Show>
      <Show when={resizable()}>
        <ResizeHandle
          kind="detail"
          edge="start"
          controls={domId()}
          panelId={panelId()}
          defaultSize={defaultWidth()}
          minSize={minWidth()}
          maxSize={maxWidth()}
          style={sizeStyle()}
        />
      </Show>
      <aside
        ref={aside}
        id={domId()}
        class={`k2b-app-workspace__detail ${props.class ?? ""}`}
        data-width={props.width ?? "md"}
        data-workspace-detail-phone={props.phone === "page" ? "page" : undefined}
        data-workspace-detail-choice={props.openOnChoice === false ? "request" : undefined}
        data-workspace-panel-id={panelId()}
        data-workspace-resizable={resizable() ? "true" : "false"}
        data-workspace-detail-reopen={props.onOpen ? "true" : undefined}
        data-workspace-detail-closable={props.onClose ? "true" : undefined}
        data-workspace-detail-steppable={props.onStep ? "true" : undefined}
        hidden={!props.open || props.available === false}
        style={{ ...sizeStyle(), "view-transition-name": props.viewTransitionName }}
      >
        {/* Only the phone sheet shows the grabber: a tap switches between half and full height. */}
        <button
          type="button"
          class="k2b-app-workspace__detail-grabber"
          aria-label={workspaceMessages().detailFullHeight}
          aria-pressed="false"
        >
          <span aria-hidden="true" />
        </button>
        {props.children}
      </aside>
    </>
  );
}

function AppWorkspaceBottomDrawer(props: AppWorkspaceBottomDrawerProps): JSX.Element {
  const rootResizable = useContext(ResizeContext);
  const panelId = () => assertStableUiId(props.id, "AppWorkspace.BottomDrawer id");
  const domId = () => `k2b-workspace-drawer-${panelId()}`;
  const variable = () => appWorkspacePanelVariable("drawer", panelId());
  // Cloud's `drawerDefaultHeight`.
  const heights = { sm: 192, md: 240, lg: 320 };
  const defaultHeight = () => heights[props.height ?? "md"] ?? APP_WORKSPACE_DRAWER_DEFAULT;
  const minHeight = () => props.minHeight ?? APP_WORKSPACE_DRAWER_MIN;
  const maxHeight = () => Math.max(minHeight(), props.maxHeight ?? APP_WORKSPACE_DRAWER_MAX);
  const resizable = () => props.resizable ?? rootResizable;
  return (
    <>
      <Show when={resizable()}>
        <ResizeHandle
          kind="drawer"
          edge="start"
          controls={domId()}
          panelId={panelId()}
          defaultSize={defaultHeight()}
          minSize={minHeight()}
          maxSize={maxHeight()}
          shadow
          style={{ "--k2b-workspace-panel-size": `var(${variable()}, ${defaultHeight()}px)` }}
        />
      </Show>
      <aside
        id={domId()}
        class={`k2b-app-workspace__drawer ${props.class ?? ""}`}
        data-height={props.height ?? "md"}
        data-workspace-panel-id={panelId()}
        data-workspace-resizable={resizable() ? "true" : "false"}
        hidden={!props.open}
        style={{
          "--k2b-workspace-panel-size": `var(${variable()}, ${defaultHeight()}px)`,
          "view-transition-name": props.viewTransitionName,
        }}
      >
        {props.children}
      </aside>
    </>
  );
}

function AppWorkspaceSidebar(props: AppWorkspaceSidebarProps): JSX.Element {
  const rootResizable = useContext(ResizeContext);
  const resizable = () => props.resizable ?? rootResizable;
  const defaultSize = () => props.defaultSize ?? APP_WORKSPACE_SIDEBAR_DEFAULT;
  const minSize = () => props.minSize ?? (props.collapsible ? APP_WORKSPACE_SIDEBAR_COLLAPSED : APP_WORKSPACE_SIDEBAR_MIN);
  const maxSize = () => props.maxSize ?? APP_WORKSPACE_SIDEBAR_MAX;
  const workspace = useContext(WorkspaceContext);
  const generatedId = createUniqueId();
  const domId = () => props.id ?? workspace?.sidebarId ?? `k2b-workspace-sidebar-${generatedId}`;
  // The head's navigation button names this sidebar.
  createEffect(() => workspace?.setSidebarId(domId()));
  // Hidden navigation is not rendered at all, so its labels are neither shown
  // nor reachable; reading the children lazily keeps them from being created.
  const resolved = children(() => (props.hidden ? undefined : props.children));
  const slots = createMemo(() => flatten(resolved()).filter(sidebarChildSlot));
  const desktop = createMemo(() => slots().find((slot) => slot.kind === SIDEBAR_DESKTOP));
  const stacked = () => props.mobile === "stacked";
  const workspaceMessages = useWorkspaceMessages();
  const owner = getOwner();
  const [sheetOpen, setSheetOpen] = createSignal(false);
  /** Ends an All sheet that is still waiting for its code when the sidebar goes. */
  const unmounted = new AbortController();
  onCleanup(() => unmounted.abort());
  let aside: HTMLElement | undefined;
  let row: HTMLDivElement | undefined;
  let all: HTMLButtonElement | undefined;
  // Fades mark the row's cut edges; the sidebar column never scrolls sideways, so it never shows one.
  createScrollFade(
    () => row,
    () => stacked(),
  );
  onMount(() => {
    const requestHide = () => props.onHiddenChange?.(true);
    const requestShow = () => props.onHiddenChange?.(false);
    aside?.addEventListener(APP_WORKSPACE_SIDEBAR_HIDE_EVENT, requestHide);
    aside?.addEventListener(APP_WORKSPACE_SIDEBAR_SHOW_EVENT, requestShow);
    onCleanup(() => {
      aside?.removeEventListener(APP_WORKSPACE_SIDEBAR_HIDE_EVENT, requestHide);
      aside?.removeEventListener(APP_WORKSPACE_SIDEBAR_SHOW_EVENT, requestShow);
    });
    // A client-rendered row settles here; server markup settled in its inline script.
    if (stacked() && row) settleChipRow(row, scrollFadeEdges);
    // A row that shows All, also on a tablet, loads the sheet's code in the background, so All opens within the tap.
    if (all?.getClientRects().length) preloadBottomSheet();
  });
  /**
   * The complete sidebar for a chip row: a second rendering of the same
   * children in a sheet. It shares the application's state through its
   * signals, inherits this sidebar's context and accent, and is disposed with
   * the sheet. A chosen link runs its own handlers in the sheet and closes it.
   */
  const openAll = (button: HTMLButtonElement) => {
    if (sheetOpen() || !aside) return;
    setSheetOpen(true);
    const computed = getComputedStyle(aside);
    const accent = Object.fromEntries(
      ["--k2b-app-workspace-active", "--k2b-app-workspace-selected", "--k2b-link-accent", "--k2b-detail-panel-accent"]
        .map((name) => [name, computed.getPropertyValue(name).trim()])
        .filter(([, value]) => value),
    );
    // The sheet belongs to the chip row: when the workspace widens into the sidebar column, All disappears and the sheet closes.
    const leave = new AbortController();
    const abortLeave = () => leave.abort();
    const watch = new ResizeObserver(() => {
      if (button.getClientRects().length === 0) leave.abort();
    });
    watch.observe(button);
    /** A chosen link closes the sheet once its own handlers ran, an enhanced navigation's included. */
    const choose = (event: MouseEvent, close: () => void) => {
      const target = event.target as Element | null;
      if (!target?.closest?.("a[href]")) return;
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      // A tree branch's disclosure inside its link only expands the branch.
      if (target.closest("[data-k2b-nav-tree-toggle]")) return;
      // A task, not a microtask: the document's delegated handlers run later in this dispatch.
      setTimeout(close);
    };
    type Frame = (body: JSX.Element, context: Parameters<DialogRender<void>>[1]) => JSX.Element;
    const view =
      (frame: Frame): DialogRender<void> =>
      (close, context) => {
        let dispose: (() => void) | undefined;
        const node = createRoot((disposeRoot) => {
          dispose = disposeRoot;
          return frame(
            // The sheet keeps its own failure: the application's boundary around the sidebar stays untouched.
            <RenderErrorBoundary
              onClose={() => void context.requestDismiss()}
              content={() => {
                const resolved = children(
                  () =>
                    flatten(props.hidden ? undefined : props.children)
                      .filter(sidebarChildSlot)
                      .find((slot) => slot.kind === SIDEBAR_DESKTOP)?.children,
                );
                // Pre-resolved children belong to the row; inserting them here would move its nodes into the sheet.
                if (resolved.toArray().some((node) => node instanceof Node && aside?.contains(node))) {
                  console.error(
                    "AppWorkspace.Sidebar: write the sidebar children as JSX inside AppWorkspace.Sidebar so they can render a second time in the All sheet; pre-resolved children cannot be reused.",
                  );
                  return null;
                }
                return (
                  <nav
                    class="k2b-app-workspace__sidebar-sheet"
                    aria-label={props.label}
                    style={accent}
                    on:click={(event) => choose(event, () => close())}
                  >
                    {resolved()}
                  </nav>
                );
              }}
            />,
            context,
          );
        }, owner);
        onCleanup(() => dispose?.());
        return node;
      };
    // No history entry: an application may replace the URL from inside the sidebar, such as a search, and an entry of
    // the sheet would then outlive it. So Back leaves the page here, unlike other phone sheets.
    const frame = { ariaLabel: props.label, signal: leave.signal };
    // An All sheet asked for before the sheet's code arrived opens only while its row still shows All. All has the
    // focus as it opens, also where a tap does not focus a button, so a sheet that waited for its code reads its
    // palette from All rather than from whatever took the focus meanwhile; the focus returns there after it.
    const stillShown = () => {
      if (!button.isConnected || button.getClientRects().length === 0) leave.abort();
      else button.focus({ preventScroll: true });
    };
    unmounted.signal.addEventListener("abort", abortLeave, { once: true });
    let loaded = false;
    void withBottomSheet(({ default: BottomSheet, bottomSheetAdaptiveOptions }) => {
      loaded = true;
      stillShown();
      return dialogCore.open<void>(
        view((body, context) => (
          <BottomSheet onDismiss={context.requestDismiss}>
            <BottomSheet.Header title={props.label} close={() => void context.requestDismiss()} />
            <BottomSheet.Body>{body}</BottomSheet.Body>
          </BottomSheet>
        )),
        { ...bottomSheetAdaptiveOptions, ...frame },
      );
    })
      .catch((error: unknown) => {
        if (loaded) throw error;
        globalThis.reportError(error);
        // The sheet's code did not load: the same sidebar opens in the dialog every prompt uses, and the next All tries
        // the sheet again.
        stillShown();
        return dialogCore.open<void>(
          view((body, context) => (
            <div class="k2b-dialog__panel">
              <DialogHeader title={props.label} close={() => void context.requestDismiss()} />
              <div class="k2b-dialog__body">{body}</div>
            </div>
          )),
          { panelClassName: panelClass(), contentClassName: contentClass(), ...frame },
        );
      })
      .finally(() => {
        unmounted.signal.removeEventListener("abort", abortLeave);
        watch.disconnect();
        setSheetOpen(false);
        if (button.isConnected && !aside?.contains(document.activeElement)) {
          if (button.getClientRects().length) button.focus({ preventScroll: true });
          else {
            const current = aside?.querySelector<HTMLElement>("[aria-current], .k2b-app-workspace__sidebar-item.is-active");
            const link = current?.matches("a[href]") ? current : current?.querySelector<HTMLElement>("a[href]");
            (link ?? aside?.querySelector<HTMLElement>("a[href]"))?.focus({ preventScroll: true });
          }
        }
      });
  };
  return (
    <>
      <Dynamic
        component={stacked() ? "nav" : "aside"}
        ref={aside}
        id={domId()}
        class={`k2b-app-workspace__sidebar ${props.class ?? ""}`}
        aria-label={props.label}
        hidden={props.hidden || undefined}
        data-mobile={stacked() ? "stacked" : undefined}
        data-workspace-resizable={resizable() ? "true" : "false"}
        data-workspace-collapsible={props.collapsible ? "true" : "false"}
        data-workspace-hideable={props.onHiddenChange ? "true" : undefined}
      >
        <Show when={!props.hidden}>
          <div
            ref={row}
            class="k2b-app-workspace__sidebar-desktop"
            data-scroll-fade-mode={stacked() ? "both" : undefined}
            data-scroll-fade-axis={stacked() ? "horizontal" : undefined}
          >
            {desktop()?.children}
          </div>
          <Show when={stacked()}>
            <button
              ref={all}
              type="button"
              class="k2b-app-workspace__sidebar-all"
              aria-haspopup="dialog"
              aria-expanded={sheetOpen()}
              aria-label={props.label ? workspaceMessages().sidebarAllLabel({ label: props.label }) : undefined}
              onClick={(event) => openAll(event.currentTarget)}
            >
              <span>{workspaceMessages().sidebarAll}</span>
              <i class="ti ti-chevron-down" aria-hidden="true" />
            </button>
            {/* After All, which takes its room in the row first. */}
            <script innerHTML={CHIP_ROW_SCRIPT} />
          </Show>
        </Show>
      </Dynamic>
      <Show when={resizable() && !props.hidden}>
        <ResizeHandle
          kind="sidebar"
          edge="end"
          controls={domId()}
          defaultSize={defaultSize()}
          minSize={minSize()}
          maxSize={maxSize()}
          shadow={props.resizeShadow !== false}
        />
      </Show>
    </>
  );
}

/**
 * A chip row that overflows shows the current object, centered when it is
 * not in view from the row's start, and fades its cut edges. Self-contained, because the inline script after server markup
 * embeds its source and runs it before the first paint; at 64 rem the column
 * does not overflow sideways and nothing changes.
 */
function settleChipRow(row: Element | null, edges: (element: HTMLElement) => string | undefined) {
  if (!(row instanceof HTMLElement) || row.scrollWidth - row.clientWidth <= 1) return;
  const current = row.querySelector(".k2b-app-workspace__sidebar-item.is-active, [aria-current]");
  const chip = current && (current.closest(".k2b-app-workspace__sidebar-item") || current);
  if (chip) {
    // From the row's start, whatever scrolled it before (a body's own restore
    // runs first on the client, last on the server), so both paths agree.
    row.scrollLeft = 0;
    const bounds = row.getBoundingClientRect();
    const item = chip.getBoundingClientRect();
    if (item.left < bounds.left || item.right > bounds.right) row.scrollLeft += item.left - bounds.left - (bounds.width - item.width) / 2;
  }
  const fade = edges(row);
  if (fade) row.setAttribute("data-scroll-fade", fade);
}
const CHIP_ROW_SCRIPT = `(${settleChipRow})(document.currentScript&&document.currentScript.parentElement.querySelector(":scope>.k2b-app-workspace__sidebar-desktop"),${scrollFadeEdges})`;

const AppWorkspaceSidebarDesktop = (props: { children: JSX.Element }): JSX.Element =>
  ({ kind: SIDEBAR_DESKTOP, children: props.children }) as unknown as JSX.Element;
// The inline script restores server markup while parsing; onMount restores a
// client-rendered sidebar when an island replaces it. Both paths keep the
// current item in view and set the fade before paint, repeating the restore
// in the first frame when the whole document has its final layout. Only
// pagehide stores the offset: restores before final layout can be clamped,
// and remembering those programmatic scrolls would shrink the stored offset.
// Memory is per scroll-preserve key (or page path) and sidebar position and
// ends with the tab.
const SIDEBAR_SCROLL_MEMORY_SCRIPT = `(${rememberSidebarScroll})(document.currentScript&&document.currentScript.previousElementSibling,${scrollFadeEdges})`;

const AppWorkspaceSidebarBody = (props: AppWorkspaceSidebarBodyProps) => {
  let body!: HTMLDivElement;
  onMount(() => onCleanup(rememberSidebarScroll(body, scrollFadeEdges)));
  createScrollFade(
    () => body,
    () => props.scrollFade !== false,
  );
  return (
    <>
      <div
        ref={body}
        class={`k2b-app-workspace__sidebar-body ${props.class ?? ""}`}
        data-scroll-fade-mode={props.scrollFade !== false ? "both" : undefined}
        {...scrollAttrs(props.scrollPreserveKey)}
        {...modeAttrs(props.sidebarMode)}
      >
        {props.children}
      </div>
      <script innerHTML={SIDEBAR_SCROLL_MEMORY_SCRIPT} />
    </>
  );
};
const AppWorkspaceSidebarFooter = (props: AppWorkspaceSidebarContentProps) => (
  <footer class={`k2b-app-workspace__sidebar-footer ${props.class ?? ""}`} {...modeAttrs(props.sidebarMode)}>
    {props.children}
  </footer>
);
const AppWorkspaceSidebarSection = (props: AppWorkspaceSidebarSectionProps) => {
  const [expanded, setExpanded] = createSignal(props.defaultOpen ?? true);
  const open = () => !props.collapsible || (props.open ?? expanded());
  const id = `sidebar-section-${createUniqueId()}`;
  const toggle = () => {
    const next = !open();
    setExpanded(next);
    props.onOpenChange?.(next);
  };
  const title = () => (
    <>
      <Show when={props.icon}>
        <span aria-hidden="true">
          <i class={iconClass(props.icon)} />
        </span>
      </Show>
      {props.title}
      <Show when={props.count !== undefined}>
        <span class="k2b-app-workspace__sidebar-section-count">{props.count}</span>
      </Show>
    </>
  );
  return (
    <section
      class={`k2b-app-workspace__sidebar-section ${props.class ?? ""}`}
      data-collapsible={props.collapsible ? "true" : undefined}
      {...modeAttrs(props.sidebarMode)}
    >
      <Show when={props.title || props.actions}>
        <header class="k2b-app-workspace__sidebar-section-header">
          <Show
            when={props.collapsible}
            fallback={
              <Show when={props.title}>
                <h2>{title()}</h2>
              </Show>
            }
          >
            <button
              type="button"
              class="k2b-app-workspace__sidebar-section-toggle"
              aria-expanded={open()}
              aria-controls={id}
              onClick={toggle}
            >
              {title()}
            </button>
          </Show>
          <Show when={props.actions}>
            <div class="k2b-app-workspace__sidebar-section-actions">{props.actions}</div>
          </Show>
          {/* The chevron closes every header in one column at the right edge, after any actions, so sections with
              and without actions or counts line up. The heading button stays the control for keyboard and readers. */}
          <Show when={props.collapsible}>
            <span class="k2b-app-workspace__sidebar-section-chevron" aria-hidden="true" onClick={toggle}>
              <i class={open() ? "ti ti-chevron-down" : "ti ti-chevron-right"} />
            </span>
          </Show>
        </header>
      </Show>
      <div id={id} hidden={!open()} class="k2b-app-workspace__sidebar-section-content">
        {props.children}
      </div>
    </section>
  );
};

const AppWorkspaceSidebarItemIcon = (props: AppWorkspaceSidebarItemIconProps): JSX.Element =>
  mergeProps({ kind: SIDEBAR_ITEM_ICON }, props) as unknown as JSX.Element;
const AppWorkspaceSidebarItemLabel = (props: AppWorkspaceSidebarItemLabelProps): JSX.Element =>
  mergeProps({ kind: SIDEBAR_ITEM_LABEL }, props) as unknown as JSX.Element;
const AppWorkspaceSidebarItemMeta = (props: AppWorkspaceSidebarItemMetaProps): JSX.Element =>
  mergeProps({ kind: SIDEBAR_ITEM_META }, props) as unknown as JSX.Element;
const AppWorkspaceSidebarItemAction = (props: AppWorkspaceSidebarItemActionProps): JSX.Element =>
  mergeProps({ kind: SIDEBAR_ITEM_ACTION }, props) as unknown as JSX.Element;
const AppWorkspaceSidebarSectionAction = (props: AppWorkspaceSidebarSectionActionProps): JSX.Element => (
  <span class="k2b-app-workspace__sidebar-section-action" data-visibility={props.visibility === "always" ? "always" : undefined}>
    {props.children}
  </span>
);
const AppWorkspaceSidebarItemActions = (props: AppWorkspaceSidebarItemActionsProps): JSX.Element => (
  <div class="k2b-app-workspace__sidebar-item-actions" data-visibility={props.visibility === "hover" ? "hover" : undefined}>
    {props.children}
  </div>
);

type AppWorkspaceSidebarRowProps = {
  children: JSX.Element;
  actions?: JSX.Element;
  hasActions: boolean;
  href?: string;
  navigation?: "enhanced" | "document";
  replace?: boolean;
  scroll?: NavigationScrollMode;
  onNavigate?: (event: LinkNavigateEvent) => void | Promise<void>;
  onClick?: (event: MouseEvent) => void;
  expanded?: boolean;
  pressed?: boolean;
  active?: boolean | "ancestor";
  activeClass?: string;
  disabled?: boolean;
  tone?: AppWorkspaceSidebarItemTone;
  title?: string;
  /** The plain label, which names the row in the collapsed rail when it has no `title`. */
  hint?: string;
  /** The element that holds keyboard focus for this row, when that is not the row itself. */
  focusTarget?: () => HTMLElement | undefined;
  viewTransitionName?: string;
  class?: string;
  depth?: number;
  tabIndex?: number;
  data?: Record<string, string | number | boolean | null | undefined>;
};

/**
 * Hover actions overlay a row's end, so the label and count under them fade
 * out while they show. The row measures how far the overlay reaches into its
 * count (`--k2b-sidebar-item-cover`) and how much of that the count and gap
 * after the label already take (`--k2b-sidebar-item-label-trail`), so the
 * label keeps all the width the overlay leaves it. The stylesheet applies
 * both only while the overlay shows, and assumes its usual size until then.
 */
function measureSidebarRowCover(row: HTMLElement) {
  // A hidden count, such as an empty status, or hidden actions have no box to measure from.
  const laidOut = (element: Element | null | undefined): element is Element => Boolean(element?.getClientRects().length);
  const main = row.querySelector(":scope > .k2b-app-workspace__sidebar-item-main");
  const label = main?.querySelector(":scope > :is(.k2b-app-workspace__sidebar-item-copy, .k2b-app-workspace__sidebar-item-label)");
  const overlays = Array.from(
    row.querySelectorAll(
      ':scope > .k2b-app-workspace__sidebar-item-actions[data-visibility="hover"]:last-child, :scope > .k2b-app-workspace__sidebar-item-action[data-visibility="hover"]',
    ),
  ).filter((element) => laidOut(element) && getComputedStyle(element).position === "absolute");
  if (!main || !laidOut(label) || !overlays.length) {
    return () => {
      row.style.removeProperty("--k2b-sidebar-item-cover");
      row.style.removeProperty("--k2b-sidebar-item-label-trail");
    };
  }
  // Lengths along the inline axis, measured toward the row's end.
  const rtl = getComputedStyle(row).direction === "rtl";
  const end = (element: Element) => {
    const box = element.getBoundingClientRect();
    return rtl ? -box.left : box.right;
  };
  const start = Math.min(
    ...overlays.map((element) => {
      const box = element.getBoundingClientRect();
      return rtl ? -box.right : box.left;
    }),
  );
  const meta = main.querySelector(":scope > .k2b-app-workspace__sidebar-item-meta");
  const content = end(laidOut(meta) ? meta : label);
  const cover = Math.max(0, content - start);
  const trail = Math.max(0, content - end(label));
  return () => {
    row.style.setProperty("--k2b-sidebar-item-cover", `${cover}px`);
    row.style.setProperty("--k2b-sidebar-item-label-trail", `${trail}px`);
  };
}

const sidebarCoverObservers = new WeakMap<Document, ResizeObserver>();

function observeSidebarRowCover(row: HTMLElement): void {
  if (isServer || typeof ResizeObserver === "undefined") return;
  let observer = sidebarCoverObservers.get(row.ownerDocument);
  if (!observer) {
    // Read every affected row before writing any masks. A separate observer per row
    // forces layout between rows whenever the sidebar mounts or changes width.
    observer = new ResizeObserver((entries) => {
      const rows = new Set<HTMLElement>();
      for (const { target } of entries) {
        const owner = target.closest<HTMLElement>(".k2b-app-workspace__sidebar-item");
        if (owner) rows.add(owner);
      }
      const writes = Array.from(rows, measureSidebarRowCover);
      for (const write of writes) write();
    });
    sidebarCoverObservers.set(row.ownerDocument, observer);
  }
  const resized = observer;
  let watched: Element[] = [];
  const stop = () => {
    replaced.disconnect();
    for (const element of watched) resized.unobserve(element);
  };
  // The label, the count, and the actions can be replaced while the row stays.
  const replaced = new MutationObserver(() => observe());
  const observe = () => {
    stop();
    replaced.observe(row, { childList: true });
    const main = row.querySelector(":scope > .k2b-app-workspace__sidebar-item-main");
    if (main) replaced.observe(main, { childList: true });
    watched = [
      row,
      ...row.querySelectorAll(
        ":scope > .k2b-app-workspace__sidebar-item-main > :is(.k2b-app-workspace__sidebar-item-copy, .k2b-app-workspace__sidebar-item-label, .k2b-app-workspace__sidebar-item-meta), :scope > :is(.k2b-app-workspace__sidebar-item-actions, .k2b-app-workspace__sidebar-item-action)",
      ),
    ];
    for (const element of watched) resized.observe(element);
  };
  observe();
  onCleanup(stop);
}

/** Shared visual and semantic row frame for flat sidebar items and tree items. */
function AppWorkspaceSidebarRow(props: AppWorkspaceSidebarRowProps): JSX.Element {
  const [link, setLink] = createSignal<HTMLElement>();
  const [hinted, setHinted] = createSignal(false);
  const className = () =>
    `k2b-app-workspace__sidebar-item ${props.hasActions ? "has-action" : ""} ${props.active ? (props.activeClass ?? "is-active") : ""} ${props.class ?? ""}`;
  const data = () =>
    Object.fromEntries(
      Object.entries(props.data ?? {})
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([key, value]) => [`data-${key}`, String(value)]),
    );
  const common = () => ({
    class: className(),
    title: hinted() ? undefined : props.title,
    "data-tone": props.tone,
    style: {
      "view-transition-name": props.viewTransitionName,
      "--k2b-sidebar-item-depth": props.depth === undefined ? undefined : String(Math.max(0, props.depth)),
    },
    ...data(),
  });
  const current = (): "page" | "true" | undefined => (props.active === "ancestor" ? "true" : props.active ? "page" : undefined);

  const Control = (control: { grouped: boolean }) => {
    const attrs = () => ({
      ...(control.grouped ? { class: "k2b-app-workspace__sidebar-item-main" } : common()),
      ref: setLink,
    });
    return (
      <Show
        when={Boolean(props.href && !props.disabled)}
        fallback={
          <button
            type="button"
            {...attrs()}
            tabIndex={props.tabIndex}
            disabled={props.disabled}
            aria-expanded={props.expanded}
            aria-pressed={props.pressed}
            onClick={props.onClick}
          >
            {props.children}
          </button>
        }
      >
        <Show
          when={props.navigation === "enhanced" && Boolean(props.onNavigate)}
          fallback={
            <a href={props.href} {...attrs()} tabIndex={props.tabIndex} aria-current={current()} onClick={props.onClick}>
              {props.children}
            </a>
          }
        >
          <Link
            href={props.href!}
            {...attrs()}
            tabIndex={props.tabIndex}
            aria-current={current()}
            replace={props.replace}
            scroll={props.scroll}
            onNavigate={props.onNavigate}
            onClick={props.onClick}
          >
            {props.children}
          </Link>
        </Show>
      </Show>
    );
  };
  return (
    <>
      <Show when={props.hasActions} fallback={<Control grouped={false} />}>
        <div {...common()} ref={(row) => onMount(() => observeSidebarRowCover(row))} data-disabled={props.disabled ? "true" : undefined}>
          <Control grouped />
          {props.actions}
        </div>
      </Show>
      {/* The hint follows the row's link or button, also when actions or `disabled` replace it, and leaves the
          row's own actions their own hints. */}
      <Show when={link()} keyed>
        {(element) => (
          <SidebarRailHint
            target={() => element}
            label={props.title ?? props.hint}
            focusTarget={props.focusTarget ?? (() => element)}
            labelSelector=".k2b-app-workspace__sidebar-item-label-text"
            titled={props.title !== undefined}
            onArm={() => setHinted(true)}
          />
        )}
      </Show>
    </>
  );
}

function AppWorkspaceSidebarItem(props: AppWorkspaceSidebarItemProps): JSX.Element {
  const workspaceMessages = useWorkspaceMessages();
  const resolved = children(() => props.children);
  const resolvedActions = children(() => props.actions);
  const values = createMemo(() => flatten(resolved()));
  const slots = createMemo(() => values().filter(sidebarItemSlot));
  const iconSlot = createMemo(
    () =>
      slots().find((slot) => slot.kind === SIDEBAR_ITEM_ICON) as
        | (AppWorkspaceSidebarItemIconProps & { kind: typeof SIDEBAR_ITEM_ICON })
        | undefined,
  );
  const labelSlot = createMemo(
    () =>
      slots().find((slot) => slot.kind === SIDEBAR_ITEM_LABEL) as
        | (AppWorkspaceSidebarItemLabelProps & { kind: typeof SIDEBAR_ITEM_LABEL })
        | undefined,
  );
  const metaSlot = createMemo(
    () =>
      slots().find((slot) => slot.kind === SIDEBAR_ITEM_META) as
        | (AppWorkspaceSidebarItemMetaProps & { kind: typeof SIDEBAR_ITEM_META })
        | undefined,
  );
  const actionSlot = createMemo(
    () =>
      slots().find((slot) => slot.kind === SIDEBAR_ITEM_ACTION) as
        | (AppWorkspaceSidebarItemActionProps & { kind: typeof SIDEBAR_ITEM_ACTION })
        | undefined,
  );
  const legacy = createMemo(() => values().filter((value) => !sidebarItemSlot(value)));
  const label = () => labelSlot()?.children ?? (legacy().length === 1 ? legacy()[0] : legacy());
  const oneLine = () => !(labelSlot()?.marquee ?? (props.variant ?? "row") === "row");
  const icon = () => iconSlot()?.icon ?? props.icon;
  const iconContent = () => iconSlot()?.children;
  // Resolved first, so metadata that renders nothing leaves no empty slot. An
  // empty status still renders its element; the stylesheet hides that slot.
  const meta = children(() => metaSlot()?.children ?? props.meta);
  const hasMeta = () => meta.toArray().some(Boolean);
  const metaId = createUniqueId();
  const metaVisibility = () => metaSlot()?.visibility ?? props.metaVisibility;
  const customActions = () => resolvedActions();
  const hasCustomActions = () => Boolean(customActions());
  const hasAction = () => Boolean(actionSlot() || props.actionIcon || hasCustomActions() || props.preview);
  const mainContent = (
    <>
      <Show when={iconContent() || icon()}>
        <span
          class={
            // An object row's own glyph sits in a soft chip of the app colour; custom content such as an avatar keeps
            // its own look.
            props.variant === "object" && !iconContent()
              ? "k2b-app-workspace__sidebar-item-icon k2b-icon-tile"
              : "k2b-app-workspace__sidebar-item-icon"
          }
          aria-hidden="true"
        >
          {iconContent() ?? <i class={iconClass(icon())} />}
        </span>
      </Show>
      {/* Plain labels reserve the selected text weight so selection keeps their line count. */}
      <span class="k2b-app-workspace__sidebar-item-copy">
        <Show when={props.context || props.contextMeta}>
          <span class="k2b-app-workspace__sidebar-item-context">
            <span class="k2b-app-workspace__sidebar-item-context-label k2b-truncate-fade">{props.context}</span>
            <Show when={props.contextMeta}>
              <span class="k2b-app-workspace__sidebar-item-context-meta">{props.contextMeta}</span>
            </Show>
          </span>
        </Show>
        <span
          class="k2b-app-workspace__sidebar-item-label"
          data-lines={oneLine() ? "1" : undefined}
          data-label={!oneLine() && typeof label() === "string" ? label() : undefined}
        >
          <span class="k2b-app-workspace__sidebar-item-label-text k2b-truncate-fade-lines">{label() as JSX.Element}</span>
        </span>
        <Show when={props.description}>
          <span class="k2b-app-workspace__sidebar-item-description k2b-truncate-fade">{props.description}</span>
        </Show>
        <Show when={props.note}>
          <span class="k2b-app-workspace__sidebar-item-note k2b-truncate-fade" data-tone={props.noteTone ?? "neutral"}>
            {props.note}
          </span>
        </Show>
      </span>
      <Show when={hasMeta()}>
        <span
          class="k2b-app-workspace__sidebar-item-meta"
          id={props.preview?.trigger === "row" ? metaId : undefined}
          data-visibility={metaVisibility() === "hover" ? "hover" : undefined}
        >
          {meta()}
        </span>
      </Show>
    </>
  );
  const singleAction = () => {
    const label = () => actionSlot()?.label ?? props.actionLabel ?? workspaceMessages().rowAction;
    const select = (event: MouseEvent) => {
      event.stopPropagation();
      if (actionSlot()?.disabled) {
        event.preventDefault();
        return;
      }
      if (!actionSlot()?.href) event.preventDefault();
      actionSlot()?.onSelect?.(event);
      props.onActionClick?.(event);
    };
    const content = () => actionSlot()?.children ?? <i class={iconClass(actionSlot()?.icon ?? props.actionIcon, "ti-dots")} />;
    return (
      <Show when={Boolean(actionSlot() || props.actionIcon)}>
        <Show
          when={actionSlot()?.href && !actionSlot()?.disabled}
          fallback={
            <button
              type="button"
              class="k2b-app-workspace__sidebar-item-action"
              disabled={actionSlot()?.disabled}
              data-visibility={actionSlot()?.visibility === "hover" ? "hover" : undefined}
              aria-label={label()}
              onClick={select}
            >
              {content()}
            </button>
          }
        >
          <a
            href={actionSlot()?.href}
            class="k2b-app-workspace__sidebar-item-action"
            data-visibility={actionSlot()?.visibility === "hover" ? "hover" : undefined}
            aria-label={label()}
            onClick={select}
          >
            {content()}
          </a>
        </Show>
      </Show>
    );
  };
  const actions = () => (
    <>
      {customActions()}
      {singleAction()}
      <Show when={props.preview}>
        {(preview) => (
          <SidebarItemPreview
            label={preview().label}
            trigger={preview().trigger}
            align={preview().align}
            viewportSize={preview().viewportSize}
            describedBy={hasMeta() ? metaId : undefined}
            onOpenChange={preview().onOpenChange}
          >
            {preview().content}
          </SidebarItemPreview>
        )}
      </Show>
    </>
  );
  return (
    <AppWorkspaceSidebarRow
      hasActions={hasAction()}
      href={props.href}
      navigation={props.navigation}
      replace={props.replace}
      scroll={props.scroll}
      onNavigate={props.onNavigate}
      onClick={props.onClick}
      expanded={props.href ? undefined : props.expanded}
      pressed={props.href ? undefined : props.pressed}
      active={props.active}
      activeClass={props.activeClass}
      disabled={props.disabled}
      tone={props.tone}
      title={props.title}
      hint={typeof label() === "string" ? (label() as string) : undefined}
      viewTransitionName={props.viewTransitionName}
      class={props.class}
      depth={props.depth}
      actions={actions()}
      data={{
        ...props.data,
        ...modeData(props.sidebarMode),
        variant: props.variant ?? "row",
        "has-actions": hasCustomActions() ? "true" : undefined,
        "action-visibility": actionSlot()?.visibility === "hover" ? "hover" : undefined,
      }}
    >
      {mainContent}
    </AppWorkspaceSidebarRow>
  );
}

const navTreeItems = (value: unknown): NavTreeItemSlot[] => flatten(value).filter(navTreeItemSlot);

const AppWorkspaceNavTreeItem = (props: AppWorkspaceNavTreeItemProps): JSX.Element =>
  ({ kind: NAV_TREE_ITEM, ...props }) as unknown as JSX.Element;

type NavTreeDragEvent = DragEvent & { currentTarget: HTMLDivElement; target: Element };
const NAV_TREE_DRAG_TYPE = "application/x-k2b-nav-tree-item";

const callDragHandler = (handler: JSX.EventHandlerUnion<HTMLDivElement, DragEvent> | undefined, event: NavTreeDragEvent) => {
  if (typeof handler === "function") handler(event);
  else handler?.[0](handler[1], event);
};

/**
 * The move that puts the sibling at `from` into the gap before `slot`
 * (`siblings.length` is the gap after the last one), or `null` when its place
 * would not change or it would pass an item that is not movable.
 */
const navTreeMove = (
  siblings: readonly NavTreeItemSlot[],
  from: number,
  slot: number,
  parentId: string | null,
): AppWorkspaceNavTreeMove | null => {
  if (from < 0 || slot < 0 || slot > siblings.length || slot === from || slot === from + 1) return null;
  const passed = slot < from ? siblings.slice(slot, from) : siblings.slice(from + 1, slot);
  if (passed.some((sibling) => !sibling.movable)) return null;
  return { id: siblings[from]!.id, parentId, beforeId: siblings[slot]?.id ?? null, afterId: siblings[slot - 1]?.id ?? null };
};

const AppWorkspaceNavTree = ((props: AppWorkspaceNavTreeProps) => {
  let root: HTMLDivElement | undefined;
  const resolved = children(() => props.children);
  const roots = createMemo(() => navTreeItems(resolved()));
  const [uncontrolledExpandedIds, setUncontrolledExpandedIds] = createSignal<string[]>([...new Set(props.defaultExpandedIds ?? [])]);
  const [focusedId, setFocusedId] = createSignal<string | null>(props.selectedId ?? null);
  const expandedIds = createMemo(() => new Set(props.expandedIds ?? uncontrolledExpandedIds()));
  const isExpanded = (id: string) => expandedIds().has(id);

  const setExpanded = (id: string, expanded: boolean) => {
    const next = new Set(expandedIds());
    if (expanded) next.add(id);
    else next.delete(id);
    const value = [...next];
    if (props.expandedIds === undefined) setUncontrolledExpandedIds(value);
    props.onExpandedIdsChange?.(value);
  };

  const visibleIds = createMemo(() => {
    const result: string[] = [];
    const visit = (items: readonly NavTreeItemSlot[]) => {
      for (const item of items) {
        if (item.disabled) continue;
        result.push(item.id);
        const nested = navTreeItems(item.children);
        if (nested.length > 0 && isExpanded(item.id)) visit(nested);
      }
    };
    visit(roots());
    return result;
  });

  const tabStopId = () => {
    const visible = visibleIds();
    const focused = focusedId();
    if (focused && visible.includes(focused)) return focused;
    if (props.selectedId && visible.includes(props.selectedId)) return props.selectedId;
    return visible[0] ?? null;
  };

  const treeItemElements = () =>
    Array.from(root?.querySelectorAll<HTMLElement>("[data-k2b-nav-tree-id]") ?? []).filter(
      (element) => element.getAttribute("aria-disabled") !== "true",
    );
  const focusItem = (id: string | null) => {
    if (!id) return;
    const element = treeItemElements().find((candidate) => candidate.dataset.k2bNavTreeId === id);
    element?.focus({ preventScroll: true });
  };

  // Reordering: the dragged item and the gap the pointer marks. The application renders the new
  // order; the item moved by keyboard takes focus back when its row mounts or changes place.
  const [dragged, setDragged] = createSignal<{ id: string; parentId: string | null } | null>(null);
  const [dropTarget, setDropTarget] = createSignal<{ id: string; side: "before" | "after" } | null>(null);
  let claimedDragOver: DragEvent | null = null;
  let refocusId: string | null = null;
  const endDrag = () => {
    setDragged(null);
    setDropTarget(null);
  };
  const requestMove = (move: AppWorkspaceNavTreeMove | null, keepFocus: boolean) => {
    if (!move || !props.onMove) return;
    refocusId = keepFocus ? move.id : null;
    props.onMove(move);
  };

  // Items arrive through an accessor so a changed nested list reconciles rows by identity instead of rebuilding the list.
  const renderItems = (siblings: () => NavTreeItemSlot[], depth: number, parentId?: string): JSX.Element => (
    <For each={siblings()}>
      {(item, place) => {
        const nested = createMemo(() => navTreeItems(item.children));
        const hasChildren = () => item.hasChildren ?? nested().length > 0;
        const selected = () => props.selectedId === item.id;
        const siblingIndex = (id: string) => siblings().findIndex((sibling) => sibling.id === id);
        const movable = () => Boolean(props.onMove && item.movable && !item.disabled);
        // A folder that nobody selects: its row only expands and collapses it.
        const disclosureOnly = () => hasChildren() && !item.href && !item.onSelect && !props.onSelectedIdChange;
        let treeItem: HTMLDivElement | undefined;
        const ownRow = () => treeItem?.firstElementChild as HTMLElement | null | undefined;

        // A new row for the moved item, or the same row at its new place: moving a focused row drops its focus.
        createEffect(() => {
          place();
          if (refocusId !== item.id) return;
          queueMicrotask(() => {
            if (refocusId !== item.id || !treeItem?.isConnected) return;
            const active = treeItem.ownerDocument.activeElement;
            if (!active || active === treeItem.ownerDocument.body) treeItem.focus({ preventScroll: true });
          });
        });

        const activate = (event: MouseEvent) => {
          if (item.disabled) return;
          treeItem?.focus({ preventScroll: true });
          setFocusedId(item.id);
          if (disclosureOnly()) {
            setExpanded(item.id, !isExpanded(item.id));
            return;
          }
          props.onSelectedIdChange?.(item.id);
          item.onSelect?.(event);
        };
        const toggle = (event: MouseEvent) => {
          event.preventDefault();
          event.stopPropagation();
          if (!item.disabled && hasChildren()) setExpanded(item.id, !isExpanded(item.id));
        };
        const onRowClick = (event: MouseEvent) => {
          if ((event.target as Element | null)?.closest("[data-k2b-nav-tree-toggle]")) {
            toggle(event);
            return;
          }
          activate(event);
        };
        const rowControl = () => {
          const firstChild = treeItem?.firstElementChild as HTMLElement | null | undefined;
          if (!firstChild?.classList.contains("has-action")) return firstChild;
          return firstChild.firstElementChild as HTMLElement | null;
        };
        const onKeyDown = (event: KeyboardEvent) => {
          if (event.target !== event.currentTarget) return;
          if (
            event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey &&
            (event.key === "ArrowUp" || event.key === "ArrowDown")
          ) {
            if (!movable()) return;
            event.preventDefault();
            const from = siblingIndex(item.id);
            requestMove(navTreeMove(siblings(), from, event.key === "ArrowUp" ? from - 1 : from + 2, parentId ?? null), true);
            return;
          }
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          const items = treeItemElements();
          const index = items.indexOf(event.currentTarget as HTMLElement);
          if (event.key === "ArrowDown" && index >= 0) {
            event.preventDefault();
            items[Math.min(items.length - 1, index + 1)]?.focus({ preventScroll: true });
            return;
          }
          if (event.key === "ArrowUp" && index >= 0) {
            event.preventDefault();
            items[Math.max(0, index - 1)]?.focus({ preventScroll: true });
            return;
          }
          if (event.key === "Home") {
            event.preventDefault();
            items[0]?.focus({ preventScroll: true });
            return;
          }
          if (event.key === "End") {
            event.preventDefault();
            items.at(-1)?.focus({ preventScroll: true });
            return;
          }
          if (event.key === "ArrowRight" && hasChildren()) {
            event.preventDefault();
            if (!isExpanded(item.id)) setExpanded(item.id, true);
            else queueMicrotask(() => focusItem(nested()[0]?.id ?? null));
            return;
          }
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            if (hasChildren() && isExpanded(item.id)) setExpanded(item.id, false);
            else focusItem(parentId ?? null);
            return;
          }
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            rowControl()?.click();
          }
        };
        const usesIconDisclosure = () => hasChildren() && Boolean(item.icon && item.expandedIcon);
        const rowIcon = () => (usesIconDisclosure() && isExpanded(item.id) ? item.expandedIcon : item.icon);
        const rowContent = (
          <>
            <Show when={rowIcon()}>
              <span
                class="k2b-app-workspace__sidebar-item-icon"
                data-k2b-nav-tree-toggle={usesIconDisclosure() ? "" : undefined}
                {...iconAccessibility(item.iconLabel)}
              >
                <i class={iconClass(rowIcon())} />
              </span>
            </Show>
            <Show
              when={item.description !== undefined}
              fallback={
                <span class="k2b-app-workspace__sidebar-item-label" data-label={typeof item.label === "string" ? item.label : undefined}>
                  <span class="k2b-app-workspace__sidebar-item-label-text k2b-truncate-fade-lines">{item.label}</span>
                </span>
              }
            >
              <span class="k2b-app-workspace__sidebar-item-copy">
                <span class="k2b-app-workspace__sidebar-item-label" data-label={typeof item.label === "string" ? item.label : undefined}>
                  <span class="k2b-app-workspace__sidebar-item-label-text k2b-truncate-fade-lines">{item.label}</span>
                </span>
                <span class="k2b-app-workspace__sidebar-item-description k2b-truncate-fade">{item.description}</span>
              </span>
            </Show>
            <Show when={item.meta !== undefined}>
              <span
                class={`k2b-app-workspace__sidebar-item-meta ${hasChildren() ? "" : "k2b-app-workspace__nav-tree-leaf-meta"}`}
                data-visibility={item.metaVisibility === "hover" ? "hover" : undefined}
              >
                {item.meta}
              </span>
            </Show>
            <Show when={hasChildren() && !usesIconDisclosure()}>
              <span class="k2b-app-workspace__nav-tree-toggle" data-k2b-nav-tree-toggle aria-hidden="true">
                <i class={`ti ${isExpanded(item.id) ? "ti-chevron-down" : "ti-chevron-right"}`} />
              </span>
            </Show>
          </>
        );
        const row = () => (
          <AppWorkspaceSidebarRow
            hasActions={Boolean(item.actions)}
            href={item.href}
            navigation={item.navigation}
            replace={item.replace}
            scroll={item.scroll}
            onNavigate={item.onNavigate}
            onClick={onRowClick}
            active={selected()}
            disabled={item.disabled}
            tone={item.tone}
            title={item.title}
            hint={typeof item.label === "string" ? item.label : undefined}
            focusTarget={() => treeItem}
            viewTransitionName={item.viewTransitionName}
            class={`k2b-app-workspace__nav-tree-row ${item.class ?? ""}`}
            depth={props.indented === false ? 0 : depth}
            tabIndex={-1}
            actions={item.actions}
            // The marker tells the workspace controller that choosing this row is no destination.
            data={{ "has-actions": item.actions ? "true" : undefined, "k2b-nav-tree-disclosure": disclosureOnly() ? "true" : undefined }}
          >
            {rowContent}
          </AppWorkspaceSidebarRow>
        );

        // A gap is offered only next to a sibling's own row, never over its sub-items.
        const dropMove = (event: DragEvent): { side: "before" | "after"; move: AppWorkspaceNavTreeMove } | null => {
          const drag = dragged();
          const row = ownRow();
          if (!drag || !event.dataTransfer?.types.includes(NAV_TREE_DRAG_TYPE)) return null;
          if (drag.parentId !== (parentId ?? null) || drag.id === item.id || !row?.contains(event.target as Node)) return null;
          const rect = row.getBoundingClientRect();
          const side = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
          const slot = siblingIndex(item.id) + (side === "after" ? 1 : 0);
          const move = navTreeMove(siblings(), siblingIndex(drag.id), slot, parentId ?? null);
          return move ? { side, move } : null;
        };
        const onDragStart = (event: DragEvent) => {
          const row = ownRow();
          if (!movable() || !row?.contains(event.target as Node)) return;
          event.stopPropagation();
          setDragged({ id: item.id, parentId: parentId ?? null });
          if (!event.dataTransfer) return;
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData(NAV_TREE_DRAG_TYPE, item.id);
          const rect = row.getBoundingClientRect();
          event.dataTransfer.setDragImage(row, event.clientX - rect.left, event.clientY - rect.top);
        };
        const onDragOver = (event: NavTreeDragEvent) => {
          callDragHandler(item.onDragOver, event);
          const target = dropMove(event);
          if (!target) return;
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
          claimedDragOver = event;
          setDropTarget({ id: item.id, side: target.side });
        };
        const onDrop = (event: NavTreeDragEvent) => {
          callDragHandler(item.onDrop, event);
          const target = dropMove(event);
          if (!target) return;
          event.preventDefault();
          event.stopPropagation();
          endDrag();
          requestMove(target.move, false);
        };

        return (
          <div
            ref={treeItem}
            class="k2b-app-workspace__nav-tree-node"
            role="treeitem"
            aria-level={depth + 1}
            aria-setsize={siblings().length}
            aria-posinset={place() + 1}
            aria-selected={selected()}
            aria-expanded={hasChildren() ? isExpanded(item.id) : undefined}
            aria-disabled={item.disabled ? "true" : undefined}
            tabIndex={item.disabled ? -1 : tabStopId() === item.id ? 0 : -1}
            draggable={movable() ? true : undefined}
            data-k2b-nav-tree-id={item.id}
            data-k2b-nav-tree-parent-id={parentId}
            data-k2b-nav-tree-dragging={dragged()?.id === item.id ? "" : undefined}
            data-k2b-nav-tree-drop={dropTarget()?.id === item.id ? dropTarget()!.side : undefined}
            style={{ "--k2b-nav-tree-depth": String(props.indented === false ? 0 : depth) }}
            onFocus={() => setFocusedId(item.id)}
            onKeyDown={onKeyDown}
            onDragStart={onDragStart}
            onDragEnter={item.onDragEnter}
            onDragOver={onDragOver}
            onDragLeave={item.onDragLeave}
            onDrop={onDrop}
          >
            {row()}
            <Show when={hasChildren() && isExpanded(item.id)}>
              <div class="k2b-app-workspace__nav-tree-group" role="group">
                {renderItems(nested, depth + 1, item.id)}
              </div>
            </Show>
          </div>
        );
      }}
    </For>
  );

  // Any other click or focus is the person's choice; only the moved item itself keeps its claim.
  const forgetRefocus = (event: Event) => {
    if (event.type === "pointerdown" || (event.target as HTMLElement | null)?.dataset?.k2bNavTreeId !== refocusId) refocusId = null;
  };
  // A row replaced during a drag never receives its dragend; the next pointer movement means the drag is over.
  const forgetDrag = () => {
    if (dragged()) endDrag();
  };
  onMount(() => {
    const doc = root?.ownerDocument;
    doc?.addEventListener("pointerdown", forgetRefocus, true);
    doc?.addEventListener("focusin", forgetRefocus, true);
    doc?.addEventListener("pointermove", forgetDrag, true);
    onCleanup(() => {
      doc?.removeEventListener("pointerdown", forgetRefocus, true);
      doc?.removeEventListener("focusin", forgetRefocus, true);
      doc?.removeEventListener("pointermove", forgetDrag, true);
    });
  });

  return (
    <div
      ref={root}
      class={`k2b-app-workspace__nav-tree ${props.class ?? ""}`}
      role="tree"
      aria-label={props.ariaLabel}
      onDragOver={(event) => {
        // Runs after the rows: a position no row claimed shows no gap.
        if (claimedDragOver !== event) setDropTarget(null);
      }}
      onDragLeave={(event) => {
        if (!root?.contains(event.relatedTarget as Node | null)) setDropTarget(null);
      }}
      onDragEnd={endDrag}
    >
      {renderItems(roots, 0)}
    </div>
  );
}) as AppWorkspaceNavTreeComponent;

AppWorkspaceNavTree.Item = AppWorkspaceNavTreeItem;

const AppWorkspaceSidebarIconGrid = (props: AppWorkspaceSidebarIconGridProps) => (
  <section class={`k2b-app-workspace__sidebar-icon-grid-wrap ${props.class ?? ""}`} {...modeAttrs(props.sidebarMode)}>
    <Show when={props.title}>{(title) => <h2>{title()}</h2>}</Show>
    <div class="k2b-app-workspace__sidebar-icon-grid" data-columns={props.columns ?? 2}>
      {props.children}
    </div>
  </section>
);

const AppWorkspaceSidebarIconAction = (props: AppWorkspaceSidebarIconActionProps) => {
  let target: HTMLElement | undefined;
  const content = <i class={iconClass(props.icon)} aria-hidden="true" />;
  const attrs = () => ({
    ref: (element: HTMLElement) => (target = element),
    class: `k2b-app-workspace__sidebar-icon-action ${props.active ? "is-active" : ""}`,
    "aria-label": props.label,
    "data-tone": props.tone,
    style: { "view-transition-name": props.viewTransitionName },
    ...modeAttrs(props.sidebarMode),
  });
  // The icon never shows its label, so the hint names it in every state; in the collapsed rail it sits beside the
  // icon like the rail's other entries.
  const hint = <Tooltip target={() => target} content={props.label} placement={inSidebarRail(target) ? "right" : undefined} delay={0} />;
  if (!props.href || props.disabled)
    return (
      <>
        <button type="button" {...attrs()} disabled={props.disabled} onClick={props.onClick}>
          {content}
        </button>
        {hint}
      </>
    );
  if (props.navigation !== "enhanced" || !props.onNavigate)
    return (
      <>
        <a href={props.href} {...attrs()} onClick={props.onClick}>
          {content}
        </a>
        {hint}
      </>
    );
  return (
    <>
      <Link
        href={props.href}
        {...attrs()}
        replace={props.replace}
        scroll={props.scroll}
        onNavigate={props.onNavigate}
        onClick={props.onClick}
      >
        {content}
      </Link>
      {hint}
    </>
  );
};

type AppWorkspaceComponent = ((props: AppWorkspaceProps) => JSX.Element) & {
  LayoutStateProvider: (props: AppWorkspaceLayoutStateProviderProps) => JSX.Element;
  Head: (props: AppWorkspaceHeadProps) => JSX.Element;
  SidebarToggle: (props: AppWorkspaceSidebarToggleProps) => JSX.Element;
  Content: (props: AppWorkspaceContentProps) => JSX.Element;
  Main: (props: AppWorkspaceMainProps) => JSX.Element;
  MainPane: (props: AppWorkspaceMainPaneProps) => JSX.Element;
  Detail: (props: AppWorkspaceDetailProps) => JSX.Element;
  BottomDrawer: (props: AppWorkspaceBottomDrawerProps) => JSX.Element;
  Sidebar: (props: AppWorkspaceSidebarProps) => JSX.Element;
  SidebarDesktop: (props: { children: JSX.Element }) => JSX.Element;
  SidebarSwitcher: (props: AppWorkspaceSidebarSwitcherProps) => JSX.Element;
  SidebarSection: (props: AppWorkspaceSidebarSectionProps) => JSX.Element;
  SidebarBody: (props: AppWorkspaceSidebarBodyProps) => JSX.Element;
  SidebarFooter: (props: AppWorkspaceSidebarContentProps) => JSX.Element;
  SidebarItem: (props: AppWorkspaceSidebarItemProps) => JSX.Element;
  SidebarItemIcon: (props: AppWorkspaceSidebarItemIconProps) => JSX.Element;
  SidebarItemLabel: (props: AppWorkspaceSidebarItemLabelProps) => JSX.Element;
  SidebarItemMeta: (props: AppWorkspaceSidebarItemMetaProps) => JSX.Element;
  SidebarItemAction: (props: AppWorkspaceSidebarItemActionProps) => JSX.Element;
  SidebarItemActions: (props: AppWorkspaceSidebarItemActionsProps) => JSX.Element;
  SidebarSectionAction: (props: AppWorkspaceSidebarSectionActionProps) => JSX.Element;
  SidebarItemStatus: (props: AppWorkspaceSidebarItemStatusProps) => JSX.Element;
  NavTree: AppWorkspaceNavTreeComponent;
  SidebarIconGrid: (props: AppWorkspaceSidebarIconGridProps) => JSX.Element;
  SidebarIconAction: (props: AppWorkspaceSidebarIconActionProps) => JSX.Element;
};

/**
 * The row above the work area. Where the sidebar is an overlay it holds the
 * button that opens it, unless the page puts `AppWorkspace.SidebarToggle` in
 * its own first toolbar row. On a page with a page above it, it shows the
 * host's page title with the way up (see `PageTitle`); the page's own
 * `PageTitle` takes its place. The visible title is no heading, because many
 * pages render their own `h1`. From 64 rem a sidebar that marks the current
 * page, or the item a deeper page belongs to, names it already and links the
 * way up: the title and the way up hide. Beside the closed overlay only a
 * page without a page above it drops its title; a deeper page keeps its title
 * and way up. On a page without its own `h1` the head's heading stays for
 * assistive technology where the title hides. With an
 * `AppWorkspace.Head` slot the row is always there and also carries the
 * views, the filters, the result count, and the actions; only its title
 * follows the rules above. It draws no line; CSS decides what shows and when
 * the filters wrap, so the server-rendered page already has its final
 * geometry.
 */
function AppWorkspaceHead(props: { sidebarId: () => string; nested: boolean; head?: AppWorkspaceHeadProps }): JSX.Element {
  const messages = useWorkspaceMessages();
  const filters = useFilterMessages();
  // JSX prop getters construct their elements on every read. Share each
  // resolved slot between its presence check and its rendered content.
  const resolvedViews = children(() => props.head?.views);
  const resolvedFilters = children(() => props.head?.filters);
  const resolvedActions = children(() => props.head?.actions);
  const resolvedCount = children(() => props.head?.count);
  // A nested workspace is part of a page that already shows its title.
  const trail = props.nested ? () => undefined : usePageTrail();
  // Main already publishes the active region in SSR and on each selection.
  // Scope both sides to this workspace, including transparent island hosts;
  // a nested Main must never decide whether its parent's head is visible.
  const mobilePane = () =>
    props.head?.mobilePane === undefined ? undefined : assertStableUiId(props.head.mobilePane, "AppWorkspace.Head mobilePane");
  const mobilePaneRule = (pane: string) => {
    const main = `.k2b-app-workspace__main.has-panes:not([data-workspace-levels]) > [data-workspace-mobile-active="true"]:not([data-workspace-main-region="${pane}"])`;
    const host = `.k2b-ui .k2b-app-workspace:has(> .k2b-app-workspace__head[data-workspace-head-pane="${pane}"]):has(> .k2b-app-workspace__content > ${main}, > .k2b-app-workspace__content > :is(solid-island, solid-client) > ${main})`;
    return `@media not all and (min-width:64rem){${host} > .k2b-app-workspace__head,${host} > .k2b-app-workspace__content > .k2b-app-workspace__detail-toggle,${host} > .k2b-app-workspace__content > :is(solid-island, solid-client) > .k2b-app-workspace__detail-toggle{display:none}}`;
  };
  const resetContent = () => filters().reset;
  const primaryContent = () => (
    <>
      <i class={props.head?.primary?.icon} aria-hidden="true" />
      <span class="k2b-app-workspace__head-primary-label">
        {props.head?.primary?.label}
        <Show when={props.head?.primary?.popup}>
          <i class="ti ti-chevron-down k2b-app-workspace__head-primary-chevron" aria-hidden="true" />
        </Show>
      </span>
    </>
  );
  return (
    <div
      class="k2b-app-workspace__head"
      data-trail={trail()?.ancestors.length ? "up" : trail() ? "title" : undefined}
      data-row={props.head ? "" : undefined}
      data-workspace-head-pane={mobilePane()}
    >
      <Show when={mobilePane()}>{(pane) => <style innerHTML={mobilePaneRule(pane())} />}</Show>
      <div class="k2b-app-workspace__head-lead">
        <IconButton
          class="k2b-app-workspace__head-toggle"
          label={messages().showNavigation}
          aria-controls={props.sidebarId()}
          aria-expanded="false"
          data-app-workspace-sidebar-toggle=""
        >
          <i class="ti ti-layout-sidebar" aria-hidden="true" />
        </IconButton>
        <Show when={trail()}>
          {(current) => (
            <>
              <PageTitle trail={current()} as="p" fallback />
              {/* A head that never hydrates follows a new trail through followPageTrail. */}
              <h1 class="k2b-app-workspace__head-heading" data-k2b-page-trail-title="" data-k2b-server={isServer ? "" : undefined}>
                {current().title}
              </h1>
            </>
          )}
        </Show>
        <Show when={resolvedViews.toArray().some(Boolean)}>
          <div class="k2b-app-workspace__head-views">{resolvedViews()}</div>
        </Show>
        <Show when={resolvedFilters.toArray().some(Boolean) || props.head?.filtered}>
          <div
            class="k2b-app-workspace__head-filters"
            role="group"
            aria-label={filters().filters}
            data-scroll-fade-mode="both"
            data-scroll-fade-axis="horizontal"
          >
            {resolvedFilters()}
            <Show when={props.head?.filtered}>
              <Show
                when={props.head?.resetHref}
                fallback={
                  <Button variant="ghost" size="sm" class="k2b-app-workspace__head-reset" onClick={() => props.head?.onReset?.()}>
                    {resetContent()}
                  </Button>
                }
              >
                {(href) => (
                  <ButtonLink
                    variant="ghost"
                    size="sm"
                    class="k2b-app-workspace__head-reset"
                    href={href()}
                    onClick={
                      props.head?.onReset
                        ? (event) => {
                            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                            event.preventDefault();
                            props.head?.onReset?.();
                          }
                        : undefined
                    }
                  >
                    {resetContent()}
                  </ButtonLink>
                )}
              </Show>
            </Show>
          </div>
        </Show>
        <Show
          when={props.head?.filtered && resolvedCount.toArray().some((value) => value !== undefined && value !== null && value !== false)}
        >
          <span class="k2b-app-workspace__head-count">
            <span>{resolvedCount()}</span>
          </span>
        </Show>
      </div>
      <Show when={resolvedActions.toArray().some(Boolean) || props.head?.primary}>
        <div class="k2b-app-workspace__head-actions">
          {resolvedActions()}
          <Show when={props.head?.primary}>
            {(primary) => (
              <Show
                when={primary().href}
                fallback={
                  <Button
                    variant="primary"
                    size="sm"
                    class="k2b-app-workspace__head-primary"
                    data-workspace-primary=""
                    aria-haspopup={primary().popup}
                    aria-expanded={primary().popup ? "false" : undefined}
                    onClick={primary().onClick}
                  >
                    {primaryContent()}
                  </Button>
                }
              >
                {(href) => (
                  <ButtonLink
                    variant="primary"
                    size="sm"
                    class="k2b-app-workspace__head-primary"
                    data-workspace-primary=""
                    aria-haspopup={primary().popup}
                    aria-expanded={primary().popup ? "false" : undefined}
                    href={href()}
                    navigation={primary().onNavigate ? "enhanced" : "document"}
                    onNavigate={primary().onNavigate}
                    onClick={primary().onClick}
                  >
                    {primaryContent()}
                  </ButtonLink>
                )}
              </Show>
            )}
          </Show>
        </div>
      </Show>
    </div>
  );
}

/**
 * The sidebar button for a page's own first toolbar row. It shows only where
 * the sidebar is an overlay; there the head yields its own button to it, and a
 * head with nothing else to show takes no row. The shared controller runs it.
 */
function AppWorkspaceSidebarToggle(props: AppWorkspaceSidebarToggleProps): JSX.Element {
  const workspace = useContext(WorkspaceContext);
  const messages = useWorkspaceMessages();
  return (
    <IconButton
      class={`k2b-app-workspace__sidebar-toggle ${props.class ?? ""}`}
      size={props.size}
      label={messages().showNavigation}
      aria-controls={workspace?.currentSidebarId()}
      aria-expanded="false"
      data-app-workspace-sidebar-toggle=""
    >
      <i class="ti ti-layout-sidebar" aria-hidden="true" />
    </IconButton>
  );
}

const AppWorkspace = ((props: AppWorkspaceProps) => {
  let root: HTMLDivElement | undefined;
  const serverLayoutState = useContext(LayoutStateContext);
  const nested = Boolean(useContext(WorkspaceContext));
  const [sidebarId, setSidebarId] = createSignal(`k2b-workspace-sidebar-${createUniqueId()}`);
  const initialLayoutState = () => props.layoutState?.() ?? serverLayoutState;
  const workspace = { sidebarId: sidebarId(), currentSidebarId: sidebarId, setSidebarId, initialLayoutState };
  // Read once in the untracked component body and written once: the controller owns the sizes after the first
  // frame. In the root's effect, every rerun (a class that follows the view) rewrote the inline style and showed
  // the restored widths for a frame.
  const restoredStyle = appWorkspaceLayoutStyle(initialLayoutState());

  // The resize handles are inert markup until the controller is attached, so
  // the workspace attaches it itself and scopes it to this root. `onMount`
  // never runs during SSR, and the disposer removes every listener. A host
  // shell may own one document-level controller for SSR and hydrated roots;
  // its marker keeps controller ownership singular without app-level props.
  onMount(() => {
    if (props.controller === false || !root || root.closest("[data-k2b-app-workspace-controller]")) return;
    onCleanup(
      installAppWorkspaceController({
        root,
        readState: () => (props.layoutState ? props.layoutState() : serverLayoutState),
        writeState: (state) => props.onLayoutChange?.(state),
      }),
    );
  });

  const contents = () => {
    const resolved = children(() => props.children);
    const slots = createMemo(() => flatten(resolved()));
    // Same props object, same memo value: a sibling change must not rebuild the head's slots.
    const head = createMemo(() => slots().find(headSlot)?.props);
    // Keep one head instance at the explicit slot's position. Object links
    // before it must also precede its view controls in SSR and keyboard order.
    // Callers without a slot retain the automatic leading head.
    const renderedHead = <AppWorkspaceHead sidebarId={sidebarId} nested={nested} head={head()} />;
    // Without a head row its slot draws nothing either.
    if (props.head === false) return <>{slots().filter((value) => !headSlot(value)) as JSX.Element}</>;
    return (
      <>
        {
          (head()
            ? slots().map((value) => (headSlot(value) ? (value.props === head() ? renderedHead : null) : value))
            : [renderedHead, ...slots()]) as JSX.Element
        }
      </>
    );
  };

  return (
    <ResizeContext.Provider value={props.resizable !== false}>
      <WorkspaceContext.Provider value={workspace}>
        <div
          ref={root}
          class={`k2b-app-workspace ${props.class ?? ""}`}
          data-k2b-app-workspace
          data-mobile-surface={props.mobileSurface}
          data-flat={props.flat ? "true" : undefined}
          data-k2b-layer={props.layer}
          data-sidebar-collapsed={
            initialLayoutState()?.sidebarCollapsed === undefined ? undefined : String(initialLayoutState()?.sidebarCollapsed)
          }
          data-workspace-resizable={props.resizable === false ? "false" : "true"}
          style={/* @once */ restoredStyle}
        >
          {contents()}
        </div>
      </WorkspaceContext.Provider>
    </ResizeContext.Provider>
  );
}) as AppWorkspaceComponent;

AppWorkspace.LayoutStateProvider = (props) => (
  <LayoutStateContext.Provider value={props.state ?? null}>{props.children}</LayoutStateContext.Provider>
);
AppWorkspace.Head = AppWorkspaceHeadSlot;
AppWorkspace.SidebarToggle = AppWorkspaceSidebarToggle;
AppWorkspace.Content = (props) => <div class={`k2b-app-workspace__content ${props.class ?? ""}`}>{props.children}</div>;
AppWorkspace.Main = AppWorkspaceMain;
AppWorkspace.MainPane = AppWorkspaceMainPane;
AppWorkspace.Detail = AppWorkspaceDetail;
AppWorkspace.BottomDrawer = AppWorkspaceBottomDrawer;
AppWorkspace.Sidebar = AppWorkspaceSidebar;
AppWorkspace.SidebarDesktop = AppWorkspaceSidebarDesktop;
AppWorkspace.SidebarSwitcher = AppWorkspaceSidebarSwitcher;
AppWorkspace.SidebarSection = AppWorkspaceSidebarSection;
AppWorkspace.SidebarBody = AppWorkspaceSidebarBody;
AppWorkspace.SidebarFooter = AppWorkspaceSidebarFooter;
AppWorkspace.SidebarItem = AppWorkspaceSidebarItem;
AppWorkspace.SidebarItemIcon = AppWorkspaceSidebarItemIcon;
AppWorkspace.SidebarItemLabel = AppWorkspaceSidebarItemLabel;
AppWorkspace.SidebarItemMeta = AppWorkspaceSidebarItemMeta;
AppWorkspace.SidebarItemAction = AppWorkspaceSidebarItemAction;
AppWorkspace.SidebarItemActions = AppWorkspaceSidebarItemActions;
AppWorkspace.SidebarSectionAction = AppWorkspaceSidebarSectionAction;
AppWorkspace.SidebarItemStatus = AppWorkspaceSidebarItemStatus;
AppWorkspace.NavTree = AppWorkspaceNavTree;
AppWorkspace.SidebarIconGrid = AppWorkspaceSidebarIconGrid;
AppWorkspace.SidebarIconAction = AppWorkspaceSidebarIconAction;

export default AppWorkspace;
